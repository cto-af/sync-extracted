import type {Buffer} from 'node:buffer';
import {createRequire} from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import util from 'node:util';

interface Entry {
  name: string;
  local?: string;
  commit: string;
  sha256: string;
  mtime?: string;
}

interface Manifest {
  time?: string;
  files: Entry[];
}

function run(
  args: string[],
  cwd: string,
  maxStatus = 0,
  input?: Buffer
): {status: number; stdout: Buffer} {
  const {status, stdout, stderr, error} = spawnSync('git', args, {
    cwd,
    input,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (error) throw error;
  if (status === null || status > maxStatus) {
    throw new Error(`git ${args.join(' ')} failed (${status}): ${stderr}`);
  }
  return {status, stdout};
}

function hash(data: Buffer): string {
  return crypto.createHash('sha256').update(data)
    .digest('hex');
}

function merge(
  file: Entry,
  local: Buffer,
  upstream: Buffer,
  nodeRoot: string
): ReturnType<typeof run> {
  const base = run(['show', `${file.commit}:${file.name}`], nodeRoot).stdout;
  if (hash(base) !== file.sha256) {
    throw new Error(`Recorded commit does not match baseline for ${file.name}`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-extracted-'));
  try {
    fs.writeFileSync(path.join(dir, 'local'), local);
    fs.writeFileSync(path.join(dir, 'base'), base);
    fs.writeFileSync(path.join(dir, 'upstream'), upstream);
    // Positive exit codes up to 127 count conflicts. Git errors are negative
    // before the shell converts them to unsigned exit codes.
    return run([
      'merge-file',
      '-p',
      '--diff3',
      '-L',
      file.local ?? file.name,
      '-L',
      file.commit,
      '-L',
      file.name,
      'local',
      'base',
      'upstream',
    ], dir, 127);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

/**
 * Run the synchronizer in a consumer checkout.
 * @param args CLI arguments.
 * @param root Local project directory.
 * @returns Zero for success or one for changes or conflicts.
 * @throws Error for invalid options, filesystem or Git failures.
 */
export function sync(args: string[], root = process.cwd()): number {
  let result = 0;
  const {values, positionals} = util.parseArgs({
    args,
    allowPositionals: true,
    options: {
      source: {type: 'string'},
      manifest: {type: 'string', default: 'tools/lastExtract.js'},
      help: {type: 'boolean', short: 'h'},
      review: {type: 'boolean', short: 'r'},
      apply: {type: 'boolean', short: 'a'},
      update: {type: 'boolean', short: 'u'},
      diff: {type: 'boolean', short: 'd'},
    },
  });
  if (values.help) {
    process.stdout.write(`Usage: sync-extracted [--source dir] [--manifest file] [mode] [local or upstream paths...]
Default: list upstream hash mismatches.
-d, --diff    Show upstream changes since the last sync.
-r, --review  Preview three-way merges against local files.
-a, --apply   Write merges including conflict markers to clean local files.
-u, --update  Acknowledge reviewed upstream changes in lastExtract.js.
Set --source or NODE_SOURCE to the upstream Git checkout.\n`);
    return 0;
  }

  const modes = (['review', 'apply', 'update', 'diff'] as const).filter(key => values[key]);
  if (modes.length > 1) throw new Error('Choose only one mode');
  const mode = modes[0] ?? 'check';
  const nodeRoot = path.resolve(root, values.source ?? process.env.NODE_SOURCE ?? '../../track/node');
  const manifest = path.resolve(root, values.manifest);
  if (!/\.(?:json|c?js)$/u.test(manifest)) {
    throw new Error('Expected a JSON or CommonJS manifest');
  }
  const require = createRequire(import.meta.url);
  Reflect.deleteProperty(require.cache, manifest);
  const lastExtract: Manifest = require(manifest);
  const selected = new Set(positionals.map(arg => {
    const file = lastExtract.files.find(f => f.name === arg || f.local === arg);
    if (!file) throw new Error(`Unknown path: ${arg}`);
    return file;
  }));
  const files = selected.size ? selected : lastExtract.files;
  const writes = [];
  let updated = false;
  for (const file of files) {
    const {name, local} = file;
    if (mode !== 'update' && (!file.commit || !file.sha256)) {
      throw new Error(`Initialize ${name} with --update first`);
    }
    if (mode === 'diff') {
      process.stdout.write(run(['diff', file.commit, '--', name], nodeRoot).stdout);
      continue;
    }
    const filename = path.join(nodeRoot, name);
    const upstream = fs.readFileSync(filename);
    const digest = hash(upstream);
    if (mode === 'review' || mode === 'apply') {
      if (!local) {
        if (digest !== file.sha256) process.stdout.write(`Upstream only: ${name} (use --diff)\n`);
        continue;
      }
      const destination = path.join(root, local);
      const current = fs.readFileSync(destination);
      if (digest === file.sha256) continue;
      const {status, stdout} = merge(file, current, upstream, nodeRoot);
      if (current.equals(stdout)) {
        process.stdout.write(`Already integrated: ${local}\n`);
        continue;
      }
      process.stdout.write(`${status ? 'CONFLICT' : 'Clean merge'}: ${local}\n`);
      if (status) result = 1;
      if (mode === 'review') {
        process.stdout.write(run(['diff', '--no-index', '--', local, '-'], root, 1, stdout).stdout);
      } else {
        if (run(['status', '--porcelain', '--', local], root).stdout.length) {
          throw new Error(`Refusing to overwrite local changes in ${local}`);
        }
        writes.push({destination, stdout});
      }
    } else if (digest !== file.sha256) {
      if (mode === 'check') {
        process.stderr.write(`Hash mismatch for ${filename}, now: "${digest}"\n`);
        result = 1;
        continue;
      }
      const commit = run(['log', '-1', '--format=%H', '--', name], nodeRoot).stdout.toString().trim();
      if (!commit || !run(['show', `${commit}:${name}`], nodeRoot).stdout.equals(upstream)) {
        throw new Error(`Upstream changes must be committed: ${name}`);
      }
      if (local && /^<<<<<<< /m.test(fs.readFileSync(path.join(root, local), 'utf8'))) {
        throw new Error(`Resolve conflicts in ${local} before updating`);
      }
      file.sha256 = digest;
      file.mtime = fs.statSync(filename).mtime.toISOString();
      file.commit = commit;
      updated = true;
    }
  }
  for (const {destination, stdout} of writes) {
    fs.writeFileSync(destination, stdout);
  }
  if (updated) {
    lastExtract.time = new Date().toISOString();
    lastExtract.files.sort((a, b) => a.name.localeCompare(b.name));
    fs.writeFileSync(manifest, manifest.endsWith('.json') ?
      `${JSON.stringify(lastExtract, null, 2)}\n` :
      `\
'use strict';

// This file is generated from \`sync-extracted -u\`
// DO NOT MODIFY BY HAND
module.exports = ${util.inspect(lastExtract, {depth: Infinity, compact: false})};
`);
  }
  return result;
}

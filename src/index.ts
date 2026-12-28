import {type SimpleGit, simpleGit} from 'simple-git';
import {Buffer} from 'node:buffer';
import {createRequire} from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

function hash(data: Buffer): string {
  return crypto.createHash('sha256').update(data)
    .digest('hex');
}

// Both commands use positive exit codes for ordinary differences.
function gitError(
  command: 'merge-file' | 'diff',
  {exitCode, stdErr}: {exitCode: number; stdErr: Buffer[]},
  cause: unknown
): Error | undefined {
  const max = command === 'merge-file' ? 127 : 1;
  if (exitCode >= 0 && exitCode <= max) return undefined;
  const details = Buffer.concat(stdErr).toString()
    .trim();
  return new Error(`git ${command} failed (${exitCode}): ${details}`, {cause});
}

async function merge(
  file: Entry & {local: string},
  local: Buffer,
  upstream: Buffer,
  git: SimpleGit
): Promise<{status: number; stdout: Buffer}> {
  const base = await git.showBuffer([`${file.commit}:${file.name}`]);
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
    let status = 0;
    const merger = simpleGit(dir, {
      errors(error, response) {
        status = response.exitCode;
        return gitError('merge-file', response, error);
      },
    });
    await merger.raw([
      'merge-file',
      '--diff3',
      '-L',
      file.local,
      '-L',
      file.commit,
      '-L',
      file.name,
      'local',
      'base',
      'upstream',
    ]);
    const stdout = fs.readFileSync(path.join(dir, 'local'));
    return {status, stdout};
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

/** Options for synchronizing extracted files. */
export interface SyncOptions {
  /** Local project directory. Defaults to the working directory. */
  root?: string;

  /** Upstream checkout relative to the local project. */
  source?: string;

  /** JSON or CommonJS manifest relative to the local project. */
  manifest?: string;

  /** Operation to perform. Defaults to checking upstream hashes. */
  mode?: 'check' | 'diff' | 'review' | 'apply' | 'update';

  /** Local or upstream paths. An empty list selects all entries. */
  paths?: readonly string[];
}

/**
 * Run the synchronizer in a consumer checkout.
 * @param options Project settings and requested operation.
 * @returns Zero for success or one for changes or conflicts.
 * @throws Error for invalid paths, filesystem or Git failures.
 */
export async function sync(options: SyncOptions = {}): Promise<number> {
  let result = 0;
  const {root = process.cwd(), mode = 'check', paths = []} = options;
  const nodeRoot = path.resolve(root, options.source ?? '../../track/node');
  const manifest = path.resolve(root, options.manifest ?? 'tools/lastExtract.js');
  if (!/\.(?:json|c?js)$/u.test(manifest)) {
    throw new Error('Expected a JSON or CommonJS manifest');
  }
  const require = createRequire(import.meta.url);
  Reflect.deleteProperty(require.cache, require.resolve(manifest));
  const lastExtract: Manifest = require(manifest);
  const selected = new Set(paths.map(arg => {
    const file = lastExtract.files.find(f => f.name === arg || f.local === arg);
    if (!file) throw new Error(`Unknown path: ${arg}`);
    return file;
  }));
  const files = selected.size ? selected : lastExtract.files;
  const source = simpleGit(nodeRoot);
  const project = simpleGit(root);
  const writes = [];
  let updated = false;
  for (const file of files) {
    const {name, local} = file;
    if (mode !== 'update' && (!file.commit || !file.sha256)) {
      throw new Error(`Initialize ${name} with --update first`);
    }
    if (mode === 'diff') {
      process.stdout.write(await source.diff([file.commit, '--', name]));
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
      const {status, stdout} = await merge(
        {...file, local},
        current,
        upstream,
        source
      );
      if (current.equals(stdout)) {
        process.stdout.write(`Already integrated: ${local}\n`);
        continue;
      }
      process.stdout.write(`${status ? 'CONFLICT' : 'Clean merge'}: ${local}\n`);
      if (status) result = 1;
      if (mode === 'review') {
        const reviewer = simpleGit(root, {
          input: () => stdout,
          // A no-index diff exits with 1 when the files differ.
          errors(error, response) {
            return gitError('diff', response, error);
          },
        });
        process.stdout.write(await reviewer.diff(['--no-index', '--', local, '-']));
      } else {
        if (!(await project.status(['--', local])).isClean()) {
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
      const commit = (await source.raw(['log', '-1', '--format=%H', '--', name])).trim();
      if (!commit || !(await source.showBuffer([`${commit}:${name}`])).equals(upstream)) {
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

import {execFileSync, spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

test('review, apply and acknowledge selected files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-test-'));
  try {
    const node = path.join(root, 'node');
    const repo = path.join(root, 'repo');
    const tools = path.join(repo, 'tools');
    const manifest = path.join(tools, 'lastExtract.js');
    const local = path.join(repo, 'adapted.js');
    const read = (name: string): string => fs.readFileSync(name, 'utf8');

    function git(cwd: string, ...args: string[]): string {
      return execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
    }

    function commit(cwd: string): void {
      git(cwd, 'add', '.');
      git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
    }

    function check(status: number, ...args: string[]): string {
      const result = spawnSync(process.execPath, [path.resolve('lib/cli.js'), ...args], {
        cwd: repo,
        encoding: 'utf8',
        env: {...process.env, NODE_SOURCE: node},
      });
      assert.strictEqual(result.status, status, result.stderr + result.stdout);
      return result.stdout;
    }

    for (const cwd of [node, repo]) {
      fs.mkdirSync(cwd);
      git(cwd, 'init', '-q');
      git(cwd, 'config', 'core.hooksPath', path.join(cwd, '.git', 'fixture-hooks'));
      git(cwd, 'config', 'core.autocrlf', 'false');
    }
    fs.mkdirSync(tools);
    const base = 'original\n2\n3\n4\n5\nend\n';
    const adapted = base.replace('original', 'local');
    const files = [
      {name: 'source.js', local: 'adapted.js'},
      {name: 'other.js', local: 'other.js'},
    ];
    for (const file of files) {
      fs.writeFileSync(path.join(node, file.name), base);
      fs.writeFileSync(path.join(repo, file.local), adapted);
    }
    commit(node);
    for (const file of files) {
      Object.assign(file, {commit: git(node, 'rev-parse', 'HEAD'), sha256: createHash('sha256').update(base)
        .digest('hex')});
    }
    fs.writeFileSync(manifest, `module.exports = ${JSON.stringify({files})};`);
    const before = read(manifest);
    commit(repo);
    fs.writeFileSync(path.join(node, 'source.js'), base.replace('end', 'new'));
    fs.writeFileSync(path.join(node, 'other.js'), base.replace('original', 'upstream'));
    commit(node);

    assert.ok(/CONFLICT: other\.js/.test(check(1, '--review')));
    assert.strictEqual(read(local), adapted);
    assert.strictEqual(read(manifest), before);
    const other = path.join(repo, 'other.js');
    fs.appendFileSync(other, 'dirty');
    check(2, '--apply');
    assert.strictEqual(read(local), adapted);
    assert.strictEqual(read(other), `${adapted}dirty`);
    fs.writeFileSync(other, adapted);
    check(0, '--apply', 'source.js');
    assert.strictEqual(read(local), adapted.replace('end', 'new'));
    assert.strictEqual(read(other), adapted);
    assert.ok(/Already integrated/.test(check(0, '-r', 'adapted.js')));
    check(1, '-a', 'other.js');
    assert.ok(/<<<<<<< other\.js\nlocal\n\|{7} .*\noriginal\n=======\nupstream/.test(read(other)));
    check(2, '-u');
    assert.strictEqual(read(manifest), before);
    check(0, '-u', 'adapted.js');
    check(0, 'source.js');
    check(1, 'other.js');
    const json = path.join(repo, 'sync.json');
    fs.writeFileSync(json, JSON.stringify({files: [{name: 'source.js', local: 'adapted.js'}]}));
    const options = ['--manifest', 'sync.json', '--source', node];
    check(0, ...options, '--update');
    check(0, ...options);
    assert.match(check(0, '--help'), /Usage: sync-extracted/u);
    assert.match(check(0, '-d', 'other.js'), /diff --git/u);
    check(2, '--unknown');
    check(2, '--source');
    check(2, '--apply', '--review');
    check(2, '-ud');
    check(2, 'unknown.js');
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});

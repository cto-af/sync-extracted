import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {simpleGit} from 'simple-git';
import {spawnSync} from 'node:child_process';
import {sync} from '@cto.af/sync-extracted';
import {test} from 'node:test';

test('reject unsupported manifest formats', async () => {
  await assert.rejects(sync({manifest: 'sync.yaml'}), /JSON or CommonJS/u);
});

test('review, apply and acknowledge selected files', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-test-'));
  try {
    const node = path.join(root, 'node');
    const repo = path.join(root, 'repo');
    const tools = path.join(repo, 'tools');
    const manifest = path.join(tools, 'lastExtract.js');
    const local = path.join(repo, 'adapted.js');
    const read = (name: string): string => fs.readFileSync(name, 'utf8');

    async function commit(cwd: string): Promise<void> {
      await simpleGit(cwd).add('.')
        .commit('fixture');
    }

    function check(status: number, ...args: string[]): string {
      const result = spawnSync(process.execPath, [path.resolve('lib/cli.js'), ...args], {
        cwd: repo,
        encoding: 'utf8',
        env: {...process.env, NODE_SOURCE: node},
      });
      assert.strictEqual(result.status, status, result.stderr + result.stdout);
      return status === 2 ? result.stderr : result.stdout;
    }

    for (const cwd of [node, repo]) {
      fs.mkdirSync(cwd);
      await simpleGit(cwd, {allowConfig: ['core.hooksPath', 'commit.gpgsign']})
        .init()
        .addConfig('core.hooksPath', path.join(cwd, '.git', 'fixture-hooks'))
        .addConfig('core.autocrlf', 'false')
        .addConfig('user.name', 'Test')
        .addConfig('user.email', 'test@example.org')
        .addConfig('commit.gpgsign', 'false');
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
    await commit(node);
    for (const file of files) {
      Object.assign(file, {commit: await simpleGit(node).revparse(['HEAD']), sha256: createHash('sha256').update(base)
        .digest('hex')});
    }
    fs.writeFileSync(manifest, `module.exports = ${JSON.stringify({files})};`);
    const before = read(manifest);
    await commit(repo);
    fs.writeFileSync(path.join(node, 'source.js'), base.replace('end', 'new'));
    fs.writeFileSync(path.join(node, 'other.js'), base.replace('original', 'upstream'));
    await commit(node);

    const settings = {root: repo, source: node, manifest: 'scratch.json'};
    const scratch = path.join(repo, 'scratch.json');
    const upstream = path.join(node, 'source.js');

    await t.test('reject incomplete or inconsistent baselines', async () => {
      fs.writeFileSync(scratch, JSON.stringify({files: [{name: 'source.js'}]}));
      const alias = path.join(root, 'linked-repo');
      fs.symlinkSync(repo, alias, 'junction');
      const linked = {...settings, root: alias};
      await assert.rejects(sync(linked), /Initialize source\.js/u);
      const entry = {...files[0], sha256: 'incorrect'};
      fs.writeFileSync(scratch, JSON.stringify({files: [entry]}));
      await assert.rejects(sync({...linked, mode: 'apply'}), /does not match baseline/u);
      assert.strictEqual(read(local), adapted);
    });

    await t.test('track upstream-only changes without merging', async () => {
      fs.writeFileSync(scratch, JSON.stringify({files: [{name: 'source.js'}]}));
      await sync({...settings, mode: 'update'});
      const saved = read(scratch);
      const args = ['--manifest', 'scratch.json', '--review'];
      assert.strictEqual(check(0, ...args), '');
      const original = read(upstream);
      fs.appendFileSync(upstream, 'uncommitted');
      try {
        assert.match(check(0, ...args), /Upstream only: source\.js/u);
        await assert.rejects(sync({...settings, mode: 'update'}), /must be committed/u);
        assert.strictEqual(read(scratch), saved);
      } finally {
        fs.writeFileSync(upstream, original);
      }
    });

    await t.test('reject binary merges without modifying files', async () => {
      const binary = 'a\0b';
      fs.writeFileSync(local, binary);
      try {
        await assert.rejects(sync({root: repo, source: node, mode: 'review', paths: ['source.js']}), /binary|merge-file/iu);
        assert.strictEqual(read(local), binary);
      } finally {
        fs.writeFileSync(local, adapted);
      }
    });

    await t.test('report non-Error exceptions from CommonJS manifests', () => {
      fs.writeFileSync(path.join(repo, 'broken.cjs'), "throw 'broken manifest';");
      assert.match(check(2, '--manifest', 'broken.cjs'), /broken manifest/u);
    });

    const preview = check(1, '--review');
    assert.match(preview, /CONFLICT: other\.js/u);
    assert.match(preview, /^\+new$/mu);
    assert.match(preview, /^\+<<<<<<< other\.js$/mu);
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
    assert.strictEqual(check(0, '-r', 'adapted.js'), '');
    assert.strictEqual(await sync({root: repo, source: node, paths: ['adapted.js']}), 0);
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

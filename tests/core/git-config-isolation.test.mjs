// @ts-check
// A389 (issue #376 AC-3): a test helper writes the local git configuration only in a repository the test created. "Created by the test" is the explicit marker the helper's
// `git init` writes (tests/lib/gitconfig-guard.mjs), never a guess from the path; in any other repository the write is refused naming the repository, and its
// `.git/config` stays byte-identical. The foreign repository here is made with plain git (no helper), so it stands for the proofline checkout or a user's project.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { cleanEnv, git, newRepo, repo, tmp } from '../lib/harness.mjs';
import { git as helperGit } from './helper-lib.mjs';
import { MARKER, configWrite } from '../lib/gitconfig-guard.mjs';

const GUARD = path.join(repo, 'tests/lib/gitconfig-guard.mjs');
const plain = (/** @type {string} */ d, /** @type {string[]} */ a) => spawnSync('git', ['-C', d, ...a], { env: cleanEnv({}), encoding: 'utf8' });
/** A repository made without the helper: no marker. */
function foreign() {
  const d = tmp('foreign');
  assert.equal(plain(d, ['init', '-q', '-b', 'main']).status, 0);
  assert.equal(plain(d, ['config', 'user.name', 'Owner']).status, 0);
  return { dir: d, top: plain(d, ['rev-parse', '--show-toplevel']).stdout.trim(), config: () => readFileSync(path.join(d, '.git/config')) };
}

test('the command line guard: a config write in a repository the test did not create exits non-zero naming it, and .git/config is byte-identical', () => {
  const f = foreign(); const before = f.config();
  const r = spawnSync(process.execPath, [GUARD, f.dir, 'user.name', 'foo'], { env: cleanEnv({}), encoding: 'utf8' });
  assert.equal(r.status, 2, r.stderr);
  assert.ok(r.stderr.includes(`refusing a local git config write in ${f.top}:`), r.stderr);
  assert.deepEqual(f.config(), before);
  // the other write forms are refused too; a read passes
  for (const a of [['--local', 'user.name', 'foo'], ['set', 'user.name', 'foo'], ['--add', 'user.name', 'foo'], ['--unset', 'user.name']]) {
    const w = spawnSync(process.execPath, [GUARD, f.dir, ...a], { env: cleanEnv({}), encoding: 'utf8' });
    assert.equal(w.status, 2, `${a.join(' ')}: ${w.stderr}`);
  }
  assert.deepEqual(f.config(), before);
  const read = spawnSync(process.execPath, [GUARD, f.dir, '--get', 'user.name'], { env: cleanEnv({}), encoding: 'utf8' });
  assert.equal(read.status, 0, read.stderr);
});

test('the harness git helpers: a folder without a repository of its own never lends a config write to the repository above it', () => {
  const f = foreign(); const before = f.config();
  const sub = path.join(f.dir, 'tools', 'fake');   // like tests/core/.fake-tools inside the checkout
  mkdirSync(sub, { recursive: true });
  for (const g of [git, helperGit]) {
    assert.throws(() => g(sub, ['config', 'user.name', 'foo']), (e) => e instanceof Error && e.message.includes(`refusing a local git config write in ${f.top}:`));
    assert.throws(() => g(f.dir, ['-c', 'x.y=1', 'config', '--local', 'user.email', 'foo@example.invalid']), /refusing a local git config write/);
  }
  assert.deepEqual(f.config(), before);
  assert.equal(git(sub, ['config', 'user.name']), 'Owner', 'a read is not a write');
});

test('a repository the helper created (git init, or a copy of the template) carries the marker and takes the write', () => {
  const d = tmp('own');
  git(d, ['init', '-q', '-b', 'main']);
  assert.ok(existsSync(path.join(d, '.git', MARKER)), 'git init through the helper marks the repository');
  git(d, ['config', 'user.name', 'mine']);
  assert.equal(git(d, ['config', '--local', '--get', 'user.name']), 'mine');
  const p = newRepo();
  helperGit(p, ['config', 'user.name', 'mine']);
  assert.equal(helperGit(p, ['config', '--local', '--get', 'user.name']), 'mine');
});

test('git init with a directory operand marks only the repository it created, never the repository of the folder it ran in', () => {
  const f = foreign(); const before = f.config();
  git(f.dir, ['init', '-q', 'sub']);
  assert.ok(existsSync(path.join(f.dir, 'sub/.git', MARKER)), 'the new repository is marked');
  assert.ok(!existsSync(path.join(f.dir, '.git', MARKER)), 'the parent repository was marked by an init of a sub folder');
  assert.throws(() => git(f.dir, ['config', 'user.name', 'foo']), /refusing a local git config write/);
  mkdirSync(path.join(f.dir, 'other'));
  git(f.dir, ['-C', 'other', 'init', '-q', '-b', 'main', 'x']);
  assert.ok(existsSync(path.join(f.dir, 'other/x/.git', MARKER)) && !existsSync(path.join(f.dir, '.git', MARKER)));
  git(path.join(f.dir, 'sub'), ['config', 'user.name', 'mine']);
  assert.deepEqual(f.config(), before);
});

test('configWrite tells writes from reads', () => {
  for (const a of [['config', '--type=bool', 'k', 'v'], ['config', '--type', 'bool', 'k', 'v'], ['config', '--default', 'v', 'user.name', 'x'], ['config', 'set', '--type=bool', 'k', 'v'],
    ['--git-dir=.git', 'config', 'k', 'v'], ['--no-pager', 'config', 'k', 'v'], ['-P', '--no-optional-locks', 'config', 'user.name', 'x'], ['--work-tree', '.', 'config', 'k', 'v']]) assert.equal(configWrite(a), true, a.join(' '));
  for (const a of [['config', '--type=bool', '--get', 'k'], ['config', '--default', 'v', '--get', 'k'], ['--no-pager', 'config', 'k'], ['config', '--file', 'x.cfg', 'k', 'v'], ['config', '--system', 'k', 'v']]) assert.equal(configWrite(a), false, a.join(' '));
  for (const a of [['config', 'user.name', 'x'], ['config', '--local', 'user.name', 'x'], ['-c', 'a.b=1', 'config', 'k', 'v'], ['config', 'set', 'k', 'v'], ['config', 'unset', 'k'], ['config', '--unset', 'k'], ['config', '--replace-all', 'k', 'v'], ['config', '--remove-section', 's']]) assert.equal(configWrite(a), true, a.join(' '));
  for (const a of [['config', 'user.name'], ['config', '--get', 'user.name'], ['config', '--local', '--get', 'k'], ['config', '-l'], ['config', 'get', 'k'], ['config', 'list'], ['config', '--global', 'k', 'v'], ['status'], ['commit', '-m', 'config k v']]) assert.equal(configWrite(a), false, a.join(' '));
});

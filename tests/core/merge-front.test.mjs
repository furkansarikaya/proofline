// @ts-check
// `proofline merge <PR>` through the CLI front end (A232; bin/lib/merge.sh was a launcher of `cli merge` and is gone): the same command, run as `sh bin/proofline merge`
// against a fake gh outside every temporary folder. The merge rules themselves (red, pending, draft, moved head, refused tools) are tested in run6b-merge.test.mjs.
import { tempDir } from '../lib/tempdir.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { PL } from './frontend-lib.mjs';
import { launch, nullDevice } from '../lib/winpath.mjs';
import { toolRoot, nodeFake, ghMergeSource, joinPath } from './run6-lib.mjs';
import { main } from '../../control-plane/agents/scripts/core/proflinecli.mjs';

const sha = 'a'.repeat(40);

/** A GitHub project and a fake gh that answers from the files of a state folder. */
function setup() {
  const proj = tempDir('mf-proj-');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: nullDevice(), GIT_CONFIG_NOSYSTEM: '1' };
  const git = (/** @type {string[]} */ ...a) => spawnSync('git', ['-C', proj, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { env, encoding: 'utf8' });
  git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'base'); git('remote', 'add', 'origin', 'https://github.com/acme/app.git');
  // A357: after the merge, proofline fetches origin to bring the local base up to date. The origin here is a name only: its fetch goes to a closed local proxy port and fails at
  // once, offline. Without it the fetch reached github.com; on Windows it ran into its 60 s timeout (most likely Git's credential helper) and left the project folder busy (EBUSY, A382)
  git('config', 'remote.origin.proxy', 'http://127.0.0.1:9');
  const st = tempDir('mf-state-');
  const bin = path.join(toolRoot, `mf-${path.basename(st)}`, 'bin');
  mkdirSync(bin, { recursive: true });
  if (process.platform === 'win32') nodeFake(bin, 'gh', ghMergeSource(st));
  else { writeFileSync(`${bin}/gh`, `#!/bin/sh\ncase "$*" in\n  *"pr merge"*) echo "$*" >> "${st}/merge.log"; exit 0 ;;\n  *"pr checks"*) echo "no required checks reported on the 'feat/x' branch" >&2; exit 1 ;;\n  *statusCheckRollup*) cat "${st}/view.json" ;;\n  *headRefOid*) cat "${st}/head.json" ;;\nesac\n`);
  chmodSync(`${bin}/gh`, 0o755); }
  const view = (/** @type {string} */ conclusion) => {
    writeFileSync(`${st}/view.json`, JSON.stringify({ number: 7, state: 'OPEN', isDraft: false, headRefOid: sha, statusCheckRollup: [{ __typename: 'CheckRun', name: 'static', status: 'COMPLETED', conclusion }] }));
    writeFileSync(`${st}/head.json`, JSON.stringify({ headRefOid: sha }));
  };
  const merge = (/** @type {string[]} */ args) => {
    const l = launch(PL, ['merge', ...args]);
    const e = Object.fromEntries(Object.entries({ ...env, PROOFLINE_NO_TTY: '1' }).filter(([k]) => k.toLowerCase() !== 'path'));   // one PATH key (Windows spells it `Path`)
    const r = spawnSync(l.program, l.args, { cwd: proj, env: { ...e, PATH: joinPath(bin, process.env.PATH) }, encoding: 'utf8' });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  /** The same front end (core/proflinecli.mjs main) in this process: no launcher, no node start (A393: the refusals need no process of their own). @param {string[]} args */
  const mergeHere = (args) => {
    let out = ''; let err = '';
    const sink = (/** @type {(s: string) => void} */ f) => ({ write: (/** @type {Buffer | string} */ b) => { f(String(b)); return true; } });
    const e = Object.fromEntries(Object.entries({ ...env, PROOFLINE_NO_TTY: '1' }).filter(([k]) => k.toLowerCase() !== 'path'));   // one PATH key (Windows spells it `Path`)
    const status = main(['merge', ...args], { stdout: sink((s) => { out += s; }), stderr: sink((s) => { err += s; }), env: { ...e, PATH: joinPath(bin, process.env.PATH) }, cwd: proj, interactive: false });
    return { status, out, err };
  };
  const merged = () => { try { return readFileSync(`${st}/merge.log`, 'utf8'); } catch { return ''; } };
  return { merge, mergeHere, view, merged, done: () => { rmSync(proj, { recursive: true, force: true }); rmSync(st, { recursive: true, force: true }); rmSync(path.dirname(bin), { recursive: true, force: true }); } };
}

test('proofline merge: a green pull request is merged pinned to the checked head and says "green at <sha>"', () => {
  const t = setup();
  try {
    t.view('SUCCESS');
    const r = t.merge(['7', '--squash']);
    assert.equal(r.status, 0, r.out + r.err);
    assert.ok(r.out.includes(`proofline merge: pull request 7 is green at ${sha} (1 checks); merging (--squash)`), r.out);
    assert.match(t.merged(), new RegExp(`pr merge 7 --squash --match-head-commit ${sha}`));
    assert.match(r.out, /^proofline merge: local main could not fetch origin \(.*127\.0\.0\.1.*\): the last known origin\/main is used$/m, 'the base refresh stayed offline (A382)');
  } finally { t.done(); }
});

test('proofline merge: a red check merges nothing and exits 1; --admin and --auto are refused; no argument is a usage error', () => {
  const t = setup();
  try {
    t.view('FAILURE');
    const red = t.merge(['7']);
    assert.equal(red.status, 1);
    assert.ok((red.out + red.err).includes('static: status COMPLETED, conclusion FAILURE'), red.out + red.err);
    t.view('SUCCESS');
    // the refusals come before any tool call: they run in this process through the same front end (the launcher is proved by the two spawned merges)
    for (const flag of ['--admin', '--auto']) {
      const r = t.mergeHere(['7', flag]);
      assert.notEqual(r.status, 0, flag);
      assert.match(r.err, new RegExp(`${flag} is never allowed`), flag);
    }
    const none = t.mergeHere([]);
    assert.notEqual(none.status, 0);
    assert.match(none.err, /usage: proofline merge/);
    assert.equal(t.merged(), '', 'gh pr merge never ran');
  } finally { t.done(); }
});

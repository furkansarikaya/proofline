// @ts-check
// Issue 370 item 4: `agent.sh cleanup --batch` cancels the batch in force at the user's request: its run worktrees, run records (archived), evidence worktrees and
// batch files go, with no `rm` left for the user; a task outside the batch keeps its worktree and run; a worktree that holds work in no commit stops the whole cancel
// (nothing removed, the files named) until the user says to discard it (`--discard-changes`).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AB as AB0, batchApprove, bnew, binstall, fakes, fakeRun, g, gOk, has, mkdirSync, mkdtempSync, mktask, path, put, readdirSync, rmSync, tmpdir, wtp } from './batch-lib.mjs';

/** The temp folder of this file's evidence worktrees (TMPDIR of every control-plane call, so parallel files never share a verify-<ID> name). */
const TMP = mkdtempSync(path.join(tmpdir(), 'batch-cancel-'));
process.on('exit', () => { rmSync(TMP, { recursive: true, force: true }); });
/** @param {ReturnType<typeof fakes>} F @param {string} dir @param {string[]} args */
const AB = (F, dir, args) => AB0(F, dir, args, { env: { TMPDIR: TMP } });

/** A project with the batch B-1 B-2 approved and both runs started in their worktrees, and task X-1 outside the batch with its own worktree and run. */
function setup(gitignore = '') {
  const F = fakes(); const dir = bnew();
  for (const id of ['B-1', 'B-2', 'X-1']) mktask(dir, id, 'STANDARD');
  if (gitignore !== '') put(`${dir}/.gitignore`, gitignore);
  gOk(dir, ['add', '-A']); gOk(dir, ['commit', '-qm', 'tasks']);
  binstall(dir, { remote: false });
  const p = AB(F, dir, ['batch-plan', 'B-1', 'B-2']);
  assert.equal(p.status, 0, p.text);
  batchApprove(dir);
  for (const id of ['B-1', 'B-2', 'X-1']) fakeRun(F, dir, id);
  // an evidence worktree of a review role of B-1 (A327 name), and one of X-1
  const tmp = TMP;
  for (const id of ['B-1', 'X-1']) gOk(dir, ['worktree', 'add', '-q', '--detach', `${tmp}/verify-${id}.qa`, 'HEAD']);
  return { F, dir, tmp };
}
/** Remove the evidence worktrees a test left (a refused cancel keeps B-1's). @param {string} dir @param {string} tmp */
const drop = (dir, tmp) => { for (const id of ['B-1', 'X-1']) if (has(`${tmp}/verify-${id}.qa`)) gOk(dir, ['worktree', 'remove', '--force', `${tmp}/verify-${id}.qa`]); };
const listed = (/** @type {string} */ dir) => g(dir, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));

test('cleanup --batch removes only the batch: its worktrees, runs (archived), evidence worktrees and batch files; X-1 is untouched', () => {
  const { F, dir, tmp } = setup();
  try {
    const r = AB(F, dir, ['cleanup', '--batch']);
    assert.equal(r.status, 0, r.text);
    assert.match(r.out, /^batch cancelled: B-1 B-2;/m);
    for (const id of ['B-1', 'B-2']) {
      assert.ok(!has(wtp(dir, id)), `the worktree of ${id} is still there`);
      assert.ok(readdirSync(path.join(dir, '.agents/local/archive', id)).some((n) => n.endsWith('.tar.gz')), `the run of ${id} was not archived`);
    }
    const wts = listed(dir).join('\n');
    assert.ok(!wts.includes('verify-B-1.qa'), 'the evidence worktree of B-1 is still registered');
    assert.ok(wts.includes('verify-X-1.qa'), 'the evidence worktree of X-1 (not in the batch) was removed');
    assert.ok(has(`${wtp(dir, 'X-1')}/.agents/runs/X-1/RUN.yaml`), 'the run of X-1 (not in the batch) was removed');
    assert.ok(!has(path.join(dir, '.agents/local/batch/order.tsv')) && !has(path.join(dir, '.agents/local/batch/SUMMARY.md')), 'the batch files are still there');
    assert.ok(has(path.join(dir, '.agents/tasks/B-1.md')) || readdirSync(path.join(dir, '.agents/tasks')).some((n) => n.startsWith('B-1')), 'the task file was removed');
    const again = AB(F, dir, ['cleanup', '--batch']);
    assert.notEqual(again.status, 0, 'a second cancel found a batch');
    assert.match(again.text, /no batch to cancel/);
  } finally { drop(dir, tmp); }
});

test('a worktree with uncommitted work stops the cancel and nothing is removed; --discard-changes after the user says so removes it', () => {
  const { F, dir, tmp } = setup();
  try {
    put(`${wtp(dir, 'B-2')}/src/new.js`, 'export const x = 1;\n');
    mkdirSync(`${wtp(dir, 'B-2')}/dist`, { recursive: true });
    const r = AB(F, dir, ['cleanup', '--batch']);
    assert.notEqual(r.status, 0, 'the cancel destroyed uncommitted work');
    assert.match(r.text, /nothing was removed/);
    assert.match(r.text, /B-2: src\/new\.js/);
    assert.match(r.text, /--discard-changes/);
    for (const id of ['B-1', 'B-2']) assert.ok(has(`${wtp(dir, id)}/.agents/runs/${id}/RUN.yaml`), `${id} was touched by a refused cancel`);
    assert.ok(listed(dir).join('\n').includes('verify-B-1.qa'), 'a refused cancel removed an evidence worktree');
    assert.ok(has(path.join(dir, '.agents/local/batch/order.tsv')), 'a refused cancel removed the batch files');
    const bad = AB(F, dir, ['cleanup', '--batch', '--force']);
    assert.notEqual(bad.status, 0, 'an unknown flag was accepted');
    const d = AB(F, dir, ['cleanup', '--batch', '--discard-changes']);
    assert.equal(d.status, 0, d.text);
    assert.ok(!has(wtp(dir, 'B-2')), 'the discarded worktree is still there');
    assert.ok(has(`${wtp(dir, 'X-1')}/.agents/runs/X-1/RUN.yaml`), 'X-1 was touched');
  } finally { drop(dir, tmp); }
});

test('a commit on the detached HEAD of a batch worktree that no branch holds is work too', () => {
  const { F, dir, tmp } = setup();
  try {
    const wt = wtp(dir, 'B-1');
    put(`${wt}/src/kept.js`, 'export const k = 1;\n');
    gOk(wt, ['add', 'src/kept.js']); gOk(wt, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'work', '--no-verify']);
    assert.equal(g(wt, ['symbolic-ref', '-q', 'HEAD']), '', 'the batch worktree is not detached (worktree-add --detach)');
    const r = AB(F, dir, ['cleanup', '--batch']);
    assert.notEqual(r.status, 0, r.text);
    assert.match(r.text, /B-1: \(commits on its HEAD that no branch holds\)/);
  } finally { drop(dir, tmp); }
});

test('a git-ignored file in a batch worktree is work too (named, kept without --discard-changes); a dependency folder is not', () => {
  const { F, dir, tmp } = setup('notes/\n.env.local\nnode_modules/\n');
  try {
    const wt = wtp(dir, 'B-1');
    put(`${wt}/notes/design.md`, 'hand-written design notes\n');
    put(`${wt}/.env.local`, 'API_KEY=x\n');
    put(`${wt}/node_modules/dep/index.js`, 'module.exports = 1;\n');
    const r = AB(F, dir, ['cleanup', '--batch']);
    assert.notEqual(r.status, 0, `git-ignored work was removed silently: ${r.text}`);
    assert.match(r.text, /B-1: .*notes\//);
    assert.match(r.text, /\.env\.local/);
    assert.doesNotMatch(r.text, /node_modules/, 'a regenerable dependency folder was named as work');
    assert.ok(has(`${wt}/notes/design.md`), 'the refused cancel removed the file');
    const d = AB(F, dir, ['cleanup', '--batch', '--discard-changes']);
    assert.equal(d.status, 0, d.text);
    assert.ok(!has(wt), 'the discarded worktree is still there');
  } finally { drop(dir, tmp); }
});

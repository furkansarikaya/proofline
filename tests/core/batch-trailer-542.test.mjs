// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AB, batchApprove, binstall, bnew, fakeRun, fakes, gOk, mktask, put, readIf, setHandoff, wtp } from './batch-lib.mjs';

test('A224 attribution parks are refused only while the planned commit is due', () => {
  const fake = fakes();
  const dir = bnew();
  const batch = `${dir}/.agents/local/batch`;
  const run = (/** @type {string[]} */ ...args) => AB(fake, dir, args);
  const reason = 'delivery paused: commit trailer question (git.commit_trailer is Co-Authored-By: Claude; the session attribution asks for Co-Authored-By: Claude Haiku 5.5); user to decide';
  for (const id of ['T-2', 'T-3']) mktask(dir, id, 'COMPLEX');
  binstall(dir);
  const plan = run('batch-plan', 'all');
  assert.equal(plan.status, 0, plan.text);
  batchApprove(dir);
  // Park T-2 ordinarily while checking T-3, so each can be the next task.
  for (const id of ['T-2', 'T-3']) {
    fakeRun(fake, dir, id);
    assert.equal(run('batch-park', id, reason).status, 0);
    assert.equal(run('batch-park', id, '--clear').status, 0);
    const task = `${dir}/.agents/tasks/${id}.md`;
    put(task, `${readIf(task)}\n<!-- PROOFLINE-STATUS:BEGIN:${id} -->\n- run: ${id}\n- stage: CODE_DONE\n<!-- PROOFLINE-STATUS:END:${id} -->\n`);
    const wt = wtp(dir, id);
    const summary = `${wt}/.agents/local/deliver/${id}/SUMMARY.md`;
    const record = `${wt}/.agents/runs/${id}/RUN.yaml`;
    const initial = readIf(record);
    setHandoff(dir, id, 'DONE');
    put(record, readIf(record).replace('  state: PLANNING', '  state: CODE_DONE'));
    const due = readIf(record);
    gOk(wt, ['commit', '--allow-empty', '-m', 'Separate task worktree HEAD']);
    const head = gOk(wt, ['rev-parse', 'HEAD']);
    assert.notEqual(head, gOk(dir, ['rev-parse', 'HEAD']));
    for (const incomplete of ['# Delivery\n', `head: ${head}\nsteps: push\n`, 'steps: commit push\n']) {
      put(summary, incomplete);
      assert.equal(run('batch-park', id, reason).status, 0);
      assert.equal(run('batch-park', id, '--clear').status, 0);
    }
    put(summary, `# Delivery\nhead: ${head}\nsteps: commit push\n`);
    for (const [execution, handoff] of [['CODE_DONE', 'CODE_DONE'], ['PLANNING', 'DONE']]) {
      put(record, initial.replace('  state: PLANNING', `  state: ${execution}`));
      setHandoff(dir, id, handoff);
      assert.equal(run('batch-park', id, reason).status, 0, `execution ${execution}, handoff ${handoff} may park`);
      assert.equal(run('batch-park', id, '--clear').status, 0);
    }
    put(record, due);
    const stop = AB(fake, wt, ['deliver-step', id, 'commit']);
    assert.notEqual(stop.status, 0, stop.text);
    assert.doesNotMatch(stop.text, /batch-cover/);
    for (const blocked of [reason, 'CO-AUTHORED-BY', 'commit_trailer', 'commit message trailer conflict', 'commit-trailer question', 'commit attribution conflict: user to decide', 'attribution conflict between session and config', 'Co-authored by line conflict']) {
      const state = readIf(`${batch}/state.tsv`);
      const status = readIf(task);
      const result = run('batch-park', id, blocked);
      assert.notEqual(result.status, 0, result.text);
      assert.match(result.text, new RegExp(`settled by A224.*deliver-step ${id} commit.*batch-cover ${id} delivery`));
      assert.equal(readIf(`${batch}/state.tsv`), state);
      assert.equal(readIf(task), status);
    }
    assert.match(run('batch-next').out, new RegExp(`^NEXT: deliver ${id} .*Trailer settled by A224`, 'm'));
    for (const ordinary of ['CI is red', 'HTTP trailers are missing', 'video trailer needs review', 'attribution of a licence', 'image attribution line missing on the licence page', 'photo attribution rules need a legal decision', 'the project commit hook refuses the approved message']) {
      assert.equal(run('batch-park', id, ordinary).status, 0);
      assert.match(readIf(`${batch}/state.tsv`), new RegExp(`${id}\\tparked\\t${ordinary}`));
      assert.equal(run('batch-park', id, '--clear').status, 0);
    }
    assert.equal(run('batch-park', id, 'CI is red').status, 0);
  }
});

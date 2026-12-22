// @ts-check
import assert from 'node:assert/strict';
import { before, beforeEach, describe, test } from 'node:test';
import { attributionParkReason } from '../../control-plane/agents/scripts/core/batch.mjs';
import { AB, batchApprove, binstall, bnew, fakeRun, fakes, gOk, mktask, put, readIf, rmSync, setHandoff, wtp } from './batch-lib.mjs';

const reason = 'delivery paused: commit trailer question (git.commit_trailer is Co-Authored-By: Claude; the session attribution asks for Co-Authored-By: Claude Haiku 5.5); user to decide';
const ordinary = 'CI is red';

test('A224 classifies attribution park wordings', () => {
  for (const wording of [
    reason,
    'CO-AUTHORED-BY',
    'commit_trailer',
    'commit message trailer conflict',
    'commit-trailer question',
    'commit attribution conflict: user to decide',
    'attribution conflict between session and config',
    'Co-authored by line conflict',
  ]) {
    assert.equal(attributionParkReason(wording), true, wording);
  }
  for (const wording of [
    ordinary,
    'HTTP trailers are missing',
    'video trailer needs review',
    'attribution of a licence',
    'image attribution line missing on the licence page',
    'photo attribution rules need a legal decision',
    'the project commit hook refuses the approved message',
  ]) {
    assert.equal(attributionParkReason(wording), false, wording);
  }
});

function fixture() {
  const fake = fakes();
  const dir = bnew();
  const id = 'T-2';
  const run = (/** @type {string[]} */ ...args) => AB(fake, dir, args);
  mktask(dir, id, 'COMPLEX');
  binstall(dir);
  const plan = run('batch-plan', 'all');
  assert.equal(plan.status, 0, plan.text);
  batchApprove(dir);
  fakeRun(fake, dir, id);
  const task = `${dir}/.agents/tasks/${id}.md`;
  const status = `${readIf(task)}
<!-- PROOFLINE-STATUS:BEGIN:${id} -->
- run: ${id}
- stage: CODE_DONE
<!-- PROOFLINE-STATUS:END:${id} -->
`;
  const wt = wtp(dir, id);
  const summary = `${wt}/.agents/local/deliver/${id}/SUMMARY.md`;
  const record = `${wt}/.agents/runs/${id}/RUN.yaml`;
  setHandoff(dir, id, 'DONE');
  const planning = readIf(record);
  const due = planning.replace('  state: PLANNING', '  state: CODE_DONE');
  gOk(wt, ['commit', '--allow-empty', '-m', 'Separate task worktree HEAD']);
  const head = gOk(wt, ['rev-parse', 'HEAD']);
  const main = gOk(dir, ['rev-parse', 'refs/heads/main']);
  assert.notEqual(head, main);
  const stateFile = `${dir}/.agents/local/batch/state.tsv`;
  const state = readIf(stateFile);
  const park = (/** @type {string} */ wording = reason) => run('batch-park', id, wording);
  const deliver = () => AB(fake, wt, ['deliver-step', id, 'commit']);
  return { dir, id, run, park, deliver, task, status, summary, record, planning, due, head, main, stateFile, state };
}

describe('A224 attribution parks through the CLI', () => {
  /** @type {ReturnType<typeof fixture>} */
  let f;
  before(() => { f = fixture(); });
  // Each scenario starts with the same task, batch state, run record and delivery plan.
  beforeEach(() => {
    put(f.task, f.status);
    put(f.stateFile, f.state);
    put(f.record, f.due);
    put(f.summary, `# Delivery
head: ${f.head}
steps: commit push
`);
  });

  test('allows a park when the delivery summary is missing or has no commit due at worktree HEAD', () => {
    rmSync(f.summary);
    assert.equal(f.park().status, 0, 'missing summary');
    const incomplete = [
      '# Delivery\n',
      `head: ${f.head}\nsteps: push\n`,
      'steps: commit push\n',
      `head: ${f.main}\nsteps: commit push\n`,
    ];
    for (const summary of incomplete) {
      put(f.summary, summary);
      assert.equal(f.park().status, 0, summary);
    }
  });

  test('allows a park until execution and handoff both reach the delivery states', () => {
    put(f.record, f.planning);
    assert.equal(f.park().status, 0, 'execution PLANNING, handoff DONE');
    put(f.record, f.due);
    setHandoff(f.dir, f.id, 'CODE_DONE');
    assert.equal(f.park().status, 0, 'execution CODE_DONE, handoff CODE_DONE');
  });

  test('refuses an attribution park without changing state or hiding the next delivery', () => {
    const result = f.park();
    assert.notEqual(result.status, 0, result.text);
    assert.match(result.text, new RegExp(`settled by A224.*deliver-step ${f.id} commit.*batch-cover ${f.id} delivery`));
    assert.equal(readIf(f.stateFile), f.state);
    assert.equal(readIf(f.task), f.status);
    assert.match(f.run('batch-next').out, new RegExp(`^NEXT: deliver ${f.id} .*Trailer settled by A224`, 'm'));
  });

  test('allows and clears an ordinary park while the commit is due', () => {
    assert.equal(f.park(ordinary).status, 0);
    assert.match(readIf(f.stateFile), new RegExp(`${f.id}\tparked\t${ordinary}`));
    assert.equal(f.park('--clear').status, 0);
    assert.equal(readIf(f.stateFile), f.state);
  });

  test('deliver-step stops without asking for batch-cover', () => {
    const stop = f.deliver();
    assert.notEqual(stop.status, 0, stop.text);
    assert.doesNotMatch(stop.text, /batch-cover/);
  });
});

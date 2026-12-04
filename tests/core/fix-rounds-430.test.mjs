// @ts-check
// A423 (issue 430): a test-only fix round records its GREEN and the durations of a removed test leave the measurement (AC-1, AC-2); `next` follows a `--re-review` with the reviewer's dispatch
// (AC-3); a fix round that only SECRETS opened is not a review round, is reported on a line of its own and has its own bound (AC-4 to AC-6). The GH-49 rows are replayed on the harness run.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { A, accepted, gfail, must, passAll, pipe, project, rec, refused, wclose, wev, wopen, worker } from '../lib/harness.mjs';

const RUN = '.agents/runs/LC';
const FULL = { cls: 'CRITICAL' };   // the full tier: REVIEW_PLAN, REVIEW_RULES, REVIEW_TESTS and SECURITY, as GH-49
before(() => { project(FULL); });   // warm the shared template
/** @param {string} d */
const ledger = (d) => readFileSync(`${d}/${RUN}/LEDGER.log`, 'utf8');
/** @param {string} d */
const next = (d) => A(d, ['next', 'LC']).out;
/** One window of the implementer: FILE gets TEXT (replaced), then the evidence of PHASE. @param {string} d @param {string} phase @param {string} res @param {string} file @param {string} text @param {{ ef?: string, durations?: string }} [o] */
function rewrite(d, phase, res, file, text, o = {}) {
  const w = wopen(d);
  writeFileSync(`${d}/${file}`, text);
  if (o.durations === undefined) wev(d, phase, res, o.ef ? { ef: o.ef } : {});
  else {
    const ef = phase === 'RED' ? `expected_failure: ${o.ef ?? 'the split tests fail: the old test still runs over its budget'}\n` : '';
    must(d, ['worker-evidence', 'LC', phase, res], { input: `command: node --test impl_test.txt\ntarget: impl.txt,impl_test.txt\n${ef}${phase === 'GREEN' ? `test_durations: ${o.durations}\n` : ''}`, role: 'implementer' });
  }
  wclose(d, w);
}

// ---- AC-4, AC-5, AC-6: SECRETS fix rounds --------------------------------------------------------------------------------------------------------

/** GH-49 gates/001-SECRETS.yaml: the first SECRETS gate fails on a test token. */
function secretsFailed() {
  const d = project(FULL);
  worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker(d, 'GREEN', 'pass', 'impl.txt', 'PLANTED_SECRET=ghs_TESTTOKEN0123456789');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  must(d, ['secret-scan', 'LC']);
  assert.equal(pipe(d, 'gate.SECRETS'), 'fail');
  return d;
}

test('AC-4, AC-5 (GH-49 seq 31 to 92): the SECRETS round is not a review round, the run uses its three review rounds in full, and the Facts block and the friction report state the SECRETS round apart', () => {
  const d = secretsFailed();
  const max = Number(pipe(d, 'max_fix_rounds'));
  assert.ok(max >= 2, 'the class allows at least two review rounds');
  assert.equal(pipe(d, 'fix_round'), '0', 'a content on which only SECRETS failed takes no review round');
  assert.match(next(d), /handoff LC IMPLEMENTING \(SECRETS fix round 1 of 2, not counted against max_fix_rounds; findings of: SECRETS\)/);
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  assert.match(ledger(d), /event=handoff:IMPLEMENTING .*detail=secrets_fix_round=1\n/);
  rewrite(d, 'FIX', 'pass', 'impl.txt', 'impl: lookup returns the stored value (token test-token-not-a-secret)\n');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  must(d, ['secret-scan', 'LC']);
  for (let round = 1; round <= max; round++) {
    gfail(d, 'REVIEW_PLAN', 'impl.txt');
    assert.equal(pipe(d, 'fix_round'), String(round), `review wave ${round} is review round ${round}`);
    assert.match(next(d), new RegExp(`handoff LC IMPLEMENTING \\(fix round ${round}; findings of: REVIEW_PLAN\\)`));
    must(d, ['handoff', 'LC', 'IMPLEMENTING']);
    worker(d, 'FIX', 'pass', 'impl.txt', `impl: fix of review wave ${round}`);
    must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  }
  gfail(d, 'REVIEW_PLAN', 'impl.txt');
  assert.ok(next(d).includes('next=agent.sh terminate LC FAILED (reason and evidence on stdin)\n'), next(d));
  refused(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'one review round more than the bound', `fix rounds exhausted (${max + 1} failing rounds, max_fix_rounds ${max})`);
  const facts = A(d, ['report-facts', 'LC']).out;
  assert.ok(facts.includes(`- Fix rounds: ${max} of ${max}\n- SECRETS fix rounds: 1 of 2 (not counted against max_fix_rounds)\n`), facts);
  accepted(A(d, ['friction', 'report', 'LC']), 'friction report');
  const fr = readFileSync(`${d}/.agents/local/friction/LC.md`, 'utf8');
  assert.ok(fr.includes(`- fix rounds used: ${max}\n- SECRETS fix rounds used (not counted against max_fix_rounds): 1\n`), fr);
});

test('AC-6: a SECRETS gate that keeps failing still stops, at review.max_secrets_fix_rounds (default 2, a config key), and the run ends FAILED with the SECRETS finding named', () => {
  const d = secretsFailed();
  for (const n of [1, 2]) {
    must(d, ['handoff', 'LC', 'IMPLEMENTING']);
    worker(d, 'FIX', 'pass', 'impl.txt', `PLANTED_SECRET=another${n}`);
    must(d, ['handoff', 'LC', 'IMPLEMENTED']);
    must(d, ['secret-scan', 'LC']);
  }
  assert.equal(pipe(d, 'fix_round'), '0', 'no review round was taken');
  assert.equal(pipe(d, 'secrets_fix_round'), '3', 'pipeline states the SECRETS rounds apart');
  assert.equal(pipe(d, 'max_secrets_fix_rounds'), '2');
  const nx = next(d);
  assert.match(nx, /terminate LC FAILED \(reason and evidence on stdin: SECRETS fix rounds exhausted \(3 SECRETS rounds, review\.max_secrets_fix_rounds 2\); open SECRETS finding: SECRETS-1 impl\.txt:\d+/);
  refused(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'a third SECRETS round', 'SECRETS fix rounds exhausted');
  refused(A(d, ['waive', 'LC', 'SECRETS-1', '--reason', 'the token is only a fixture value in a test file']), 'a SECRETS waiver at the bound', 'never waivable');
  accepted(A(d, ['terminate', 'LC', 'FAILED'], { input: 'reason: SECRETS fix rounds exhausted with the planted token still in impl.txt\nevidence: the SECRETS gate records and secret-scan output name SECRETS-1\n' }), 'terminate FAILED at the SECRETS bound');
  // the bound is a config key, read like review.max_fix_rounds
  const e = secretsFailed();
  writeFileSync(`${e}/.agents/config.yaml`, readFileSync(`${e}/.agents/config.yaml`, 'utf8').replace(/^ {2}max_secrets_fix_rounds: 2$/m, '  max_secrets_fix_rounds: 0'));
  refused(A(e, ['handoff', 'LC', 'IMPLEMENTING']), 'a SECRETS round over a bound of 0', 'SECRETS fix rounds exhausted (1 SECRETS rounds, review.max_secrets_fix_rounds 0)');
  refused(A(e, ['terminate', 'LC', 'BLOCKED'], { input: 'reason: x\nevidence: y\n' }), 'thin terminate', 'reason');
});

// ---- AC-3: next after --re-review ----------------------------------------------------------------------------------------------------------------------

const NOTES = 'REVIEW_TESTS-1|blocking|impl_test.txt:1|the recorded 4658.87 ms (budget 2000 ms) is stale: that test no longer exists|traced: build record';

test('AC-3 (GH-49 seq 208): after handoff IMPLEMENTED --re-review on an unchanged tree, next prints the tests reviewer dispatch and no fix round; a new record of the gate ends it', () => {
  const d = project(FULL);
  worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  passAll(d);
  rec(d, 'REVIEW_TESTS', 'FAIL', [NOTES]);
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED', '--re-review'], { input: 'reason: the build record of this tree no longer holds the removed test duration\n' }), 're-review');
  const nx = next(d);
  assert.match(nx, /^next=dispatch\.sh LC reviewer --focus tests$/m, nx);
  assert.doesNotMatch(nx, /handoff LC IMPLEMENTING \(fix round/, nx);
  rec(d, 'REVIEW_TESTS', 'PASS');
  assert.match(next(d), /handoff LC CODE_DONE/);
  // the reviewer's new FAIL is a finding again: a fix round
  rec(d, 'REVIEW_TESTS', 'FAIL', [NOTES]);
  assert.match(next(d), /handoff LC IMPLEMENTING \(fix round \d; findings of: REVIEW_TESTS\)/);
});

// ---- AC-1, AC-2: a test-only fix round ---------------------------------------------------------------------------------------------------------------

const OLD_TEST = "import { test } from 'node:test';\ntest('a pull request whose build result is unknown builds again', () => {});\n";
const SPLIT = "import { test } from 'node:test';\n" + ['unknown build builds again', 'publish only edits when the branch holds the target', 'a red build keeps sync-red', 'a stale title is repaired', 'a failed PATCH is retried'].map((t) => `test('${t}', () => {});\n`).join('');
const SPLIT_DURATIONS = 'unknown build builds again=812.4; publish only edits when the branch holds the target=640.1; a red build keeps sync-red=702.9; a stale title is repaired=533; a failed PATCH is retried=690.2';

/** The GH-49 state after the reopen: one test over its 2000 ms budget, REVIEW_TESTS failed on it, the lead reopened implementation for the fix round. */
function overBudget() {
  const d = project(FULL);
  rewrite(d, 'RED', 'fail', 'impl_test.txt', OLD_TEST, { durations: '', ef: 'the unknown-build test fails: lookup is not implemented in impl.txt yet' });
  rewrite(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value\n', { durations: 'a pull request whose build result is unknown builds again=4658.87' });
  const h = A(d, ['handoff', 'LC', 'IMPLEMENTED']);
  assert.equal(h.status, 0, h.text);
  assert.match(h.text, /BUDGET test "a pull request whose build result is unknown builds again" \(unit\) took 4658\.87 ms, over its 2000 ms test budget/);
  rec(d, 'REVIEW_TESTS', 'FAIL', [NOTES]);
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  return d;
}

test('AC-1: a fix round that splits the over-budget test and removes it records GREEN (after a RED of its own too), and the budget scan and the build record show only the new tests', () => {
  const d = overBudget();
  rewrite(d, 'RED', 'fail', 'impl_test.txt', SPLIT, { durations: '' });   // the implementer's RED of the test-only round (GH-49: GREEN was refused after it)
  const w = wopen(d);
  const g = A(d, ['worker-evidence', 'LC', 'GREEN', 'pass'], { input: `command: node --test impl_test.txt\ntarget: impl.txt,impl_test.txt\ntest_durations: ${SPLIT_DURATIONS}\n`, role: 'implementer' });
  wclose(d, w);
  assert.equal(g.status, 0, `GREEN of a test-only fix round refused: ${g.text}`);
  const h = A(d, ['handoff', 'LC', 'IMPLEMENTED']);
  assert.equal(h.status, 0, h.text);
  assert.doesNotMatch(h.text, /4658\.87|BUDGET/, 'the removed test still counts');
  assert.match(ledger(d), /event=test-measure .*tests=5 .*budget_findings=0 /);
  const scan = A(d, ['build-record', 'LC', 'scan'], { role: 'reviewer' }).out;
  assert.doesNotMatch(scan, /4658\.87|builds again"/, 'the review input still holds the removed test');
  assert.match(scan, /a failed PATCH is retried/);
});

test('AC-2: in the same project a fix round that changes an implementation file and no test, with no RED before the change, is refused GREEN as now', () => {
  const d = overBudget();
  // the implementation changes and the only RED of the round is recorded after the change (the test is the old one)
  rewrite(d, 'RED', 'fail', 'impl.txt', 'impl: lookup rewritten without a failing test first\n', { durations: '', ef: 'the unknown-build test fails on the old lookup before the rewrite' });
  const w = wopen(d);
  const g = A(d, ['worker-evidence', 'LC', 'GREEN', 'pass'], { input: 'command: node --test impl_test.txt\ntarget: impl.txt,impl_test.txt\ntest_durations: a pull request whose build result is unknown builds again=1200\n', role: 'implementer' });
  wclose(d, w);
  refused(g, 'GREEN for an implementation change without a RED before it', 'no implementation file changed since the RED record');
});

test('AC-1 boundary: a slow test that still exists in a file outside the scope, run by the same GREEN command, keeps its BUDGET finding', () => {
  const d = project(FULL);
  appendFileSync(`${d}/.git/info/exclude`, 'local/\n');
  mkdirSync(`${d}/local`, { recursive: true });
  writeFileSync(`${d}/local/other.test.mjs`, "import { test } from 'node:test';\ntest('an existing slow test outside the scope', () => {});\n");
  const w = wopen(d); writeFileSync(`${d}/impl_test.txt`, "import { test } from 'node:test';\ntest('lookup returns the value', () => {});\n");
  must(d, ['worker-evidence', 'LC', 'RED', 'fail'], { input: 'command: node --test impl_test.txt local/other.test.mjs\ntarget: impl.txt,impl_test.txt\nexpected_failure: the lookup test fails before the change\n', role: 'implementer' }); wclose(d, w);
  const g = wopen(d); writeFileSync(`${d}/impl.txt`, 'impl: lookup\n');
  must(d, ['worker-evidence', 'LC', 'GREEN', 'pass'], { input: 'command: node --test impl_test.txt local/other.test.mjs\ntarget: impl.txt,impl_test.txt\ntest_durations: lookup returns the value=100; an existing slow test outside the scope=4658.87\n', role: 'implementer' }); wclose(d, g);
  const h = A(d, ['handoff', 'LC', 'IMPLEMENTED']);
  assert.match(h.text, /BUDGET test "an existing slow test outside the scope" \(unit\) took 4658\.87 ms/, h.text);
});

// @ts-check
// A433 (issue 447): the test review converges. The deterministic control-plane parts are tested here:
//   AC-1  the plan's per-unit budget of the first round's whole-unit sweep (`per_unit:`) is counted by the control plane: a further mutant of a unit at its cap is refused
//   AC-2  the implementer sees the reviewer's mutants as one table (`build-record <ID> mutant-list`) and gets a copy of the content it may mutate and run (`build-record <ID> mutant-copy`)
//   AC-3  a finding the user waived is printed `waived (waivers/NNN)` in a later result file of the same gate, never `blocking` again, and the gate still decides on the record
//   AC-4  after the second REVIEW_TESTS round whose only open findings are surviving mutants on code the fix round did not change, the lead gets ONE question (another round, accept
//         the survivors with the user's words, or stop) and a fix round is refused until the user answers; a round that changed the mutated file is no such round
//   AC-5  the Facts block counts the fix rounds per reopen segment (`2 of 2, then 1 of 2 after reopen NNN`), not as one sum against the last bound
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { AS, approveAsUser, cleanEnv, gateStatus, pipe, project, rec, refused, say, useCoreRun } from '../lib/harness.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { accepted, reopened, rerun, warm } from './evidence-repair-lib.mjs';
import { A, failedRun, gfail, must, sayNow, worker } from './lifecycle-s2-lib.mjs';

useCoreRun(runCore);
const CRIT = { cls: 'CRITICAL' };   // max_fix_rounds 3 and REVIEW_TESTS, as T-1 (COMPLEX)
const SWEEP = { planExtra: '## Test review budget\n\n- units: 6\n- per_unit: 2\n' };
before(() => { warm([[]]); project(CRIT); project(SWEEP); });
const repo = path.join(import.meta.dirname, '../..');

const RUN = '.agents/runs/LC';
/** @param {string} d */
const facts = (d) => A(d, ['report-facts', 'LC']).out;
/** The fix-rounds line of the Facts block. @param {string} d */
const roundsLine = (d) => facts(d).split('\n').find((l) => l.startsWith('- Fix rounds: ')) ?? '';

// ---- AC-5 -----------------------------------------------------------------------------------------------------------------------------------------

test('AC-5: the Facts block counts the fix rounds per reopen segment, each against its own bound', () => {
  const d = failedRun();   // two fix rounds of max_fix_rounds 2, then FAILED
  assert.equal(roundsLine(d), '- Fix rounds: 2 of 2', 'one segment keeps the line it always had');
  must(d, ['request-approval', 'LC', 'reopen:LC']); sayNow(d, 'I approve the reopen of LC'); must(d, ['approve', 'LC', 'reopen:LC']);
  accepted(A(d, ['reopen', 'LC'], { input: 'reason: the budget decision was made and the verifier false alarm is fixed\n' }), 'approved reopen refused');
  const reopen = readdirSync(path.join(d, RUN, 'gates')).filter((n) => /^[0-9]{3}-REOPEN\.yaml$/.test(n)).pop()?.slice(0, 3);
  assert.match(reopen ?? '', /^[0-9]{3}$/);
  assert.equal(roundsLine(d), `- Fix rounds: 2 of 2, then 0 of 2 after reopen ${reopen}`, 'the reopen starts a new budget, and the line says so');
  gfail(d, 'QA', 'impl.txt'); must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  worker(d, 'FIX', 'pass', 'impl.txt', 'impl: third attempt'); must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  assert.equal(roundsLine(d), `- Fix rounds: 2 of 2, then 1 of 2 after reopen ${reopen}`, 'a round after the reopen is counted in its own segment, never as 3 of 2');
});

// ---- AC-3 -----------------------------------------------------------------------------------------------------------------------------------------

/** A confirmed hollow finding of the unit lookup. @param {string} id @param {string} name @param {string} summary */
const hollow = (id, name, summary) => ({ id, kind: 'hollow', verdict: 'confirmed', source_commit: 'abc1234', test: { file: 'impl_test.txt', name }, evidence: [{ path: `evidence/${id}.diff`, command: 'node --test impl_test.txt' }],
  observed: { unit: 'impl.txt:lookup', covering_tests: [name], surviving_mutants: [{ diff_path: `evidence/${id}.diff`, summary }] } });
/** A claim mutant the named test killed. @param {string} ac @param {string} name @param {string} mutant */
const killed = (ac, name, mutant) => ({ ac, test: name, mutant, outcome: 'killed', failure: 'assertion', killed_by: [`impl_test.txt: ${name}`], files: ['impl_test.txt'], command: 'node --test impl_test.txt' });
/** The T-1 round 1 shape: a test over its budget (waived by the user) and a hollow test. */
const OVER = 'blocking|impl_test.txt:1|over_budget: the plan test fast one took 2400 ms over its unit budget of 1000 ms|test_durations of the GREEN record; rule: test-slow';
const HOLLOW1 = 'blocking|impl_test.txt:1|F001: a unit mutant of lookup survived: slow one does not observe the stored value (hollow)|ran: node --test impl_test.txt against the mutant, it passed; rule: test-weak';

/** One tests review of the current tree, submitted through agent.sh submit with ROWS. @param {string} d @param {string[]} rows @param {string} agent */
function testsReview(d, rows, agent) {
  accepted(A(d, ['decide', 'LC', 'reviewer', '--focus', 'tests', '--agent-path']), 'the tests reviewer dispatch');
  if (!existsSync(path.join(d, '.agents/skills/test-trust'))) { mkdirSync(path.join(d, '.agents/skills'), { recursive: true }); cpSync(path.join(repo, 'skills/test-trust'), path.join(d, '.agents/skills/test-trust'), { recursive: true }); appendFileSync(path.join(d, '.git/info/exclude'), '.agents/skills/\n'); }
  const t = path.join(d, RUN, 'reviews/test-trust/tests');
  mkdirSync(t, { recursive: true });
  writeFileSync(path.join(t, 'REPORT.md'), `tests review ${agent}\n`);
  const fingerprint = A(d, ['fingerprint', 'LC']).out.trim();
  const doc = { mode: 'diff', fingerprint, evidence_pruned: true, gate: { result: 'FAIL', failing: ['F001'] },
    scope: { slug: 'diff', paths: ['.'], commit: 'abc1234', diff: { base: 'abc1234', thresholds: { repeat: 5, mutation_budget: 20, slow_ratio: 3 }, changed_units: ['impl.txt:lookup'], tests: ['slow one', 'fast one'], mutants_run: 2, not_examined: [],
      claims: [killed('AC-1', 'slow one', 'lookup returns the default'), killed('AC-2', 'fast one', 'lookup skips the cache refresh')] } },
    findings: [hollow('F001', 'slow one', 'lookup returns the default for a stored key')] };
  writeFileSync(path.join(t, 'findings.json'), `${JSON.stringify(doc, null, 1)}\n`);
  mkdirSync(path.join(d, RUN, 'scratch'), { recursive: true });
  writeFileSync(path.join(d, RUN, `scratch/rows-${agent}`), `${rows.join('\n')}\n`);
  const r = AS(d, 'reviewer', ['submit', 'LC', '--focus', 'tests', '--confidence', 'high', '--agent', agent, '--findings', `${RUN}/scratch/rows-${agent}`]);
  accepted(r, `the tests review ${agent}`);
  const raw = /\((results\/[0-9]{3}-reviewer\.result\.md)\)/.exec(r.out)?.[1] ?? '';
  return readFileSync(path.join(d, RUN, raw), 'utf8');
}

test('AC-3: a finding the user waived is printed waived (waivers/NNN) in the next result file of the gate, not blocking; an unwaived one stays blocking', () => {
  const d = reopened();
  accepted(rerun(d), 'durations re-recorded'); accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
  const first = testsReview(d, [HOLLOW1, OVER], 'r1');
  assert.match(first, /^\| REVIEW_TESTS-2 \| blocking \| impl_test\.txt:1 \| over_budget: /m, 'nothing is waived yet');
  approveAsUser(d, 'waive:REVIEW_TESTS-2', 'approve REVIEW_TESTS-2');
  accepted(A(d, ['waive', 'LC', 'REVIEW_TESTS-2', '--reason', 'the user accepts the slow plan test in writing']), 'the waiver of the over-budget test');
  const w = readdirSync(path.join(d, RUN, 'waivers')).find((x) => /^[0-9]{3}-REVIEW_TESTS-2\.yaml$/.test(x)) ?? '';
  assert.notEqual(w, '');
  const second = testsReview(d, [HOLLOW1, OVER], 'r2');
  assert.match(second, new RegExp(`^\\| REVIEW_TESTS-2 \\| waived \\(waivers/${w.slice(0, 3)}\\) \\| impl_test\\.txt:1 \\| over_budget: `, 'm'), `the waived finding is printed as waived:\n${second}`);
  assert.match(second, /^\| REVIEW_TESTS-1 \| blocking \| impl_test\.txt:1 \| F001: /m, 'the hollow test nobody waived stays blocking');
  const g = readdirSync(path.join(d, RUN, 'gates')).filter((x) => /-REVIEW_TESTS\.yaml$/.test(x)).sort().pop() ?? '';
  assert.match(readFileSync(path.join(d, RUN, 'gates', g), 'utf8'), /^finding: REVIEW_TESTS-2\|blocking\|impl_test\.txt:1\|/m, 'the record keeps the row blocking: the waiver decides on the record');
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail', 'the hollow test still fails the gate');
});

// ---- AC-4 -----------------------------------------------------------------------------------------------------------------------------------------

/** @param {string} d */
const next = (d) => A(d, ['next', 'LC']).out;
/** The lead asks in the session the user answers in. @param {string} d */
const askSurvivors = (d) => A(d, ['ask', 'LC', '--survivors'], { env: { CLAUDE_CODE_SESSION_ID: 's1' } });
/**
 * One REVIEW_TESTS round on the current tree: findings.json names one confirmed hollow finding of the unit UNIT (its surviving mutant), and the record carries its row.
 * @param {string} d @param {string} unit `file:name` @param {string} what the surviving mutant
 */
function survivorRound(d, unit, what) {
  const t = path.join(d, RUN, 'reviews/test-trust/tests');
  mkdirSync(t, { recursive: true });
  const fingerprint = A(d, ['fingerprint', 'LC']).out.trim();
  writeFileSync(path.join(t, 'findings.json'), `${JSON.stringify({ mode: 'diff', fingerprint, findings: [{ id: 'F001', kind: 'hollow', verdict: 'confirmed', test: { file: 'impl_test.txt', name: 't' },
    observed: { unit, covering_tests: ['t'], surviving_mutants: [{ diff_path: 'evidence/F001.diff', summary: what }] } }] })}\n`);
  rec(d, 'REVIEW_TESTS', 'FAIL', [`REVIEW_TESTS-1|blocking|impl_test.txt:1|F001: a unit mutant survived: ${what} (hollow)|ran: node --test impl_test.txt against the mutant, it passed; rule: test-weak`], { confidence: 'high' });
}
/** A fix round that changes FILE only. @param {string} d @param {string} file @param {string} line */
function fixOnly(d, file, line) { must(d, ['handoff', 'LC', 'IMPLEMENTING']); worker(d, 'FIX', 'pass', file, line); must(d, ['handoff', 'LC', 'IMPLEMENTED']); }
/** The user's reply to question N as the prompt hook records it. @param {string} d @param {string} text @param {string} n */
function userAnswers(d, text, n) {
  const s = say(d, text);
  /** @type {Buffer[]} */ const out = [];
  const io = { env: cleanEnv({}), cwd: d, scriptPath: `${d}/.agents/scripts/proofline-core.mjs`, stdout: { write: (/** @type {Buffer} */ b) => out.push(b) }, stderr: { write: (/** @type {Buffer} */ b) => out.push(b) }, promptCapture: { session: 's1', time: s.time, sha256: s.sha256, text } };
  assert.equal(runCore(['answer', 'LC', n, '--captured'], /** @type {any} */ (io)), 0, Buffer.concat(out).toString());
}
/** T-1 after round 1 (product code fixed): rounds that each find a surviving mutant of another unit while the fix rounds add tests only. */
function staleRuns() {
  const d = project(CRIT);
  worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  survivorRound(d, 'impl.txt:lookup', 'lookup ignores the size limit');          // round 1: the first review, nothing to compare with
  fixOnly(d, 'impl_test.txt', 'test: the size limit');
  survivorRound(d, 'impl.txt:pngSize', 'pngSize skips the IHDR type check');     // round 2: impl.txt unchanged by the fix round: stale 1
  return d;
}

test('AC-4: after the second stale round the lead gets one question, the fix round is refused until the user answers, and "one more fix round" allows exactly one more', () => {
  const d = staleRuns();
  assert.doesNotMatch(next(d), /--survivors/, 'one stale round asks nothing');
  fixOnly(d, 'impl_test.txt', 'test: the IHDR type');
  survivorRound(d, 'impl.txt:isCard', 'isCard accepts a missing title');           // round 3: stale 2
  assert.match(next(d), /^.*agent\.sh ask LC --survivors .*2 REVIEW_TESTS rounds found only surviving mutants on code their fix round did not change/m, next(d));
  refused(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'a silent third round', "needs the user's answer first (agent.sh ask LC --survivors)");
  accepted(askSurvivors(d), 'the survivors question');
  const q = readFileSync(path.join(d, RUN, 'questions/001.md'), 'utf8');
  assert.match(q, /^trigger: survivors$/m);
  assert.match(q, /^ {3}FOLLOWUP: REVIEW_TESTS-1 gate=REVIEW_TESTS record=[0-9]{3}-REVIEW_TESTS\.yaml at=impl_test\.txt:1 \| surviving mutant on impl\.txt, unchanged since the previous round: F001: /m, q);
  assert.match(q, /options: "one more fix round" \| "accept as follow-up notes" \| "stop"/);
  refused(askSurvivors(d), 'a second question for the same findings', 'already asked');
  refused(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'a round while the question waits', 'agent.sh questions LC');
  assert.equal(pipe(d, 'max_fix_rounds'), '2', 'the two review rounds are spent when the question is asked');
  userAnswers(d, 'one more fix round', '1');
  assert.equal(pipe(d, 'max_fix_rounds'), '3', 'asked with the rounds spent, "one more fix round" adds exactly that round (as A423)');
  assert.doesNotMatch(next(d), /--survivors|questions LC/, next(d));
  fixOnly(d, 'impl_test.txt', 'test: a missing title');
  survivorRound(d, 'impl.txt:fitSize', 'fitSize allows 4 lines where 3 are the limit');   // round 4: stale 3, asked again
  assert.match(next(d), /agent\.sh ask LC --survivors .*3 REVIEW_TESTS rounds/, next(d));
});

test('AC-4: asked while rounds are left, "one more fix round" is the next of those rounds: the bound and the Facts line stay at the class bound', () => {
  const d = project(CRIT);
  writeFileSync(`${d}/.agents/config.yaml`, readFileSync(`${d}/.agents/config.yaml`, 'utf8').replace(/^ {2}max_fix_rounds: 2$/m, '  max_fix_rounds: 3'));
  worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  survivorRound(d, 'impl.txt:lookup', 'lookup ignores the size limit');
  fixOnly(d, 'impl_test.txt', 'test: the size limit');
  survivorRound(d, 'impl.txt:pngSize', 'pngSize skips the IHDR type check');
  fixOnly(d, 'impl_test.txt', 'test: the IHDR type');
  survivorRound(d, 'impl.txt:isCard', 'isCard accepts a missing title');
  assert.equal(pipe(d, 'max_fix_rounds'), '3', 'the project bound of three rounds');
  accepted(askSurvivors(d), 'the survivors question, one round still left');
  userAnswers(d, 'one more fix round', '1');
  assert.equal(pipe(d, 'max_fix_rounds'), '3', 'the answer opens the round that was left, it adds none');
  assert.match(roundsLine(d), / of 3$/, roundsLine(d));
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'the third round');
});

test('AC-4: "accept as follow-up notes" waives exactly the listed survivors with the user\'s words; "stop" ends the run', () => {
  const d = staleRuns();
  fixOnly(d, 'impl_test.txt', 'test: the IHDR type');
  survivorRound(d, 'impl.txt:isCard', 'isCard accepts a missing title');
  const t = path.join(path.dirname(d), `${path.basename(d)}-stop`);
  cpSync(d, t, { recursive: true });
  accepted(askSurvivors(d), 'the survivors question');
  userAnswers(d, 'accept as follow-up notes', '1');
  assert.match(next(d), /^.*agent\.sh waive LC REVIEW_TESTS-1 .*a surviving mutant the user accepted in questions\/001\.answer\.md/m, next(d));
  accepted(A(d, ['waive', 'LC', 'REVIEW_TESTS-1']), 'the waiver the user\'s answer carries');
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'waived');
  accepted(askSurvivors(t), 'the survivors question');
  userAnswers(t, 'stop', '1');
  assert.match(next(t), /agent\.sh terminate LC FAILED \(reason and evidence on stdin: the user chose stop in questions\/001\.answer\.md/, next(t));
});

test('AC-4: a round whose fix changed the mutated file is no stale round: no question, and no refusal for it', () => {
  const d = staleRuns();
  fixOnly(d, 'impl.txt', 'impl: the IHDR type check');                         // the fix round changes the product file
  survivorRound(d, 'impl.txt:isCard', 'isCard accepts a missing title');
  assert.doesNotMatch(next(d), /--survivors/, next(d));
  refused(askSurvivors(d), 'a question that is not due', 'not due');
  assert.doesNotMatch(A(d, ['handoff', 'LC', 'IMPLEMENTING']).text, /surviving mutants|--survivors/, 'the fix round is not held for the survivors question (the rounds bound still holds)');
});

// ---- AC-1, AC-2 -----------------------------------------------------------------------------------------------------------------------------------

/** @param {string} d @param {string[]} args @param {string} [role] */
const BR = (d, args, role = 'reviewer') => A(d, ['build-record', 'LC', ...args], { role });

test('AC-1: the plan\'s per_unit cap bounds the whole-unit sweep per unit; a re-run of a recorded mutant is no new one', () => {
  const d = project(SWEEP);
  for (const m of ['L1.cmp-up', 'L1.cmp-down']) accepted(BR(d, ['mutant-record', 'impl.txt', m, 'killed', '--unit', 'impl.txt:fitSize']), m);
  refused(BR(d, ['mutant-record', 'impl.txt', 'L1.lit', 'survived', '--unit', 'impl.txt:fitSize']), 'a third mutant of the unit', 'unit impl.txt:fitSize has used its 2 mutants (PLAN ## Test review budget per_unit)');
  accepted(BR(d, ['mutant-record', 'impl.txt', 'L1.cmp-up', 'survived', '--unit', 'impl.txt:fitSize']), 'the same mutant again');
  accepted(BR(d, ['mutant-record', 'impl.txt', 'L1.lit', 'survived', '--unit', 'impl.txt:cardTree']), 'another unit has its own cap');
  assert.match(BR(d, ['mutant-summary']).out, /^PER UNIT: at most 2 mutants per unit/m);
});

test('AC-2: the implementer reads the reviewer\'s mutants as one table and gets a copy of the content under review it may mutate', () => {
  const d = project(SWEEP);
  worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
  accepted(BR(d, ['mutant-record', 'impl.txt', 'L1.cmp-up', 'killed', '--unit', 'impl.txt:fitSize']), 'killed');
  accepted(BR(d, ['mutant-record', 'impl.txt', 'L1.cmp-down', 'survived', '--unit', 'impl.txt:fitSize']), 'survived');
  const list = BR(d, ['mutant-list'], 'implementer');
  accepted(list, 'the implementer reads the list');
  assert.match(list.out, /^MUTANTS: 2 recorded by the tests reviewer/m);
  assert.match(list.out, /^impl\.txt impl\.txt:fitSize L1\.cmp-down survived base current diff missing$/m, list.out);
  assert.match(list.out, /^impl\.txt impl\.txt:fitSize L1\.cmp-up killed base current diff missing$/m, list.out);
  const copy = BR(d, ['mutant-copy'], 'implementer');
  accepted(copy, 'the mutation copy');
  assert.match(copy.out, /^mutation copy: \.agents\/runs\/LC\/scratch\/mutant-copy\//m);
  const c = path.join(d, RUN, 'scratch/mutant-copy');
  assert.equal(readFileSync(path.join(c, 'impl.txt'), 'utf8'), readFileSync(path.join(d, 'impl.txt'), 'utf8'), 'the copy holds the uncommitted content under review');
  assert.ok(!existsSync(path.join(c, '.agents')), 'the control plane is not copied');
  const fp = A(d, ['fingerprint', 'LC']).out;
  writeFileSync(path.join(c, 'impl.txt'), 'mutated\n');
  assert.equal(A(d, ['fingerprint', 'LC']).out, fp, 'a mutant in the copy does not change the content under review');
  worker(d, 'FIX', 'pass', 'impl_test.txt', 'test: the lower limit');
  assert.match(BR(d, ['mutant-list'], 'implementer').out, /^impl\.txt impl\.txt:fitSize L1\.cmp-down survived base changed diff missing$/m, 'a changed test makes the recorded result stale');
});

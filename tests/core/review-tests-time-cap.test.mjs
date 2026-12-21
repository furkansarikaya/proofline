// @ts-check
// A402 (issue 394): a tests review that reaches its minutes cap records the claim mutants it ran and lists the rest as not mutated; the user accepts that list ONCE (a waiver of the one
// row the control plane adds), which never covers a survivor, an error kill, SECRETS or SECURITY; and the plan approval request states the expected minutes before the review starts.
// The clock is the `epoch=` of sealed ledger rows, moved by backdating the dispatch row (the ledger re-chained); no test reads a clock or waits.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { effectiveThresholds } from '../../skills/test-trust/scripts/gate.mjs';
import { reviewEstimateLine } from '../../control-plane/agents/scripts/core/testreviewbudget.mjs';
import { A, AS, approveAsUser, gateStatus, gfail, must, project, refused } from '../lib/harness.mjs';
import { accepted, rec, reopened, rerun, warm } from './evidence-repair-lib.mjs';

before(() => warm([[]]));

const repo = path.join(import.meta.dirname, '../..');
const RUN = '.agents/runs/LC';
const LEDGER = (/** @type {string} */ d) => path.join(d, RUN, 'LEDGER.log');
/** Move the rows that match back by SECONDS and re-chain the ledger, as a run that started that much earlier would have written it. @param {string} d @param {RegExp} which @param {number} seconds */
function backdate(d, which, seconds) {
  const lines = readFileSync(LEDGER(d), 'latin1').replace(/\n+$/, '').split('\n');
  let prev = 'genesis';
  const out = lines.map((l) => {
    let x = which.test(l) ? l.replace(/ epoch=([0-9]+) /, (_, e) => ` epoch=${Number(e) - seconds} `) : l;
    x = x.replace(/^(seq=[0-9]+) prev=\S+ /, `$1 prev=${prev} `);
    prev = createHash('sha256').update(Buffer.from(x, 'latin1')).digest('hex');
    return x;
  });
  writeFileSync(LEDGER(d), Buffer.from(`${out.join('\n')}\n`, 'latin1'));
}
const DISPATCH_ROW = /event=decide .*detail=[0-9]{3}-reviewer-tests\.decision /;

/** A claim mutant run on the file the plan maps to its criterion (PLAN of evidence-repair-lib: AC-1 and AC-2 on impl_test.txt). @param {string} ac @param {string} name @param {Record<string, unknown>} [over] */
const claim = (ac, name, over = {}) => ({ ac, test: name, mutant: 'lookup returns undefined for a stored key without throwing', outcome: 'killed', failure: 'assertion', killed_by: [`impl_test.txt: ${name}`], files: ['impl_test.txt'], command: 'node --test impl_test.txt', ...over });
/** The tests review of the run after the cap: AC-1 mutated, AC-2 not mutated (time cap). @param {string} d @param {{ claims?: unknown[], findings?: unknown[], failing?: string[] }} [o] */
function review(d, o = {}) {
  if (!existsSync(path.join(d, '.agents/skills/test-trust'))) { mkdirSync(path.join(d, '.agents/skills'), { recursive: true }); cpSync(path.join(repo, 'skills/test-trust'), path.join(d, '.agents/skills/test-trust'), { recursive: true }); appendFileSync(path.join(d, '.git/info/exclude'), '.agents/skills/\n'); }
  const t = path.join(d, RUN, 'reviews/test-trust/tests');
  mkdirSync(t, { recursive: true });
  writeFileSync(path.join(t, 'REPORT.md'), 'tests review: the minutes cap stopped the claim mutants after AC-1\n');
  const doc = { mode: 'diff', fingerprint: 'a'.repeat(40), evidence_pruned: true, gate: { result: 'FAIL', failing: o.failing ?? [] },
    scope: { slug: 'diff', paths: ['.'], commit: 'abc1234', diff: { base: 'abc1234', thresholds: { repeat: 5, mutation_budget: 20, slow_ratio: 3 }, changed_units: ['impl.txt:lookup'], tests: ['slow one', 'fast one'], mutants_run: 1, not_examined: [],
      claims: o.claims ?? [claim('AC-1', 'slow one')], not_mutated: [{ ac: 'AC-2', reason: 'time cap' }] } },
    findings: o.findings ?? [] };
  writeFileSync(path.join(t, 'findings.json'), `${JSON.stringify(doc, null, 1)}\n`);
}
let n = 0;
/** @param {string} d @param {string[]} [rows] the reviewer's own finding rows */
function submit(d, rows = []) {
  const extra = [];
  if (rows.length > 0) { mkdirSync(path.join(d, RUN, 'scratch'), { recursive: true }); writeFileSync(path.join(d, RUN, 'scratch/rows'), `${rows.join('\n')}\n`); extra.push('--findings', `${RUN}/scratch/rows`); }
  return AS(d, 'reviewer', ['submit', 'LC', '--focus', 'tests', '--confidence', 'high', '--agent', `tc${++n}`, ...extra]);
}
/** The run with a recorded tests reviewer dispatch and one recorded mutant result. */
function dispatched() {
  const d = reopened();
  accepted(rerun(d), 'durations re-recorded'); accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
  accepted(A(d, ['decide', 'LC', 'reviewer', '--focus', 'tests', '--agent-path']), 'the tests reviewer dispatch');
  must(d, ['build-record', 'LC', 'mutant-record', 'impl.txt', 'c1', 'killed', '--unit', 'impl.txt:lookup'], { role: 'reviewer' });
  return d;
}
const record = (/** @type {string} */ d) => { const g = path.join(d, RUN, 'gates'); const last = readdirSync(g).filter((x) => /-REVIEW_TESTS\.yaml$/.test(x)).sort().pop(); return readFileSync(path.join(g, String(last)), 'utf8'); };
const nmId = (/** @type {string} */ d) => /^finding: (REVIEW_TESTS-[0-9]+)\|blocking\|[^|]*\|NOT MUTATED: /m.exec(record(d))?.[1] ?? '';
const REASON = 'the user accepts the criteria the minutes cap left without a claim mutant';

test('A402 AC-3: the cap reached after AC-1; the one not-mutated row is accepted once by the user; the run goes on with the same cap', () => {
  const d = dispatched();
  review(d);
  refused(submit(d), 'a not-mutated list while the clock is under the cap', 'the minutes cap is not reached (0 of 120 minutes of mutant work');
  backdate(d, DISPATCH_ROW, 121 * 60);                          // 121 minutes of mutant work in this dispatch
  accepted(submit(d), 'the tests review with 1 claim and 1 not-mutated criterion');
  assert.match(record(d), /^finding: REVIEW_TESTS-1\|blocking\|reviews\/test-trust\/tests\/findings\.json\|NOT MUTATED: 1 of 2 criteria not mutated \(time cap\): AC-2\|agent\.sh submit /m);
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail', 'not PASS until the user answers');
  const fid = nmId(d);
  refused(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'a fix round past the cap', 'test review cap reached');
  const qd = path.join(d, RUN, 'questions');
  assert.match(readFileSync(path.join(qd, readdirSync(qd).sort().pop() ?? ''), 'utf8'), new RegExp(`\\(d\\) accept the criteria left without a claim mutant \\(1 of 2 criteria not mutated \\(time cap\\): AC-2\\) once, by approving the waiver of ${fid}`));
  approveAsUser(d, `waive:${fid}`, `approve ${fid}`);              // ONE approval, from the user's own message
  const w = A(d, ['waive', 'LC', fid, '--reason', REASON]);
  accepted(w, 'waive');
  assert.match(w.out, /REVIEW_TESTS: 1 of 2 criteria not mutated: AC-2: not mutated, accepted by the user/);
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'waived');
  const wf = readdirSync(path.join(d, RUN, 'waivers')).filter((x) => x.endsWith('.yaml'));
  assert.match(readFileSync(path.join(d, RUN, 'waivers', wf[0]), 'utf8'), /^not_mutated: "1 of 2 criteria not mutated \(time cap\): AC-2: not mutated, accepted by the user"$/m);
  assert.doesNotMatch(readFileSync(path.join(d, RUN, 'PLAN.md'), 'utf8'), /## Test review budget/, 'no larger cap was needed');
  refused(A(d, ['waive', 'LC', fid, '--reason', REASON]), 'a second waiver with the consumed approval');
  // the acceptance counts only while SECURITY does not fail: re-checked where the waiver is counted, not only when it was written
  gfail(d, 'SECURITY', 'impl.txt');
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail', 'a later SECURITY finding voids the acceptance');
});

const HOLLOW = { id: 'F001', kind: 'hollow', verdict: 'confirmed', source_commit: 'abc1234', test: { file: 'impl_test.txt', name: 'slow one' }, evidence: [{ path: 'evidence/c1.diff', command: 'node --test impl_test.txt' }],
  observed: { unit: 'impl.txt:lookup', covering_tests: ['slow one'], surviving_mutants: [{ diff_path: 'evidence/c1.diff', summary: 'lookup returns undefined' }] } };

test('A402 AC-3 (security review PoC): a survivor the result does not carry as its own row is refused, so the waiver of the not-mutated row can never clear it', () => {
  const d = dispatched();
  backdate(d, DISPATCH_ROW, 121 * 60);
  review(d, { claims: [claim('AC-1', 'slow one', { outcome: 'survived', failure: 'none', killed_by: [] })], findings: [HOLLOW], failing: ['F001'] });
  refused(submit(d), 'the tests review with only the control plane\'s not-mutated row', 'failing finding(s) F001 that the result does not carry');
  refused(submit(d, ['blocking|impl_test.txt:1|some other defect of the tests|ran: node --test impl_test.txt; rule: test-weak']), 'a blocking row that does not name F001', 'failing finding(s) F001');
  // review round 2: the id counts only at the start of the finding text, never in the path column; and a reviewer row may not imitate the not-mutated row (it would share its waiver group)
  refused(submit(d, ['blocking|F001|lookup returns undefined for a stored key|ran: node --test impl_test.txt; rule: test-weak']), 'F001 only in the path column', 'failing finding(s) F001');
  refused(submit(d, ['blocking|F001|NOT MUTATED: 1 of 2 criteria not mutated (time cap): AC-2|scan: claim AC-1 survived; rule: test-weak']), 'a reviewer row that imitates the not-mutated row', 'may not say "not mutated"');
  assert.equal(readdirSync(path.join(d, RUN)).includes('gates') ? readdirSync(path.join(d, RUN, 'gates')).filter((x) => /-REVIEW_TESTS\.yaml$/.test(x)).every((x) => !/NOT MUTATED/.test(readFileSync(path.join(d, RUN, 'gates', x), 'utf8'))) : true, true, 'no record with the not-mutated row was written');
});

test('A402 AC-3: a survivor next to the list keeps the gate failed after the acceptance; a result with 0 claims is refused', () => {
  const d = dispatched();
  backdate(d, DISPATCH_ROW, 121 * 60);
  review(d, { claims: [], findings: [] });
  refused(submit(d), 'a result with 0 recorded claims', 'a result with 0 claims is refused');
  review(d, { claims: [claim('AC-1', 'slow one', { outcome: 'survived', failure: 'none', killed_by: [] })], findings: [HOLLOW], failing: ['F001'] });
  accepted(submit(d, ['blocking|impl_test.txt:1|F001: the claim mutant of AC-1 survived: slow one does not observe the criterion (hollow)|ran: node --test impl_test.txt against the mutant, it passed; rule: test-weak']), 'the review with a survivor and the list');
  const fid = nmId(d);
  approveAsUser(d, `waive:${fid}`, `approve ${fid}`);
  accepted(A(d, ['waive', 'LC', fid, '--reason', REASON, '--group']), 'the list is accepted (--group too: the not-mutated row is never in a group)');
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail', 'the survivor is its own finding: the acceptance of the list does not cover it');
});

for (const g of ['SECURITY', 'SECRETS']) {
  test(`A402 AC-3: the list is not accepted while ${g} fails`, () => {
    const d = dispatched();
    backdate(d, DISPATCH_ROW, 121 * 60);
    review(d);
    accepted(submit(d), 'the tests review');
    if (g === 'SECURITY') gfail(d, g, 'impl.txt');                // an exploitable finding on the same content
    else {
      // the harness's scanner stub is replaced by one that reports a finding (`path:line:rule`, exit 1 = found), so SECRETS fails on the same content
      writeFileSync(path.join(d, '.agents/scripts/secret-scan.sh'), '#!/bin/sh\necho impl.txt:1:planted-secret\nexit 1\n', { mode: 0o755 });
      const s = A(d, ['secret-scan', 'LC']);
      assert.equal(gateStatus(d, 'SECRETS'), 'fail', s.text);
    }
    const fid = nmId(d);
    approveAsUser(d, `waive:${fid}`, `approve ${fid}`);
    refused(A(d, ['waive', 'LC', fid, '--reason', REASON]), `accepting the list next to a ${g} finding`, `cannot be accepted while ${g} fails`);
    assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail');
  });
}

// ---- A407: a review dispatched by this version gives every claim the narrow form ---------------------------------------------------------------

/** A finished tests review with both claims killed and no not-mutated list (gate PASS). @param {string} d @param {unknown[]} claims */
function fullReview(d, claims) {
  review(d);
  const f = path.join(d, RUN, 'reviews/test-trust/tests/findings.json');
  const doc = JSON.parse(readFileSync(f, 'utf8'));
  doc.gate = { result: 'PASS', failing: [] }; doc.scope.diff.claims = claims; doc.scope.diff.mutants_run = claims.length; delete doc.scope.diff.not_mutated;
  writeFileSync(f, `${JSON.stringify(doc, null, 1)}\n`);
}
/** The older form: no files, command or scope; each kill names the test the plan quotes. @param {string} ac @param {string} name */
const fieldless = (ac, name) => ({ ac, test: name, mutant: 'lookup returns undefined for a stored key without throwing', outcome: 'killed', failure: 'assertion', killed_by: [name] });

test('A407: a review the control plane dispatched (its decide row says claims=narrow) is refused when a claim has no files and command, and accepted in the narrow form', () => {
  const d = dispatched();
  assert.match(readFileSync(LEDGER(d), 'latin1'), /event=decide .*detail=[0-9]{3}-reviewer-tests\.decision [^\n]* claims=narrow signals=/, 'the dispatch row carries the form');
  fullReview(d, [fieldless('AC-1', 'slow one'), fieldless('AC-2', 'fast one')]);
  const r = submit(d);
  refused(r, 'a fresh review with fieldless claims', 'AC-1: a claim names the files PLAN ## Tests maps to it');
  assert.match(r.text, /AC-2: a claim names the files PLAN ## Tests maps to it/, 'every claim is held to the narrow form');
  // one narrow claim does not carry a fieldless one
  fullReview(d, [claim('AC-1', 'slow one'), fieldless('AC-2', 'fast one')]);
  refused(submit(d), 'one fieldless claim next to a narrow one', 'AC-2: a claim names the files PLAN ## Tests maps to it');
  // a whole-suite claim needs its reason in every claim of the review
  fullReview(d, [claim('AC-1', 'slow one'), claim('AC-2', 'fast one', { files: undefined, scope: 'full-suite', command: 'node --test' })]);
  refused(submit(d), 'a whole-suite claim with no reason', 'AC-2: a whole-suite claim (scope full-suite) needs "reason"');
  fullReview(d, [claim('AC-1', 'slow one'), claim('AC-2', 'fast one', { files: undefined, scope: 'full-suite', command: 'node --test', reason: 'impl_test.txt cannot be selected alone by this runner' })]);
  accepted(submit(d), 'the narrow form with a reasoned whole-suite claim');
});

test('A407: an installed test-trust copy older than --narrow-claims is refused with a message that names the old copy and proofline upgrade', () => {
  const d = dispatched();
  fullReview(d, [claim('AC-1', 'slow one'), claim('AC-2', 'fast one')]);
  // the 0.0.227 validator: it knows no --narrow-claims and answers with its usage line, exit 2
  const v = path.join(d, '.agents/skills/test-trust/scripts/validate-findings.mjs');
  writeFileSync(v, readFileSync(v, 'utf8').replace('const narrow = argv.includes("--narrow-claims");\n  argv = argv.filter((a) => a !== "--narrow-claims");\n', ''));
  const r = submit(d);
  refused(r, 'a tests review checked by an old skill copy', 'the installed test-trust copy is older than the control plane');
  assert.match(r.text, /proofline upgrade/);
});

test('A407: a run with no narrow dispatch row (a past record, the Core invariant fixtures) is still read in the older fieldless form', () => {
  const d = reopened();
  accepted(rerun(d), 'durations re-recorded'); accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
  assert.doesNotMatch(readFileSync(LEDGER(d), 'latin1'), /claims=narrow/);
  fullReview(d, [fieldless('AC-1', 'slow one'), fieldless('AC-2', 'fast one')]);
  accepted(submit(d), 'the older form without a narrow dispatch');
});

// ---- AC-4: the plan-stage estimate -----------------------------------------------------------------------------------------------------------

const PLAN28 = `\n## Tests\n\n${Array.from({ length: 28 }, (_, i) => `- AC-${i + 1}: \`tests/f${i % 7}.test.mjs\` "t${i + 1}" — case ${i + 1} (test_kind: unit)`).join('\n')}\n`;
/** 28 recorded tests, 4 per file: each file 4 x DUR ms. @param {number} ms */
const durs = (ms) => new Map(Array.from({ length: 28 }, (_, i) => [`t${i + 1}`, ms]));

test('A402 AC-4: the estimate line: 28 criteria, 7 files, the minutes from the recorded durations, the cap; above the cap it names ## Test review budget; no line without ## Tests', () => {
  // each criterion runs its file once: 28 criteria x (4 tests x 30 s) = 56 minutes
  assert.equal(reviewEstimateLine(PLAN28, durs(30000), 120), '   test review estimate: 28 criteria in 7 test files, about 56 minutes of claim mutant runs by the recorded durations of those files; cap 120 minutes');
  assert.match(reviewEstimateLine(PLAN28, durs(30000), 45), /about 56 minutes .*; cap 45 minutes: the estimate is above the cap; raise minutes in the plan's ## Test review budget/);
  // a file with no recorded test takes the median of the others; nothing recorded at all is unknown, never a guess
  const some = new Map([...durs(30000)].filter(([k]) => !['t1', 't8', 't15', 't22'].includes(k)));
  assert.match(reviewEstimateLine(PLAN28, some, 120), /about 56 minutes/);
  assert.match(reviewEstimateLine(PLAN28, new Map(), 120), /28 criteria in 7 test files, no recorded duration for those files yet \(estimate unknown; it is advisory\); cap 120 minutes$/);
  assert.equal(reviewEstimateLine('\n## Verification commands\n\n- `npm test`\n', durs(1), 120), '');
});

test('A402 AC-4: the plan approval request prints the estimate before the tests review starts, from the recorded GREEN durations', () => {
  const d = project({ topology: 'orchestrated', cls: 'COMPLEX', autonomy: 'manual', planExtra: `${PLAN28}\n## Test review budget\n\n- minutes: 45\n` });
  const ev = path.join(d, '.agents/runs/OLD/worker-evidence');
  mkdirSync(ev, { recursive: true });
  writeFileSync(path.join(ev, 'GREEN-1.yaml'), `phase: GREEN\nresult: pass\ncommand: npm test\ntest_durations: ${Array.from({ length: 28 }, (_, i) => `t${i + 1}=30000`).join('; ')}\n`);
  const r = A(d, ['request-approval', 'LC', 'plan']);
  accepted(r, 'request-approval plan');
  assert.match(r.out, /^ {3}test review estimate: 28 criteria in 7 test files, about 56 minutes of claim mutant runs by the recorded durations of those files; cap 45 minutes: the estimate is above the cap; raise minutes in the plan's ## Test review budget/m);
  const e = project({ topology: 'orchestrated', cls: 'COMPLEX', autonomy: 'manual' });
  assert.doesNotMatch(A(e, ['request-approval', 'LC', 'plan']).out, /test review estimate/, 'no line when the plan has no ## Tests criteria');
});

test('A483: a capped tests review reports its result and the measurement limit', () => {
  const d = reopened();
  accepted(rerun(d), 'durations re-recorded');
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
  fullReview(d, [claim('AC-1', 'slow one'), claim('AC-2', 'fast one')]);
  const dir = path.join(d, RUN, 'reviews/test-trust/tests');
  const f = path.join(dir, 'findings.json');
  const doc = JSON.parse(readFileSync(f, 'utf8'));
  const budget = doc.scope.diff.thresholds.mutation_budget;
  writeFileSync(path.join(dir, 'mutants.count'), String(budget));
  const plan = path.join(d, RUN, 'PLAN.md');
  const original = readFileSync(plan);
  writeFileSync(plan, original.toString().replace(/^## Tests[^\n]*\n/m, (header) => header + Array.from({ length: 25 }, (_, i) => `- AC-${i + 1}: criterion\n`).join('')));
  const effective = effectiveThresholds(path.join(d, '.agents/config.yaml'), path.join(d, RUN)).mutation_budget;
  assert.equal(effective, 25);
  const floored = A(d, ['decide', 'LC', 'reviewer', '--focus', 'tests', '--agent-path']);
  writeFileSync(plan, original);
  accepted(floored, 'tests reviewer assignment with a criteria floor');
  assert.match(floored.out, new RegExp(`^mutation_slots_used=${budget}$`, 'm'));
  assert.match(floored.out, new RegExp(`^test_trust\\.mutation_budget=${effective}$`, 'm'));
  doc.scope.diff.mutants_run = budget;
  writeFileSync(f, JSON.stringify(doc));
  refused(AS(d, 'reviewer', ['submit', 'LC', '--focus', 'tests', '--confidence', 'medium', '--result', 'BLOCKED', '--reason', 'The mutation budget is spent.']), 'budget alone', 'submit PASS or FAIL');
  accepted(submit(d), 'tests review at the mutation budget');
  assert.match(record(d), /\|info\|[^|]+\|not measured: budget\|/);
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'pass');
  doc.scope.diff.mutants_run++;
  writeFileSync(f, JSON.stringify(doc));
  refused(submit(d), 'an actual overrun', 'exceeds mutation_budget');
});

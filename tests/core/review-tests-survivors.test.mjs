// @ts-check
// A408 (issue 402 AC-1): a tests review that reaches the round cap with surviving mutants. The gate record lists the mutants the review ran and its survivors; the recorded question names
// each survivor by its finding id and one sentence; ONE approval of the user waives exactly those survivors (one approval record where GH-46 needed two), never another finding of the record,
// and SECURITY and SECRETS stay unwaivable. Every case drives the real control plane in a copied project; no clock, no wait.
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { A, AS, approveAsUser, gateStatus, gfail, refused } from '../lib/harness.mjs';
import { accepted, reopened, rerun, warm } from './evidence-repair-lib.mjs';

before(() => warm([[]]));

const repo = path.join(import.meta.dirname, '../..');
const RUN = '.agents/runs/LC';
const REASON = 'the user accepts these surviving mutants of the tests review in writing';

/** A claim mutant on the mapped file. @param {string} ac @param {string} name @param {string} mutant */
const survived = (ac, name, mutant) => ({ ac, test: name, mutant, outcome: 'survived', failure: 'none', killed_by: [], files: ['impl_test.txt'], command: 'node --test impl_test.txt' });
/** A confirmed hollow finding with its surviving mutant. @param {string} id @param {string} name @param {string} summary */
const hollow = (id, name, summary) => ({ id, kind: 'hollow', verdict: 'confirmed', source_commit: 'abc1234', test: { file: 'impl_test.txt', name }, evidence: [{ path: `evidence/${id}.diff`, command: 'node --test impl_test.txt' }],
  observed: { unit: 'impl.txt:lookup', covering_tests: [name], surviving_mutants: [{ diff_path: `evidence/${id}.diff`, summary }] } });

/** The run after one tests reviewer dispatch, with the round cap set to 1 (the project value of the GH-46 batch was 2; 1 reaches it with one record). */
/** @param {(doc: any) => void} [edit] a change of findings.json before the submit */
function dispatched(edit = () => {}) {
  const d = reopened();
  const cfg = path.join(d, '.agents/config.yaml');
  writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(/^test_trust:\n/m, 'test_trust:\n  review_rounds: 1\n'));
  accepted(rerun(d), 'durations re-recorded'); accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
  accepted(A(d, ['decide', 'LC', 'reviewer', '--focus', 'tests', '--agent-path']), 'the tests reviewer dispatch');
  if (!existsSync(path.join(d, '.agents/skills/test-trust'))) { mkdirSync(path.join(d, '.agents/skills'), { recursive: true }); cpSync(path.join(repo, 'skills/test-trust'), path.join(d, '.agents/skills/test-trust'), { recursive: true }); appendFileSync(path.join(d, '.git/info/exclude'), '.agents/skills/\n'); }
  const t = path.join(d, RUN, 'reviews/test-trust/tests');
  mkdirSync(t, { recursive: true });
  writeFileSync(path.join(t, 'REPORT.md'), 'tests review: three mutants survived\n');
  const fingerprint = A(d, ['fingerprint', 'LC']).out.trim();   // the review of this tree: a findings.json of another tree lists nothing
  const doc = { mode: 'diff', fingerprint, evidence_pruned: true, gate: { result: 'FAIL', failing: ['F001', 'F002', 'F003'] },
    scope: { slug: 'diff', paths: ['.'], commit: 'abc1234', diff: { base: 'abc1234', thresholds: { repeat: 5, mutation_budget: 20, slow_ratio: 3 }, changed_units: ['impl.txt:lookup'], tests: ['slow one', 'fast one'], mutants_run: 4, not_examined: [],
      claims: [survived('AC-1', 'slow one', 'lookup returns the default for a stored key'), survived('AC-2', 'fast one', 'lookup skips the cache refresh')] } },
    findings: [hollow('F001', 'slow one', 'lookup returns the default for a stored key'), hollow('F002', 'fast one', 'lookup skips the cache refresh'), hollow('F003', 'fast one', 'locate drops the last path segment')] };
  edit(doc);
  writeFileSync(path.join(t, 'findings.json'), `${JSON.stringify(doc, null, 1)}\n`);
  const rows = [
    'blocking|impl_test.txt:1|F001: the claim mutant of AC-1 survived: slow one does not observe the stored value (hollow)|ran: node --test impl_test.txt against the mutant, it passed; rule: test-weak',
    'blocking|impl_test.txt:2|F002: the claim mutant of AC-2 survived: fast one does not observe the refresh (hollow)|ran: node --test impl_test.txt against the mutant, it passed; rule: test-weak',
    'blocking|impl_test.txt:3|the plan test fast one has no recorded duration|NOT MEASURED; rule: test-slow',
    'blocking|impl_test.txt:2|F003: a unit mutant of locate survived: fast one does not observe the last segment (hollow)|ran: node --test impl_test.txt against the mutant, it passed; rule: test-weak',
  ];
  mkdirSync(path.join(d, RUN, 'scratch'), { recursive: true });
  writeFileSync(path.join(d, RUN, 'scratch/rows'), `${rows.join('\n')}\n`);
  accepted(AS(d, 'reviewer', ['submit', 'LC', '--focus', 'tests', '--confidence', 'high', '--agent', 'sv1', '--findings', `${RUN}/scratch/rows`]), 'the tests review with three survivors');
  return d;
}
const record = (/** @type {string} */ d) => { const g = path.join(d, RUN, 'gates'); const last = readdirSync(g).filter((x) => /-REVIEW_TESTS\.yaml$/.test(x)).sort().pop(); return readFileSync(path.join(g, String(last)), 'utf8'); };
const files = (/** @type {string} */ d, /** @type {string} */ sub) => { try { return readdirSync(path.join(d, RUN, sub)); } catch { return []; } };

test('A408 AC-1: at the round cap the record lists the mutants run and the survivors, the question names each survivor, and ONE approval waives exactly the three survivors', () => {
  const d = dispatched();
  const r = record(d);
  assert.match(r, /^mutants: "2 claim mutant\(s\) \(0 killed, 2 survived\), 4 unit mutant\(s\) run"$/m, 'the result records the mutants it ran');
  assert.match(r, /^mutant: "AC-1\|survived\|lookup returns the default for a stored key"$/m);
  assert.match(r, /^survivor: "REVIEW_TESTS-1\|F001\|lookup returns the default for a stored key"$/m);
  assert.match(r, /^survivor: "REVIEW_TESTS-2\|F002\|lookup skips the cache refresh"$/m);
  assert.match(r, /^survivor: "REVIEW_TESTS-4\|F003\|locate drops the last path segment"$/m);
  assert.doesNotMatch(r, /^survivor: "REVIEW_TESTS-3\|/m, 'a row that is no surviving mutant is not listed');

  refused(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'a fix round at the cap', 'test review cap reached');
  const q = readFileSync(path.join(d, RUN, 'questions', files(d, 'questions').sort().pop() ?? ''), 'utf8');
  for (const s of ['REVIEW_TESTS-1: F001: lookup returns the default for a stored key;', 'REVIEW_TESTS-2: F002: lookup skips the cache refresh;', 'REVIEW_TESTS-4: F003: locate drops the last path segment;']) assert.ok(q.includes(s), `the question lists ${s}\n${q}`);
  assert.match(q, /approving waive:REVIEW_TESTS-1 accepts exactly these 3 surviving mutant\(s\) and nothing else/);
  assert.match(q, /SECURITY and SECRETS are never waived/);

  const req = A(d, ['request-approval', 'LC', 'waive:REVIEW_TESTS-1']);
  accepted(req, 'the waiver request');
  assert.match(req.out, /this one approval accepts the 3 surviving mutant\(s\) of [0-9]{3}-REVIEW_TESTS\.yaml in writing, and nothing else:\n {5}REVIEW_TESTS-1: F001: .*\n {5}REVIEW_TESTS-2: F002: .*\n {5}REVIEW_TESTS-4: F003: /);
  approveAsUser(d, 'waive:REVIEW_TESTS-1', 'approve REVIEW_TESTS-1, approve REVIEW_TESTS-2, approve REVIEW_TESTS-4');      // ONE reply of the user naming the three survivors
  const w = A(d, ['waive', 'LC', 'REVIEW_TESTS-1', '--group', '--reason', REASON]);
  accepted(w, 'the group waiver of the survivors');
  assert.match(w.out, /group waiver recorded: LC the 3 surviving mutant\(s\) of [0-9]{3}-REVIEW_TESTS\.yaml \(REVIEW_TESTS\), one approval: REVIEW_TESTS-1 REVIEW_TESTS-2 REVIEW_TESTS-4/);
  assert.deepEqual(files(d, 'waivers').filter((x) => x.endsWith('.yaml')).map((x) => x.replace(/^[0-9]{3}-/, '')).sort(), ['REVIEW_TESTS-1.yaml', 'REVIEW_TESTS-2.yaml', 'REVIEW_TESTS-4.yaml'], 'exactly the survivors');
  const grants = files(d, 'approvals').filter((x) => /^[0-9]{3}-waive/.test(x) && !x.includes('request'));
  assert.equal(grants.length, 1, `one waiver approval record: ${grants.join(' ')}`);
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail', 'the unmeasured test is no survivor: the one approval does not cover it');
});

test('A408 AC-1 (review): a findings.json of another tree lists no survivor', () => {
  const d = dispatched((doc) => { doc.fingerprint = 'b'.repeat(40); });
  assert.doesNotMatch(record(d), /^(mutants|mutant|survivor): /m);
});

test('A408 AC-1: a reply naming an id that is not a survivor waives nothing for it, and SECURITY stays unwaivable', () => {
  const d = dispatched();
  // the lead never asked for REVIEW_TESTS-3: the user's words alone record nothing for it
  approveAsUser(d, 'waive:REVIEW_TESTS-1', 'approve REVIEW_TESTS-1, approve REVIEW_TESTS-3');
  assert.equal(files(d, 'approvals').filter((x) => /^[0-9]{3}-waive.*REVIEW_TESTS-1/.test(x) && !x.includes('request')).length, 1, 'REVIEW_TESTS-1, the survivor asked for, is recorded');
  refused(A(d, ['approve', 'LC', 'waive:REVIEW_TESTS-3']), 'an approval of a finding no request asked for');
  refused(A(d, ['waive', 'LC', 'REVIEW_TESTS-3', '--reason', REASON]), 'the unmeasured test finding without its own approval', "needs the user's approval naming it");
  // a survivor waived alone (no --group) covers only itself
  accepted(A(d, ['waive', 'LC', 'REVIEW_TESTS-1', '--reason', REASON]), 'one survivor alone');
  assert.deepEqual(files(d, 'waivers').filter((x) => x.endsWith('.yaml')).map((x) => x.replace(/^[0-9]{3}-/, '')), ['REVIEW_TESTS-1.yaml']);
  // SECURITY: never waivable, whatever the survivors
  gfail(d, 'SECURITY', 'impl.txt');
  assert.equal(gateStatus(d, 'SECURITY'), 'fail');
  const sec = /^finding: (SECURITY-[0-9]+)\|blocking/m.exec(readFileSync(path.join(d, RUN, 'gates', files(d, 'gates').filter((x) => /-SECURITY\.yaml$/.test(x)).sort().pop() ?? ''), 'utf8'))?.[1] ?? 'SECURITY-1';
  refused(A(d, ['request-approval', 'LC', `waive:${sec}`]), 'a SECURITY waiver', 'SECURITY findings are never waivable');
});

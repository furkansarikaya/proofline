// @ts-check
// A408 (issue 402 AC-2): a QA gate FAIL whose finding is a defect of one scenario of the frozen QA_PLAN.md. The qa role submits the corrected scenario on the frozen run; one ledger row keeps
// the scenario id and the old and new sha256; verify-freeze passes; the other gates keep their records; the QA gate is recorded again; the run reaches CODE_DONE without a refreeze and
// without a user waiver (the replay of GH-47 QA-13). A correction that could hide a lost acceptance check (another line, the criteria, the category, the execution mode, a removed scenario)
// is refused and the QA plan stays byte for byte. Every case drives the real control plane in a copied project; no clock, no wait.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { A, AS, accepted, gateStatus, gpass, must, pipe, project, rec, refused, rv, tsha, worker } from '../lib/harness.mjs';

const RUN = '.agents/runs/LC';
// GH-47 QA-13: the scenario expected a config without `headers` to be rejected, the design says an absent `headers` is zero rules
const QA13 = '- QA-13 (AC-1) [invalid-input]: a config without headers\n  input: the config {"rules": []} without a headers key\n  expected: the load is rejected with an error\n  execution: auto\n  run: node --test impl_test.txt';
const OPTS = { topology: 'orchestrated', cls: 'STANDARD', qaExtra: QA13 };
const FIXED = (/** @type {string} */ t) => t.replace('  expected: the load is rejected with an error\n', '  expected: the load succeeds with zero header rules (design: absent = zero rules)\n');
const REASON = 'the design says an absent headers key is zero rules, and the tests review requires it (mutant r4-l8)';

before(() => { project(OPTS); });

const read = (/** @type {string} */ d, /** @type {string} */ f) => readFileSync(path.join(d, RUN, f), 'utf8');
const rows = (/** @type {string} */ d) => read(d, 'LEDGER.log').split('\n').filter((l) => / event=qa-correct /.test(l));
/** The run at IMPLEMENTED with every gate but VERIFY recorded: QA failed on scenario QA-13, every other gate passed. */
function qaFailed() {
  const d = project(OPTS);
  worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  for (const g of pipe(d, 'gates').split(/\s+/).filter(Boolean)) {
    if (g === 'VERIFY') continue;
    if (g === 'SECRETS') must(d, ['secret-scan', 'LC']);
    else if (g === 'QA') rec(d, 'QA', 'FAIL', ['QA-1|blocking|impl.txt:1|QA-13 expected a config without headers to be rejected; the design says absent = zero rules|ran: node --test impl_test.txt']);
    else gpass(d, g);
  }
  return d;
}
/** Hand the corrected QA plan over as the qa role. @param {string} d @param {string} text @param {string} [scenario] @param {string} [role] */
function correct(d, text, scenario = 'QA-13', role = 'qa') {
  mkdirSync(path.join(d, RUN, 'scratch'), { recursive: true });
  writeFileSync(path.join(d, RUN, 'scratch/QA_PLAN.md'), text);
  return AS(d, role, ['submit', 'LC', '--correct-scenario', scenario, '--report', `${RUN}/scratch/QA_PLAN.md`, '--reason', REASON, '--agent', 'qc1']);
}

test('A408 AC-2: the qa role corrects scenario QA-13 on the frozen run; one ledger row, verify-freeze passes, the other gates keep their records, QA is recorded again, CODE_DONE without a refreeze or a waiver', () => {
  const d = qaFailed();
  const gates = pipe(d, 'gates').split(/\s+/).filter((g) => g !== '' && g !== 'QA' && g !== 'VERIFY');
  const before = Object.fromEntries(gates.map((g) => [g, gateStatus(d, g)]));
  assert.ok(Object.values(before).every((s) => s === 'pass'), JSON.stringify(before));
  assert.equal(gateStatus(d, 'QA'), 'fail');
  const old = tsha(path.join(d, RUN, 'QA_PLAN.md'));
  const r = correct(d, FIXED(read(d, 'QA_PLAN.md')));
  accepted(r, 'the correction');
  assert.match(r.out, /QA scenario corrected: LC QA-13 /);
  const now = tsha(path.join(d, RUN, 'QA_PLAN.md'));
  assert.notEqual(now, old);
  assert.match(read(d, 'QA_PLAN.md'), /expected: the load succeeds with zero header rules/);
  assert.deepEqual(rows(d).map((l) => l.replace(/^.* detail=/, '').replace(/ reason=.*$/, '')), [`scenario=QA-13 from=${old} to=${now}`], 'ONE row with the scenario id and the old and new sha256');
  assert.equal(readFileSync(path.join(d, RUN, `reports/snapshots/${old.slice(0, 12)}-qa-QA_PLAN.md`), 'utf8').includes('expected: the load is rejected with an error'), true, 'the old bytes stay');
  accepted(A(d, ['verify-freeze', 'LC']), 'verify-freeze');
  assert.deepEqual(Object.fromEntries(gates.map((g) => [g, gateStatus(d, g)])), before, 'the other gates keep their status');
  assert.notEqual(gateStatus(d, 'QA'), 'fail', 'the QA FAIL of the old scenario no longer counts');
  gpass(d, 'QA');                                          // the QA gate is recorded again, on the corrected plan
  gpass(d, 'VERIFY');
  accepted(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE without a refreeze and without a waiver');
  assert.doesNotMatch(read(d, 'LEDGER.log'), / event=(refreeze|waive) /);

});

test('A408 AC-2: a correction that could hide a lost acceptance check is refused and the QA plan stays byte for byte', () => {
  const d = qaFailed();
  const frozen = read(d, 'QA_PLAN.md');
  const cases = [
    { what: 'another line of the file', text: FIXED(frozen).replace('- QA-1 (AC-1): lookup returns the stored value', '- QA-1 (AC-1): lookup returns any value'), msg: 'changes lines outside scenario QA-13' },
    { what: 'the criteria of the scenario', text: FIXED(frozen).replace('- QA-13 (AC-1) [invalid-input]', '- QA-13 (AC-2) [invalid-input]'), msg: 'keeps its id, its criteria' },
    { what: 'the category of the scenario', text: FIXED(frozen).replace('[invalid-input]', '[boundaries]'), msg: 'keeps its id, its criteria (AC-1) and its category' },
    { what: 'an automatic check made manual', text: FIXED(frozen).replace('  execution: auto\n', '  execution: manual\n  reason: no tool\n  human-check: look\n'), msg: 'keeps its execution: value' },
    { what: 'an automatic check made manual by a repeated execution: key (the validator keeps the last)', text: FIXED(frozen).replace('  execution: auto\n', '  execution: auto\n  execution: manual\n  reason: no tool\n  human-check: look\n'), msg: 'writes execution more than once' },
    { what: 'a changed run: line', text: FIXED(frozen).replace('  run: node --test impl_test.txt', '  run: true'), msg: 'keeps its run: line' },
    { what: 'a changed input: line', text: FIXED(frozen).replace('  input: the config {"rules": []} without a headers key', '  input: any config'), msg: 'keeps its input: line' },
    { what: 'a removed scenario', text: frozen.replace(`${QA13}\n`, ''), msg: 'must keep scenario QA-13 exactly once' },
    { what: 'an unchanged scenario', text: frozen, msg: 'is unchanged' },
  ];
  for (const c of cases) {
    refused(correct(d, c.text), c.what, c.msg);
    assert.equal(read(d, 'QA_PLAN.md'), frozen, `${c.what}: the QA plan is unchanged`);
  }
  refused(correct(d, FIXED(frozen), 'QA-1'), 'a scenario the QA FAIL does not name', 'with a blocking row that names QA-1');
  refused(correct(d, FIXED(frozen), 'QA-13', 'reviewer'), 'a role that is not qa', 'only the qa role');
  writeFileSync(path.join(d, RUN, 'QA_PLAN.md'), FIXED(frozen));       // an edit in place, as GH-47 did
  refused(correct(d, FIXED(frozen)), 'a QA plan edited in place', 'QA_PLAN.md is not the frozen QA plan');
  writeFileSync(path.join(d, RUN, 'QA_PLAN.md'), frozen);
  assert.deepEqual(rows(d), [], 'no qa-correct row');
  assert.equal(rv(d, 'freeze', 'qa_plan_sha256'), tsha(path.join(d, RUN, 'QA_PLAN.md')), 'the freeze hash is unchanged');
});

test('A408 AC-2 (review): a scenario is corrected once per run', () => {
  const d = qaFailed();
  accepted(correct(d, FIXED(read(d, 'QA_PLAN.md'))), 'the first correction');
  rec(d, 'QA', 'FAIL', ['QA-1|blocking|impl.txt:1|QA-13 still fails on the corrected expectation|ran: node --test impl_test.txt']);
  const before = read(d, 'QA_PLAN.md');
  refused(correct(d, before.replace('zero header rules', 'no header rules')), 'a second correction of QA-13', 'was corrected once in this run already');
  assert.equal(read(d, 'QA_PLAN.md'), before);
  assert.equal(rows(d).length, 1);
});

test('A408 AC-2: without a QA FAIL there is nothing to correct', () => {
  const d = project(OPTS);
  refused(correct(d, FIXED(read(d, 'QA_PLAN.md'))), 'a correction before IMPLEMENTED', 'while the run is IMPLEMENTED');
});

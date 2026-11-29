// @ts-check
// A392 (issue 379 AC-8): `refreeze ID AMENDMENT --rebind-qa` rebinds the QA plan's `Plan sha256:` line when the amendment changes no acceptance criterion and no `## Contracts` line, so the QA agent
// is not dispatched again only to change that line. The coverage check of verify-qa-plan still runs on the rebound file; a changed criterion or contract line, or a run with no record of what the QA plan
// was derived from, is refused and the QA plan stays byte for byte as it was (Core invariant 6). Every case drives the real control plane in a copied project; no clock, no wait.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { A, accepted, project, refused, rv, tsha } from '../lib/harness.mjs';

const RUN = '.agents/runs/LC';
const read = (/** @type {string} */ d, /** @type {string} */ f) => readFileSync(path.join(d, RUN, f), 'utf8');
const ledger = (/** @type {string} */ d) => read(d, 'LEDGER.log');
/** A frozen STANDARD run (QA plan required) at IMPLEMENTING, with amendment 001 written and PLAN.md changed by `change`. @param {(d: string) => void} change */
function amended(change) {
  const d = project({ topology: 'orchestrated', cls: 'STANDARD' });
  mkdirSync(path.join(d, RUN, 'amendments'), { recursive: true });
  writeFileSync(path.join(d, RUN, 'amendments/001.md'), 'Amendment 001: the architecture note names the storage map\n');
  change(d);
  return d;
}
const architectureOnly = (/** @type {string} */ d) => appendFileSync(path.join(d, RUN, 'PLAN.md'), 'the storage map is keyed by the lookup key\n');

// the cold build of the project template is paid here, outside every test's budget (A311)
before(() => { project({ topology: 'orchestrated', cls: 'STANDARD' }); });

test('A392: every freeze of a run with a QA plan records what the QA plan rests on (qa-bind row with the plan hash)', () => {
  const d = project({ topology: 'orchestrated', cls: 'STANDARD' });
  const plan = tsha(path.join(d, RUN, 'PLAN.md'));
  assert.match(ledger(d), new RegExp(`event=qa-bind .* detail=plan=${plan} behavior=[0-9a-f]{64} criteria=[0-9a-f]{64} contracts=[0-9a-f]{64} task=[0-9a-f]{64}$`, 'm'));
});

test('A392: an amendment that changes no criterion and no contract line is refused without the flag (the QA plan cites the old hash) and passes with --rebind-qa, changing only the Plan sha256 line', () => {
  const d = amended(architectureOnly);
  const qaBefore = read(d, 'QA_PLAN.md');
  refused(A(d, ['refreeze', 'LC', '001.md']), 'the QA plan still cites the old plan', 'QA_PLAN.md was derived from a different PLAN.md');
  const r = accepted(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'refreeze with the rebind');
  assert.match(r.text, /QA plan rebound to PLAN\.md: LC .*no acceptance criterion and no ## Contracts line changed; coverage checked/);
  const plan = tsha(path.join(d, RUN, 'PLAN.md'));
  const qaAfter = read(d, 'QA_PLAN.md');
  assert.deepEqual(qaAfter.split('\n').filter((l) => !l.startsWith('Plan sha256: ')), qaBefore.split('\n').filter((l) => !l.startsWith('Plan sha256: ')), 'only the hash line changed');
  assert.match(qaAfter, new RegExp(`^Plan sha256: ${plan}$`, 'm'));
  assert.equal(rv(d, 'freeze', 'qa_plan_sha256'), tsha(path.join(d, RUN, 'QA_PLAN.md')), 'the refreeze froze the rebound QA plan');
  assert.match(ledger(d), /event=qa-rebind .* detail=from=[0-9a-f]{64} to=[0-9a-f]{64}$/m);
  assert.match(ledger(d), new RegExp(`event=qa-bind .* detail=plan=${plan} `), 'the refreeze records the new plan for a later rebind');
});

test('A392: a changed acceptance criterion (PLAN.md ## Behavior, the scope criteria, TASK.md) or a changed ## Contracts line is refused and the QA plan is left as it was', () => {
  const cases = [
    { what: 'a ## Behavior criterion', part: 'PLAN.md ## Behavior', change: (/** @type {string} */ d) => appendFileSync(path.join(d, RUN, 'PLAN.md'), '\n## Behavior\n\n- AC-1: lookup of an empty key returns the default\n') },
    { what: 'a ## Contracts line', part: 'PLAN.md ## Contracts', change: (/** @type {string} */ d) => appendFileSync(path.join(d, RUN, 'PLAN.md'), '\n## Contracts\n\n- `lookup(key)` returns the stored value or the default\n') },
    { what: 'the scope criterion ids', part: 'the criterion ids of the PLAN.md scope', change: (/** @type {string} */ d) => writeFileSync(path.join(d, RUN, 'PLAN.md'), read(d, 'PLAN.md').replace('    criteria: [AC-1]\n  - path: impl_test.txt', '    criteria: [AC-1, AC-2]\n  - path: impl_test.txt')) },
    { what: 'a TASK.md acceptance criterion', part: 'TASK.md ## Acceptance criteria', change: (/** @type {string} */ d) => { architectureOnly(d); appendFileSync(path.join(d, RUN, 'TASK.md'), '- AC-1b: an empty key is refused\n'); } },
  ];
  for (const c of cases) {
    const d = amended(c.change);
    const qaBefore = read(d, 'QA_PLAN.md');
    const r = A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']);
    refused(r, c.what, `qa rebind refused (A392): the amendment changes ${c.part}`);
    assert.match(r.text, /re-derive the QA plan from the amended plan \(dispatch qa\)/, c.what);
    assert.equal(read(d, 'QA_PLAN.md'), qaBefore, `${c.what}: the QA plan is unchanged`);
    assert.doesNotMatch(ledger(d), /event=qa-rebind /, c.what);
  }
});

test('A392: the coverage check of verify-qa-plan still runs on the rebound file: a QA plan with no acceptance scenario for a criterion is refused and put back byte for byte', () => {
  const d = amended(architectureOnly);
  const q = path.join(d, RUN, 'QA_PLAN.md');
  writeFileSync(q, read(d, 'QA_PLAN.md').replace('- QA-1 (AC-1): lookup returns the stored value\n', '- QA-1 (AC-9): a criterion the plan lacks\n'));
  const edited = readFileSync(q);
  refused(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'a QA plan without coverage', 'QA_PLAN.md has no acceptance scenario for AC-1');
  assert.deepEqual(readFileSync(q), edited, 'the QA plan is restored exactly');
  assert.doesNotMatch(ledger(d), /event=qa-rebind /);
});

test('A392: a QA plan that cites a plan no freeze recorded (a run frozen before A392, or a forged hash) is refused; a bad argument is a usage error', () => {
  const d = amended(architectureOnly);
  const q = path.join(d, RUN, 'QA_PLAN.md');
  writeFileSync(q, read(d, 'QA_PLAN.md').replace(/^Plan sha256: [0-9a-f]{64}$/m, `Plan sha256: ${'a'.repeat(64)}`));
  const before = readFileSync(q);
  refused(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'no qa-bind row for the cited plan', 'no qa-bind record for the plan the QA plan cites');
  assert.deepEqual(readFileSync(q), before);
  refused(A(d, ['refreeze', 'LC', '001.md', '--rebind']), 'an unknown flag', 'usage: agent.sh refreeze <ID> <AMENDMENT-FILE> [--rebind-qa]');
  refused(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa'], { role: 'qa' }), 'a role that is not the lead', /lead|denied|requires/);
});

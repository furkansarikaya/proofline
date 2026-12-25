// @ts-check
// A392 (issue 379 AC-8): `refreeze ID AMENDMENT --rebind-qa` rebinds the QA plan's `Plan sha256:` line when the amendment changes no acceptance criterion and no `## Contracts` line, so the QA agent
// is not dispatched again only to change that line. The coverage check of verify-qa-plan still runs on the rebound file; a changed criterion or contract line, or a run with no record of what the QA plan
// was derived from, is refused and the QA plan stays byte for byte as it was (Core invariant 6). Every case drives the real control plane in a copied project; no clock, no wait.
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { gateFingerprint } from '../../control-plane/agents/scripts/core/fingerprint.mjs';
import { gateBoundToContract } from '../../control-plane/agents/scripts/core/gates.mjs';
import { ledgerAppend } from '../../control-plane/agents/scripts/core/lock.mjs';
import { A, accepted, approveAsUser, buildState, copyOf, newRepo, project, refused, rv, scaffold, tsha, useCoreRun, wclose, wev, wopen } from '../lib/harness.mjs';

import { twoPathEvidenceRun } from './evidence-carry-fixture.mjs';

useCoreRun(runCore);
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
  assert.match(ledger(d), new RegExp(`event=qa-bind .* detail=plan=${plan} v=2 task=[0-9a-f]{64} criteria=[0-9a-f]{64}( sec:[A-Za-z0-9_]+=[0-9a-f]{64})*$`, 'm'));
});

test('A392: an amendment that changes only free text (Architecture, Risk) is refused without the flag (the QA plan cites the old hash) and passes with --rebind-qa, changing only the Plan sha256 line', () => {
  const d = amended((x) => { architectureOnly(x); appendFileSync(path.join(x, RUN, 'PLAN.md'), '\n## Risk\n\n- rollback: revert the commit\n'); });
  const qaBefore = read(d, 'QA_PLAN.md');
  refused(A(d, ['refreeze', 'LC', '001.md']), 'the QA plan still cites the old plan', 'QA_PLAN.md was derived from a different PLAN.md');
  const r = accepted(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'refreeze with the rebind');
  assert.match(r.text, /QA plan rebound to PLAN\.md: LC .*nothing the QA scenarios rest on changed; coverage checked/);
  const plan = tsha(path.join(d, RUN, 'PLAN.md'));
  const qaAfter = read(d, 'QA_PLAN.md');
  assert.deepEqual(qaAfter.split('\n').filter((l) => !l.startsWith('Plan sha256: ')), qaBefore.split('\n').filter((l) => !l.startsWith('Plan sha256: ')), 'only the hash line changed');
  assert.match(qaAfter, new RegExp(`^Plan sha256: ${plan}$`, 'm'));
  assert.equal(rv(d, 'freeze', 'qa_plan_sha256'), tsha(path.join(d, RUN, 'QA_PLAN.md')), 'the refreeze froze the rebound QA plan');
  assert.match(ledger(d), /event=qa-rebind .* detail=from=[0-9a-f]{64} to=[0-9a-f]{64}$/m);
  assert.doesNotMatch(ledger(d), /event=qa-evidence-carry /, 'Risk changes do not carry worker evidence');
  assert.match(ledger(d), new RegExp(`event=qa-bind .* detail=plan=${plan} `), 'the refreeze records the new plan for a later rebind');
});

test('A392: a change to anything the QA plan rests on (criteria, contracts, validation, test budgets, data, UI, verification commands, dependencies, out of scope, an unknown section, TASK.md) is refused and the QA plan is left as it was', () => {
  const add = (/** @type {string} */ text) => (/** @type {string} */ d) => appendFileSync(path.join(d, RUN, 'PLAN.md'), text);
  const cases = [
    { what: 'a ## Validation line (A162)', part: 'PLAN.md ## Validation', change: add('\n## Validation\n\n- lookup: accepts any key; limits none; rejected at nowhere\n') },
    { what: 'a ## Test budgets line (A273)', part: 'PLAN.md ## Test budgets', change: add('\n## Test budgets\n\n- unit: test 1 ms; suite 2 ms\n') },
    { what: 'a ## Data line', part: 'PLAN.md ## Data', change: add('\n## Data\n\ndestructive: no\n') },
    { what: 'a ## UI line', part: 'PLAN.md ## UI', change: add('\n## UI\n\nvisual_proof: none\nvisual_writes: none, the page sends no same-origin writes\n') },
    { what: 'a ## Verification commands entry', part: 'PLAN.md ## Verification commands', change: add('\n## Verification commands\n\n- `true`\n') },
    { what: 'a ## Dependencies line', part: 'PLAN.md ## Dependencies', change: add('\n## Dependencies\n\n- none added\n') },
    { what: 'a ## Out of scope line', part: 'PLAN.md ## Out of scope', change: add('\n## Out of scope\n\n- authentication is removed\n') },
    { what: 'a section no list knows', part: 'PLAN.md ## Something new', change: add('\n## Something new\n\n- a line\n') },

    { what: 'a ## Behavior criterion', part: 'PLAN.md ## Behavior', change: (/** @type {string} */ d) => appendFileSync(path.join(d, RUN, 'PLAN.md'), '\n## Behavior\n\n- AC-1: lookup of an empty key returns the default\n') },
    { what: 'a ## Contracts line', part: 'PLAN.md ## Contracts', change: (/** @type {string} */ d) => appendFileSync(path.join(d, RUN, 'PLAN.md'), '\n## Contracts\n\n- `lookup(key)` returns the stored value or the default\n') },
    { what: 'the scope criterion ids', part: 'the criterion ids of the PLAN.md scope', change: (/** @type {string} */ d) => writeFileSync(path.join(d, RUN, 'PLAN.md'), read(d, 'PLAN.md').replace('    criteria: [AC-1]\n  - path: impl_test.txt', '    criteria: [AC-1, AC-2]\n  - path: impl_test.txt')) },
    { what: 'a TASK.md acceptance criterion', part: 'TASK.md', change: (/** @type {string} */ d) => { architectureOnly(d); appendFileSync(path.join(d, RUN, 'TASK.md'), '- AC-1b: an empty key is refused\n'); } },
    { what: 'a TASK.md-only criterion edit', part: 'TASK.md', change: (/** @type {string} */ d) => {
      const task = path.join(d, RUN, 'TASK.md');
      writeFileSync(task, read(d, 'TASK.md').replace('lookup behavior', 'amended lookup behavior'));
    } },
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

test('A392: a refreeze that fails after the rebind leaves the QA plan byte for byte and writes no qa-rebind row; a run without lifecycle gates refuses the flag', () => {
  const d = amended((x) => {
    architectureOnly(x);
    // a new scope path (the criterion ids stay AC-1): the refreeze passes the rebind, then refuses for the missing scope approval
    writeFileSync(path.join(x, RUN, 'PLAN.md'), read(x, 'PLAN.md').replace('  - path: impl_test.txt', '  - path: other.txt\n    criteria: [AC-1]\n    tdd_exemption: fixture file without executable behaviour to test here\n  - path: impl_test.txt'));
    writeFileSync(path.join(x, 'other.txt'), '');
  });
  const q = path.join(d, RUN, 'QA_PLAN.md');
  const before = readFileSync(q);
  refused(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'a refreeze refused after the rebind', 'the amendment adds scope paths');
  assert.deepEqual(readFileSync(q), before, 'the QA plan is restored');
  assert.doesNotMatch(ledger(d), /event=qa-rebind /);

  const n = amended(architectureOnly);
  writeFileSync(path.join(n, RUN, 'RUN.yaml'), read(n, 'RUN.yaml').replace('lifecycle_gates:\n  required: true\n', ''));
  rmSync(path.join(n, RUN, 'QA_PLAN.md')); // a run without gates has no QA plan in its pipeline
  refused(A(n, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'a run without lifecycle gates', '--rebind-qa refused (A392): this run does not enforce lifecycle gates');
  assert.doesNotMatch(ledger(n), /event=qa-rebind /);
});

test('A392: a QA plan that cites a plan no freeze recorded (a run frozen before A392, or a forged hash) is refused; a bad argument is a usage error', () => {
  const d = amended(architectureOnly);
  const q = path.join(d, RUN, 'QA_PLAN.md');
  writeFileSync(q, read(d, 'QA_PLAN.md').replace(/^Plan sha256: [0-9a-f]{64}$/m, `Plan sha256: ${'a'.repeat(64)}`));
  const before = readFileSync(q);
  refused(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'no qa-bind row for the cited plan', 'no qa-bind record for the plan the QA plan cites');
  assert.deepEqual(readFileSync(q), before);
  // a qa-bind row of the first A392 version (four parts, no v=2) is never rebound
  const old = 'b'.repeat(64);
  ledgerAppend(path.join(d, RUN), 'lead', 'qa-bind', '-', '-', `plan=${old} behavior=${'1'.repeat(64)} criteria=${'2'.repeat(64)} contracts=${'3'.repeat(64)} task=${'4'.repeat(64)}`);
  writeFileSync(q, read(d, 'QA_PLAN.md').replace(/^Plan sha256: [0-9a-f]{64}$/m, `Plan sha256: ${old}`));
  const ob = readFileSync(q);
  refused(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'an old-version qa-bind row', 'the qa-bind record of the cited plan is of an older version');
  assert.deepEqual(readFileSync(q), ob);
  refused(A(d, ['refreeze', 'LC', '001.md', '--rebind']), 'an unknown flag', 'usage: agent.sh refreeze <ID> <AMENDMENT-FILE> [--rebind-qa]');
  refused(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa'], { role: 'qa' }), 'a role that is not the lead', /lead|denied|requires/);
});

function runWithDependencyDiff() {
  const root = newRepo();
  writeFileSync(path.join(root, 'package.json'), '{}\n');
  writeFileSync(path.join(root, 'Fixture.csproj'), '<Project Sdk="Microsoft.NET.Sdk"></Project>\n');
  writeFileSync(path.join(root, 'Directory.Packages.props'), `<Project>
  <PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup>
  <ItemGroup><PackageVersion Include="Fixture.Central" Version="1.2.3" /></ItemGroup>
</Project>
`);
  cpSync(new URL('../../skills/exploit-proof', import.meta.url), path.join(root, '.agents/skills/exploit-proof'), { recursive: true });
  const d = scaffold({ dir: root, cls: 'STANDARD', autonomy: 'supervised', scopeNamed: 'package.json',
    planExtra: '\n## Verification commands\n- `npm ci && npm test`' });
  ledgerAppend(path.join(d, RUN), 'lead', 'start', '-', 'PLANNED', 'task=tasks/LC.md adapter=markdown measure=1');
  refused(A(d, ['freeze', 'LC'], { bind: true }), 'first supervised freeze needs approval', 'requires a plan approval');
  approveAsUser(d, 'plan', 'approve plan');
  accepted(A(d, ['freeze', 'LC']), 'first supervised freeze');
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'start implementation');
  buildState(() => {
    let w = wopen(d);
    appendFileSync(path.join(d, 'impl_test.txt'), 'test: lookup returns the stored value\n');
    accepted(A(d, ['worker-evidence', 'LC', 'RED', 'fail'], { role: 'implementer',
      input: 'command: npm test\ntarget: impl.txt,impl_test.txt\nexpected_failure: The lookup does not return the stored value\n' }), 'record RED for lookup');
    wclose(d, w);
    w = wopen(d);
    appendFileSync(path.join(d, 'impl.txt'), 'return the stored value\n');
    writeFileSync(path.join(d, 'package.json'), '{"dependencies":{"fixture-package":"1.0.0"}}\n');
    accepted(A(d, ['worker-evidence', 'LC', 'GREEN', 'pass'], { role: 'implementer',
      input: 'command: npm test\ntarget: impl.txt,impl_test.txt\ntest_durations: lookup returns the stored value=1\n' }), 'the frozen chain admits npm test');
    wclose(d, w);
  });
  mkdirSync(path.join(d, RUN, 'amendments'), { recursive: true });
  writeFileSync(path.join(d, RUN, 'amendments/001.md'), 'List the existing dependency and test step.\n');
  return d;
}

test('A484: manifest names and a standalone GREEN segment preserve the QA plan and worker evidence', () => {
  const d = runWithDependencyDiff();
  const qa = read(d, 'QA_PLAN.md').replace(/^Plan sha256: .*$/m, '');
  const planFile = path.join(d, RUN, 'PLAN.md');
  const old = read(d, 'PLAN.md');
  approveAsUser(d, 'plan', 'approve plan'); // leave an unused approval for the old bytes
  const amendment = ['refreeze', 'LC', '001.md', '--rebind-qa'];
  writeFileSync(planFile, old + '\n## Dependencies\n- missing-package@2.0.0\n');
  refused(A(d, amendment), 'missing package refusal explains the accepted forms', /- name.*- name@version/);
  const narrow = old + '- `npm test`\n\n## Dependencies\n- fixture-package@1.0.0 — AC-1\n';
  writeFileSync(planFile, narrow);
  refused(A(d, amendment), 'old approval cannot cover the amended plan', 'requires a plan approval for this PLAN.md');
  assert.equal(read(d, 'QA_PLAN.md').replace(/^Plan sha256: .*$/m, ''), qa);
  assert.doesNotMatch(ledger(d), /event=qa-evidence-carry /);
  const crlf = (/** @type {string} */ plan) => plan.replace('one storage map; no new module\n', 'one storage map; no new module\r\n');
  for (const [label, changed, parts] of [
    ...['npm run different', 'npm ci', 'npm test && npm run different'].map((cmd) =>
      [cmd, old + '- `' + cmd + '`\n', 'PLAN.md ## Verification commands']),
    ['package absent from manifest diff', old + '\n## Dependencies\n- other-package\n', 'PLAN.md ## Dependencies'],
    ['package version differs from manifest diff', old + '\n## Dependencies\n- fixture-package@2.0.0 — AC-1\n', 'PLAN.md ## Dependencies'],
    ['scope', narrow.replace('  - path: impl.txt', '  - path: new.txt\n    new: true'), 'PLAN.md ## Verification commands, PLAN.md ## Dependencies'],
    ['criterion', narrow.replace('criteria: [AC-1]', 'criteria: [AC-2]'), 'the criterion ids of the PLAN.md scope, PLAN.md ## Verification commands, PLAN.md ## Dependencies'],
    ['risk', narrow + '\n## Risk\n- rollback: revert\n', 'PLAN.md ## Verification commands, PLAN.md ## Dependencies'],
    ['exception', narrow + '\n## Test exceptions\n- wait: impl_test.txt -- required for the test\n', 'PLAN.md ## Verification commands, PLAN.md ## Dependencies'],
    ['tests', narrow + '\n## Tests\n- test the lookup\n', 'PLAN.md ## Verification commands, PLAN.md ## Dependencies'],
    ['unknown section', narrow + '\n## Extra\n- additional requirements\n', 'PLAN.md ## Verification commands, PLAN.md ## Dependencies, PLAN.md ## Extra'],
    ['CRLF in Architecture', crlf(narrow), 'PLAN.md ## Verification commands, PLAN.md ## Dependencies'],
  ]) {
    const run = copyOf(d);
    writeFileSync(path.join(run, RUN, 'PLAN.md'), changed);
    buildState(() => approveAsUser(run, 'plan', 'approve plan LC'));
    refused(A(run, amendment), label, `qa rebind refused (A392): the amendment changes ${parts};`);
    assert.equal(read(run, 'QA_PLAN.md'), read(d, 'QA_PLAN.md'), label);
    assert.doesNotMatch(ledger(run), /event=qa-evidence-carry /, label);
  }

  const taskRun = copyOf(d);
  writeFileSync(path.join(taskRun, RUN, 'PLAN.md'), narrow);
  appendFileSync(path.join(taskRun, RUN, 'TASK.md'), '\nClarify the lookup task.\n');
  approveAsUser(taskRun, 'plan', 'approve plan LC');
  refused(A(taskRun, amendment), 'TASK.md change', 'qa rebind refused (A392): the amendment changes TASK.md;');

  for (const [label, plan] of [['EVIDENCE.md change', narrow], ['CRLF-only change', crlf(old)]]) {
    const run = copyOf(d);
    writeFileSync(path.join(run, RUN, 'PLAN.md'), plan);
    if (label === 'EVIDENCE.md change') {
      const evidence = path.join(run, RUN, 'EVIDENCE.md');
      writeFileSync(evidence, read(run, 'EVIDENCE.md').replace('# Evidence', '# Lookup evidence'));
    }
    approveAsUser(run, 'plan', 'approve plan LC');
    accepted(A(run, amendment), label);
    assert.doesNotMatch(ledger(run), /event=qa-evidence-carry /, label);
    refused(A(run, ['verify-worker-evidence', 'LC']), label, 'missing valid RED+GREEN implementation evidence');
  }

  const later = copyOf(d);
  const laterPlan = path.join(later, RUN, 'PLAN.md');
  const previousQa = read(later, 'QA_PLAN.md');
  writeFileSync(laterPlan, old.replace('one storage map; no new module', 'one storage map keyed by lookup'));
  approveAsUser(later, 'plan', 'approve plan LC');
  accepted(A(later, amendment), 'intervening architecture refreeze');
  writeFileSync(path.join(later, RUN, 'QA_PLAN.md'), previousQa);
  writeFileSync(laterPlan, narrow);
  approveAsUser(later, 'plan', 'approve plan LC');
  writeFileSync(path.join(later, RUN, 'amendments/002.md'), 'List the dependency and test step.\n');
  refused(A(later, ['refreeze', 'LC', '002.md', '--rebind-qa']), 'QA cites a frozen plan older than the immediately previous one',
    'qa rebind refused (A392): the amendment changes PLAN.md ## Verification commands, PLAN.md ## Dependencies;');

  writeFileSync(planFile, narrow);
  approveAsUser(d, 'plan', 'approve plan');
  accepted(A(d, amendment), 'narrow additions with QA rebind');
  assert.equal(read(d, 'QA_PLAN.md').replace(/^Plan sha256: .*$/m, ''), qa);
  assert.match(ledger(d), /event=qa-evidence-carry /);
  accepted(A(d, ['verify-worker-evidence', 'LC']), 'prior RED and GREEN still satisfy the handoff evidence check');
});

test('A492: a central package pin keeps worker evidence and only the tree-bound secret scan', () => {
  const d = runWithDependencyDiff();
  const old = read(d, 'PLAN.md');
  const amendment = ['refreeze', 'LC', '001.md', '--rebind-qa'];
  const central = copyOf(d);
  writeFileSync(path.join(central, 'Fixture.csproj'), '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Fixture.Central" /></ItemGroup></Project>\n');
  const context = () => {
    const script = path.join(central, '.agents/scripts/proofline-core.mjs');
    return new Context({ env: { PATH: process.env.PATH ?? '', LC_ALL: 'C' }, cwd: central, scriptPath: script, stdout: { write() {} }, stderr: { write() {} } }, script);
  };
  const prior = ['task', 'evidence', 'plan', 'qa_plan'].map((key) => `${key}_sha256: ${rv(central, 'freeze', `${key}_sha256`)}`).join('\n');
  const fingerprint = gateFingerprint(context());
  const record = path.join(central, RUN, 'test-gate.yaml');
  const bind = (gate, role) => {
    writeFileSync(record, `${prior}\ngate: ${gate}\nrole: ${role}\nfingerprint: ${fingerprint}\n`);
    return gateBoundToContract(context(), path.join(central, RUN), record);
  };
  const centralPlan = path.join(central, RUN, 'PLAN.md');
  writeFileSync(centralPlan, old + '\n## Dependencies\n- Fixture.Central@1.2.4 — AC-1\n');
  refused(A(central, amendment), 'an unlisted upgrade is refused', 'the amendment changes PLAN.md ## Dependencies');
  const props = path.join(central, 'Directory.Packages.props');
  const originalPin = readFileSync(props, 'utf8');
  writeFileSync(props, originalPin.replace('1.2.3', '1.2.4'));
  refused(A(central, amendment), 'a changed central pin cannot establish a narrow carry', 'the amendment changes PLAN.md ## Dependencies');
  writeFileSync(props, originalPin);
  writeFileSync(centralPlan, old + '\n## Dependencies\n- Fixture.Central@1.2.3 — AC-1\n');
  approveAsUser(central, 'plan', 'approve plan LC');
  accepted(A(central, amendment), 'an unchanged central pin supplies the added reference version');
  accepted(A(central, ['verify-worker-evidence', 'LC']), 'central pin keeps prior evidence');
  assert.match(ledger(central), /event=dependency-gate-carry /);

  assert.equal(bind('SECRETS', 'secret-scan'), true);
  assert.equal(bind('SECURITY', 'security_reviewer'), false);
  assert.equal(bind('SECURITY', 'secret-scan'), false);
  ledgerAppend(path.join(central, RUN), 'lead', 'refreeze', '-', '-', 'an intervening refreeze without carry');
  assert.equal(bind('SECRETS', 'secret-scan'), false);
  const rows = ledger(central).split('\n');
  writeFileSync(path.join(central, RUN, 'LEDGER.log'), rows.slice(0, -2).join('\n') + '\n');
  assert.equal(bind('SECRETS', 'secret-scan'), true);
  appendFileSync(path.join(central, 'impl.txt'), 'changed after dependency refreeze\n');
  assert.equal(bind('SECRETS', 'secret-scan'), false);

});

test('A492: carried files require GREEN snapshots and unchanged shared test code', () => {
  const { d, old, file, amend } = twoPathEvidenceRun();
  const weaken = copyOf(d);
  appendFileSync(path.join(weaken, 'tests/OrderTests.cs'), '// weakened assertion\n');
  const extraCommand = old + '- `npm test -- --verbose`\n';
  assert.match(amend(weaken, extraCommand), /ask again: impl\.txt \(named test bytes lack a matching GREEN snapshot\)/);
  for (const [time, keepsFirst] of [['2000-01-01T00:00:00Z', false], ['2099-01-01T00:00:00Z', true]]) {
    const dir = copyOf(d);
    const testedFile = path.join(dir, 'tests/OrderTests.cs');
    appendFileSync(testedFile, '// revised assertion\n');
    const witness = read(dir, 'worker-evidence/GREEN-2.yaml')
      .replace(/^test_durations: .*$/m, 'test_durations: Billing.OrderTests.Total_is_rounded=1')
      .replace(/^timestamp: .*$/m, `timestamp: "${time}"`)
      .replace(/tests\/OrderTests\.cs=[a-f0-9]+/, `tests/OrderTests.cs=${tsha(testedFile)}`);
    writeFileSync(file(dir, 'worker-evidence/GREEN-3.yaml'), witness);
    assert.match(amend(dir, extraCommand), keepsFirst ? /keep: impl\.txt/ : /ask again: impl\.txt/);
  }
  const kept = copyOf(d);
  assert.match(amend(kept, extraCommand), /keep: impl\.txt[\s\S]*keep: second\.js/);
  for (const [changed, missing] of [['impl.txt', 'impl.txt'], ['tests/OrderTests.cs', 'impl.txt'], ['tests/common.js', 'second.js']]) {
    const dir = copyOf(kept);
    appendFileSync(path.join(dir, changed), 'edited after refreeze\n');
    const result = A(dir, ['verify-worker-evidence', 'LC']);
    assert.notEqual(result.status, 0);
    assert.ok(result.text.includes(missing));
  }

  for (const helper of ['TestBase.cs', 'builders.ts', 'shared.json']) {
    const dir = copyOf(kept);
    writeFileSync(path.join(dir, 'tests', helper), 'new test support\n');
    refused(A(dir, ['verify-worker-evidence', 'LC']), helper, /missing valid RED\+GREEN.*impl\.txt.*second\.js/);
  }
  const mentionedHelper = copyOf(d);
  assert.match(amend(mentionedHelper, old + '\n## Tests\n- AC-2: uses `tests/common.js`\n'), /keep: impl\.txt/);
  appendFileSync(path.join(mentionedHelper, 'tests/common.js'), '// changed shared setup\n');
  appendFileSync(path.join(mentionedHelper, 'tests/second.test.js'), '// reworked alongside shared setup\n');
  refused(A(mentionedHelper, ['verify-worker-evidence', 'LC']), 'mentioning shared code does not exempt it',
    /missing valid RED\+GREEN.*impl\.txt/);

  const reworked = copyOf(kept);
  appendFileSync(path.join(reworked, 'tests/second.test.js'), '// rework the other test\n');
  const remaining = A(reworked, ['verify-worker-evidence', 'LC']);
  assert.match(remaining.text, /missing valid RED\+GREEN.*second\.js/);
  assert.doesNotMatch(remaining.text, /for:.*impl\.txt/);

  const weakenedHelper = copyOf(d);
  appendFileSync(path.join(weakenedHelper, 'tests/common.js'), '// changed before refreeze\n');
  const helperReport = amend(weakenedHelper, extraCommand);
  assert.doesNotMatch(helperReport, /  keep:/);
  assert.match(helperReport, /scoped helper bytes lack a matching GREEN snapshot/);

  const colon = copyOf(d);
  const colonPlan = old + '\n## Sibling tests\n- `tests/OrderTests.cs`: pins the original result.\n';
  assert.match(amend(colon, colonPlan), /keep: second\.js/);

  const editedRecord = copyOf(kept);
  appendFileSync(file(editedRecord, 'worker-evidence/RED-1.yaml'), '# edited later\n');
  refused(A(editedRecord, ['verify-worker-evidence', 'LC']), 'the record digest is bound', /missing valid RED\+GREEN.*impl\.txt/);
  const changedProduct = copyOf(d);
  appendFileSync(path.join(changedProduct, 'impl.txt'), 'edited before refreeze\n');
  assert.match(amend(changedProduct, extraCommand), /ask again: impl\.txt \(product file differs/);

});

/** @param {ReturnType<typeof twoPathEvidenceRun>} run @param {string[][]} cases */
function expectPlanResets({ d, amend }, cases) {
  for (const [plan, keptPath, resetPath] of cases) {
    const dir = copyOf(d);
    if (keptPath === 'impl.txt') writeFileSync(path.join(dir, 'tests/second.test.js'), '// updated second works\n');
    const output = amend(dir, plan);
    assert.ok(output.includes(`ask again: ${resetPath}`), output);
    if (keptPath) assert.ok(output.includes(`keep: ${keptPath}`), output);
    else assert.doesNotMatch(output, /  keep:/);
  }
}

test('A492: test bullet and test-file scope changes reset the affected paths', () => {
  const run = twoPathEvidenceRun();
  const { old } = run;
  expectPlanResets(run, [
    [old + '\n## Tests\n- AC-2: `tests/second.test.js` exercises another result\n', 'impl.txt', 'second.js'],
    [old + '\n## Tests\n- AC-2: `tests/OrderTests.cs`\n', '', 'impl.txt'],
    [old + '\n## Tests\n- AC-2: `second.js` "Billing.OrderTests.Total_is_rounded"\n', '', 'impl.txt'],
    [old.replace('  - path: tests/OrderTests.cs\n    criteria: [AC-1]', '  - path: tests/OrderTests.cs\n    criteria: [AC-2]'), 'second.js', 'impl.txt'],
    ...['OrderTests.Total_is_rounded', 'Total_is_rounded', 'OrderTests'].map((name) =>
      [old + `\n## Tests\n- AC-2: \`second.js\` "${name}"\n`, '', 'impl.txt']),
    [old + '\n## Tests\n- AC-2: `second.js` also exercises AC-1\n', '', 'impl.txt'],
  ]);
});

test('A492: behaviour changes and removed verification commands reset all paths', () => {
  const run = twoPathEvidenceRun();
  const { old } = run;
  expectPlanResets(run, [
    [old + '\n## Sibling tests\nChange the shared setup for all tests.\n', '', 'impl.txt'],
    [old.replace('- AC-1: returns the original result', 'Returns the new result.'), '', 'impl.txt'],
    [old.replace('one storage map; no new module', 'use another storage map'), '', 'impl.txt'],
    [old + '\n## Data\ndestructive: no\nUse an updated mapping.\n', '', 'impl.txt'],
    [old.replace('- `npm test`\n', ''), '', 'impl.txt'],
  ]);
});

test('A500: storage and criterion amendments keep unrelated evidence', () => {
  const { d, old, amend, file } = twoPathEvidenceRun(true);
  const behavior = old.replace('returns the original result', 'returns the revised result');
  const task = read(d, 'TASK.md').replace('lookup behavior', 'revised lookup behavior');
  for (const [plan, taskText, reason] of [
    [old.replace('nullable column', 'nullable index'), '', 'PLAN.md ## Data'],
    [behavior, '', 'PLAN.md ## Behavior'],
    [behavior, task, 'TASK.md ## Acceptance criteria'],
    [old, task, 'TASK.md ## Acceptance criteria'],
  ]) {
    const dir = copyOf(d);
    if (taskText) writeFileSync(file(dir, 'TASK.md'), taskText);
    const output = amend(dir, plan);
    assert.match(output, /keep: OrderProcessor\.js/);
    assert.match(output, /ask again: db\/model\.js/);
    assert.ok(output.includes(reason), output);
    const evidence = A(dir, ['verify-worker-evidence', 'LC']);
    refused(evidence, 'the path covering AC-1 and AC-2 needs new evidence', /missing valid RED\+GREEN.*db\/model\.js/);
    assert.doesNotMatch(evidence.text, /for:.*OrderProcessor\.js/);
  }
  assert.match(amend(copyOf(d), old.replace('completes the calculation', 'completes the revised calculation')),
    /ask again: db\/model\.js \(criterion changed \(AC-2\)/, 'a path mapped to the changed criterion is reset although the line names another file');
});

test('A500: uncertain behaviour, moved or renamed criteria, and a changed helper reset every path', () => {
  const { d, old, amend, file } = twoPathEvidenceRun(true);
  const data = (line) => old.replace('- Add a nullable column to the model table in db/model.js.', line);
  const behavior = old.replace('returns the original result', 'returns the revised result');
  for (const [label, plan, change, reason] of [
    ['named non-persistence file', data('- Add a nullable column in `OrderProcessor.js`.'), '', 'affects this path'],
    ['named non-persistence identifier', data('- Add a nullable column in db/model.js beside prepareBatch.'), '', 'affects this path'],
    ['unnamed behaviour obligation', data('- A nullable column in db/model.js must block empty values.'), '', 'cannot be attributed safely'],
    ['unresolved file', data('- Add a nullable column in db/model.js and OtherProcessor.js.'), '', 'unresolved code reference'],
    ['outside-scope relative path with a matching basename', data('- Add a nullable column in db/model.js and `./model.js`.'), '', 'unresolved code reference'],
    ['plural scope stem component', data('- Add a nullable column in db/model.js and the processors.'), '', 'affects this path'],
    ['non-ASCII prose', data('- Add a nullable column in db/model.js named café.'), '', 'cannot be attributed safely'],
    ['changed scoped helper', behavior, 'tests/common.js', 'scoped helper bytes'],
    ['changed unscoped helper', behavior, 'tests/unscoped-helper.js', 'test-side files outside the scope changed'],
    ['moved bullet', old.replace(/(- AC-1:.*)\n(- AC-2:.*)/, '$2\n$1'), '', 'moved or was renamed'],
    ['renamed bullet', old.replace('- AC-1: db/model.js returns', '- AC-2: db/model.js returns'), '', 'moved or was renamed'],
    ['changed TASK.md line outside criteria', old, 'TASK.md', 'TASK.md ## Acceptance criteria'],
  ]) {
    const dir = copyOf(d);
    if (change === 'TASK.md') writeFileSync(file(dir, change), read(dir, change).replace(' — lookup', ' — new goal'));
    else if (change) appendFileSync(path.join(dir, change), '// changed test helper\n');
    const output = amend(dir, plan);
    assert.doesNotMatch(output, /  keep:/, label);
    assert.match(output, /ask again: db\/model\.js/, label);
    assert.match(output, /ask again: OrderProcessor\.js/, label);
    assert.ok(output.includes(reason), `${label}\n${output}`);
  }
});

test('A500: changing only TASK.md needs the sealed record digest and revisiting the original task cannot revive reset evidence', () => {
  const { d, old, amend, file } = twoPathEvidenceRun(true);
  const task = read(d, 'TASK.md');
  writeFileSync(file(d, 'TASK.md'), task.replace('lookup behavior', 'revised lookup behavior'));
  assert.match(amend(d, old), /keep: OrderProcessor\.js/);
  const edited = copyOf(d);
  appendFileSync(file(edited, 'worker-evidence/RED-2.yaml'), '# a different record\n');
  refused(A(edited, ['verify-worker-evidence', 'LC']), 'the previous task hash alone proves nothing',
    /missing valid RED\+GREEN.*db\/model\.js.*OrderProcessor\.js/);
  writeFileSync(file(d, 'TASK.md'), task);
  const returned = amend(d, old, '002.md');
  assert.match(returned, /keep: OrderProcessor\.js/);
  assert.match(returned, /ask again: db\/model\.js \(TASK\.md ## Acceptance criteria/);
});

test('A492: scope additions preserve evidence and invalid records stay reset', () => {
  const { d, old, file, amend } = twoPathEvidenceRun();
  const extraCommand = old + '- `npm test -- --verbose`\n';
  const added = copyOf(d);
  writeFileSync(path.join(added, 'new.js'), '');
  const expanded = old.replace('  - path: second.js', '  - path: new.js\n    criteria: [AC-2]\n  - path: second.js');
  assert.match(amend(added, expanded, '001.md', true), /keep: impl\.txt[\s\S]*keep: second\.js[\s\S]*ask again: new\.js/);
  const returned = copyOf(d);
  amend(returned, old.replace('one storage map; no new module', 'use another storage map'));
  assert.doesNotMatch(amend(returned, old, '002.md'), /  keep:/);
  refused(A(returned, ['verify-worker-evidence', 'LC']), 'the original hash cannot revive records', 'missing valid RED+GREEN implementation evidence');

  for (const [field, value] of [['timestamp', '"2099-01-01T00:00:00Z"'], ['task_sha256', '"wrong"'], ['evidence_sha256', '"wrong"'], ['test_durations', '']]) {
    const dir = copyOf(d);
    const record = file(dir, `worker-evidence/${field === 'timestamp' ? 'RED' : 'GREEN'}-1.yaml`);
    writeFileSync(record, readFileSync(record, 'utf8').replace(new RegExp(`^${field}: .*$`, 'm'), `${field}: ${value}`));
    const output = amend(dir, extraCommand);
    assert.match(output, /ask again: impl\.txt/);
    assert.match(output, /keep: second\.js/);
  }
});

test('A484: an unstamped run cannot add a verification segment from a listed chain', () => {
  const d = scaffold({ cls: 'STANDARD', planExtra: '\n## Verification commands\n- `npm ci && npm test`' });
  assert.doesNotMatch(ledger(d), /event=start .*measure=1/);
  mkdirSync(path.join(d, RUN, 'amendments'), { recursive: true });
  writeFileSync(path.join(d, RUN, 'amendments/001.md'), 'List the test step.\n');
  appendFileSync(path.join(d, RUN, 'PLAN.md'), '- `npm test`\n');
  refused(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'unstamped verification addition',
    'qa rebind refused (A392): the amendment changes PLAN.md ## Verification commands;');
  assert.doesNotMatch(ledger(d), /event=qa-evidence-carry /);
});

test('A484: a frozen QA binding without a narrow baseline requires QA for new verification steps', () => {
  const d = scaffold({ cls: 'STANDARD', autonomy: 'supervised',
    planExtra: '\n## Verification commands\n- `npm ci && npm test`\n## Verification commands' });
  ledgerAppend(path.join(d, RUN), 'lead', 'start', '-', 'PLANNED', 'task=tasks/LC.md adapter=markdown measure=1');
  refused(A(d, ['freeze', 'LC'], { bind: true }), 'first supervised freeze needs approval', 'requires a plan approval');
  approveAsUser(d, 'plan', 'approve plan');
  accepted(A(d, ['freeze', 'LC']), 'freeze the plan with duplicate headings');
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'start implementation');
  assert.match(ledger(d), /event=qa-bind /);
  assert.doesNotMatch(ledger(d), /event=qa-amend-base /, 'duplicate headings prevent recording a narrow baseline');
  mkdirSync(path.join(d, RUN, 'amendments'), { recursive: true });
  writeFileSync(path.join(d, RUN, 'amendments/001.md'), 'Consolidate the verification notes and list the test step.\n');
  const consolidated = read(d, 'PLAN.md').replace('\n## Verification commands\nplanned\n', '\nplanned\n');
  writeFileSync(path.join(d, RUN, 'PLAN.md'), consolidated + '- `npm test`\n');
  approveAsUser(d, 'plan', 'approve plan LC');
  refused(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'missing narrow baseline',
    'qa rebind refused (A392): the amendment changes PLAN.md ## Verification commands;');
  assert.doesNotMatch(ledger(d), /event=qa-evidence-carry /);
});

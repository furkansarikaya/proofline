// @ts-check
// A500: the attribution and binding guards of refreeze; the rows about names, layout and citations are in evidence-carry-names-561.test.mjs.
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { carriedEvidence, workerEvidenceBound } from '../../control-plane/agents/scripts/core/evidencecarry.mjs';
import { ledgerAppend } from '../../control-plane/agents/scripts/core/lock.mjs';
import { fieldOf, ledgerRows, sectionValue, textLines } from '../../control-plane/agents/scripts/core/records.mjs';
import { A, accepted, copyOf, refused, useCoreRun } from '../lib/harness.mjs';
import { resetAll, twoPathEvidenceRun } from './evidence-carry-fixture.mjs';

useCoreRun(runCore);

const data = '- Add a nullable column to the model table in db/model.js.';
const behavior = '- AC-1: db/model.js returns the original result';
const otherBehavior = '- AC-2: OrderProcessor.js completes the calculation';
const reviseBehavior = (/** @type {string} */ plan) => plan.replace(behavior, '- AC-1: db/model.js returns the revised result');
const read = (/** @type {string} */ file) => readFileSync(file, 'utf8');

/** @param {string} root */
function context(root) {
  const scriptPath = path.join(root, '.agents/scripts/agent.sh');
  return new Context({ env: { PATH: process.env.PATH ?? '', LC_ALL: 'C' }, cwd: root, scriptPath, stdout: { write() {} }, stderr: { write() {} } }, scriptPath);
}

test('A500: Data prose that can change behaviour resets all evidence', () => {
  const { d, old, amend } = twoPathEvidenceRun(true);
  for (const line of [
    '- Rows of the model table in db/model.js with a null total column are skipped by the export.',
    '- Add a model column in db/model.js that holds the net amount rounded down.',
    '- Add a model column in db/model.js that stores paid for an empty total.',
    '- A null model column in db/model.js fails the purchase.',
    '- Create a model integer in OrderProcessor.js.',
  ]) {
    const output = amend(copyOf(d), old.replace(data, line));
    resetAll(output, line);
    assert.match(output, /cannot be attributed safely/, line);
  }
});

test('A500: moved Data lines and contract edits shared with another section reset all', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, {
    plan: (plan) => plan.replace(data, data + '\n- Create a table.').replace('## Data', '## Architecture appendix\n- Add a nullable index to the model table in db/model.js.\n\n## Data'),
  });
  resetAll(amend(copyOf(d), old.replace(data + '\n- Create a table.', '- Create a table.\n- Drop a nullable constraint from the model table in db/model.js.')), 'move one Data line during a storage edit');
  resetAll(amend(copyOf(d), old.replace(data, '- Add a nullable index to the model table in db/model.js.')), 'the changed Data line also occurs in Architecture');
  resetAll(amend(copyOf(d), reviseBehavior(old).replace('criteria: [AC-1, AC-2]', 'criteria: [AC-2, AC-1]')), 'scope row changed alongside Behavior');
  resetAll(amend(copyOf(d), reviseBehavior(old).replace('\n## Data', '\n\n## Data')), 'layout changed alongside Behavior');
});

test('A500: changed criteria absent from scope or encoded as a range reset all', () => {
  const { d, old, amend, file } = twoPathEvidenceRun(true, {
    plan: (plan) => plan.replace('criteria: [AC-1, AC-2]', 'criteria: [AC-2]').replace('criteria: [AC-1]', 'criteria: [AC-2]')
      .replace(/^ {4}criteria: \[AC-1\]$/gm, '    criteria: [AC-2]') + '\n## Tests\n- AC-1: exercises lookup\n',
  });
  resetAll(amend(copyOf(d), reviseBehavior(old)), 'unmapped Behavior criterion');
  resetAll(amend(copyOf(d), old.replace(data, '- Add a nullable index to the model table in db/model.js (AC-1).')), 'unmapped Data criterion');
  writeFileSync(file(d, 'TASK.md'), read(file(d, 'TASK.md')).replace('lookup behavior', 'revised lookup behavior'));
  resetAll(amend(d, old), 'unmapped TASK.md criterion');

  const range = twoPathEvidenceRun(true, {
    plan: (plan) => plan.replace('  - path: OrderProcessor.js\n    criteria: [AC-2]', '  - path: OrderProcessor.js\n    criteria: [AC-2..AC-4]'),
  });
  resetAll(range.amend(range.d, reviseBehavior(range.old)), 'scope range is unmapped even when AC-1 has a valid row');
});

test('A500: test bullets citing affected criteria invalidate the recorded test name or file', () => {
  for (const testReference of ['"second works"', '`tests/second.test.js`']) {
    const { d, old, amend, file } = twoPathEvidenceRun(true, {
      plan: (plan) => plan + '\n## Tests\n- AC-1: exercises\n  ' + testReference + '\n',
    });
    resetAll(amend(copyOf(d), reviseBehavior(old)), testReference);
    resetAll(amend(copyOf(d), old.replace(data, '- Add a nullable index to the model table in db/model.js (AC-1).')), 'Data adds AC-1');
    writeFileSync(file(d, 'TASK.md'), read(file(d, 'TASK.md')).replace('lookup behavior', 'revised lookup behavior'));
    resetAll(amend(d, old), 'TASK.md changes AC-1');
  }
});

test('A500: PLAN and TASK criteria follow unchanged transitive references', () => {
  const mapMiddle = (/** @type {string} */ plan) => plan.replace('criteria: [AC-1, AC-2]', 'criteria: [AC-1, AC-2, AC-3]');
  const planChain = twoPathEvidenceRun(true, {
    plan: (plan) => mapMiddle(plan).replace(otherBehavior, otherBehavior + ' with the AC-3 result\n- AC-3: completes with the AC-1 result'),
  });
  resetAll(planChain.amend(copyOf(planChain.d), planChain.old.replace(data, '- Add a nullable index to the model table in db/model.js (AC-2).')), 'Data names an affected criterion');
  resetAll(planChain.amend(planChain.d, reviseBehavior(planChain.old)), 'unchanged PLAN criteria cite AC-1 through AC-3');

  const { d, old, amend, file } = twoPathEvidenceRun(true, {
    taskExtra: '- AC-2: completes with the AC-3 result\n- AC-3: completes with the AC-1 result',
    plan: mapMiddle,
  });
  writeFileSync(file(d, 'TASK.md'), read(file(d, 'TASK.md')).replace('lookup behavior', 'revised lookup behavior'));
  resetAll(amend(d, old), 'unchanged TASK criteria cite AC-1 through AC-3');
});

test('A500: unchanged references in Tests and Data extend the criterion reset', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, {
    plan: (plan) => plan.replace('criteria: [AC-1, AC-2]', 'criteria: [AC-1, AC-2, AC-3]')
      .replace(data, data + '\n- Create an index (AC-3, AC-1).') +
      '\n## Tests\n- AC-2: exercises the AC-3 result\n',
  });
  resetAll(amend(d, reviseBehavior(old)), 'AC-1 is cited by AC-3 in Data, then by AC-2 in Tests');
});

test('A500: scope names match singular prose', () => {
  const plural = twoPathEvidenceRun(true, { second: 'orders.js' });
  const output = plural.amend(plural.d, plural.old.replace(data, '- Add a nullable index to the order table in db/model.js.'));
  resetAll(output, 'order matches orders.js');
  assert.match(output, /ask again: orders\.js \(PLAN\.md ## Data affects this path\)/, 'not reset as an unknown word');
});

for (const second of ['Persistence/Configurations/OrderConfiguration.js', 'OrderDbContext.js', 'OrderRepository.js']) {
  test(`A500: a storage edit resets ${second}`, () => {
    const { d, old, amend } = twoPathEvidenceRun(true, { second });
    resetAll(amend(d, old.replace(data, '- Add a nullable index to the model table in db/model.js.')), second);
  });
}

test('A500: ordinary Behaviour numbers and literals preserve unrelated records', () => {
  const { d, old, amend } = twoPathEvidenceRun(true);
  for (const line of [
    '- AC-1: db/model.js returns HTTP 404 and JSON null',
    '- AC-1: db/model.js returns true for 2.5 and false for 0',
    '- AC-1: db/model.js returns true for +2.5e+3',
  ]) assert.match(amend(copyOf(d), old.replace(behavior, line)), /keep: OrderProcessor\.js/);
  for (const line of [
    '- AC-1: db/model.js returns MissingResult', '- AC-1: db/model.js returns src/missing.js', '- AC-1: db/model.js returns `404`',
    '- AC-1: db/model.js returns "ready"', '- AC-1: db/model.js returns []',
  ]) {
    resetAll(amend(copyOf(d), old.replace(behavior, line)), line);
  }
});

test('A500: uncertain criterion edits and references to shared test support reset all evidence', () => {
  const { d, old, amend, file } = twoPathEvidenceRun(true);
  const several = amend(copyOf(d), reviseBehavior(old).replace(otherBehavior, '- AC-2: OrderProcessor.js completes the revised calculation'));
  resetAll(several, 'several PLAN criteria changed');
  assert.match(several, /changed outside a single one-line criterion/);
  resetAll(amend(copyOf(d), old.replace(behavior, '- AC-1: db/model.js uses `common.js`')), 'shared test support referenced');
  writeFileSync(file(d, 'TASK.md'), read(file(d, 'TASK.md')).replace('second behavior', 'revised second behavior'));
  const different = amend(d, reviseBehavior(old));
  resetAll(different, 'different criteria changed across PLAN and TASK');
  assert.match(different, /multiple criteria changed across PLAN.md and TASK.md/);

  const multi = twoPathEvidenceRun(true, { taskExtra: '  lookup note continues on this line\n- AC-2: second behavior' });
  writeFileSync(multi.file(multi.d, 'TASK.md'), read(multi.file(multi.d, 'TASK.md')).replace('lookup behavior', 'revised lookup behavior'));
  resetAll(multi.amend(multi.d, multi.old), 'multi-line TASK criterion');

  const nonStorage = twoPathEvidenceRun(true, { first: 'src/Record.js' });
  resetAll(nonStorage.amend(nonStorage.d, nonStorage.old.replace(data.replace('db/model.js', 'src/Record.js'), '- Add a nullable index to the model table in src/Record.js.')), 'no recognized persistence path');
});

test('A500: unmapped scope rows and recorded test files with changed criteria reset their dependent evidence', () => {
  const unmapped = twoPathEvidenceRun(true, {
    plan: (plan) => plan.replace('  - path: OrderProcessor.js\n    criteria: [AC-2]', '  - path: OrderProcessor.js\n    criteria: [unmapped]'),
  });
  resetAll(unmapped.amend(unmapped.d, reviseBehavior(unmapped.old)), 'scope row without AC ids');
  const named = twoPathEvidenceRun(true, {
    plan: (plan) => plan.replace('  - path: tests/second.test.js\n    criteria: [AC-2]', '  - path: tests/second.test.js\n    criteria: [AC-1]'),
  });
  resetAll(named.amend(named.d, reviseBehavior(named.old)), 'recorded test file maps to the changed criterion');
});

test('A500: reset RED cannot be reused by worker-evidence GREEN', () => {
  const { d, old, amend, first } = twoPathEvidenceRun(true);
  assert.match(amend(d, reviseBehavior(old)), /ask again: db\/model\.js/);
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'resume implementation');
  appendFileSync(path.join(d, first), '// revised behavior\n');
  refused(A(d, ['worker-evidence', 'LC', 'GREEN', 'pass'], { role: 'implementer',
    input: 'command: npm test\ntarget: db/model.js\ntest_durations: model works=1\n' }),
  'a reset RED is ineligible', /no RED evidence for db\/model\.js/);
});

test('A500: a sealed but incorrect TASK baseline resets evidence', () => {
  const { d, old, amend, file } = twoPathEvidenceRun(true);
  const dir = file(d, '');
  const baseline = ledgerRows(context(d), dir, 'evidence-plan-base').at(-1);
  assert.ok(baseline);
  const task = readFileSync(file(d, 'TASK.md'), 'latin1'); // the ledger keeps the file's bytes
  const wrong = task.replace('lookup behavior', 'different lookup behavior');
  ledgerAppend(dir, 'lead', 'evidence-plan-base', '-', '-', baseline.detail.replace(/taskData=\S+/, 'taskData=' + Buffer.from(JSON.stringify(wrong)).toString('base64url')));
  writeFileSync(file(d, 'TASK.md'), task.replace('lookup behavior', 'revised lookup behavior'), 'latin1');
  resetAll(amend(d, old), 'the baseline text must match the frozen hash');
});

test('A500: current plan links require a current TASK hash and v4 carries require both task and seal', () => {
  const { d, old, amend, file, second } = twoPathEvidenceRun(true);
  const dir = file(d, '');
  const record = file(d, 'worker-evidence/RED-2.yaml');
  const fields = textLines(read(record));
  const field = (/** @type {string} */ key) => fieldOf(fields, key);
  assert.ok(workerEvidenceBound(context(d), dir, record, second, field));
  assert.equal(workerEvidenceBound(context(d), dir, record, second, (key) => key === 'task_sha256' ? '0'.repeat(64) : field(key)), false);
  writeFileSync(file(d, 'TASK.md'), read(file(d, 'TASK.md')).replace('lookup behavior', 'revised lookup behavior'));
  assert.match(amend(d, old), /keep: OrderProcessor\.js/);
  const ctx = context(d);
  const carry = ledgerRows(ctx, dir, 'evidence-path-carry').at(-1);
  assert.ok(carry);
  assert.ok(carriedEvidence(ctx, dir, record, second));
  const payload = JSON.parse(Buffer.from(carry.detail, 'base64url').toString());
  assert.equal(payload.task, sectionValue(ctx, dir, 'freeze', 'task_sha256'));
  const ledgerFile = file(d, 'LEDGER.log');
  const log = read(ledgerFile);
  const edited = Buffer.from(JSON.stringify({ ...payload, task: field('task_sha256') })).toString('base64url');
  ledgerAppend(dir, 'lead', 'evidence-path-carry', '-', '-', edited);
  assert.equal(carriedEvidence(context(d), dir, record, second), false, 'a correctly sealed v4 carry names the wrong task');
  const tampered = Buffer.from(JSON.stringify({ ...payload, review: true })).toString('base64url');
  writeFileSync(ledgerFile, log.replace(carry.detail, tampered));
  assert.throws(() => carriedEvidence(context(d), dir, record, second), /lifecycle ledger chain broken/);
});

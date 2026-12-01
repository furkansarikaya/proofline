// @ts-check
// A414 (issue 409 AC-3, AC-4, AC-5): a test over its time budget that the base commit runs at or over the budget too, under the same command, and that the change does not slow
// by more than 20% AND 200 ms is an info finding (it does not block REVIEW_TESTS, the completion report names it); a test no `## Tests` line names takes its kind from the lead's
// record or from the files its command names (an exact import of a browser-test library), never from a word. The numbers are those of GH-48 of proofline-site: guards.test.mjs
// 2377.392 ms against 2000 ms with 2490.6 / 2681.4 ms on the base, QA-8 2692.391 ms and QA-9 2600.684 ms (Chromium) against the unit budget. No test waits or reads a clock:
// the "test command" is a node one-liner that prints a fixed result line.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { Config, configLines } from '../../control-plane/agents/scripts/core/config.mjs';
import { ledgerAppend } from '../../control-plane/agents/scripts/core/lock.mjs';
import { baseVerdict, budgetCheck, kindNameKey, planKinds } from '../../control-plane/agents/scripts/core/testmeasure.mjs';
import { missingFindings } from '../../control-plane/agents/scripts/core/testreview.mjs';
import { checkFast } from '../../skills/test-trust/scripts/validate-findings.mjs';
import { A, accepted, plantGreen, project, refused, worker } from '../lib/harness.mjs';
import { setCmd } from './helper-lib.mjs';

const CFG = new Config('x', configLines(readFileSync(path.join(import.meta.dirname, '..', '..', 'control-plane', 'agents', 'config.yaml'), 'utf8')));
const GUARDS = 'guards write nothing, name the address in every failure and reject bad usage';

// ---- the margin (AC-3, AC-4): a table at the boundary --------------------------------------------------------------------------------------------------------------------

test('the verdict of a test over its budget given its base time: info only when the base is over too and the change is not both 20% and 200 ms slower', () => {
  /** @type {Array<[string, number, number[], number[], 'info' | 'blocking']>} */
  const rows = [
    ['GH-48 guards.test.mjs, two paired runs (the change is 175.6 and 198.4 ms faster)', 2000, [2315.0, 2483.0], [2490.6, 2681.4], 'info'],
    ['AC-4: under the budget on the base (41% and 700 ms slower)', 2000, [2400], [1700], 'blocking'],
    ['AC-4: 12.5% and 250 ms slower, over on the base', 2000, [2250], [2000], 'info'],
    ['at the budget on the base counts as over', 2000, [2100], [2000], 'info'],
    ['just under the budget on the base', 2000, [2100], [1999.9], 'blocking'],
    ['exactly 20% slower is not more than 20%', 2000, [2400], [2000], 'info'],
    ['just over 20% and over 200 ms', 2000, [2401], [2000], 'blocking'],
    ['exactly 20% in decimals (2000.3 x 1.2 is below 2400.36 in binary)', 2000, [2400.36], [2000.3], 'info'],
    ['a 190 ms slow-down at 31% (small budget)', 500, [790], [600], 'info'],
    ['200 ms at 33%', 500, [800], [600], 'blocking'],
    ['one of two runs is a real slow-down', 2000, [2100, 3000], [2050, 2050], 'blocking'],
    ['no base time', 2000, [2300], [], 'blocking'],
  ];
  for (const [what, budget, change, base, want] of rows) assert.equal(baseVerdict(budget, change, base), want, what);
});

test('budgetCheck: a base time under the same command turns the finding into a BASE-OVER info line; another command, a base under budget or no base keeps the finding', () => {
  const durations = [{ name: GUARDS, ms: 2377.392, command: 'npm test' }];
  const base = (/** @type {string} */ cmd, /** @type {number} */ ms) => ({ base: 'abcdef1234567890', times: new Map([[`${cmd}\0${GUARDS}`, ms]]) });
  const info = budgetCheck(durations, [], CFG, new Map(), { base: base('npm test', 2490.6) });
  assert.deepEqual(info.findings, []);
  assert.equal(info.info.length, 1);
  assert.match(info.info[0], /^BASE-OVER test "guards write nothing, .*" \(unit\) took 2377\.39 ms, over its 2000 ms test budget \(config\), and 2490\.6 ms on the base commit abcdef123456 under the same command `npm test`/);
  for (const [what, b] of /** @type {Array<[string, any]>} */ ([['another command on the base', base('npm run test:guards', 2490.6)], ['under the budget on the base', base('npm test', 1700)], ['no base measurement', undefined]])) {
    const r = budgetCheck(durations, [], CFG, new Map(), { base: b });
    assert.deepEqual(r.info, [], what);
    assert.match(r.findings[0], /^BUDGET test "guards write nothing/, what);
  }
});

test('the kind of a test no plan line names: the plan first, then the lead\'s record, then the files of its command, else the default kind', () => {
  const pk = planKinds('## Tests\n\n- AC-1: `tests/search.mjs` "slash opens the search panel" — opens it (test_kind: unit)\n');
  const d = [{ name: 'QA-8: the close button keeps its name', ms: 2692.391, command: 'node --test tests/search.mjs' }, { name: 'slash opens the search panel', ms: 2692.391, command: 'node --test tests/search.mjs' }, { name: 'QA-9: no horizontal overflow', ms: 2600.684, command: 'npm run test:search' }];
  const kinds = new Map([[kindNameKey('QA-9: No horizontal overflow '), 'e2e']]);
  const r = budgetCheck(d, pk.names, CFG, new Map(), { kinds, commandKind: (c) => (c === 'node --test tests/search.mjs' ? 'e2e' : '') });
  assert.deepEqual(r.tests.map((t) => [t.name, t.kind, t.kindSource]), [['QA-8: the close button keeps its name', 'e2e', 'command files'], ['slash opens the search panel', 'unit', 'plan'], ['QA-9: no horizontal overflow', 'e2e', 'lead record']]);
  assert.deepEqual(r.findings, ['BUDGET test "slash opens the search panel" (unit) took 2692.39 ms, over its 2000 ms test budget (config)'], 'a unit test of the same file stays over the unit budget; the e2e tests are under 60000 ms');
  assert.equal(budgetCheck(d.slice(0, 1), [], CFG, new Map()).findings.length, 1, 'without a record or a command kind the default kind (unit) applies, as before');
});

test('the test-trust validator: base_over is cleared only with the numbers of the rule', () => {
  const f = (/** @type {Record<string, unknown>} */ o, verdict = 'cleared') => ({ findings: [{ id: 'F001', kind: 'over_budget', verdict, test: { file: 'tests/guards.test.mjs', name: GUARDS }, observed: { measured_ms: 2377.392, budget_ms: 2000, budget_source: 'config', outcome: 'base_over', ...o } }] });
  assert.deepEqual(checkFast(f({ base_ms: 2490.6 })), []);
  assert.match(checkFast(f({}))[0], /base_over needs "base_ms"/);
  assert.match(checkFast(f({ base_ms: 1700, measured_ms: 2400 }))[0], /base_over needs "base_ms" at or over budget_ms/);
  assert.match(checkFast(f({ base_ms: 2000, measured_ms: 2401 }))[0], /more than 20% and at least 200 ms slower/);
  assert.match(checkFast(f({ base_ms: 2490.6 }, 'confirmed'))[0], /does not match verdict/);
});

// ---- the run: build-record base, the review input and its obligations ----------------------------------------------------------------------------------------------------

/** A test command that prints one passing node:test result line with a fixed duration (no test runs, no clock). @param {number} ms */
const printer = (ms) => `node -e 'console.log(String.fromCharCode(10004)+\` ${GUARDS} (${ms}ms)\`)'`;
/** The run at IMPLEMENTING with RED recorded, its test command printing the base time, the measurement stamp on its ledger, and a GREEN of that command with the change's time. @param {number} baseMs */
function measured(baseMs) {
  const d = project({ topology: 'orchestrated', planExtra: '\n## Tests\n\n- AC-1: `impl_test.txt` "lookup returns the stored value" — it returns it (test_kind: unit)\n' });
  setCmd(d, 'test', printer(baseMs));
  ledgerAppend(path.join(d, '.agents/runs/LC'), 'lead', 'start', '-', 'PLANNED', 'task=tasks/LC.md adapter=markdown measure=1');
  worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  plantGreen(d, printer(baseMs), `${GUARDS}=2377.392`);
  return d;
}
const ctxOf = (/** @type {string} */ d) => new Context({ env: { PATH: process.env.PATH ?? '' }, cwd: d, stdout: { write: () => true }, stderr: { write: () => true }, scriptPath: `${d}/.agents/scripts/agent.sh` }, `${d}/.agents/scripts/agent.sh`);
/** The obligations of the guards test a findings document leaves open. @param {string} d @param {Record<string, unknown>} observed */
const open = (d, observed) => missingFindings(ctxOf(d), 'LC', { findings: [{ id: 'F001', kind: 'over_budget', verdict: 'cleared', test: { file: 'tests/guards.test.mjs', name: GUARDS }, observed }] }).filter((m) => m.startsWith('findings.json has no over_budget finding'));

test('GH-48 guards test: build-record base measures the base under the same command; over budget on both is info, not a BUDGET finding; a real slow-down stays blocking and cannot be cleared as base_over', () => {
  refused(A(measured(2490.6), ['build-record', 'LC', 'base'], { role: 'reviewer' }), 'a reviewer runs the base measurement', 'only the lead runs the base measurement');
  const d = measured(2490.6);
  const r = accepted(A(d, ['build-record', 'LC', 'base']), 'base measurement');
  assert.match(r.out, /base measurement: 1 test duration/);
  const scan = A(d, ['build-record', 'LC', 'scan'], { role: 'reviewer' }).out;
  assert.match(scan, /^ {2}info: BASE-OVER test "guards write nothing, .*" \(unit\) took 2377\.39 ms, over its 2000 ms test budget \(config\), and 2490\.6 ms on the base commit/m);
  assert.doesNotMatch(scan, /finding: BUDGET test "guards/);
  const obs = { measured_ms: 2377.392, budget_ms: 2000, budget_source: 'config', outcome: 'base_over', base_ms: 2490.6 };
  assert.deepEqual(open(d, obs), [], 'the info finding answers the BASE-OVER line');
  assert.equal(open(d, { ...obs, outcome: 'over' }).length, 1, 'a BASE-OVER line is answered only by the base_over clearing');
  // a base measured for another base commit than the run's current one is stale: blocking again
  const run = `${d}/.agents/runs/LC/RUN.yaml`; const runText = readFileSync(run, 'utf8');
  writeFileSync(run, runText.replace(/^( {2}base_sha: )"?([0-9a-f]+)"?$/m, (_, k, v) => `${k}${'0'.repeat(v.length)}`));
  assert.match(A(d, ['build-record', 'LC', 'scan'], { role: 'reviewer' }).out, /finding: BUDGET test "guards/, 'a stale base measurement still turned the finding into info');
  writeFileSync(run, runText);
  // the base file edited after the measurement: the sealed row no longer matches, the finding is blocking again
  writeFileSync(`${d}/.agents/runs/LC/base-measure.tsv`, readFileSync(`${d}/.agents/runs/LC/base-measure.tsv`, 'utf8').replace('2490.6', '2990.6'));
  assert.match(A(d, ['build-record', 'LC', 'scan'], { role: 'reviewer' }).out, /finding: BUDGET test "guards/);

  const slow = measured(1700);
  accepted(A(slow, ['build-record', 'LC', 'base']), 'base measurement under budget');
  assert.match(A(slow, ['build-record', 'LC', 'scan'], { role: 'reviewer' }).out, /^ {2}finding: BUDGET test "guards write nothing, .*" \(unit\) took 2377\.39 ms/m);
  assert.equal(open(slow, { ...obs, base_ms: 1700 }).length, 1, 'a real overrun is never cleared as base_over');
});

test('GH-48 QA-8 and QA-9 (AC-5): an exact import of the browser library or the lead\'s kind record gives e2e; a word in a comment or a string, the implementer, or a plan-named test does not', () => {
  const d = measured(2490.6);
  writeFileSync(`${d}/search.test.mjs`, "import { test } from 'node:test';\nimport { chromium } from 'playwright';\ntest('QA-8', async () => { await chromium.launch(); });\n");
  writeFileSync(`${d}/words.test.mjs`, "// import { chromium } from 'playwright';\nimport { test } from 'node:test';\nconst note = \"import x from 'playwright'\";\ntest('QA-10', () => note);\n");
  plantGreen(d, 'node --test search.test.mjs', 'QA-8: the close button has no label-content-name-mismatch and keeps its name=2692.391; lookup returns the stored value=2692.391');
  plantGreen(d, 'node --test words.test.mjs', 'QA-10: a test that only names the library=2692.391');
  writeFileSync(`${d}/types.test.mjs`, "import type { Browser } from 'playwright';\nimport { test } from 'node:test';\ntest('QA-11', () => {});\n");
  plantGreen(d, 'node --test types.test.mjs', 'QA-11: a type-only import loads nothing=2692.391');
  plantGreen(d, 'npm run test:search', 'QA-9: no horizontal overflow from 320 to 1100 px=2600.684');
  const scan = () => A(d, ['build-record', 'LC', 'scan'], { role: 'reviewer' }).out;
  let s = scan();
  assert.match(s, /kind: QA-8: the close button .* is e2e by the command files/);
  assert.doesNotMatch(s, /BUDGET test "QA-8/, 'QA-8 is under the e2e budget of 60000 ms');
  assert.match(s, /finding: BUDGET test "lookup returns the stored value" \(unit\)/, 'a plan-named unit test of the same file keeps the unit budget');
  assert.match(s, /finding: BUDGET test "QA-10: a test that only names the library" \(unit\)/, 'a word in a comment or a string is no import');
  assert.match(s, /finding: BUDGET test "QA-11: a type-only import loads nothing" \(unit\)/, 'an import type loads no browser library');
  assert.match(s, /finding: BUDGET test "QA-9: no horizontal overflow/, 'a command that names no file infers nothing');
  refused(A(d, ['build-record', 'LC', 'kind', 'e2e', 'QA-9: no horizontal overflow from 320 to 1100 px'], { role: 'implementer' }), 'the implementer records the kind of its own test', 'only the lead records the kind');
  refused(A(d, ['build-record', 'LC', 'kind', 'e2e', 'lookup returns the stored value']), 'a kind record for a plan-named test', 'its kind is the plan');
  const plan = readFileSync(`${d}/.agents/runs/LC/PLAN.md`, 'utf8');
  accepted(A(d, ['build-record', 'LC', 'kind', 'e2e', 'QA-9: no horizontal overflow from 320 to 1100 px']), 'the lead\'s kind record');
  assert.equal(readFileSync(`${d}/.agents/runs/LC/PLAN.md`, 'utf8'), plan, 'the kind record changed the plan');
  s = scan();
  assert.doesNotMatch(s, /BUDGET test "QA-9/);
  assert.match(s, /kind: QA-9: no horizontal overflow .* is e2e by the lead record/);
});

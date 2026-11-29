// @ts-check
// A391 (issue 379 AC-6, AC-11): review waste the control plane can remove without loosening a Core invariant.
// AC-6: a test-data fixture is not in the read-set of REVIEW_PLAN and REVIEW_RULES, so a fix round that changes only tests and fixtures keeps their pass;
// REVIEW_TESTS, SECRETS and SECURITY still read it, and a product change still makes plan and rules review run again (Core invariant 1).
// AC-9: the proof-review size check counts neither tests, fixtures nor `.agents/` run files (still reviewed); its globs are the control plane's A364 ones (a drift guard: the skill cannot import the core).
// AC-11: a plan whose `## UI` says `visual_proof: none` needs no QA:visual focus while the diff touches no style or layout rule; a stylesheet, a style block, a class or
// style attribute or a layout line in the diff makes it required again, and any doubt keeps it (Core invariant 6).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { A, gateStatus, must, passAll, rec, scaffold } from '../lib/harness.mjs';
import { worker2 } from './gates-s4-lib.mjs';
import { FIXTURE_GLOBS, TEST_PATH_GLOBS } from '../../control-plane/agents/scripts/core/pathkind.mjs';

const RUN = '.agents/runs/LC';
const FIX = 'tests/fixtures/data.json';
const NOTES = 'REVIEW_TESTS-1|blocking|impl_test.txt:1|the test asserts nothing about the empty key|traced: empty key -> nil';

/** The newest gate record file of a gate. @param {string} d @param {string} g */
const recordOf = (d, g) => `${d}/${RUN}/gates/${readdirSync(`${d}/${RUN}/gates`).filter((n) => n.endsWith(`-${g}.yaml`)).sort().pop()}`;
/** The paths of the recorded read-set of a gate. @param {string} d @param {string} g */
const rsOf = (d, g) => readFileSync(recordOf(d, g).replace(/\.yaml$/, '.readset'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('|')[0]);
/** One fix round on one file: FIX evidence, then IMPLEMENTED. @param {string} d @param {string} f @param {string} line */
function fix(d, f, line) { worker2(d, 'FIX', 'pass', f, line); must(d, ['handoff', 'LC', 'IMPLEMENTED']); }

/** A CRITICAL run at IMPLEMENTED with every gate passed, whose patch holds a product file, a test and the data file FILE. @param {string} file @param {string} [kind] */
function passedWith(file, kind) {
  const d = scaffold({ cls: 'CRITICAL', scopeNamed: file, ...(kind ? { kindClaim: `${file}=${kind}` } : {}) });
  worker2(d, 'RED', 'fail', file, '{"key": "value"}');
  worker2(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker2(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  passAll(d);
  return d;
}

/** REVIEW_TESTS fails and the run returns to IMPLEMENTING. @param {string} d */
function testsFail(d) { rec(d, 'REVIEW_TESTS', 'FAIL', [NOTES]); must(d, ['handoff', 'LC', 'IMPLEMENTING']); }

test('AC-6: a fixture under tests/fixtures is outside the read-set of plan and rules review and inside that of tests, security and QA', () => {
  const d = passedWith(FIX);
  for (const g of ['REVIEW_PLAN', 'REVIEW_RULES']) assert.deepEqual(rsOf(d, g), ['impl.txt'], `${g} reads the product file only`);
  for (const g of ['REVIEW_TESTS', 'SECURITY', 'QA', 'VERIFY']) assert.ok(rsOf(d, g).includes(FIX), `${g} still reads the fixture`);
});

test('AC-6: a fix round that changes only a test and a fixture keeps REVIEW_PLAN and REVIEW_RULES; REVIEW_TESTS, SECRETS and SECURITY run again', () => {
  const d = passedWith(FIX);
  testsFail(d);
  worker2(d, 'FIX', 'pass', FIX, '{"key": ""}');
  fix(d, 'impl_test.txt', 'test: a missing key is nil');
  for (const g of ['REVIEW_PLAN', 'REVIEW_RULES']) assert.equal(gateStatus(d, g), 'pass', `${g} must survive a tests-and-fixtures fix round`);
  for (const g of ['REVIEW_TESTS', 'SECRETS', 'SECURITY', 'VERIFY']) assert.notEqual(gateStatus(d, g), 'pass', `${g} must run again`);
});

test('AC-6 invariant 1: a product change in the fix round still makes plan and rules review run again', () => {
  const d = passedWith(FIX);
  testsFail(d);
  worker2(d, 'FIX', 'pass', FIX, '{"key": ""}');
  fix(d, 'impl.txt', 'impl: a missing key is nil');
  for (const g of ['REVIEW_PLAN', 'REVIEW_RULES', 'SECURITY']) assert.notEqual(gateStatus(d, g), 'pass', `${g} must run after a product change`);
});

test('AC-6 in doubt the fixture is read: a plan that claims it as code, or an executable file in a fixture folder, stays in the read-set and re-runs plan and rules', () => {
  for (const [file, kind] of [[FIX, 'code'], ['fixtures/setup.sh', undefined]]) {
    const d = passedWith(/** @type {string} */ (file), kind);
    for (const g of ['REVIEW_PLAN', 'REVIEW_RULES']) assert.ok(rsOf(d, g).includes(/** @type {string} */ (file)), `${g} reads ${file}`);
    testsFail(d);
    fix(d, /** @type {string} */ (file), 'echo changed');
    for (const g of ['REVIEW_PLAN', 'REVIEW_RULES']) assert.notEqual(gateStatus(d, g), 'pass', `${g} must run after ${file} changed`);
  }
});

// ---- AC-9 --------------------------------------------------------------------------------------------------------------------

test('AC-9: the proof-review size check names the A364 test and fixture globs and .agents/ as not counted, and the thresholds count only the rest', () => {
  const md = readFileSync(new URL('../../skills/proof-review/references/TARGET.md', import.meta.url), 'utf8');
  const sec = md.slice(md.indexOf('## 4. Size check'), md.indexOf('## 5. Risk order'));
  const rule = sec.slice(sec.indexOf('**Not counted for the size decision, still reviewed**'), sec.indexOf('If the counted changed lines exceed'));
  assert.ok(rule.length > 0, 'the not-counted rule stands before the thresholds');
  const test = rule.slice(rule.indexOf('a **test file**'), rule.indexOf('a **fixture'));
  for (const g of TEST_PATH_GLOBS.split(' ')) assert.ok(test.includes(`\`${g}\``), `test glob ${g} is named`);
  const fixture = rule.slice(rule.indexOf('a **fixture'), rule.indexOf('a **run file**'));
  for (const g of new Set(FIXTURE_GLOBS.split(' ').map((x) => x.replace(/^\*\*\//, '').replace(/\*\*$/, '')))) assert.ok(fixture.includes(`\`${g}\``), `fixture folder ${g} is named`);
  assert.match(rule, /under `\.agents\/`/);
  assert.match(rule, /stay in the review/);
  assert.match(sec, /If the counted changed lines exceed \*\*800\*\* or the counted changed files exceed \*\*30\*\*/);
});

// ---- AC-11 -------------------------------------------------------------------------------------------------------------------

const UI_NONE = '## UI\n\nthe page shows the stored value\n\nvisual_proof: none\nvisual_writes: none, the page sends no writes\n';
const UI_AC = '## UI\n\nthe page shows the stored value\n\nvisual_proof: AC-1\nvisual_writes: none, the page sends no writes\n';

/** A STANDARD run whose scope holds the UI file FILE; the worker writes TEXT into it. @param {string} planExtra @param {string} file @param {string} text */
function uiRun(planExtra, file, text) {
  const d = scaffold({ cls: 'STANDARD', scopeNamed: file, planExtra });
  worker2(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker2(d, 'GREEN', 'pass', file, text);
  return d;
}
/** The `needs` of the VERIFY gate as `agent.sh pipeline` prints them. @param {string} d */
const visualNeeded = (d) => /^focus\.QA\.visual=/m.test(A(d, ['pipeline', 'LC']).out);

test('AC-11: visual_proof none and a markup-only diff of a UI file need no QA:visual focus', () => {
  const d = uiRun(UI_NONE, 'src/page.html', '<p>the stored value</p>');
  assert.equal(visualNeeded(d), false, 'a markup-only change with visual_proof none must not need the visual check');
});

test('AC-11 in doubt required: a class attribute, a style block, a stylesheet or a layout line in the diff keeps QA:visual', () => {
  for (const [file, text] of [['src/page.html', '<p class="note">the stored value</p>'], ['src/page.html', '<style>p { color: red; }</style>'], ['src/page.css', 'p { margin: 0; }'],
    ['src/page.html', '<main data-layout="grid"><p>x</p></main>']]) {
    const d = uiRun(UI_NONE, /** @type {string} */ (file), /** @type {string} */ (text));
    assert.equal(visualNeeded(d), true, `${file} with ${text} must keep the visual check`);
  }
});

test('AC-11: a plan without visual_proof none keeps QA:visual for a markup-only change', () => {
  for (const extra of [UI_AC, '## UI\n\nthe page shows the stored value\nvisual_writes: none, the page sends no writes\n']) {
    const d = uiRun(extra, 'src/page.html', '<p>the stored value</p>');
    assert.equal(visualNeeded(d), true, `plan ${JSON.stringify(extra)} must keep the visual check`);
  }
});

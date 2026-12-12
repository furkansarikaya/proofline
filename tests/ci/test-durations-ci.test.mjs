// @ts-check
// Issue 266 package 3a (A277): the CI duration report. The maths run on recorded reporter output (tests/fixtures/test-durations/) with an injected runner, so nothing waits or
// reads a clock; two smoke tests start the real `node --test` on tiny files in a throwaway folder (a passing one and a failing one: the verdict is node's). The workflow pins read ci.yml.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULTS } from '../../control-plane/agents/scripts/core/testmeasure.mjs';
import { tmp } from '../lib/harness.mjs';
import { FLOOR } from './derive-budgets.mjs';
import { lineOf } from './test-durations-reporter.mjs';
import { analyse, parseEvents } from './test-durations.mjs';
import { budgetOf, budgetProblems, main, overBudget, overLines, parseStrict, referenceWorkload, renderSummary, requestedFiles, busyShare, cpuBusy, markedEvents, sampleUntil, scaleMilli, speedFactor, STALL, stallWork, watchReader } from './test-durations-ci.mjs';

const repo = path.resolve(import.meta.dirname, '../..');
const fx = (/** @type {string} */ n) => readFileSync(path.join(repo, 'tests', 'fixtures', 'test-durations', n), 'utf8');
const ci = readFileSync(path.join(repo, '.github/workflows/ci.yml'), 'utf8');
const budgetsJson = JSON.parse(readFileSync(path.join(import.meta.dirname, 'test-budgets.json'), 'utf8'));
/** @param {string} name */
const job = (name) => (new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z0-9-]*:\\n|^  #|(?![\\s\\S]))`, 'm').exec(ci) ?? [])[1] ?? '';

test('budgetOf: the built-in A275 numbers are the fallback, a dir entry sets the kind (longest prefix wins) and may override a number, the scale multiplies and rounds up', () => {
  assert.deepEqual(budgetOf({}, 'tests/x/a.test.mjs'), { kind: 'unit', test: 2000, suite: 30000 });
  const b = { dirs: { 'tests/core': { kind: 'integration' }, 'tests/core/special': { kind: 'e2e', test_ms: 5000 } }, kinds: { integration: { suite_ms: 99999 } } };
  assert.deepEqual(budgetOf(b, 'tests/core/a.test.mjs'), { kind: 'integration', test: 10000, suite: 99999 });
  assert.deepEqual(budgetOf(b, 'tests/core/special/a.test.mjs'), { kind: 'e2e', test: 5000, suite: 600000 });
  assert.equal(budgetOf(b, 'tests/corex/a.test.mjs').kind, 'unit', 'a prefix is a path prefix, not a text prefix');
  assert.deepEqual(budgetOf({ timeouts_scale: 1.5 }, 'a'), { kind: 'unit', test: 3000, suite: 45000 });
  assert.equal(scaleMilli({ timeouts_scale: 20 }), 1000, 'out of range is 1, as in the control plane');
  assert.equal(scaleMilli({ timeouts_scale: '0.5' }), 500);
  assert.equal(budgetOf({ dirs: { t: { kind: 'bogus', test_ms: -4 } }, default_kind: 'bogus' }, 't/x').test, DEFAULTS.unit.test_ms, 'bad data falls back to the defaults');
});

test('budgetOf: a `files` row for exactly one file overrides the numbers of its dir last, other files are unaffected', () => {
  const b = { dirs: { 'tests/core': { kind: 'integration' } }, files: { 'tests/core/a.test.mjs': { test_ms: 33000 } } };
  assert.deepEqual(budgetOf(b, 'tests/core/a.test.mjs'), { kind: 'integration', test: 33000, suite: 120000 });
  assert.deepEqual(budgetOf(b, 'tests/core/b.test.mjs'), { kind: 'integration', test: 10000, suite: 120000 });
  assert.equal(budgetOf({ ...b, timeouts_scale: 2 }, 'tests/core/a.test.mjs').test, 66000, 'the scale applies to a files row too');
});

test('test-budgets.json: ENFORCED (enforce true), valid, the kinds are the A275 defaults, the dirs are the pinned kinds, every file row exists, is a whole number between the absolute floors and the upper bounds', () => {
  assert.equal(budgetsJson.enforce, true);
  assert.deepEqual(budgetProblems(budgetsJson), []);
  assert.equal(budgetsJson.timeouts_scale, 1, 'CI uses the default scale');
  assert.equal(budgetsJson.default_kind, 'unit');
  assert.ok(Number.isInteger(budgetsJson.calibration?.nominal_ms) && budgetsJson.calibration.nominal_ms > 0 && budgetsJson.calibration.nominal_ms <= 60000, 'calibration.nominal_ms: the median of the runner-speed workload over CI runs');
  for (const k of ['unit', 'integration', 'e2e']) assert.deepEqual(budgetsJson.kinds[k], DEFAULTS[/** @type {'unit'} */ (k)], k);
  assert.deepEqual(budgetsJson.dirs, Object.fromEntries([['tests/bench', 'integration'], ['tests/benchmark', 'integration'], ['tests/ci', 'integration'], ['tests/core', 'integration'], ['tests/e2e', 'integration'],
    ['tests/enforcement', 'integration'], ['tests/generator', 'unit'], ['tests/hook', 'integration'], ['tests/invariants-node', 'integration'], ['tests/lib', 'integration'], ['tests/real-session', 'integration'],
    ['tests/skills', 'unit']].map(([d, kind]) => [d, { kind }])), 'a change of a directory kind is a reviewed change of this pin');
  for (const d of Object.keys(budgetsJson.dirs)) assert.ok(existsSync(path.join(repo, d)), d);
  const rows = Object.entries(budgetsJson.files);
  assert.ok(rows.length > 200, 'the numbers come from CI measurements (tests/ci/derive-budgets.mjs)');
  for (const [f, v] of /** @type {Array<[string, any]>} */ (rows)) {
    assert.ok(existsSync(path.join(repo, f)), f);
    assert.ok(Number.isInteger(v.test_ms) && v.test_ms >= FLOOR.test_ms && v.test_ms <= 300000, `${f} test_ms ${v.test_ms}`);
    assert.ok(Number.isInteger(v.suite_ms) && v.suite_ms >= FLOOR.suite_ms && v.suite_ms <= 900000, `${f} suite_ms ${v.suite_ms}`);
  }
  assert.ok(budgetProblems({ ...budgetsJson, files: { ...budgetsJson.files, 'tests/ci/x.test.mjs': { test_ms: 1e9 } } }).length > 0, 'a row of 10^9 is refused');
});

test('budgetProblems: a budget that would silently fall back to a default is a problem', () => {
  assert.deepEqual(budgetProblems({ enforce: false }), []);
  assert.deepEqual(budgetProblems({ enforce: true, kinds: { unit: { test_ms: 5 } }, dirs: { a: { kind: 'e2e' } }, files: { 'a/x': { suite_ms: 3600000 } }, timeouts_scale: 1.5 }), []);
  for (const bad of [null, [], 'x', {}, { kinds: {} }, { enforce: 'true' }, { enforce: 1 }, { enforce: true, default_kind: 'huge' }, { enforce: true, kinds: { unit: { test_ms: 0 } } }, { enforce: true, kinds: { weird: {} } },
    { enforce: true, dirs: { a: { kind: 'x' } } }, { enforce: true, dirs: [] }, { enforce: true, files: { f: { test_ms: 1.5 } } }, { enforce: true, files: { f: { suite_ms: '9' } } }, { enforce: true, files: { f: 4 } },
    { enforce: true, timeouts_scale: true }, { enforce: true, timeouts_scale: '1' }, { enforce: true, timeouts_scale: -2 }, { enforce: true, timeouts_scale: 0.4 }, { enforce: true, timeouts_scale: 10.5 },
    { enforce: true, files: { f: { test_ms: 1e308 } } }, { enforce: true, files: { f: { test_ms: 9007199254740993 } } }, { enforce: true, kinds: { unit: { suite_ms: 3600001 } } }]) assert.ok(budgetProblems(bad).length > 0, JSON.stringify(bad));
});

test('overBudget: the worst of the runs counts, tests and files over the limit are named in a fixed order', () => {
  const ev = parseEvents(fx('run1.jsonl'));
  const tight = { enforce: false, default_kind: 'unit', kinds: { unit: { test_ms: 1000, suite_ms: 1000 } } };
  const o = overBudget(tight, [{ events: ev }]);
  assert.ok(o.tests.length > 0 && o.files.length > 0);
  for (const t of o.tests) assert.ok(t.ms > t.limit && t.limit === 1000);
  assert.deepEqual(o.tests.map((t) => `${t.file}\0${t.name}`), o.tests.map((t) => `${t.file}\0${t.name}`).sort());
  assert.deepEqual(overBudget({ kinds: { unit: { test_ms: 3600000, suite_ms: 3600000 } } }, [{ events: ev }]), { tests: [], files: [] });
  const both = overBudget(tight, [{ events: ev }, { events: parseEvents(fx('run2.jsonl')) }]);
  assert.ok(both.tests.some((t) => t.name.endsWith('jittery') && t.ms === 2600), 'the slower of the two runs');
});

/** @param {string[]} argv @param {{ status?: number[], budgets?: any, env?: Record<string, string>, events?: Array<string | null>, cwd?: string }} o */
function drive(argv, o) {
  const dir = tmp('dur-ci-');
  /** @type {string[]} */ const out = [];
  /** @type {Record<string, string>} */ const files = {};
  const outs = [...(o.events ?? [fx('run1.jsonl'), fx('run2.jsonl')])];
  const statuses = [...(o.status ?? [0])];
  const st = main(argv, {
    budgets: o.budgets ?? { enforce: false }, env: { TEST_DURATIONS_DIR: path.join(dir, 'out'), GITHUB_STEP_SUMMARY: path.join(dir, 'sum.md'), ...o.env }, write: (s) => out.push(s), cwd: o.cwd ?? dir, calibrate: () => 1000,
    run: () => ({ status: statuses.shift() ?? 0, events: /** @type {string | null} */ (outs.shift()) }),
    writeFile: (p, s) => { files[p] = s; }, append: (p, s) => { files[p] = (files[p] ?? '') + s; },
  });
  return { st, out: out.join(''), json: files[path.join(dir, 'out', 'test-durations-leg-one.json')], summary: files[path.join(dir, 'sum.md')] };
}

test('the verdict is node\'s: a failing run keeps its own status, an exceeded budget in report-only mode changes nothing, and only enforce:true turns a passing run with an exceeded budget into 1', () => {
  const tight = { enforce: false, kinds: { unit: { test_ms: 1000, suite_ms: 1000 } } };
  assert.equal(drive(['leg one', '--', '--test-name-pattern=.'], { status: [0], budgets: tight }).st, 0);
  assert.equal(drive(['leg one', '--', '--test-name-pattern=.'], { status: [3], budgets: tight }).st, 3);
  assert.equal(drive(['leg one', '--', '--test-name-pattern=.'], { status: [1], budgets: { ...tight, enforce: true } }).st, 1);
  assert.equal(drive(['leg one', '--', '--test-name-pattern=.'], { status: [7], budgets: { ...tight, enforce: true } }).st, 7);
  assert.equal(drive(['leg one', '--', '--test-name-pattern=.'], { status: [0], budgets: { ...tight, enforce: true } }).st, 1);
  assert.equal(drive(['leg one', '--', '--test-name-pattern=.'], { status: [0], budgets: { enforce: true, kinds: { unit: { test_ms: 3600000, suite_ms: 3600000 } } } }).st, 0);
});

test('enforce:true: a passing run with a test over its budget exits 1 and prints the OVER BUDGET lines and the reason; a failing run keeps node\'s status; there is exactly one run, no retry', () => {
  const tight = { enforce: true, kinds: { unit: { test_ms: 1000, suite_ms: 1000 } } };
  const r = drive(['leg one', '--', '--test-name-pattern=.'], { status: [0], budgets: tight });
  assert.equal(r.st, 1);
  assert.match(r.out, /OVER BUDGET: tests\/b\.test\.mjs :: .* took [\d.]+ ms over 1000\n/);
  assert.match(r.out, /OVER BUDGET: tests\/[a-z.]+ \(suite\) took [\d.]+ ms over 1000\n/);
  assert.match(r.out, /over budget\. Fix the slow test; relaxing a budget needs a reason/);
  assert.equal(JSON.parse(r.json).enforce, true);
  assert.match(r.summary, /budgets ENFORCED/);
  let calls = 0;
  const base = { budgets: tight, env: {}, write: () => {}, writeFile: () => {}, append: () => {} };
  const st = main(['leg', '--', '--test-name-pattern=.'], { ...base, run: () => { calls++; return { status: 1, events: fx('run1.jsonl') }; } });
  assert.equal(st, 1);
  assert.equal(calls, 1, 'a failing test is run once');
  assert.equal(main(['leg', '--', '--test-name-pattern=.'], { ...base, run: () => ({ status: 9, events: fx('run1.jsonl') }) }), 9, 'node\'s own status, not 1');
  assert.deepEqual(overLines({ tests: [{ file: 'f', name: 'n', ms: 5, limit: 1 }], files: [{ file: 'f', ms: 6, limit: 2 }] }), ['OVER BUDGET: f :: n took 5.0 ms over 1', 'OVER BUDGET: f (suite) took 6.0 ms over 2']);
});

test('enforce:true fails CLOSED: a stream that cannot be read, is empty, or lacks a requested test file is exit 1 on a passing run, never a silent green', () => {
  const loose = { enforce: true, kinds: { unit: { test_ms: 1e6, suite_ms: 1e6 } } };
  const go = (/** @type {string[]} */ args, /** @type {string | null} */ events, /** @type {any} */ budgets = loose) => {
    let out = '';
    const st = main(['leg', '--', ...args], { budgets, env: {}, write: (s) => { out += s; }, writeFile: () => {}, append: () => {}, cwd: repo, run: () => ({ status: 0, events }) });
    return { st, out };
  };
  assert.match(go(['--test-name-pattern=.'], null).out, /not available; failing closed/);
  assert.equal(go(['--test-name-pattern=.'], null).st, 1);
  assert.equal(go(['--test-name-pattern=.'], null, { ...loose, enforce: false }).st, 0, 'report-only mode is not blocked by it');
  const empty = go(['--test-name-pattern=.'], '');
  assert.equal(empty.st, 1);
  assert.match(empty.out, /event stream is empty/);
  const ev = '{"file":"tests/ci/classify.test.mjs","name":"a","nesting":0,"ms":1,"outcome":"pass","suite":false}\n';
  assert.equal(go(['tests/ci/classify.test.mjs'], ev).st, 0, 'the requested file is in the stream');
  const miss = go(['tests/ci/classify.test.mjs', 'tests/ci/affected.test.mjs'], ev);
  assert.equal(miss.st, 1);
  assert.match(miss.out, /1 requested test file\(s\) have no event.*tests\/ci\/affected\.test\.mjs/);
  assert.equal(go(['tests/ci/*.test.mjs'], ev).st, 1, 'a glob expands to every file of the folder');
  assert.equal(go(['--test-name-pattern=zzz', 'tests/ci/*.test.mjs'], ev).st, 0, 'with a name pattern a file may run no test');
  assert.equal(go(['tests/skills/'], ev).st, 0, 'a directory is node\'s to expand');
  const rig = '{"file":"tests/core/port-t3-rig.mjs","name":"stage","nesting":0,"ms":1,"outcome":"pass","suite":false}\n';
  assert.equal(go(['tests/ci/classify.test.mjs', 'tests/ci/affected.test.mjs'], ev + rig).st, 0, 'files whose tests a helper module registers (the port rig) are covered by the helper\'s events');
  assert.equal(go(['tests/ci/affected.test.mjs'], ev).st, 1, 'a stream of another test file does not cover it');
});

test('requestedFiles: explicit files, globs and ** are expanded; options, directories and name-pattern runs are not listed', () => {
  const r = (/** @type {string[]} */ a) => requestedFiles(a, repo);
  assert.deepEqual(r(['tests/ci/classify.test.mjs', './tests/ci/classify.test.mjs']), ['tests/ci/classify.test.mjs']);
  assert.ok(r(['tests/ci/*.test.mjs']).includes('tests/ci/no-retry.test.mjs'));
  assert.ok(r(['tests/ci/*.test.mjs']).every((f) => /^tests\/ci\/[^/]+\.test\.mjs$/.test(f)));
  assert.ok(r(['tests/**/classify.test.mjs']).includes('tests/ci/classify.test.mjs'));
  assert.deepEqual(r(['--test-name-pattern=a', 'tests/ci/*.test.mjs']), []);
  assert.deepEqual(r(['--other', 'tests/skills/']), []);
  assert.deepEqual(r(['tests/nothing/*.test.mjs']), []);
});

test('parseStrict: a duplicate key in any object is refused, valid JSON parses, bad syntax throws', () => {
  assert.deepEqual(parseStrict('{"a":[1,{"b":"x\\"y"}],"c":{},"d":null}'), { a: [1, { b: 'x"y' }], c: {}, d: null });
  assert.throws(() => parseStrict('{"enforce":true,"enforce":false}'), /duplicate key "enforce"/);
  assert.throws(() => parseStrict('{"kinds":{"unit":{"test_ms":1,"test_ms":2}}}'), /duplicate key "test_ms"/);
  assert.throws(() => parseStrict('{"a":1,'), /JSON|Unexpected/);
});

test('the budgets file fails CLOSED: missing, malformed or invalid is exit 2 with a clear message, and no test is started', () => {
  const dir = tmp('dur-ci-bud-');
  const bad = path.join(dir, 'b.json');
  /** @param {string | null} body */
  const go = (body) => {
    if (body !== null) writeFileSync(bad, body);
    let out = '';
    const st = main(['leg', '--', '--test-name-pattern=.'], { budgetsFile: body === null ? path.join(dir, 'missing.json') : bad, env: {}, write: (s) => { out += s; }, run: () => assert.fail('nothing runs') });
    return { st, out };
  };
  for (const body of [null, '', '{', 'null', '[]', '{}', '{"kinds":{}}', '{"enforce":"yes"}', '{"enforce":true,"enforce":false}', '{"enforce":false,"enforce":true}', '{"enforce":true,"files":{"tests/x":{"test_ms":0}}}',
    '{"enforce":true,"kinds":{"unit":{"suite_ms":1.5}}}', '{"enforce":true,"files":{"f":{"test_ms":1e308}}}', '{"enforce":true,"files":{"f":{"test_ms":9007199254740993}}}', '{"enforce":true,"files":{"f":{"suite_ms":3600001}}}',
    '{"enforce":true,"timeouts_scale":"1"}', '{"enforce":true,"timeouts_scale":-1}', '{"enforce":true,"timeouts_scale":11}', '{"enforce":true,"timeouts_scale":0.1}']) {
    const r = go(body);
    assert.equal(r.st, 2, String(body));
    assert.match(r.out, /budgets file .*fails closed/, String(body));
  }
});

/** One test of `ms` in one file, as the reporter writes it. @param {number} ms */
const one = (ms) => `{"file":"tests/ci/x.test.mjs","name":"t","nesting":0,"ms":${ms},"outcome":"pass","suite":false}\n`;

test('speedFactor: measured / nominal clamped to 1..5, never stricter than the table; budgetOf multiplies (after timeouts_scale) and rounds up', () => {
  assert.deepEqual(speedFactor(1000, 1000), { raw: 1, factor: 1 });
  assert.deepEqual(speedFactor(500, 1000), { raw: 0.5, factor: 1 });
  assert.deepEqual(speedFactor(1500, 1000), { raw: 1.5, factor: 1.5 });
  assert.deepEqual(speedFactor(9000, 1000), { raw: 9, factor: 5 });
  assert.deepEqual(speedFactor(0, 1000), { raw: 1, factor: 1 });
  assert.deepEqual(speedFactor(NaN, 1000), { raw: 1, factor: 1 });
  const b = { timeouts_scale: 2, files: { 'tests/ci/x.test.mjs': { test_ms: 1001, suite_ms: 5000 } } };
  assert.deepEqual(budgetOf(b, 'tests/ci/x.test.mjs', 1.5), { kind: 'unit', test: 3003, suite: 15000 });
  assert.equal(budgetOf(b, 'tests/ci/x.test.mjs').test, 2002, 'speed 1 by default');
});

test('runner-speed calibration: a slow runner passes, a normal runner with a really slow test still fails, a fast runner is never stricter, calibration runs before node', () => {
  const budgets = { enforce: true, calibration: { nominal_ms: 1000 }, kinds: { unit: { test_ms: 2000, suite_ms: 100000 } } };
  const go = (/** @type {number} */ testMs, /** @type {number} */ calibrationMs, /** @type {string[]} */ order = [], /** @type {number} */ afterMs = calibrationMs) => {
    let out = '';
    let calls = 0;
    const st = main(['leg', '--', '--test-name-pattern=.'], { budgets, env: {}, write: (s) => { out += s; }, writeFile: () => {}, append: () => {},
      calibrate: () => { order.push('calibrate'); return calls++ === 0 ? calibrationMs : afterMs; }, run: () => { order.push('run'); return { status: 0, events: one(testMs) }; } });
    return { st, out };
  };
  const order = /** @type {string[]} */ ([]);
  assert.equal(go(5000, 3000, order).st, 0, 'a test of 5000 ms on a runner 3 times slower than nominal: the budget is 6000');
  assert.deepEqual(order, ['calibrate', 'run', 'calibrate'], 'measured before node starts (the tests under test cannot influence it) and again after node exits (A354)');
  const normal = go(5000, 1000);
  assert.equal(normal.st, 1, 'the same test on a normal runner is over its 2000 ms');
  assert.match(normal.out, /OVER BUDGET: tests\/ci\/x\.test\.mjs :: t took 5000\.0 ms over 2000\n/);
  const slowTest = go(20000, 3000);
  assert.equal(slowTest.st, 1, 'a really slow test fails even on a slow runner (6000)');
  assert.match(slowTest.out, /over 6000\n/);
  assert.doesNotMatch(slowTest.out, /runner too slow/);
  assert.equal(go(1500, 100).st, 0);
  assert.equal(go(2500, 100).st, 1, 'a runner faster than nominal does not make the budget stricter: 2000 stays 2000, 2500 is over');
  // mutants: with the factor ignored the slow-runner case would fail, so the pin above would be red
  const ev = parseEvents(one(5000));
  assert.ok(overBudget(budgets, [{ events: ev }], 1).tests.length > 0);
  assert.equal(overBudget(budgets, [{ events: ev }], 3).tests.length, 0);
});

test('runner-speed calibration: above 5 times nominal the factor is capped and a violation says "runner too slow to judge budgets"; a green leg is never failed by a high calibration', () => {
  const budgets = { enforce: true, calibration: { nominal_ms: 1000 }, kinds: { unit: { test_ms: 2000, suite_ms: 100000 } } };
  /** @param {number} testMs */
  const go = (testMs) => { let out = ''; const st = main(['leg', '--', '--test-name-pattern=.'], { budgets, env: { BUDGET_STRICT: '1' }, write: (s) => { out += s; }, writeFile: () => {}, append: () => {}, calibrate: () => 9000, run: () => ({ status: 0, events: one(testMs) }) }); return { st, out }; };
  const green = go(9000);
  assert.equal(green.st, 0, 'under the capped budget 10000');
  assert.doesNotMatch(green.out, /runner too slow/);
  const red = go(11000);
  assert.equal(red.st, 1);
  assert.match(red.out, /runner too slow to judge budgets \(the calibration took 9\.00 times the nominal/);
});

test('the report and the summary carry the calibration: ms, nominal, factor, and the effective budgets of the slowest files', () => {
  const r = drive(['leg one', '--', '--test-name-pattern=.'], { budgets: { enforce: false, calibration: { nominal_ms: 1000 }, kinds: { unit: { test_ms: 2000, suite_ms: 30000 } } }, events: [fx('run1.jsonl')], env: {} });
  assert.equal(r.st, 0);
  assert.match(r.summary, /runner speed: calibration \d/);
  assert.match(r.summary, /\| effective budgets \(slowest files\) \| test ms \| suite ms \|/);
  const j = JSON.parse(r.json);
  assert.equal(j.calibration_nominal_ms, 1000);
  assert.equal(typeof j.calibration_ms, 'number');
  assert.equal(j.speed_factor, 1, 'the drive helper injects a calibration equal to the nominal');
});

test('a report that cannot be written never changes the verdict: the notice is printed and the status is node\'s', () => {
  for (const st of [0, 4]) {
    let out = '';
    const code = main(['leg', '--', '--test-name-pattern=.'], { budgets: { enforce: false }, env: { GITHUB_STEP_SUMMARY: '/s.md' }, write: (s) => { out += s; }, run: () => ({ status: st, events: fx('run1.jsonl') }), writeFile: () => { throw new Error('disk full'); }, append: () => {} });
    assert.equal(code, st);
    assert.match(out, /the report could not be written \(disk full\); the exit status is node's/);
  }
});

test('the summary and the JSON: slowest tests, per-file totals, grand total and OVER BUDGET lines; the JSON holds every test and file; no host or load figure', () => {
  const r = drive(['leg one', '--', '--test-name-pattern=.'], { status: [0], budgets: { enforce: false, kinds: { unit: { test_ms: 1000, suite_ms: 1000 } } } });
  assert.match(r.summary, /^### Test durations: leg one\n/);
  assert.match(r.summary, /budgets report-only/, 'enforce is not set in this injected budgets object');
  assert.match(r.summary, /\| slowest tests \| ms \| file \|/);
  assert.match(r.summary, /\| file \(suite total\) \| tests \| ms \|/);
  assert.match(r.summary, /\ngrand total \d+(\.\d+)? ms\n/);
  assert.match(r.summary, /OVER BUDGET: tests\/b\.test\.mjs :: .* took [\d.]+ ms over 1000/);
  assert.match(r.out, /OVER BUDGET: /, 'also printed to the step log');
  assert.ok(r.summary.split('\n').filter((l) => /^\| .* \| [\d.]+ \| tests\//.test(l)).length <= 10);
  const j = JSON.parse(r.json);
  assert.equal(j.leg, 'leg one'); assert.equal(j.enforce, false); assert.equal(j.node_status, 0);
  assert.equal(j.tests_detail.length, j.tests); assert.ok(j.files.length > 0); assert.ok(j.over_budget.tests.length > 0);
  assert.ok(!/load|hostname/i.test(JSON.stringify(Object.keys(j))));
});

test('twice: the second run is reported, the unstable tests are counted in the summary, and unstable tests never change the status', () => {
  const r = drive(['leg one', '--', '--test-name-pattern=.'], { status: [0, 0], env: { TEST_DURATIONS_TWICE: 'true' } });
  assert.equal(r.st, 0);
  assert.match(r.summary, /run twice/);
  assert.match(r.summary, /UNSTABLE TESTS: 3\n/);
  assert.match(r.out, /UNSTABLE TESTS: 3/);
  assert.equal(JSON.parse(r.json).runs, 2);
  assert.equal(drive(['leg one', '--', '--test-name-pattern=.'], { status: [0, 2], env: { TEST_DURATIONS_TWICE: 'true' } }).st, 2, 'a failed second run keeps its status');
  const once = drive(['leg one', '--', '--test-name-pattern=.'], { status: [0], env: { TEST_DURATIONS_TWICE: 'false' } });
  assert.doesNotMatch(once.summary, /UNSTABLE/);
});

test('usage: a missing leg name, a missing -- or no test arguments are refused with 2 and nothing runs', () => {
  for (const bad of [[], ['--', '--test-name-pattern=.'], ['leg'], ['leg', '--'], ['a', 'b', '--', '--test-name-pattern=.'], ['bad;name', '--', '--test-name-pattern=.']]) {
    let msg = '';
    assert.equal(main(bad, { run: () => assert.fail('no run'), write: (s) => { msg += s; } }), 2, bad.join(' '));
    assert.match(msg, /usage: test-durations-ci\.mjs/);
  }
});

test('smoke, real node --test: the exit status of a passing file is 0 and of a failing file is 1, the report files exist either way, the spec text reaches the log', () => {
  const d = tmp('dur-ci-smoke-');
  writeFileSync(path.join(d, 'ok.test.mjs'), "import { test } from 'node:test';\ntest('adds', () => {});\n");
  writeFileSync(path.join(d, 'bad.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('breaks', () => { assert.equal(1, 2); });\n");
  for (const [file, want] of /** @type {Array<[string, number]>} */ ([['ok.test.mjs', 0], ['bad.test.mjs', 1]])) {
    const out = path.join(d, `out-${want}`);
    const sum = path.join(d, `sum-${want}.md`);
    const env = { TEST_DURATIONS_DIR: out, GITHUB_STEP_SUMMARY: sum };
    const r = realRun(['smoke', '--', path.join(d, file)], env);
    assert.equal(r.status, want, r.stderr);
    assert.match(r.stderr, want === 0 ? /adds/ : /breaks/, 'the spec text is the step log (stderr); stdout carries only the wrapper notices');
    const j = JSON.parse(readFileSync(path.join(out, 'test-durations-smoke.json'), 'utf8'));
    assert.equal(j.node_status, want); assert.equal(j.tests, 1);
    assert.ok(Number.isFinite(j.calibration_ms) && j.calibration_ms > 0, 'the real reference workload ran before node');
    assert.ok(j.speed_factor >= 1 && j.speed_factor <= 5);
    assert.ok(j.stall.runs[0].baseline_ms > 0 && Array.isArray(j.stall.samples) && j.stall.runs[0].samples !== null, 'A471: the stall sampler took its baseline before node and its samples did not fail');
    assert.match(readFileSync(sum, 'utf8'), /### Test durations: smoke/);
  }
});

/** @param {string[]} args @param {Record<string, string>} env */
function realRun(args, env) {
  const { NODE_TEST_CONTEXT: _c, ...base } = process.env;
  return spawnSync(process.execPath, [path.join(import.meta.dirname, 'test-durations-ci.mjs'), ...args], { encoding: 'utf8', env: { ...base, ...env } });
}

test('renderSummary cells carry no control character, backtick, `<` or `[` from a test name (a fence or link would break the job summary)', () => {
  const a = analyse([{ status: 0, events: parseEvents('{"file":"a.test.mjs","name":"x\\ny|z","nesting":0,"ms":1,"outcome":"pass","suite":false}\n') }], { top: 5, ratio: 4, floorMs: 2000 });
  const t = renderSummary('l', a, { tests: [], files: [] }, false, false);
  assert.ok(!/[\u0000-\u0009\u000b-\u001f]/.test(t));
  assert.match(t, /\| x y z \|/);
  const evil = analyse([{ status: 0, events: parseEvents('{"file":"a`b<c.test.mjs","name":"```\\n<img src=x> [l](http://e)","nesting":0,"ms":1,"outcome":"pass","suite":false}\n') }], { top: 5, ratio: 4, floorMs: 2000 });
  const u = renderSummary('l`<[', evil, { tests: [{ file: 'a`.mjs', name: '`<[x', ms: 5, limit: 1 }], files: [] }, false, false);
  assert.ok(!/[`<[]/.test(u.replace(/^```$/gm, '').replace(/\| --- /g, '')), u);
});

test('ci.yml: every Linux Node test run goes through the duration wrapper (only the Windows leg and the front matter check call node --test directly), the wrapper never has a retry or a continue-on-error', () => {
  const direct = ci.split('\n').filter((l) => /run: .*node --test/.test(l));
  assert.deepEqual(direct.map((l) => l.trim()), ['run: node --test tests/skills/frontmatter.test.mjs', 'run: node --test "tests/hook/*.test.mjs"']);
  for (const n of ['static', 'node-tests', 'hook-node', 'invariants']) {
    assert.match(job(n), /run: node tests\/ci\/(test-durations-ci\.mjs|ci-steps\.mjs skill-tests)/, n);
    assert.match(job(n), /TEST_DURATIONS_TWICE: \$\{\{ inputs\.twice \}\}/, n);
    assert.match(job(n), /uses: actions\/upload-artifact@v4\n\s+with:\n\s+name: test-durations-[^\n]+\n\s+path: \$\{\{ runner\.temp \}\}\/test-durations\/\*\.json\n\s+retention-days: 14\n/, n);
    assert.match(job(n), /- name: upload the duration report[^\n]*\n\s+if: always\(\)/, n);
  }
  for (const f of readdirSync(path.join(repo, '.github/workflows')).filter((n) => /\.ya?ml$/.test(n))) {
    assert.ok(!/continue-on-error/.test(readFileSync(path.join(repo, '.github/workflows', f), 'utf8').replace(/^\s*#.*$/gm, '')), `${f} has no continue-on-error at all`);
  }
});

test('ci.yml: the manual run has a boolean input `twice`, default false; the Windows legs are untouched', () => {
  assert.match(ci, /\n {6}twice:\n {8}description: [^\n]*\n {8}required: false\n {8}default: false\n {8}type: boolean\n/);
  assert.ok(!/test-durations/.test(job('hook-windows')) && !/test-durations/.test(job('windows-core')));
});

test('A354: a stall during the run is seen by the calibration after node exits; the slower of the two counts, the cap of 5 and the fail-closed paths stay', () => {
  const budgets = { enforce: true, calibration: { nominal_ms: 300 }, kinds: { unit: { test_ms: 2000, suite_ms: 100000 } } };
  /** @param {number} testMs @param {number} before @param {number} after */
  const go = (testMs, before, after) => {
    let out = ''; let calls = 0; /** @type {any} */ let json = null;
    const st = main(['leg', '--', '--test-name-pattern=.'], { budgets, env: { TEST_DURATIONS_DIR: 'out', BUDGET_STRICT: '1' }, write: (s) => { out += s; }, writeFile: (_p, t) => { json = JSON.parse(t); }, append: () => {},
      calibrate: () => (calls++ === 0 ? before : after), run: () => ({ status: 0, events: one(testMs) }) });
    return { st, out, json };
  };
  const stalled = go(5000, 300, 1500);
  assert.equal(stalled.st, 0, 'normal before, 5 times slower after: the 2000 ms budget is 10000 and a test of 5000 ms passes');
  assert.equal(stalled.json.speed_factor, 5);
  assert.equal(stalled.json.calibration_ms, 300);
  assert.equal(stalled.json.calibration_after_ms, 1500);
  const normal = go(5000, 300, 300);
  assert.equal(normal.st, 1, 'both measurements normal: the same test is over its 2000 ms');
  assert.match(normal.out, /OVER BUDGET: tests\/ci\/x\.test\.mjs :: t took 5000\.0 ms over 2000\n/);
  assert.equal(go(20000, 300, 1500).st, 1, 'a genuinely slow test fails even with the stall (10000)');
  const broken = go(20000, 300, 3000);
  assert.equal(broken.st, 1);
  assert.match(broken.out, /runner too slow to judge budgets \(the calibration took 10\.00 times the nominal/);
  assert.equal(go(1500, 300, 150).st, 0, 'a fast runner is never stricter');
  assert.equal(go(5000, 1500, 300).st, 0, 'a slow start is still counted (the slower of the two)');
  // fail closed stays: no event, no verdict
  let out = '';
  assert.equal(main(['leg', '--', '--test-name-pattern=.'], { budgets, env: {}, write: (s) => { out += s; }, writeFile: () => {}, append: () => {}, calibrate: () => 300, run: () => ({ status: 0, events: '' }) }), 1);
  assert.match(out, /event stream is empty/);
});

test('C11 (A360): above the cap the budget verdict is inconclusive (exit 0) on pull requests and pushes; BUDGET_STRICT=1, a failing test, a calibration within the cap, an unreadable calibration and an empty stream all keep failing', () => {
  const budgets = { enforce: true, calibration: { nominal_ms: 1000 }, kinds: { unit: { test_ms: 2000, suite_ms: 100000 } } };
  /** @param {{ cal?: number, status?: number, events?: string, env?: Record<string, string> }} o */
  const go = (o) => {
    let out = ''; /** @type {any} */ let json = null; let summary = '';
    const st = main(['leg', '--', '--test-name-pattern=.'], { budgets, env: { TEST_DURATIONS_DIR: 'out', GITHUB_STEP_SUMMARY: 's.md', ...o.env }, write: (s) => { out += s; }, writeFile: (_p, t) => { json = JSON.parse(t); }, append: (_p, t) => { summary += t; },
      calibrate: () => o.cal ?? 6000, run: () => ({ status: o.status ?? 0, events: o.events ?? one(30000) }) });
    return { st, out, json, summary };
  };
  const a = go({});
  assert.equal(a.st, 0, '(1) 6x nominal and a test over even the scaled budget: inconclusive, not red');
  assert.match(a.out, /BUDGET INCONCLUSIVE: runner too slow to judge \(calibration 6\.00 x nominal, cap 5\): 1 over-budget test\(s\) not judged; the nightly run judges again\n/);
  assert.match(a.out, /\n::warning title=BUDGET INCONCLUSIVE::BUDGET INCONCLUSIVE: runner too slow/, 'a GitHub annotation makes it visible on a green check');
  assert.equal(a.json.budget_verdict, 'inconclusive');
  assert.equal(a.json.unjudged_over_budget.tests.length, 1);
  assert.match(a.summary, /BUDGET INCONCLUSIVE/);
  const b = go({ env: { BUDGET_STRICT: '1' } });
  assert.equal(b.st, 1, '(2) strict (nightly, manual): judged as before');
  assert.match(b.out, /runner too slow to judge budgets/);
  assert.equal(b.json.budget_verdict, 'judged');
  assert.doesNotMatch(b.out, /::warning/);
  assert.doesNotMatch(go({ cal: 1000 }).out, /::warning/);
  const c = go({ status: 1 });
  assert.equal(c.st, 1, '(3) a failing test still fails');
  assert.doesNotMatch(c.out, /INCONCLUSIVE/);
  const d = go({ cal: 1000 });
  assert.equal(d.st, 1, '(4) within the cap: over budget fails');
  assert.equal(d.json.budget_verdict, 'judged');
  const e = go({ cal: Number.NaN });
  assert.equal(e.st, 1, '(5) an unreadable calibration is not excused');
  assert.doesNotMatch(e.out, /INCONCLUSIVE/);
  const f = go({ events: '' });
  assert.equal(f.st, 1, '(6) an empty stream fails closed');
  assert.match(f.out, /event stream is empty/);
  assert.notEqual(f.json.budget_verdict, 'inconclusive');
  assert.equal(go({ events: one(1500) }).json.budget_verdict, 'judged', 'nothing over budget: judged, no line');
  const wf = readFileSync(path.join(import.meta.dirname, '..', '..', '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(wf, /^env:\n(?:  #.*\n)?  BUDGET_STRICT: \$\{\{ \(github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'\) && '1' \|\| '0' \}\}$/m, 'the nightly and manual runs are strict, pull requests and pushes are not');
});

// A471 (issue 511): the stall samples. The runner is injected: it returns the reporter lines (a `{"start":...}` line opens a file), the sample count each line
// arrived after (`stamps`), the samples ({ ms, wait, busy }) and their baseline, so no test waits or reads a clock. File x starts before any sample; `early`
// arrives after sample 1 has started, `late` after sample 3.
const START = (/** @type {string} */ f) => `{"start":"${f}"}`;
/** @param {number} earlyMs @param {number} lateMs */
const two = (earlyMs, lateMs) => [START('tests/ci/x.test.mjs'), `{"file":"tests/ci/x.test.mjs","name":"early","nesting":0,"ms":${earlyMs},"outcome":"pass","suite":false}`, `{"file":"tests/ci/x.test.mjs","name":"late","nesting":0,"ms":${lateMs},"outcome":"pass","suite":false}`].join('\n');
const quiet = (/** @type {number} */ ms) => ({ ms, busy: 0.2, wait: 2000, wait_busy: 0.2 });
const stalled = [quiet(30), quiet(30), quiet(300)];
const stallBudgets = { enforce: true, calibration: { nominal_ms: 300 }, kinds: { unit: { test_ms: 2000, suite_ms: 100000 } } };
/** @param {{ runs: Array<{ events: string, samples?: Array<any> | null, baseline?: number | null, stamps?: number[], starts?: number[] }>, strict?: boolean, args?: string[] }} o */
const stallGo = (o) => {
  let out = ''; /** @type {any} */ let json = null; let summary = '';
  const queue = [...o.runs];
  const st = main(['leg', '--', ...(o.args ?? ['--test-name-pattern=.'])], { budgets: stallBudgets, env: { TEST_DURATIONS_DIR: 'out', GITHUB_STEP_SUMMARY: 's.md', ...(o.strict ? { BUDGET_STRICT: '1' } : {}), ...(o.runs.length > 1 ? { TEST_DURATIONS_TWICE: 'true' } : {}) },
    write: (s) => { out += s; }, writeFile: (_p, t) => { json = JSON.parse(t); }, append: (_p, t) => { summary += t; }, calibrate: () => 300,
    run: () => { const r = /** @type {(typeof o.runs)[number]} */ (queue.shift()); return { status: 0, events: r.events, stamps: r.stamps ?? [0, 1, 3], starts: 'starts' in r ? r.starts : [0, 2, 4], samples: r.samples === undefined ? stalled : r.samples, baseline: r.baseline === undefined ? 30 : r.baseline }; } });
  return { st, out, json, summary };
};
const OVER_LATE = /OVER BUDGET: tests\/ci\/x\.test\.mjs :: late took 5000\.0 ms over 2000\n/;

test('A471 AC-1, AC-4: a test over budget with a stall measured inside its own file (slow sample, processors not busy) is INCONCLUSIVE on a pull request or push, and judged against the stall-scaled budget when strict (capped at 5, above it runner too slow)', () => {
  const pr = stallGo({ runs: [{ events: two(100, 5000) }] });
  assert.equal(pr.st, 0, 'sample 3 took 10 x the baseline at a busy share of 0.2 before `late` arrived: not judged on a pull request');
  assert.match(pr.out, /BUDGET INCONCLUSIVE: runner stall measured \(a sample took 10\.00 x its baseline, stall from 4\): tests\/ci\/x\.test\.mjs :: late took 5000\.0 ms over 2000; the nightly run judges again\n/);
  assert.match(pr.out, /::warning title=BUDGET INCONCLUSIVE::BUDGET INCONCLUSIVE: runner stall measured/);
  assert.doesNotMatch(pr.out, /OVER BUDGET/);
  assert.equal(pr.json.budget_verdict, 'inconclusive');
  assert.deepEqual(pr.json.unjudged_over_budget.tests.map((/** @type {any} */ x) => [x.name, x.stall]), [['late', 10]]);
  assert.deepEqual(pr.json.stall.samples.map((/** @type {any} */ x) => [x.name, x.ms]), [['late', 5000], [null, 5100]], 'the JSON names every sample taken in a stall window (derive-budgets leaves them out)');
  assert.deepEqual(pr.json.stall.runs, [{ baseline_ms: 30, effective_baseline_ms: 30, samples: [{ ratio: 1, busy: 0.2 }, { ratio: 1, busy: 0.2 }, { ratio: 10, busy: 0.2 }], worst: { ratio: 10, busy: 0.2 } }], 'every sample with its ratio and busy share');
  assert.match(pr.summary, /slowest 10\.00 x at a busy share of 0\.20/);
  const medianBase = stallGo({ runs: [{ events: two(100, 100), samples: [quiet(40), quiet(40), quiet(300)] }] });
  assert.match(medianBase.summary, /3 every 2000 ms against a baseline of 40 ms \(30 ms before node, raised to the run's median sample\), slowest 7\.50 x/, 'the summary prints the baseline the ratios use');
  const lateWaitBusy = stallGo({ runs: [{ events: two(100, 5000), samples: [quiet(30), quiet(30), { ms: 30, busy: 0.1, wait: 12000, wait_busy: 0.9 }] }] });
  assert.equal(lateWaitBusy.st, 1, 'a late wait while the processors were busy is load: each part is judged with its own busy share');
  const freeze = stallGo({ runs: [{ events: two(100, 5000), samples: [quiet(30), quiet(30), { ms: 30, busy: 0.6, wait: 12000, wait_busy: 0.1 }] }] });
  assert.equal(freeze.st, 0, 'a freeze: the wait before sample 3 woke 6 x late while nothing was busy');
  assert.match(freeze.out, /a sample took 6\.00 x its baseline/);
  // strict: the budget is scaled by the local factor, capped at 5
  const within = stallGo({ runs: [{ events: two(100, 5000), samples: [quiet(30), quiet(30), quiet(135)] }], strict: true });
  assert.equal(within.st, 0, 'a stall of 4.5 x: the 2000 ms budget is 9000 in that window, 5000 ms passes');
  assert.match(within.out, /BUDGET STALL: tests\/ci\/x\.test\.mjs :: late took 5000\.0 ms; a stall of 4\.50 x was measured in its window; within the stall-scaled budget 9000 \(factor 4\.50, cap 5\)/);
  assert.equal(within.json.budget_verdict, 'judged');
  const over = stallGo({ runs: [{ events: two(100, 12000), samples: [quiet(30), quiet(30), quiet(135)] }], strict: true });
  assert.equal(over.st, 1, 'over even the stall-scaled budget: fails');
  assert.match(over.out, /OVER BUDGET: tests\/ci\/x\.test\.mjs :: late took 12000\.0 ms over 9000\n/);
  const cap = stallGo({ runs: [{ events: two(100, 12000) }], strict: true });
  assert.equal(cap.st, 1, 'a stall of 10 x is capped at 5 (10000 ms): over it the strict run fails');
  assert.match(cap.out, /runner too slow to judge budgets \(a stall above 5 times the nominal/);
  assert.equal(stallGo({ runs: [{ events: two(100, 9000) }], strict: true }).st, 0, 'within the capped budget the strict run is green without a retry');
});

test('A471 AC-3: a real regression still fails: samples normal in its own file, a stall in an EARLIER file of the leg, a slow sample while the processors were busy (load from the tests), slow before the stall began, or slow in a run without a stall', () => {
  const normal = stallGo({ runs: [{ events: two(100, 5000), samples: [quiet(30), quiet(31), quiet(33)] }] });
  assert.equal(normal.st, 1, 'samples normal throughout: OVER BUDGET as before');
  assert.match(normal.out, OVER_LATE);
  assert.doesNotMatch(normal.out, /INCONCLUSIVE/);
  assert.equal(normal.json.budget_verdict, 'judged');
  // review round 1: a stall while file A ran must not excuse a regression of file B, a later file whose own samples are normal
  const ab = [START('tests/ci/a.test.mjs'), '{"file":"tests/ci/a.test.mjs","name":"a1","nesting":0,"ms":100,"outcome":"pass","suite":false}', START('tests/ci/b.test.mjs'), '{"file":"tests/ci/b.test.mjs","name":"regressed","nesting":0,"ms":9000,"outcome":"pass","suite":false}'].join('\n');
  for (const strict of [false, true]) {
    const g = stallGo({ runs: [{ events: ab, stamps: [0, 2, 2, 60], starts: [0, 2, 3, 61], samples: [quiet(300), ...Array.from({ length: 59 }, () => quiet(30))] }], strict });
    assert.equal(g.st, 1, `the stall was in file A's span, not B's (strict ${strict})`);
    assert.match(g.out, /OVER BUDGET: tests\/ci\/b\.test\.mjs :: regressed took 9000\.0 ms over 2000\n/);
  }
  // review round 2: only a sample that STARTED after the file's start line and COMPLETED before the test's own line counts
  const straddleEnd = stallGo({ runs: [{ events: two(100, 5000), stamps: [0, 1, 2], starts: [0, 2, 3] }] });
  assert.equal(straddleEnd.st, 1, 'the stall (sample 3) had started but not completed when `late` arrived: it may have ended in the next file');
  assert.match(straddleEnd.out, OVER_LATE);
  const straddleStart = stallGo({ runs: [{ events: two(100, 5000), stamps: [0, 1, 3], starts: [3, 3, 4], samples: [quiet(30), quiet(30), quiet(300), quiet(30)] }] });
  assert.equal(straddleStart.st, 1, 'the stall (sample 3) had started before the file started: it may belong to the file before');
  assert.match(straddleStart.out, OVER_LATE);
  const short = stallGo({ runs: [{ events: two(100, 5000), stamps: [0, 0, 0], starts: [0, 1, 1] }] });
  assert.equal(short.st, 1, 'a file that holds no complete sample gets no excuse');
  const noStart = stallGo({ runs: [{ events: two(100, 5000).split('\n').slice(1).join('\n'), stamps: [1, 3], starts: [2, 4] }] });
  assert.equal(noStart.st, 1, 'no file start line: no span, nothing excused');
  const noStarts = stallGo({ runs: [{ events: two(100, 5000), starts: /** @type {any} */ (null) }] });
  assert.equal(noStarts.st, 1, 'no start counts from the reader: no span, nothing excused');
  const slowRun = stallGo({ runs: [{ events: two(100, 5000), samples: [quiet(300), quiet(300), quiet(300)] }] });
  assert.equal(slowRun.st, 1, 'every sample of the run as slow: the run median is the baseline (a slower processor for this thread, not a stall)');
  for (const busy of [0.95, 0.5]) {
    const load = stallGo({ runs: [{ events: two(100, 5000), samples: [quiet(30), quiet(30), { ms: 300, busy, wait: 2000, wait_busy: 0.1 }] }] });
    assert.equal(load.st, 1, `a slow sample at a busy share of ${busy} is load, not a stall`);
    assert.match(load.out, OVER_LATE);
  }
  const unread = stallGo({ runs: [{ events: two(100, 5000), samples: [30, 30, 300] }] });
  assert.equal(unread.st, 1, 'a sample without a busy reading counts as busy');
  const before = stallGo({ runs: [{ events: two(5000, 100) }] });
  assert.equal(before.st, 1, '`early` arrived after sample 1; the stall was sample 3: outside its window, judged');
  assert.match(before.out, /OVER BUDGET: tests\/ci\/x\.test\.mjs :: early took 5000\.0 ms over 2000\n/);
  const every = stallGo({ runs: [{ events: two(100, 5000) }, { events: two(100, 4800), samples: [quiet(30), quiet(30), quiet(30)] }] });
  assert.equal(every.st, 1, 'slow in both runs, stalled in one: the run without a stall judges it');
  assert.match(every.out, OVER_LATE);
  assert.equal(stallGo({ runs: [{ events: two(100, 5000) }], strict: true }).st, 0, 'the stalled run alone, strict: 5000 within the capped 10000');
});

test('A471: the sampler fails closed (no samples, a failed sampler, no baseline, unreadable processor times excuse nothing); sampleUntil marks each sample before its wait; a silent pipe reader ends the wait', () => {
  for (const r of [{ samples: null }, { samples: [] }, { baseline: null }, { baseline: 0 }, { stamps: [] }]) {
    const g = stallGo({ runs: [{ events: two(100, 5000), ...r }] });
    assert.equal(g.st, 1, JSON.stringify(r));
    assert.match(g.out, OVER_LATE);
    assert.doesNotMatch(g.out, /INCONCLUSIVE/);
  }
  /** @type {string[]} */ const log = [];
  let left = 3;
  const done = (/** @type {number} */ ms) => { log.push(`wait ${ms}`); return left-- <= 0; };
  const one = { ms: 40, busy: 0.4, wait: 2000, wait_busy: 0.3 };
  assert.deepEqual(sampleUntil(done, () => { log.push('sample'); return one; }, (a, c) => log.push(`mark ${a} ${c}`), 2000), [one, one, one]);
  assert.deepEqual(log, ['mark 1 0', 'wait 2000', 'sample', 'mark 1 1', 'mark 2 1', 'wait 2000', 'sample', 'mark 2 2', 'mark 3 2', 'wait 2000', 'sample', 'mark 3 3', 'mark 4 3', 'wait 2000'], 'started before its wait, completed after its workload');
  left = 1;
  assert.deepEqual(sampleUntil(() => left-- <= 0, () => ({ ms: 40, busy: Number.NaN, wait: 2000 }), () => {}), [{ ms: 40, busy: 1, wait: 2000, wait_busy: 1 }], 'a busy share that is not a number, or none, counts as busy');
  let waits = 0; left = 4;
  assert.equal(sampleUntil((_ms) => { waits++; return left-- <= 0; }, () => { throw new Error('spawn failed'); }, () => {}), null, 'a throwing sampler gives no samples');
  assert.equal(waits, 5, 'and the wait for node goes on until it exits');
  left = 2;
  assert.equal(sampleUntil(() => left-- <= 0, () => ({ ms: Number.NaN, busy: 0 }), () => {}), null, 'a duration that is not a number is a failure');
  // the busy share: busy processor time over wall time x processors; unreadable, zero or inconsistent readings are 1
  const cpu = (/** @type {number} */ user, /** @type {number} */ idle) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } });
  const a = cpuBusy([cpu(1000, 5000), cpu(1000, 5000)]);
  assert.deepEqual(a, { busy: 2000, n: 2 });
  assert.equal(busyShare(a, cpuBusy([cpu(1100, 5900), cpu(1100, 5900)]), 1000), 0.1, '200 ms busy of 2 x 1000 ms');
  assert.equal(busyShare(a, cpuBusy([cpu(3000, 5000), cpu(3000, 5000)]), 1000), 1, 'never above 1');
  for (const [x, y] of /** @type {Array<[any, any]>} */ ([[null, a], [a, null], [a, a], [a, cpuBusy([cpu(1500, 5000)])], [a, cpuBusy([cpu(900, 5000), cpu(900, 5000)])]])) assert.equal(busyShare(x, y, 1000), 1);
  assert.equal(cpuBusy([]), null);
  assert.equal(cpuBusy([{ times: { user: Number.NaN, sys: 0, idle: 0 } }]), null);
  assert.equal(cpuBusy('x'), null);
  // the watch on the pipe reader: a moving heartbeat keeps waiting, a still one for the limit ends it
  let beat = 0; let calls = 0;
  const w = watchReader(() => false, () => (calls++ < 5 ? ++beat : beat), 6000);
  const seen = [];
  for (let i = 0; i < 10 && !w.done(2000); i++) seen.push(i);
  assert.equal(w.stopped(), true, 'no beat for 6000 ms of waiting: stopped');
  assert.equal(seen.length, 6, 'it kept waiting while the beat moved and for 4000 ms after');
  const ok = watchReader(() => true, () => 0, 1);
  assert.equal(ok.done(2000), true);
  assert.equal(ok.stopped(), false, 'node exited: not a stopped reader');
  assert.equal(STALL.threshold, 4);
  assert.equal(STALL.busy_max, 0.5);
  assert.equal(stallWork(2).length, 64, 'the stall workload is computation only');
});

test('A471: the files run one at a time: --test-concurrency is refused in the arguments; a start line opens the span of the events after it', () => {
  const g = stallGo({ runs: [{ events: two(1, 1) }], args: ['--test-concurrency=4', 'a.test.mjs'] });
  assert.equal(g.st, 2);
  assert.match(g.out, /--test-concurrency is set by the wrapper/);
  const ev = markedEvents([START('a.test.mjs'), '{"file":"a.test.mjs","name":"x","nesting":0,"ms":1,"outcome":"pass","suite":false}', START('b.test.mjs'), '{"file":"b.test.mjs","name":"y","nesting":0,"ms":1,"outcome":"pass","suite":false}'].join('\n'), [0, 4, 4, 9], [0, 5, 5, 10]);
  assert.deepEqual(ev.map((e) => [e.name, e.from, e.seq]), [['x', 0, 4], ['y', 5, 9]], 'from: the samples started at the file start line; seq: the samples completed at the event');
  assert.deepEqual(markedEvents('{"file":"a","name":"x","nesting":0,"ms":1,"outcome":"pass","suite":false}', null).map((e) => e.from), [undefined], 'no stamps: no marks');
  // the reporter's start line: the runner dequeues the file itself (named by its path) when its process starts; a test's own dequeue is no start line
  const cwd = path.resolve('/work/repo');
  const abs = path.join(cwd, 'tests', 'a.test.mjs');
  assert.equal(lineOf({ type: 'test:dequeue', data: { name: 'tests/a.test.mjs', nesting: 0, file: abs } }, cwd), '{"start":"tests/a.test.mjs"}\n');
  assert.equal(lineOf({ type: 'test:dequeue', data: { name: abs, nesting: 0, file: abs } }, cwd), '{"start":"tests/a.test.mjs"}\n', 'a file given by its absolute path');
  assert.equal(lineOf({ type: 'test:dequeue', data: { name: 'a test', nesting: 0, file: abs } }, cwd), null);
  assert.equal(lineOf({ type: 'test:dequeue', data: { name: 'tests/a.test.mjs', nesting: 1, file: abs } }, cwd), null);
});

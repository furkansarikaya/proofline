// @ts-check
// Issue 266 package 3b (A277): the budget derivation, on recorded reports (tests/fixtures/budget-samples/: two runs, a twice report whose slower run counts). No network, no clock.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmp } from '../lib/harness.mjs';
import { cleanUp, derive, jsonFiles, main, maxima, median, stalledProblems } from './derive-budgets.mjs';

const repo = path.resolve(import.meta.dirname, '../..');
const samples = path.join(repo, 'tests', 'fixtures', 'budget-samples');
const reports = jsonFiles(samples).map((p) => JSON.parse(readFileSync(p, 'utf8')));
const base = { enforce: true, kinds: { unit: { test_ms: 2000, suite_ms: 30000 }, integration: { test_ms: 10000, suite_ms: 120000 } }, dirs: { 'tests/core': { kind: 'integration' } }, files: { 'tests/old.test.mjs': { test_ms: 1 } } };

test('cleanUp rounds up to a clean number: 500 below 10 s, 5 s below 100 s, 10 s above', () => {
  assert.deepEqual([1, 500, 501, 9999, 10000, 12001, 99999, 100001].map(cleanUp), [500, 500, 1000, 10000, 10000, 15000, 100000, 110000]);
});

test('maxima: the maximum over all reports; the slower run of a twice report counts; the suite total is the largest file total', () => {
  const m = maxima(reports);
  assert.deepEqual(m.get('tests/core/a.test.mjs'), { test: 7000, suite: 9000, testName: 'slow one' });
  assert.deepEqual(m.get('tests/generator/g.test.mjs'), { test: 3100, suite: 3100, testName: 'g' });
  assert.equal(m.get('tests/core/b.test.mjs')?.suite, 900);
});

test('derive: maximum x margin rounded up (x3 test, x2.5 suite from 20 s, x3 below), never below the ABSOLUTE floors 2000 / 10000, a row for every sampled file, old rows replaced, the rest of the base kept', () => {
  const { budgets, rows } = derive(base, reports, { testMargin: 3, suiteMargin: 2.5 });
  assert.equal(budgets.enforce, true);
  assert.deepEqual(budgets.dirs, base.dirs);
  // a: test 7000 x 3 -> 21000 -> 25000 (the step is 5 s from 10 s), suite 9000 (< 20 s) x 3 -> 27000 -> 30000; b: 800 x 3 -> 2500, 900 x 3 -> floor 10000; g: 3100 x 3 -> 9500 (9300 up), suite 3100 x 3 -> 10000 (9300 under the floor)
  assert.deepEqual(budgets.files, { 'tests/core/a.test.mjs': { test_ms: 25000, suite_ms: 30000 }, 'tests/core/b.test.mjs': { test_ms: 2500, suite_ms: 10000 }, 'tests/generator/g.test.mjs': { test_ms: 9500, suite_ms: 10000 } });
  assert.equal(rows.length, 3);
  const big = derive(base, reports, { testMargin: 4, suiteMargin: 20, smallSuiteMargin: 20 });
  assert.deepEqual(big.budgets.files['tests/core/a.test.mjs'], { test_ms: 30000, suite_ms: 180000 });
  const large = derive(base, [{ files: [{ file: 'tests/core/z.test.mjs', max_ms: 40000 }], tests_detail: [{ file: 'tests/core/z.test.mjs', name: 'z', ms: 6000 }] }], { testMargin: 3, suiteMargin: 2.5 });
  assert.deepEqual(large.budgets.files['tests/core/z.test.mjs'], { test_ms: 20000, suite_ms: 100000 });
});

test('median: the middle value, the mean of the two middle values rounded up, null for none; derive writes calibration.nominal_ms from the reports and keeps the base value without any', () => {
  assert.deepEqual([[], [5], [3, 1, 2], [1000, 1200], [1, 2, 4, 9]].map(median), [null, 5, 2, 1100, 3]);
  assert.deepEqual(derive(base, reports, { testMargin: 3, suiteMargin: 2.5 }).budgets.calibration, { nominal_ms: 1100 });
  const none = derive({ ...base, calibration: { nominal_ms: 777 } }, [{ files: [], tests_detail: [] }], { testMargin: 3, suiteMargin: 2.5 });
  assert.deepEqual(none.budgets.calibration, { nominal_ms: 777 });
});

test('main: the same samples give the same bytes, a bad report or no report or a bad option is refused with 2', () => {
  const run = (/** @type {string[]} */ a) => { let out = ''; const st = main(a, { write: (s) => { out += s; } }); return { st, out }; };
  const base1 = path.join(repo, 'tests', 'fixtures', 'budget-samples-base.json');
  const r1 = run(['--base', base1, samples]);
  assert.equal(r1.st, 0);
  assert.equal(run(['--base', base1, samples]).out, r1.out);
  assert.deepEqual(Object.keys(JSON.parse(r1.out).files), ['tests/core/a.test.mjs', 'tests/core/b.test.mjs', 'tests/generator/g.test.mjs']);
  assert.equal(run([]).st, 2);
  assert.equal(run(['--bogus', samples]).st, 2);
  assert.equal(run(['--test-margin', '0.5', samples]).st, 2);
  let msg = '';
  assert.equal(main(['--base', base1, 'x'], { write: (s) => { msg += s; }, list: () => ['bad.json'], read: (p) => (p === base1 ? '{}' : 'not json') }), 2);
  assert.match(msg, /not a JSON report/);
  assert.equal(main(['--base', base1, 'x'], { write: () => {}, list: () => [], read: () => '{}' }), 2);
});

// A471 (issue 511): a sample taken during a measured runner stall is not a row's maximum.
test('A471 AC-2: maxima leave out the samples a report lists in stall.samples (a test, the slower run of a twice report, a suite)', () => {
  const r = { tests_detail: [{ file: 'tests/s.test.mjs', name: 'a', ms: 9000.123 }, { file: 'tests/s.test.mjs', name: 'b', ms: 700 }], slowest: [{ file: 'tests/s.test.mjs', name: 'a', max_ms: 9000.12 }, { file: 'tests/s.test.mjs', name: 'b', max_ms: 800 }],
    files: [{ file: 'tests/s.test.mjs', max_ms: 9800 }] };
  assert.deepEqual(maxima([r]).get('tests/s.test.mjs'), { test: 9000.123, suite: 9800, testName: 'a' }, 'without a stall list every sample counts');
  const stalled = { ...r, stall: { samples: [{ file: 'tests/s.test.mjs', name: 'a', ms: 9000.12, stall: 12 }, { file: 'tests/s.test.mjs', name: null, ms: 9800, stall: 12 }] } };
  assert.deepEqual(maxima([stalled]).get('tests/s.test.mjs'), { test: 800, suite: 0, testName: 'b' });
});

test('A471 AC-2: --stalled leaves out a listed sample of an older report; a stale entry, an unknown key, a duplicate or a bad field fails with 2; the real list is valid', () => {
  const dir = tmp('derive-stalled-');
  const runDir = path.join(dir, '4711', 'test-durations-node-tests-1-leg');
  mkdirSync(runDir, { recursive: true });
  const report = { leg: 'node-tests 22.13.0 leg', tests_detail: [{ file: 'tests/core/s.test.mjs', name: 'slow', ms: 40000 }, { file: 'tests/core/s.test.mjs', name: 'fast', ms: 1000 }, { file: 'tests/core/t.test.mjs', name: 't', ms: 900 }],
    files: [{ file: 'tests/core/s.test.mjs', max_ms: 41000 }, { file: 'tests/core/t.test.mjs', max_ms: 900 }] };
  writeFileSync(path.join(runDir, 'r.json'), JSON.stringify(report));
  const other = path.join(dir, '4712', 'a');
  mkdirSync(other, { recursive: true });
  writeFileSync(path.join(other, 'r.json'), JSON.stringify({ ...report, tests_detail: [{ file: 'tests/core/s.test.mjs', name: 'slow', ms: 3000 }], files: [{ file: 'tests/core/s.test.mjs', max_ms: 4000 }] }));
  const entry = { run: '4711', leg: 'node-tests 22.13.0 leg', file: 'tests/core/s.test.mjs', ms: 41000, reason: 'a stall', decision: 'A471' };
  let n = 0;
  const go = (/** @type {unknown} */ list) => { const f = path.join(dir, `list-${n++}.json`); writeFileSync(f, typeof list === 'string' ? list : JSON.stringify(list)); let out = ''; const st = main(['--base', path.join(repo, 'tests', 'fixtures', 'budget-samples-base.json'), '--stalled', f, path.join(dir, '4711'), path.join(dir, '4712')], { write: (s) => { out += s; } }); return { st, out }; };
  const none = go({ samples: [] });
  assert.equal(none.st, 0);
  assert.deepEqual(JSON.parse(none.out).files['tests/core/s.test.mjs'], { test_ms: 120000, suite_ms: 110000 }, 'the stalled sample is the maximum without the list');
  const listed = go({ samples: [entry] });
  assert.equal(listed.st, 0, listed.out);
  assert.deepEqual(JSON.parse(listed.out).files['tests/core/s.test.mjs'], { test_ms: 9000, suite_ms: 15000 }, 'with it, the other run gives the row (3000 x 3, 4000 x 3 rounded up to 15000)');
  assert.deepEqual(JSON.parse(listed.out).files['tests/core/t.test.mjs'], { test_ms: 3000, suite_ms: 10000 }, 'another file of the same report still counts');
  const stale = go({ samples: [{ ...entry, ms: 41001 }] });
  assert.equal(stale.st, 2, 'the run is among the samples but no sample has that ms: stale');
  assert.match(stale.out, /stale entries of the stalled-samples list .*4711 node-tests 22\.13\.0 leg tests\/core\/s\.test\.mjs 41001 ms/);
  assert.equal(go({ samples: [{ ...entry, leg: 'node-tests lts/* leg' }] }).st, 2, 'a wrong leg matches nothing');
  assert.equal(go({ samples: [{ ...entry, run: '999' }] }).st, 0, 'a run that is not among the samples does not apply');
  assert.equal(go({ samples: [{ ...entry, test: 'slow', ms: 40000 }] }).st, 0, 'one test by name and ms');
  assert.match(go({ samples: [{ ...entry, extra: 1 }] }).out, /unknown key "extra"/);
  assert.match(go({ samples: [entry, { ...entry }] }).out, /samples\[1\] is a duplicate/);
  assert.match(go({ samples: [entry], more: [] }).out, /unknown key "more"/);
  assert.match(go('{"samples": [], "samples": []}').out, /duplicate key/);
  assert.deepEqual(stalledProblems({ samples: [{ run: 'x', leg: '', file: 'f', ms: -1, reason: 'r', decision: '471' }] }), ['samples[0].run is not a run id', 'samples[0].leg is missing', 'samples[0].ms is not a positive number', 'samples[0].decision is not a decision number']);
  const real = JSON.parse(readFileSync(path.join(import.meta.dirname, 'stalled-samples.json'), 'utf8'));
  assert.deepEqual(stalledProblems(real), []);
  assert.ok(real.samples.length >= 6);
});

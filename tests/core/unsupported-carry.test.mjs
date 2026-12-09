// @ts-check
// A419 item 1: an UNSUPPORTED risk focus whose missing capability has a probe (performance, visual) is carried over a fix round like a pass: `next` does not dispatch it again
// while the round changes nothing the focus reads. Review round 1: a focus without a probe (contract) always runs again, and so does a carried focus when the probe now finds the
// capability, when `risk.unsupported` is `block`, or when the focus has a content pattern.
import assert from 'node:assert/strict';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { A, AS, cached, codeKey, copyOf, git } from '../lib/harness.mjs';
import { RUN, focusSt, frozen, has, implement, lines, passAllLoose, rd, rrun, snap, wr } from './risk-s1-lib.mjs';

/**
 * A frozen COMPLEX run whose FOCUS is UNSUPPORTED (submitted with the validator's own output), every other gate passing. @param {string} focus @param {string} file @param {string} content
 * @param {string} plan @param {string} validator @param {string} reason @returns {{ d: string, g: string }}
 */
function unsupportedRun(focus, file, content, plan, validator, reason) {
  const d = rrun('COMPLEX', file, plan);
  frozen(d); implement(d, file, content); passAllLoose(d);
  const rep = focus === 'contract' ? 'reviews/contract-proof' : 'reviews/performance-proof';
  wr(d, `${RUN}/${rep}/REPORT.md`, `# ${focus}\n\n${reason}\n`);
  wr(d, `${RUN}/${rep}/validator.txt`, validator);
  const sub = AS(d, 'reviewer', ['submit', 'LC', '--focus', focus, '--result', 'UNSUPPORTED', '--reason', reason, '--confidence', 'low', '--artifact', `${rep}/REPORT.md`, '--evidence', `${rep}/validator.txt`]);
  assert.equal(sub.status, 0, `UNSUPPORTED refused: ${sub.text}`);
  const g = /^submitted: .* gate=(REVIEW_[A-Z]*) .*/m.exec(sub.out)?.[1] ?? '';
  assert.equal(focusSt(d, g, focus), 'unsupported');
  writeFileSync(path.join(d, '.gate'), g);
  return { d, g };
}
const contractRun = () => unsupportedRun('contract', 'api/openapi.yaml', 'openapi: 3.0.0', lines('', '## Risk', '', 'contract_change: yes'), 'RESULT: UNSUPPORTED\nFILE: unsupported api/openapi.yaml\n', 'no parser for this openapi file in contract-proof');
const perfRun = () => unsupportedRun('performance', 'src/hot.js', 'export const hot = 1;', lines('', '## Risk', '', 'performance_critical: yes'), 'RESULT: UNSUPPORTED\n', 'no benchmark harness or benchmark library in the project');
// A437 (issue 449): a performance focus that MEASURED (a pass) in a project with no benchmark command stands over a round that changed only tests; any product change runs it again
const perfPassRun = (/** @type {string} */ paths = '') => {
  const d = rrun('COMPLEX', 'src/hot.js', lines('', '## Risk', '', 'performance_critical: yes'));
  if (paths !== '') { const c = path.join(d, '.agents/config.yaml'); writeFileSync(c, readFileSync(c, 'utf8').replace(/^( {2}performance_hint:\n)/m, `$1    paths: "${paths}"\n`)); }
  frozen(d); implement(d, 'src/hot.js', 'export const hot = 1;'); passAllLoose(d);
  const g = /^focus\.(REVIEW_[A-Z]*)\.performance=/m.exec(snap(d))?.[1] ?? '';
  assert.equal(focusSt(d, g, 'performance'), 'pass');
  writeFileSync(path.join(d, '.gate'), g);
  return { d, g };
};
const perfPathsRun = () => perfPassRun('impl_test.txt');
/** A copy of a run, built once per control-plane code. @param {string} key @param {() => { d: string }} build */
const seed = (key, build) => {
  const d = copyOf(cached(`a419-uc-${key}-${codeKey()}`, (work) => { const r = build(); cpSync(r.d, work, { recursive: true }); rmSync(r.d, { recursive: true, force: true }); }));
  return { d, g: readFileSync(path.join(d, '.gate'), 'utf8') };
};
// the cold builds are paid here, once, outside any test (the A311 pattern of test-measure.test.mjs)
before(() => { for (const [k, b] of /** @type {const} */ ([['contract', contractRun], ['perf', perfRun], ['perfpass', perfPassRun], ['perfpaths', perfPathsRun]])) rmSync(seed(k, b).d, { recursive: true, force: true }); });
/** The fix round: a product file changes. @param {string} d */
const fix = (d) => wr(d, 'impl.txt', 'impl: lookup returns the stored value, fixed\n');
/** Edit the project's config. @param {string} d @param {(t: string) => string} f */
const cfg = (d, f) => { const p = path.join(d, '.agents/config.yaml'); writeFileSync(p, f(readFileSync(p, 'utf8'))); };

test('A419: an UNSUPPORTED performance focus is not dispatched again after a fix round that touches nothing it reads; it stays reported', () => {
  const { d, g } = seed('perf', perfRun);
  fix(d);
  assert.equal(focusSt(d, g, 'performance'), 'unsupported', 'the missing-tool record was not carried over the fix round');
  const nx = A(d, ['next', 'LC']).out;
  assert.ok(nx.includes('--focus rules'), `the fix round did not make the rules review run again: ${nx}`);
  assert.ok(!nx.includes('--focus performance'), `next dispatches the UNSUPPORTED performance focus again: ${nx}`);
  has(snap(d), `unsupported.${g}:performance=UNSUPPORTED (unproven, reported)`);
});

test('A419: a carried performance focus runs again when a benchmark setup appears', () => {
  const { d, g } = seed('perf', perfRun);
  fix(d);
  wr(d, 'package.json', '{ "devDependencies": { "tinybench": "2.9.0" } }\n');
  git(d, ['add', 'package.json']);
  assert.equal(focusSt(d, g, 'performance'), 'stale', 'a benchmark setup did not bring the focus back');
});

test('A419: risk.unsupported block, read at carry time, is never carried', () => {
  const { d, g } = seed('perf', perfRun);
  fix(d);
  cfg(d, (t) => t.replace(/^ {2}unsupported: report$/m, '  unsupported: block'));
  assert.notEqual(focusSt(d, g, 'performance'), 'unsupported', 'an UNSUPPORTED was carried under risk.unsupported: block');
});

test('A419: a focus with a content pattern is not carried', () => {
  const { d, g } = seed('perf', perfRun);
  fix(d);
  cfg(d, (t) => t.replace(/^( {2}performance_hint:\n {4}content:)$/m, '$1 "for .* range"'));
  assert.notEqual(focusSt(d, g, 'performance'), 'unsupported', 'a focus with a content pattern was carried');
});

test('A419: a focus without a capability probe (contract) runs again after any fix round', () => {
  const { d, g } = seed('contract', contractRun);
  fix(d);
  assert.equal(focusSt(d, g, 'contract'), 'stale', 'an UNSUPPORTED contract record was carried');
  assert.ok(A(d, ['next', 'LC']).out.includes('--focus contract'), 'next does not offer the contract focus again');
});

test('A437: a measured performance focus stands over a tests-only round: next reports the earlier measurement with its fingerprint and that only tests changed, and does not dispatch it', () => {
  const { d, g } = seed('perfpass', perfPassRun);
  rmSync(path.join(d, '.gate')); // the marker of this test is no change of the tree the record measured
  wr(d, 'impl_test.txt', `${rd(d, 'impl_test.txt')}test: lookup returns the stored value again\n`);
  assert.equal(focusSt(d, g, 'performance'), 'pass', 'a tests-only change made the measured performance focus stale');
  const nx = A(d, ['next', 'LC']).out;
  assert.ok(!nx.includes('--focus performance'), `next dispatches the measured performance focus again: ${nx}`);
  assert.match(nx, new RegExp(`^note=${g}:performance: the earlier measurement \\S+ \\(fingerprint [0-9a-f]{12}\\) stands: only tests changed since \\(impl_test\\.txt\\); not measured again$`, 'm'), nx);
});

test('A437: a measured performance focus never stands over a product change, also when tests changed with it', () => {
  const { d, g } = seed('perfpass', perfPassRun);
  rmSync(path.join(d, '.gate')); // the marker of this test is no change of the tree the record measured
  wr(d, 'impl_test.txt', `${rd(d, 'impl_test.txt')}test: lookup returns the stored value again\n`);
  wr(d, 'src/hot.js', 'export const hot = 2;\n');
  assert.equal(focusSt(d, g, 'performance'), 'stale', 'a product change kept the earlier measurement');
  assert.doesNotMatch(A(d, ['next', 'LC']).out, /only tests changed since/);
});

test('A437: a measured performance focus whose risk paths name the changed test runs again', () => {
  const { d, g } = seed('perfpaths', perfPathsRun);
  rmSync(path.join(d, '.gate'));
  wr(d, 'impl_test.txt', `${rd(d, 'impl_test.txt')}test: lookup returns the stored value again\n`);
  assert.equal(focusSt(d, g, 'performance'), 'stale', 'a change under the performance risk paths kept the earlier measurement');
  assert.doesNotMatch(A(d, ['next', 'LC']).out, /only tests changed since/);
});

// @ts-check
// A413 (issue: gate re-runs after fix rounds): a gate keeps its result when the files of its read-set are unchanged (A353), and the control plane now says, for a gate that runs
// again, which of its files changed since its record (`changed_since=`), and for the QA visual focus which widths a stylesheet change reaches and which viewports' cells may be
// reused (`visual_rerun=`); `record` accepts a visual PASS with reused cells only inside that mechanical scope. SECRETS and SECURITY never ride on it (Core invariant 2), and an
// unknown mapping re-runs everything (Core invariant 6).
//
// | case                                            | SECRETS | SECURITY | REVIEW_RULES | REVIEW_TESTS | visual cells reusable            |
// |-------------------------------------------------|---------|----------|--------------|--------------|----------------------------------|
// | test-only fix round                             | re-run  | kept     | kept         | re-run       | -                                |
// | product fix round                               | re-run  | re-run   | re-run       | re-run       | -                                |
// | record without its manifest (read-set unknown)  | -       | re-run   | -            | -            | -                                |
// | declaration inside @media (max-width:400)       | re-run  | re-run   | re-run       | re-run       | tablet (820), desktop (1280)     |
// | stylesheet change outside every @media          | re-run  | re-run   | re-run       | re-run       | none (every cell measured again) |
// | a changed line adds or removes { } /* */         | -       | -        | -            | -            | none (review cases a to d)       |
// | test-only fix round in an approved batch        | re-run  | kept     | kept         | re-run       | -                                |
// Mutations below: reusing the phone cell, a reused cell whose value changed, a dropped reused cell, reuse after a top-level change: each is refused.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, AS, accepted, gateStatus, gpass, must, passAll, rec, refused, resultFor, say, scaffold, solo, tmp } from '../lib/harness.mjs';
import { worker2 } from './gates-s4-lib.mjs';
import { RUN, frozen, implement, rrun, wr } from './risk-s2-lib.mjs';
import { cssChangedWidths, mediaWidthRange, visualCellLines, visualReuseRefusal } from '../../control-plane/agents/scripts/core/rerunscope.mjs';
import { checkConfig } from '../../skills/visual-proof/scripts/measure.mjs';
import { validateReport } from '../../skills/visual-proof/scripts/validate-visual.mjs';

// ---- the mechanical width mapping (pure) ----------------------------------------------------------------------------------------

test('mediaWidthRange: px width bounds only; anything else is unknown', () => {
  assert.deepEqual(mediaWidthRange('@media (max-width: 359px)'), [0, 359]);
  assert.deepEqual(mediaWidthRange('@media screen and (min-width: 820px) and (max-width: 899px)'), [820, 899]);
  assert.deepEqual(mediaWidthRange('@media only screen and (min-width: 1100px)'), [1100, Infinity]);
  for (const h of ['@media print', '@media (prefers-color-scheme: dark)', '@media (max-width: 40em)', '@media (max-width: 400px), print', '@media not all and (max-width: 400px)', '@media (width <= 400px)', '@media (max-width: $bp)', '@supports (display: grid)']) {
    assert.equal(mediaWidthRange(h), null, h);
  }
});

const BASE = '.a {\n  color: black;\n}\n\n@media (max-width: 400px) {\n  .b {\n    gap: 8px;\n  }\n}\n';
/** A -U0 diff of two texts by line (enough for these one-hunk cases). @param {string} a @param {string} b */
function diffOf(a, b) {
  const x = a.split('\n'); const y = b.split('\n');
  let s = 0; while (s < x.length && s < y.length && x[s] === y[s]) s++;
  let e = 0; while (e < x.length - s && e < y.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
  const oc = x.length - s - e; const nc = y.length - s - e;
  return `@@ -${oc === 0 ? s : s + 1},${oc} +${nc === 0 ? s : s + 1},${nc} @@\n`;
}
const widths = (/** @type {string} */ to) => cssChangedWidths(BASE, to, diffOf(BASE, to));

test('cssChangedWidths: a declaration line inside a width block reaches those widths; anything else every width; comments and blank lines none', () => {
  assert.deepEqual(widths(BASE.replace('gap: 8px', 'gap: 6px')), { ranges: [[0, 400], [0, 400]] }, 'a changed declaration inside @media (max-width: 400px)');
  assert.deepEqual(widths(BASE.replace('.a {', '/* the badge */\n.a {')), { ranges: [] }, 'a whole comment line renders nothing');
  assert.match(String(/** @type {any} */ (widths(BASE.replace('color: black', 'color: red'))).all), /outside every @media/, 'a top-level declaration reaches every width');
  assert.match(String(/** @type {any} */ (widths(`${BASE}@media (min-width: 1100px) {\n  .c { padding: 0; }\n}\n`)).all), /brace/, 'a new block changes the structure: every width');
  assert.match(String(/** @type {any} */ (cssChangedWidths(BASE.replace('@media (max-width: 400px)', '@media print'), BASE.replace('@media (max-width: 400px)', '@media print').replace('gap: 8px', 'gap: 6px'), diffOf(BASE, BASE.replace('gap: 8px', 'gap: 6px')))).all), /not a plain px width bound/);
  assert.match(String(/** @type {any} */ (cssChangedWidths(BASE.replace('gap: 8px', 'gap: 6px'), BASE, diffOf(BASE.replace('gap: 8px', 'gap: 6px'), BASE).replace(/^@@.*$/m, '@@ -2,1 +2,1 @@'))).all), /outside every @media/, 'the old side counts too');
});

/** cssChangedWidths of OLD -> NEW with a real -U0 diff (git diff --no-index), as the control plane reads it. @param {string} a @param {string} b */
function realWidths(a, b) {
  const dir = tmp('css');
  writeFileSync(path.join(dir, 'a.css'), a); writeFileSync(path.join(dir, 'b.css'), b);
  const d = spawnSync('git', ['diff', '--no-index', '--no-color', '-U0', 'a.css', 'b.css'], { cwd: dir, encoding: 'utf8' }).stdout;
  return cssChangedWidths(a, b, d);
}
const isAll = (/** @type {any} */ w, /** @type {string} */ what) => assert.ok('all' in w, `${what}: narrowed to ${JSON.stringify(w)}`);

test('review cases: a hunk that changes the block or comment structure never narrows the widths', () => {
  // (a) the width block around an unchanged rule is removed: the rule now applies at every width
  isAll(realWidths('@media (min-width:768px){\n  .a { color: red; }\n}\n', '  .a { color: red; }\n'), '(a) removing @media and its brace');
  // (b) a closing brace moves below an unchanged top-level rule, pulling it into the width block
  isAll(realWidths('@media (max-width:400px){\n  .a { gap: 1px; }\n}\n.b { color: red; }\n', '@media (max-width:400px){\n  .a { gap: 1px; }\n.b { color: red; }\n}\n'), '(b) moving a closing brace');
  // (c) a deleted closing brace makes later top-level rules fall into the width block
  isAll(realWidths('@media (min-width:1000px){\n  .a { gap: 1px; }\n}\n.b { gap: 2px; }\n.c { gap: 3px; }\n', '@media (min-width:1000px){\n  .a { gap: 1px; }\n.b { gap: 2px; }\n.c { gap: 3px; }\n'), '(c) deleting a closing brace');
  // (d) an unclosed comment opened inside a width block comments out everything after it
  isAll(realWidths('@media (max-width:400px){\n  .a { gap: 1px; }\n}\n.b { gap: 2px; }\n', '@media (max-width:400px){\n  /*\n  .a { gap: 1px; }\n}\n.b { gap: 2px; }\n'), '(d) an unclosed comment');
  assert.deepEqual(realWidths('@media (max-width:400px){\n  .a {\n    gap: 1px;\n  }\n}\n', '@media (max-width:400px){\n  .a {\n    gap: 2px; /* tighter */\n  }\n}\n'), { ranges: [[0, 400], [0, 400]] }, 'a declaration line inside the block still narrows');
});

test('viewport names: only letters, digits, _ and - make a cell digest or a reuse; visual-proof refuses others', () => {
  const rep = { viewports: [{ name: 'ph|one', width: 360 }], cells: [{ screen: 's', state: 'x', viewport: 'ph|one', screenshot: { path: 'a.png', sha256: 'aa' } }], measured: [], not_measured: [] };
  assert.deepEqual(visualCellLines(rep), [], 'a name with a bar gives no digest line');
  assert.match(visualReuseRefusal(/** @type {any} */ (null), '', 'LC', { reused: { viewports: ['phone@1'] } }, ''), /letters, digits, _ and - only/);
  assert.ok(checkConfig({ class: 'STANDARD', base_url: 'file:///a/', viewports: [{ name: 'a b', width: 1, height: 1 }, { name: 'ok', width: 2, height: 2 }], screens: [] }).some((e) => /letters, digits/.test(e)));
  const vr = validateReport({ schema: 'visual-proof/1', class: 'STANDARD', result: 'PASS', viewports: [{ name: 'x|y', width: 360, height: 740 }] }, { root: tmp('vr') });
  assert.ok(vr.errors.some((e) => /uses other characters/.test(e)), vr.errors.join('\n'));
});

test('visualCellLines: one digest per cell, independent of the item ids, changed by a measured value', () => {
  const rep = (/** @type {number} */ v, /** @type {string} */ id) => ({ viewports: [{ name: 'phone', width: 360 }], cells: [{ screen: 's', state: 'x', viewport: 'phone', screenshot: { path: 'a.png', sha256: 'aa' } }],
    measured: [{ id, check: 'viewport_overflow', screen: 's', state: 'x', viewport: 'phone', value: v, status: 'pass' }], not_measured: [] });
  assert.equal(visualCellLines(rep(0, 'M-1'))[0], visualCellLines(rep(0, 'M-9'))[0]);
  assert.notEqual(visualCellLines(rep(0, 'M-1'))[0], visualCellLines(rep(1, 'M-1'))[0]);
  assert.match(visualCellLines(rep(0, 'M-1'))[0], /^s\|x\|phone@360\|[0-9a-f]{64}$/);
  assert.deepEqual(visualCellLines({ result: 'PASS' }), []);
});

// ---- gates after a fix round (the read-set rule, Core invariants 1, 2 and 6) --------------------------------------------------

const LC = '.agents/runs/LC';
const NOTES = 'REVIEW_TESTS-1|blocking|impl_test.txt:1|the test asserts nothing about the empty key|traced: empty key -> nil';
/** A CRITICAL run at IMPLEMENTED with every gate passed (the fixture of gate-readset.test.mjs). */
function passed() {
  const d = scaffold({ cls: 'CRITICAL' });
  worker2(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value'); worker2(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  passAll(d);
  return d;
}
const recordOf = (/** @type {string} */ d, /** @type {string} */ g) => `${d}/${LC}/gates/${readdirSync(`${d}/${LC}/gates`).filter((n) => n.endsWith(`-${g}.yaml`)).sort().pop()}`;

test('a test-only fix round: SECURITY and REVIEW_RULES keep their pass; SECRETS and REVIEW_TESTS run again and next names the changed test file', () => {
  const d = passed();
  rec(d, 'REVIEW_TESTS', 'FAIL', [NOTES]); must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  worker2(d, 'FIX', 'pass', 'impl_test.txt', 'test: a missing key is nil'); must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  for (const g of ['SECURITY', 'REVIEW_RULES', 'REVIEW_PLAN']) assert.equal(gateStatus(d, g), 'pass', `${g}: its files are unchanged`);
  const nx = A(d, ['next', 'LC']).out;
  assert.match(nx, /agent\.sh secret-scan LC/, 'SECRETS runs on every round (invariant 2)');
  assert.match(nx, /^changed_since=REVIEW_TESTS impl_test\.txt$/m);
  assert.doesNotMatch(nx, /dispatch\.sh LC security_reviewer/, 'SECURITY reads no test file: not dispatched');
  assert.doesNotMatch(nx, /changed_since=SECURITY/);
});

test('a product fix round: SECURITY runs again and is told the changed product file (invariant 2)', () => {
  const d = passed();
  rec(d, 'REVIEW_TESTS', 'FAIL', [NOTES]); must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  worker2(d, 'FIX', 'pass', 'impl.txt', 'impl: a missing key is nil'); must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  assert.notEqual(gateStatus(d, 'SECURITY'), 'pass');
  const nx = A(d, ['next', 'LC']).out;
  assert.match(nx, /dispatch\.sh LC security_reviewer/);
  assert.match(nx, /^changed_since=SECURITY impl\.txt$/m);
  assert.match(nx, /^changed_since=REVIEW_RULES impl\.txt$/m);
});

test('mutation: a record whose manifest is gone has an unknown read-set: the gate runs again and next says to review everything', () => {
  const d = passed();
  rec(d, 'REVIEW_TESTS', 'FAIL', [NOTES]); must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  worker2(d, 'FIX', 'pass', 'impl_test.txt', 'test: a missing key is nil'); must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  assert.equal(gateStatus(d, 'SECURITY'), 'pass', 'fixture: a test-only change keeps SECURITY');
  rmSync(recordOf(d, 'SECURITY').replace(/\.yaml$/, '.manifest'));
  assert.notEqual(gateStatus(d, 'SECURITY'), 'pass', 'an unknown read-set kept the pass');
  assert.match(A(d, ['next', 'LC']).out, /^changed_since=SECURITY unknown \(the record has no manifest: review everything\)$/m);
});

test('batch: a run of an approved batch follows the same rule (kept SECURITY, SECRETS again, changed_since for the re-run reviewer)', () => {
  const d = passed();
  const bd = `${d}/.agents/local/batch`;
  mkdirSync(bd, { recursive: true });
  writeFileSync(`${bd}/SUMMARY.md`, '# Batch\n\n## Order\n\n| # | task | class | depends_on |\n|---|---|---|---|\n| 1 | LC | CRITICAL | - |\n');
  writeFileSync(`${bd}/order.tsv`, 'LC\tCRITICAL\t-\n');
  accepted(A(d, ['request-approval', '-', 'batch']), 'the batch request'); say(d, 'approve batch'); accepted(A(d, ['approve-pending']), 'the user approves the batch');
  rec(d, 'REVIEW_TESTS', 'FAIL', [NOTES]); must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  worker2(d, 'FIX', 'pass', 'impl_test.txt', 'test: a missing key is nil'); must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  assert.equal(gateStatus(d, 'SECURITY'), 'pass');
  const nx = A(d, ['next', 'LC']).out;
  assert.match(nx, /agent\.sh secret-scan LC/);
  assert.match(nx, /^changed_since=REVIEW_TESTS impl_test\.txt$/m);
});

// ---- the QA visual focus: cells by width ----------------------------------------------------------------------------------------

const CSS0 = '.badge {\n  color: black;\n}\n\n@media (max-width: 400px) {\n  .badge {\n    padding: 8px;\n  }\n}\n';
const VPS = [{ name: 'phone', width: 360, height: 740 }, { name: 'tablet', width: 820, height: 1024 }, { name: 'desktop', width: 1280, height: 800 }];
/** A visual-proof report with one cell per viewport; VALUES holds the overflow value per viewport. @param {Record<string, number>} values @param {string[]} [reused] */
function visualReport(values, reused) {
  const cells = VPS.filter((v) => v.name in values).map((v) => ({ screen: 'home', state: 'default', viewport: v.name, screenshot: { path: `screenshots/home-default-${v.name}.png`, sha256: `${values[v.name]}`.padStart(64, '0') } }));
  const measured = cells.map((c, i) => ({ id: `M-${i + 1}`, check: 'viewport_overflow', screen: 'home', state: 'default', viewport: c.viewport, selector: 'html', value: values[c.viewport], threshold: '<= 0', status: 'pass', evidence: c.screenshot }));
  return { schema: 'visual-proof/1', class: 'COMPLEX', result: 'PASS', viewports: VPS, screens: [{ id: 'home', path: '/', states: ['default'] }], cells, measured, not_measured: [], ...(reused ? { reused: { viewports: reused, raw_sha256: 'f'.repeat(64) } } : {}) };
}
/** Record a QA visual result with the given report.json. @param {string} d @param {object} report */
function recordVisual(d, report) {
  const rf = resultFor(d, 'QA', 'PASS', [], { focus: 'visual' });   // writes a minimal report.json: ours replaces it (the run folder is outside the fingerprint)
  wr(d, `${RUN}/reviews/visual-proof/report.json`, `${JSON.stringify(report)}\n`);
  return AS(d, 'qa', ['record', 'LC', '--file', rf]);
}
const RULES_ROW = 'REVIEW_RULES-1|blocking|web/site.css:1|the badge colour contradicts the written colour rule|traced: .badge color black; scan: grep -n color web/site.css; instances: single';

/** A COMPLEX UI run whose gates and QA visual (three viewports) passed, then one fix round that writes PRE (when given) to FILE and appends CHANGE. @param {string} change @param {string} [file] @param {string} [pre] */
function fixedVisualRun(change, file = 'web/site.css', pre = '') {
  const d = rrun('COMPLEX', 'web/index.html web/site.css', '\n## UI\n\none status badge\nvisual_writes: DB_PATH=:memory:');
  frozen(d);
  wr(d, 'web/site.css', CSS0);
  implement(d, 'web/index.html', '<main><p class="badge">ok</p></main>');
  accepted(A(d, ['secret-scan', 'LC']), 'secret-scan');
  for (const g of ['REVIEW_PLAN', 'REVIEW_RULES', 'REVIEW_TESTS', 'SECURITY', 'QA']) gpass(d, g);
  accepted(recordVisual(d, visualReport({ phone: 0, tablet: 0, desktop: 0 })), 'the first visual PASS');
  assert.equal(readFileSync(recordOf(d, 'QA'), 'utf8').split('\n').filter((l) => l.startsWith('visual_cell: ')).length, 3, 'the visual record keeps one digest per cell');
  rec(d, 'REVIEW_RULES', 'FAIL', [RULES_ROW]); must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  if (pre !== '') wr(d, file, pre);
  solo(d, 'FIX', 'pass', file, change, file);
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  return d;
}

test('a stylesheet fix inside @media (max-width: 400px): next names the widths and the reusable viewports; record keeps reuse to them and to unchanged cells', () => {
  const d = fixedVisualRun('/* padding tightened */', 'web/site.css', CSS0.replace('padding: 8px', 'padding: 6px'));
  const nx = A(d, ['next', 'LC']).out;
  assert.match(nx, /^changed_since=QA:visual web\/site\.css$/m);
  assert.match(nx, /^visual_rerun=widths 0-400 pages all reuse tablet,desktop /m);
  assert.match(nx, /^changed_since=REVIEW_RULES web\/site\.css$/m, 'the failing reviewer is told the changed file');
  // mutations: each one is refused and records nothing
  refused(recordVisual(d, visualReport({ phone: 0, tablet: 0, desktop: 0 }, ['phone', 'tablet', 'desktop'])), 'reusing the phone cell the fix round changed', 'phone (360px) is inside a width');
  refused(recordVisual(d, visualReport({ phone: 0, tablet: 0, desktop: 7 }, ['tablet', 'desktop'])), 'a reused desktop cell with another value', 'is not the cell the earlier record measured');
  refused(recordVisual(d, visualReport({ phone: 0, tablet: 0 }, ['tablet', 'desktop'])), 'a reused viewport with its cell dropped', 'of the earlier record is missing');
  accepted(recordVisual(d, visualReport({ phone: 5, tablet: 0, desktop: 0 }, ['tablet', 'desktop'])), 'phone measured again, tablet and desktop reused');
  assert.match(A(d, ['pipeline', 'LC']).out, /^focus\.QA\.visual=pass$/m, 'the visual focus passes on the new tree');
});

test('a stylesheet fix outside every @media: every cell is measured again; a report that reuses one is refused', () => {
  const d = fixedVisualRun('/* colour fixed */', 'web/site.css', CSS0.replace('color: black', 'color: #222'));
  const nx = A(d, ['next', 'LC']).out;
  assert.match(nx, /^visual_rerun=all \(web\/site\.css: (old side: )?line [0-9]+ is outside every @media width block\): measure every cell$/m);
  refused(recordVisual(d, visualReport({ phone: 0, tablet: 0, desktop: 0 }, ['desktop'])), 'reuse after a top-level change', 'every width must be measured again');
  accepted(recordVisual(d, visualReport({ phone: 1, tablet: 1, desktop: 1 })), 'every cell measured again');
});

test('a non-stylesheet UI change maps to no width: every cell again (unknown mapping, invariant 6)', () => {
  const d = fixedVisualRun('<!-- fixed -->', 'web/index.html');   // a plan path that shares the criterion of the finding's path (A123)
  assert.match(A(d, ['next', 'LC']).out, /^visual_rerun=all \(web\/index\.html is not a stylesheet: the pages and widths it reaches are unknown\): measure every cell$/m);
  refused(recordVisual(d, visualReport({ phone: 0, tablet: 0, desktop: 0 }, ['desktop'])), 'reuse after a markup change', 'every width must be measured again');
});

// @ts-check
// A428 (issue 422 AC-1, AC-2): a QA:visual PASS on a FAIL report. The record runs the installed validate-visual.mjs --base on reviews/visual-proof/report.json and
// reviews/visual-proof/base/report.json: when every failed item is measured with the same result on the run's base commit under the same command, the gate records
// PASS with one info row per item naming the base commit (the GH-52 QA-4 to QA-9 replay: no approval, no waiver). An item absent on the base, a base measured on another
// commit and a missing base measurement are refused as before. The run is real (risk-s1-lib: frozen COMPLEX run with a UI part, implemented); no clock, no wait.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, copyOf, resultFor, rv } from '../lib/harness.mjs';
import { frozen, implement, focusSt, lastGate, RUN, rrun } from './risk-s1-lib.mjs';
import { gh52Report } from '../skills/visual-base-lib.mjs';
import { git } from './fixture.mjs';

const UI = '\n## UI\n\nthe home page command box\nvisual_proof: AC-1\nvisual_writes: none, the page sends nothing';
let warm = '';
/** A frozen, implemented run with a UI part and the visual-proof skill installed; a copy per test. */
function run() {
  if (warm === '') {
    const d = rrun('COMPLEX', 'public/index.html', UI);
    frozen(d);
    implement(d, 'public/index.html', '<div id="cmd"><pre>npx proofline</pre></div>');
    warm = d;
  }
  return copyOf(warm);
}
/** The change's report proves AC-1 (the plan's visual_proof criterion, PLAN.md is passed to the validator) with its passing contrast items. @param {any} r */
const ac1 = (r) => { r.criteria = [{ id: 'AC-1', required: true, status: 'proven' }]; for (const m of r.measured) if (m.check === 'contrast') m.criteria = ['AC-1']; };
/** Record a visual PASS after the reports are written by MAKE(folder, base sha). @param {string} d @param {(vp: string, base: string) => void} make */
function recordPass(d, make) {
  const f = resultFor(d, 'QA', 'PASS', [], { focus: 'visual' });   // installs the skill and writes a PASS report.json, replaced below
  const base = git(d, ['rev-parse', `${rv(d, 'repository', 'base_sha')}^{commit}`]).trim();
  make(path.join(d, RUN, 'reviews/visual-proof'), base);
  return A(d, ['record', 'LC', '--file', f], { role: 'qa' });
}

test('A428 AC-1: GH-52 replay: six blocking #cmd items identical on the base commit are recorded as info naming it; the visual gate passes without a waiver', () => {
  const d = run();
  let base = '';
  const r = recordPass(d, (vp, b) => { base = b; gh52Report(vp, { edit: ac1 }); gh52Report(path.join(vp, 'base'), { revision: b }); });
  assert.equal(r.status, 0, r.text);
  assert.equal(focusSt(d, 'QA', 'visual').split(/\s/)[0], 'pass');
  const rows = readFileSync(lastGate(d, 'QA'), 'utf8').split('\n').filter((l) => l.startsWith('finding: '));
  assert.equal(rows.length, 6, rows.join('\n'));
  for (const l of rows) assert.match(l, new RegExp(`^finding: QA-[0-9]+\\|info\\|-\\|BASE-SAME M-[0-9]+ a11y_scanner home-(en|tr)/default/w(821|900|1000) #cmd: 1 fails == 0 \\(scrollable-region-focusable \\(serious\\)\\), the same on base ${base}\\|measured; reviews/visual-proof/base/report\\.json sha256:[0-9a-f]{12}`));
  assert.doesNotMatch(readFileSync(path.join(d, RUN, 'LEDGER.log'), 'utf8'), / event=waive | detail=waive:/, 'no waiver and no waiver request');
});

test('A428 AC-2: an item absent on the base, a base measured on another commit or no base measurement: the visual PASS is refused, the items stay blocking', () => {
  const cases = /** @type {Array<[string, (vp: string, b: string) => void, RegExp]>} */ ([
    ['absent on the base at one width', (vp, b) => { gh52Report(vp, { edit: ac1 }); gh52Report(path.join(vp, 'base'), { revision: b, cmd: (c) => !(c.screen === 'home-tr' && c.viewport === 'w900') }); }, /without the 5 failed item\(s\) the base has too the report is FAIL/],
    ['measured on another commit', (vp) => { gh52Report(vp, { edit: ac1 }); gh52Report(path.join(vp, 'base'), { revision: 'd'.repeat(40) }); }, /the base report measured d{40}, not the run's base commit/],
    ['the report lacks the frozen plan\'s visual_proof criterion (the record validates with PLAN.md)', (vp, b) => { gh52Report(vp); gh52Report(path.join(vp, 'base'), { revision: b }); }, /AC-1 is marked visual_proof in PLAN\.md but missing from criteria/],
    ['no base measurement', (vp) => { gh52Report(vp, { edit: ac1 }); }, /RESULT: FAIL\): a report that is FAIL or INCONCLUSIVE is never a gate PASS/],
  ]);
  for (const [what, make, why] of cases) {
    const d = run();
    const r = recordPass(d, make);
    assert.notEqual(r.status, 0, `${what}: accepted`);
    assert.match(r.text, why, what);
    assert.notEqual(focusSt(d, 'QA', 'visual').split(/\s/)[0], 'pass', what);
  }
});

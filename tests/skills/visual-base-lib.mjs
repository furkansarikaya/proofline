// A428 (issue 422 AC-1, AC-2): the GH-52 QA:visual pair, replayed as two valid visual-proof reports: the change and the base revision measured under the same command
// (class COMPLEX, headless browser, axe-core, the English and Turkish home page at widths 821, 900 and 1000). On both, axe-core's scrollable-region-focusable fails on
// `#cmd` in all six cells (QA-4 to QA-9 of gates/010-QA.yaml); every other core check passes. Not a test file: the skill test and the control-plane test build from it.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CORE, REVISION_CHECKED, requiredCells } from '../../skills/visual-proof/scripts/validate-visual.mjs';

export const BASE_SHA = '3af5778' + 'c'.repeat(33);
const VP = [{ name: 'w821', width: 821, height: 900 }, { name: 'w900', width: 900, height: 900 }, { name: 'w1000', width: 1000, height: 900 }];
const PASS = { viewport_overflow: [0, '<= 0'], horizontal_scroll: [800, '<= 821'], hidden_interactive: [576, '> 1'], overlapping_interactive: [0, '== 0'],
  contrast: [7.1, '>= 4.5'], touch_target: [40, '>= 24'], state_rendered: [1, '== 1'], focus_order: [0, '== 0'], focus_visible: [1, '== 1'] };
export const RULE = 'scrollable-region-focusable (serious)';

/**
 * Write a COMPLEX report into DIR (screenshots beside it) and return it. `cmd` decides per cell whether `#cmd` fails the scanner (default: every cell);
 * `revision` is written when given, with the mark measure.mjs writes once it checked it; the screenshots are byte for byte the same in base and change (the page did
 * not change) unless `shots` names another tag; the base (a revision) was served from file:///srv/base/, the change from file:///srv/change/ (`url` overrides); `edit` changes the object before it is written. @param {string} dir
 * @param {{ cmd?: (c: { screen: string, viewport: string }) => boolean, revision?: string, shots?: string, url?: string, edit?: (r: any) => void }} [o]
 */
export function gh52Report(dir, o = {}) {
  mkdirSync(join(dir, 'screenshots'), { recursive: true });
  const shot = (/** @type {string} */ name) => {
    const p = `screenshots/${name}.png`; const b = Buffer.from(`png ${o.shots ?? 'page'} ${name}`);
    writeFileSync(join(dir, p), b);
    return { path: p, sha256: createHash('sha256').update(b).digest('hex') };
  };
  /** @type {any} */ const r = {
    schema: 'visual-proof/1', class: 'COMPLEX', result: 'PASS',
    tool: { kind: 'headless-browser', name: 'chromium', version: 'Chrome/130', detected_by: 'PATH' },
    target: { base_url: o.url ?? (o.revision ? 'file:///srv/base/' : 'file:///srv/change/') }, viewports: VP.map((v) => ({ ...v })), screens: [{ id: 'home-en', path: 'index.html', states: ['default'] }, { id: 'home-tr', path: 'tr/index.html', states: ['default'] }], interactions: [],
    cells: [], measured: [], not_measured: [], judged: [],
    a11y_scanner: { status: 'run', tool: 'axe-core', source: 'project node_modules' }, regression: { status: 'not_available', reason: 'no snapshot infrastructure' },
    network: { interception: 'on', blocked: [], same_origin_writes: [] }, criteria: [],
  };
  if (o.revision) { r.revision = o.revision; r.revision_checked = REVISION_CHECKED; }
  const cmd = o.cmd ?? (() => true);
  let n = 0;
  for (const c of requiredCells(r)) {
    const ev = shot(`${c.screen}-${c.viewport}`);
    r.cells.push({ ...c, screenshot: ev });
    for (const check of CORE) {
      const [value, threshold] = /** @type {[number, string]} */ (PASS[/** @type {keyof typeof PASS} */ (check)]);
      r.measured.push({ id: `M-${++n}`, check, ...c, selector: check === 'horizontal_scroll' ? 'html' : 'body', value, threshold, status: 'pass', evidence: ev });
    }
    if (cmd(c)) r.measured.push({ id: `M-${++n}`, check: 'a11y_scanner', ...c, selector: '#cmd', value: 1, threshold: '== 0', status: 'fail', note: RULE, evidence: ev });
    else r.measured.push({ id: `M-${++n}`, check: 'a11y_scanner', ...c, selector: 'html', value: 0, threshold: '== 0', status: 'pass', evidence: ev });
  }
  const c0 = r.cells[0];
  ['hierarchy', 'density', 'consistency', 'typography'].forEach((aspect, i) => r.judged.push({ id: `J-${i + 1}`, aspect, screen: c0.screen, state: c0.state, viewport: c0.viewport,
    screenshot: c0.screenshot, spec_ref: 'spec.md#layout', observation: `${aspect} follows the spec`, status: 'ok' }));
  if (r.measured.some((/** @type {any} */ m) => m.status === 'fail')) r.result = 'FAIL';
  if (o.edit) o.edit(r);
  writeFileSync(join(dir, 'report.json'), `${JSON.stringify(r, null, 2)}\n`);
  return r;
}

// @ts-check
// A413: after a fix round, measure.mjs takes the cells of the viewports the control plane names from the earlier raw.json instead of measuring them again (--reuse,
// --reuse-viewports); the report says so in `reused`, and a reused cell keeps the digest the control plane recorded for it (the check `record` makes).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../lib/tempdir.mjs';
import { assemble, reuseCells } from '../../skills/visual-proof/scripts/measure.mjs';
import { visualCellLines } from '../../control-plane/agents/scripts/core/rerunscope.mjs';

const MEASURE = fileURLToPath(new URL('../../skills/visual-proof/scripts/measure.mjs', import.meta.url));
const dirs = /** @type {string[]} */ ([]);
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const mktmp = () => { const d = tempDir('vp-reuse-'); dirs.push(d); return d; };

const VP = [{ name: 'phone', width: 360, height: 740 }, { name: 'tablet', width: 820, height: 1024 }, { name: 'desktop', width: 1280, height: 800 }];
const CONFIG = { class: 'STANDARD', base_url: 'file:///app/', viewports: VP, screens: [{ id: 'home', path: 'index.html', states: [{ name: 'default', path: 'index.html', ready: 'main' }] }], criteria: [{ id: 'AC-1', required: true, checks: ['viewport_overflow'] }] };

/** A raw run: one cell per viewport, the overflow value per viewport; screenshots written into DIR. @param {string} dir @param {Record<string, number>} overflow @param {string} tag */
function rawRun(dir, overflow, tag) {
  mkdirSync(join(dir, 'screenshots'), { recursive: true });
  const cells = VP.map((v) => {
    const shot = `screenshots/home-default-${v.name}${tag}.png`;
    writeFileSync(join(dir, shot), `png ${v.name} ${overflow[v.name]}`);
    return { screen: 'home', state: 'default', viewport: v.name, screenshot: shot, rendered: true, not_measured: [],
      items: [{ check: 'viewport_overflow', selector: 'html', value: overflow[v.name], threshold: '<= 0', status: overflow[v.name] <= 0 ? 'pass' : 'fail' }] };
  });
  return { tool: { kind: 'headless-browser', name: 'chromium' }, config: CONFIG, cells, interactions: [], network: { interception: 'on', blocked: [], same_origin_writes: [], unguarded: [] } };
}
const lineOf = (/** @type {string[]} */ lines, /** @type {string} */ vp) => lines.find((l) => l.split('|')[2].startsWith(`${vp}@`));

test('reuseCells: the named viewports come from the earlier run, the others from this one; a reused cell keeps its digest, a measured one gets a new one', () => {
  const dir = mktmp();
  const first = assemble(rawRun(dir, { phone: 3, tablet: 0, desktop: 0 }, ''), dir);
  assert.equal(first.result, 'FAIL', 'fixture: the phone cell overflows in the first run');
  const prev = rawRun(dir, { phone: 3, tablet: 0, desktop: 0 }, '');
  const now = rawRun(dir, { phone: 0, tablet: 0, desktop: 0 }, '-2');
  now.cells = now.cells.filter((c) => c.viewport === 'phone');   // this run measured the phone only
  const merged = reuseCells(now, prev, ['tablet', 'desktop'], 'abc');
  assert.deepEqual(merged.cells.map((c) => c.viewport), ['phone', 'tablet', 'desktop']);
  assert.deepEqual(merged.reused, { viewports: ['tablet', 'desktop'], raw_sha256: 'abc' });
  const second = assemble(merged, dir);
  assert.deepEqual(second.reused, merged.reused, 'the report says which viewports it reused');
  assert.equal(second.result, 'PASS');
  const a = visualCellLines(first); const b = visualCellLines(second);
  for (const vp of ['tablet', 'desktop']) assert.equal(lineOf(b, vp), lineOf(a, vp), `${vp}: a reused cell has the digest the earlier record holds`);
  assert.notEqual(lineOf(b, 'phone'), lineOf(a, 'phone'), 'the re-measured phone cell is a new cell');
});

test('reuseCells refuses an earlier run with another config, another tool or an unknown viewport', () => {
  const dir = mktmp();
  const prev = rawRun(dir, { phone: 0, tablet: 0, desktop: 0 }, '');
  const other = rawRun(dir, { phone: 0, tablet: 0, desktop: 0 }, '');
  other.config = { ...CONFIG, screens: [{ id: 'home', path: 'index.html', states: [{ name: 'default', path: 'index.html', ready: 'main.loaded' }] }] };
  assert.throws(() => reuseCells(other, prev, ['tablet'], 'x'), /other viewports, screens, states/);
  const wide = rawRun(dir, { phone: 0, tablet: 0, desktop: 0 }, '');
  wide.config = { ...CONFIG, viewports: VP.map((v) => (v.name === 'tablet' ? { ...v, width: 900 } : v)) };
  assert.throws(() => reuseCells(wide, prev, ['tablet'], 'x'), /other viewports/, 'a tablet of another width is another cell');
  const tool = rawRun(dir, { phone: 0, tablet: 0, desktop: 0 }, '');
  tool.tool = { kind: 'project-tool', name: 'x' };
  assert.throws(() => reuseCells(tool, prev, ['tablet'], 'x'), /another tool/);
  assert.throws(() => reuseCells(rawRun(dir, { phone: 0, tablet: 0, desktop: 0 }, ''), prev, ['watch'], 'x'), /not a viewport/);
});

test('CLI: --assemble with --reuse writes raw.json and a report with `reused`; --reuse alone is a usage error', () => {
  const dir = mktmp();
  const out = join(dir, 'out');
  const prevFile = join(dir, 'prev-raw.json');
  writeFileSync(prevFile, JSON.stringify(rawRun(out, { phone: 0, tablet: 0, desktop: 0 }, '')));
  const cur = rawRun(out, { phone: 0, tablet: 0, desktop: 0 }, '-2');
  cur.cells = cur.cells.filter((c) => c.viewport === 'phone');
  const curFile = join(dir, 'raw.json');
  writeFileSync(curFile, JSON.stringify(cur));
  const r = spawnSync(process.execPath, [MEASURE, '--assemble', curFile, '--out', out, '--reuse', prevFile, '--reuse-viewports', 'tablet,desktop'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const rep = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
  assert.deepEqual(rep.reused.viewports, ['tablet', 'desktop']);
  assert.match(rep.reused.raw_sha256, /^[0-9a-f]{64}$/);
  assert.equal(JSON.parse(readFileSync(join(out, 'raw.json'), 'utf8')).cells.length, 3, 'raw.json holds every cell, the source of the next reuse');
  const bad = spawnSync(process.execPath, [MEASURE, '--assemble', curFile, '--out', out, '--reuse', prevFile], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /go together/);
});

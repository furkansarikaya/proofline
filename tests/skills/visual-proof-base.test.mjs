// A428 (issue 422 AC-1, AC-2): validate-visual.mjs --base. A failed item the base revision has with the same result under the same command is information; the
// report's own RESULT never changes. The GH-52 pair is the fixture (visual-base-lib.mjs); the AC-2 table changes one thing each time and the item stays blocking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempDir } from '../lib/tempdir.mjs';
import { sameServer, validateReport } from '../../skills/visual-proof/scripts/validate-visual.mjs';
import { BASE_SHA, RULE, gh52Report } from './visual-base-lib.mjs';

const MEASURE = fileURLToPath(new URL('../../skills/visual-proof/scripts/measure.mjs', import.meta.url));
const VALIDATE = fileURLToPath(new URL('../../skills/visual-proof/scripts/validate-visual.mjs', import.meta.url));

/** The change's report and a base report (o: options of the base) in a fresh folder. @param {Parameters<typeof gh52Report>[1]} [o] @param {Parameters<typeof gh52Report>[1]} [c] */
function pair(o = {}, c = {}) {
  const d = tempDir('vp-base-');
  const change = gh52Report(join(d, 'change'), c);
  const base = gh52Report(join(d, 'base'), { revision: BASE_SHA, ...o });
  return { d, change, base, check: () => validateReport(change, { root: join(d, 'change'), base, baseRoot: join(d, 'base') }) };
}

test('A428 AC-1: the GH-52 QA-4 to QA-9 replay: the six #cmd findings are on the base too; RESULT stays FAIL, the base result is PASS, each names the base commit', () => {
  const p = pair();
  const v = p.check();
  assert.equal(v.valid, true, v.errors.join('\n'));
  assert.equal(v.computed, 'FAIL');
  assert.equal(v.base?.usable, true, v.base?.why);
  assert.equal(v.base?.revision, BASE_SHA);
  assert.equal(v.base?.computed, 'PASS', v.base?.reasons.join('; '));
  assert.equal(v.base?.same.length, 6);
  // round 2: the pages did not change, so every screenshot is byte for byte the same in both; the base is usable because it was served from its own place
  assert.deepEqual(p.base.cells.map((/** @type {any} */ c) => c.screenshot.sha256), p.change.cells.map((/** @type {any} */ c) => c.screenshot.sha256));
  for (const l of v.base?.same ?? []) assert.match(l, new RegExp(`a11y_scanner home-(en|tr)/default/w(821|900|1000) #cmd: 1 fails == 0 \\(${RULE.replace(/[()]/g, '\\$&')}\\), the same on base ${BASE_SHA}$`));
  const rows = v.rows.filter((r) => r.includes('a11y_scanner'));
  assert.equal(rows.length, 6);
  assert.ok(rows.every((r) => r.startsWith('info|') && r.includes(`BASE-SAME: the same on base ${BASE_SHA}`)), rows.join('\n'));
  // the command line: RESULT is the report's own, BASE says what the base leaves
  const cli = spawnSync(process.execPath, [VALIDATE, join(p.d, 'change/report.json'), '--base', join(p.d, 'base/report.json'), '--rows'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /^RESULT: FAIL$/m);
  assert.match(cli.stdout, new RegExp(`^BASE: PASS without the 6 failed item\\(s\\) the base revision ${BASE_SHA} has too$`, 'm'));
  assert.doesNotMatch(cli.stdout, /^blocking\|/m);
});

test('A428 AC-2: absent, different or unmeasured on the base, another command, a criterion, a judged violation: the item stays blocking', () => {
  /** @type {Array<[string, Parameters<typeof gh52Report>[1], Parameters<typeof gh52Report>[1], RegExp | null]>} */
  const cases = [
    ['absent on the base at one width', { cmd: (c) => c.viewport !== 'w900' || c.screen !== 'home-tr' }, {}, null],
    ['another value on the base', { edit: (r) => { r.measured.find((m) => m.status === 'fail').value = 2; } }, {}, null],
    ['another rule on the base', { edit: (r) => { r.measured.find((m) => m.status === 'fail').note = 'region (moderate)'; } }, {}, null],
    ['another selector on the base', { edit: (r) => { r.measured.find((m) => m.status === 'fail').selector = "#cmd > pre"; } }, {}, null],
    ['the base does not name its revision', { revision: '' }, {}, /does not name the revision/],
    ['the base was measured at other widths', { edit: (r) => { r.viewports[2].width = 1024; } }, {}, /another command/],
    ['the base report is invalid (a screenshot changed)', { edit: (r) => { r.cells[0].screenshot.sha256 = '0'.repeat(64); } }, {}, /invalid/],
    ['the change\'s item is a criterion of the task', {}, { edit: (r) => { r.measured.find((m) => m.status === 'fail').criteria = ['AC-1']; r.criteria = [{ id: 'AC-1', required: true, status: 'failed' }]; } }, null],
    ['a judged violation on the change', {}, { edit: (r) => { Object.assign(r.judged[0], { status: 'violation', violates: { ref: 'spec.md#layout', text: 'x' } }); } }, null],
  ];
  for (const [what, o, c, why] of cases) {
    const v = pair(o, c).check();
    assert.equal(v.computed, 'FAIL', what);
    if (why !== null) { assert.equal(v.base?.usable, false, what); assert.match(v.base?.why ?? '', why, what); continue; }
    assert.equal(v.base?.usable, true, `${what}: ${v.base?.why}`);
    assert.equal(v.base?.computed, 'FAIL', `${what}: still FAIL without the items the base has too`);
    assert.ok(v.rows.some((r) => r.startsWith('blocking|')), `${what}: a blocking row is left`);
  }
});

test('A428 fix round 1: a copy of the change\'s own report named as the base (a new contrast failure) is no base: refused, the failure stays blocking', () => {
  const d = tempDir('vp-forge-');
  // the change: no #cmd failure, a NEW contrast failure in every cell
  const rep = gh52Report(d, { cmd: () => false, edit: (r) => { for (const m of r.measured) if (m.check === 'contrast') { m.value = 2.1; m.status = 'fail'; } r.result = 'FAIL'; } });
  cpSync(join(d, 'screenshots'), join(d, 'base/screenshots'), { recursive: true });
  const base = JSON.parse(readFileSync(join(d, 'report.json'), 'utf8'));
  base.revision = BASE_SHA; base.revision_checked = 'git HEAD of --repo, clean tree';
  writeFileSync(join(d, 'base/report.json'), JSON.stringify(base));
  const v = validateReport(rep, { root: d, base, baseRoot: join(d, 'base') });
  assert.equal(v.computed, 'FAIL');
  assert.equal(v.base?.usable, false);
  assert.match(v.base?.why ?? '', /measured at the change's own base_url file:\/\/\/srv\/change\/, so it measured the change/);
  assert.ok(v.rows.filter((r) => r.includes('contrast')).every((r) => r.startsWith('blocking|')));
  // the same base without the mark measure.mjs writes after its git check is refused too
  const p = pair({ edit: (r) => { delete r.revision_checked; } });
  assert.match(p.check().base?.why ?? '', /does not say its revision was checked/);
  assert.match(pair({ url: 'file:///srv/change/' }).check().base?.why ?? '', /the change's own base_url/, 'the same folder is the same server');
  assert.match(pair({ edit: (r) => { delete r.target; } }).check().base?.why ?? '', /does not name the base_url/);
});

test('A428 fix round 1: measure.mjs --revision refuses unless it is the clean checked-out HEAD of --repo, and then records the check', () => {
  const d = tempDir('vp-rev-');
  const repo = join(d, 'repo');
  mkdirSync(repo);
  const g = (/** @type {string[]} */ a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  g(['init', '-q']); writeFileSync(join(repo, 'index.html'), '<p>base</p>\n'); g(['add', '-A']); g(['commit', '-qm', 'base']);
  const head = g(['rev-parse', 'HEAD']).stdout.trim();
  // a minimal measured run (the --assemble input)
  const out = join(d, 'out'); mkdirSync(join(out, 'screenshots'), { recursive: true });
  const VP = [{ name: 'phone', width: 360, height: 740 }, { name: 'desktop', width: 1280, height: 800 }];
  const cells = VP.map((v) => { const shot = `screenshots/home-${v.name}.png`; writeFileSync(join(out, shot), `png ${v.name}`);
    return { screen: 'home', state: 'default', viewport: v.name, screenshot: shot, rendered: true, not_measured: [], items: [{ check: 'viewport_overflow', selector: 'html', value: 0, threshold: '<= 0', status: 'pass' }] }; });
  const raw = join(d, 'raw.json');
  const writeRaw = (/** @type {string} */ BASE_URL) => writeFileSync(raw, JSON.stringify({ tool: { kind: 'headless-browser', name: 'chromium' }, config: { class: 'STANDARD', base_url: BASE_URL, viewports: VP, screens: [{ id: 'home', path: 'index.html', states: [{ name: 'default', path: 'index.html', ready: 'main' }] }] }, cells, interactions: [], network: { interception: 'on', blocked: [], same_origin_writes: [], unguarded: [] } }));
  writeRaw(pathToFileURL(repo).href + '/');
  const m = (/** @type {string} */ rev) => spawnSync(process.execPath, [MEASURE, '--assemble', raw, '--out', out, '--repo', repo, '--revision', rev], { encoding: 'utf8' });
  const other = m('d'.repeat(40));
  assert.equal(other.status, 2); assert.match(other.stderr, /has [0-9a-f]{40} checked out, not d{40}/);
  writeFileSync(join(repo, 'index.html'), '<p>changed</p>\n');
  const dirty = m(head);
  assert.equal(dirty.status, 2); assert.match(dirty.stderr, /is not clean/);
  g(['checkout', '-q', '--', 'index.html']); writeFileSync(join(repo, 'new.html'), 'x');
  assert.match(m(head).stderr, /is not clean/, 'an untracked file is a change of the served tree');
  g(['clean', '-qfd']);
  writeRaw('file:///app/');
  assert.match(m(head).stderr, /the file: base_url file:\/\/\/app\/ is not inside --repo/, 'round 2: a file: base_url outside --repo is not the checked tree');
  writeRaw(pathToFileURL(repo).href + '/');
  const ok = m(head);
  assert.equal(ok.status, 0, ok.stderr);
  const rep = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'));
  assert.equal(rep.revision, head);
  assert.equal(rep.revision_checked, 'git HEAD of --repo, clean tree');
});

test('A428 round 3: one server however its URL is spelled; measure.mjs compares real paths (a symlink out of --repo is refused, another spelling of the same folder is not)', () => {
  const spellings = ['http://127.0.0.1:4321/', 'http://localhost:4321', 'http://LOCALHOST:4321/', 'http://localhost:4321/./'];
  for (const a of spellings) for (const b of spellings) assert.ok(sameServer(a, b), `${a} ${b}`);
  assert.ok(!sameServer('http://localhost:4321/', 'http://localhost:4322/'));
  assert.ok(!sameServer('file:///srv/base/', 'file:///srv/change/'));
  for (const u of spellings) assert.match(pair({ url: u }, { url: 'http://127.0.0.1:4321/' }).check().base?.why ?? '', /the change's own base_url/, u);
  // measure.mjs: a git repo, a symlinked dist that points out of it, and a second spelling of the repo folder
  const d = tempDir('vp-real-');
  const repo = join(d, 'repo'); const outside = join(d, 'outside');
  mkdirSync(repo); mkdirSync(outside);
  writeFileSync(join(outside, 'index.html'), 'x');
  symlinkSync(outside, join(repo, 'dist'));
  const g = (/** @type {string[]} */ a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  g(['init', '-q']); writeFileSync(join(repo, 'index.html'), 'b\n'); g(['add', '-A']); g(['commit', '-qm', 'base']);
  const head = g(['rev-parse', 'HEAD']).stdout.trim();
  const link = join(d, 'repo-link'); symlinkSync(repo, link);
  const VP = [{ name: 'phone', width: 360, height: 740 }, { name: 'desktop', width: 1280, height: 800 }];
  const out = join(d, 'out'); mkdirSync(join(out, 'screenshots'), { recursive: true });
  const cells = VP.map((v) => { const shot = `screenshots/home-${v.name}.png`; writeFileSync(join(out, shot), `png ${v.name}`);
    return { screen: 'home', state: 'default', viewport: v.name, screenshot: shot, rendered: true, not_measured: [], items: [{ check: 'viewport_overflow', selector: 'html', value: 0, threshold: '<= 0', status: 'pass' }] }; });
  const raw = join(d, 'raw.json');
  const m = (/** @type {string} */ url, /** @type {string} */ r) => { writeFileSync(raw, JSON.stringify({ tool: { kind: 'headless-browser', name: 'chromium' }, config: { class: 'STANDARD', base_url: url, viewports: VP, screens: [{ id: 'home', path: 'index.html', states: [{ name: 'default', path: 'index.html', ready: 'main' }] }] }, cells, interactions: [], network: { interception: 'on', blocked: [], same_origin_writes: [], unguarded: [] } }));
    return spawnSync(process.execPath, [MEASURE, '--assemble', raw, '--out', out, '--repo', r, '--revision', head], { encoding: 'utf8' }); };
  const sym = m(`${pathToFileURL(join(repo, 'dist')).href}/`, repo);
  assert.equal(sym.status, 2); assert.match(sym.stderr, /is not inside --repo/, 'a symlinked dist pointing out of --repo');
  const other = m(`${pathToFileURL(realpathSync(repo)).href}/`, link);
  assert.equal(other.status, 0, `another spelling of the same folder: ${other.stderr}`);
});

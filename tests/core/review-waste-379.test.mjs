// @ts-check
// A391 (issue 379 AC-6, AC-9, AC-11): review waste the control plane can remove without loosening a Core invariant.
// AC-6: a test-data fixture (an allowlist: inert data extensions, under testdata/, __snapshots__/, __fixtures__/ or a fixtures/ folder below a test root) is not in the read-set of
// REVIEW_PLAN and REVIEW_RULES, so a fix round of tests and fixtures keeps their pass; REVIEW_TESTS, SECRETS and SECURITY still read it, a product change re-runs plan and rules
// review (Core invariant 1), and in doubt the file is read (Core invariant 6).
// AC-9: the proof-review size check counts neither tests, fixtures nor `.agents/` run files (still reviewed); its globs are the control plane's A364 ones (a drift guard: the skill cannot import the core).
// AC-11: a plan whose `## UI` says `visual_proof: none` needs no QA visual focus while the diff touches no style or layout rule; any doubt keeps it.
// The AC-6 matrix and AC-11 run in process against one copied project each; one cached CRITICAL run drives the fix rounds through agent.sh.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { A, cached, cleanEnv, codeKey, commitAll, copyOf, git, must, newRepo, passAll, project, rec, scaffold } from '../lib/harness.mjs';
import { worker2 } from './gates-s4-lib.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { fixtureDataPath, gateReadSetLines } from '../../control-plane/agents/scripts/core/gates.mjs';
import { FIXTURE_GLOBS, TEST_PATH_GLOBS } from '../../control-plane/agents/scripts/core/pathkind.mjs';
import { planVisualProofNone, riskFocusesOf } from '../../control-plane/agents/scripts/core/signals.mjs';

const RUN = '.agents/runs/LC';
const FIX = 'tests/fixtures/data.json';
const NOTES = 'REVIEW_TESTS-1|blocking|impl_test.txt:1|the test asserts nothing about the empty key|traced: empty key -> nil';

/** A fresh in-process context of the project D (one command's memo). @param {string} d */
const ctxOf = (d) => new Context({ env: cleanEnv(), cwd: d, stdout: { write() {} }, stderr: { write() {} } }, `${d}/.agents/scripts/agent.sh`);
/** Whether gate G reads path P (a one-line manifest), in process. @param {string} d @param {string} g @param {string} p */
const reads = (d, g, p) => gateReadSetLines(ctxOf(d), `${d}/${RUN}`, g, [`${p}|fp`]).length === 1;

// ---- AC-6 -------------------------------------------------------------------------------------------------------------------

const DATA = [FIX, 'tests/fixtures/linkmap/archive.json', 'test/fixtures/a.csv', 'spec/fixtures/b.TSV', 'src/__tests__/fixtures/c.txt', 'testdata/d.golden', 'pkg/testdata/e.bin', 'src/__snapshots__/f.snap',
  '__fixtures__/g.png', 'tests/fixtures/h.XML', 'tests/fixtures/i.jpeg'];
/** File names that stay read in a test-data folder: no allowlisted extension, hidden, extensionless, or a configuration, manifest or secret name. */
const READ_NAMES = ['index.html', 'page.ejs', 'run', 'x.JS', 'x.PY', 'lib.jar', '.env', '.env.production', 'app.yaml', 'app.yml', 'main.tf', 'x.mdx', 'hook.ps1', 'hook.psm1', 'a.pyi', 'creds.json', 'x.ipynb',
  'settings.ini', 'nginx.conf', 'Makefile', 'x.toml', 'icon.svg', 'notes.md', 'package.json', 'tsconfig.json', 'app.config.json', 'schema.json', 'token.txt', 'api-key.txt'];
/** Paths outside a test-data location, or not plain: a bare fixtures/ folder (seed data), a traversal, a backslash, a plan claim of code. */
const READ_PATHS = ['fixtures/data.json', 'app/fixtures/seed.json', 'src/fixtures/index.json', 'fixtures/../impl2.txt', 'tests/fixtures/./a.json', 'tests/fixtures\\a.json', 'tests/fixtures/claimed.json'];

test('AC-6: the read-set of REVIEW_PLAN and REVIEW_RULES leaves out allowlisted test data only; tests, security, data, QA and VERIFY read it; in doubt a file is read', () => {
  const d = newRepo();
  mkdirSync(`${d}/${RUN}`, { recursive: true });
  writeFileSync(`${d}/${RUN}/PLAN.md`, '---\nscope:\n  - path: tests/fixtures/claimed.json\n    criteria: [AC-1]\n    kind: code\n---\n# Plan\n');
  const ctx = ctxOf(d);
  for (const p of DATA) {
    assert.equal(fixtureDataPath(ctx, p), true, `${p} is test data`);
    for (const g of ['REVIEW_PLAN', 'REVIEW_RULES']) assert.equal(reads(d, g, p), false, `${g} must not read ${p}`);
    for (const g of ['REVIEW_TESTS', 'SECURITY', 'REVIEW_DATA', 'QA', 'VERIFY', 'SECRETS']) assert.equal(reads(d, g, p), true, `${g} must read ${p}`);
  }
  const read = [...READ_PATHS, ...READ_NAMES.flatMap((n) => [`__snapshots__/${n}`, `testdata/${n}`, `fixtures/${n}`, `src/fixtures/${n}`])];
  for (const p of read) {
    if (p !== 'tests/fixtures/claimed.json') assert.equal(fixtureDataPath(ctx, p), false, `${p} must not be test data`);
    for (const g of ['REVIEW_PLAN', 'REVIEW_RULES']) assert.equal(reads(d, g, p), true, `${g} must read ${p}`);
  }
});

/** The template of a CRITICAL run at IMPLEMENTED with every gate passed, whose patch holds a product file, a test and FIX; built once per code (in `before`, outside the per-test budget). */
let passedTemplate = '';
before(() => {
  passedTemplate = cached(`rw379-${codeKey()}`, (work) => {
    const d = scaffold({ cls: 'CRITICAL', scopeNamed: FIX });
    worker2(d, 'RED', 'fail', FIX, '{"key": "value"}');
    worker2(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
    worker2(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
    must(d, ['handoff', 'LC', 'IMPLEMENTED']);
    passAll(d);
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  });
});
/** The `gate.<G>` values of one `agent.sh pipeline` call. @param {string} d */
function statuses(d) {
  const out = A(d, ['pipeline', 'LC']).out;
  return Object.fromEntries([...out.matchAll(/^gate\.([A-Z_]+)=(\S*)$/gm)].map((m) => [m[1], m[2]]));
}

test('AC-6: a fix round of a test and a fixture keeps REVIEW_PLAN and REVIEW_RULES and re-runs REVIEW_TESTS, SECRETS and SECURITY; a later product change re-runs plan and rules review', () => {
  const d = copyOf(passedTemplate);
  rec(d, 'REVIEW_TESTS', 'FAIL', [NOTES]); must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  worker2(d, 'FIX', 'pass', FIX, '{"key": ""}');
  worker2(d, 'FIX', 'pass', 'impl_test.txt', 'test: a missing key is nil');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  let s = statuses(d);
  for (const g of ['REVIEW_PLAN', 'REVIEW_RULES']) assert.equal(s[g], 'pass', `${g} must survive a tests-and-fixtures fix round`);
  for (const g of ['REVIEW_TESTS', 'SECRETS', 'SECURITY', 'VERIFY']) assert.notEqual(s[g], 'pass', `${g} must run again`);
  rec(d, 'REVIEW_TESTS', 'FAIL', [NOTES]); must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  worker2(d, 'FIX', 'pass', 'impl.txt', 'impl: a missing key is nil');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  s = statuses(d);
  for (const g of ['REVIEW_PLAN', 'REVIEW_RULES', 'SECURITY']) assert.notEqual(s[g], 'pass', `${g} must run after a product change`);
});

// ---- AC-9 --------------------------------------------------------------------------------------------------------------------

test('AC-9: the proof-review size check names the A364 test and fixture globs and .agents/ as not counted, and the thresholds and BLOCKED_REASON count only the rest', () => {
  const md = readFileSync(new URL('../../skills/proof-review/references/TARGET.md', import.meta.url), 'utf8');
  const sec = md.slice(md.indexOf('## 4. Size check'), md.indexOf('## 5. Risk order'));
  const rule = sec.slice(sec.indexOf('**Not counted for the size decision, still reviewed**'), sec.indexOf('If the counted changed lines exceed'));
  assert.ok(rule.length > 0, 'the not-counted rule stands before the thresholds');
  const tst = rule.slice(rule.indexOf('a **test file**'), rule.indexOf('a **fixture'));
  for (const g of TEST_PATH_GLOBS.split(' ')) assert.ok(tst.includes(`\`${g}\``), `test glob ${g} is named`);
  const fixture = rule.slice(rule.indexOf('a **fixture'), rule.indexOf('a **run file**'));
  for (const g of new Set(FIXTURE_GLOBS.split(' ').map((x) => x.replace(/^\*\*\//, '').replace(/\*\*$/, '')))) assert.ok(fixture.includes(`\`${g}\``), `fixture folder ${g} is named`);
  assert.match(rule, /under `\.agents\/`/);
  assert.match(rule, /stay in the review/);
  assert.match(sec, /If the counted changed lines exceed \*\*800\*\* or the counted changed files exceed \*\*30\*\*/);
  const skill = readFileSync(new URL('../../skills/proof-review/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /BLOCKED_REASON: size decision needed: <n files, m lines> counted; <k files, j lines> of tests, fixtures and run files not counted;/, 'SKILL.md states the same reason format');
});

// ---- AC-11 -------------------------------------------------------------------------------------------------------------------

const UI = '## UI\n\nthe page shows the stored value\nvisual_writes: none, the page sends no writes\n';
const UI_NONE = `${UI}visual_proof: none\n`;

test('AC-11: planVisualProofNone reads exactly one visual_proof line of ## UI whose value is none', () => {
  assert.equal(planVisualProofNone(`# Plan\n${UI_NONE}`), true);
  assert.equal(planVisualProofNone(`# Plan\n${UI}- \`visual_proof: NONE\`\n`), true);
  for (const p of [`# Plan\n${UI}`, `# Plan\n${UI}visual_proof: AC-1\n`, `# Plan\n${UI_NONE}visual_proof: none\n`, '# Plan\nvisual_proof: none\n## UI\nx\n', null]) assert.equal(planVisualProofNone(p), false, JSON.stringify(p));
});

test('AC-11: with visual_proof none a markup-only diff needs no visual focus; style, class lists, CSS-in-JS, assets and layout keep it; another plan keeps it', () => {
  const d = project({ cls: 'STANDARD', scopeNamed: 'src/page.html', planExtra: UI_NONE });
  const plan = `${d}/${RUN}/PLAN.md`;
  const plan0 = readFileSync(plan, 'utf8');
  /** Write FILES (path: text), ask for the focuses in process, then put the tree back. @param {Record<string, string>} files */
  const visual = (files) => {
    for (const [f, t] of Object.entries(files)) { mkdirSync(path.dirname(`${d}/${f}`), { recursive: true }); writeFileSync(`${d}/${f}`, t); }
    try { return riskFocusesOf(ctxOf(d), `${d}/${RUN}`).includes('visual'); } finally { for (const f of Object.keys(files)) if (f === 'src/page.html') writeFileSync(`${d}/${f}`, ''); else rmSync(`${d}/${f}`, { force: true }); }
  };
  assert.equal(visual({ 'src/page.html': '<p>the stored value</p>\n' }), false, 'a markup-only change with visual_proof none must not need the visual check');
  /** @type {Array<[string, Record<string, string>]>} */
  const touching = [
    ['class attribute', { 'src/page.html': '<p class="note">x</p>\n' }],
    ['style block', { 'src/page.html': '<style>p { color: red; }</style>\n' }],
    ['stylesheet', { 'src/page.html': '<p>x</p>\n', 'src/page.css': 'p { margin: 0; }\n' }],
    ['layout attribute', { 'src/page.html': '<main data-layout="grid"><p>x</p></main>\n' }],
    ['clsx, cva, twMerge', { 'src/components/A.tsx': 'const a = clsx("a");\n', 'src/components/B.tsx': 'const b = cva("b");\n', 'src/components/C.tsx': 'const c = twMerge("c");\n' }],
    ['svg asset', { 'src/page.html': '<p>x</p>\n', 'public/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>\n' }],
    ['png asset', { 'src/page.html': '<p>x</p>\n', 'public/hero.png': '\x89PNG\r\n' }],
  ];
  for (const [what, files] of touching) assert.equal(visual(files), true, `${what} must keep the visual check`);
  for (const extra of [`${UI}visual_proof: AC-1\n`, UI, `${UI_NONE}visual_proof: none\n`]) {
    writeFileSync(plan, plan0.replace(UI_NONE, extra));
    assert.equal(riskFocusesOf(ctxOf(d), `${d}/${RUN}`).includes('visual'), true, `plan ${JSON.stringify(extra)} must keep the visual check`);
  }
  writeFileSync(plan, plan0);
  // the base already holds style and the diff changes a line away from it (more than the 3 context lines of the hunk): the whole file decides
  /** @type {Record<string, [string, string]>} */
  const based = {
    'src/page.html': ['<style>\np { color: red; }\n</style>\n\n\n\n\n<p>x</p>\n', '<style>\np { color: red; }\n</style>\n\n\n\n\n<p>y</p>\n'],
    'src/components/Card.jsx': ['const Card = styled.div`\n  padding: 0;\n\n\n\n\n\n  margin: 1px;\n`;\n', 'const Card = styled.div`\n  padding: 0;\n\n\n\n\n\n  margin: 2px;\n`;\n'],
    'src/components/Box.tsx': ['export const Box = () => <div style={{\n  padding: 0,\n\n\n\n\n  margin: 1,\n}}>x</div>;\n', 'export const Box = () => <div style={{\n  padding: 0,\n\n\n\n\n  margin: 2,\n}}>x</div>;\n'],
    'src/components/Btn.tsx': ['export const Btn = () => <button className={cn(\n  "px-2",\n\n\n\n\n  "py-1",\n)}>x</button>;\n', 'export const Btn = () => <button className={cn(\n  "px-2",\n\n\n\n\n  "py-2",\n)}>x</button>;\n'],
  };
  /** Commit the tree and make its HEAD the run's base. */
  const rebase = () => {
    commitAll(d, 'new base');
    const runYaml = `${d}/${RUN}/RUN.yaml`;
    writeFileSync(runYaml, readFileSync(runYaml, 'utf8').replace(/^ {2}base_sha: .*$/m, `  base_sha: ${git(d, ['rev-parse', 'HEAD'])}`));
  };
  for (const [f, [b0]] of Object.entries(based)) { mkdirSync(path.dirname(`${d}/${f}`), { recursive: true }); writeFileSync(`${d}/${f}`, b0); }
  rebase();
  for (const [f, [b0, b1]] of Object.entries(based)) {
    writeFileSync(`${d}/${f}`, b1);
    assert.equal(riskFocusesOf(ctxOf(d), `${d}/${RUN}`).includes('visual'), true, `${f}: a change inside a styled region keeps the check`);
    writeFileSync(`${d}/${f}`, b0);
  }
  writeFileSync(`${d}/src/page.html`, '<p>x</p>\n');
  rebase();
  writeFileSync(`${d}/src/page.html`, '<p>y</p>\n');
  assert.equal(riskFocusesOf(ctxOf(d), `${d}/${RUN}`).includes('visual'), false, 'fixture: a markup-only change against a committed base still needs no visual check');
});

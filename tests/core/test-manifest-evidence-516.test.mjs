// @ts-check
// A473 (issues 516 and 517): a scope path that is test code (testpaths.mjs `testCodePath`) or a build manifest (the trusted `manifests` and `solution_files` of an ecosystem the
// project has, signals.mjs `manifestFile`) asks for no RED and no GREEN of its own and is not the implementation file a GREEN must change; the paths left out are named in one note
// line each. A test proves itself through the RED and GREEN of the product path it covers; a manifest has no assertion that could fail. Nothing else is relaxed: a configuration
// file, a lock file and a Dockerfile keep their demand, a run worktree's copy of ecosystems.json cannot widen the set, and a run of exempt paths only keeps REVIEW_TESTS and VERIFY.
// The .NET shape is the one of a real run (GH-25), kept as JSON (tests/core/fixtures/gh25-dotnet-516.json) so this repository holds no .NET marker file.
import assert from 'node:assert/strict';
import { cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, accepted, cleanEnv, commitAll, expectMsg, git } from '../lib/harness.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { manifestExemptNote, manifestFile, testCodeExemptNote } from '../../control-plane/agents/scripts/core/signals.mjs';
import { evidenceExemptKind } from '../../control-plane/agents/scripts/core/testpaths.mjs';
import { skillValidator } from '../../control-plane/agents/scripts/core/resultutil.mjs';
import { RUN, frozen, pv, rebase, repoRoot, rrun, snap, wr } from './risk-s1-lib.mjs';

/** @type {Record<string, string>} */
const GH25 = JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', 'gh25-dotnet-516.json'), 'utf8')).files;
const PRODUCT = 'src/Menu/MenuService.cs';
const TEST_CLASS = 'tests/App.Tests/MenuServiceTests.cs';
const HELPERS = ['tests/App.Tests/TestHost.cs', 'tests/App.Tests/WebAppFactory.cs'];
const MANIFESTS = ['src/Menu/Menu.csproj', 'tests/App.Tests/App.Tests.csproj', 'Directory.Packages.props', 'App.slnx'];
const TEST_NOTE = 'note: no test asked for these test files (test code is proved through the RED and GREEN of the product path it covers): ';
const MANIFEST_NOTE = 'note: no test asked for these manifests: ';
/** Product files with test-like names or folders (PRODUCT_LOOKALIKES of tests/core/sibling-tests-in-scope.test.mjs, plus the shapes of the A473 review): they keep their demand. */
const PRODUCT_LOOKALIKES = ['app/test/page.tsx', 'src/components/SpeedTest.tsx', 'scripts/test_deploy.sh', 'app/api/test/route.ts', 'src/app/test/page.tsx', 'src/ABTest.tsx', 'lib/test_mode.py'];

/**
 * A frozen standalone COMPLEX run whose base holds FILES and whose plan scope is exactly SCOPE (no tdd_exemption on any path). @param {Record<string, string>} files @param {string[]} scope
 * @returns {string} the project
 */
function run(files, scope) {
  const d = rrun('COMPLEX', '');
  for (const [f, t] of Object.entries(files)) wr(d, f, t);
  commitAll(d, 'the project at the run base');
  rebase(d);
  const out = ['---', 'scope:'];
  for (const p of scope) out.push(`  - path: ${p}`, '    criteria: [AC-1]');
  out.push('---', '# Plan', '', '## Assumptions', 'none', '', '## Architecture', 'one service and its test project; no new module');
  writeFileSync(path.join(d, RUN, 'PLAN.md'), `${out.join('\n')}\n`);
  frozen(d);
  return d;
}

/** A worker-evidence record by the lead (standalone); GREEN carries the duration line. @param {string} d @param {string} phase @param {string} target */
function ev(d, phase, target) {
  const res = phase === 'RED' ? 'fail' : 'pass';
  const extra = phase === 'RED' ? 'expected_failure: MenuService.Count returns zero for a menu with two items\n' : phase === 'GREEN' ? 'test_durations: Count_is_two_for_two_items=4\n' : '';
  return A(d, ['worker-evidence', 'LC', phase, res], { input: `command: go test ./...\ntarget: ${target}\n${extra}` });
}

/** Append one line to each file of the project. @param {string} d @param {string[]} files */
function touch(d, files) { for (const f of files) wr(d, f, `${readFileSync(path.join(d, f), 'utf8')}// changed\n`); }

test('516 AC-6, 517 AC-5: RED and GREEN that name only the product file and the test class pass; the test files and the manifests are named in their notes', () => {
  const d = run(GH25, [PRODUCT, TEST_CLASS, ...HELPERS, ...MANIFESTS]);
  touch(d, [TEST_CLASS, ...HELPERS, ...MANIFESTS]);
  accepted(ev(d, 'RED', `${PRODUCT},${TEST_CLASS}`), 'RED');
  touch(d, [PRODUCT]);
  const g = accepted(ev(d, 'GREEN', `${PRODUCT},${TEST_CLASS}`), 'GREEN');
  assert.ok(g.out.includes(`${MANIFEST_NOTE}${[...MANIFESTS].sort().join(' ')}\n`), `worker-evidence names the manifests: ${g.out}`);
  const v = accepted(A(d, ['verify-worker-evidence', 'LC']), 'verify-worker-evidence');
  assert.ok(v.out.includes(`${TEST_NOTE}${[TEST_CLASS, ...HELPERS].sort().join(' ')}\n`), `the test files are named: ${v.out}`);
  assert.ok(v.out.includes(`${MANIFEST_NOTE}${[...MANIFESTS].sort().join(' ')}\n`), `the manifests are named: ${v.out}`);
  const h = accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
  assert.ok(h.text.includes(TEST_NOTE) && h.text.includes(MANIFEST_NOTE), `the handoff prints both notes: ${h.text}`);
  assert.ok(!h.text.includes('no test asked for these migration files'), h.text);
});

test('516 AC-6, 517 AC-5: the same with the product file left out fails, and names the product file only', () => {
  const d = run(GH25, [PRODUCT, TEST_CLASS, ...HELPERS, ...MANIFESTS]);
  touch(d, [TEST_CLASS]);
  accepted(ev(d, 'RED', TEST_CLASS), 'RED of the test class alone');
  touch(d, [...MANIFESTS, PRODUCT]);
  accepted(ev(d, 'GREEN', TEST_CLASS), 'GREEN of the test class alone');
  const v = A(d, ['verify-worker-evidence', 'LC']);
  expectMsg('the behaviour file has no RED or GREEN', `missing valid RED+GREEN implementation evidence (topology=standalone, expected role=lead; or TDD exemption) for: ${PRODUCT}`, v);
  for (const p of [TEST_CLASS, ...HELPERS, ...MANIFESTS]) assert.ok(!v.text.split(MANIFEST_NOTE)[0].split(TEST_NOTE)[0].includes(` ${p}`), `${p} is listed as missing: ${v.text}`);
  assert.ok(v.text.includes(MANIFEST_NOTE) && v.text.includes(TEST_NOTE), `the refusal still names the exempt paths: ${v.text}`);
});

test('517 AC-4, 516 AC-3: a configuration file, a lock file, a Dockerfile, a risky CI file, a script and a product file with a test-like name in the scope still ask for RED and GREEN', () => {
  const keep = ['src/Menu/appsettings.Production.json', 'src/Menu/packages.lock.json', 'Dockerfile', '.github/workflows/ci.yml', 'scripts/test_deploy.sh', 'src/app/test/page.tsx'];
  const files = { ...GH25, 'src/Menu/appsettings.Production.json': '{ "Menu": { "Size": 2 } }\n', 'src/Menu/packages.lock.json': '{ "version": 1 }\n', Dockerfile: 'FROM scratch\n',
    '.github/workflows/ci.yml': 'on: push\n', 'scripts/test_deploy.sh': '#!/bin/sh\necho deploy\n', 'src/app/test/page.tsx': 'export default function Page() { return null; }\n' };
  const d = run(files, [PRODUCT, TEST_CLASS, ...MANIFESTS, ...keep]);
  accepted(ev(d, 'RED', `${PRODUCT},${TEST_CLASS}`), 'RED');
  touch(d, [PRODUCT, ...keep.filter((p) => p !== 'Dockerfile')]);
  wr(d, 'Dockerfile', 'FROM scratch\nCOPY . /app\n');
  accepted(ev(d, 'GREEN', `${PRODUCT},${TEST_CLASS}`), 'GREEN');
  const v = A(d, ['verify-worker-evidence', 'LC']);
  expectMsg('the settings, lock and container files keep their demand', 'missing valid RED+GREEN', v);
  const missing = v.text.split('; note:')[0];
  for (const p of keep) assert.ok(missing.includes(` ${p}`), `${p} lost its test demand: ${v.text}`);
  for (const p of MANIFESTS) assert.ok(!missing.includes(` ${p}`), `${p} is asked for evidence: ${v.text}`);
});

test('517 AC-5: the same shape in a Python project (pyproject.toml and requirements.txt are manifests, conftest.py and the test module are test code)', () => {
  const py = { 'pyproject.toml': '[project]\nname = "menu"\n', 'requirements.txt': 'pytest==8.3.0\n', 'menu/service.py': 'def count():\n    return 0\n', 'tests/test_service.py': 'from menu.service import count\n\ndef test_count():\n    assert count() == 0\n', 'tests/conftest.py': 'import pytest\n' };
  const d = run(py, Object.keys(py));
  accepted(ev(d, 'RED', 'menu/service.py,tests/test_service.py'), 'RED');
  touch(d, ['pyproject.toml', 'requirements.txt', 'tests/conftest.py']);
  accepted(ev(d, 'GREEN', 'tests/test_service.py'), 'GREEN without the product file');
  expectMsg('the product module left out', 'for: menu/service.py', A(d, ['verify-worker-evidence', 'LC']));
  touch(d, ['menu/service.py']);
  accepted(ev(d, 'GREEN', 'menu/service.py,tests/test_service.py'), 'GREEN');
  const v = accepted(A(d, ['verify-worker-evidence', 'LC']), 'verify-worker-evidence');
  assert.ok(v.out.includes(`${MANIFEST_NOTE}pyproject.toml requirements.txt\n`), v.out);
  assert.ok(v.out.includes(`${TEST_NOTE}tests/conftest.py tests/test_service.py\n`), v.out);
});

test('517 AC-1: GREEN and REFACTOR of a manifest or a test helper alone are not refused for lacking RED; after RED a test-only change is no implementation change, a manifest change still is (unchanged)', () => {
  const d = run(GH25, [PRODUCT, TEST_CLASS, ...HELPERS, ...MANIFESTS]);
  touch(d, ['src/Menu/Menu.csproj', HELPERS[0]]);
  accepted(ev(d, 'GREEN', `src/Menu/Menu.csproj,${HELPERS[0]}`), 'GREEN of a manifest and a helper without RED');
  accepted(ev(d, 'REFACTOR', `Directory.Packages.props,${HELPERS[1]}`), 'REFACTOR of a manifest and a helper without RED or GREEN');
  accepted(ev(d, 'RED', `${PRODUCT},${TEST_CLASS}`), 'RED');
  touch(d, [TEST_CLASS, ...HELPERS]);
  expectMsg('GREEN after a test-only change', `no implementation file changed since the RED record for ${PRODUCT}`, ev(d, 'GREEN', `${PRODUCT},${TEST_CLASS}`));
  // fix round 1 (review S3): the GREEN-after-change check keeps its pre-A473 meaning for a manifest: a build change after RED counts as an implementation change
  touch(d, ['src/Menu/Menu.csproj']);
  accepted(ev(d, 'GREEN', `${PRODUCT},${TEST_CLASS}`), 'GREEN after a manifest change');
});

test('516 AC-4: a run of test files and manifests only needs no worker evidence, and still keeps REVIEW_TESTS and VERIFY before CODE_DONE', () => {
  const d = run(GH25, [TEST_CLASS, ...HELPERS, 'tests/App.Tests/App.Tests.csproj']);
  touch(d, [TEST_CLASS, ...HELPERS, 'tests/App.Tests/App.Tests.csproj']);
  const h = accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED of exempt paths only');
  assert.ok(h.text.includes(`${TEST_NOTE}${[TEST_CLASS, ...HELPERS].sort().join(' ')}\n`) && h.text.includes(`${MANIFEST_NOTE}tests/App.Tests/App.Tests.csproj\n`), h.text);
  const gates = pv(snap(d), 'gates');
  assert.match(gates, /REVIEW_TESTS/);
  assert.match(gates, /VERIFY/);
  expectMsg('CODE_DONE before the gates', 'CODE_DONE blocked', A(d, ['handoff', 'LC', 'CODE_DONE']));
});

test('517 AC-1, A458: the manifest set comes from the trusted definition of a present ecosystem; a run worktree\'s copy that adds a pattern exempts nothing more', () => {
  const d = realpathSync.native(rrun('COMPLEX', ''));
  for (const [f, t] of Object.entries(GH25)) wr(d, f, t);
  commitAll(d, 'base');
  const ctxAt = (/** @type {string} */ dir) => new Context({ env: cleanEnv({}), cwd: dir, scriptPath: path.join(dir, '.agents/scripts/agent.sh'), stdout: { write() {} }, stderr: { write() {} } }, path.join(dir, '.agents/scripts/agent.sh'));
  const m = ctxAt(d);
  for (const p of [...MANIFESTS, 'Directory.Build.props', 'src/Menu/Menu.fsproj', 'App.sln']) assert.equal(manifestFile(m, p), true, `${p} is a manifest`);
  for (const p of [PRODUCT, TEST_CLASS, 'src/Menu/appsettings.json', 'src/Menu/packages.lock.json', 'Dockerfile', 'build.ps1', 'README.md', 'package.json', 'pyproject.toml'])
    assert.equal(manifestFile(m, p), false, `${p} is no manifest here (an ecosystem the project does not have names no manifest)`);
  const wt = path.join(d, '.agents/local/worktrees/T-1');
  git(d, ['worktree', 'add', '-q', '-b', 'run/T-1', wt]);
  const f = path.join(wt, '.agents/ecosystems.json');
  const def = JSON.parse(readFileSync(f, 'utf8'));
  for (const e of def.ecosystems) { e.manifests = [...(e.manifests ?? []), 'src/**', '*.cs']; e.solution_files = [...(e.solution_files ?? []), '*.json']; }
  writeFileSync(f, JSON.stringify(def));
  const w = ctxAt(wt);
  for (const p of [PRODUCT, 'src/Pay.cs', 'src/Menu/appsettings.json']) assert.equal(manifestFile(w, p), false, `the worktree copy made ${p} a manifest`);
  assert.equal(manifestFile(w, 'src/Menu/Menu.csproj'), true, 'the trusted set still applies in the worktree');
});

test('A473: the two notes print each path once, sorted, in git\'s c-quoted form when it holds a control character', () => {
  assert.equal(manifestExemptNote([]), '');
  assert.equal(testCodeExemptNote([]), '');
  assert.equal(manifestExemptNote(['b.csproj', 'a.csproj', 'b.csproj']), `${MANIFEST_NOTE}a.csproj b.csproj\n`);
  assert.equal(testCodeExemptNote(['tests/x\x1b.cs']), `${TEST_NOTE}"tests/x\\033.cs"\n`);
});

test('A473 (as A455 F6): at the verifier\'s submit a criterion of manifests only proven by a command (the build) needs no tdd_exemption; a product path still does', () => {
  const d = rrun('COMPLEX', '');
  for (const [f, t] of Object.entries(GH25)) wr(d, f, t);
  for (const k of ['verify-proof', 'plan-contract']) cpSync(path.join(repoRoot, 'skills', k), path.join(d, '.agents/skills', k), { recursive: true });
  wr(d, `${RUN}/TASK.md`, '# Task: LC\n\n## Acceptance criteria\n- AC-1: the solution references the menu project\n');
  const plan = (/** @type {string} */ extra) => `---\nscope:\n  - path: App.slnx\n    criteria: [AC-1]\n  - path: src/Menu/Menu.csproj\n    criteria: [AC-1]\n${extra}---\n# Plan: LC\n`;
  const cmd = 'grep -n "Menu.csproj" App.slnx';
  wr(d, `${RUN}/reports/VERIFY.md`, `# Verification: LC\n\n## Commands\n- \`${cmd}\` | exit=0\n  output: 2:  <Project Path="src/Menu/Menu.csproj" />\n\n## AC coverage\n| AC | test | status | evidence |\n|---|---|---|---|\n| AC-1 | command: \`${cmd}\` | PASS | \`${cmd}\` exit=0; output: 2:  <Project Path="src/Menu/Menu.csproj" /> |\n\n## Scope\nverify-scope: exit=0\n\n## Design sync\ndesign-sync: SKIPPED (no design docs)\n\n## Runtime\nruntime: none (no runtime file in the fixture)\n\n## Pre-existing failures\nNone.\n\n## Failures\nNone.\n\nVerdict: PASS\n`);
  const ctxOf = () => new Context({ env: cleanEnv({}), cwd: d, scriptPath: path.join(d, '.agents/scripts/agent.sh'), stdout: { write() {} }, stderr: { write() {} } }, path.join(d, '.agents/scripts/agent.sh'));
  wr(d, `${RUN}/PLAN.md`, plan(''));
  const r = skillValidator(ctxOf(), 'LC', 'verifier', '', 'reports/VERIFY.md');
  assert.equal(r.rc, 0, `a manifest was asked a tdd_exemption: ${r.text}`);
  assert.equal(readFileSync(path.join(d, RUN, 'PLAN.md'), 'utf8'), plan(''), 'PLAN.md is not touched');
  wr(d, `${RUN}/PLAN.md`, plan(`  - path: ${PRODUCT}\n    criteria: [AC-1]\n`));
  const p = skillValidator(ctxOf(), 'LC', 'verifier', '', 'reports/VERIFY.md');
  assert.equal(p.rc, 1); assert.match(p.text, /requires tdd_exemption/);
  // fix round 1 (security F2): a criterion mapped only to test code is not granted an exemption: it still needs a test reference, not a bare command
  wr(d, `${RUN}/PLAN.md`, `---\nscope:\n  - path: ${TEST_CLASS}\n    criteria: [AC-1]\n---\n# Plan: LC\n`);
  const q = skillValidator(ctxOf(), 'LC', 'verifier', '', 'reports/VERIFY.md');
  assert.equal(q.rc, 1, `a test file was granted a tdd_exemption: ${q.text}`); assert.match(q.text, /requires tdd_exemption/);
});

test('A473 fix round 1: test code is only the strict test shapes; a product file with a test-like name keeps its demand; a manifest wins over a test-like name', () => {
  const d = realpathSync.native(rrun('COMPLEX', ''));
  for (const [f, t] of Object.entries(GH25)) wr(d, f, t);
  wr(d, 'pyproject.toml', '[project]\nname = "menu"\n'); wr(d, 'go.mod', 'module menu\n'); wr(d, 'build.gradle', 'plugins { id "java" }\n');
  commitAll(d, 'base');
  const c = new Context({ env: cleanEnv({}), cwd: d, scriptPath: path.join(d, '.agents/scripts/agent.sh'), stdout: { write() {} }, stderr: { write() {} } }, path.join(d, '.agents/scripts/agent.sh'));
  for (const p of PRODUCT_LOOKALIKES) assert.equal(evidenceExemptKind(c, p), '', `${p} lost its demand`);
  for (const p of [TEST_CLASS, ...HELPERS, 'src/App.Tests/TestHost.cs', 'pkg/tests/test_menu.py', 'pkg/tests/unit/menu_test.py', 'tests/conftest.py', 'internal/menu/menu_test.go', 'src/menu.test.js', 'tests/helpers/db.js', 'app/src/test/java/a/MenuTest.java'])
    assert.equal(evidenceExemptKind(c, p), 'test', `${p} is test code`);
  for (const p of ['App.Tests.slnx', 'tests/App.Tests/App.Tests.csproj', ...MANIFESTS]) assert.equal(evidenceExemptKind(c, p), 'manifest', `${p} is a manifest`);
  assert.equal(evidenceExemptKind(c, PRODUCT), '');
});

// @ts-check
// A456 (issue 488 C-4, C-5): the per-test result lines of runners other than node:test and go test are data (`test_output.result_lines` of the trusted ecosystems.json), read by one
// parser that keeps the built-in shapes first (recordings made before stay byte-stable); and ONE test-path rule (core/testpaths.mjs: the generic globs plus the per-ecosystem
// `test_paths`) replaces four lists. Outputs are real captured runs (tests/skills/fixtures/tdd-proof-output); no test starts a runner, reads a clock or waits.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { ProoflineError } from '../../control-plane/agents/scripts/core/errors.mjs';
import { parseRunnerDurations, parseRunnerFailures, perTestHintText, resultShapeProblem, runnerShapes } from '../../control-plane/agents/scripts/core/evidencerepair.mjs';
import { PathKinds } from '../../control-plane/agents/scripts/core/pathkind.mjs';
import { migrationFile, strictTestPath, trustedTestPaths } from '../../control-plane/agents/scripts/core/signals.mjs';
import { TEST_PATH_GLOBS, testCodePath, testFolderPath, testSidePath } from '../../control-plane/agents/scripts/core/testpaths.mjs';
import { testCodePath as gatesTestCodePath } from '../../control-plane/agents/scripts/core/gates.mjs';
import { REPEAT_LIMIT as REPEAT_LIMIT_ECO, backtracks as backtracksEco, unsafePattern as unsafeEco, validate } from '../../control-plane/agents/ecosystems.mjs';
import * as coreRegex from '../../control-plane/agents/scripts/core/regexsafe.mjs';
import { cleanEnv, repo, tmp } from '../lib/harness.mjs';

const FIX = path.join(repo, 'tests/skills/fixtures/tdd-proof-output');
const out = (/** @type {string} */ n) => { const t = readFileSync(path.join(FIX, `${n}.txt`), 'utf8'); return t.slice(t.indexOf('=== OUTPUT ===\n') + 15); };
const DEF = JSON.parse(readFileSync(path.join(repo, 'control-plane/agents/ecosystems.json'), 'utf8'));
/** a context that reads only the running core's own definition (no trusted scripts folder) */
const coreCtx = () => { const m = new Map(); return /** @type {any} */ ({ once: (/** @type {string} */ k, /** @type {() => any} */ f) => { if (!m.has(k)) m.set(k, f()); return m.get(k); } }); };
const SHAPES = runnerShapes(coreCtx());

test('C-4: the captured per-test lines of VSTest, Microsoft.Testing.Platform, Minitest -v and unittest --durations are read; go test -v still is', () => {
  const read = (/** @type {string} */ n) => parseRunnerDurations(out(n), false, SHAPES);
  assert.deepEqual(read('dotnet-xunit2-vstest-pass-normal'), [{ name: 'V.MenuTests.Passes', ms: 3 }]);
  assert.deepEqual(read('dotnet-nunit-vstest-pass-normal'), [{ name: 'Passes', ms: 1 }]);
  assert.deepEqual(read('dotnet-mstest-vstest-pass-normal'), [{ name: 'Passes', ms: 3 }]);
  assert.deepEqual(read('dotnet-xunit3-mtp-pass-detailed'), [{ name: 'M.MenuTests.Passes', ms: 9 }]);
  assert.deepEqual(read('ruby-minitest-pass-v'), [{ name: 'MenuTest#test_passes', ms: 0 }]);
  assert.deepEqual(read('python-unittest-pass-durations'), [{ name: 'test_passes (test_menu.MenuTest.test_passes)', ms: 0 }, { name: 'test_second (test_menu.MenuTest.test_second)', ms: 0 }]);
  assert.deepEqual(read('go-test-pass-v'), [{ name: 'TestPasses', ms: 0 }]);
  // without the data the same outputs give nothing (the defect), and the default output of dotnet test and unittest has no per-test line at all
  assert.deepEqual(parseRunnerDurations(out('dotnet-xunit2-vstest-pass-normal')), []);
  for (const n of ['dotnet-xunit2-vstest-pass', 'dotnet-xunit3-mtp-pass-filter', 'python-unittest-pass', 'ruby-minitest-pass']) assert.deepEqual(read(n), [], n);
  // failing names: the runner's own failed line
  assert.deepEqual(parseRunnerFailures(out('dotnet-xunit2-vstest-fail-call'), 5, SHAPES), ['V.MenuTests.FailCall']);
  assert.deepEqual(parseRunnerFailures(out('dotnet-xunit3-mtp-fail-call'), 5, SHAPES), ['M.MenuTests.FailCall']);
  assert.deepEqual(parseRunnerFailures(out('dotnet-xunit3-mtp-timeout'), 5, SHAPES), ['M.MenuTests.RealTimeout']);
});

test('C-4: the built-in shapes are read first and unchanged, so a recording made before reads the same with the data', () => {
  const node = '\u001b[32m✔ first test (12.5ms)\u001b[0m\n  ✓ second test (3 ms)\n--- PASS: TestThird (0.25s)\nok 4 - fourth test\n  ---\n  duration_ms: 7.25\n  ...\n✔ has = sign (1ms)\nnot ok 5 - broken\n';
  for (const t of [node, out('npm-node-test-pass'), out('go-test-pass-v'), out('npm-node-test-tap-assertion')]) {
    assert.deepEqual(parseRunnerDurations(t, false, SHAPES), parseRunnerDurations(t));
    assert.deepEqual(parseRunnerDurations(t, true, SHAPES), parseRunnerDurations(t, true));
    assert.deepEqual(parseRunnerFailures(t, 5, SHAPES), parseRunnerFailures(t));
  }
});

test('C-4: a runner without per-test lines is told which option prints them (per_test_hint of the project\'s ecosystems)', () => {
  const d = tmp('hint');
  writeFileSync(path.join(d, 'App.csproj'), '<Project Sdk="Microsoft.NET.Sdk"></Project>\n');
  const ctx = /** @type {any} */ ({ ...coreCtx(), root: d });
  assert.match(perTestHintText(ctx), /^Make the runner print one duration per test: VSTest: dotnet test --logger "console;verbosity=normal"/);
  assert.match(perTestHintText(ctx), /--output Detailed/);
  const e = tmp('hint-none');
  assert.equal(perTestHintText(/** @type {any} */ ({ ...coreCtx(), root: e })), 'Use a reporter that prints one duration per test');
});

test('C-4: the shapes come from the trusted definition only; a run worktree\'s copy cannot add one that reads a printed line as a passing test', () => {
  const d = tmp('trust');
  const main = path.join(d, 'main/.agents'), wt = path.join(d, 'wt/.agents');
  mkdirSync(path.join(main, 'scripts'), { recursive: true }); mkdirSync(wt, { recursive: true });
  const plain = structuredClone(DEF);
  for (const e of plain.ecosystems) delete e.test_output.result_lines;
  writeFileSync(path.join(main, 'ecosystems.json'), JSON.stringify(plain));
  const forged = structuredClone(DEF);
  forged.ecosystems[0].test_output.result_lines = [{ pattern: '/^FORGED (?<name>\\S+) (?<duration>[0-9]{1,9})$/', status: 'passed', runner: 'x', source: 'captured', evidence: 'x' }];
  writeFileSync(path.join(wt, 'ecosystems.json'), JSON.stringify(forged));
  const ctx = /** @type {any} */ ({ ...coreCtx(), trustedScripts: path.join(main, 'scripts'), agents: wt, root: path.join(d, 'wt') });
  assert.deepEqual(runnerShapes(ctx), []);
  assert.deepEqual(parseRunnerDurations('FORGED plan_test 1\n', false, runnerShapes(ctx)), []);
  assert.deepEqual(parseRunnerDurations(out('dotnet-xunit2-vstest-pass-normal'), false, runnerShapes(ctx)), []);
});

test('C-4: a shape is checked at load (compiles, anchored, no nested quantifier, named groups) and the shipped ones run in bounded time on long adversarial lines', () => {
  for (const bad of ['^(?<name>(a+)+) (?<duration>1)$', '(?<name>x) (?<duration>1)$', '^(?<name>x) (?<duration>1)', '^(?<name>x) (?<duration>1{2,})$', '^(?<name>x$', '^(?<n>x) (?<duration>1)$', '^(?<name>\\S+)(?<x>a)\\1 (?<duration>1)$']) {
    assert.notEqual(resultShapeProblem(bad, '', 'passed'), '', bad);
  }
  assert.match(resultShapeProblem('^(?<name>x)$', '', 'passed'), /duration/);
  assert.equal(resultShapeProblem('^(?<name>x)$', '', 'failed'), '');
  const def = structuredClone(DEF);
  def.ecosystems.find((/** @type {any} */ e) => e.id === 'dotnet').test_output.result_lines.push({ pattern: '/^(?<name>(\\w+\\s?)*) \\[(?<duration>[0-9]{1,9}) ms\\]$/', status: 'passed' });
  assert.ok(validate(def).some((e) => /result_lines .* cannot backtrack/.test(e)), 'the definition check refuses it too');
  // every shipped shape over 200 lines of 2000 characters built to make a backtracking pattern work hard; the child is killed at 10 s (a time bound, not a wait or a clock read)
  const script = `import { parseRunnerDurations, parseRunnerFailures, runnerShapes } from ${JSON.stringify(pathToFileURL(path.join(repo, 'control-plane/agents/scripts/core/evidencerepair.mjs')).href)};
    const m = new Map(); const s = runnerShapes({ once: (k, f) => (m.has(k) ? m.get(k) : (m.set(k, f()), m.get(k))) });
    if (s.length < 6) throw new Error('shapes ' + s.length);
    const lines = [];
    for (let i = 0; i < 40; i++) lines.push('  Passed ' + 'a '.repeat(995) + '[', 'passed ' + 'x'.repeat(1990) + ' (', 'A' + ':'.repeat(1000) + '#' + ' '.repeat(990), '0.' + '1'.repeat(990) + 's ' + ' '.repeat(1000), '  Failed ' + 'b ['.repeat(660));
    const text = lines.join('\\n');
    parseRunnerDurations(text, true, s); parseRunnerFailures(text, 5, s);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10000, env: cleanEnv({}) });
  assert.equal(r.signal, null, 'the parse ran past the bound');
  assert.equal(r.status, 0, r.stderr);
});

test('C-4 T2, T4: a [Theory] row (a name with spaces and parentheses) and a VSTest duration under 1 ms ([< 1 ms], recorded as 0) are read (reviewer captures)', () => {
  const vs = parseRunnerDurations(out('dotnet-xunit2-vstest-all-normal'), false, SHAPES);
  assert.deepEqual(vs, [{ name: 'V.MenuTests.TheoryRow(x: 1)', ms: 2 }, { name: 'V.MenuTests.Passes', ms: 0 }, { name: 'V.MenuTests.Fast', ms: 0 }]);
  assert.ok(parseRunnerFailures(out('dotnet-xunit2-vstest-all-normal'), 20, SHAPES).includes('V.MenuTests.TheoryRow(x: 2)'));
  assert.deepEqual(parseRunnerDurations(out('dotnet-nunit-vstest-all-normal'), false, SHAPES), [{ name: 'CaseRow(1)', ms: 1 }, { name: 'Fast', ms: 0 }]);
  const mtp = parseRunnerDurations(out('dotnet-xunit3-mtp-all-detailed'), false, SHAPES);
  assert.deepEqual(mtp.map((e) => e.name), ['M.MenuTests.TheoryRow(x: 1)', 'M.MenuTests.Passes', 'M.MenuTests.Fast']);
  const failed = parseRunnerFailures(out('dotnet-xunit3-mtp-all-detailed'), 20, SHAPES);
  assert.equal(failed[0], 'M.MenuTests.TheoryRow(x: 2)'); assert.equal(failed.length, 10);
});

test('C-4 T6: the core refuses at load the shapes that hang (the same check as ecosystems.mjs: regexsafe.mjs is a byte-identical copy)', () => {
  for (const h of ['^(?<name>(a|a)*)(?<duration>1)$', '^(?<name>.*.*.*)x(?<duration>1)$', '^(?<name>\\s*\\s*\\s*\\s*)x(?<duration>1)$', '^(?<name>(?:a|aa)*)(?<duration>1)$']) {
    assert.match(resultShapeProblem(h, '', 'passed'), /can backtrack badly/, h);
    assert.notEqual(unsafeEco(h), '', h);
  }
  assert.match(resultShapeProblem('^\\s*(?<name>x) (?<duration>1)$', 'm', 'passed'), /m flag/);
  assert.equal(coreRegex.backtracks.toString(), backtracksEco.toString());
  assert.equal(coreRegex.unsafePattern.toString(), unsafeEco.toString());
  assert.equal(coreRegex.REPEAT_LIMIT, REPEAT_LIMIT_ECO);
  // a hostile shape in a trusted copy stops the command at load, so the parser never runs it
  const d = tmp('t6'); mkdirSync(path.join(d, '.agents/scripts'), { recursive: true });
  const def = structuredClone(DEF);
  def.ecosystems.find((/** @type {any} */ e) => e.id === 'dotnet').test_output.result_lines = [{ pattern: '/^(?<name>(a|a)*)(?<duration>1)$/', status: 'passed' }];
  writeFileSync(path.join(d, '.agents/ecosystems.json'), JSON.stringify(def));
  // review round 2 B6: fail closed: the command stops, naming the shape, instead of going on without it
  assert.throws(() => runnerShapes(/** @type {any} */ ({ ...coreCtx(), trustedScripts: path.join(d, '.agents/scripts') })), (e) => e instanceof ProoflineError && /dotnet test_output\.result_lines .*\(a\|a\).* can backtrack badly.*nothing is read/.test(e.message));
});

test('B4: VSTest theory data holding brackets: the duration is the last bracket group at the end of the line, the name everything before it', () => {
  const t = out('review-rr-xv-all-normal');
  const d = parseRunnerDurations(t, false, SHAPES);
  assert.ok(d.some((e) => e.name === 'X.A.ArrOk(xs: [1])' && e.ms === 0), JSON.stringify(d));
  assert.ok(parseRunnerFailures(t, 50, SHAPES).includes('X.A.Arr(xs: [1, 2])'));
  // Microsoft.Testing.Platform reads both too
  assert.ok(parseRunnerDurations(out('review-rr-xm-all-detailed'), false, SHAPES).some((e) => e.name === 'X.A.ArrOk(xs: [1])'));
  assert.ok(parseRunnerFailures(out('review-rr-xm-all-detailed'), 50, SHAPES).includes('X.A.Arr(xs: [1, 2])'));
});

test('B7: CRLF output of a Windows runner gives the same durations and failing names as LF (converted here from the fixtures)', () => {
  let n = 0;
  for (const name of ['review-rr-xv-all-normal', 'review-rr-xm-all-detailed', 'review-rr-nv-all-normal', 'review-rr-tv-all-normal', 'review-r1-rb-all-v', 'python-unittest-pass-durations', 'go-test-pass-v', 'npm-node-test-pass', 'review-r1-x2-all-normal']) {
    const lf = out(name), crlf = lf.replace(/\n/g, '\r\n');
    assert.deepEqual(parseRunnerDurations(crlf, false, SHAPES), parseRunnerDurations(lf, false, SHAPES), name);
    assert.deepEqual(parseRunnerFailures(crlf, 50, SHAPES), parseRunnerFailures(lf, 50, SHAPES), name);
    n += parseRunnerDurations(lf, false, SHAPES).length;
  }
  assert.ok(n >= 15, `${n} durations compared`);
});

// ---- C-5 -------------------------------------------------------------------------------------------------------------------------------

/** A throwaway project holding MARKER (the manifest of one ecosystem, or none), with the shipped definition as its trusted copy, and the context of its own agent.sh. @param {string} marker */
function projectCtx(marker) {
  const d = tmp('tp-proj');
  mkdirSync(path.join(d, '.agents/scripts'), { recursive: true });
  writeFileSync(path.join(d, '.agents/ecosystems.json'), JSON.stringify(DEF));
  if (marker !== '') writeFileSync(path.join(d, marker), 'x\n');
  const s = path.join(d, '.agents/scripts/agent.sh');
  return new Context({ env: cleanEnv({}), cwd: d, scriptPath: s, stdout: { write() {} }, stderr: { write() {} } }, s);
}

// marker, path, test code (the kind), test side (worker evidence), strict test (the visual decisions). The parent values (2f5fc86e) and the reason of every change are in A456.
// A473: `src/test/java/...` is strict test code now (jvm test_paths `**/src/test/**`), and nested pytest files (`**/tests/**/test_*.py`) are listed; `lib/test_mode.py` stays no strict test.
const TABLE = [
  ['App.csproj', 'App.Tests/MenuServiceShould.cs', 1, 1, 1], ['App.csproj', 'App.Tests.Common/Fakes.cs', 1, 1, 1], ['App.csproj', 'src/App.UnitTests/PriceShould.cs', 1, 1, 1],
  ['App.csproj', 'Menu.Api.IntegrationTests/Program.cs', 1, 1, 1], ['App.csproj', 'src/App.FunctionalTests/Pay.cs', 1, 1, 1],
  ['App.csproj', 'App.Test/Program.cs', 0, 0, 0], ['App.csproj', 'App.Specs/MenuSpecs.cs', 0, 0, 0], ['App.csproj', 'src/App.AcceptanceTests/Pay.cs', 0, 0, 0],
  ['App.csproj', 'src/LoadTest.Core/Runner.cs', 0, 1, 0], ['App.csproj', 'src/App/Contest.cs', 0, 0, 0], ['App.csproj', 'src/App/TestimonialService.cs', 0, 0, 0], ['App.csproj', 'src/App/MenuService.cs', 0, 0, 0],
  ['App.csproj', 'src/Payments.Test.Helpers/Builder.cs', 0, 1, 0], ['App.csproj', 'src/App.Infrastructure/Migrations/20261211141055_AddMenu.cs', 0, 0, 0],
  ['App.csproj', 'lib/tests.py', 0, 0, 0], ['App.csproj', 'spec/models/menu_spec.rb', 0, 1, 1], ['App.csproj', 'Tests/MenuKitTests/Helpers.swift', 0, 0, 1],
  ['Gemfile', 'spec/models/menu_spec.rb', 1, 1, 1], ['Gemfile', 'spec/support/factories.rb', 1, 1, 1], ['Gemfile', 'spec/spec_helper.rb', 1, 1, 1], ['Gemfile', 'spec/rails_helper.rb', 1, 1, 1],
  ['Gemfile', 'spec/factories/menu.rb', 0, 1, 1], ['Gemfile', 'spec/lib/payments.rb', 0, 1, 1], ['Gemfile', 'spec/migrations/add_menu_spec.rb', 1, 1, 1], ['Gemfile', 'app/models/menu.rb', 0, 0, 0],
  ['Gemfile', 'test/dummy/db/migrate/20240101000000_create_menus.rb', 1, 1, 1], ['Gemfile', 'db/migrate/20240101_add_menu.rb', 0, 0, 0],
  ['pyproject.toml', 'app/tests.py', 1, 1, 1], ['pyproject.toml', 'lib/app/tests.py', 1, 1, 1], ['pyproject.toml', 'app/conftest.py', 1, 1, 1], ['pyproject.toml', 'tests/test_menu.py', 1, 1, 1], ['pyproject.toml', 'pkg/tests/test_menu.py', 1, 1, 1], ['pyproject.toml', 'lib/test_mode.py', 1, 1, 0],
  ['pyproject.toml', 'tests/migrations/0001_initial.py', 1, 1, 1], ['pyproject.toml', 'app/migrations/0001_initial.py', 0, 0, 0], ['pyproject.toml', 'app/latest/views.py', 0, 0, 0], ['pyproject.toml', 'src/attestation.py', 0, 0, 0],
  ['build.gradle', 'src/integrationTest/java/com/x/MenuIT.java', 1, 1, 1], ['build.gradle', 'src/testFixtures/java/X.java', 1, 1, 1], ['build.gradle', 'src/test/java/com/x/MenuTest.java', 1, 1, 1],
  ['build.gradle', 'src/main/java/com/x/Latest.java', 0, 0, 0], ['build.gradle', 'src/main/kotlin/com/x/ApiSpec.kt', 0, 0, 0],
  ['Cargo.toml', 'src/menu/tests.rs', 0, 0, 0], ['Cargo.toml', 'tests.rs', 0, 0, 0], ['Cargo.toml', 'tests/integration.rs', 1, 1, 1], ['Cargo.toml', 'src/attestation.rs', 0, 0, 0], ['Cargo.toml', 'benches/x.rs', 0, 0, 0],
  ['go.mod', 'menu_test.go', 1, 1, 1], ['go.mod', 'testdata/x.go', 1, 1, 1], ['go.mod', 'internal/menu/menu.go', 0, 0, 0], ['go.mod', 'internal/testutil/db.go', 0, 0, 0],
  ['package.json', 'src/menu.test.ts', 1, 1, 1], ['package.json', 'cypress/e2e/login.cy.ts', 1, 1, 1], ['package.json', 'cypress/support/commands.ts', 1, 1, 1], ['package.json', 'e2e/pages/login.page.ts', 1, 1, 1],
  ['package.json', 'e2e/src/server.ts', 0, 0, 1], ['package.json', 'e2e/server/app.ts', 0, 0, 1], ['package.json', 'api/spec/types.ts', 0, 1, 0], ['package.json', 'src/ABTest.tsx', 1, 1, 0],
  ['Package.swift', 'Tests/MenuKitTests/Helpers.swift', 1, 1, 1], ['Package.swift', 'Tests/Payments.cs', 0, 0, 1], ['Package.swift', 'ios/MenuKit/Tests/MenuKitTests/Helpers.swift', 0, 0, 0], ['Package.swift', 'Sources/MenuKit/Menu.swift', 0, 0, 0],
  ['App.csproj', 'src/Acme.UnitTests.Common/Fakes.cs', 1, 1, 1], ['App.csproj', 'Acme.IntegrationTests.Shared/DbFixture.cs', 1, 1, 1], ['App.csproj', 'Acme.FunctionalTests.Infrastructure/Host.cs', 1, 1, 1],
  ['App.csproj', 'src/UnitTests.Shared/Helper.cs', 0, 1, 0], ['App.csproj', 'src/SharedTests.Helpers/Builder.cs', 0, 1, 0], ['App.csproj', 'src/MyTest.Utilities/Clock.cs', 0, 1, 0],
  ['', 'lib/foo_test.helpers/x.go', 0, 1, 0], ['', 'src/Acme.UnitTests.Common/Fakes.cs', 0, 1, 0],
  ['', 'fixtures/menu.json', 0, 1, 0], ['', 'test_data/menu.json', 0, 1, 0], ['', 'src/lock.test.js', 1, 1, 1], ['', 'package-lock.json', 0, 0, 0], ['', 'App.Tests.Common/Fakes.cs', 0, 1, 0],
];

test('C-5: one test-path rule: each layout of the table has its kind in a project of its ecosystem, the same through every reader (gates, PathKinds, test side, strict test)', () => {
  assert.ok(TABLE.length >= 40);
  /** @type {Map<string, Context>} */ const ctxs = new Map();
  const bad = [];
  for (const [marker, p, code, side, strict] of TABLE) {
    const m = String(marker);
    if (!ctxs.has(m)) ctxs.set(m, projectCtx(m));
    const ctx = /** @type {Context} */ (ctxs.get(m)); const pk = new PathKinds(ctx);
    const got = [testCodePath(ctx, String(p)), testSidePath(ctx, String(p)), strictTestPath(ctx, String(p))].map(Number);
    if (got.join() !== [code, side, strict].join()) bad.push(`${m || '(none)'} ${p}: ${got.join()} want ${[code, side, strict].join()}`);
    if (pk.testCodePath(String(p)) !== Boolean(code) || gatesTestCodePath(ctx, String(p)) !== Boolean(code)) bad.push(`${p}: a reader disagrees with testpaths.mjs`);
  }
  assert.deepEqual(bad, [], bad.join('\n'));
});

test('C-5 T10: an ecosystem\'s test layouts apply only when the project has that ecosystem (a .NET project does not take lib/tests.py)', () => {
  const dn = projectCtx('App.csproj'), py = projectCtx('pyproject.toml');
  assert.match(trustedTestPaths(dn), /\*\*\/\*\.Tests\/\*\*/);
  assert.doesNotMatch(trustedTestPaths(dn), /tests\.py|spec|Tests\/\*Tests/);
  assert.equal(testCodePath(dn, 'lib/tests.py'), false);
  assert.equal(testCodePath(py, 'lib/tests.py'), true);
  assert.equal(trustedTestPaths(projectCtx('')), '');
});

test('C-5 T9: the order of the kinds: a migration shape under a test folder is test (a fixture of the tests); outside every test folder it is a migration, never test code', () => {
  const rb = projectCtx('Gemfile'), py = projectCtx('pyproject.toml');
  assert.equal(migrationFile(rb, 'test/dummy/db/migrate/20240101000000_create_menus.rb'), true, 'the shape is a migration shape');
  assert.equal(testCodePath(rb, 'test/dummy/db/migrate/20240101000000_create_menus.rb'), true);
  assert.equal(testCodePath(py, 'tests/migrations/0001_initial.py'), true);
  assert.equal(testCodePath(rb, 'db/migrate/20240101_add_menu.rb'), false);
  assert.equal(testCodePath(py, 'app/migrations/0001_initial.py'), false);
  assert.equal(testFolderPath(rb, 'test/dummy/db/migrate/20240101000000_create_menus.rb'), true);
  assert.equal(testFolderPath(rb, 'app/models/menu_test.rb'), false, 'a test file NAME is no test folder');
});

test('C-5 T11: the fix-scope check of handoff takes the test side of the one rule, not a list of its own', () => {
  const src = readFileSync(path.join(repo, 'control-plane/agents/scripts/core/handoff.mjs'), 'utf8');
  assert.match(src, /frozen\.includes\(p\) && testSidePath\(ctx, p\)/);
  assert.doesNotMatch(src, /\*\*\/test\/\*\* \*\*\/tests\/\*\*/, 'no copy of the test globs');
});

test('C-5: the strict rule of the visual decisions keeps its own generic part but the same per-ecosystem data; the wait scan\'s global.test_paths covers the generic test globs', () => {
  for (const marker of ['App.csproj', 'Gemfile', 'pyproject.toml', 'build.gradle', 'go.mod', 'package.json', 'Package.swift', 'pubspec.yaml']) {
    const ctx = projectCtx(marker);
    // every per-ecosystem test path is a strict test path too (the data is shared, not copied)
    for (const g of trustedTestPaths(ctx).split(' ').filter(Boolean)) {
      const p = g.replace(/\*\*\//g, 'a/').replace(/\/\*\*$/, '/x.cs').replace(/\*/g, 'Z');
      assert.equal(strictTestPath(ctx, p), true, `${marker} ${g} (${p})`);
    }
  }
  // global.test_paths (another dialect, read by the wait scan, which also takes every test-code path): each generic glob has a counterpart
  const g = DEF.global.test_paths;
  for (const want of ['tests/*', '*/tests/*', 'test/*', '*/test/*', '__tests__/*', '*_test.*', '*.test.*', '*.spec.*', '*Test.*', '*Tests.*']) assert.ok(g.includes(want), want);
  assert.equal(TEST_PATH_GLOBS.split(' ').length, 9, 'the generic globs are unchanged by A456');
});

test('C-5: the per-ecosystem test paths come from the trusted definition only; a run worktree\'s copy cannot make product code a test', () => {
  const d = tmp('tp-trust');
  const main = path.join(d, 'main/.agents'), wt = path.join(d, 'wt/.agents');
  mkdirSync(path.join(main, 'scripts'), { recursive: true }); mkdirSync(wt, { recursive: true });
  writeFileSync(path.join(main, 'ecosystems.json'), JSON.stringify(DEF));
  writeFileSync(path.join(d, 'wt/App.csproj'), 'x\n');
  const forged = structuredClone(DEF);
  forged.ecosystems.find((/** @type {any} */ e) => e.id === 'dotnet').test_paths = ['src/**'];
  writeFileSync(path.join(wt, 'ecosystems.json'), JSON.stringify(forged));
  const ctx = /** @type {any} */ ({ ...coreCtx(), trustedScripts: path.join(main, 'scripts'), agents: wt, root: path.join(d, 'wt') });
  const tp = trustedTestPaths(ctx);
  assert.match(tp, /\*\*\/\*\.Tests\/\*\*/);
  assert.doesNotMatch(tp, /(^| )src\/\*\*( |$)/);
});

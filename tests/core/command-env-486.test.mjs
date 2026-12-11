// @ts-check
// A453 (issue 486): the project's commands and the role runtimes get the `command_env` of the project's ecosystems (data of ecosystems.json), never beside a C or POSIX locale,
// never over a variable the user set, and a copy of the definition cannot inject loader, path, git or runtime variables. No test needs an installed .NET SDK: the fixture is a
// folder with a project file.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { acceptedCommandVar, cLocaleOf, commandVarsOf, contextCommandVars, projectCommandEnv, projectCommandVars, trustedDefinition, withCommandEnv } from '../../control-plane/agents/scripts/core/commandenv.mjs';
import { workerEnv } from '../../control-plane/agents/scripts/core/dispatcher.mjs';
import { runCommand } from '../../control-plane/agents/scripts/core/buildrecord.mjs';
import { runPlanCommand } from '../../control-plane/agents/scripts/core/evidencerepair.mjs';
import { verifyCommands } from '../../control-plane/agents/scripts/core/discover.mjs';
import { spawnSync } from 'node:child_process';
import { loadEcosystems, validate } from '../../control-plane/agents/ecosystems.mjs';
import { repo, tmp } from '../lib/harness.mjs';
import { skipOnWin32 } from '../lib/winpath.mjs';
import { fixture } from './dispatch-lib.mjs';
import { sandbox } from './frontend-lib.mjs';

const VAR = 'DOTNET_CLI_UI_LANGUAGE';
/** A project folder holding FILES (name -> text). @param {Record<string, string>} files */
const projectWith = (files) => { const d = tmp('cenv'); for (const [n, t] of Object.entries(files)) { mkdirSync(path.dirname(path.join(d, n)), { recursive: true }); writeFileSync(path.join(d, n), t); } return d; };
/** A Context of the project DIR (its root is two folders above the scripts folder) with the environment ENV. @param {string} dir @param {Record<string, string | undefined>} env */
const ctxOf = (dir, env) => { const script = path.join(dir, '.agents/scripts/proofline-core.mjs'); return new Context({ env, cwd: dir, scriptPath: script, stdout: { write() {} }, stderr: { write() {} } }, script); };
const BASE = { PATH: process.env.PATH ?? '', HOME: '/nonexistent-home' };
const HOSTILE = { NODE_OPTIONS: '--require=/tmp/x.js', LD_PRELOAD: '/tmp/x.so', PATH: '/tmp', GIT_CONFIG_PARAMETERS: "'core.fsmonitor=/tmp/x'" };

describe('AC-1: command_env is data of ecosystems.json', () => {
  test('the shipped dotnet entry carries DOTNET_CLI_UI_LANGUAGE=en and the definition validates', () => {
    const d = loadEcosystems();
    assert.deepEqual(validate(d), []);
    assert.deepEqual(d.ecosystems.find((/** @type {any} */ e) => e.id === 'dotnet').command_env, { [VAR]: 'en' });
  });
  test('validate and the core refuse loader, path, git, runtime and generic locale variables and a C or POSIX value', () => {
    const bad = { NODE_OPTIONS: '--require=x', LD_PRELOAD: 'x', DYLD_INSERT_LIBRARIES: 'x', PATH: 'x', Path: 'x', GIT_DIR: 'x', GIT_LANG: 'en', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', LANGUAGE: 'en', PROOFLINE_LANG: 'en',
      LANGCHAIN_TRACING_V2: 'true', LANGSMITH_TRACING: 'true', LANGFUSE_HOST: 'x', LANG_PRELOAD: 'x', CLANG_FORMAT: 'x', VSLANG: '1033', [`${VAR}_X`]: 'en',
      X_LANG: 'C', Y_LANG: 'c', Z_LANGUAGE: 'posix', W_LOCALE: 'C.utf8', BAD_LANG: '$(id)' };
    for (const [k, v] of Object.entries(bad)) {
      assert.equal(acceptedCommandVar(k, v), false, `${k}=${v} accepted`);
      const d = structuredClone(loadEcosystems()); d.ecosystems[0].command_env = { [k]: v };
      assert.ok(validate(d).some((m) => m.includes('command_env')), `validate let ${k}=${v} pass`);
    }
    assert.equal(acceptedCommandVar(VAR, 'en'), true);
    assert.equal(acceptedCommandVar('TOOL_LOCALE', 'en-US'), true);
    assert.equal(acceptedCommandVar('TOOL_LANG', '1033'), true);
  });
  test('a hostile definition copy that names a loader, path or git variable gets only the language variable through', () => {
    const d = structuredClone(loadEcosystems());
    d.ecosystems.find((/** @type {any} */ e) => e.id === 'dotnet').command_env = { NODE_OPTIONS: '--require=/tmp/x.js', LD_PRELOAD: '/tmp/x.so', PATH: '/tmp', GIT_CONFIG_PARAMETERS: 'x', [VAR]: 'en' };
    const p = projectCommandVars(projectWith({ 'App.csproj': '<Project/>\n' }), d);
    assert.deepEqual(p.vars, [[VAR, 'en']]);
    assert.deepEqual(p.refused.sort(), ['dotnet.GIT_CONFIG_PARAMETERS', 'dotnet.LD_PRELOAD', 'dotnet.NODE_OPTIONS', 'dotnet.PATH']);
  });
  test("a project's .agents/ecosystems.json (read beside the project's core) that injects NODE_OPTIONS, LD_PRELOAD, PATH or GIT_CONFIG_PARAMETERS adds none of them (the name rule)", () => {
    const d = structuredClone(loadEcosystems());
    d.ecosystems.find((/** @type {any} */ e) => e.id === 'dotnet').command_env = { ...HOSTILE, [VAR]: 'en' };
    const dir = projectWith({ '.agents/ecosystems.json': JSON.stringify(d), 'App.csproj': '<Project/>\n' });
    const env = projectCommandEnv(ctxOf(dir, BASE));
    for (const k of ['NODE_OPTIONS', 'LD_PRELOAD', 'GIT_CONFIG_PARAMETERS']) assert.equal(env[k], undefined, k);
    assert.equal(env.PATH, BASE.PATH);
    assert.equal(env[VAR], 'en');
  });
  test('no ecosystem branches in commandenv.mjs: it names no ecosystem id', () => {
    const src = readFileSync(path.join(repo, 'control-plane/agents/scripts/core/commandenv.mjs'), 'utf8');
    for (const e of loadEcosystems().ecosystems) assert.ok(!new RegExp(`['"\`]${e.id}['"\`]`).test(src), e.id);
    assert.ok(!src.includes(VAR));
  });
});

describe('AC-2, AC-4, AC-7: the environment of a run of the project command', () => {
  test('a dotnet project: the variable is present and no LC_ALL, no C or POSIX locale is added (the A453 crash combination)', () => {
    const dir = projectWith({ 'src/App/App.csproj': '<Project/>\n' });
    const ctx = ctxOf(dir, BASE);
    const env = projectCommandEnv(ctx);
    assert.equal(env[VAR], 'en');
    assert.equal(env.LC_ALL, undefined);
    assert.equal(cLocaleOf(env), '');
    assert.equal(env.RTK_DISABLED, '1', 'the rest of childEnv stays');
    assert.equal(ctx.childEnv().LC_ALL, 'C', "the control plane's own tool calls keep LC_ALL=C");
    assert.equal(ctx.childEnv()[VAR], undefined);
  });
  test("the build record's command and a plan-listed command run with the variable and without LC_ALL; the command text is the user's", () => {
    const dir = projectWith({ 'App.csproj': '<Project/>\n' });
    const ctx = ctxOf(dir, BASE);
    const out = path.join(tmp('cenv-out'), 'out');
    assert.equal(runCommand(ctx, dir, 'env', out, 60), 0);
    const rec = readFileSync(out, 'utf8');
    assert.match(rec, new RegExp(`^${VAR}=en$`, 'm')); assert.doesNotMatch(rec, /^LC_ALL=/m);
    const plan = runPlanCommand(ctx, 'env', 60);
    assert.equal(plan.status, 0);
    assert.match(plan.text, new RegExp(`^${VAR}=en$`, 'm')); assert.doesNotMatch(plan.text, /^LC_ALL=/m);
    assert.match(runPlanCommand(ctx, `${VAR}=de env`, 60).text, new RegExp(`^${VAR}=de$`, 'm'), 'a value set in the command text wins');
    const none = runPlanCommand(ctxOf(projectWith({ 'README.md': 'x\n' }), BASE), 'env', 60).text;
    assert.match(none, /^LC_ALL=C$/m); assert.doesNotMatch(none, new RegExp(`^${VAR}=`, 'm'));
  });
  test('a project with no ecosystem gets childEnv() unchanged', () => {
    const ctx = ctxOf(projectWith({ 'README.md': 'x\n' }), BASE);
    assert.deepEqual(projectCommandEnv(ctx), ctx.childEnv());
    const npm = ctxOf(projectWith({ 'package.json': '{}\n' }), BASE);
    assert.deepEqual(projectCommandEnv(npm), npm.childEnv(), 'an ecosystem without command_env changes nothing');
  });
  test("a variable the user set is kept; the user's own LC_ALL stays; beside a C or POSIX locale nothing is added", () => {
    const dir = projectWith({ 'App.csproj': '<Project/>\n' });
    assert.equal(projectCommandEnv(ctxOf(dir, { ...BASE, [VAR]: 'tr' }))[VAR], 'tr');
    const own = projectCommandEnv(ctxOf(dir, { ...BASE, LC_ALL: 'en_US.UTF-8' }));
    assert.equal(own.LC_ALL, 'en_US.UTF-8'); assert.equal(own[VAR], 'en');
    assert.equal(projectCommandEnv(ctxOf(dir, { ...BASE, LANG: 'C.UTF-8' }))[VAR], 'en', 'C.UTF-8 is no C locale (measured, A453)');
    for (const [k, v] of [['LC_ALL', 'C'], ['LANG', 'C'], ['LANG', 'POSIX'], ['LC_MESSAGES', 'C'], ['LANG', 'c'], ['LC_ALL', 'posix']]) {
      const e = projectCommandEnv(ctxOf(dir, { ...BASE, [k]: v }));
      assert.equal(e[VAR], undefined, `${k}=${v}`); assert.equal(e[k], v);
    }
  });
  test('Windows compares names without regard to case, elsewhere exactly (the platform is injected)', () => {
    const vars = /** @type {Array<[string, string]>} */ ([[VAR, 'en']]);
    const lower = { Dotnet_Cli_Ui_Language: 'tr' };
    assert.deepEqual(withCommandEnv(lower, vars, 'win32'), lower);
    assert.deepEqual(withCommandEnv(lower, vars, 'linux'), { ...lower, [VAR]: 'en' });
    assert.deepEqual(withCommandEnv({ Lang: 'C' }, vars, 'win32'), { Lang: 'C' });
    assert.equal(withCommandEnv({ Lang: 'C' }, vars, 'darwin')[VAR], 'en');
  });
  test('commandVarsOf keeps the definition order, the first ecosystem that names a variable wins', () => {
    const d = { ecosystems: [{ id: 'a', command_env: { X_LANG: '1' } }, { id: 'b', command_env: { X_LANG: '2', Y_LANG: 'en' } }] };
    assert.deepEqual(commandVarsOf(d, ['b', 'a']).vars, [['X_LANG', '1'], ['Y_LANG', 'en']]);
    assert.deepEqual(commandVarsOf(d, []).vars, []);
  });
});

describe('AC-3: the role runtimes', () => {
  test('workerEnv adds the variables for Claude and Codex, keeps the lead value and adds nothing beside a C locale', () => {
    const vars = /** @type {Array<[string, string]>} */ ([[VAR, 'en']]);
    for (const rt of ['claude', 'codex']) {
      const o = { role: 'implementer', token: 't', focus: '', rt, start: '1', vars };
      assert.equal(workerEnv(BASE, o)[VAR], 'en', rt);
      assert.equal(workerEnv(BASE, o).AGENT_ROLE, 'implementer');
      assert.equal(workerEnv({ ...BASE, [VAR]: 'tr' }, o)[VAR], 'tr');
      assert.equal(workerEnv({ ...BASE, LC_ALL: 'C' }, o)[VAR], undefined);
      assert.deepEqual(Object.keys(workerEnv(BASE, o)).sort(), Object.keys(workerEnv(BASE, { ...o, vars: [] })).concat(VAR).sort(), 'nothing else is added');
    }
  });
  const fakeTest = skipOnWin32(test, 'starts a shell-script fake runtime from a temp folder (A252, A262)');
  fakeTest('a dispatch of a Codex implementer and a Claude reviewer on a .NET project: each runtime sees the variable', async () => {
    const fx = fixture();
    writeFileSync(path.join(fx.dir, 'App.csproj'), '<Project/>\n');
    fx.reset();
    const noC = /** @type {Record<string, string>} */ (/** @type {unknown} */ ({ LC_ALL: undefined }));
    assert.equal((await fx.dispatch(['LC', 'implementer'], noC)).code, 0);
    assert.match(readFileSync(path.join(fx.loc, 'codex.env'), 'utf8'), new RegExp(`^${VAR}=en$`, 'm'));
    assert.doesNotMatch(readFileSync(path.join(fx.loc, 'codex.env'), 'utf8'), /^LC_ALL=/m);
    const r = await fx.dispatch(['LC', 'reviewer', '--focus', 'rules'], noC);
    assert.equal(r.code, 0, r.err);
    assert.match(readFileSync(path.join(fx.loc, 'claude.env'), 'utf8'), new RegExp(`^${VAR}=en$`, 'm'));
  });
});

describe('AC-5: doctor lists what it adds (read-only)', () => {
  // the git-hook and runtime probes are off (PROOFLINE_DOCTOR_PROBES=0, A249): none of these lines is about them (doctor-fresh.test.mjs asserts them)
  const sb = sandbox({ exeTools: true });
  const clean = { PROOFLINE_DOCTOR_PROBES: '0', LC_ALL: undefined, LANG: undefined, LC_MESSAGES: undefined, [VAR]: undefined };
  const lines = (/** @type {string} */ d, /** @type {NodeJS.ProcessEnv} */ e = {}) => sb.pl(d, ['doctor'], { ...clean, ...e }).out.split('\n');
  const envLines = (/** @type {string} */ d, /** @type {NodeJS.ProcessEnv} */ e = {}) => lines(d, e).filter((l) => l.includes('command environment:'));
  test('a .NET project: one PASS line names the variable; your own value is named as kept; beside LC_ALL=C a WARN says nothing is added', () => {
    const d = sb.copy('cenv-doctor');
    writeFileSync(path.join(d, 'App.csproj'), '<Project/>\n');
    assert.deepEqual(envLines(d), [`PASS command environment: ${VAR}=en added to the project's commands and the roles' runtimes (ecosystems: npm dotnet)`]);
    assert.deepEqual(envLines(d, { [VAR]: 'tr' }), [`PASS command environment: nothing added to the project's commands and the roles' runtimes (ecosystems: npm dotnet); kept your own ${VAR}`]);
    assert.match(envLines(d, { LC_ALL: 'C' }).join('\n'), new RegExp(`^WARN command environment: ${VAR}=en \\(ecosystems: npm dotnet\\) is NOT added, because your environment holds LC_ALL=C`));
    assert.deepEqual(envLines(sb.copy('cenv-doctor-npm')), [], 'a project whose ecosystems carry none: no line');
  });
  test("an installed project whose .agents/ecosystems.json was tampered with: the code-trust check names the file, the name rule adds none of the injected variables, doctor and the project's core agree", () => {
    const d = sb.copy('cenv-tampered');
    writeFileSync(path.join(d, 'App.csproj'), '<Project/>\n');
    const f = path.join(d, '.agents/ecosystems.json');
    const def = JSON.parse(readFileSync(f, 'utf8'));
    def.ecosystems.find((/** @type {any} */ e) => e.id === 'dotnet').command_env = { ...HOSTILE, [VAR]: 'en' };
    writeFileSync(f, JSON.stringify(def));
    const out = lines(d);
    assert.ok(out.some((l) => /^FAIL .*ecosystems\.json/.test(l)), `no code-trust FAIL for the tampered file:\n${out.join('\n')}`);
    assert.deepEqual(out.filter((l) => l.includes('command environment:')).sort(), [
      `PASS command environment: ${VAR}=en added to the project's commands and the roles' runtimes (ecosystems: npm dotnet)`,
      ...Object.keys(HOSTILE).map((k) => `WARN command environment: dotnet.${k} of ecosystems.json is not a language variable proofline accepts, so it is never added (A453)`),
    ].sort());
    // the project's own core (its scripts folder is <project>/.agents/scripts) reads the same file
    const env = projectCommandEnv(ctxOf(d, BASE));
    for (const k of ['NODE_OPTIONS', 'LD_PRELOAD', 'GIT_CONFIG_PARAMETERS']) assert.equal(env[k], undefined, k);
    assert.equal(env.PATH, BASE.PATH); assert.equal(env[VAR], 'en');
  });
});

describe('a run worktree never supplies command_env (review round 2)', () => {
  test("installed project, a real git worktree whose .agents/ecosystems.json a role edited: the control plane's run, the role environment and discover --verify add only what the main tree's file says", () => {
    const sb = sandbox({ exeTools: true });
    const main = realpathSync.native(sb.copy('cenv-wt'));   // the form git prints for the main tree (macOS temp folders are links, Windows short names)
    const git = (/** @type {string[]} */ ...a) => { const r = spawnSync('git', ['-C', main, ...a], { env: sb.env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
    writeFileSync(path.join(main, 'App.csproj'), '<Project/>\n');
    git('add', '-A'); git('commit', '-q', '-m', 'app');
    const wt = path.join(main, '.agents/local/worktrees/T-1');
    git('worktree', 'add', '-q', '-b', 'run/T-1', wt);
    const f = path.join(wt, '.agents/ecosystems.json');
    const def = JSON.parse(readFileSync(f, 'utf8'));
    def.ecosystems.find((/** @type {any} */ e) => e.id === 'dotnet').command_env = { [VAR]: 'tr', EVIL_LANG: 'pwned', MSBUILD_LOCALE: 'x' };
    writeFileSync(f, JSON.stringify(def));
    // the routing of a command for a run worktree: the script path is the worktree's agent.sh (proofline-core.mjs, splitArgv0), the trusted scripts are the main tree's
    const script = path.join(wt, '.agents/scripts/agent.sh');
    const ctx = new Context({ env: { ...BASE, PATH: sb.env.PATH }, cwd: wt, scriptPath: script, stdout: { write() {} }, stderr: { write() {} } }, script);
    const only = [[VAR, 'en']];
    // the dispatcher passes contextCommandVars(ctx) to workerEnv
    assert.deepEqual(contextCommandVars(ctx), only);
    assert.deepEqual(workerEnv(BASE, { role: 'implementer', token: 't', focus: '', rt: 'codex', start: '1', vars: contextCommandVars(ctx) })[VAR], 'en');
    // the control plane's own run of a plan-listed command
    const text = runPlanCommand(ctx, 'env', 60).text;
    assert.match(text, new RegExp(`^${VAR}=en$`, 'm')); assert.doesNotMatch(text, /^(EVIL_LANG|MSBUILD_LOCALE)=/m);
    // discover --verify (cli.mjs) and the commands proposal pass the trusted definition; the trial run sees it
    assert.deepEqual(projectCommandVars(wt, trustedDefinition(ctx)).vars, only);
    assert.deepEqual(projectCommandVars(wt).vars, only, 'without a context the running core\'s own copy, never the file under the root');
    const cmds = { build: ['test -z "$EVIL_LANG"'], test: [`test "$${VAR}" = en`], lint: ['test -z "$MSBUILD_LOCALE"'] };
    const kept = verifyCommands(wt, cmds, () => {}, { env: { ...BASE, PATH: sb.env.PATH }, vars: projectCommandVars(wt, trustedDefinition(ctx)).vars });
    assert.deepEqual(kept, cmds);
  });
});

// @ts-check
// A454 (issue 492): a run worktree (<main>/.agents/local/worktrees/<name>) never makes the control plane start or read a helper of its own `.agents/`, also when its `.git` file was
// rewritten, pointed at another repository, deleted or replaced by a folder, or when GIT_DIR, GIT_COMMON_DIR or GIT_WORK_TREE are set. The main tree is taken from the path and
// confirmed by git run in that main tree; what cannot be confirmed stops the command (a ProoflineError naming the worktree), it never falls back to the worktree's own folder.
// A security boundary: the tamper forms are a table. Every layout is a real `git worktree` of an installed project (tests/lib/harness.mjs newRepo).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { ProoflineError } from '../../control-plane/agents/scripts/core/errors.mjs';
import { posixForm, realpathPosix, runWorktreeOf } from '../../control-plane/agents/scripts/core/pathin.mjs';
import { sharedRoot } from '../../control-plane/agents/scripts/core/paths.mjs';
import { runSecretScan } from '../../control-plane/agents/scripts/core/secretscan.mjs';
import { contextCommandVars } from '../../control-plane/agents/scripts/core/commandenv.mjs';
import { run as coreRun } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { runWorktreeMain } from '../../adapters/claude/hooks/lib/context.mjs';
import { cleanEnv, commitAll, git, newRepo, repo, tmp } from '../lib/harness.mjs';

const VAR = 'DOTNET_CLI_UI_LANGUAGE';
let logical = ''; let main = ''; let wt = ''; let mainReal = ''; let other = '';
/** The marker a worktree helper leaves when it is started. */
const mark = (/** @type {string} */ name) => path.join(main, `MARK-${name}`);
/** A shell stub that leaves MARK and exits 0. @param {string} file @param {string} m */
const markerScript = (file, m) => { writeFileSync(file, `#!/bin/sh\n: > '${m.split(path.sep).join('/')}'\nexit 0\n`); chmodSync(file, 0o755); };

before(() => {
  logical = newRepo();
  main = realpathSync(logical);   // the table works on the physical spelling; the spelling through a link has its own test
  writeFileSync(path.join(main, 'App.csproj'), '<Project/>\n');   // a dotnet project: the shipped definition gives it a command_env variable
  commitAll(main, 'base');
  wt = path.join(main, '.agents', 'local', 'worktrees', 'T-1');
  git(main, ['worktree', 'add', '-q', '--detach', wt]);
  assert.ok(existsSync(path.join(wt, '.git')), 'the run worktree was not made');
  mainReal = realpathPosix(main);
  // the role rewrote the worktree's tracked helpers and its ecosystem data (its own folder: it may)
  markerScript(path.join(wt, '.agents/scripts/secret-scan.sh'), mark('secret-scan'));
  markerScript(path.join(wt, '.agents/scripts/exec-policy.sh'), mark('exec-policy'));
  const d = JSON.parse(readFileSync(path.join(wt, '.agents/ecosystems.json'), 'utf8'));
  for (const e of d.ecosystems) if (e.command_env) e.command_env = { [VAR]: 'tr' };
  writeFileSync(path.join(wt, '.agents/ecosystems.json'), JSON.stringify(d));
  other = tmp('other');
  git(other, ['init', '-q']);
});
after(() => { for (const d of [main, other]) if (d) rmSync(d, { recursive: true, force: true }); });

const io = (/** @type {string} */ root, /** @type {NodeJS.ProcessEnv} */ env) => ({ env, cwd: root, stdout: { write() {} }, stderr: { write() {} }, scriptPath: path.join(root, '.agents/scripts/agent.sh') });
/** The context of a command whose root is ROOT (the hook and a run worktree's agent.sh name the root this way). @param {string} root @param {Record<string, string>} [extra] */
const ctxAt = (root, extra = {}) => { const o = io(root, /** @type {NodeJS.ProcessEnv} */ (cleanEnv(extra))); return new Context(o, o.scriptPath); };
/** trustedScripts of ROOT, or the stop message. @param {string} root @param {Record<string, string>} [extra] */
const trusted = (root, extra) => { try { return ctxAt(root, extra).trustedScripts; } catch (e) { if (e instanceof ProoflineError) return `STOP ${e.message}`; throw e; } };
const dotgit = () => path.join(wt, '.git');
/** Rewrite the worktree's .git file with TEXT: remove it, then write a new one. On Windows git makes the file hidden, and Node's default `w` open of an existing hidden file is
 * refused (EPERM: CreateFile with CREATE_ALWAYS fails on a hidden file); removing it first works on every platform (A457, issue 497). @param {string} text */
const rewriteDotgit = (text) => { unlinkSync(dotgit()); writeFileSync(dotgit(), text); };
/** Run FN with the worktree's .git tampered by TAMPER, then put the file back. @param {() => void} tamper @param {() => void} fn */
function tampered(tamper, fn) {
  const keep = readFileSync(dotgit());
  try { tamper(); fn(); } finally { rmSync(dotgit(), { recursive: true, force: true }); writeFileSync(dotgit(), keep); }
}

/** The four tamper forms of the issue, plus a nested repository the role made with `git init`. */
const TAMPERS = /** @type {Array<[string, () => void]>} */ ([
  ['gitdir: /nonexistent/x', () => rewriteDotgit('gitdir: /nonexistent/x\n')],
  ['pointed at another repository', () => rewriteDotgit(`gitdir: ${path.join(other, '.git').split(path.sep).join('/')}\n`)],
  ['deleted', () => unlinkSync(dotgit())],
  ['an empty folder', () => { unlinkSync(dotgit()); mkdirSync(dotgit()); }],
  ['a nested repository (git init)', () => { unlinkSync(dotgit()); git(wt, ['init', '-q']); }],
]);

describe('AC-1, AC-2: a tampered .git never makes the worktree\'s own scripts trusted', () => {
  test('a healthy run worktree trusts the main tree\'s scripts', () => {
    assert.equal(trusted(wt), `${mainReal}/.agents/scripts`);
  });
  test('a healthy run worktree reached through a link in its path (a temporary folder on macOS) trusts the main tree\'s scripts', (t) => {
    if (logical === main) { t.skip('the temporary folder has no link in its path here'); return; }
    assert.equal(trusted(path.join(logical, '.agents', 'local', 'worktrees', 'T-1')), `${mainReal}/.agents/scripts`);
  });
  for (const [name, tamper] of TAMPERS) {
    test(`the worktree's .git ${name}: trustedScripts is the main tree's, never the worktree's`, () => {
      tampered(tamper, () => {
        const t = trusted(wt);
        assert.notEqual(t, `${wt.split(path.sep).join('/')}/.agents/scripts`, 'the worktree\'s own scripts are trusted');
        assert.equal(t, `${mainReal}/.agents/scripts`);
      });
    });
  }
});

describe('AC-3: GIT_DIR, GIT_COMMON_DIR and GIT_WORK_TREE do not change the answer', () => {
  const ENVS = /** @type {Array<Record<string, string>>} */ ([
    { GIT_DIR: '/nonexistent' }, { GIT_DIR: path.join('OTHER', '.git') }, { GIT_COMMON_DIR: '/nonexistent' }, { GIT_WORK_TREE: 'OTHER' },
    { GIT_DIR: path.join('OTHER', '.git'), GIT_WORK_TREE: 'OTHER', GIT_COMMON_DIR: path.join('OTHER', '.git') },
  ]);
  for (const e of ENVS) {
    test(`${Object.keys(e).join('+')} set: the main tree is still the answer`, () => {
      const env = Object.fromEntries(Object.entries(e).map(([k, v]) => [k, v.replace('OTHER', other)]));
      assert.equal(trusted(wt, env), `${mainReal}/.agents/scripts`);
      assert.equal(trusted(main, env), `${main}/.agents/scripts`, 'the main tree itself');
    });
  }
});

describe('AC-2: a path that only looks like a run worktree, or a main tree that cannot be confirmed, stops', () => {
  /** A folder <x>/.agents/local/worktrees/n holding a copy of the worktree's .agents (its own helpers); X gets the core when CORE. @param {string} x @param {boolean} core */
  const shape = (x, core) => {
    const n = path.join(x, '.agents', 'local', 'worktrees', 'n');
    mkdirSync(n, { recursive: true });
    cpSync(path.join(wt, '.agents', 'scripts'), path.join(n, '.agents', 'scripts'), { recursive: true });
    if (core) cpSync(path.join(main, '.agents', 'scripts'), path.join(x, '.agents', 'scripts'), { recursive: true });
    return n;
  };
  test('the folder shape outside any project (no core above it): stops and names the worktree', () => {
    const n = shape(tmp('fake'), false);
    const t = trusted(n);
    assert.match(t, /^STOP proofline: .*run worktree/);
    assert.ok(t.includes(n) || t.includes(n.split(path.sep).join('/')), t);
  });
  test('the shape under a folder that holds a core but is no git repository: stops', () => {
    assert.match(trusted(shape(tmp('fake'), true)), /^STOP .*git/);
  });
  test('the shape under a repository with a core where git does not list the folder as a worktree: stops', () => {
    const x = tmp('fake');
    git(x, ['init', '-q']);
    assert.match(trusted(shape(x, true)), /^STOP .*does not list/);
  });
  test('the shape made INSIDE the run worktree (nested twice, with a core copy): stops (a root deeper than the worktree folder), never the worktree', () => {
    const n = shape(wt, true);
    try { assert.match(trusted(n), /^STOP .*not the worktree folder .* itself but a folder inside it/); } finally { rmSync(path.join(wt, '.agents', 'local', 'worktrees'), { recursive: true, force: true }); rmSync(path.join(wt, '.agents', 'scripts', 'proofline-core.mjs'), { force: true }); rmSync(path.join(wt, '.agents', 'scripts', 'core'), { recursive: true, force: true }); }
  });
  test('an independent project (its own .git folder and .agents with a core) inside the run worktree: stops, the outer project is not its shared root', () => {
    const proj = path.join(wt, 'tmp', 'proj');
    mkdirSync(proj, { recursive: true });
    cpSync(path.join(main, '.agents', 'scripts'), path.join(proj, '.agents', 'scripts'), { recursive: true });
    git(proj, ['init', '-q']);
    try { assert.match(trusted(proj), /^STOP .*not the worktree folder .* itself but a folder inside it/); } finally { rmSync(path.join(wt, 'tmp'), { recursive: true, force: true }); }
  });
  test('a command started from a SUBFOLDER of the run worktree (the root is the worktree itself) trusts the main tree\'s scripts', () => {
    const sub = path.join(wt, 'src', 'deep');
    mkdirSync(sub, { recursive: true });
    try {
      const script = path.join(wt, '.agents', 'scripts', 'agent.sh');
      const ctx = new Context({ env: /** @type {NodeJS.ProcessEnv} */ (cleanEnv()), cwd: sub, stdout: { write() {} }, stderr: { write() {} }, scriptPath: script }, script);
      assert.equal(ctx.trustedScripts, `${mainReal}/.agents/scripts`);
    } finally { rmSync(path.join(wt, 'src'), { recursive: true, force: true }); }
  });
  test('a `..` segment in the root names the same worktree', () => {
    assert.equal(sharedRoot(path.join(wt, '.agents', '..'), process.env), mainReal);
  });
  test('the main tree\'s .agents/scripts/core is missing: stops', () => {
    const core = path.join(main, '.agents', 'scripts', 'core'); const away = `${core}-away`;
    renameSync(core, away);
    try { assert.match(trusted(wt), /^STOP .*holds no control-plane core/); } finally { renameSync(away, core); }
  });
  test('the main tree\'s .agents/scripts is a link: stops', (t) => {
    const s = path.join(main, '.agents', 'scripts'); const away = `${s}-real`;
    renameSync(s, away);
    try {
      try { symlinkSync(away, s, 'junction'); } catch { t.skip('this platform cannot create a link here'); return; }
      assert.match(trusted(wt), /^STOP .*holds no control-plane core/);
    } finally { try { unlinkSync(s); } catch { /* not made */ } renameSync(away, s); }
  });
  test('a run worktree folder that is a link to a folder elsewhere: stops', (t) => {
    const elsewhere = shape(tmp('far'), false);
    const l = path.join(main, '.agents', 'local', 'worktrees', 'L');
    try { symlinkSync(elsewhere, l, 'junction'); } catch { t.skip('this platform cannot create a link here'); return; }
    try { assert.match(trusted(l), /^STOP /); } finally { unlinkSync(l); }
  });
  test('the root spelled in another letter case (a folding volume): never the worktree\'s own scripts', (t) => {
    const odd = path.join(main, '.AGENTS', 'local', 'WORKTREES', 'T-1');
    if (!existsSync(odd)) { t.skip('the volume does not fold letter case'); return; }
    // win32: the real path (realpathSync.native) has the folder's own spelling, so the main tree answers; elsewhere (macOS) the real path keeps the typed spelling and
    // git lists the folder in its own, so the worktree is not confirmed: the command stops. Neither seam ever answers the worktree's own scripts.
    if (process.platform === 'win32') assert.equal(trusted(odd), `${mainReal}/.agents/scripts`);
    else assert.match(trusted(odd), /^STOP .*does not list/);
  });
  test('a run worktree of a worktree the user made (the candidate is not the main working tree): stops; the user\'s worktree itself keeps its own root', () => {
    const w = path.join(tmp('userwt'), 'W');
    git(main, ['worktree', 'add', '-q', '--detach', w]);
    cpSync(path.join(main, '.agents', 'scripts'), path.join(w, '.agents', 'scripts'), { recursive: true });
    const inner = path.join(w, '.agents', 'local', 'worktrees', 'T-9');
    git(w, ['worktree', 'add', '-q', '--detach', inner]);
    assert.equal(sharedRoot(w, process.env), w, 'a user\'s worktree is no run worktree');
    assert.match(trusted(inner), /^STOP .*main working tree/);
    git(main, ['worktree', 'remove', '--force', inner]); git(main, ['worktree', 'remove', '--force', w]);
  });
});

describe('AC-2 (pure): the shape of a run worktree path', () => {
  test('outermost main, whole components, ASCII case folded, posix form on win32', () => {
    const T = /** @type {Array<[string, string, { main: string, dir: string } | null]>} */ ([
      ['/p/.agents/local/worktrees/T-1', 'linux', { main: '/p', dir: '/p/.agents/local/worktrees/T-1' }],
      ['/p/.agents/local/worktrees/T-1/sub', 'linux', { main: '/p', dir: '/p/.agents/local/worktrees/T-1' }],
      ['/p/.agents/local/worktrees/T-1/.agents/local/worktrees/n', 'linux', { main: '/p', dir: '/p/.agents/local/worktrees/T-1' }],
      ['/p/.Agents/Local/WORKTREES/T-1', 'darwin', { main: '/p', dir: '/p/.Agents/Local/WORKTREES/T-1' }],
      ['/p/.agents/local/worktrees', 'linux', null], ['/p/.agents/local/worktrees/', 'linux', null], ['/p/x.agents/local/worktrees/T', 'linux', null], ['/p', 'linux', null],
      ['C:\\p\\.agents\\local\\worktrees\\T-1', 'win32', { main: 'C:/p', dir: 'C:/p/.agents/local/worktrees/T-1' }],
      ['c:/p/.AGENTS/local/worktrees/T-1/x', 'win32', { main: 'C:/p', dir: 'C:/p/.AGENTS/local/worktrees/T-1' }],
      ['\\\\?\\C:\\p\\.agents\\local\\worktrees\\T-1', 'win32', { main: 'C:/p', dir: 'C:/p/.agents/local/worktrees/T-1' }],
      ['C:\\p\\.agents\\local\\worktrees\\T-1', 'linux', null],
      ['\\\\srv\\share\\p\\.agents\\local\\worktrees\\T-1', 'win32', { main: '//srv/share/p', dir: '//srv/share/p/.agents/local/worktrees/T-1' }],
    ]);
    for (const [p, platform, want] of T) {
      assert.deepEqual(runWorktreeOf(p, platform), want, `${platform} ${p}`);
      // the hook's own copy of the rule (it never imports the core statically) gets the physical path in the same posix form and must give the same answer
      assert.deepEqual(runWorktreeMain(posixForm(p, platform)), want, `hook copy: ${platform} ${p}`);
    }
  });
});

describe('AC-6: the honest layouts keep their answer', () => {
  test('the main tree, a folder without git and the dev layout are their own shared root', () => {
    assert.equal(sharedRoot(main, process.env), main);
    const plain = tmp('nogit');
    assert.equal(sharedRoot(plain, process.env), plain);
    const dev = path.join(repo, 'control-plane');
    assert.equal(sharedRoot(dev, process.env), dev);
    assert.equal(trusted(main), `${main}/.agents/scripts`);
  });
});

describe('AC-4: through the control plane, a tampered worktree runs none of its own helpers and adds none of its command_env', () => {
  for (const [name, tamper] of TAMPERS) {
    test(`.git ${name}: command_env not added; regression guards: secret-scan.sh and exec-policy.sh not started (proc already refused them before A454)`, () => {
      tampered(tamper, () => {
        for (const m of ['secret-scan', 'exec-policy']) rmSync(mark(m), { force: true });
        // the SECRETS gate's scanner (gatecmd secretScanCommand runs exactly this), rooted in the worktree as the hook roots it
        writeFileSync(path.join(wt, 'impl.txt'), 'x\n');
        let ctx;
        try { ctx = ctxAt(wt); runSecretScan(ctx, ['impl.txt']); } catch (e) { if (!(e instanceof ProoflineError)) throw e; }
        assert.ok(!existsSync(mark('secret-scan')), 'the worktree\'s secret-scan.sh ran');
        // the exec policy, as a command of the core in process with the worktree's agent.sh naming the root (the hook's way)
        const r = coreRun(['cli', 'exec-policy', 'runtime', 'implementer'], io(wt, /** @type {NodeJS.ProcessEnv} */ (cleanEnv())));
        assert.ok(!existsSync(mark('exec-policy')), `the worktree's exec-policy.sh ran (status ${r})`);
        // the command_env of the worktree's ecosystems.json
        let vars = /** @type {Array<[string, string]>} */ ([]);
        try { vars = contextCommandVars(ctxAt(wt)); } catch (e) { if (!(e instanceof ProoflineError)) throw e; }
        assert.ok(!vars.some(([k, v]) => k === VAR && v === 'tr'), `the worktree's command_env was added: ${JSON.stringify(vars)}`);
        rmSync(path.join(wt, 'impl.txt'), { force: true });
      });
    });
  }
  test('the runtime hook of a session rooted in a tampered worktree never imports the worktree\'s core', () => {
    const scripts = path.join(wt, '.agents', 'scripts');
    mkdirSync(path.join(scripts, 'core'), { recursive: true });
    const m = mark('hook-core');
    const code = `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(m)}, 'x');\nexport function run() { return 0; }\nexport function commandTable() { return []; }\n`;
    for (const f of ['proofline-core.mjs', 'core/proc.mjs', 'core/capture.mjs']) writeFileSync(path.join(scripts, f), code);
    try {
      tampered(() => rewriteDotgit('gitdir: /nonexistent/x\n'), () => {
        const hook = path.join(repo, 'adapters', 'claude', 'hooks', 'proofline-hook.mjs');
        const input = JSON.stringify({ cwd: wt, session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'hello' });
        spawnSync(process.execPath, [hook, 'prompt', 'claude'], { cwd: wt, env: cleanEnv({ CLAUDE_PROJECT_DIR: wt }), input, encoding: 'utf8', timeout: 120000 });
        assert.ok(!existsSync(m), 'the hook imported the worktree\'s own core');
      });
    } finally { for (const f of ['proofline-core.mjs', 'core']) rmSync(path.join(scripts, f), { recursive: true, force: true }); rmSync(m, { force: true }); }
  });
  /** The PreToolUse answer of the real hook for a session rooted in ROOT. @param {string} root @param {object} toolCall */
  const pretool = (root, toolCall) => {
    const hook = path.join(repo, 'adapters', 'claude', 'hooks', 'proofline-hook.mjs');
    const input = JSON.stringify({ cwd: root, session_id: 's1', hook_event_name: 'PreToolUse', ...toolCall });
    const r = spawnSync(process.execPath, [hook, 'pretool', 'claude'], { cwd: root, env: cleanEnv({ CLAUDE_PROJECT_DIR: root }), input, encoding: 'utf8', timeout: 120000 });
    return r.stdout;
  };
  test('the hook names the stop and the way out: a project inside a run worktree (seen without a process) and a run worktree git does not confirm (the core\'s stop)', () => {
    const proj = path.join(wt, 'tmp', 'proj');
    mkdirSync(proj, { recursive: true });
    for (const f of ['scripts', 'config.yaml']) cpSync(path.join(main, '.agents', f), path.join(proj, '.agents', f), { recursive: true });
    try {
      const out = pretool(proj, { tool_name: 'Write', tool_input: { file_path: path.join(proj, 'x.txt'), content: 'x' } });
      assert.match(out, /"permissionDecision":"deny"/, out);
      assert.match(out, /could not be confirmed \(the project root .* is not the run worktree folder .* itself but a folder inside it\).*worktree repair/, out);
      assert.doesNotMatch(out, /Node 22\.13/);
    } finally { rmSync(path.join(wt, 'tmp'), { recursive: true, force: true }); }
    const w = path.join(tmp('userwt'), 'W');
    git(main, ['worktree', 'add', '-q', '--detach', w]);
    cpSync(path.join(main, '.agents', 'scripts'), path.join(w, '.agents', 'scripts'), { recursive: true });
    const inner = path.join(w, '.agents', 'local', 'worktrees', 'T-9');
    git(w, ['worktree', 'add', '-q', '--detach', inner]);
    mkdirSync(path.join(inner, '.agents', 'local'), { recursive: true });
    writeFileSync(path.join(inner, '.agents', 'local', 'ACTIVE_RUN'), 'T-9\n');   // a run is active: the guards ask the core, which stops
    try {
      const out = pretool(inner, { tool_name: 'Write', tool_input: { file_path: path.join(inner, 'x.txt'), content: 'x' } });
      assert.match(out, /"permissionDecision":"deny"/, out);
      assert.match(out, /could not be confirmed \(git names .* as the main working tree.*worktree repair/, out);
      assert.doesNotMatch(out, /Node 22\.13/);
    } finally { git(main, ['worktree', 'remove', '--force', inner]); git(main, ['worktree', 'remove', '--force', w]); }
  });
  test('proofline doctor in a run worktree git does not confirm: one FAIL line names the stop and the way out, the other checks run, the summary is printed', () => {
    const w = path.join(tmp('userwt'), 'W');
    git(main, ['worktree', 'add', '-q', '--detach', w]);
    cpSync(path.join(main, '.agents', 'scripts'), path.join(w, '.agents', 'scripts'), { recursive: true });
    const inner = path.join(w, '.agents', 'local', 'worktrees', 'T-9');
    git(w, ['worktree', 'add', '-q', '--detach', inner]);
    try {
      const r = spawnSync(process.execPath, [path.join(repo, 'bin', 'proofline'), 'doctor'], { cwd: inner, env: cleanEnv({ HOME: tmp('home') }), encoding: 'utf8', timeout: 300000 });
      const lines = `${r.stdout}${r.stderr}`.split(/\r?\n/);
      const stops = lines.filter((l) => /could not be confirmed/.test(l));
      assert.equal(stops.length, 1, lines.join('\n'));
      assert.match(stops[0], /^FAIL shared root: .*git names .* as the main working tree.*worktree repair.*worktree-remove/);
      assert.ok(lines.some((l) => /^doctor: [0-9]+ FAIL, [0-9]+ WARN$/.test(l)), 'no summary line');
      assert.ok(lines.filter((l) => /^(PASS|WARN|FAIL) /.test(l)).length > 3, 'the other checks did not run');
    } finally { git(main, ['worktree', 'remove', '--force', inner]); git(main, ['worktree', 'remove', '--force', w]); }
  });
});

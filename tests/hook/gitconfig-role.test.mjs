// @ts-check
// A389 (issue #376): a role never writes the LOCAL git configuration of the project's repository. The real PreToolUse hook judges each command (nothing is executed):
// a write whose target git would resolve to the project (its root, a folder below it, `git -C`, `--git-dir`, every global-option spelling) is refused for every
// specialist, naming A389; the same write in a repository the role made under $TMPDIR, a read, `git -c` for one command and `--global` are not refused by it; the
// lead is not refused by it. A trap for honest mistakes, not a boundary (A386). No clock is read.
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { pathKey } from '../../adapters/claude/hooks/guards/gitconfig.mjs';
import { win32, posix } from 'node:path';
import { buildTemplate, copyProject, rmSync, nodeHook, cleanEnv, spawnSync } from './harness.mjs';

const hookDir = dirname(nodeHook);
const { buildContext, finish } = await import(pathToFileURL(join(hookDir, 'lib/context.mjs')).href);
const { handle } = await import(pathToFileURL(join(hookDir, 'events/pretool.mjs')).href);

let template = ''; let base = ''; let dir = ''; let own = '';
before(() => {
  template = buildTemplate();
  base = realpathSync.native(tempDir('hook-gitcfg-'));
  dir = copyProject(template, base);
  own = join(base, 'tmp', 'evidence-repo');   // a repository the role made under its $TMPDIR
  mkdirSync(own, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', own], { env: cleanEnv({}) }).status, 0);
});
after(() => { rmSync(template, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

/** @param {string} command @param {Record<string, string>} who @returns {Promise<string | null>} the refusal text, or null when allowed */
async function pre(command, who) {
  const raw = Buffer.from(JSON.stringify({ cwd: dir, session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...who }));
  const c = await buildContext('pretool', 'claude', raw, cleanEnv({ CLAUDE_PROJECT_DIR: dir, TMPDIR: join(base, 'tmp') }));
  assert.ok(c, 'no hook context');
  try {
    const out = await handle(c);
    if (typeof out !== 'string' || out === '') return null;
    return /** @type {string} */ (JSON.parse(out).hookSpecificOutput.permissionDecisionReason);
  } finally { finish(c); }
}
const implementer = { agent_type: 'proofline-implementer', agent_id: 'f1' };
/** A path as a model writes it in a command on Windows too: forward slashes (an unquoted backslash is an escape for the shell, and for the hook's word parser). @param {string} p */
const fwd = (p) => p.replace(/\\/g, '/');

test('a role\'s local git config write into the project repository is refused naming A389, in every spelling; .git/config is untouched', async () => {
  const before0 = readFileSync(join(dir, '.git/config'));
  mkdirSync(join(dir, 'src/deep'), { recursive: true });
  const denied = [
    'git config user.name foo', 'git config --local user.email foo@example.invalid', 'git config set user.name foo', 'git config --add user.name foo', 'git config --unset user.name',
    'git --no-pager config user.name foo', 'git -P config --type=bool core.x true', 'git config --type bool core.x true', 'git config --default v user.name x',
    'git config set --type=bool core.x true', `git -C ${fwd(dir)} config user.name foo`, `git --git-dir=${fwd(dir)}/.git config user.name foo`, 'cd src/deep && git config user.name foo',
    'env GIT_TRACE=0 git config user.name foo', 'git -C "$HOME" config user.name foo',
  ];
  for (const role of [implementer, { agent_type: 'proofline-designer', agent_id: 'f2' }, { agent_type: 'proofline-task-author', agent_id: 'f3' }]) {
    for (const cmd of denied) {
      const r = await pre(cmd, role);
      assert.ok(r !== null && r.includes('A389'), `${role.agent_type}: ${cmd}: ${r}`);
    }
  }
  const r = await pre('git config user.name foo', {});
  assert.ok(r === null || !r.includes('A389'), `the lead is refused by the role rule: ${r}`);
  const envRole = await (async () => {
    const raw = Buffer.from(JSON.stringify({ cwd: dir, session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git config user.name foo' } }));
    const c = await buildContext('pretool', 'claude', raw, cleanEnv({ CLAUDE_PROJECT_DIR: dir, TMPDIR: join(base, 'tmp'), AGENT_ROLE: 'implementer' }));
    try { const out = await handle(c); return typeof out === 'string' && out !== '' ? String(JSON.parse(out).hookSpecificOutput.permissionDecisionReason) : null; } finally { finish(c); }
  })();
  assert.ok(envRole !== null && envRole.includes('A389'), `AGENT_ROLE=implementer: ${envRole}`);
  assert.deepEqual(readFileSync(join(dir, '.git/config')), before0);
});

test('A401: git named by a quoted Windows path (backslashes, a .exe suffix in any case) is git: its local config write is refused naming A389', async () => {
  // single quotes keep every backslash for the shell and for the hook's word parser (in double quotes the parser reads a backslash as an escape)
  for (const cmd of ["'C:\\Program Files\\Git\\cmd\\git.exe' config user.name foo", "'C:\\Program Files\\Git\\cmd\\GIT.EXE' config user.email foo@example.invalid", '"C:/Program Files/Git/cmd/Git.Exe" config user.name foo']) {
    const r = await pre(cmd, implementer);
    assert.ok(r !== null && r.includes('A389'), `${cmd}: ${r}`);
  }
  const r = await pre("'C:\\Program Files\\Git\\cmd\\git.exe' config user.name", implementer);
  assert.ok(r === null || !r.includes('A389'), `a read through the quoted path is refused: ${r}`);
});

test('a repository the role made under $TMPDIR, a read, git -c for one command and --global are not refused by the rule', async () => {
  for (const cmd of [`git -C ${fwd(own)} config user.name t`, `cd ${fwd(own)} && git config user.email t@example.invalid`, 'git config user.name', 'git config --get user.email', 'git config --list',
    'git -c user.name=t log -1', 'git config --global user.name t', 'git --no-pager config get user.name']) {
    const r = await pre(cmd, implementer);
    assert.ok(r === null || !r.includes('A389'), `${cmd}: ${r}`);
  }
});

test('pathKey compares folders as Windows does (separators, case, drive letter, trailing separator) and never treats a sibling as the project', () => {
  const k = (/** @type {string} */ p) => pathKey(p, win32, 'win32');
  assert.equal(k('C:\\Users\\Ann\\p1\\.git'), k('c:/users/ann/p1/.git/'));
  assert.equal(k('C:\\Users\\Ann\\p1\\sub\\..\\.git'), k('C:/Users/Ann/p1/.git'));
  assert.notEqual(k('C:\\Users\\Ann\\p1-evidence\\.git'), k('C:\\Users\\Ann\\p1\\.git'));
  assert.notEqual(k('C:\\Users\\Ann\\tmp\\evidence-repo\\.git'), k('C:\\Users\\Ann\\p1\\.git'));
  assert.notEqual(k('D:\\Users\\Ann\\p1\\.git'), k('C:\\Users\\Ann\\p1\\.git'));
  // elsewhere the case is kept: two folders that differ in case are two folders
  assert.notEqual(pathKey('/w/P1/.git', posix, 'linux'), pathKey('/w/p1/.git', posix, 'linux'));
  assert.equal(pathKey('/w/p1/.git/', posix, 'linux'), '/w/p1/.git');
});

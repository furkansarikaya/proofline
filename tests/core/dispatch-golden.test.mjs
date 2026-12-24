// @ts-check
// What the dispatcher hands to a runtime stays BYTE-IDENTICAL to the shell dispatcher of 0.0.57 (A199, A203 item 1, A226): the argument list of codex, of claude -p
// (the --agents JSON included) and of a command template, the prompt on stdin, the variables of the runtime and the Codex permission profile. tests/core/golden/dispatch/
// cases.json was recorded from the OLD dispatch.sh with tests/core/golden/dispatch-record.mjs; nothing compares with a shell at test time. A415 removed the Codex profile on
// purpose (A386 had widened it): `a415` puts exactly that change into the recording (`-s danger-full-access` in place of the profile), so every other byte is still compared with it.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, cpSync, existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { posix, skipOnWin32 } from '../lib/winpath.mjs';
/** A test that starts a shell-script fake runtime (or fake worker) from a temp folder: skipped on Windows, where only a real .exe outside temp folders runs, by design (A252, A262). Tests that only read text or run `dispatch.sh codex-profile` stay on. */
const fakeTest = skipOnWin32(test, 'starts a shell-script fake runtime from a temp folder; on Windows only a real .exe outside temp folders runs, by design (A252, A262)');
import { fixture, trustInCodex } from './dispatch-lib.mjs';
import { fakeRuntime } from './golden/dispatch-fakes.mjs';

const golden = JSON.parse(readFileSync(path.join(import.meta.dirname, 'golden/dispatch/cases.json'), 'utf8'));

/**
 * A415 (issue 408, a Codex worker runs without the OS sandbox, as a Claude worker): the recorded Codex arguments with exactly that change, so every other byte stays compared with
 * the recording: the three `-c` pairs of the permission profile `proofline-worker` (A199; A386 widened it) are replaced, at their place, by `-c features.hooks=true -s danger-full-access` (the hooks feature on, whatever the config says).
 * @param {string[] | null} argv the recorded arguments, one per element @returns {string[] | null}
 */
function a415(argv) {
  if (argv === null) return null;
  /** @type {string[]} */ const out = [];
  let replaced = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '-c' && /^(default_permissions="proofline-worker"|permissions\.proofline-worker\.)/.test(argv[i + 1] ?? '')) {
      if (!replaced) out.push('-c', 'features.hooks=true', '-s', 'danger-full-access');
      replaced = true; i++; continue;
    }
    out.push(argv[i]);
  }
  return out;
}

/** @param {ReturnType<typeof fixture>} fx the fixture with the golden fake runtimes in place */
function withGoldenFakes(fx) {
  for (const n of /** @type {const} */ (['codex', 'claude', 'cli'])) { writeFileSync(path.join(fx.bin, `fake-${n}`), fakeRuntime(n)); chmodSync(path.join(fx.bin, `fake-${n}`), 0o755); }
}

/** @param {ReturnType<typeof fixture>} fx @param {string} s */
function norm(fx, s) {
  const tmp = path.dirname(fx.dir);
  let t = s.replace(/[^\s'"]*\/dispatch\.[A-Za-z0-9]+\//g, '<WORK>/');
  for (const root of [...new Set([fx.dir, realpathSync(fx.dir), posix(fx.dir), posix(realpathSync(fx.dir)), realpathSync.native(fx.dir), posix(realpathSync.native(fx.dir))])].sort((x, y) => y.length - x.length)) t = t.split(root).join('<ROOT>');
  for (const d of [...new Set([tmp, realpathSync(tmp), posix(tmp), posix(realpathSync(tmp)), realpathSync.native(tmp), posix(realpathSync.native(tmp))])].sort((x, y) => y.length - x.length)) t = t.split(d).join('<TMP>');
  return t;
}

/**
 * Run a recorded case and compare.
 * @param {ReturnType<typeof fixture>} fx @param {string} name @param {string[]} args @param {'codex' | 'claude' | 'cli'} runtime @param {Record<string, string>} [env]
 */
async function check(fx, name, args, runtime, env = {}) {
  fx.reset();
  const want = golden[name];
  assert.ok(want, `no recorded case ${name}`);
  const home = path.dirname(fx.dir);
  const r = await fx.dispatch(args.map((a) => (a === '<ASSIGNMENT>' ? path.join(home, 'assignment.txt') : a === '<UTF8>' ? path.join(home, 'utf8.txt') : a)), { HOME: home, ...env });
  assert.equal(r.code, want.status, `${name}: exit status\n${r.err}`);
  assert.equal(norm(fx, r.out), want.stdout, `${name}: stdout`);
  const rd = (/** @type {string} */ f) => { try { return readFileSync(path.join(fx.loc, f)); } catch { return null; } };
  const argv = rd(`${runtime}.argv`);
  assert.deepEqual(argv === null ? null : norm(fx, argv.toString('utf8')).split('\n').slice(0, -1), a415(want.argv), `${name}: the arguments of the runtime`);
  const stdin = rd(`${runtime}.stdin`);
  assert.equal(stdin === null ? null : Buffer.from(norm(fx, stdin.toString('latin1')), 'latin1').toString('base64'), want.stdinBase64, `${name}: the prompt on stdin`);
  const envv = rd(`${runtime}.env`);
  assert.equal(envv === null ? null : norm(fx, envv.toString('utf8')).replace(/\n$/, ''), want.env, `${name}: the variables of the runtime`);
  return r;
}

describe('the dispatcher hands the runtime exactly what the shell dispatcher handed it', () => {
  const fx = fixture();
  withGoldenFakes(fx);
  const home = path.dirname(fx.dir);
  writeFileSync(path.join(home, 'assignment.txt'), 'Assignment line one.\nLine two with | pipes and "quotes".\n');
  writeFileSync(path.join(home, 'utf8.txt'), 'Çalışma ortamı: ğüşiöç İ — ✓ done\n');

  fakeTest('codex implementer: argument list, permission profile, prompt (window line, assignment) and variables', async () => {
    await check(fx, 'codex-implementer', ['LC', 'implementer', '--prompt-file', '<ASSIGNMENT>'], 'codex');
  });
  fakeTest('claude reviewer: --agents JSON from the role file with the default tools, the focus in the prompt and the variables', async () => {
    await check(fx, 'claude-reviewer-focus', ['LC', 'reviewer', '--focus', 'rules'], 'claude');
  });
  fakeTest('claude reviewer with a tools.conf row: Agent and Task are removed from the list', async () => {
    writeFileSync(path.join(fx.dir, '.agents/tools.conf'), 'reviewer Read,Grep,Agent,Task(x),Bash\n');
    try { await check(fx, 'claude-tools-conf', ['LC', 'reviewer', '--focus', 'rules'], 'claude'); } finally { rmSync(path.join(fx.dir, '.agents/tools.conf')); }
  });
  fakeTest('claude with a generated .claude agent: --agent only, no --agents JSON', async () => {
    mkdirSync(path.join(fx.dir, '.claude/agents'), { recursive: true });
    writeFileSync(path.join(fx.dir, '.claude/agents/proofline-security-reviewer.md'), '---\nname: proofline-security-reviewer\ntools: Read, Grep, Glob, Bash\n---\nbody\n');
    try { await check(fx, 'claude-generated-agent', ['LC', 'security_reviewer'], 'claude'); } finally { rmSync(path.join(fx.dir, '.claude/agents'), { recursive: true }); }
  });
  fakeTest('claude with dispatch.claude_permission_mode acceptEdits', async () => {
    fx.setConfig({ extra: { claude_permission_mode: 'acceptEdits' } });
    try { await check(fx, 'claude-accept-edits', ['LC', 'reviewer', '--focus', 'rules'], 'claude'); } finally { fx.setConfig(); }
  });
  fakeTest('explorer prompts (claude and codex with an assignment) name the token-derived scratch report', async () => {
    await check(fx, 'explorer-claude', ['LC', 'explorer', '--runtime', 'claude'], 'claude');
    await check(fx, 'explorer-codex-assignment', ['LC', 'explorer', '--runtime', 'codex', '--prompt-file', '<ASSIGNMENT>'], 'codex');
  });
  fakeTest('a command-template runtime: sh -c with every placeholder quoted, the prompt file it was given', async () => {
    await check(fx, 'template-mycli', ['LC', 'reviewer', '--runtime', 'mycli'], 'cli');
  });
  fakeTest('a designer during IMPLEMENTING is bracketed like the implementer (the window line is in its prompt)', async () => {
    await check(fx, 'designer-implementing', ['LC', 'designer', '--runtime', 'claude'], 'claude');
  });
  fakeTest('a rerun for no submission carries the retry note; the second attempt is token d002', async () => {
    await check(fx, 'retry-note', ['LC', 'reviewer', '--runtime', 'codex'], 'codex', { FAKE_LATE: '1' });
  });
  fakeTest('a resume note is put in the prompt and is spent when the step submits', async () => {
    fx.reset();
    mkdirSync(path.join(fx.dir, '.agents/runs/LC/dispatch'), { recursive: true });
    const note = path.join(fx.dir, '.agents/runs/LC/dispatch/RESUME-implementer.md');
    writeFileSync(note, golden['resume-note'].resumeBody);
    const want = golden['resume-note'];
    const r = await fx.dispatch(['LC', 'implementer'], { HOME: home });
    assert.equal(r.code, 0, r.err);
    // A496 (issue 547): the one addition to the recording is the line of the paths without evidence; every other byte is still compared
    const stdin = norm(fx, readFileSync(path.join(fx.loc, 'codex.stdin'), 'latin1'));
    const added = /\nnote: unfinished implementation \(A496\): .*\n/;
    assert.match(stdin, added);
    assert.equal(Buffer.from(stdin.replace(added, ''), 'latin1').toString('base64'), want.stdinBase64);
    assert.deepEqual(norm(fx, readFileSync(path.join(fx.loc, 'codex.argv'), 'utf8')).split('\n').slice(0, -1), a415(want.argv));
    assert.equal(existsSync(note), false, 'the spent note is removed');
  });
  fakeTest('non-ASCII bytes of an assignment reach the runtime unchanged', async () => {
    await check(fx, 'utf8-assignment', ['LC', 'reviewer', '--runtime', 'codex', '--prompt-file', '<UTF8>'], 'codex');
  });
  fakeTest('the --agents JSON escapes a tab, quotes, a backslash and a carriage return; no trailing newline', async () => {
    const f = path.join(fx.dir, '.agents/roles/reviewer.md');
    const keep = readFileSync(f);
    writeFileSync(f, 'You are the reviewer.\tTab, "quotes", back\\slash, CR\r\nline two\n\nlast line without newline');
    try { await check(fx, 'json-escapes', ['LC', 'reviewer', '--focus', 'rules'], 'claude'); } finally { writeFileSync(f, keep); }
  });
  fakeTest('HOME of a Codex worker (PROOFLINE_CODEX_HOME_DIR) and of a Claude worker started from an isolated-HOME lead (PROOFLINE_REAL_HOME)', async () => {
    const isolated = path.join(home, 'isolated-home');
    trustInCodex(path.join(isolated, '.codex'), fx.dir);   // A415: the Codex worker reads the isolated HOME's configuration, which must trust the project
    await check(fx, 'isolated-homes', ['LC', 'implementer'], 'codex', { PROOFLINE_CODEX_HOME_DIR: isolated });
    await check(fx, 'isolated-homes-claude', ['LC', 'reviewer', '--focus', 'rules'], 'claude', { HOME: isolated, PROOFLINE_REAL_HOME: path.join(home, 'real-home') });
  });
});


describe('the sandbox arguments of a Codex worker (dispatch codex-profile ID; A415: no permission profile any more)', () => {
  /** @param {string} cwd @param {string} script @param {ReturnType<typeof fixture>} fx @param {string} [id] */
  const profile = (cwd, script, fx, id = 'LC') => spawnSync('sh', [posix(script), 'codex-profile', id], { cwd, env: fx.env, encoding: 'utf8' });
  test('a run in the main tree: -s danger-full-access, no proofline-worker profile', () => {
    const fx = fixture();
    const r = profile(fx.dir, path.join(fx.dir, '.agents/scripts/dispatch.sh'), fx);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '-s\ndanger-full-access\n');
  });
  test('a run in a worktree: the same arguments (no grant is computed from the worktree\'s folders)', () => {
    const fx = fixture();
    const g = (/** @type {string[]} */ ...a) => spawnSync('git', ['-C', fx.dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { env: fx.env, encoding: 'utf8' });
    g('commit', '-q', '--allow-empty', '-m', 'init');
    mkdirSync(path.join(fx.loc, 'worktrees'), { recursive: true });
    g('worktree', 'add', '-q', '--detach', path.join(fx.loc, 'worktrees/LC'), 'HEAD');
    const wt = realpathSync(path.join(fx.loc, 'worktrees/LC'));
    mkdirSync(path.join(wt, '.agents/runs/LC'), { recursive: true });
    cpSync(path.join(fx.dir, '.agents/scripts'), path.join(wt, '.agents/scripts'), { recursive: true });
    const r = profile(wt, path.join(wt, '.agents/scripts/dispatch.sh'), fx);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '-s\ndanger-full-access\n');
  });
  test('a run that does not exist: status 2, nothing printed', () => {
    const fx = fixture();
    const r = profile(fx.dir, path.join(fx.dir, '.agents/scripts/dispatch.sh'), fx, 'NOPE');
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stdout, '');
  });
});

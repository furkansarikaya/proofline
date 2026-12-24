// @ts-check
// A494 (issue 552 AC-4): an implementer that writes a scope path with no RED record is told by the PreToolUse hook, on Claude Code and on Codex, once per path and session. A notice,
// never a refusal; the rule is the one of the DONE check (no tdd_exemption, no test code, build manifest or migration file). The real router, guards and core, in this process.
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { buildContext, finish } from '../../adapters/claude/hooks/lib/context.mjs';
import { handle } from '../../adapters/claude/hooks/events/pretool.mjs';
import { A, accepted, cleanEnv, commitAll, must, scaffold } from '../lib/harness.mjs';
import { tempDir } from '../lib/tempdir.mjs';
import { runHook } from './harness.mjs';

const RUN = '.agents/runs/LC';
const EXEMPT = ['src/menu.test.mjs', 'package.json', 'migrations/20260101000000_add_menu.mjs', 'notes.txt'];
const SCOPE = ['impl.txt', 'extra.txt', 'src/ölçü.txt', ...EXEMPT];
/** @type {string} */ let base = '';
/** @type {string} */ let frozen = '';
/** @type {string} */ let template = '';
let n = 0;

/** @param {string} d @param {string} f @param {string} t */
const wr = (d, f, t) => { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), t); };

before(() => {
  base = realpathSync.native(tempDir('red-notice-'));
  const d = scaffold({ fresh: true });
  for (const f of SCOPE) wr(d, f, f === 'package.json' ? '{ "name": "menu", "version": "1.0.0" }\n' : 'x\n');
  const scope = SCOPE.flatMap((p) => [`  - path: ${p}`, '    criteria: [AC-1]', ...(p === 'notes.txt' ? ['    tdd_exemption: release notes text without executable behaviour to test'] : [])]);
  wr(d, `${RUN}/PLAN.md`, `${['---', 'scope:', ...scope, '---', '# Plan', '', '## Assumptions', 'none', '', '## Architecture', 'one storage map; no new module'].join('\n')}\n`);
  commitAll(d, 'the project at the run base');
  must(d, ['classify', 'LC', 'COMPLEX']);
  must(d, ['baseline', 'LC']);
  appendFileSync(path.join(d, RUN, 'EVIDENCE.md'), 'discovered\n');
  appendFileSync(path.join(d, RUN, 'PLAN.md'), 'planned\n');
  must(d, ['freeze', 'LC'], { bind: true });
  cpSync(new URL('../../control-plane/agents/owns.conf', import.meta.url), path.join(d, '.agents/owns.conf'));
  mkdirSync(path.join(d, '.agents/local/windows'), { recursive: true });
  for (const a of ['i1', 'i2']) writeFileSync(path.join(d, '.agents/local/windows', a), 'W\n');
  frozen = path.join(base, 'frozen'); cpSync(d, frozen, { recursive: true });
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  template = d;
});
after(() => { rmSync(base, { recursive: true, force: true }); });

/** A fresh copy of the run at IMPLEMENTING. */
function project() { const d = path.join(base, `p${++n}`); cpSync(template, d, { recursive: true }); return d.replaceAll('\\', '/'); }

const IMPL = { agent_type: 'proofline-implementer', agent_id: 'i1' };
/**
 * One PreToolUse call. @param {string} d @param {string} tool @param {Record<string, unknown>} input
 * @param {{ who?: Record<string, string>, session?: string, rt?: string, env?: Record<string, string> }} [o] @returns {Promise<{ note: string, deny: string }>}
 */
async function call(d, tool, input, o = {}) {
  const raw = Buffer.from(JSON.stringify({ cwd: d, session_id: o.session ?? 's1', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, ...(o.who ?? IMPL) }));
  const ctx = await buildContext('pretool', o.rt ?? 'claude', raw, cleanEnv({ CLAUDE_PROJECT_DIR: d, ...o.env }));
  assert.ok(ctx);
  try {
    const out = (await handle(ctx)) ?? '';
    if (out === '') return { note: '', deny: '' };
    const h = JSON.parse(out).hookSpecificOutput;
    assert.equal(h.hookEventName, 'PreToolUse');
    if (h.additionalContext !== undefined) assert.deepEqual(Object.keys(h).sort(), ['additionalContext', 'hookEventName'], 'the notice carries no decision');
    return { note: h.additionalContext ?? '', deny: h.permissionDecisionReason ?? '' };
  } finally { finish(ctx); }
}
/** @param {string} p */
const edit = (p) => ({ file_path: p, old_string: 'x', new_string: 'y' });
/** The paths a notice names. @param {string} note */
const named = (note) => (note === '' ? [] : note.slice(note.indexOf('no RED record yet: ') + 19).split('. The RED')[0].split(' '));
/** The worker-evidence record of RED. @param {string} d @param {string} target @param {Record<string, string>} [env] */
const red = (d, target, env = {}) => accepted(A(d, ['worker-evidence', 'LC', 'RED', 'fail'], { role: 'implementer', env, input: `command: go test ./...\ntarget: ${target}\nexpected_failure: lookup returns undefined instead of the stored value\n` }), 'RED');

test('552 AC-4: the first edit of a scope path without RED is told, with the recording command, and refused nothing; the same path is not told twice in one session', async () => {
  const d = project();
  const a = await call(d, 'Edit', edit('impl.txt'));
  assert.equal(a.deny, '');
  assert.deepEqual(named(a.note), ['impl.txt'], a.note);
  assert.match(a.note, /target: impl\.txt\\n.*agent\.sh worker-evidence LC RED fail/);
  assert.equal((await call(d, 'Edit', edit(`${d}/impl.txt`))).note, '', 'once per path');
  assert.deepEqual(named((await call(d, 'Edit', edit('extra.txt'))).note), ['extra.txt'], 'another path is told');
  assert.deepEqual(named((await call(d, 'Edit', edit('impl.txt'), { who: { ...IMPL, agent_id: 'i2' } })).note), ['impl.txt'], 'another implementer is told');
  assert.deepEqual(named((await call(d, 'Edit', edit('impl.txt'), { session: 's2' })).note), ['impl.txt'], 'another session is told');
  assert.ok(!existsSync(path.join(d, RUN, 'worker-evidence')), 'the notice records no evidence');
});

test('552 AC-4: every file tool and a shell write is covered', async () => {
  const d = project();
  let s = 0;
  for (const [tool, input] of /** @type {Array<[string, Record<string, unknown>]>} */ ([
    ['Write', { file_path: 'impl.txt', content: 'y\n' }],
    ['MultiEdit', { file_path: 'impl.txt', edits: [{ old_string: 'x', new_string: 'y' }] }],
    ['NotebookEdit', { notebook_path: 'impl.txt', new_source: 'y' }],
    ['Bash', { command: 'echo y > impl.txt' }],
  ])) {
    const r = await call(d, tool, input, { session: `t${s++}` });
    assert.deepEqual(named(r.note), ['impl.txt'], `${tool}: ${JSON.stringify(r)}`);
  }
  assert.equal((await call(d, 'Bash', { command: 'cat impl.txt' }, { session: 'rd' })).note, '', 'a read is no write');
  assert.equal((await call(d, 'Read', { file_path: 'impl.txt' }, { session: 'rd' })).note, '');
});

test('552 AC-4: a dispatched Codex implementer gets the notice for apply_patch and shell, all paths of the patch in one notice', async () => {
  const d = project();
  const o = { who: {}, rt: 'codex', env: { AGENT_ROLE: 'implementer' } };
  const patch = '*** Begin Patch\n*** Update File: impl.txt\n@@\n-x\n+y\n*** Update File: src/menu.test.mjs\n@@\n-x\n+y\n*** Update File: extra.txt\n@@\n-x\n+y\n*** End Patch\n';
  const r = await call(d, 'apply_patch', { command: patch }, o);
  assert.equal(r.deny, '');
  assert.deepEqual(named(r.note), ['impl.txt', 'extra.txt'], r.note);
  assert.equal((await call(d, 'apply_patch', { command: patch }, o)).note, '');
  assert.deepEqual(named((await call(d, 'Bash', { command: 'echo y > impl.txt' }, { ...o, session: 's2' })).note), ['impl.txt']);
});

test('552 AC-4: the real hook process prints the notice for both runtimes and ends with status 0', async () => {
  const d = project();
  for (const runtime of ['claude', 'codex']) {
    const r = await runHook('node', d, 'pretool', { hook_event_name: 'PreToolUse', tool_name: 'apply_patch', session_id: runtime, tool_input: { command: '*** Begin Patch\n*** Update File: impl.txt\n@@\n-x\n+y\n*** End Patch\n' } }, { runtime, env: { AGENT_ROLE: 'implementer' } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(named(JSON.parse(r.stdout).hookSpecificOutput.additionalContext), ['impl.txt'], runtime);
  }
});

test('552 AC-4: a path with its RED, test code, a manifest, a migration file, an exempted path and a run file are not told', async () => {
  const d = project();
  for (const f of [...EXEMPT, `${RUN}/scratch/a.txt`]) assert.deepEqual(await call(d, 'Edit', edit(f)), { note: '', deny: '' }, f);
  for (const f of [...EXEMPT, 'extra.txt']) appendFileSync(path.join(d, f), '\n');
  assert.match(red(d, 'impl.txt').out, /without a RED record yet \(A474[^)]*\): extra\.txt; /, 'the A474 notice of the record names by the same rule');
  assert.equal((await call(d, 'Edit', edit('impl.txt'))).note, '', 'RED is recorded');
  assert.deepEqual(named((await call(d, 'Edit', edit('extra.txt'))).note), ['extra.txt'], 'the RED of one path covers no other');
});

test('552 AC-4: the lead, another role, a refused write and a run that is not IMPLEMENTING get no notice, and the refusals are unchanged', async () => {
  const d = project();
  for (const who of [{}, { agent_type: 'proofline-reviewer', agent_id: 'r1' }]) {
    const r = await call(d, 'Edit', edit('impl.txt'), { who: /** @type {Record<string, string>} */ (who) });
    assert.equal(r.note, ''); assert.notEqual(r.deny, '', 'refused as before');
  }
  const out = await call(d, 'Edit', edit('elsewhere.txt'));
  assert.match(out.deny, /outside the paths role implementer owns/); assert.equal(out.note, '');
  const mixed = await call(d, 'Bash', { command: 'echo y > impl.txt; echo y > elsewhere.txt' });
  assert.match(mixed.deny, /outside the paths role implementer owns/);
  assert.deepEqual(named((await call(d, 'Edit', edit('impl.txt'))).note), ['impl.txt'], 'a refused call does not use up the notice');
  assert.deepEqual(await call(frozen.replaceAll('\\', '/'), 'Edit', edit('impl.txt')), { note: '', deny: '' }, 'no evidence can be recorded before IMPLEMENTING');
});

test('552 AC-4: a non-ASCII path is named and told once; the markers of an earlier run go; an unreadable run stops no write', async () => {
  const d = project();
  wr(d, '.agents/local/red-notice/OLD.s1-i1', 'impl.txt\n');
  const r = await call(d, 'Edit', edit('src/ölçü.txt'));
  assert.equal(named(r.note).length, 1, r.note);
  assert.ok(!existsSync(path.join(d, '.agents/local/red-notice/OLD.s1-i1')));
  assert.equal(readFileSync(path.join(d, '.agents/local/red-notice/LC.s1-i1'), 'utf8'), 'src/ölçü.txt\n');
  assert.equal((await call(d, 'Edit', edit('src/ölçü.txt'))).note, '');
  rmSync(path.join(d, RUN, 'RUN.yaml'));
  assert.deepEqual(await call(d, 'Edit', edit('impl.txt')), { note: '', deny: '' });
});

test('552 AC-4: a write after a RED of a Codex session does not search the sessions folder; the full check still does', async () => {
  const d = project();
  const sessions = path.join(base, 'sessions');
  wr(sessions, 'other.jsonl', '{"id":"another-session"}\n');
  red(d, 'impl.txt', { CODEX_SESSION_ID: 'red-session-552' });
  assert.match(readFileSync(path.join(d, RUN, 'worker-evidence/RED-1.yaml'), 'utf8'), /^codex_session_id: "red-session-552"$/m);
  // the folder does not hold the session: a lookup would call the RED invalid and give the notice
  const env = { CODEX_SESSION_DIR: sessions };
  assert.deepEqual(await call(d, 'Edit', edit('impl.txt'), { env }), { note: '', deny: '' }, 'no lookup at the write');
  appendFileSync(path.join(d, 'impl.txt'), '\n');
  assert.match(red(d, 'src/menu.test.mjs', env).out, /without a RED record yet \(A474[^)]*\): impl\.txt; /, 'the record commands still look the session up');
});

test('552 AC-4: a marker that cannot be stored gives no notice, and a broken or missing notice module denies no write', async () => {
  const d = project();
  wr(d, '.agents/local/red-notice', 'a file where the folder should be\n');
  assert.deepEqual(await call(d, 'Edit', edit('impl.txt')), { note: '', deny: '' });
  const hooks = path.join(base, 'broken/adapters/claude/hooks');
  cpSync(new URL('../../adapters/claude/hooks', import.meta.url), hooks, { recursive: true });
  const mod = path.join(hooks, 'guards/rednotice.mjs');
  const ask = (/** @type {string} */ p) => spawnSync(process.execPath, [path.join(hooks, 'proofline-hook.mjs'), 'pretool', 'claude'], {
    cwd: d, encoding: 'utf8', env: cleanEnv({ CLAUDE_PROJECT_DIR: d }), input: JSON.stringify({ cwd: d, session_id: 'b', hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: edit(p), ...IMPL }),
  });
  rmSync(path.join(d, '.agents/local/red-notice'));
  assert.match(ask('impl.txt').stdout, /A494/, 'the copied hook gives the notice');
  for (const breakIt of [() => writeFileSync(mod, 'export const = ;\n'), () => rmSync(mod)]) {
    breakIt();
    const r = ask('extra.txt');
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
    assert.match(ask('elsewhere.txt').stdout, /"permissionDecision":"deny"/, 'the guards still refuse');
  }
});

// @ts-check
// A235 (#181): the per-step tool record `.agents/local/metrics/tools.jsonl`, written by the control plane from the runtime's session log at `submit`.
// The reader is tested with absolute known answers on a synthetic log (the shapes were taken from real Claude Code transcripts); the writer with the
// `metrics: off`, null-visible and string-reduction rules of `records.jsonl` (A80).
import assert from 'node:assert/strict';
import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { metricsStep } from '../../control-plane/agents/scripts/core/resultutil.mjs';
import { denialClass, readToolStats, refusedCommand, toolsRecord } from '../../control-plane/agents/scripts/core/toolstats.mjs';
import { makeProject, memoryIo, repo } from './helpers.mjs';

/** @param {unknown[]} entries */
const jsonl = (entries) => `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`;
const use = (/** @type {string} */ id, /** @type {string} */ name, input = {}) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const res = (/** @type {string} */ id, /** @type {unknown} */ content) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });

/** @param {string} dir @param {unknown[]} entries */
function writeLog(dir, entries) { const f = path.join(dir, 'session.jsonl'); writeFileSync(f, jsonl(entries)); return f; }

const DENY = 'PreToolUse:Bash hook error: proofline: a model command never starts Node on the control plane';

describe('readToolStats', () => {
  test('counts calls and result bytes per tool; a duplicated entry (api-request-blob) counts once; a denied call is counted apart', () => {
    const dir = makeProject();
    const f = writeLog(dir, [
      { type: 'user', message: { role: 'user', content: 'go' } },
      use('t1', 'Bash', { command: 'ls' }),
      { type: 'api-request-blob', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cd x && ls' } }] } },
      res('t1', 'abcde'),
      use('t2', 'Read', { file_path: '/a' }),
      res('t2', [{ type: 'text', text: 'héllo' }, { type: 'image', source: {} }]),
      use('t3', 'Bash', { command: 'node core' }),
      res('t3', DENY),
      use('t4', 'Bash', { command: 'sleep' }),
    ]);
    const s = readToolStats(f);
    assert.equal(s.log, 'ok');
    assert.equal(s.calls, 4);
    assert.equal(s.resultBytes, 5 + 6 + Buffer.byteLength(DENY));
    assert.equal(s.denied, 1);
    assert.deepEqual(s.denials, { 'a-model-command-never-starts-on-the-control': 1 });
    assert.deepEqual(s.byTool, { Bash: { calls: 3, bytes: 5 + Buffer.byteLength(DENY) }, Read: { calls: 1, bytes: 6 } });
  });
  test('tool names are reduced to [A-Za-z0-9._+:-] and at most 40 distinct names are kept (the rest is "other")', () => {
    const dir = makeProject();
    const e = [use('a', 'we ird"name\n'), res('a', 'x'), use('a2', 'we ird"name\n'), res('a2', 'x')];
    for (let i = 0; i < 45; i++) e.push(use(`m${i}`, `mcp__s__t${i}`), res(`m${i}`, 'y'));
    const s = readToolStats(writeLog(dir, e));
    assert.ok('weirdname' in (s.byTool ?? {}));
    assert.equal(Object.keys(s.byTool ?? {}).length, 41);
    assert.equal(s.byTool?.other.calls, 6);
    assert.equal(s.calls, 47);
  });
  test('an unreadable log, a missing file and a malformed line give a visible failure, never zero', () => {
    const dir = makeProject();
    assert.deepEqual({ ...readToolStats(path.join(dir, 'nope.jsonl')) }, { log: 'unreadable', calls: null, resultBytes: null, denied: null, byTool: null, reason: 'read-error' });
    const f = path.join(dir, 'bad.jsonl');
    writeFileSync(f, `${JSON.stringify(use('a', 'Bash'))}\n{not json}\n${JSON.stringify(res('a', 'x'))}\n`);
    assert.equal(readToolStats(f).log, 'malformed');
    assert.equal(readToolStats(f).calls, null);
  });
  test('a half-written last line (the session is still running) is ignored, not an error', () => {
    const dir = makeProject();
    const f = path.join(dir, 'live.jsonl');
    writeFileSync(f, `${JSON.stringify(use('a', 'Bash'))}\n${JSON.stringify(res('a', 'xyz'))}\n{"type":"assistant","message":{"content":[{"type":"tool_u`);
    const s = readToolStats(f);
    assert.equal(s.log, 'ok'); assert.equal(s.calls, 1); assert.equal(s.resultBytes, 3);
  });
});

describe('tools.jsonl record', () => {
  /** @param {string} cfg */
  function ctxOf(cfg = 'canonical_branch: main\n') {
    const root = makeProject(cfg);
    const { io } = memoryIo(root);
    return { root, ctx: new Context(io, io.scriptPath ?? '') };
  }
  const fileOf = (/** @type {string} */ root) => path.join(root, '.agents/local/metrics/tools.jsonl');

  test('one line per call: schema, keys in a fixed order, no model text, strings reduced', () => {
    const { root, ctx } = ctxOf();
    const log = writeLog(root, [use('a', 'Bash', { command: 'SECRET-COMMAND-TEXT' }), res('a', 'SECRET-OUTPUT'), use('b', 'Read'), res('b', 'zz')]);
    toolsRecord(ctx, { task: 'T-1', role: 'reviewer', focus: 'rules+tests', gate: 'REVIEW_SMALL', runtime: 'claude', log });
    const text = readFileSync(fileOf(root), 'utf8');
    assert.ok(!text.includes('SECRET'));
    const o = JSON.parse(text);
    assert.deepEqual(Object.keys(o), ['schema', 'kind', 'time', 'task', 'role', 'focus', 'gate', 'runtime', 'log', 'calls', 'result_bytes', 'denied', 'denials', 'refused', 'by_tool', 'reason']);
    assert.equal(o.schema, 'proofline.tools/1'); assert.equal(o.kind, 'step');
    assert.match(o.time, /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$/);
    assert.deepEqual([o.task, o.role, o.focus, o.gate, o.runtime, o.log, o.calls, o.result_bytes, o.denied], ['T-1', 'reviewer', 'rules+tests', 'REVIEW_SMALL', 'claude', 'ok', 2, 15, 0]);
    assert.deepEqual(o.by_tool, { Bash: { calls: 1, bytes: 13 }, Read: { calls: 1, bytes: 2 } });
    toolsRecord(ctx, { task: 'T"-1\n', role: 'a b', focus: '', gate: '', runtime: 'claude', log });
    const last = JSON.parse(readFileSync(fileOf(root), 'utf8').trim().split('\n').pop() ?? '');
    assert.equal(last.task, 'T-1'); assert.equal(last.role, 'ab'); assert.equal(last.focus, null); assert.equal(last.gate, null);
  });
  test('a runtime without a readable log writes a record whose counts are null and whose log field says why', () => {
    const { root, ctx } = ctxOf();
    toolsRecord(ctx, { task: 'T-1', role: 'qa', focus: '', gate: 'QA', runtime: 'other', log: '' });
    toolsRecord(ctx, { task: 'T-1', role: 'qa', focus: '', gate: 'QA', runtime: 'claude', log: path.join(root, 'missing.jsonl') });
    const [a, b] = readFileSync(fileOf(root), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual([a.log, a.calls, a.result_bytes, a.denied, a.by_tool], ['no-log', null, null, null, null]);
    assert.deepEqual([b.log, b.calls, b.by_tool], ['unreadable', null, null]);
  });
  test('metrics: off writes nothing; records.jsonl keeps its format', () => {
    const { root, ctx } = ctxOf('canonical_branch: main\nmetrics: off\n');
    toolsRecord(ctx, { task: 'T-1', role: 'qa', focus: '', gate: 'QA', runtime: 'claude', log: '' });
    assert.ok(!existsSync(fileOf(root)));
  });
  test('metricsStep (the step of submit) writes the tools record next to the step record, from line 1 of the .started file', () => {
    const { root, ctx } = ctxOf();
    mkdirSync(path.join(root, '.agents/local/submissions'), { recursive: true });
    const log = writeLog(root, [use('a', 'Bash'), res('a', 'hello'), { type: 'assistant', message: { id: 'msg_01', role: 'assistant', content: [], usage: { input_tokens: 5, output_tokens: 7 } } }]);
    writeFileSync(path.join(root, '.agents/local/submissions/tok.started'), `${log}\n${Math.floor(Date.now() / 1000)}\n`);
    ctx.env.PROOFLINE_DISPATCH_RUNTIME = 'claude';
    metricsStep(ctx, 'T-1', 'verifier', '', 'pass', 'tok');
    const t = JSON.parse(readFileSync(fileOf(root), 'utf8').trim());
    assert.deepEqual([t.task, t.role, t.gate, t.runtime, t.log, t.calls, t.result_bytes], ['T-1', 'verifier', 'VERIFY', 'claude', 'ok', 1, 5]);
    const step = JSON.parse(readFileSync(path.join(root, '.agents/local/metrics/records.jsonl'), 'utf8').trim());
    assert.equal(step.schema, 'proofline.metrics/1');
    assert.equal(Object.keys(step).length, 20);
  });
  test('metricsStep (A261, platform win32): a POSIX-looking absolute log path is not a local drive path, so neither the token read nor the tool record opens it; on this host the same log is read', { skip: process.platform === 'win32' ? 'a Windows host has no absolute path that win32 refuses and the host still opens (every absolute temp path is a drive path), so the premise that the same log is read here cannot be made; the UNC test below covers the refusal there' : false }, () => {
    const { root, ctx } = ctxOf();
    mkdirSync(path.join(root, '.agents/local/submissions'), { recursive: true });
    const log = writeLog(root, [use('a', 'Bash'), res('a', 'hello'), { type: 'assistant', message: { id: 'msg_01', role: 'assistant', content: [], usage: { input_tokens: 5, output_tokens: 7 } } }]);
    writeFileSync(path.join(root, '.agents/local/submissions/tok.started'), `${log}\n${Math.floor(Date.now() / 1000)}\n`);
    ctx.env.PROOFLINE_DISPATCH_RUNTIME = 'claude';
    metricsStep(ctx, 'T-1', 'verifier', '', 'pass', 'tok', 'win32');
    const t = JSON.parse(readFileSync(fileOf(root), 'utf8').trim());
    const step = JSON.parse(readFileSync(path.join(root, '.agents/local/metrics/records.jsonl'), 'utf8').trim());
    assert.deepEqual([t.log, t.calls, step.tokens_in], ['no-log', null, null], 'win32: not read, by either guard');
    metricsStep(ctx, 'T-1', 'verifier', '', 'pass', 'tok');
    const lines = readFileSync(path.join(root, '.agents/local/metrics/records.jsonl'), 'utf8').trim().split('\n');
    assert.equal(JSON.parse(lines[lines.length - 1]).tokens_in, 5, 'this host: read');
  });
  test('metricsStep (A261): a session-log path that is not an absolute local path is never read; the tool record says no-log (a relative path, a UNC-looking path)', () => {
    const { root: r0 } = ctxOf();
    // Windows: the temporary folder can be on another drive than the working directory, where path.relative answers an ABSOLUTE path; the log is then made inside the checkout (git-ignored)
    const near = path.join(repo, 'tests/core/.fake-tools', `toolstats-${process.pid}`);
    if (process.platform === 'win32') { mkdirSync(near, { recursive: true }); after(() => { rmSync(near, { recursive: true, force: true }); }); }
    const real = writeLog(process.platform === 'win32' ? near : r0, [use('a', 'Bash'), res('a', 'hello')]);   // a readable log, named by a path RELATIVE to the working directory: it exists, yet must not be read
    const rel = path.relative(process.cwd(), real);
    assert.ok(!path.isAbsolute(rel), `premise: the relative sample is relative (${rel})`);
    for (const tp of [rel, '\\\\srv\\share\\session.jsonl']) {
      const { root, ctx } = ctxOf();
      mkdirSync(path.join(root, '.agents/local/submissions'), { recursive: true });
      writeFileSync(path.join(root, '.agents/local/submissions/tok.started'), `${tp}\n${Math.floor(Date.now() / 1000)}\n`);
      ctx.env.PROOFLINE_DISPATCH_RUNTIME = 'claude';
      metricsStep(ctx, 'T-1', 'verifier', '', 'pass', 'tok');
      const t = JSON.parse(readFileSync(fileOf(root), 'utf8').trim());
      assert.deepEqual([t.log, t.calls], ['no-log', null], tp);
    }
  });
});

describe('fix round 1 (A235)', () => {
  test('T1: a tool named __proto__ is kept as a plain key, so by_tool sums to calls', () => {
    const dir = makeProject();
    const s = readToolStats(writeLog(dir, [use('a', '__proto__'), res('a', 'xy'), use('b', 'Bash'), res('b', 'z')]));
    assert.equal(s.calls, 2);
    assert.deepEqual(Object.keys(s.byTool ?? {}).sort(), ['Bash', '__proto__']);
    assert.equal(Object.values(s.byTool ?? {}).reduce((a, e) => a + e.calls, 0), s.calls);
  });
  test('T2: a 5 MB tool name and long identifiers are cut to 64 characters; a line stays under 5 KB', () => {
    const { root, ctx } = (() => { const r = makeProject(); const { io } = memoryIo(r); return { root: r, ctx: new Context(io, io.scriptPath ?? '') }; })();
    const log = writeLog(root, [use('a', 'N'.repeat(5 * 1024 * 1024)), res('a', 'x')]);
    const long = 'L'.repeat(5000);
    toolsRecord(ctx, { task: long, role: long, focus: long, gate: long, runtime: long, log });
    const line = readFileSync(path.join(root, '.agents/local/metrics/tools.jsonl'), 'utf8');
    assert.ok(line.length < 5000, `${line.length}`);
    const o = JSON.parse(line);
    assert.equal(o.task.length, 64);
    assert.equal(Object.keys(o.by_tool)[0].length, 64);
  });
  test('T3: a log over 128 MiB is unreadable (null counts), without being read', () => {
    const dir = makeProject();
    const f = path.join(dir, 'big.jsonl');
    const fd = openSync(f, 'w'); ftruncateSync(fd, 128 * 1024 * 1024 + 1); closeSync(fd);
    assert.deepEqual({ ...readToolStats(f) }, { log: 'unreadable', calls: null, resultBytes: null, denied: null, byTool: null, reason: 'too-large' });
  });
  test('T4: a non-string tool name does not throw; a reader that throws gives an unreadable record', () => {
    const { root, ctx } = (() => { const r = makeProject(); const { io } = memoryIo(r); return { root: r, ctx: new Context(io, io.scriptPath ?? '') }; })();
    const log = writeLog(root, [{ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: { toString: 1 }, input: {} }] } }, res('a', 'x')]);
    const s = readToolStats(log);
    assert.equal(s.log, 'ok'); assert.equal(s.calls, 1);
    assert.deepEqual(Object.keys(s.byTool ?? {}), ['?']);
    toolsRecord(ctx, { task: 'T-1', role: 'qa', focus: '', gate: 'QA', runtime: 'claude', log: root });   // a directory: the read throws
    const o = JSON.parse(readFileSync(path.join(root, '.agents/local/metrics/tools.jsonl'), 'utf8').trim().split('\n').pop() ?? '');
    assert.equal(o.log, 'unreadable'); assert.equal(o.calls, null);
  });
});

describe('A416 refused commands (issue 410 AC-4)', () => {
  test('a refused Bash command keeps its first 120 characters, credentials masked; an allowed command, a result and another tool keep nothing; the last 16 are kept', () => {
    const { root, ctx } = (() => { const r = makeProject(); const { io } = memoryIo(r); return { root: r, ctx: new Context(io, io.scriptPath ?? '') }; })();
    const long = `gh issue view 408 -R o/proofline --json body --jq .body | head -60 | cut -c1-360; echo ${'x'.repeat(10)} ${'y '.repeat(80)}`;
    const e = [
      use('a', 'Bash', { command: 'ALLOWED-COMMAND-TEXT' }), res('a', 'ALLOWED-OUTPUT'),
      use('b', 'Bash', { command: long }), res('b', DENY),
      use('c', 'Bash', { command: 'GH_TOKEN=ghp_secretvalue curl -H "Authorization: Bearer abc.def" --api-key=k1 x\ny' }), res('c', DENY),
      use('d', 'Write', { file_path: '/WRITE-TARGET' }), res('d', 'PreToolUse:Write hook error: proofline: outside'),
    ];
    for (let i = 0; i < 20; i++) e.push(use(`n${i}`, 'Bash', { command: `ls n${i}` }), res(`n${i}`, DENY));
    const log = writeLog(root, e);
    const s = readToolStats(log);
    assert.equal(s.denied, 23);
    assert.equal(s.refused?.length, 16);
    assert.deepEqual(s.refused?.slice(-2), ['ls n18', 'ls n19']);
    const few = readToolStats(writeLog(root, e.slice(0, 8)));
    assert.deepEqual(few.refused, [long.slice(0, 120), 'GH_TOKEN=*** curl -H "Authorization: *** ***" --api-key=*** x y']);
    toolsRecord(ctx, { task: 'T-1', role: 'implementer', focus: '', gate: '', runtime: 'claude', log: writeLog(root, e.slice(0, 8)) });
    const text = readFileSync(path.join(root, '.agents/local/metrics/tools.jsonl'), 'utf8');
    for (const secret of ['ALLOWED', 'WRITE-TARGET', 'ghp_secretvalue', 'abc.def', 'k1 ']) assert.ok(!text.includes(secret), secret);
    assert.deepEqual(JSON.parse(text).refused, few.refused);
    assert.equal(refusedCommand(`git show ${'a'.repeat(40)}:x`), 'git show ***:x');
    // review round 1 of A416: more credential spellings
    for (const [c, want] of [
      ['git clone https://bob:hunter2@host/r.git', 'git clone https://***@host/r.git'], ['curl -u bob:hunter2 https://h', 'curl -u *** https://h'],
      ["curl --user 'bob:hunter2' h", 'curl --user *** h'], ['sshpass -p hunter2 ssh h', 'sshpass -p *** ssh h'], ['mysql -uroot -phunter2 db', 'mysql -uroot -p*** db'],
      ['psql --password=hunter2 x', 'psql --password=*** x'], ['gh x --token hunter2 y', 'gh x --token *** y'], ['tool --api-token=hunter2', 'tool --api-token=***'],
    ]) { assert.equal(refusedCommand(c), want, c); assert.ok(!refusedCommand(c).includes('hunter2'), c); }
    assert.equal(refusedCommand('mkdir -p x && ls -p y'), 'mkdir -p x && ls -p y');
  });
});

describe('C8a denialClass', () => {
  test('keeps the fixed prose of the rule, drops everything a model typed, and never returns an empty class', () => {
    assert.equal(denialClass('PreToolUse:Bash hook error: proofline: merging a pull request goes only through `proofline merge 7` (A136) | Instead: x'), 'merging-a-pull-request-goes-only-through');
    // the bracketed command, quoted and parenthesised values, paths and mixed-case identifiers never reach the record
    assert.equal(denialClass('PreToolUse:Bash hook error: [curl -H "Authorization: hunter2" https://x/y]: proofline: the command writes \'/home/u/sk-secretvalue\' (token=abc): outside the project'), 'the-command-writes-outside-the-project');
    // a plain lower-case word the hook echoes unquoted (a bare file name, a token-like word) is not the hook's prose and never reaches the record
    assert.equal(denialClass('PreToolUse:Write hook error: proofline: Write zxqvbn is outside the paths role implementer owns'), 'is-outside-the-paths-role-implementer-owns');
    assert.equal(denialClass('PreToolUse:Bash hook error: proofline: the command writes secretsauce hunter2 outside the project'), 'the-command-writes-outside-the-project');
    assert.equal(denialClass('PreToolUse:Bash hook error: proofline: zxqvbn secretsauce'), 'no-reason');
    assert.equal(denialClass('PreToolUse:Bash hook error: '), 'no-reason');
    assert.equal(denialClass('PreToolUse:Bash hook error: proofline: Sk9QweRtY /tmp/x 42'), 'no-reason');
    assert.equal(denialClass('PreToolUse:Bash hook error: proofline: git hook bypass is never allowed per A41'), 'git-hook-bypass-is-never-allowed-A41');
    assert.ok(denialClass(`PreToolUse:Bash hook error: proofline: ${'word '.repeat(500)}`).length <= 64);
  });
  test('the word list is the one derived from the hook text (a changed hook sentence needs `node tests/ci/denial-words.mjs`), and holds no file name, path or value', async () => {
    const { derive, render } = await import('../ci/denial-words.mjs');
    const { DENIAL_WORDS } = await import('../../control-plane/agents/scripts/core/denialwords.mjs');
    assert.deepEqual([...DENIAL_WORDS], derive());
    assert.equal(readFileSync(path.join(repo, 'control-plane/agents/scripts/core/denialwords.mjs'), 'utf8'), render(derive()));
    for (const w of DENIAL_WORDS) assert.match(w, /^[a-z]+(?:-[a-z]+)*$/);
    for (const w of ['zxqvbn', 'hunter', 'secretsauce', 'readme', 'password']) assert.ok(!DENIAL_WORDS.has(w), w);
    for (const w of ['awk', 'gawk', 'mawk', 'nawk', 'sed', 'gsed']) assert.ok(!DENIAL_WORDS.has(w), `${w}: the no-shell-logic check refuses a text tool named as a string`);
  });
  test('the denials table of a step counts classes, keeps at most 8 and sums the rest as other', () => {
    const dir = makeProject();
    /** @type {unknown[]} */ const entries = [];
    for (let i = 0; i < 10; i++) {
      const word = ['outside', 'project', 'command', 'writes', 'never', 'allowed', 'role', 'owns', 'paths', 'implementer'][i] ?? 'a';
      for (let k = 0; k <= i; k++) { entries.push(use(`u${i}-${k}`, 'Bash')); entries.push(res(`u${i}-${k}`, `PreToolUse:Bash hook error: proofline: ${word}`)); }
    }
    const s = readToolStats(writeLog(dir, entries));
    assert.equal(s.denied, 55);
    assert.equal(Object.keys(s.denials ?? {}).length, 9);
    assert.equal(s.denials?.other, 1 + 2);
    assert.equal(s.denials?.implementer, 10);
  });
});

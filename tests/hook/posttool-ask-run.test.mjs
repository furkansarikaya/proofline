// @ts-check
// Issue 370 item 5: the questions that come up during a run (a specialist's NEEDS_INPUT, the lead's `ask`) reach the user in the runtime's option UI like the batch
// pre-flight (A381): `agent.sh questions` prints one ask= block (AskUserQuestion) and one ask-codex= block (request_user_input) for a question file whose 1 to 4 numbered
// questions are all closed; one tool call answers them all and the PostToolUse hook records the selection as answered_by user, source ui, with the checks of A367
// (exact derived input, the asking session, a fresh tool call id, every answer an accepted form). The written options stay printed as the fallback.
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { buildTemplate, runHook, copyProject, rmSync, join, spawnSync, cleanEnv } from './harness.mjs';

let template = '';
let base = '';
before(() => { template = buildTemplate(); base = tempDir('hook-ask-run-'); });
after(() => { rmSync(template, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

const ONE = 'QUESTIONS:\n1. Which default does an empty key return?\n   options: nil | empty string\n   recommended: nil\n   why: AC-1 depends on it\n';
const TWO = 'QUESTIONS:\n1. Which default does an empty key return?\n   options: nil | empty string\n   recommended: nil\n   why: AC-1 depends on it\n2. Where does the cache live?\n   options: memory | disk | none\n   recommended: memory\n   why: AC-2\n';
const OPEN = 'QUESTIONS:\n1. Which default does an empty key return?\n   options: nil | empty string\n2. What should the error message say?\n   options: the text you want (say which in your answer) | keep the current one\n';

/** @param {string} d @param {string[]} args @param {string} [input] @param {Record<string, string>} [env] */
const agent = (d, args, input = '', env = { CLAUDE_CODE_SESSION_ID: 's1' }) => spawnSync('sh', ['.agents/scripts/agent.sh', ...args], { cwd: d, env: cleanEnv(env), input, encoding: 'utf8' });
/** A project with the question file open. @param {string} q @param {Record<string, string>} [env] */
function asked(q, env) {
  const d = copyProject(template, base);
  const r = agent(d, ['ask', 'LC'], q, env);
  assert.equal(r.status, 0, r.stderr);
  return d;
}
/** The blocks `questions` prints. @param {string} d */
function blocks(d) {
  const out = agent(d, ['questions', 'LC']).stdout;
  const get = (/** @type {string} */ k) => { const l = out.split('\n').find((x) => x.startsWith(`${k}=`)); return l ? JSON.parse(l.slice(k.length + 1)) : null; };
  return { out, claude: get('ask'), codex: get('ask-codex') };
}
const answerFile = (/** @type {string} */ d) => join(d, '.agents/runs/LC/questions/001.answer.md');
const answered = (/** @type {string} */ d) => existsSync(answerFile(d));
/** @param {string} d @param {any} input @param {Record<string, string>} answers @param {Record<string, unknown>} [more] */
const claudePick = (d, input, answers, more = {}) => runHook('node', d, 'posttool', { hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_1', tool_input: input, tool_response: { questions: input.questions, answers, annotations: {} }, ...more });

test('a closed specialist-style question gets ask= and ask-codex= blocks, the recommended form marked, the written options kept', () => {
  const d = asked(ONE);
  const { out, claude, codex } = blocks(d);
  assert.deepEqual(claude, { questions: [{ question: 'Which default does an empty key return?', header: 'Question', multiSelect: false, options: [
    { label: 'nil', description: 'nil (recommended)' }, { label: 'empty string', description: 'empty string' }] }] });
  assert.deepEqual(codex, { questions: [{ id: 'q1', header: 'Question', question: 'Which default does an empty key return?', options: claude.questions[0].options }] });
  assert.match(out, /^ask-use: .*AskUserQuestion.*request_user_input.*fallback: written options/m);
  assert.match(out, /options: nil \| empty string/, 'the written options stay');
  const t = blocks(asked(TWO));
  assert.equal(t.claude.questions.length, 2, 'two closed questions are one tool call');
  assert.deepEqual(t.claude.questions.map((/** @type {any} */ q) => q.header), ['Question 1', 'Question 2']);
  assert.deepEqual(t.codex.questions.map((/** @type {any} */ q) => q.id), ['q1_1', 'q1_2']);
  assert.equal(blocks(asked(OPEN)).claude, null, 'a file with an open question (the user\'s own words) is not offered');
});

test('Claude Code: one selection per question is recorded as the user\'s answer, source ui; a partial or altered answer records nothing', async () => {
  const d = asked(TWO);
  const { claude } = blocks(d);
  const [q1, q2] = claude.questions.map((/** @type {any} */ q) => q.question);
  await claudePick(d, claude, { [q1]: 'nil' });
  assert.ok(!answered(d), 'an answer to one of two questions was recorded');
  const changed = structuredClone(claude); changed.questions[1].options[0].label = 'approve plan';
  await claudePick(d, changed, { [q1]: 'nil', [q2]: 'approve plan' }, { tool_use_id: 'toolu_2' });
  assert.ok(!answered(d), 'an altered block was recorded');
  await claudePick(d, claude, { [q1]: 'nil', [q2]: 'disk, but only maybe' }, { tool_use_id: 'toolu_3' });
  assert.ok(!answered(d), 'a hedged Other text was recorded');
  const r = await claudePick(d, claude, { [q1]: 'empty string', [q2]: 'disk' }, { tool_use_id: 'toolu_4' });
  assert.equal(r.status, 0, r.stderr);
  const a = readFileSync(answerFile(d), 'utf8');
  assert.match(a, /^answered_by: user$/m);
  assert.match(a, /^source: ui$/m);
  assert.match(a, /^> 1\. empty string$/m);
  assert.match(a, /^> 2\. disk$/m);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /recorded as your answer to question 1/);
  const again = await claudePick(d, claude, { [q1]: 'nil', [q2]: 'memory' }, { tool_use_id: 'toolu_4' });
  assert.doesNotMatch(again.stdout, /recorded as your answer/, 'a replay changed the answer');
});

test('Codex: request_user_input answers keyed by q<N>_<k> are recorded; another session or a subagent records nothing', async () => {
  const d = asked(TWO, { CODEX_THREAD_ID: 'thr1' });
  const { codex } = blocks(d);
  /** @param {Record<string, string[]>} ans @param {Record<string, unknown>} [more] */
  const pick = (ans, more = {}) => runHook('node', d, 'posttool', { hook_event_name: 'PostToolUse', session_id: 'thr1', tool_name: 'request_user_input', tool_use_id: 'call_1', tool_input: codex,
    tool_response: JSON.stringify({ answers: Object.fromEntries(Object.entries(ans).map(([k, v]) => [k, { answers: v }])) }), ...more }, { runtime: 'codex' });
  await pick({ q1_1: ['nil'], q1_2: ['memory'] }, { session_id: 'other' });
  assert.ok(!answered(d), 'another session was recorded');
  await pick({ q1_1: ['nil'], q1_2: ['memory'] }, { tool_use_id: 'call_2', agent_id: 'a1', agent_type: 'proofline-implementer' });
  assert.ok(!answered(d), 'a subagent was recorded');
  await pick({ q1_1: ['nil'] }, { tool_use_id: 'call_3' });
  assert.ok(!answered(d), 'a partial answer was recorded');
  const r = await pick({ q1_1: ['nil'], q1_2: ['memory'] }, { tool_use_id: 'call_4' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(answerFile(d), 'utf8'), /^answered_by: user$/m);
  assert.match(readFileSync(answerFile(d), 'utf8'), /^> 1\. nil$/m);
});

test('the typed fallback of a closed question is unchanged: the lead\'s typed answer stays answered_by lead, and --ui from a command line is refused', () => {
  const d = asked(ONE);
  const r = agent(d, ['answer', 'LC', '1', '--ui'], 'nil\n');
  assert.notEqual(r.status, 0);
  assert.ok(!answered(d));
  const typed = agent(d, ['answer', 'LC', '1'], 'nil\n');
  assert.equal(typed.status, 0, typed.stderr);
  assert.match(readFileSync(answerFile(d), 'utf8'), /^answered_by: lead$/m);
});

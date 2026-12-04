// @ts-check
// Issue 420 AC-1: run questions are asked in writing again. The option tool of A367 (AskUserQuestion), A381 (Codex request_user_input, the batch pre-flight) and issue 370 (any closed
// question) is gone: `agent.sh questions` prints the question as written, with no ask= or ask-codex= block, a PostToolUse event of an option tool records nothing, and the shipped
// lead instructions name no option tool. The user's typed reply is recorded by the prompt hook as before. (The batch pre-flight side is tests/core/batch-questions-written.test.mjs.)
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildTemplate, runHook, copyProject, rmSync, join, spawnSync, cleanEnv } from './harness.mjs';
import { repo } from '../core/helpers.mjs';

let template = '';
let base = '';
before(() => { template = buildTemplate(); base = tempDir('hook-written-'); });
after(() => { rmSync(template, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

// the three shapes that used to get an option-tool block: a user-only question, a specialist's closed question, two closed questions in one file
const USER_ONLY = '1. Split the task into smaller ones?\n   USER_ONLY: scope D-1\n   options: "split" (the task-author splits it) | "proceed without splitting" (keep one run) | "stop" (park the task)\n   recommended: split\n';
const LETTERED = 'QUESTIONS:\n1. Which default does an empty key return?\n   options: a) "nil" | b) "empty string"\n   recommended: a\n   why: AC-1 depends on it\n';
const TWO = 'QUESTIONS:\n1. Which default does an empty key return?\n   options: nil | empty string\n   recommended: nil\n2. Where does the cache live?\n   options: memory | disk | none\n   recommended: memory\n';

/** @param {string} d @param {string[]} args @param {string} [input] */
const agent = (d, args, input = '') => spawnSync('sh', ['.agents/scripts/agent.sh', ...args], { cwd: d, env: cleanEnv({ CLAUDE_CODE_SESSION_ID: 's1' }), input, encoding: 'utf8' });
/** A project with the question file open. @param {string} q */
function asked(q) {
  const d = copyProject(template, base);
  const r = agent(d, ['ask', 'LC'], q);
  assert.equal(r.status, 0, r.stderr);
  return d;
}
const answerFile = (/** @type {string} */ d) => join(d, '.agents/runs/LC/questions/001.answer.md');
/** The question as old enough for the user's next message to answer it (no waiting). @param {string} d */
function aged(d) { const q = join(d, '.agents/runs/LC/questions/001.md'); writeFileSync(q, readFileSync(q, 'utf8').replace(/^asked_at: \d+$/m, 'asked_at: 1000')); }

test('questions prints each question as written, numbered with its options, and no ask=, ask-codex= or ask-use: line', () => {
  for (const q of [USER_ONLY, LETTERED, TWO]) {
    const out = agent(asked(q), ['questions', 'LC']).stdout;
    assert.doesNotMatch(out, /^(ask=|ask-codex=|ask-use:)/m, q);
    assert.doesNotMatch(out, /AskUserQuestion|request_user_input|option UI/, q);
    for (const l of q.split('\n').filter((x) => /^[0-9]+\. |^ +options: /.test(x))) assert.ok(out.split('\n').includes(l), `${l} is not printed as written`);
  }
  assert.match(agent(asked(LETTERED), ['questions', 'LC']).stdout, /^1\. Which default[^\n]*\n {3}options: a\) "nil" \| b\) "empty string"$/m);
});

test('an option-tool event records nothing: AskUserQuestion and request_user_input with a well-formed selection', async () => {
  const d = asked(USER_ONLY);
  const input = { questions: [{ question: 'Split the task into smaller ones?', header: 'Scope', multiSelect: false, options: [{ label: 'split', description: 'the task-author splits it' }, { label: 'stop', description: 'park the task' }] }] };
  const claude = await runHook('node', d, 'posttool', { hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_1', tool_input: input, tool_response: { questions: input.questions, answers: { 'Split the task into smaller ones?': 'split' }, annotations: {} } });
  assert.equal(claude.status, 0, claude.stderr);
  assert.equal(claude.stdout, '', 'the hook said something about a selection');
  const codex = await runHook('node', d, 'posttool', { hook_event_name: 'PostToolUse', tool_name: 'request_user_input', tool_use_id: 'call_1', tool_input: { questions: [{ id: 'q1', ...input.questions[0] }] }, tool_response: JSON.stringify({ answers: { q1: { answers: ['split'] } } }) }, { runtime: 'codex' });
  assert.equal(codex.status, 0, codex.stderr);
  assert.ok(!existsSync(answerFile(d)), 'a selection in an option tool was recorded');
  // the command the hook used to run is gone: a typed `--ui` is an unknown option and records nothing
  const ui = agent(d, ['answer', 'LC', '1', '--ui'], 'split\n');
  assert.notEqual(ui.status, 0);
  assert.match(ui.stderr, /unknown option --ui/);
  const bui = agent(d, ['batch-answer', '--ui']);
  assert.notEqual(bui.status, 0);
  assert.ok(!existsSync(answerFile(d)));
});

test('the typed reply is recorded as now: an accepted form of a user-only question, and an option letter of a closed question', async () => {
  const d = asked(USER_ONLY);
  aged(d);
  await runHook('node', d, 'prompt', { hook_event_name: 'UserPromptSubmit', prompt: 'proceed without splitting' });
  const a = readFileSync(answerFile(d), 'utf8');
  assert.match(a, /^answered_by: user$/m);
  assert.match(a, /^> proceed without splitting$/m);
  assert.doesNotMatch(a, /^source: ui$/m);
  const l = asked(LETTERED);
  aged(l);
  await runHook('node', l, 'prompt', { hook_event_name: 'UserPromptSubmit', prompt: 'b' });
  assert.match(readFileSync(answerFile(l), 'utf8'), /^answered_by: user$/m);
});

test('the shipped lead instructions name no option tool for run and batch questions', () => {
  /** @param {string} p @returns {string[]} */
  const files = (p) => (statSync(p).isDirectory() ? readdirSync(p).flatMap((n) => files(path.join(p, n))) : [p]);
  const shipped = ['roles/lead.md', 'control-plane/agents/roles/lead.md', 'control-plane/agents/PROTOCOL.md', 'skills/proofline-lead', 'adapters/claude', 'adapters/codex']
    .flatMap((p) => files(path.join(repo, p))).filter((f) => /\.(md|toml|json|mjs)$/.test(f));
  assert.ok(shipped.length > 10);
  for (const f of shipped) assert.doesNotMatch(readFileSync(f, 'utf8'), /AskUserQuestion|request_user_input|\bask-codex=|\bask-use:/, path.relative(repo, f));
});

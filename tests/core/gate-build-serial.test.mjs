// @ts-check
// A388 (issue 379 AC-4): QA and VERIFY both build the project in the task tree (a build writes its output folder), so the lead's launch of one of them waits while the other
// of the same run still runs (its SubagentStart marker is open). Reviewers work in evidence worktrees and stay parallel. The real hook runs on a real project; no runtime starts.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { copyOf } from '../lib/harness.mjs';
import { H, allowed, denied, fixture, subStart, subStop } from '../enforcement/lib.mjs';

/** PreToolUse of the lead's Agent tool. @param {string} dir @param {string} type */
const launch = (dir, type) => H(dir, 'pretool', JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: dir, tool_name: 'Agent', tool_input: { subagent_type: type, description: 'x', prompt: 'x' } }));

let base = '';
before(() => { base = fixture(); });

test('a running qa holds the verifier launch of the same run; a reviewer still starts; after its stop the verifier starts', () => {
  const d = copyOf(base);
  subStart(d, 'proofline-qa', 'q1');
  const out = launch(d, 'proofline:proofline-verifier');
  denied('verifier while qa runs', out, 'the verifier is not launched');
  assert.match(out, /qa \(q1\) of run LC is still running/);
  assert.match(out, /wait for its result/);
  allowed('reviewer while qa runs', launch(d, 'proofline:proofline-reviewer'));
  allowed('a second qa focus while qa runs', launch(d, 'proofline:proofline-qa'));
  subStop(d, 'proofline-qa', 'q1', true);
  allowed('verifier after the qa stopped', launch(d, 'proofline:proofline-verifier'));
});

test('two launches in one lead message (no SubagentStart between): the first one holds the second, reviewers still start; its start and stop clear the hold', () => {
  const d = copyOf(base);
  allowed('the first launch, qa', launch(d, 'proofline:proofline-qa'));
  const out = launch(d, 'proofline:proofline-verifier');
  denied('the second launch, verifier, in the same message', out, 'the verifier is not launched');
  assert.match(out, /qa of run LC was launched/);
  assert.match(out, /pending-LC-tree/);
  allowed('a second qa focus in the same message', launch(d, 'proofline:proofline-qa'));
  allowed('a reviewer in the same message', launch(d, 'proofline:proofline-reviewer'));
  allowed('the security reviewer in the same message', launch(d, 'proofline:proofline-security-reviewer'));
  subStart(d, 'proofline-qa', 'q1');
  denied('verifier while the started qa runs', launch(d, 'proofline:proofline-verifier'), 'the verifier is not launched');
  subStop(d, 'proofline-qa', 'q1', true);
  allowed('verifier after the qa stopped', launch(d, 'proofline:proofline-verifier'));
  denied('qa in the same message as that verifier', launch(d, 'proofline-qa'), 'the qa is not launched');
});

test('a running verifier holds the qa launch; a marker of another run does not', () => {
  const d = copyOf(base);
  subStart(d, 'proofline-verifier', 'v1');
  const out = launch(d, 'proofline-qa');
  denied('qa while verifier runs', out, 'the qa is not launched');
  assert.match(out, /verifier \(v1\) of run LC is still running/);
  rmSync(path.join(d, '.agents/local/submissions/v1.started'));
  allowed('qa after the marker is removed', launch(d, 'proofline-qa'));
  writeFileSync(path.join(d, '.agents/local/submissions/v2.run'), 'OTHER verifier\n');
  writeFileSync(path.join(d, '.agents/local/submissions/v2.started'), 'x\n1\n');
  allowed('qa while a verifier of another run runs', launch(d, 'proofline-qa'));
});

// A398: a marker counts only while it can still be live. SubagentStop does not run for a subagent the lead stopped with TaskStop, so a marker left by it would hold the other
// launch for ever. The marker's own start epoch (line 2 of `.started`) and the pending marker's file time are set in the past: no test waits.
const sub = (/** @type {string} */ d, /** @type {string} */ f) => path.join(d, '.agents/local/submissions', f);
const ledger = (/** @type {string} */ d) => { try { return readFileSync(path.join(d, '.agents/runs/LC/LEDGER.log'), 'utf8'); } catch { return ''; } };
/** The start epoch the SubagentStart hook recorded (its own clock, line 2 of `.started`). @param {string} d @param {string} token */
const startedAt = (d, token) => Number(readFileSync(sub(d, `${token}.started`), 'utf8').split('\n')[1]);
/** A qa of run LC that started AGO seconds before the hook's recorded start and whose stop hook never ran. @param {string} d @param {string} token @param {number} ago */
const staleQa = (d, token, ago) => {
  subStart(d, 'proofline-qa', token);
  writeFileSync(sub(d, `${token}.started`), `/nowhere/agent-${token}.jsonl\n${startedAt(d, token) - ago}\n`);
};

test('A398: a stopped qa marker older than the longest dispatch timeout does not hold the verifier; it is removed with a ledger note', () => {
  const d = copyOf(base);
  staleQa(d, 'q9', 7300);   // the fixture's largest class timeout is 7200 s
  allowed('verifier past the bound', launch(d, 'proofline:proofline-verifier'));
  assert.equal(existsSync(sub(d, 'q9.started')), false);
  assert.equal(existsSync(sub(d, 'q9.run')), false);
  assert.match(ledger(d), /tree-marker-stale of=qa agent=q9 age_s=\d+ bound_s=7200: removed/);
});

test('A398: a younger marker still holds the verifier, and the message says when it stops counting instead of asking the user to delete a file', () => {
  const d = copyOf(base);
  staleQa(d, 'q8', 100);
  const out = launch(d, 'proofline:proofline-verifier');
  denied('verifier within the bound', out, 'the verifier is not launched');
  assert.match(out, /qa \(q8\) of run LC is still running/);
  assert.match(out, /its marker \.agents\/local\/submissions\/q8\.started stops counting in 7\d{3} s \(A398\)/);
  assert.match(out, /agent\.sh next/);
  assert.doesNotMatch(out, /ask the user|delete it/);
  assert.equal(existsSync(sub(d, 'q8.started')), true);
});

test('A398: a qa marker whose specialist already submitted its result in this start does not hold the verifier; an earlier start\'s result does', () => {
  const d = copyOf(base);
  subStart(d, 'proofline-qa', 'q7');
  writeFileSync(sub(d, 'q7.status'), 'status=ok\ntask=LC\nrole=qa\nresult=PASS\ngate=QA\n');
  allowed('verifier after the qa submitted', launch(d, 'proofline:proofline-verifier'));
  rmSync(sub(d, 'pending-LC-tree'));
  const old = startedAt(d, 'q7') - 600;
  utimesSync(sub(d, 'q7.status'), old, old);   // a resumed qa (B11): the status is from before this start
  denied('verifier while a resumed qa runs', launch(d, 'proofline:proofline-verifier'), 'qa (q7) of run LC is still running');
});

test('A398: a pending launch marker older than its bound is removed; a fresh one (the same lead message) still holds', () => {
  const d = copyOf(base);
  allowed('the first launch, qa', launch(d, 'proofline:proofline-qa'));
  denied('the verifier in the same message', launch(d, 'proofline:proofline-verifier'), 'qa of run LC was launched');
  const old = Math.floor(statSync(sub(d, 'pending-LC-tree')).mtimeMs / 1000) - 400;   // the file's own time, no clock read
  utimesSync(sub(d, 'pending-LC-tree'), old, old);
  allowed('verifier once the qa launch never started', launch(d, 'proofline:proofline-verifier'));
  assert.equal(readFileSync(sub(d, 'pending-LC-tree'), 'utf8'), 'verifier\n');
  assert.match(ledger(d), /tree-marker-stale of=qa marker=pending-LC-tree age_s=\d+ bound_s=300: removed/);
});

test('A398: the lead\'s TaskStop of a running qa clears its markers at once (no SubagentStop follows); a TaskStop of something else changes nothing', () => {
  const d = copyOf(base);
  subStart(d, 'proofline-qa', 'q6');
  const stop = (/** @type {string} */ id) => H(d, 'posttool', JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 's1', cwd: d, tool_name: 'TaskStop', tool_input: { task_id: id }, tool_response: { message: `Successfully stopped task: ${id}` } }));
  assert.doesNotMatch(stop('b123'), /no longer counts/);
  assert.equal(existsSync(sub(d, 'q6.started')), true);
  assert.match(stop('q6'), /the stopped qa \(q6\) no longer counts as running/);
  assert.equal(existsSync(sub(d, 'q6.started')), false);
  assert.equal(existsSync(sub(d, 'q6.run')), false);
  assert.match(ledger(d), /specialist-stopped of=qa agent=q6: TaskStop/);
  allowed('verifier after the qa was stopped', launch(d, 'proofline:proofline-verifier'));
});

test('A398 review: the TaskStop of a running qa leaves the pending marker of a newer qa launch still in flight, so the verifier is still held', () => {
  const d = copyOf(base);
  subStart(d, 'proofline-qa', 'q1');
  allowed('a second qa launch while q1 runs', launch(d, 'proofline:proofline-qa'));
  assert.equal(readFileSync(sub(d, 'pending-LC-tree'), 'utf8'), 'qa\n');
  H(d, 'posttool', JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 's1', cwd: d, tool_name: 'TaskStop', tool_input: { task_id: 'q1' }, tool_response: { message: 'Successfully stopped task: q1' } }));
  assert.equal(existsSync(sub(d, 'q1.started')), false);
  assert.equal(readFileSync(sub(d, 'pending-LC-tree'), 'utf8'), 'qa\n');
  denied('verifier while the second qa is starting', launch(d, 'proofline:proofline-verifier'), 'qa of run LC was launched');
});

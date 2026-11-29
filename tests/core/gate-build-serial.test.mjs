// @ts-check
// A388 (issue 379 AC-4): QA and VERIFY both build the project in the task tree (a build writes its output folder), so the lead's launch of one of them waits while the other
// of the same run still runs (its SubagentStart marker is open). Reviewers work in evidence worktrees and stay parallel. The real hook runs on a real project; no runtime starts.
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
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

// @ts-check
// A427 (issue #424 AC-1): the runtime hook lets the lead's own session run `agent.sh issue-create` during a run (an open run, LC), and refuses it to every subagent role,
// the task author included (the control plane's role gate refuses it too, tests/core/issue-create.test.mjs).
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildTemplate, copyProject, runHook, rmSync } from './harness.mjs';

let withRun = '';
let base = '';
before(() => { withRun = buildTemplate(); base = tempDir('hook-issue-'); });
after(() => { rmSync(withRun, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

/** The hook's refusal reason, or null when it lets the command through. @param {string} dir @param {string} command @param {Record<string, string>} who */
async function pre(dir, command, who) {
  const r = await runHook('node', dir, 'pretool', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...who }, { env: { TMPDIR: '/var/proofline-issue-tmp' } });
  if (r.stdout === '') return null;
  return /** @type {string} */ (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason);
}

const CMD = 'sh .agents/scripts/agent.sh issue-create "Speed up tests/indexing.test.mjs to the 60 s per-file budget" .agents/local/assignments/LC/021-followup.md proofline:todo';

test('agent.sh issue-create: allowed to the lead, refused to the task author, a reviewer and the implementer', async () => {
  const d = copyProject(withRun, base);
  assert.equal(await pre(d, CMD, {}), null, 'the lead was refused');
  for (const agent of ['proofline-task-author', 'proofline-reviewer', 'proofline-implementer']) {
    const why = await pre(d, CMD, { agent_type: agent, agent_id: 'a1' });
    assert.ok(why && /issue-create/.test(why), `${agent}: ${why}`);
  }
});

test('A442 (issue #460): the record of the issues proofline created is the control plane\'s; the hook refuses the lead\'s and a task author\'s write to it, with a run active and without', async () => {
  const d = copyProject(withRun, base);
  const f = '.agents/local/tracker/created.tsv';
  /** @param {string} tool @param {any} input @param {Record<string, string>} who */
  const ask = async (tool, input, who) => {
    const r = await runHook('node', d, 'pretool', { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, ...who }, { env: { TMPDIR: '/var/proofline-issue-tmp' } });
    return r.stdout === '' ? null : /** @type {string} */ (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason);
  };
  for (const active of [true, false]) {
    if (!active) rmSync(`${d}/.agents/local/ACTIVE_RUN`, { force: true });
    for (const who of [{}, { agent_type: 'proofline-task-author', agent_id: 'a1' }]) {
      const label = `${active ? 'run' : 'no run'} ${who.agent_type ?? 'lead'}`;
      assert.ok(await ask('Bash', { command: `printf 'github\\tGH-9\\n' >> ${f}` }, who), `${label}: the Bash append was let through`);
      assert.ok(await ask('Write', { file_path: `${d}/${f}`, content: 'github\tGH-9\n' }, who), `${label}: the Write was let through`);
    }
  }
});

// @ts-check
// A433 (issue 447 AC-2): the mutation copy `agent.sh build-record <ID> mutant-copy` writes lies under the run's scratch/, where the runtime hook lets the implementer (and the tests
// reviewer) write a mutant, run the tests with node, and ask for the copy and the mutant list. Nothing was widened for it: node on the control plane and a write outside the copy
// stay refused for the same role.
import { test, before, after } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { tempDir } from '../lib/tempdir.mjs';
import { buildTemplate, copyProject, runHook, rmSync, mkdirSync } from './harness.mjs';

const COPY = '.agents/runs/LC/scratch/mutant-copy';
const WHO = { agent_type: 'proofline-implementer', agent_id: 'a1' };
let withRun = ''; let base = '';
before(() => { withRun = buildTemplate(); base = tempDir('hook-mutant-copy-'); });
after(() => { for (const d of [withRun, base]) rmSync(d, { recursive: true, force: true }); });

/** The refusal reason, or null when the hook lets the call through. @param {string} dir @param {string} tool @param {Record<string, string>} input */
async function pre(dir, tool, input) {
  const r = await runHook('node', dir, 'pretool', { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, ...WHO });
  return r.stdout === '' ? null : /** @type {string} */ (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason);
}

test('the implementer asks for the copy and the list, writes a mutant in the copy and runs the tests there with node', async () => {
  const d = copyProject(withRun, base);
  // the copy the command writes is the folder the hook lets the implementer mutate (A433): the command exists and writes it there
  const r = spawnSync('sh', ['.agents/scripts/agent.sh', 'build-record', 'LC', 'mutant-copy'], { cwd: d, encoding: 'utf8', env: { ...process.env, AGENT_ROLE: 'implementer' }, timeout: 120000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /^mutation copy: .*\.agents\/runs\/LC\/scratch\/mutant-copy/m, r.stdout);
  assert.ok(existsSync(`${d}/${COPY}/.git`) === false && existsSync(`${d}/${COPY}`), 'the copy is a plain folder under the run scratch');
  mkdirSync(`${d}/${COPY}/src`, { recursive: true });
  for (const c of ['AGENT_ROLE=implementer sh .agents/scripts/agent.sh build-record LC mutant-copy', 'AGENT_ROLE=implementer sh .agents/scripts/agent.sh build-record LC mutant-list']) assert.equal(await pre(d, 'Bash', { command: c }), null, c);
  assert.equal(await pre(d, 'Write', { file_path: `${d}/${COPY}/src/limits.mjs`, content: 'export const MAX = 4;\n' }), null, 'a mutant written in the copy');
  assert.equal(await pre(d, 'Edit', { file_path: `${d}/${COPY}/src/limits.mjs`, old_string: '4', new_string: '3' }), null, 'a mutant edited in the copy');
  assert.equal(await pre(d, 'Bash', { command: `cd ${COPY} && node --test tests/limits.test.mjs` }), null, 'the tests run in the copy');
  assert.equal(await pre(d, 'Bash', { command: `sed -i.bak 's/>= 3/> 3/' ${COPY}/src/limits.mjs` }), null, 'a shell mutant in the copy');
  // A438: the reviewer's recorded diff (mutant-list prints its path) is applied with plain git apply in the copy, in the git -C form mutant-list prints
  assert.equal(await pre(d, 'Bash', { command: `git -C ${COPY} apply ../../reviews/test-trust/tests/mutants/impl.txt_fitSize-L1.lit-0123456789ab.diff` }), null, 'a recorded diff applied in the copy');
});

test('the rules around it are unchanged: node on the control plane and a write outside the copy stay refused', async () => {
  const d = copyProject(withRun, base);
  assert.match(await pre(d, 'Bash', { command: 'node .agents/scripts/core/buildrecord.mjs' }) ?? '', /never starts Node on the control plane/);
  assert.match(await pre(d, 'Bash', { command: 'echo x > .agents/runs/LC/LEDGER.log' }) ?? '', /written only by agent.sh/);
  assert.notEqual(await pre(d, 'Bash', { command: 'echo x > /var/proofline-mutant-copy-outside/x' }), null, 'a write outside the project');
});

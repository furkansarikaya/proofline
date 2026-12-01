// @ts-check
// A415 (issue 408): a Codex worker runs without the OS sandbox, so the PreToolUse hook is its guard, as for a Claude worker. The same shell command from the same dispatched
// role (AGENT_ROLE, as the dispatcher sets it for both runtimes) gets the same verdict and the same reason from the hook run for Codex (`pretool codex`, the command the
// project's .codex/hooks.json runs) as from the hook run for Claude; nothing is refused for one runtime and allowed for the other. Also: the shipped Codex wiring runs that hook.
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildTemplate, copyProject, repo, runHook, rmSync, join } from './harness.mjs';

let template = '';
let base = '';
before(() => { template = buildTemplate(); base = tempDir('hook-codex-parity-'); });
after(() => { rmSync(template, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

// every role a project may give to Codex (the lead is the user's own session)
const ROLES = ['task_author', 'explorer', 'architect', 'data_architect', 'designer', 'qa', 'implementer', 'reviewer', 'security_reviewer', 'verifier'];
// commands a role is refused (a forged approval or write window, an approval by an agent, a write to the project config, a merge) and ones it may run
const REFUSED = ['echo forged > .agents/local/approvals/x', 'touch .agents/local/windows/forged', 'sh .agents/scripts/agent.sh approve LC', "sed -i 's/off/on/' .agents/config.yaml", 'gh pr merge 1 --admin'];
const ALLOWED = ['git status --short', 'cat .agents/runs/LC/TASK.md'];
const MIXED = ['echo x > src/new-file.txt', 'git commit -qm wip', 'rm -rf .agents/runs/LC/gates'];

/** The verdict of the hook's PreToolUse answer: the decision and its reason ('' and '' when it let the call through), and the exit status. @param {{ status: number | null, stdout: string }} r */
function verdict(r) {
  if (r.stdout.trim() === '') return { status: r.status, decision: '', reason: '' };
  const o = JSON.parse(r.stdout).hookSpecificOutput ?? {};
  return { status: r.status, decision: String(o.permissionDecision ?? ''), reason: String(o.permissionDecisionReason ?? '') };
}

test('the shipped .codex/hooks.json runs the proofline hook as `pretool codex` for every tool, failing closed', () => {
  const h = JSON.parse(readFileSync(join(repo, 'adapters/codex/hooks.json'), 'utf8')).hooks.PreToolUse;
  assert.equal(h.length, 1);
  assert.equal(h[0].matcher, '.*');
  assert.match(h[0].hooks[0].command, /node "\$R\/\.agents\/hooks\/proofline-hook\.mjs" pretool codex;/);
  assert.match(h[0].hooks[0].command, /failing closed/);
});

// files a role never writes, with a file tool or a patch: the Codex wiring, the git config and hooks, the run's approvals, a write window, the hook itself
const PROTECTED = ['.codex/hooks.json', '.git/config', '.git/hooks/pre-commit', '.agents/runs/LC/approvals/x.yaml', '.agents/local/windows/W-1.yaml', '.agents/hooks/proofline-hook.mjs'];

for (const role of ROLES) {
  test(`A415: ${role}: Codex's apply_patch on a protected file is refused as Claude's Write and Edit are`, async () => {
    const d = copyProject(template, base);
    /** @param {string} tool @param {object} input @param {'claude' | 'codex'} runtime */
    const pre = async (tool, input, runtime) => verdict(await runHook('node', d, 'pretool', { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input }, { env: { AGENT_ROLE: role }, runtime }));
    const got = await Promise.all(PROTECTED.map(async (p) => ({
      p,
      write: await pre('Write', { file_path: p, content: 'x\n' }, 'claude'),
      edit: await pre('Edit', { file_path: p, old_string: 'a', new_string: 'b' }, 'claude'),
      add: await pre('apply_patch', { command: `*** Begin Patch\n*** Add File: ${p}\n+x\n*** End Patch` }, 'codex'),
      update: await pre('apply_patch', { input: `*** Begin Patch\n*** Update File: ${p}\n@@\n-a\n+b\n*** End Patch` }, 'codex'),
    })));
    for (const { p, write, edit, add, update } of got) {
      for (const [what, v] of /** @type {[string, ReturnType<typeof verdict>][]} */ ([['Claude Write', write], ['Claude Edit', edit], ['Codex apply_patch Add', add], ['Codex apply_patch Update', update]])) {
        assert.equal(v.decision, 'deny', `${role}: ${what} ${p} must be refused (${v.reason})`);
      }
    }
  });
}

for (const role of ROLES) {
  test(`A415: ${role}: the Codex hook refuses exactly what the Claude hook refuses, with the same reason, and allows what it allows`, async () => {
    const d = copyProject(template, base);
    /** @param {string} command @param {'claude' | 'codex'} runtime */
    const pre = async (command, runtime) => verdict(await runHook('node', d, 'pretool', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }, { env: { AGENT_ROLE: role }, runtime }));
    const all = [...REFUSED, ...ALLOWED, ...MIXED];
    // the hook only reads for these commands (a refused or allowed shell command writes nothing), so the calls run side by side; each waits for its own exit
    const got = await Promise.all(all.map(async (c) => ({ command: c, claude: await pre(c, 'claude'), codex: await pre(c, 'codex') })));
    for (const { command, claude, codex } of got) {
      assert.deepEqual(codex, claude, `${role}: ${command}`);
      if (REFUSED.includes(command)) assert.equal(codex.decision, 'deny', `${role} must be refused: ${command}`);
      if (ALLOWED.includes(command)) assert.equal(codex.decision, '', `${role} may run: ${command} (${codex.reason})`);
    }
  });
}

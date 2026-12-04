// @ts-check
// #423 AC-3 (A426): shared rule 13 and the runtime hook name the same scratch place. The commands are read from the canonical shared rules
// (tests/shared/shared-rules.md, byte-equal in every shipped SKILL.md by tests/shared/check-shared.mjs), not copied here, and the hook lets each one
// through for the lead and every specialist role; the hook's own mktemp refusal names the same folder.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../lib/tempdir.mjs';
import { buildTemplate, copyProject, runHook, rmSync } from './harness.mjs';

const RULE = /** @type {string} */ (readFileSync(path.join(import.meta.dirname, '../shared/shared-rules.md'), 'utf8').split('\n').find((l) => l.startsWith('13. **Temporary files**')));
const inRun = /** @type {string} */ (/`(mkdir -p [^`]+ && mktemp -d [^`]+)`/.exec(RULE)?.[1]);
/** Before the run exists the lead uses the same command under the folder the rule names for it. */
const beforeRun = inRun.replaceAll('.agents/runs/<TASK-ID>/scratch/', /** @type {string} */ (/the same under `([^`]+)`/.exec(RULE)?.[1]));
const ROLES = ['architect', 'data-architect', 'designer', 'explorer', 'implementer', 'qa', 'reviewer', 'security-reviewer', 'task-author', 'verifier'];
/** Outside /tmp, so the stray-path check of the lead is on (the hook treats a $TMPDIR under /tmp as the scratch space). */
const TMP = '/var/proofline-scratch-rule-tmp';

let withRun = ''; let noRun = ''; let base = '';
before(() => { withRun = buildTemplate(); noRun = buildTemplate({ run: false }); base = tempDir('hook-scratch-rule-'); });
after(() => { for (const d of [withRun, noRun, base]) rmSync(d, { recursive: true, force: true }); });

/** The refusal reason, or null when the hook lets the command through. @param {string} dir @param {string} command @param {Record<string, string>} who */
async function pre(dir, command, who) {
  const r = await runHook('node', dir, 'pretool', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...who }, { env: { TMPDIR: TMP } });
  return r.stdout === '' ? null : /** @type {string} */ (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason);
}

test('rule 13 names two commands: the run scratch folder, and the lead\'s folder before a run exists', () => {
  assert.equal(inRun, 'mkdir -p .agents/runs/<TASK-ID>/scratch/ && mktemp -d .agents/runs/<TASK-ID>/scratch/XXXXXX');
  assert.equal(beforeRun, 'mkdir -p .agents/local/scratch/ && mktemp -d .agents/local/scratch/XXXXXX');
  assert.doesNotMatch(RULE, /only in a fresh `mktemp -d` directory outside the repository/);
});

test('the rule\'s command for a run passes the hook for the lead and for every specialist role', async () => {
  const d = copyProject(withRun, base);
  const cmd = inRun.replaceAll('<TASK-ID>', 'LC');
  assert.equal(await pre(d, cmd, {}), null, 'the lead');
  for (const r of ROLES) assert.equal(await pre(d, cmd, { agent_type: `proofline-${r}`, agent_id: 'a1' }), null, r);
});

test('the rule\'s command before a run passes the hook for the lead', async () => {
  const d = copyProject(noRun, base);
  assert.equal(await pre(d, beforeRun, {}), null);
});

test('the hook\'s refusal of a bare mktemp -d and of a $TMPDIR write names the folder of the rule', async () => {
  const d = copyProject(withRun, base);
  const folder = /** @type {RegExpExecArray} */ (/mktemp -d (\S+)XXXXXX/.exec(inRun))[1].replaceAll('<TASK-ID>', 'LC');
  for (const who of [{}, { agent_type: 'proofline-reviewer', agent_id: 'a1' }]) {
    const why = await pre(d, 'mktemp -d', who);
    assert.ok(why?.includes(`mkdir -p ${folder} && mktemp ${folder}XXXXXX`), `${JSON.stringify(who)}: ${why}`);
    const out = await pre(d, `echo x > ${TMP}/x`, who);
    assert.ok(out?.includes(`Scratch files go under ${folder}`), `${JSON.stringify(who)}: ${out}`);
  }
});

// @ts-check
// A396: a run that lives in its worktree (.agents/local/worktrees/<ID>) never gets a copy of its files in the MAIN tree's .agents/runs/<ID>/. A real trial: the verifier,
// working in the run worktree, wrote VERIFY.md by an absolute path of the main tree; the file stayed there after the cleanup (no gate read it, nothing removed it) and the next
// `start` of the same issue failed with "run already exists". The file-writing tools are refused that path, from either tree and whether a run is active there or not.
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, realpathSync } from 'node:fs';
import { buildContext, finish } from '../../adapters/claude/hooks/lib/context.mjs';
import { handle } from '../../adapters/claude/hooks/events/pretool.mjs';
import { buildTemplate, copyProject, cleanEnv, readFileSync, writeFileSync, rmSync, spawnSync, join, existsSync } from './harness.mjs';

let template = ''; let base = ''; let main = ''; let wt = '';
/** A path or a message in one separator form: Windows paths reach the message both as typed (backslashes) and as the hook spells them (forward slashes). @param {string} s */
const toPosix = (s) => s.replace(/\\/g, '/');
before(() => {
  template = buildTemplate({ run: false });
  base = tempDir('hook-mc-');
  main = realpathSync.native(copyProject(template, base));
  const git = (/** @type {string[]} */ ...a) => spawnSync('git', a, { cwd: main, env: cleanEnv(), encoding: 'utf8' });
  git('add', '-A', '-f', '.agents/scripts'); git('commit', '-qm', 'scripts');
  const r = spawnSync('sh', ['.agents/scripts/agent.sh', 'worktree-add', 'T-2'], { cwd: main, env: cleanEnv(), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  wt = realpathSync.native(r.stdout.trim());
  cpSync(join(main, '.agents/runs/LC'), join(wt, '.agents/runs/T-2'), { recursive: true });
  const f = join(wt, '.agents/runs/T-2/RUN.yaml');
  writeFileSync(f, readFileSync(f, 'utf8').replaceAll('LC', 'T-2'));
  writeFileSync(join(wt, '.agents/local/ACTIVE_RUN'), 'T-2\n');
});
after(() => { rmSync(template, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

/**
 * The PreToolUse verdict of one file tool call, in this process: the deny reason, or null. @param {string} project CLAUDE_PROJECT_DIR @param {string} cwd
 * @param {string} tool @param {string} file @param {string} [who] agent_type of a subagent
 */
async function verdict(project, cwd, tool, file, who) {
  const raw = Buffer.from(JSON.stringify({ cwd, session_id: 's1', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { file_path: file, content: 'x\n' }, ...(who ? { agent_type: who, agent_id: 'v1' } : {}) }));
  const ctx = await buildContext('pretool', 'claude', raw, cleanEnv({ CLAUDE_PROJECT_DIR: project }));
  assert.ok(ctx);
  let out = '';
  try { out = (await handle(ctx)) ?? ''; } finally { finish(ctx); }
  return out.trim() === '' ? null : String(JSON.parse(out).hookSpecificOutput.permissionDecisionReason);
}

test('A396: a write into the main tree\'s .agents/runs/<ID>/ of a run that lives in its worktree is refused, from the worktree and from the main tree', async () => {
  const stray = join(main, '.agents/runs/T-2/VERIFY.md');
  // the trial: the verifier works in the worktree (the session's project folder may be either tree) and names the main tree's path
  for (const [project, cwd] of [[main, wt], [wt, wt], [main, main]]) {
    for (const tool of ['Write', 'Edit']) {
      const why = await verdict(project, cwd, tool, stray, 'proofline-verifier');
      assert.ok(why !== null && toPosix(why).includes(toPosix(`the run T-2 lives in its worktree: write ${wt}/.agents/runs/T-2/VERIFY.md instead`)), `${tool} from ${cwd === wt ? 'worktree' : 'main'} (project ${project === wt ? 'worktree' : 'main'}): ${why}`);
    }
  }
  // the lead of the main session too, with no run active in the main tree
  const lead = await verdict(main, main, 'Write', join(main, '.agents/runs/T-2/PLAN.md'));
  assert.ok(lead !== null && lead.includes('lives in its worktree'), String(lead));
  assert.ok(!existsSync(join(main, '.agents/runs/T-2')), 'the hook made the folder');
});

test('A396: the run\'s own folder in the worktree, a run that lives in the main tree and an id without a worktree are not refused by it', async () => {
  const own = await verdict(main, wt, 'Write', join(wt, '.agents/runs/T-2/VERIFY.md'), 'proofline-verifier');
  assert.ok(own === null || !own.includes('lives in its worktree'), String(own));
  // the main tree's own run LC (RUN.yaml there) and an id that has no worktree: other rules decide, never this one
  for (const f of [join(main, '.agents/runs/LC/PLAN.md'), join(main, '.agents/runs/T-9/PLAN.md')]) {
    const why = await verdict(main, main, 'Write', f);
    assert.ok(why === null || !why.includes('lives in its worktree'), `${f}: ${why}`);
  }
});

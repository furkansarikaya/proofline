// @ts-check
// PreToolUse guard of the Agent (Task) tool (A333). The lead may launch the implementer subagent only while its write window can be opened:
// SubagentStart opens the window with `window-open`, and a refusal there does not stop the subagent, which then runs with no window (it once
// wrote a test file through an interpreter program, the tree check caught it, and the run stopped on a `tree` approval). Here the same
// `window-open` is asked BEFORE the launch; a refusal denies the launch and names the missing step. Other roles are never touched.
// window-open is idempotent (it prints the tree fingerprint; its one write is the A329 planning window, which SubagentStart would write too).
import { readdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Deny, deny } from './kit.mjs';
import { canon, jget } from '../lib/text.mjs';
import { isFile, mkdirp, readText, rmf } from '../lib/fsx.mjs';

/** @typedef {import('../lib/context.mjs').HookContext} Ctx */

/** The proofline role a launch asks for ('' for any other subagent). @param {string} t */
export function launchRole(t) {
  const name = t.includes(':') ? t.slice(t.lastIndexOf(':') + 1) : t;
  // the same mapping as the caller's role in lib/context.mjs, so every name SubagentStart treats as the implementer is judged here too
  if (!name.startsWith('proofline-')) return '';
  return canon(name.slice('proofline-'.length).replace(/-/g, '_')) === 'implementer' ? 'implementer' : '';
}

/** A388: the roles that build and test the project in the task tree itself (QA and VERIFY run the project's commands there, and a build writes its output folder). */
const TREE_BUILDERS = Object.freeze(['qa', 'verifier']);
/** The role of a launch when it is one of TREE_BUILDERS, else ''. @param {string} t */
export function treeBuilder(t) {
  const name = t.includes(':') ? t.slice(t.lastIndexOf(':') + 1) : t;
  if (!name.startsWith('proofline-')) return '';
  const r = canon(name.slice('proofline-'.length).replace(/-/g, '_'));
  return TREE_BUILDERS.includes(r) ? r : '';
}

/**
 * A388 (issue 379 item 4): QA and VERIFY of one run are launched one after the other, never together: both build in the same tree, and two builds writing one output folder made
 * a determinism check fail on a clean tree. A launch of one is refused while the other of the same run has an open SubagentStart marker (`submissions/<token>.run` = "<ID> <role>"
 * and `<token>.started`; SubagentStop removes it) or a pending launch: two Agent calls of ONE lead message both reach PreToolUse before either SubagentStart, so an allowed
 * launch creates `submissions/pending-<ID>-tree` holding its role (exclusive create, so of two concurrent checks one wins) and SubagentStart (after it wrote `.started`) or
 * SubagentStop of that role removes it. A second launch of the same role (another focus) and every other role are not touched. A trap for an honest parallel launch, not a
 * boundary (A386): a marker left by a killed session or a launch that never started holds the other launch until it goes, which the message names.
 * @param {Ctx} ctx @param {string} role
 */
function treeBuildGuard(ctx, role) {
  const sub = `${ctx.localDir}/submissions`;
  const busy = (/** @type {string} */ what, /** @type {string} */ marker) => deny(`the ${role} is not launched: ${what}, and both build and test the project in the same working tree, so their builds would overwrite each other's output (A388). Launch the ${role} after it has stopped: wait for its result, then launch the ${role} again (reviewers work in evidence worktrees and may run meanwhile). If that specialist is gone (its session was killed, or its launch never started, so its hooks never ran), the marker .agents/local/submissions/${marker} is stale: ask the user to delete it`);
  let names = [];
  try { names = readdirSync(sub).filter((n) => n.endsWith('.run')).sort(); } catch { names = []; }
  for (const n of names) {
    const token = n.slice(0, -4);
    const m = /^(\S+) ([a-z_]+)\n?$/.exec(readText(`${sub}/${n}`));
    if (!m || m[1] !== ctx.act || m[2] === role || !TREE_BUILDERS.includes(m[2]) || !isFile(`${sub}/${token}.started`)) continue;
    return busy(`${m[2]} (${token}) of run ${ctx.act} is still running`, `${token}.started`);
  }
  const pending = pendingFile(ctx.localDir, ctx.act);
  mkdirp(sub);
  try { writeFileSync(pending, `${role}\n`, { flag: 'wx' }); return null; } catch { /* exists (or unwritable): read who holds it */ }
  const holder = readText(pending).trim();
  if (holder === role) return null;
  if (TREE_BUILDERS.includes(holder)) return busy(`${holder} of run ${ctx.act} was launched and has not started or stopped yet (the same lead message, or a launch in flight)`, `pending-${ctx.act}-tree`);
  return busy(`the pending-launch marker of run ${ctx.act} cannot be written or read`, `pending-${ctx.act}-tree`);   // fail closed
}

/** A388: the pending QA/VERIFY launch marker of run ID. @param {string} localDir @param {string} id */
export const pendingFile = (localDir, id) => `${localDir}/submissions/pending-${id}-tree`;

/** A388: SubagentStart (after `.started` is written) and SubagentStop of qa or verifier end that role's pending launch. @param {string} localDir @param {string} id @param {string} role */
export function clearPending(localDir, id, role) {
  if (!TREE_BUILDERS.includes(role)) return;
  const f = pendingFile(localDir, id);
  if (readText(f).trim() === role) rmf(f);
}

/**
 * The guard under the same time budget as the Bash guard (the runtime reads a hook killed at its limit as "no objection"): on expiry the launch is denied.
 * @param {unknown} input @param {Ctx} ctx @param {number} secs @returns {Promise<{ decision: 'deny', reason: string } | null>}
 */
export async function launchVerdict(input, ctx, secs) {
  const budget = ctx.agents ? await import(pathToFileURL(`${ctx.agents.coreDir}/core/budget.mjs`).href).catch(() => null) : null;
  try {
    if (!budget) return await launchGuard(input, ctx);
    const r = await budget.withBudget(secs, () => launchGuard(input, ctx));
    if (r.timedOut) return { decision: 'deny', reason: `the guard ran out of time (${secs}s) asking whether the implementer's write window can be opened; check agent.sh next, then launch the implementer again` };
    return r.value;
  } catch (e) {
    if (e instanceof Deny) return { decision: 'deny', reason: e.reason };
    throw e;
  }
}

/** @param {unknown} input @param {Ctx} ctx */
export async function launchGuard(input, ctx) {
  if (!ctx.installed || ctx.sub || ctx.act === '' || ctx.act === 'INVALID') return null;
  const tool = jget(input ?? ctx.input, 'tool_name');
  if (tool !== 'Agent' && tool !== 'Task') return null;
  const type = ctx.get('tool_input.subagent_type', 'tool_input.agent_type');
  const tree = treeBuilder(type);
  if (tree !== '') return treeBuildGuard(ctx, tree);
  if (launchRole(type) !== 'implementer') return null;
  const id = ctx.act;
  const w = await ctx.agent(['window-open', id, 'implementer']);
  if (w.status === 0) return null;
  const why = `${w.stderr}${w.stdout}`.replace(/\s+/g, ' ').trim();
  let step = '';
  if (/destructive approval/.test(why)) {
    step = `Missing step: run sh .agents/scripts/agent.sh request-approval ${id} destructive (this destructive plan needs the user's destructive approval bound to the current PLAN.md before any handoff; agent.sh next ${id} shows the order). Then launch the implementer again`;
  } else if (/only while handoff state is IMPLEMENTING/.test(why)) {
    step = `Missing step: run sh .agents/scripts/agent.sh handoff ${id} IMPLEMENTING first`;
    const n = await ctx.agent(['next', id], { budgetMs: ctx.nextBudget * 1000 });
    const line = n.stdout.split('\n').find((l) => /^next=agent\.sh handoff \S+ IMPLEMENTING \(fix round/.test(l));
    if (line) step += `; this is a fix round, and the next line that says it is exactly: ${line.slice(5)} (run agent.sh next ${id} in full, never cut its output with tail or head)`;
    step += '. Then launch the implementer again';
  } else step = `Run sh .agents/scripts/agent.sh next ${id} in full and do what it says; if an earlier dispatch was killed from outside, run agent.sh tree-inspect ${id} and put ONE question to the user (A224)`;
  return deny(`the implementer is not launched: its write window cannot be opened (${why.slice(0, 400)}). A subagent started without a window can still write through an interpreter and stops the run on a tree approval. ${step}`);
}

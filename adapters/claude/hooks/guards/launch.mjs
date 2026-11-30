// @ts-check
// PreToolUse guard of the Agent (Task) tool (A333). The lead may launch the implementer subagent only while its write window can be opened:
// SubagentStart opens the window with `window-open`, and a refusal there does not stop the subagent, which then runs with no window (it once
// wrote a test file through an interpreter program, the tree check caught it, and the run stopped on a `tree` approval). Here the same
// `window-open` is asked BEFORE the launch; a refusal denies the launch and names the missing step. Other roles are never touched.
// window-open is idempotent (it prints the tree fingerprint; its one write is the A329 planning window, which SubagentStart would write too).
import { readdirSync, statSync, writeFileSync } from 'node:fs';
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
 * boundary (A386).
 * A398: a marker counts only while it can still be live, because SubagentStop does not run for a subagent stopped by the lead's TaskStop (nor for a killed session), and a
 * marker that never goes held the other launch for ever. A `.started` marker is not running once its specialist submitted a result in this start (`<token>.status` with
 * status=ok of this run, written at or after the start epoch, line 2 of `.started`: ignored, left for SubagentStop), or once it is older than the longest dispatch timeout
 * of any class (timeouts.scale applied; no specialist runs longer): removed with its `.run`, and a ledger note says so. A pending marker older than PENDING_STALE_S
 * (PreToolUse to SubagentStart takes seconds) is removed likewise. The PostToolUse hook of TaskStop clears the stopped specialist's markers at once (posttool.mjs).
 * @param {Ctx} ctx @param {string} role
 */
async function treeBuildGuard(ctx, role) {
  const sub = `${ctx.localDir}/submissions`;
  const now = Math.floor(Date.now() / 1000);
  const busy = (/** @type {string} */ what, /** @type {string} */ marker, /** @type {number} */ left) => deny(`the ${role} is not launched: ${what}, and both build and test the project in the same working tree, so their builds would overwrite each other's output (A388). Launch the ${role} after it has stopped: wait for its result, then launch the ${role} again (reviewers work in evidence worktrees and may run meanwhile). If that specialist was stopped or its session is gone, its marker .agents/local/submissions/${marker} stops counting in ${left} s (A398): launch the ${role} again then, as agent.sh next says; nobody deletes a file`);
  /** @type {string[]} */ const notes = [];
  let names = [];
  try { names = readdirSync(sub).filter((n) => n.endsWith('.run')).sort(); } catch { names = []; }
  let maxS = -1;
  for (const n of names) {
    const token = n.slice(0, -4);
    const m = /^(\S+) ([a-z_]+)\n?$/.exec(readText(`${sub}/${n}`));
    const started = `${sub}/${token}.started`;
    if (!m || m[1] !== ctx.act || m[2] === role || !TREE_BUILDERS.includes(m[2]) || !isFile(started)) continue;
    let at = Number(readText(started).split('\n')[1] ?? '');
    if (!Number.isInteger(at) || at <= 0) at = mtimeS(started);
    if (submittedSince(`${sub}/${token}.status`, ctx.act, at)) continue;   // its result is recorded: its build is over
    if (maxS < 0) maxS = await specialistMaxSeconds(ctx);
    const age = now - at;
    if (age > maxS) {
      rmf(started); rmf(`${sub}/${token}.run`);
      notes.push(`tree-marker-stale of=${m[2]} agent=${token} age_s=${age} bound_s=${maxS}: removed (A398; stopped or gone without its stop hook)`);
      continue;
    }
    await writeNotes(ctx, notes);
    return busy(`${m[2]} (${token}) of run ${ctx.act} is still running`, `${token}.started`, maxS - age);
  }
  const pending = pendingFile(ctx.localDir, ctx.act);
  mkdirp(sub);
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(pending, `${role}\n`, { flag: 'wx' }); await writeNotes(ctx, notes); return null; } catch { /* exists (or unwritable): read who holds it */ }
    const holder = readText(pending).trim();
    if (holder === role) { await writeNotes(ctx, notes); return null; }
    const age = now - mtimeS(pending);
    if (i === 0 && TREE_BUILDERS.includes(holder) && age > PENDING_STALE_S) {
      rmf(pending);
      notes.push(`tree-marker-stale of=${holder} marker=pending-${ctx.act}-tree age_s=${age} bound_s=${PENDING_STALE_S}: removed (A398; a launch that never started)`);
      continue;
    }
    await writeNotes(ctx, notes);
    if (TREE_BUILDERS.includes(holder)) return busy(`${holder} of run ${ctx.act} was launched and has not started or stopped yet (the same lead message, or a launch in flight)`, `pending-${ctx.act}-tree`, Math.max(0, PENDING_STALE_S - age));
    break;
  }
  return busy(`the pending-launch marker of run ${ctx.act} cannot be written or read`, `pending-${ctx.act}-tree`, PENDING_STALE_S);   // fail closed
}

/** A398: how long a pending QA/VERIFY launch may wait for its SubagentStart (seconds; the PreToolUse hooks of one lead message and the start take seconds). */
export const PENDING_STALE_S = 300;

/** The modification time of a file in epoch seconds (0 when it cannot be read: such a marker is old). @param {string} f */
function mtimeS(f) { try { return Math.floor(statSync(f).mtimeMs / 1000); } catch { return 0; } }

/** A398: the status file of a token holds an accepted submit of run ID made at or after epoch AT (a resumed specialist's earlier submit does not count, B11). @param {string} f @param {string} id @param {number} at */
function submittedSince(f, id, at) {
  const t = readText(f);
  if (!/^status=ok$/m.test(t) || !t.split('\n').includes(`task=${id}`)) return false;
  return mtimeS(f) >= at;
}

/**
 * A398: the longest a specialist can run: the largest dispatch timeout of any class (dispatch.timeout_seconds and pipelines.<CLASS>.dispatch_timeout_seconds, times
 * timeouts.scale), read with the installed core's own functions; 28800 (the largest value any of them accepts) when the core cannot be read.
 * @param {Ctx} ctx
 */
async function specialistMaxSeconds(ctx) {
  try {
    const dir = ctx.agents ? ctx.agents.coreDir : `${ctx.mainRoot}/.agents/scripts`;
    const cfgm = await import(pathToFileURL(`${dir}/core/config.mjs`).href);
    const tm = await import(pathToFileURL(`${dir}/core/timeouts.mjs`).href);
    const cfg = cfgm.Config.load(`${dir}/../config.yaml`);
    return Math.max(...['', 'TRIVIAL', 'STANDARD', 'COMPLEX', 'CRITICAL'].map((c) => Number(tm.tmDispatchSeconds(cfg, c))));
  } catch { return 28800; }
}

/** One ledger note per removed marker (the lead reads the ledger; stderr for a reader of the hook output). @param {Ctx} ctx @param {string[]} notes */
async function writeNotes(ctx, notes) {
  for (const n of notes) {
    process.stderr.write(`proofline: ${n}\n`);
    try { await ctx.agent(['ledger-note', ctx.act, n]); } catch { /* the marker is gone either way */ }
  }
}

/**
 * A398: the lead's TaskStop of a specialist (task_id is its agent token) ends it without SubagentStop, so its markers are cleared here, as SubagentStop's end would: `.started`,
 * and `.run`. Its pending launch was cleared by its SubagentStart, so a pending marker of its role belongs to a newer launch still in flight and stays. A specialist with an open write window (implementer, designer) is left to the A351 path (tree-inspect, tree-accept). Returns the line
 * for the lead, or ''. @param {Ctx} ctx
 */
export async function clearStopped(ctx) {
  if (ctx.act === '' || ctx.act === 'INVALID') return '';
  const raw = ctx.get('tool_input.task_id', 'tool_input.shell_id');
  if (raw === '' || /[^A-Za-z0-9_.-]/.test(raw) || raw.startsWith('.')) return '';
  const sub = `${ctx.localDir}/submissions`;
  const m = /^(\S+) ([a-z_]+)\n?$/.exec(readText(`${sub}/${raw}.run`));
  if (!m || m[1] !== ctx.act || !isFile(`${sub}/${raw}.started`) || isFile(`${ctx.localDir}/windows/${raw}`)) return '';
  rmf(`${sub}/${raw}.started`); rmf(`${sub}/${raw}.run`);
  await writeNotes(ctx, [`specialist-stopped of=${m[2]} agent=${raw}: TaskStop; its markers are removed (A398), its result is whatever it submitted`]);
  return `proofline: the stopped ${m[2]} (${raw}) no longer counts as running; dispatch again what agent.sh next ${ctx.act} names.`;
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
  if (tree !== '') return await treeBuildGuard(ctx, tree);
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

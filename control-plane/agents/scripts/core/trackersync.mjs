// @ts-check
// The tracker state of a task (A390, issue #377). The lifecycle calls `trackerSync` at a run start, a pull request, a failure, a recorded merge, a reopen and a batch
// cancel; it sends the built-in GitHub, GitLab, Jira or Linear adapter one operation (`status`, `close` or `reopen`). With tasks.status_map unset only the merge (close
// the GitHub or GitLab issue as completed; Jira and Linear were moved to done by the publish already) and the rollbacks (reopen, cancel) send anything; with the map set
// the run start (in-progress), the pull request (review) and a failure (parked) do too. The issue is the one the run's RECORDED source names (the first line of the first
// `## Context` section of the run's TASK.md, written by the import): a run whose source names another issue is never sent anything. Best effort in every way: bounded in
// time, a failure is one warning line naming the issue, nothing is thrown, the caller's exit code is unchanged; what was done (each step of a walk) is a ledger row.
// A project's own adapter script and the markdown adapter are never sent these operations (their contract is unchanged).
// A393 (issue #378): `cli task-op` (taskOpCommand) sends the other operations a tracker task needs (create, edit, comments, cancel, reopen) through the same guarded door.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { runTaskAdapter, userScript } from './adapters/index.mjs';
import { STATUS_STATES, adapterArgs, bodyLabels, editByRecord, recordCreated, recordedKey, recordedSource, statusMapOf } from './adapters/lib.mjs';
import { ledgerAppend } from './lock.mjs';
import { isMcp, mcpSync, mcpTaskOp } from './mcpsource.mjs';
import { samePath } from './pathin.mjs';
import { runDir } from './runs.mjs';
import { tmScaled } from './timeouts.mjs';

/** @typedef {import('./context.mjs').Context} Context */

export const TRACKERS = Object.freeze(['github', 'gitlab', 'jira', 'linear']);

/** The task ID the run's recorded source names (A390; adapters/lib.mjs since A393, where the adapters' own run guard reads it too). */
export const recordedRef = recordedKey;

/** Does the run's task come from ADAPTER at all (its recorded source names it)? @param {string} adapter @param {string} text */
const fromTracker = (adapter, text) => recordedSource(text)?.tracker === adapter;

/**
 * What EVENT sends to the adapter, or null for nothing.
 * @param {string} adapter @param {boolean} mapped @param {string} event @param {string} id @returns {string[] | null}
 */
export function trackerOperation(adapter, mapped, event, id) {
  const labels = adapter === 'github' || adapter === 'gitlab';
  switch (event) {
    // review REV-2: a new run on an issue that is already closed reopens it (GitHub, GitLab always; Jira and Linear with a map)
    case 'start': return mapped || labels ? ['reopen', id, 'in-progress'] : null;
    case 'review': return mapped ? ['status', id, 'review'] : null;
    // review REV-1: a terminated run is not delivered: the tracker goes to the mapped parked state, or back to todo (a publish may have set done already)
    case 'parked': return ['reopen', id, mapped ? 'parked' : 'todo'];
    case 'done': return mapped || labels ? ['close', id] : null;
    case 'reopen': return ['reopen', id, 'in-progress'];
    case 'cancel': case 'abandon': return ['reopen', id, 'todo'];
    default: return null;
  }
}

/** One line of text, bounded. @param {string} s */
const line = (s) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 300);

/**
 * The arguments as the ledger keeps them (A393 review SEC-3): the typed title of `edit` is text a person wrote, so only its length and a short sha256 are recorded.
 * @param {string[]} args
 */
function ledgerArgs(args) {
  if (args[0] !== 'edit' || args[2] === undefined || args[2] === '-') return args;
  return args.map((x, i) => (i === 2 ? `title(${Buffer.byteLength(x, 'latin1')}B,sha256:${createHash('sha256').update(Buffer.from(x, 'latin1')).digest('hex').slice(0, 12)})` : x));
}

/** The limit of one tracker call in seconds (tasks.status_block_seconds, scaled). @param {Context} ctx */
function callSeconds(ctx) {
  const cfg = ctx.config();
  let max = cfg.get('tasks.status_block_seconds', '20');
  if (!/^[0-9]{1,3}$/.test(max)) max = '20';
  return tmScaled(cfg, Math.min(300, Math.max(1, Number(max))), 1, 900);
}

/**
 * A396: the reason the built-in tracker adapter ADAPTER (github, gitlab, jira, linear; never a project's own script, markdown or mcp) must not write to the issue of ID, or
 * '' when it may: the run's TASK.md (TASK, its text) records that issue as its source (recordedRef, the anchored first line of `## Context`, as for every tracker sync).
 * The status block and the completion report of such a run go nowhere else (before A396 they went to the issue the task ID names).
 * @param {Context} ctx @param {string} adapter @param {string} id @param {string} task
 */
export function unrecordedIssue(ctx, adapter, id, task) {
  if (!TRACKERS.includes(adapter) || userScript(ctx.controlRoot, adapter) !== '') return '';
  if (recordedRef(adapter, task) === id) return '';
  return `the ${adapter} issue ${id} is not the recorded source of the run (no Source line for it under ## Context of its TASK.md), so nothing was posted to it`;
}

/** The built-in tracker adapter of the project, or '' (markdown, a project's own script). @param {Context} ctx */
function trackerAdapter(ctx) {
  const adapter = ctx.config().get('tasks.adapter', 'markdown');
  return TRACKERS.includes(adapter) && userScript(ctx.controlRoot, adapter) === '' ? adapter : '';
}

/**
 * One operation of a run's issue (A390, A393): sent only when the run's recorded source names ID (recordedRef), bounded in time; a refusal or a failure is one warning
 * naming the issue and a `tracker-state` ledger row (`from=<what> to=<result>`), never a throw. Returns the adapter's stdout when it succeeded, else null.
 * @param {Context} ctx @param {string} adapter @param {string} id @param {string} what the event or operation (ledger `from=`) @param {string[]} args
 * @param {string} dir the run folder @param {string} task the run's TASK.md @param {{ run?: typeof runTaskAdapter }} opt
 * @returns {string | null}
 */
function sendOp(ctx, adapter, id, what, args, dir, task, opt) {
  /** @param {string} s */
  const warn = (s) => { try { ctx.err(`warning: ${id}: ${s}; the run goes on\n`); } catch { /* best effort */ } };
  /** @param {string} to @param {string} detail */
  const record = (to, detail) => { try { ledgerAppend(dir, ctx.role, 'tracker-state', what, to, `${adapter} ${ledgerArgs(args).join(' ')}${detail !== '' ? `: ${detail}` : ''}`); } catch { /* a record, not a gate */ } };
  if (recordedRef(adapter, task) !== id) {
    warn(`the tracker state was not changed (${what}): the recorded source of the run does not name the ${adapter} issue ${id}`);
    record('refused', 'the recorded source names another issue');
    return null;
  }
  const secs = callSeconds(ctx);
  const r = (opt.run ?? runTaskAdapter)(ctx, adapter, args, { timeoutMs: secs * 1000 });
  if (r === null) return null;
  const raw = r.stdout.toString('latin1');
  const out = raw.split('\n').map(line).filter((l) => l !== '');
  const err = r.stderr.toString('latin1').split('\n').map(line).filter((l) => l !== '');
  const steps = out.filter((l) => l.startsWith('step: ') || l.startsWith('unmapped: '));
  if (r.status === 0) {
    for (const e of err.slice(0, 3)) warn(e);
    // the comments are data: only their first line (count and sha256) is recorded
    const result = what === 'comments' ? 'read' : out.length > 0 ? out[out.length - 1].replace(/\s.*/, '') : 'done';
    record(result, [...(what === 'comments' ? out.slice(0, 1) : steps), ...err.slice(0, 3)].join('; '));
    return raw;
  }
  const why = err.length > 0 ? err[err.length - 1] : r.status > 128 ? `the ${adapter} adapter timed out after ${secs}s (${what})` : `the ${adapter} adapter failed (${what}, exit ${r.status})`;
  warn(why);
  record('failed', [...steps, why].join('; '));
  return null;
}

/**
 * The lifecycle hook. EVENT: start | review | parked | done | reopen | cancel. `opt.dir` is the run folder when it is not where runDir finds it (a batch cancel reads the
 * worktree's), `opt.run` replaces the adapter door (tests).
 * @param {Context} ctx @param {string} id @param {string} event
 * @param {{ dir?: string, run?: typeof runTaskAdapter }} [opt]
 */
export function trackerSync(ctx, id, event, opt = {}) {
  try {
    if (isMcp(ctx)) { mcpSync(ctx, id, event, opt); return; } // A394: a request line the lead acts on, never a call
    const adapter = trackerAdapter(ctx);
    if (adapter === '') return;
    const args = trackerOperation(adapter, Object.keys(statusMapOf(ctx.config())).length > 0, event, id);
    if (args === null) return;
    const dir = opt.dir ?? runDir(ctx, id);
    let task = '';
    try { task = readFileSync(`${dir}/TASK.md`, 'latin1'); } catch { task = ''; }
    if (!fromTracker(adapter, task)) return;
    sendOp(ctx, adapter, id, event, args, dir, task, opt);
  } catch (e) {
    try { ctx.err(`warning: ${id}: the tracker state was not changed (${event}): ${e instanceof Error ? line(e.message) : 'failed'}; the run goes on\n`); } catch { /* best effort */ }
  }
}

export const TASK_OPS = Object.freeze(['create', 'edit', 'comments', 'cancel', 'reopen']);
const TASK_OP_USAGE = 'usage: proofline-core cli task-op create <title> <body-file> [label,label...] | edit <ID> <title|-> <body-file|-> | comments <ID> | cancel <ID> | reopen <ID> [state]';

/** Remove a recorded issue's draft only when its body names a direct file in a real slug directory. @param {Context} ctx @param {string} bodyFile @param {string} ref */
function cleanupCreatedDraft(ctx, bodyFile, ref) {
  const body = path.resolve(ctx.cwd, bodyFile);
  const portable = body.split(path.sep).join('/');
  const candidate = /^(.*)\/\.agents\/local\/task-author\/(.+)$/i.exec(portable);
  if (!candidate) return;
  const warn = () => ctx.err(`warning: ${ref}: the task-author draft could not be removed (linked, mismatched or inaccessible path)\n`);
  const [slug, file, ...rest] = candidate[2].split('/');
  if (bodyFile.split(/[/\\]/).includes('..') ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug) || !file || rest.length > 0) {
    warn();
    return;
  }

  const draft = path.dirname(body);
  try {
    const main = ctx.sharedMain();
    const dirs = ['.agents', '.agents/local', '.agents/local/task-author'];
    const suppliedRoot = path.resolve(draft, '../../../..');
    const expected = path.join(main, dirs[2], slug);
    // The root may be reached by an alias. Every directory below it must be real.
    if (![main, suppliedRoot].every((root) => dirs.every((dir) => lstatSync(path.join(root, dir)).isDirectory())) ||
        !lstatSync(expected).isDirectory() || !lstatSync(draft).isDirectory() || !lstatSync(body).isFile() ||
        !samePath(realpathSync.native(draft), realpathSync.native(expected)) ||
        !samePath(realpathSync.native(body), path.join(realpathSync.native(expected), file))) {
      warn();
      return;
    }

    const hasSibling = readdirSync(draft, { recursive: true, withFileTypes: true }).some((entry) =>
      entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'check.md' &&
      !samePath(path.join(entry.parentPath, entry.name), body));
    if (hasSibling) {
      rmSync(body);
      ctx.err(`note: ${ref}: task-author draft folder kept for remaining draft bodies\n`);
    } else {
      rmSync(draft, { recursive: true });
    }
  } catch {
    warn();
  }
}

/**
 * `cli task-op` (A393, issue #378 AC-8, AC-9): the tracker operations a task needs beyond the lifecycle's, for a project whose tasks.adapter is github, gitlab, jira or
 * linear. `create` makes a new issue from the task author's text and prints `created <ID>` (no run exists yet: a failure exits 1 and names the cause); `edit`, `comments`,
 * `cancel` and `reopen` act on the issue of a run, ID only from that run's recorded source (recordedRef), and a refusal or a failure is one warning naming the issue and
 * a ledger row, exit 0 (the run goes on). `comments` prints the issue's comments as external data. Usage errors exit 2.
 * A442 (issue 460, amends A393 SEC-1 for `edit`): `create` with no label argument sends the body's `## Labels`, and records the ID it made (adapters/lib.mjs
 * recordCreated); `edit` of an ID with no run is sent when that record names it; every other ID with no run is refused as before.
 * @param {Context} ctx @param {string[]} args @param {{ run?: typeof runTaskAdapter }} [opt]
 */
export function taskOpCommand(ctx, args, opt = {}) {
  const op = args[0] ?? '';
  const usageFail = () => { ctx.err(`${TASK_OP_USAGE}\n`); return 2; };
  if (!TASK_OPS.includes(op)) return usageFail();
  if (ctx.role !== 'lead' && !(op === 'create' && ctx.role === 'task_author')) { ctx.err(`task-op ${op} is denied for ${ctx.role} (the lead${op === 'create' ? ' or the task author' : ''} only)\n`); return 1; }
  if (op === 'create' && args.length === 3) {
    // A442 (issue 460 P9): no label argument: the labels of the body's `## Labels` section (an unreadable body is the adapter's refusal)
    let body = '';
    try { body = readFileSync(path.resolve(ctx.cwd, args[2]), 'utf8'); } catch { body = ''; }
    const { labels, ignored } = bodyLabels(body);
    for (const x of ignored) ctx.err(`warning: task-op create: "${Buffer.from(x, 'utf8').toString('latin1')}" under ## Labels is not a label (a list item of one or two words); it was left out\n`);
    if (labels !== '') args = [...args, labels];
  }
  if (isMcp(ctx)) {
    // A394: the same operations as request lines of the mcp source (arguments as below)
    const n = { create: [3, 4], edit: [4, 4], comments: [2, 2], cancel: [2, 2], reopen: [2, 3] }[op] ?? [0, 0];
    if (args.length < n[0] || args.length > n[1] || (op !== 'create' && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(args[1] ?? ''))) return usageFail();
    return mcpTaskOp(ctx, args);
  }
  const adapter = trackerAdapter(ctx);
  if (adapter === '') { ctx.err(`task-op needs tasks.adapter github, gitlab, jira or linear (built in; or mcp); this project's adapter is ${ctx.config().get('tasks.adapter', 'markdown')}: nothing was sent\n`); return 1; }
  if (op === 'create') {
    if (args.length !== 3 && args.length !== 4) return usageFail();
    const r = (opt.run ?? runTaskAdapter)(ctx, adapter, adapterArgs(['create', ...args.slice(1)]), { timeoutMs: callSeconds(ctx) * 1000 });
    const out = r === null ? [] : r.stdout.toString('latin1').split('\n').map(line).filter((l) => l !== '');
    const err = r === null ? [] : r.stderr.toString('latin1').split('\n').map(line).filter((l) => l !== '');
    const ref = out.length > 0 ? out[out.length - 1] : '';
    if (r === null || r.status !== 0 || !/^[A-Za-z][A-Za-z0-9_]*-[0-9]+$/.test(ref)) {
      ctx.err(`warning: task-op create: ${err.length > 0 ? err[err.length - 1] : `the ${adapter} adapter failed`}; no issue was created\n`);
      return 1;
    }
    for (const e of err.slice(0, 3)) ctx.err(`warning: ${ref}: ${e}\n`);
    // A442: the issue proofline made here may be edited with no run (requireRunOrCreated); a record that cannot be written only costs that
    const local = ctx.config().get('local_state', 'on') !== 'off';
    if (!recordCreated(ctx.root, ctx.env, adapter, ref, local)) ctx.err(`warning: ${ref}: the record of the issues created here (.agents/local/tracker/created.tsv) was not written${local ? '' : ' (local_state is off)'}; an edit of ${ref} needs its run\n`);
    else cleanupCreatedDraft(ctx, args[2], ref);
    ctx.out(`created ${ref}\n`);
    return 0;
  }
  const id = args[1] ?? '';
  const rest = args.slice(2);
  const want = { edit: 2, comments: 0, cancel: 0, reopen: -1 }[op];
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || (want >= 0 ? rest.length !== want : rest.length > 1)) return usageFail();
  const state = op === 'reopen' ? rest[0] ?? 'todo' : '';
  if (op === 'reopen' && !STATUS_STATES.includes(state)) { ctx.err(`unknown state: ${state} (${STATUS_STATES.join('|')})\n`); return 2; }
  const dir = runDir(ctx, id);
  let task = '';
  try { task = readFileSync(`${dir}/TASK.md`, 'latin1'); } catch { task = ''; }
  if (task === '' && op === 'edit' && editByRecord(ctx.root, ctx.env, adapter, id)) {
    // A442 (amends A393 SEC-1 for edit): an issue task-op create made here, with no run: sent on the user's request like a run's edit; a failure is one warning, exit 0
    const r = (opt.run ?? runTaskAdapter)(ctx, adapter, adapterArgs([op, id, ...rest]), { timeoutMs: callSeconds(ctx) * 1000 });
    const out = r === null ? [] : r.stdout.toString('latin1').split('\n').map(line).filter((l) => l !== '');
    const err = r === null ? [] : r.stderr.toString('latin1').split('\n').map(line).filter((l) => l !== '');
    if (r === null || r.status !== 0) { ctx.err(`warning: ${id}: ${err.length > 0 ? err[err.length - 1] : `the ${adapter} adapter failed (edit)`}; nothing was changed\n`); return 0; }
    for (const e of err.slice(0, 3)) ctx.err(`warning: ${id}: ${e}\n`);
    ctx.out(out.map((l) => `${l}\n`).join(''));
    return 0;
  }
  if (task === '') { ctx.err(`warning: ${id}: task-op ${op} needs the run of ${id} (its recorded source names the issue); nothing was sent; the run goes on\n`); return 0; }
  try { /** @type {{ acquire?: (p: string) => void } | null} */ (ctx.locks)?.acquire?.(`${dir}/.lock`); } catch (e) { ctx.err(`warning: ${id}: task-op ${op}: ${e instanceof Error ? line(e.message) : 'the run lock was not taken'}; nothing was sent; the run goes on\n`); return 0; }
  const sent = op === 'reopen' ? ['reopen', id, state] : adapterArgs([op, id, ...rest]);
  const raw = sendOp(ctx, adapter, id, op, sent, dir, task, opt);
  if (raw !== null) ctx.out(op === 'comments' ? raw : raw.split('\n').map(line).filter((l) => l !== '').map((l) => `${l}\n`).join(''));
  return 0;
}

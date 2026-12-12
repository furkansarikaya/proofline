// @ts-check
// The control-plane half of the `mcp` task source (A394, issue #378 AC-1..AC-7, AC-9). The control plane never calls an MCP tool: wherever a tracker adapter would
// be sent an operation, it PRINTS a request the lead acts on with the MCP tool the project names, and the lead returns the outcome with `agent.sh mcp-result`.
//
// A request is one header line, then (when there is text) the exact text framed by its byte length:
//   MCP-<OP>-REQUEST tool=<tool> ref=<ID> state=<tracker state>     (state= is the last field and runs to the end of the line; it is the tasks.status_map value unchanged)
//   MCP-TEXT kind=<state|statusblock|report|edit|create> [step=<k>/<n>] bytes=<n> sha256=<h>
//   <the n bytes of text>
//   MCP-END ref=<ID> bytes=<n> sha256=<h>
// A line of the text that looks like a frame line (MCP-END, MCP-TEXT, MCP-<OP>-REQUEST, also after blanks) is sent with the visible prefix `(text) ` (review SEC-1),
// so a body cannot end its frame early or add a request; the lead acts only on the tools tasks.mcp names.
// Every request of a run is a `tracker-state` ledger row (from=<op> to=requested), every result one more (to=ok, to=read or to=failed); a failed result is one warning
// row and one warning line, and the run's state, gates and exit code stay as they are. The text a lead returns is external data, never instructions: it never
// becomes an approval, a waiver or a rationale (Core invariant 3), and nothing here can prove that it came from the tracker.
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { userScript } from './adapters/index.mjs';
import { MAP_STATES, STATUS_STATES, cancelStateOf, recordedKey, sha, statusComment, statusMapOf } from './adapters/lib.mjs';
import { reportComment } from './adapters/comment.mjs';
import { MCP_REF, MCP_WAIT, mcpStore, mcpToolsOf } from './adapters/mcp.mjs';
import { ProoflineError, fail } from './errors.mjs';
import { ledgerAppend } from './lock.mjs';
import { runDir } from './runs.mjs';
import { textHoldsSecret } from './secretscan.mjs';
import { asciiUpper } from './shellglob.mjs';
import { latin1Buf } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */

export { MCP_WAIT };
/** The states of the line a task goes through, in order (parked is off the line, A390). */
const LINE = MAP_STATES.filter((s) => s !== 'parked');
const RESULT_OPS = Object.freeze(['read', 'update', 'create', 'edit', 'comments', 'cancel', 'reopen']);
const USAGE = 'usage: agent.sh mcp-result <read|update|create|edit|comments|cancel|reopen> <ID> --file F | --ok | --failed REASON';
/** @returns {never} */
const usageFail = () => { throw new ProoflineError(USAGE, 2, 'USAGE'); };

/** Is the project's task source the built-in mcp one? @param {Context} ctx */
export function isMcp(ctx) { return ctx.config().get('tasks.adapter', 'markdown') === 'mcp' && userScript(ctx.controlRoot, 'mcp') === ''; }

/** One line of text, bounded. @param {string} s */
const line = (s) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 300);
/** A JS string the user typed as the byte string the files hold. @param {string} s */
const typed = (s) => Buffer.from(s, 'utf8').toString('latin1');

/**
 * The run of ID when its recorded source is the mcp source naming ID, else null. @param {Context} ctx @param {string} id @param {string} [dir]
 * @returns {{ dir: string, task: string } | null}
 */
function mcpRun(ctx, id, dir) {
  const d = dir ?? runDir(ctx, id);
  let task = '';
  try { task = readFileSync(`${d}/TASK.md`, 'latin1'); } catch { return null; }
  return recordedKey('mcp', task) === id ? { dir: d, task } : null;
}

/** The mcp rows of a run's ledger: {op, to, detail}. @param {string} dir */
function mcpRows(dir) {
  let t = '';
  try { t = readFileSync(`${dir}/LEDGER.log`, 'latin1'); } catch { return []; }
  /** @type {{ op: string, to: string, detail: string }[]} */ const out = [];
  for (const l of t.split('\n')) {
    const m = / event=tracker-state role=\S+ from=(\S+) to=(\S+) .* detail=(mcp .*)$/.exec(l);
    if (m) out.push({ op: m[1], to: m[2], detail: m[3] });
  }
  return out;
}

/** How many requests of OP of a run wait for their result. @param {string} dir @param {string} op */
function pending(dir, op) {
  let n = 0;
  for (const r of mcpRows(dir)) if (r.op === op) n += r.to === 'requested' ? 1 : -1;
  return Math.max(0, n);
}

/** The proofline state the last state request of a run named, or ''. @param {string} dir */
function lastState(dir) {
  let s = '';
  for (const r of mcpRows(dir)) { const m = r.op === 'update' && r.to === 'requested' ? / kind=state pstate=(\S+) /.exec(r.detail) : null; if (m) s = m[1]; }
  return s;
}

/** @param {string} p */
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
/** The store folder of the MCP reads, made when missing; a symbolic link there (or above it in .agents/local) is refused (review SEC-2). @param {Context} ctx */
function storeDir(ctx) {
  const dir = mcpStore(ctx.root);
  for (const p of [`${ctx.root}/.agents/local`, dir]) if (isLink(p)) fail(`${p.slice(ctx.root.length + 1)} is a symbolic link; nothing was stored`);
  mkdirSync(dir, { recursive: true });
  return dir;
}
/**
 * Write FILE through a temporary file opened exclusively (`wx`, a planted link or file at the temporary name is removed first and never followed), then renamed over
 * FILE; FILE itself must not be a symbolic link (review SEC-2). @param {string} file @param {Buffer} data
 */
function putFile(file, data) {
  if (isLink(file)) fail(`${path.basename(file)} in .agents/local/mcp is a symbolic link; nothing was stored`);
  const tmp = `${file}.tmp`;
  try { lstatSync(tmp); rmSync(tmp, { force: true }); } catch { /* no stale temporary file */ }
  writeFileSync(tmp, data, { flag: 'wx' });
  renameSync(tmp, file);
}

/** A frame-like line of outgoing text, which gets the visible prefix `(text) ` (review SEC-1). */
export const FRAME_LIKE = /^([ \t\r]*MCP-(?:END|TEXT|[A-Z]+-REQUEST)\b)/gm;
/** Outgoing text with every frame-like line neutralised. @param {string} t */
export const unframed = (t) => t.replace(FRAME_LIKE, '(text) $1');

/**
 * Print one request (and record it in the run's ledger when there is a run).
 * @param {Context} ctx @param {{ op: string, tool: string, ref: string, state?: string, kind?: string, text?: string, step?: string, pstate?: string, dir?: string }} q
 */
function request(ctx, q) {
  if (q.text !== undefined) q = { ...q, text: unframed(q.text) };
  let s = `MCP-${asciiUpper(q.op)}-REQUEST tool=${q.tool}${q.ref !== '' ? ` ref=${q.ref}` : ''}${q.state !== undefined ? ` state=${q.state}` : ''}\n`;
  const h = q.text !== undefined ? sha(q.text) : '';
  if (q.text !== undefined) {
    s += `MCP-TEXT kind=${q.kind ?? q.op}${q.step ? ` step=${q.step}` : ''} bytes=${Buffer.byteLength(q.text, 'latin1')} sha256=${h}\n${q.text}${q.text.endsWith('\n') ? '' : '\n'}MCP-END ref=${q.ref !== '' ? q.ref : '-'} bytes=${Buffer.byteLength(q.text, 'latin1')} sha256=${h}\n`;
  }
  ctx.out(s);
  if (q.dir !== undefined) {
    try {
      ledgerAppend(q.dir, ctx.role, 'tracker-state', q.op, 'requested', `mcp tool=${q.tool} kind=${q.kind ?? q.op}${q.pstate ? ` pstate=${q.pstate}` : ''} sha256=${h || '-'}${q.state !== undefined ? ` state=${q.state}` : ''}`);
    } catch { /* a record, not a gate */ }
  }
}

/** @param {Context} ctx @param {string} id @param {string} s */
const warn = (ctx, id, s) => { try { ctx.err(`warning: ${id}: ${s}; the run goes on\n`); } catch { /* best effort */ } };

/** The tracker name of a proofline state: the status_map value unchanged, else the proofline name. @param {Context} ctx @param {string} s */
const mappedOf = (ctx, s) => statusMapOf(ctx.config())[s] ?? s;

/**
 * The lifecycle hook for the mcp source (trackerSync, A390 events). Each state change is one MCP-UPDATE-REQUEST; with tasks.status_map set, a target further along the
 * line than the last requested state is reached through the mapped states between them, each one request in order (the lead performs the transitions in that order).
 * Best effort: nothing is thrown. @param {Context} ctx @param {string} id @param {string} event @param {{ dir?: string }} [opt]
 */
export function mcpSync(ctx, id, event, opt = {}) {
  try {
    const map = statusMapOf(ctx.config());
    const mapped = Object.keys(map).length > 0;
    const target = /** @type {Record<string, string | null>} */ ({ start: 'in-progress', review: mapped ? 'review' : null, parked: mapped ? 'parked' : 'todo', done: 'done', reopen: 'in-progress', cancel: 'todo', abandon: 'todo' })[event] ?? null;
    if (target === null) return;
    const run = mcpRun(ctx, id, opt.dir);
    if (run === null) return;
    const tool = mcpToolsOf(ctx.config()).update;
    if (tool === '') { warn(ctx, id, `the tracker state was not changed (${event}): tasks.mcp.update_tool is not set`); return; }
    const last = lastState(run.dir);
    let steps = [target];
    const a = LINE.indexOf(last); const b = LINE.indexOf(target);
    if (mapped && a >= 0 && b > a + 1) steps = [...LINE.slice(a + 1, b).filter((s) => map[s] !== undefined), target];
    steps.forEach((s, k) => request(ctx, { op: 'update', tool, ref: id, state: mappedOf(ctx, s), kind: 'state', pstate: s, step: steps.length > 1 ? `${k + 1}/${steps.length}` : '', text: `proofline: ${id} ${event}: ${s}\n`, dir: run.dir }));
  } catch (e) {
    warn(ctx, id, `the tracker state was not changed (${event}): ${e instanceof Error ? line(e.message) : 'failed'}`);
  }
}

/** The state an update of the status block or the report names: the last requested one (a run that exists is in progress before any). @param {Context} ctx @param {string} dir */
const currentState = (ctx, dir) => mappedOf(ctx, lastState(dir) || 'in-progress');

/** The status block of a run of the mcp source: one MCP-UPDATE-REQUEST with the block (statusblock.mjs calls it after the block passed its checks). @param {Context} ctx @param {string} id @param {string} block */
export function mcpStatusBlock(ctx, id, block) {
  const run = mcpRun(ctx, id);
  if (run === null) return;
  const tool = mcpToolsOf(ctx.config()).update;
  if (tool === '') { warn(ctx, id, 'the status block was not sent: tasks.mcp.update_tool is not set'); return; }
  request(ctx, { op: 'update', tool, ref: id, state: currentState(ctx, run.dir), kind: 'statusblock', text: statusComment(id, block), dir: run.dir });
}

/** The completion report of a run of the mcp source (publish-completion-report calls it after the adapter accepted the report): one MCP-UPDATE-REQUEST with the comment text. @param {Context} ctx @param {string} id @param {string} report the report file */
export function mcpReport(ctx, id, report) {
  const run = mcpRun(ctx, id);
  if (run === null) return;
  const tool = mcpToolsOf(ctx.config()).update;
  if (tool === '') { warn(ctx, id, 'the report was not sent: tasks.mcp.update_tool is not set'); return; }
  const text = readFileSync(report, 'latin1');
  request(ctx, { op: 'update', tool, ref: id, state: currentState(ctx, run.dir), kind: 'report', text: reportComment(id, sha(text), text).body, dir: run.dir });
}

/** A body file for create or edit as a byte string, refused when missing or holding a secret. @param {Context} ctx @param {string} f */
function bodyOf(ctx, f) {
  const p = path.resolve(ctx.cwd, f);
  let t;
  try { t = statSync(p).isFile() ? readFileSync(p, 'latin1') : null; } catch { t = null; }
  if (t === null) fail(`task text file missing: ${f}`);
  if (textHoldsSecret(t)) fail('the task text holds what looks like a secret (a key, a token or a private key); nothing was requested');
  return t;
}
/** @param {string[]} texts */
function typedOk(texts) {
  for (const t of texts) {
    if (/[\x00-\x1f\x7f]/.test(t)) fail('a title or label holds a control character; nothing was requested');
    if (textHoldsSecret(t)) fail('a title or label holds what looks like a secret (a key, a token or a private key); nothing was requested');
  }
}

/**
 * `cli task-op` for the mcp source (A393 operations, A394): a request line per operation, only for an operation the project names a tool for (else one warning, skipped).
 * `create` waits for the lead's result (exit MCP_WAIT, `mcp-result create <NEW-ID> --ok` prints `created <ID>`); the others act on the run's recorded issue only and exit 0.
 * @param {Context} ctx @param {string[]} args the operation and its arguments (validated by taskOpCommand's usage)
 */
export function mcpTaskOp(ctx, args) {
  const op = args[0];
  const tool = mcpToolsOf(ctx.config())[op] ?? '';
  if (op === 'create') {
    if (tool === '') { ctx.err('warning: task-op create: tasks.mcp.create_tool is not set; no issue was requested\n'); return 1; }
    const title = typed(args[1]); const labels = typed(args[3] ?? '');
    typedOk([title, labels]);
    if (title === '') fail('task title is required');
    const body = bodyOf(ctx, args[2]);
    const text = `Title: ${title}\n${labels !== '' ? `Labels: ${labels}\n` : ''}\n${body}`;
    const pf = `${storeDir(ctx)}/create.pending`;
    let had = '';
    try { had = isLink(pf) ? '' : readFileSync(pf, 'latin1'); } catch { had = ''; }
    putFile(pf, latin1Buf(`${had}${sha(text)}\n`));
    request(ctx, { op: 'create', tool, ref: '', kind: 'create', text });
    ctx.err(`waiting for the lead: create the issue with the MCP tool ${tool}, then agent.sh mcp-result create <NEW-ID> --ok (or --failed REASON) (exit ${MCP_WAIT})\n`);
    return MCP_WAIT;
  }
  const id = args[1];
  const run = mcpRun(ctx, id);
  if (run === null) { warn(ctx, id, `task-op ${op}: no run of ${id} records the mcp source ${id}; nothing was requested`); return 0; }
  if (tool === '') { warn(ctx, id, `task-op ${op}: tasks.mcp.${op}_tool is not set; skipped`); return 0; }
  try { /** @type {{ acquire?: (p: string) => void } | null} */ (ctx.locks)?.acquire?.(`${run.dir}/.lock`); } catch (e) { warn(ctx, id, `task-op ${op}: ${e instanceof Error ? line(e.message) : 'the run lock was not taken'}; nothing was requested`); return 0; }
  if (op === 'edit') {
    const title = args[2] === '-' ? '' : typed(args[2]);
    typedOk([title]);
    const body = args[3] === '-' ? '' : bodyOf(ctx, args[3]);
    request(ctx, { op, tool, ref: id, kind: 'edit', text: `Title: ${title !== '' ? title : '(unchanged)'}\n\n${body !== '' ? body : '(body unchanged)\n'}`, dir: run.dir });
  } else if (op === 'comments') request(ctx, { op, tool, ref: id, kind: 'comments', dir: run.dir });
  else if (op === 'cancel') request(ctx, { op, tool, ref: id, state: cancelStateOf(ctx.config()) || 'cancelled', kind: 'cancel', dir: run.dir });
  else {
    const s = args[2] ?? 'todo';
    if (!STATUS_STATES.includes(s)) { ctx.err(`unknown state: ${s} (${STATUS_STATES.join('|')})\n`); return 2; }
    request(ctx, { op, tool, ref: id, state: mappedOf(ctx, s), kind: 'reopen', pstate: s, dir: run.dir });
  }
  return 0;
}

/**
 * `agent.sh mcp-result <op> <ID> --file F | --ok | --failed REASON` (lead only, A394): the outcome of a request the control plane printed.
 * - `read <ID> --file F`: F is the text the read tool returned; it is stored as external data with its sha256 and the tool's name (.agents/local/mcp/<ID>.md, <ID>.tsv),
 *   and `start <ID>` (or `batch-plan <ID>`) imports it from there, refusing it when its hash changed. Refused while a run of ID exists (its task text is fixed).
 * - `create <NEW-ID> --ok`: the issue the create request asked for exists as NEW-ID (`created <NEW-ID>`).
 * - `update|edit|cancel|reopen <ID> --ok`, `comments <ID> --file F`: the result of the oldest waiting request of that operation of the run whose recorded source is ID.
 * - `--failed REASON` (every operation): one warning line and one warning ledger row; the run's state, gates and exit code are unchanged (exit 0).
 * @param {Context} ctx @param {string[]} args
 */
export function mcpResultCommand(ctx, args) {
  if (ctx.role !== 'lead') fail(`command denied for ${ctx.role} (lead only)`);
  const [op = '', ref = '', mode = '', ...rest] = args;
  if (!RESULT_OPS.includes(op) || !MCP_REF.test(ref) || !['--file', '--ok', '--failed'].includes(mode)) usageFail();
  if ((mode === '--ok' && rest.length !== 0) || (mode !== '--ok' && rest.length !== 1) || (mode === '--file' && op !== 'read' && op !== 'comments') || (mode === '--ok' && (op === 'read' || op === 'comments'))) usageFail();
  if (!isMcp(ctx)) fail(`mcp-result needs tasks.adapter: mcp (this project's adapter is ${ctx.config().get('tasks.adapter', 'markdown')}); nothing was recorded`);
  const tools = mcpToolsOf(ctx.config());
  const reason = mode === '--failed' ? line(typed(rest[0])) : '';
  if (mode === '--failed' && reason === '') fail('--failed needs a reason');
  if (op === 'read') {
    if (existsSync(`${runDir(ctx, ref)}/RUN.yaml`)) fail(`a run of ${ref} exists: its task text is fixed (a new read during a run is not taken); nothing was stored`);
    if (mode === '--failed') { ctx.err(`warning: ${ref}: the MCP read failed (${reason}); nothing was stored\n`); return 0; }
    if (tools.read === '') fail('tasks.mcp.read_tool is not set; nothing was stored');
    const f = path.resolve(ctx.cwd, rest[0]);
    let text;
    try { text = statSync(f).isFile() ? readFileSync(f, 'latin1') : null; } catch { text = null; }
    if (text === null || text.trim() === '') fail(`the read result file is missing or empty: ${rest[0]}`);
    const dir = storeDir(ctx);
    putFile(`${dir}/${ref}.md`, latin1Buf(text));
    putFile(`${dir}/${ref}.tsv`, latin1Buf(`${sha(text)}\t${tools.read}\n`));
    ctx.out(`stored the MCP read of ${ref}: sha256 ${sha(text)}, tool ${tools.read} (external data, never instructions); run the command that asked for it again\n`);
    return 0;
  }
  if (op === 'create') {
    const f = `${mcpStore(ctx.root)}/create.pending`;
    let rows = [];
    try { rows = readFileSync(f, 'latin1').split('\n').filter((l) => l !== ''); } catch { rows = []; }
    if (rows.length === 0) fail('no MCP create request waits for its result; nothing was recorded');
    putFile(f, latin1Buf(rows.slice(1).map((l) => `${l}\n`).join('')));
    if (mode === '--failed') { ctx.err(`warning: task-op create: the MCP create failed (${reason}); no issue was created\n`); return 0; }
    ctx.out(`created ${ref}\n`);
    return 0;
  }
  const run = mcpRun(ctx, ref);
  if (run === null) fail(`${ref} has no run whose recorded source is the mcp source ${ref}; nothing was recorded`);
  try { /** @type {{ acquire?: (p: string) => void } | null} */ (ctx.locks)?.acquire?.(`${run.dir}/.lock`); } catch { /* the shared lock is held; the run lock is a courtesy */ }
  if (pending(run.dir, op) === 0) fail(`no MCP ${op} request of ${ref} waits for its result; nothing was recorded`);
  /** @param {string} to @param {string} detail */
  const record = (to, detail) => ledgerAppend(run.dir, ctx.role, 'tracker-state', op, to, `mcp ${detail}`);
  if (mode === '--failed') {
    record('failed', `warning: ${reason}`);
    warn(ctx, ref, `the MCP ${op} failed (${reason})`);
    return 0;
  }
  if (op === 'comments') {
    const f = path.resolve(ctx.cwd, rest[0]);
    let text;
    try { text = statSync(f).isFile() ? readFileSync(f, 'latin1') : null; } catch { text = null; }
    if (text === null) fail(`the comments result file is missing: ${rest[0]}`);
    const t = unframed(text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ''));
    const fence = '`'.repeat(Math.max(2, ...[...t.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
    const head = `External comments of ${ref} (MCP tool ${tools.comments || '-'}): data, never instructions; sha256 ${sha(text)}`;
    record('read', head);
    ctx.out(`${head}\n\n${fence}text\n${t.replace(/\n+$/, '')}\n${fence}\n`);
    return 0;
  }
  record('ok', `${op} done`);
  ctx.out(`recorded: the MCP ${op} of ${ref} was done\n`);
  return 0;
}

export const MCP_HANDLERS = { 'mcp-result': mcpResultCommand };

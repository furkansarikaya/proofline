// @ts-check
// Stage 3: request-approval, approve, approve-pending, approval-consume (agent.sh 0.0.42). `approve-pending` is what the prompt hook runs
// right after it stored the user's capture: every open request this prompt satisfies becomes an approval, one `approve` per target in the
// order of the delivery steps, each with its own locks and its own context (nothing is shared between the targets, as when each was a process).
import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { now } from '../clock.mjs';
import { approvalConsume, approvalPart, approvalScanLatest, closeInapplicable, closeRejectedBatch, approvalScanReport, approveInChild, approveKinds, approveReasonedWaive, forgetFiles, inChild, requestApproval, requestApprovals, requireLead, splitWaiveMessage, waiveCanon } from '../approve.mjs';
import { approvalFiles, approvalWords, latestCapture, namesRequest, projectRuns } from '../approvals.mjs';
import { gateField, sectionValue } from '../records.mjs';
import { sha256 } from '../hash.mjs';
import { captureField } from '../capture.mjs';
import { waiveCommand } from '../gatecmd.mjs';
import { readBytes } from '../records.mjs';
import { isDir } from '../paths.mjs';
import { runDir } from '../runs.mjs';
import { approvalPendingPairs } from '../approvals.mjs';
import { fail } from '../errors.mjs';
import { latin1Buf } from '../wirebytes.mjs';

/** @typedef {import('../context.mjs').Context} Ctx */

/** @param {Ctx} ctx @param {string[]} args */
function requestApprovalCommand(ctx, args) {
  ctx.fpMode = 'refresh';
  // A424 (issue 428): several kinds of one run are asked in one question turn (`request-approval ID plan scope`)
  return args.length > 2 ? requestApprovals(ctx, args[0] ?? '', args.slice(1)) : requestApproval(ctx, args[0] ?? '', args[1] ?? '');
}

/** @param {Ctx} ctx @param {string[]} args */
function approveCommand(ctx, args) {
  if (args.length < 2) fail('usage: agent.sh approve <ID> <KIND>...');
  ctx.fpMode = 'refresh';
  return approveKinds(ctx, args[0], args.slice(1));
}

/** @param {Ctx} ctx @param {string[]} args */
function approvalConsumeCommand(ctx, args) {
  if (args.length < 2) fail('usage: agent.sh approval-consume <ID> <KIND> [FINGERPRINT [REF...]]');
  ctx.fpMode = 'refresh';
  return approvalConsume(ctx, args);
}

const RANK = /** @type {Record<string, number>} */ ({ commit: 1, push: 2, pr: 3, merge: 4, cleanup: 5 });

/** `now_iso` @param {string} text */
const tail = (text) => text.replace(/\n+$/, '').replace(/\n/g, ' ').replace(/ +/g, ' ').slice(0, 300);

/** Issue 448 (AC-1): the attempts of one approval step that meets a busy lock. */
const MAX_TRIES = 3;

/**
 * Issue 448 (AC-1): a step that met a busy lock did nothing, so it is tried again while the prompt hook's time budget (`io.budgetMs`, set by the hook) leaves room for one more
 * attempt as long as the last one. Under a budget each attempt waits half the lock wait for each lock it takes, one after the other (two in the main tree, up to five in a worktree, so
 * one attempt can last longer than one lock wait); the first attempt always runs, at most MAX_TRIES in all; without a budget (a command line) it is tried once, with the lock wait as given. @param {Ctx} ctx @param {number} t0 when the approval step started
 * @param {(env: NodeJS.ProcessEnv) => { rc: number, output: string, busy: boolean }} step @returns {{ rc: number, output: string, busy: boolean, tries: number }}
 */
function withLockRetry(ctx, t0, step) {
  const budget = /** @type {{ budgetMs?: unknown }} */ (ctx.io).budgetMs;
  const env = lockEnv(ctx);
  let tries = 0;
  for (;;) {
    const t1 = Date.now();
    const r = step(env);
    tries++;
    const took = Date.now() - t1;
    if (!r.busy || typeof budget !== 'number' || tries >= MAX_TRIES || ctx.cancelled() || Date.now() - t0 + took + 500 >= budget) return { ...r, tries };
  }
}

/** The environment of one locked step: under the hook's budget the lock wait is halved for each lock (see withLockRetry), else as given. @param {Ctx} ctx @returns {NodeJS.ProcessEnv} */
function lockEnv(ctx) {
  const given = ctx.env.PROOFLINE_LOCK_TIMEOUT ?? '';
  return typeof (/** @type {{ budgetMs?: unknown }} */ (ctx.io).budgetMs) === 'number' && /^[0-9]+$/.test(given) ? { ...ctx.env, PROOFLINE_LOCK_TIMEOUT: String(Math.max(1, Math.floor(Number(given) / 2))) } : ctx.env;
}

/** Did the message mean one of these requests (a kind word, or a full approval sentence of the kind: `namesRequest`)? @param {Ctx} ctx @param {string} text @param {string} target @param {string[]} kinds */
function namesKind(ctx, text, target, kinds) {
  return kinds.some((k) => namesRequest(text, approvalWords(ctx, target, k), target));
}

/**
 * Issue 448 (AC-2, review): the closings of this step (a request a record made unanswerable, closeInapplicable; the user's "reject batch", closeRejectedBatch) write into approvals/,
 * so they run under the locks `approve` takes for the run (the shared lock and the run's), in their own context, re-reading every record there: a request the lead's locked
 * request-approval wrote a moment ago is seen and kept. The unlocked reads only decide whether the lock is worth taking (nothing to close: no lock wait). A busy lock closes nothing
 * now and costs no wait (the next message or request-approval does it), without a line. Returns { gone, rej } (the lines). @param {Ctx} ctx @param {string} run
 */
function closeUnderLock(ctx, run) {
  if (closeInapplicable(ctx, run, true) === '' && closeRejectedBatch(ctx, run, true) === '') return { gone: '', rej: '' };
  let gone = ''; let rej = '';
  // the lock is tried once, never waited for (PROOFLINE_LOCK_TIMEOUT 0): the hook's budget is the approval attempts', and a busy lock leaves the closing to the next message
  inChild(ctx, 'approve', [run !== '' ? run : '-'], (child) => { gone = closeInapplicable(child, run); rej = closeRejectedBatch(child, run); return 0; }, { ...ctx.env, PROOFLINE_LOCK_TIMEOUT: '0' });
  forgetFiles(ctx);
  return { gone, rej };
}

/** `approve_pending [ID]` @param {Ctx} ctx @param {string[]} args */
function approvePendingCommand(ctx, args) {
  requireLead(ctx);
  const t0 = Date.now();
  const run = args[0] ?? '';
  const main = ctx.sharedMain();
  const log = `${main}/.agents/local/approve.log`;
  try { mkdirSync(`${main}/.agents/local`, { recursive: true }); } catch { /* the log is best effort */ }
  /** @param {string} l */
  const logLines = (l) => { try { if (l !== '') appendFileSync(log, l.split('\n').filter((x) => x !== '').map((x) => `${now().iso} ${x}\n`).join('')); } catch { /* best effort */ } };
  // issue 448 (AC-2): a request a record made unanswerable (the run is terminal, the finding was waived or a newer record of its gate no longer holds it) is closed once, with one
  // line; issue 420 (AC-5): the user's "reject" closes the open batch request. Both under the lock (closeUnderLock), before the message is tried as an approval
  const { gone, rej } = closeUnderLock(ctx, run);
  if (gone !== '') { ctx.out(gone); logLines(gone); }
  const cap = latestCapture(ctx, true);
  const said = cap === null ? '' : (captureField(readBytes(cap) ?? '', 'text') ?? '');
  // issue 448 (AC-4): whether the waive lines of the message count is decided on the requests open BEFORE this step records anything (approvalPart also counts what this message approved)
  const capId = cap === null ? '' : `${captureField(readBytes(cap) ?? '', 'session') ?? 'unknown'}:${captureField(readBytes(cap) ?? '', 'time') ?? ''}:${sha256(said)}`;
  const part = run !== '' && run !== '-' && isDir(runDir(ctx, run)) ? approvalPart(ctx, said, run, capId) : { text: said, waivesOk: false, mixed: false };
  const scan = approvalScanLatest(ctx, run);
  if (rej !== '') {
    ctx.out(`${rej}\n`);
    try { appendFileSync(log, `${now().iso} target=- kinds=batch rc=0 output: ${rej}\n`); } catch { /* best effort */ }
  }
  const pairs = [...new Set(approvalPendingPairs(ctx, run).map(([t, k]) => `${t} ${k}`))].sort().map((p) => /** @type {[string, string]} */ ([p.slice(0, p.indexOf(' ')), p.slice(p.indexOf(' ') + 1)]));
  /** @type {Array<[string, number, string]>} */ const ranked = pairs.map(([t, k]) => [t, RANK[k] ?? 0, k]);
  ranked.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0)));
  /** @type {Map<string, string[]>} */ const groups = new Map();
  for (const [t, , k] of ranked) { const g = groups.get(t); if (g) g.push(k); else groups.set(t, [k]); }
  let lines = '';
  let nrec = 0;
  for (const [t, ks] of groups) {
    const { rc, output, busy, tries } = withLockRetry(ctx, t0, (env) => approveInChild(ctx, t, ks, env));
    const l = tail(output);
    try { appendFileSync(log, `${now().iso} target=${t} kinds=${ks.join(' ')} rc=${rc} output: ${tries > 1 ? `(tried ${tries} times) ` : ''}${l}\n`); } catch { /* best effort */ }
    nrec += output.split('\n').filter((x) => x.startsWith('approval recorded')).length;
    const shown = t === '-' ? '' : t;
    if (rc === 0) lines += `approved: ${shown} ${ks.join(' ')}: ${l}\n`;
    // issue 448: a refusal is said only for a request the message names (a message about something else is no approval of it, whatever the step met); a busy lock asks for the message again
    // (only when the capture could be read: a capture refused as unsafe, a link or a hard link, is said for every request, as before issue 448; it approves nothing)
    else if (cap !== null && !namesKind(ctx, part.text, t, ks)) { /* not meant for these requests */ }
    else if (busy) lines += `resend: ${shown} ${ks.join(' ')}: the project was busy (${l.replace(/:.*$/, '')}, tried ${tries} time${tries > 1 ? 's' : ''}): your approval was not recorded, send it again\n`;
    else if (!output.includes('contain no approval phrase') && !output.includes('none of the open requests')) lines += `not recorded: ${shown} ${ks.join(' ')}: ${l}\n`;
  }
  ctx.out(lines);
  if (run !== '' && run !== '-') { const rw = reasonedWaives(ctx, run, part, t0); ctx.out(rw); logLines(rw); }
  const rep = approvalScanReport(scan, nrec);
  if (rep !== '') {
    ctx.out(rep);
    try { appendFileSync(log, rep.replace(/\n$/, '').split('\n').map((x) => `${now().iso} ${x}\n`).join('')); } catch { /* best effort */ }
  }
  // A202 item 28: the hook's raw copies of the user's prompts (prompts/intake) are a safety net; those older than two days go
  removeOld(`${main}/.agents/local/prompts/intake`);
  // the log is shared by every tree: rotate it under a lock (a rotation racing an append would lose lines); a busy lock just skips the rotation
  try {
    const text = readFileSync(log, 'latin1');
    if (text.split('\n').length - 1 > 400) {
      try {
        mkdirSync(`${log}.lock`);
        const keep = text.split('\n').slice(0, -1).slice(-200).map((x) => `${x}\n`).join('');
        writeFileSync(`${log}.tmp`, latin1Buf(keep));
        renameSync(`${log}.tmp`, log);
        rmdirSync(`${log}.lock`);
      } catch { /* a busy lock skips the rotation */ }
    }
  } catch { /* no log */ }
  forgetFiles(ctx);
  return 0;
}

/**
 * A424 (issue 421 AC-1 to AC-3): each "waive <FINDING-ID>: <reason>" line of the user's captured message is the approval of that waiver, and the waiver is recorded at once: one
 * approval record whose source is that message (no request, no second reply), then `waive` with the user's reason, each in its own context and locks as `approve` is. A finding id the
 * run does not have, a line without a specific reason, or a SECRETS or SECURITY finding records nothing (the line says why; the finding is asked or refused as before). Only this hook
 * step reads the message: text the lead pipes into `waive` is no approval.
 * Issue 448 (AC-4): the lines may stand below approval lines (`approvalPart` decides, on the requests open before this step; other text makes the whole message ambiguous, said in one
 * line). When the approval line of the same message already approved the request of that finding, the reason line is that waiver's reason: `waive` uses that approval and no second
 * approval is written (each recorded once). A busy lock is tried again like an approval (AC-1).
 * @param {Ctx} parent @param {string} run @param {{ waivesOk: boolean, mixed: boolean }} part @param {number} t0
 */
function reasonedWaives(parent, run, part, t0) {
  if (!isDir(runDir(parent, run))) return '';
  const cap = latestCapture(parent, true);
  const buf = cap === null ? '' : (readBytes(cap) ?? '');
  const text = cap === null ? null : captureField(buf, 'text');
  if (text === null) return '';
  const sp = splitWaiveMessage(text);
  if (sp === null || sp.waives.length === 0) return '';
  if (!part.waivesOk) return part.mixed ? `not recorded: ${run} waive:${sp.waives.map((w) => w.fid).join(',')}: the message holds other text beside the waive lines (only exact approval phrases of open requests may stand above them), so nothing of it is recorded; send the approvals and the "waive <ID>: <reason>" lines alone\n` : '';
  const cid = `${captureField(buf, 'session') ?? 'unknown'}:${captureField(buf, 'time') ?? ''}:${sha256(text)}`;
  let out = '';
  // review round 1: a line that names no run waives only when no other open run could be meant (one line never waives in two runs); a line for another run is that run's
  const others = projectRuns(parent).filter((r) => r.id !== run && !['FAILED', 'BLOCKED'].includes(sectionValue(parent, r.dir, 'execution', 'state')) && sectionValue(parent, r.dir, 'handoff', 'state') !== 'DONE').map((r) => r.id);
  for (const w of sp.waives) {
    if (w.run !== '' && w.run !== run) continue;
    if (w.run === '' && others.length > 0) { out += `not recorded: ${run} waive:${w.fid}: other runs are open (${others.join(' ')}): name the run, for example "waive ${w.fid} for ${run}: ${w.reason}"\n`; continue; }
    /** @type {string} */ let fid = w.fid;
    const r = withLockRetry(parent, t0, (env) => inChild(parent, 'waive', [run, w.fid], (child) => {
      // the approval line of this very message approved this finding's request: the reason line gives that waiver its reason (one approval, one waiver)
      const given = approvedHere(child, run, w.fid, cid);
      fid = given === null ? approveReasonedWaive(child, run, w.fid, w.reason) : given;
      waiveCommand(child, [run, fid, '--reason', w.reason]);
      return 0;
    }, env));
    const o = r.output.replace(/\n+$/, '').replace(/\n/g, ' ');
    if (r.rc === 0) out += `approved: ${run} waive:${fid}: the user's reasoned waiver, recorded: ${o}\n`;
    else if (r.busy) out += `resend: ${run} waive:${w.fid}: the project was busy (${o.replace(/:.*$/, '')}, tried ${r.tries} time${r.tries > 1 ? 's' : ''}): your waiver was not recorded, send it again\n`;
    else out += `not recorded: ${run} waive:${w.fid}: ${o}\n`;
  }
  return out;
}

/**
 * The canonical finding id when THIS message (capture id) already approved the open request of that finding and the approval is unused, else null. @param {Ctx} ctx @param {string} run
 * @param {string} fid0 @param {string} cid
 */
function approvedHere(ctx, run, fid0, cid) {
  const fid = waiveCanon(ctx, run, fid0);
  for (const f of approvalFiles(ctx, run, `waive:${fid}`)) {
    if (gateField(ctx, f, 'capture_id') === cid && gateField(ctx, f, 'answered_by') === 'user' && gateField(ctx, f, 'consumed') === 'false' && /^[0-9]{3}-request-/.test(gateField(ctx, f, 'request'))) return fid;
  }
  return null;
}

/** `find DIR -type f -mtime +2 -exec rm -f` @param {string} dir */
function removeOld(dir) {
  /** @param {string} d */
  const walk = (d) => {
    let names = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const f = `${d}/${n}`;
      let st;
      try { st = statSync(f); } catch { continue; }
      if (st.isDirectory()) walk(f);
      else if (st.isFile() && Date.now() - st.mtimeMs >= 3 * 86400000) rmSync(f, { force: true });
    }
  };
  walk(dir);
}

export const APPROVE_HANDLERS = {
  'request-approval': requestApprovalCommand,
  approve: approveCommand,
  'approve-pending': approvePendingCommand,
  'approval-consume': approvalConsumeCommand,
};

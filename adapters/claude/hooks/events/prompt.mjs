// @ts-check
// UserPromptSubmit: the user-prompt capture for approvals and answered_by (GATES.md "Approvals"), then the approval step. Never for a dispatched
// specialist, whose prompt is the lead's. THE CAPTURE CONTRACT IS BYTE FOR BYTE (Invariant 3): the intake copy of the raw event (written by
// lib/context.mjs before anything else), prompts/<session>.json `{"session","time","sha256","text"}`, the history copy prompts/history/<time>-<sha8>.txt,
// the capture id <session>:<time>:<sha256>. The order is fixed: 1. the critical records (nothing else before them); 2. housekeeping; 3. the
// approval, bounded in time; 4. the ledger flush.
import { readFileSync, realpathSync, statSync, rmSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { append, isDir, isFile, mkdirp, names, put, putAtomic, readText, rmf } from '../lib/fsx.mjs';
import { jesc, jgetRaw, safe, sha256 } from '../lib/text.mjs';

const REQUEST = /^[0-9]{3}-request-.*\.yaml$/;

/**
 * Is a request really open in this approvals folder (A350)? A request counts only while no approval of its kind answers it: the newest request file of a kind
 * (`NNN-request-<slug>.yaml`) is open when no approval file `MMM-<slug>.yaml` has MMM >= NNN (the rule of the core's `pendingRequest`). An answered request file
 * stays on disk as history and is not waiting for anything.
 * @param {string} dir
 */
function hasOpenRequest(dir) {
  const all = names(dir);
  /** @type {Map<string, string>} */ const newest = new Map();   // slug -> highest request number
  for (const n of all) {
    const m = /^([0-9]{3})-request-(.*)\.yaml$/.exec(n);
    if (!m || !isFile(`${dir}/${n}`)) continue;
    if (m[1] > (newest.get(m[2]) ?? '')) newest.set(m[2], m[1]);
  }
  for (const [slug, num] of newest) {
    // issue 420: a closing record `MMM-closed-<slug>.yaml` (rejected by the user, or superseded) ends it as well
    const answered = all.some((n) => { const a = /^([0-9]{3})-(.*)\.yaml$/.exec(n); return a !== null && (a[2] === slug || a[2] === `closed-${slug}`) && a[1] >= num; });
    if (!answered) return true;
  }
  return false;
}

/** Does the reply name the run as a whole word (case folded; a run id is letters, digits, `-` and `_`)? `W-1` is not named by `W-10`. @param {string} reply @param {string} run */
function namesRun(reply, run) {
  const low = reply.toLowerCase(); const id = run.toLowerCase();
  for (let i = low.indexOf(id); i !== -1; i = low.indexOf(id, i + 1)) {
    if (!/[a-z0-9_-]/.test(low[i - 1] ?? ' ') && !/[a-z0-9_-]/.test(low[i + id.length] ?? ' ')) return true;
  }
  return false;
}

/** Does any file under one of the folders hold the text? (`grep -rlF`) @param {string[]} dirs @param {string} needle */
function anyFileHolds(dirs, needle) {
  /** @param {string} d @returns {boolean} */
  const walk = (d) => {
    for (const n of names(d)) {
      const p = `${d}/${n}`;
      if (isDir(p)) { if (walk(p)) return true; } else if (isFile(p) && readText(p).includes(needle)) return true;
    }
    return false;
  };
  return dirs.some(walk);
}

/** The first N lines that start with PREFIX, the prefix removed, each cut to CUT characters (when given). @param {string} text @param {string} prefix @param {number} n @param {number} [cut] */
function prefixed(text, prefix, n, cut) {
  return text.split('\n').filter((l) => l.startsWith(prefix)).slice(0, n).map((l) => (cut ? [...l.slice(prefix.length)].slice(0, cut).join('') : l.slice(prefix.length)));
}

/** The approval step's messages from its output, after PREV (a recorded approval replaces it, the other lines are appended). @param {string} out @param {string} prev */
function approvalMessages(out, prev) {
  let msgs = prev;
  const ok = prefixed(out, 'approved: ', 3);
  const bad = prefixed(out, 'not recorded: ', 1)[0] ?? '';
  if (ok.length) msgs = `proofline: approval recorded: ${ok.join(';')}`;
  if (bad !== '') msgs = `${msgs !== '' ? `${msgs} ` : ''}proofline: approval NOT recorded: ${[...bad].slice(0, 240).join('')} (log: .agents/local/approve.log; nothing retries it: the lead asks you again when it is still needed). No command is needed from you.`;
  // issue 448 (AC-1): the approval step met a busy lock after its retries: the user sends the approval again (nothing retries it later)
  const rs = prefixed(out, 'resend: ', 3, 240);
  if (rs.length) msgs = `${msgs !== '' ? `${msgs} ` : ''}proofline: approval NOT recorded: ${rs.join('; ')} (log: .agents/local/approve.log).`;
  const ignored = prefixed(out, 'ignored approval reply segment: ', 1, 200);
  if (ignored.length) msgs += ` proofline: ignored approval reply segment: ${ignored[0]}`;
  const mu = prefixed(out, 'multi: ', 11, 200);
  if (mu.length) msgs = `${msgs !== '' ? `${msgs} ` : ''}proofline: several approvals in one message: ${mu.join(';')}`;
  // A410: a segment refused because several runs wait, with the run names to type; each run's step names it alike, so it is said once
  // issue 420: the user's "reject" closed the open batch request
  // issue 448 (AC-2): a request a record made unanswerable is closed, each with its one line
  const cl = prefixed(out, 'closed: ', 3, 300);
  if (cl.length) msgs = `${msgs !== '' ? `${msgs} ` : ''}proofline: request ${cl.join('; request ')}`;
  const ru = [...new Set(prefixed(out, 'runs: ', 20, 300))].slice(0, 5);
  if (ru.length) msgs = `${msgs !== '' ? `${msgs} ` : ''}proofline: ${ru.join('; ')}`;
  return msgs;
}

/** @param {import('../lib/context.mjs').HookContext} ctx */
export async function handle(ctx) {
  if (!ctx.parsed || ctx.sub || ctx.role !== 'lead') return undefined;
  const pt = jgetRaw(ctx.input, 'prompt'); // the prompt exactly as sent
  // A finished background agent arrives as a "prompt" (<task-notification>): not the user's words. It must not replace the user's capture
  // (an answer recorded afterwards compared against it) and cannot approve anything.
  if (pt.startsWith('<task-notification>')) return undefined;
  if (!ctx.once()) return undefined;
  const prompts = `${ctx.sharedLocal}/prompts`;
  if (!isDir(prompts) && !mkdirp(prompts)) return undefined;
  ctx.tick(); const c0 = ctx.v;
  // the ONE capture writer: the project's core/capture.mjs (the bytes of the old shell hook; tests/golden/capture)
  const cap = await ctx.capture();
  const rawSession = ctx.get('session_id');
  const sess = cap ? cap.safeSession(rawSession) : safe(rawSession) || 'unknown';
  const h = sha256(Buffer.from(pt, 'utf8'));
  const capS = ctx.s; // the capture id of THIS message keeps this second
  if (cap) cap.storePrompt(ctx.sharedLocal, rawSession, ctx.s, pt);
  /** The capture of THIS event, handed to the approval step: it never selects "the newest capture" from disk. */
  const promptCapture = { session: sess, time: capS, sha256: h, text: pt };
  ctx.step('capture', c0);
  // The previous run of this hook did not finish (killed at the runtime's timeout): say so plainly. An .approving- marker of another session
  // that is older than two minutes is left over from a killed hook too: removed (A171), never reported here.
  const marker = `${prompts}/.approving-${sess}`;
  let warn = '';
  if (isFile(marker)) {
    warn = "proofline: the approval hook for the user's previous message did not finish (it timed out), so an approval in that message was NOT recorded. Tell the user plainly that the approval was not recorded and ask them to repeat it.";
    rmf(marker);
  }
  const old = Date.now() - 2 * 60000;
  for (const n of names(prompts)) {
    if (!n.startsWith('.approving-')) continue;
    try { if (statSync(`${prompts}/${n}`).mtimeMs < old) rmSync(`${prompts}/${n}`, { force: true }); } catch { /* gone */ }
  }
  ctx.sweep();
  trimSpool(`${ctx.localDir}/hook-times`);
  // Approvals are recorded here, by the runtime, from the user's own reply (A41): every open request this prompt satisfies (approval phrase and
  // kind word, single-use) becomes an approval. The lead never runs `agent.sh approve`; a prompt that approves nothing changes nothing.
  // Fast path: agent.sh starts only when an approval request is open; a marker left behind means a timeout.
  let msgs = '';
  let ignoredReply = false;
  const budgetMs = ctx.approveBudget * 1000;
  let used = 0; // milliseconds of the approval budget spent so far
  const requestOpen = [`${ctx.sroot}/.agents/runs/${ctx.act}/approvals`, `${ctx.sharedLocal}/approvals`].some(hasOpenRequest);
  /** @param {string} run @param {string} tree */
  const timeoutMsg = (run, tree) => (anyFileHolds([`${tree}/.agents/runs/${run}/approvals`, `${ctx.sharedLocal}/approvals`], `capture_id: "${sess}:${capS}:${h}"`)
    ? "proofline: your approval was recorded (the approval step ran past the hook's time budget but finished writing it)."
    : "proofline: your approval could not be recorded, send it again (the approval step ran out of time).");
  // A424 (issue 421): a reasoned waiver ("waive QA-1: <reason>") is its own approval, so the step also runs for it when no request is open
  const waiveLine = /^waive[ \t]+[A-Za-z][A-Za-z0-9_]*-[0-9]+[^\n]*:/im.test(pt);   // column 0 only; the core judges the whole message
  if (ctx.act !== 'INVALID' && (requestOpen || waiveLine)) {
    ctx.tick(); const a0 = ctx.v;
    try { put(marker, `${h}\n`); } catch { /* ignore */ }
    const r = await ctx.agent(['approve-pending', ctx.act], { budgetMs, promptCapture });
    used += Date.now() - a0;
    if (r.timedOut) {
      ctx.tick(); ctx.line(`${ctx.ev}.approve`, ctx.v - a0, 'timeout', 'stopped-by-hook-budget');
      try { append(`${ctx.localDir}/approve.log`, `${utcStamp()} approval step stopped after ${ctx.approveBudget}s (prompt hook budget)\n`); } catch { /* ignore */ }
      msgs = timeoutMsg(ctx.act, ctx.sroot);
    } else {
      ctx.step('approve', a0);
      ignoredReply = prefixed(r.stdout, 'ignored approval reply segment: ', 1).length > 0;
      msgs = approvalMessages(r.stdout + r.stderr, msgs);
    }
  }
  // A185 (round 2): a prompt has no path and the session's working directory is usually the main tree, so the run of a worktree (night mode,
  // worktree-add) is not `act` here. Its pending request is found in the main tree's worktree folder and approved by THAT worktree's agent.sh,
  // which agent.sh worktree-root must confirm as a registered worktree of this project (never the path string alone); the same budget.
  /** @type {Array<[string, string]>} */ let wl = [];
  const wtRoot = `${ctx.sharedLocal}/worktrees`;
  for (const d of names(wtRoot)) {
    const wlD = `${wtRoot}/${d}`;
    for (const run of names(`${wlD}/.agents/runs`)) {
      if (!hasOpenRequest(`${wlD}/.agents/runs/${run}/approvals`)) continue;
      if (wlD === ctx.sroot || run === '' || /[^A-Za-z0-9_-]/.test(run)) continue;
      if (wl.some(([a, b]) => a === wlD && b === run)) continue;
      wl.push([wlD, run]);
    }
  }
  // round 6: one reply must not approve the unrelated requests of several runs. A410 (issue 402): the core judges each segment of the reply (one that names a run
  // is for that run; one that names none approves only a request that no other run waits for, and a plain kind such as "approve scope" never), so the step of a run
  // starts when the reply names it or holds a segment that names no waiting run; a reply whose every segment names other runs never starts it
  if (wl.length) {
    const n = wl.length + (requestOpen ? 1 : 0);
    if (n > 1) {
      const ids = [...wl.map(([, run]) => run), ...(requestOpen ? [ctx.act] : [])];
      const unnamed = pt.split(/[,;\n]/).some((sg) => sg.trim() !== '' && !ids.some((run) => namesRun(sg, run)));
      wl = wl.filter(([, run]) => unnamed || namesRun(pt, run));
    }
  }
  if (wl.length && ctx.act !== 'INVALID') {
    if (!isFile(marker)) { try { put(marker, `${h}\n`); } catch { /* ignore */ } }
    ctx.tick(); const a2 = ctx.v;
    let all = '';
    for (const [wlD, run] of wl) {
      const w = await ctx.agent(['worktree-root', wlD], { keepRole: true });
      if (w.status !== 0 || w.stdout.replace(/\n+$/, '') !== wlD) continue;
      // The worktree decides only which tree's data this works on: the code that runs is the project's own core (a worktree's scripts are tracked
      // content a task could have rewritten). worktree-root confirmed the folder above.
      const wa = `${wlD}/.agents/scripts/agent.sh`;
      if (!isFile(wa)) continue;
      const t1 = Date.now();
      const r = await ctx.agent(['approve-pending', run], { agentPath: wa, budgetMs: Math.max(budgetMs - used, 50), promptCapture });
      used += Date.now() - t1;
      if (r.timedOut) {
        ctx.tick(); ctx.line(`${ctx.ev}.approve`, ctx.v - a2, 'timeout', 'stopped-by-hook-budget');
        try { append(`${ctx.sharedLocal}/approve.log`, `${utcStamp()} approval step of worktree run ${run} stopped after ${ctx.approveBudget}s (prompt hook budget)\n`); } catch { /* ignore */ }
        msgs = `${msgs !== '' ? `${msgs} ` : ''}${timeoutMsg(run, wlD)}`;
        break;
      }
      all += r.stdout + r.stderr;
    }
    ctx.step('approve', a2);
    ignoredReply ||= prefixed(all, 'ignored approval reply segment: ', 1).length > 0;
    msgs = approvalMessages(all, msgs);
  }
  rmf(marker);
  let hint = '';
  // issue 448 (review): a lock an answer step met busy is not waited for again by this message: the questions that need it are not tried (one lock wait, not one per question),
  // the questions of trees and runs whose locks are free still are
  const answerState = { busy: /** @type {Set<string>} */ (new Set()), sharedLocal: ctx.sharedLocal };
  if (!ignoredReply && ctx.act !== '' && ctx.act !== 'INVALID') hint = await recordAcceptances(ctx, promptCapture, ctx.sroot, ctx.act, {}, answerState);
  // A410 (issue 402): the open questions of a run in a worktree (night mode) are answered from the user's message too, by THAT worktree's agent.sh after
  // agent.sh worktree-root confirmed the folder (as for its approvals); the core refuses an answer that does not name its run while another run asks too
  if (!ignoredReply && ctx.act !== 'INVALID') {
    for (const d of names(`${ctx.sharedLocal}/worktrees`)) {
      const wlD = `${ctx.sharedLocal}/worktrees/${d}`;
      if (wlD === ctx.sroot) continue;
      for (const run of names(`${wlD}/.agents/runs`)) {
        if (run === '' || /[^A-Za-z0-9_-]/.test(run) || !openQuestionFiles(`${wlD}/.agents/runs/${run}/questions`).length || lockBlocked(answerState, wlD, run)) continue;
        const w = await ctx.agent(['worktree-root', wlD], { keepRole: true });
        if (w.status !== 0 || w.stdout.replace(/\n+$/, '') !== wlD || !isFile(`${wlD}/.agents/scripts/agent.sh`)) continue;
        const h2 = await recordAcceptances(ctx, promptCapture, wlD, run, { agentPath: `${wlD}/.agents/scripts/agent.sh` }, answerState);
        if (hint === '') hint = h2;
      }
    }
  }
  await ctx.flush();
  if (hint !== '') msgs = `${msgs !== '' ? `${msgs} ` : ''}${hint}`;
  if (warn !== '') msgs = `${warn}${msgs !== '' ? ` ${msgs}` : ''}`;
  if (msgs === '') return undefined;
  return `{"systemMessage":"${jesc(msgs)}","hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"${jesc(msgs)}"}}\n`;
}

/** A lock path as the core names it, with its folder resolved (a symlinked temp or project folder names the same lock). @param {string} p */
function canonLock(p) { try { return `${realpathSync(dirname(p))}/${basename(p)}`; } catch { return p; } }

/**
 * Issue 448 (review): does an answer step of RUN in TREE need a lock this message already met busy? The locks it takes (core lock.mjs takeCommandLocks): the old `.lock` and the
 * tree's own lock (`shared.lock` in the main tree, `tree.lock` in a worktree), in a worktree also the main tree's `.lock` and `shared.lock`, then the run's `.lock`. So a busy
 * main lock stops every tree, a worktree's own lock only that worktree, a run's lock only that run.
 * @param {{ busy: Set<string>, sharedLocal: string }} st @param {string} tree @param {string} run
 */
function lockBlocked(st, tree, run) {
  if (st.busy.size === 0) return false;
  const needs = [`${st.sharedLocal}/.lock`, `${st.sharedLocal}/locks/shared.lock`, `${tree}/.agents/local/.lock`, `${tree}/.agents/local/locks/shared.lock`,
    `${tree}/.agents/local/locks/tree.lock`, `${tree}/.agents/runs/${run}/.lock`];
  return needs.some((p) => st.busy.has(canonLock(p)));
}

/** The open question files of a questions folder (`NNN.md` without `NNN.answer.md`). @param {string} dir */
function openQuestionFiles(dir) { const list = names(dir); return list.filter((n) => /^[0-9]{3}\.md$/.test(n) && !list.includes(`${n.slice(0, 3)}.answer.md`)); }

/** `date -u +%Y-%m-%dT%H:%M:%SZ` */
function utcStamp() { return `${new Date().toISOString().slice(0, 19)}Z`; }

/** The spool is kept short: past 5000 lines only the last 2000 stay. @param {string} file */
function trimSpool(file) {
  try {
    const t = readFileSync(file, 'utf8');
    const lines = t.split('\n');
    if (lines.length - 1 <= 5000) return;
    const keep = `${lines.slice(-2001, -1).join('\n')}\n`;
    putAtomic(file, `${file}.t`, keep);
  } catch { /* none */ }
}

/**
 * The user's answer to a question of a user-only kind (an assumption token `ASSUMPTION:`, the split override `SPLIT:`, `USER_ONLY:` for an intent scope
 * or batch pre-flight question) is recorded as the user's by THIS hook, from the message it is handling: the core records nothing as the user's from a
 * file (answer.mjs, A210, #187). Only questions that carry such a marker are tried; the core refuses (and records nothing) when the message is not an
 * acceptance of that token or one of the answer forms the question lists.
 * Not silent (A347): when the core says a SHORT one-line message (an answer is short; chat is not) is not one of the forms of the single open question, the
 * user gets ONE line with the accepted forms; a longer message, a question, or a message for an assumption token gets no line.
 * Returns that line, or ''. A410: also the closed questions of the lead and the control plane (asked in a session, with listed options; no line on a miss: the lead
 * can still type the answer), for the run of this tree and for each run of a worktree (TREE and RUN; OPTS carries that worktree's agent.sh).
 * @param {import('../lib/context.mjs').HookContext} ctx @param {{ session: string, time: number, sha256: string, text: string }} promptCapture @param {string} tree @param {string} run
 * @param {{ agentPath?: string }} opts @param {{ busy: Set<string>, sharedLocal: string }} st the locks an answer step of this message met busy (issue 448): a question whose step
 * needs one of them is not tried
 */
async function recordAcceptances(ctx, promptCapture, tree, run, opts, st) {
  const dir = `${tree}/.agents/runs/${run}/questions`;
  let hint = '';
  const short = promptCapture.text.trim().length <= 80 && !promptCapture.text.trim().includes('\n');
  for (const n of openQuestionFiles(dir)) {
    if (lockBlocked(st, tree, run)) break;
    const qt = readText(`${dir}/${n}`);
    const userOnly = /^[ \t]*(ASSUMPTION: [^ \t]+|SPLIT: .*|USER_ONLY: .*)[ \t]*$/m.test(qt);
    // A410: a question with listed options is tried too (the core records only one of its answers). Issue 448 (AC-3): also one without an asking session (a specialist's
    // NEEDS_INPUT) and one whose options are lettered lines; the core then takes only the exact text of one option, unambiguous across the open questions
    if (!userOnly && !/^[ \t]*(options|seçenekler|secenekler):/im.test(qt) && !/^[ \t]+\(?[a-z]\)[ \t]+\S/im.test(qt)) continue;
    const r = await ctx.agent(['answer', run, String(Number(n.slice(0, 3))), '--captured'], { promptCapture, ...opts });
    // issue 448 (AC-3): the message is an option of several open questions: nothing is recorded, and the user is told how to name the one meant
    // issue 448 (review, AC-1 for answers): the answer step met a busy lock and did nothing: said once (no retry) for a one-line message (an answer is one line; chat gets no line)
    const busy = /lock timeout after ([0-9]+)s: ([^\n]+)/.exec(r.stderr);
    if (busy) {
      st.busy.add(canonLock(busy[2].trim()));
      if (hint === '' && !promptCapture.text.trim().includes('\n') && promptCapture.text.trim().length <= 200) hint = `proofline: answer NOT recorded: the project was busy (lock timeout after ${busy[1]}s): if this message answers a question of ${run}, send it again.`;
      break;
    }
    const amb = /the answer is ambiguous: ([^\n]*)/.exec(r.stderr);
    if (amb && hint === '') { hint = `proofline: nothing was recorded: ${amb[1].replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300)}.`; continue; }
    const miss = /not one of the accepted answers of question ([0-9]+) \(accepted: ([^\n]*?); nothing is recorded/.exec(r.stderr);
    if (miss && short && hint === '' && userOnly) {
      miss[2] = miss[2].replace(/[\u0000-\u001f\u007f]/g, ' ');   // jesc (shared with the byte-exact capture) does not escape other control characters: a stray one in a form must not make the JSON invalid
      const lang = await ctx.agent(['run-language', run], opts);   // only on a miss: one more process, never on the normal path
      hint = lang.status === 0 && lang.stdout.trim() === 'tr'
        ? `proofline: ${miss[1]}. soru yanıtınızı bekliyor ve bu mesaj kabul edilen yanıtlardan biri değil, bu yüzden hiçbir şey kaydedilmedi. Tam olarak şunlardan biriyle yanıtlayın: ${miss[2]}.`
        : `proofline: question ${miss[1]} waits for your answer, and this message is not one of its accepted answers, so nothing was recorded. Answer with exactly one of: ${miss[2]}.`;
    }
  }
  return hint;
}

// @ts-check
// `answer ID N [--captured|--amend]`. An answer is the user's only when the prompt hook hands over the message it is handling (`--captured`, `--amend`):
// the core never reads the user's words from a file. Text the lead types is the lead's answer; an `accept <id>` the user's prompt does not carry is the lead's, never the user's. The status block is built in process and its adapter is a child; the locks are released before that child runs (a slow tracker must not hold them).
import { statusBlockUpdate } from './statusblock.mjs';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { now } from './clock.mjs';
import { approvalNormSpace, latestCapture, projectRuns, quoteLines, sortedNames } from './approvals.mjs';
import { acceptedForms, afterPrefix, bytes, closedQuestion, exactOption, findAnswer, hedged, matchesAcceptedForm, optionLetters, optionTexts, runPrefix, userOnlyKind } from './answerforms.mjs';
import { captureField, safeSession } from './capture.mjs';
import { requireLead } from './approve.mjs';
import { fail } from './errors.mjs';
import { setRunValue } from './lifecycle.mjs';
import { ledgerAppend } from './ledger.mjs';
import { fileLines, gateField, gatesEnforced, readBytes, sectionKeyPresent } from './records.mjs';
import { requireRun, runDir } from './runs.mjs';
import { sharedDirOf } from './approvals.mjs';
import { isFile } from './paths.mjs';
import { latin1Buf } from './wirebytes.mjs';
import { userMessages, userSaid } from './language.mjs';
import { ACCEPT_CHOICE, ACCEPT_FORM, isDeviationsQuestion } from './deviations.mjs';
import { FOLLOWUP_CHOICES, isFollowupsQuestion } from './edgecases.mjs';

/** @typedef {import('./context.mjs').Context} Context */

export { acceptedForms, matchesAcceptedForm };   // the forms moved to the leaf module answerforms.mjs (A350); the importers of answer.mjs keep working

/** `assumption_prompt_accepts PROMPT ID` @param {string} prompt @param {string} id */
export function assumptionPromptAccepts(prompt, id) {
  const lower = (/** @type {string} */ s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
  const p = lower(prompt).replace(/[ \t\n\v\f\r]+/g, ' ').replace(/^ /, '');
  const rest = p.replace(/^((accept|accepted) as-[0-9]+( *(,|;|&|and) *)?)+/, '');
  if (rest === p) return false;
  const head = p.endsWith(rest) ? p.slice(0, p.length - rest.length) : p;
  try { if (!new RegExp(`(accept|accepted) ${lower(id)}([^0-9]|$)`).test(head)) return false; } catch { return false; }
  return !hedged(` ${rest} `);
}

/** The number of open questions (no answer file) that carry a user-only kind. @param {Context} ctx @param {string} dir */
function openUserOnly(ctx, dir) {
  let c = 0;
  for (const f of sortedNames(`${dir}/questions`, /^[0-9]{3}\.md$/)) {
    if (existsSync(`${dir}/questions/${f.slice(0, -3)}.answer.md`)) continue;
    if (userOnlyKind(fileLines(ctx, `${dir}/questions/${f}`)) !== '') c++;
  }
  return c;
}

/** The number of open questions of the run (no answer file). @param {string} dir */
function openQuestions(dir) { return sortedNames(`${dir}/questions`, /^[0-9]{3}\.md$/).filter((f) => !existsSync(`${dir}/questions/${f.slice(0, -3)}.answer.md`)).length; }

/** The accepted answers of a question for a message: its forms, else its option letters. @param {string[]} lines */
function answerList(lines) {
  const f = acceptedForms(lines);
  return (f.length >= 2 ? f : [...optionLetters(lines).keys()]).map((x) => `"${x}"`).join(' | ');
}
/** One accepted answer of a question, for an example. @param {string[]} lines */
function answerExample(lines) { const l = [...optionLetters(lines).keys()]; return l.length > 0 ? l[0] : (acceptedForms(lines)[0] ?? ''); }

/** Does another real run of the project have an open question the user answers by typing (a user-only or closed one asked in a session)? @param {Context} ctx @param {string} id */
function otherRunsAsking(ctx, id) {
  return projectRuns(ctx).some((r) => r.id !== id && sortedNames(`${r.dir}/questions`, /^[0-9]{3}\.md$/).some((f) => {
    if (existsSync(`${r.dir}/questions/${f.slice(0, -3)}.answer.md`)) return false;
    const lines = fileLines(ctx, `${r.dir}/questions/${f}`);
    return gateField(ctx, `${r.dir}/questions/${f}`, 'asked_session') !== '' && (userOnlyKind(lines) !== '' || closedQuestion(lines));
  }));
}

const TOKEN_LINE = /^[ \t\n\v\f\r]*ASSUMPTION: ([^ \t\n\v\f\r]*)[ \t\n\v\f\r]*$/;

/** `epoch_iso` @param {string} e */
function epochIso(e) { return /^[0-9]+$/.test(e) ? new Date(Number(e) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z') : e; }

/** @param {Context} ctx @param {string[]} args id, n, mode */
export function answer(ctx, args) {
  const [id, n, mode = ''] = args;
  requireRun(ctx, id);
  requireLead(ctx);
  const dir = runDir(ctx, id);
  if (!/^[0-9]+$/.test(n)) fail('question number must be numeric');
  const q = `${dir}/questions/${String(Number(n.replace(/^0+/, '') || '0')).padStart(3, '0')}.md`;
  if (!isFile(q)) fail(`no question ${n} for ${id}`);
  const amend = mode === '--amend';
  if (mode !== '' && mode !== '--captured' && !amend) fail(`usage: agent.sh answer <ID> <N> [--captured|--amend] (unknown option ${mode}; an answer the lead types is read from stdin)`);
  const prev = `${q.slice(0, -3)}.answer.md`;
  if (amend) { if (!existsSync(prev)) fail(`question ${n} has no answer to amend`); } else if (existsSync(prev)) fail(`question ${n} is already answered (a wrong answer is corrected with: agent.sh answer ${id} ${n} --amend, after the user's new message)`);
  const prompts = sharedDirOf(ctx, 'prompts');
  const consumed = () => (readBytes(`${prompts}/consumed`) ?? '').split('\n');
  let text = ''; let cm = false; let used = ''; let src = ''; let pick = ''; let strict = false;
  const handed = /** @type {{ promptCapture?: { session: string, time: number, sha256: string, text: string } }} */ (ctx.io).promptCapture;
  if (mode === '--captured' || amend) {
    // A210, #187 (option 2): an answer is the user's ONLY when the prompt hook records it, in process, from the message it is handling; the core never
    // takes the user's words from a file (a planted prompts/history file or capture cannot become the user's answer). The lead's `--captured` and
    // `--amend` without that hand-over are refused: the user is asked again, and a typed answer (no flag) is the lead's.
    if (!handed) fail(`answer ${n} cannot be recorded as the user's from a file: the prompt hook records the user's answer from the message it handles (ask the user in this session and wait for the reply); an answer the lead types without --captured is recorded as the lead's`);
    cm = true;
    let a0 = gateField(ctx, q, 'asked_at'); if (!/^[0-9]+$/.test(a0)) a0 = '0';
    let prevSrc = '';
    if (amend) { let pe = gateField(ctx, prev, 'answered_epoch'); if (!/^[0-9]+$/.test(pe)) pe = a0; a0 = pe; prevSrc = gateField(ctx, prev, 'source_message'); }
    if (latestCapture(ctx, true) === null) fail('the capture of this message is not on disk as the hook wrote it');
    // bound to the ASKING session: the question names the session that asked it (the lead's run); a prompt of another session is not its answer, and a
    // question without a known asking session records nothing
    const askedSession = gateField(ctx, q, 'asked_session');
    // issue 448 (AC-3): a question without an asking session (a specialist's NEEDS_INPUT, an ask where the session was unknown) is answered only by the exact text of one of its
    // options (exactAnswer); an assumption or another user-only question still needs the asking session
    const qlines = fileLines(ctx, q);
    if (askedSession === '' && (qlines.some((l) => TOKEN_LINE.test(l)) || userOnlyKind(qlines) !== '')) fail(`question ${n} has no asking session on record: the user's answer is not recorded from a message (ask again with ask)`);
    if (askedSession !== '' && safeSession(askedSession) !== handed.session) fail(`this message is from another session than the one that asked question ${n}`);
    strict = askedSession === '' || !closedQuestion(qlines);
    // a question mark anywhere: the user is asking, not answering (as for approvals); A410: an answer form in the first line or sentence of a longer message is judged on its own (findAnswer)
    if (handed.text.includes('?') && fileLines(ctx, q).some((l) => TOKEN_LINE.test(l))) fail(`this message holds a question mark, so it is not an answer to question ${n}`);
    // strictly newer than the question (a message of the same second as the question is not its answer)
    if (BigInt(handed.time) <= BigInt(a0)) fail(`this message is not newer than question ${n}`);
    pick = `${handed.time}-${handed.sha256.slice(0, 8)}.txt`;
    if (pick === prevSrc) fail(`this message (${pick}) is the one the recorded answer already came from`);
    if (consumed().includes(pick)) fail(`this message (${pick}) already answered another question`);
    text = Buffer.from(handed.text, 'utf8').toString('latin1');
    used = pick; src = pick;
  } else {
    text = readStdin(ctx);
  }
  if (!/[^ \t\n\v\f\r]/.test(text)) fail('empty answer');
  const tokLine = fileLines(ctx, q).map((l) => TOKEN_LINE.exec(l)).find((m) => m !== null);
  const tok = tokLine ? tokLine[1] : '';
  const tokId = tok.includes('@') ? tok.slice(0, tok.lastIndexOf('@')) : tok;
  let acc = false; let by = 'lead'; let resolved = '';   // resolved: the answer that was found inside a message that also held approvals (A350)
  let asked = gateField(ctx, q, 'asked_at'); if (!/^[0-9]+$/.test(asked)) asked = '';
  const norm = approvalNormSpace(text);
  const qtext = fileLines(ctx, q);
  if (cm) {
    by = 'user';
    if (tok !== '' && assumptionPromptAccepts(norm, tokId)) acc = true;
    else if (tok === '' && userOnlyKind(qtext) === '' && strict) {
      if (optionTexts(qtext).length < 2) fail(`question ${n} is not a question the user answers through the prompt hook (the lead types the answer; it is recorded as the lead's)`);
      const found = exactAnswer(ctx, id, text, qtext, Number(n.replace(/^0+/, '') || '0'));
      if (found.trim() !== text.trim()) resolved = found;
      acc = true;
    } else if (tok === '' && (userOnlyKind(qtext) !== '' || closedQuestion(qtext))) {
      // a split override or another user-only question: the single open one, answered by one of the forms the question lists. A410 (issue 402): a closed question of the
      // lead or the control plane too (one numbered question with listed options): the user's typed answer is the user's, not the lead's
      if ((userOnlyKind(qtext) !== '' ? openUserOnly(ctx, dir) : openQuestions(dir)) !== 1) fail(`question ${n} is not the only open ${userOnlyKind(qtext) !== '' ? 'user-only ' : ''}question: ask the user again`);
      // A350: the message may hold approvals beside the answer ("approve scope; böl", "approve plan, soru 1: b"); A410: the run prefix ("GH-46: b"), an option letter, and the
      // answer in the first line or sentence of a longer message
      const found = findAnswer(ctx, id, text, qtext, Number(n.replace(/^0+/, '') || '0'));
      if (found === null && text.includes('?')) fail(`this message holds a question mark, so it is not an answer to question ${n}`);
      if (found === null) fail(`this message is not one of the accepted answers of question ${n} (accepted: ${answerList(qtext)}; nothing is recorded; ask the user again)`);
      // A410: while another run has an open question too, the answer must name this run (ambiguity is refused, never guessed)
      if (!found.named && otherRunsAsking(ctx, id)) fail(`several runs wait for an answer: this message does not name ${id}, so it is not recorded for question ${n} (start the answer with the run id, for example "${id}: ${answerExample(qtext)}")`);
      if (!found.whole) resolved = found.answer;
      acc = true;
    } else if (tok === '') fail(`question ${n} is not a question the user answers through the prompt hook (the lead types the answer; it is recorded as the lead's)`);
    // the prompt hook tries every open user-only question with each message it handles: it records an acceptance or an accepted form and nothing else
    if (!acc) fail(`this message is not an acceptance of the assumption of question ${n} (only an acceptance is recorded as the user's answer from the hook)`);
  }
  let body = text;
  if (tok !== '' && /^accept/i.test(norm) && acc) body = `accept ${tokId}\n`;
  else if (by === 'user') body = `${quoteLines(text)}${resolved !== '' ? `${text.endsWith('\n') ? '' : '\n'}answer: ${resolved.replace(/[\n\r]+/g, ' ')}\n` : ''}`;
  else body = quoteUserWords(ctx, text, asked);   // every lead-typed body but the `accept <id>` form above (A425 review: a free-text reply to an ASSUMPTION question too)
  let amends = '';
  if (amend) {
    let k = 1;
    while (existsSync(`${q.slice(0, -3)}.answer.amended-${k}.md`)) k++;
    amends = `${q.slice(q.lastIndexOf('/') + 1, -3)}.answer.amended-${k}.md`;
    const old = readBytes(prev) ?? '';
    const lines = old === '' ? [] : old.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    writeFileSync(`${dir}/questions/${amends}`, latin1Buf(lines.length === 0 ? '' : `amended: true\namended_at: ${now().epoch}\n${lines.map((l) => `${l}\n`).join('')}`));
    rmSync(prev, { force: true });
  }
  const t = now();
  let head = `answered_by: ${by}\ntime: ${t.iso}\nanswered_epoch: ${t.epoch}\n`;
  if (src !== '') head += `source_message: ${src}\n`;
  if (amends !== '') head += `amends: ${amends}\n`;
  if (ctx.cancelled()) fail('answer refused: the prompt hook stopped waiting for this step (its time budget ended)');
  writeFileSync(prev, latin1Buf(`${head}---\n${body}`));
  if (used !== '') { mkdirSync(prompts, { recursive: true }); appendFileSync(`${prompts}/consumed`, `${used}\n`); }
  let left = false;
  for (const f of sortedNames(`${dir}/questions`, /^[0-9]{3}\.md$/)) if (!existsSync(`${dir}/questions/${f.slice(0, -3)}.answer.md`)) left = true;
  ctx.forget('file:');
  if (!left && sectionKeyPresent(ctx, dir, 'execution', 'awaiting_input')) setRunValue(ctx, id, 'execution', 'awaiting_input', 'false');
  const as = tokLine ? ` assumption=${tokLine[1]}` : '';
  const qbase = q.slice(q.lastIndexOf('/') + 1, -3);
  // A414: the user's acceptance of a deviations question is sealed on the answer row (the one answer every later finding of those deviations reads); the lead's typed answer never is
  let choice = '';
  if (by === 'user' && isDeviationsQuestion(qtext)) {
    const pick = approvalNormSpace(resolved !== '' ? resolved : text);
    if (matchesAcceptedForm(pick, qtext) && matchesAcceptedForm(pick, [`   options: "${ACCEPT_FORM}" | "-"`])) choice = ` ${ACCEPT_CHOICE}`;
  }
  // A423 (issue 426 AC-4): the user's choice in the followups question is sealed the same way (the lead's typed answer never is)
  if (by === 'user' && isFollowupsQuestion(qtext)) {
    const pick = approvalNormSpace(resolved !== '' ? resolved : text);
    for (const [form, tok] of FOLLOWUP_CHOICES) if (matchesAcceptedForm(pick, qtext) && matchesAcceptedForm(pick, [`   options: "${form}" | "-"`])) choice = ` choice=${tok}`;
  }
  if (gatesEnforced(ctx, dir)) {
    ledgerAppend(dir, ctx.role, amend ? 'answer-amend' : 'answer', '-', '-', `${qbase}.md answered_by=${by}${src !== '' ? ` source=${src}` : ''}${amends !== '' ? ` amends=${amends}` : ''}${as}${choice}`);
    ctx.forget('file:');
  }
  statusBlock(ctx, id);
  ctx.out(`answer recorded: ${id} ${qbase} answered_by=${by}${amends !== '' ? ` (amends ${amends}, the old record is kept)` : ''}\n`);
  if (src !== '') ctx.out(`answer source: the user's message ${src} (${epochIso(src.slice(0, src.indexOf('-')))}): ${text.replace(/[ \t\n\v\f\r]+/g, ' ').slice(0, 80)}\n`);
  if (as !== '' && by !== 'user') ctx.out(`note:${as}: not an acceptance the user's own prompt carries (answered_by=${by}; the prompt must start with 'accept <id>' and hold no negation or condition), so the assumption stays unaccepted\n`);
  return 0;
}

/**
 * Issue 448 (AC-3): the user's answer to question N by the exact text of one of its options (exactOption), or a refusal. The message may start with the run (`<RUN>:`) and with
 * `question N:` (`soru N:`); nothing else may stand around the option. It is unambiguous or nothing is recorded: when the same text is an option of another open question of this run, or
 * of an open question of another run, the message must name the question or the run. Returns the option text (a byte string). @param {Context} ctx @param {string} id
 * @param {string} message byte string @param {string[]} lines the question file @param {number} n
 */
function exactAnswer(ctx, id, message, lines, n) {
  const rp = runPrefix(ctx, message.trim(), id);
  if (rp === null) fail(`this message names another run, so it is not an answer to question ${n} of ${id}`);
  const a = afterPrefix(rp.rest, lines, n);
  if (a === null) fail(`this message names another question, so it is not an answer to question ${n}`);
  const opt = exactOption(a.rest, lines);
  if (opt === null) fail(`this message is not one of the accepted answers of question ${n} (accepted: ${optionTexts(lines).map((x) => `"${bytes(x)}"`).join(' | ')}; nothing is recorded; ask the user again)`);
  /** @type {string[]} */ const also = [];
  if (!a.prefixed) {
    const dir = runDir(ctx, id);
    for (const f of sortedNames(`${dir}/questions`, /^[0-9]{3}\.md$/)) {
      if (Number(f.slice(0, 3)) === n || existsSync(`${dir}/questions/${f.slice(0, -3)}.answer.md`)) continue;
      if (exactOption(a.rest, fileLines(ctx, `${dir}/questions/${f}`)) !== null) also.push(`question ${Number(f.slice(0, 3))} of ${id}`);
    }
  }
  if (!rp.named) {
    for (const r of projectRuns(ctx)) {
      if (r.id === id) continue;
      for (const f of sortedNames(`${r.dir}/questions`, /^[0-9]{3}\.md$/)) {
        if (!existsSync(`${r.dir}/questions/${f.slice(0, -3)}.answer.md`) && exactOption(a.rest, fileLines(ctx, `${r.dir}/questions/${f}`)) !== null) also.push(`question ${Number(f.slice(0, 3))} of ${r.id}`);
      }
    }
  }
  if (also.length > 0) fail(`the answer is ambiguous: "${a.rest.trim()}" is also an option of ${also.join(', ')}, so nothing is recorded for question ${n}; answer with "${id}: question ${n}: ${bytes(opt)}"`);
  return bytes(opt);
}

/**
 * Issue 420 (AC-3): the user's own words in an answer the lead types (a free-text question the hook does not record) are written as `> ` quote lines, in any language, so the
 * language check passes them without a hand edit: a line is quoted when its text (white space normalised) is a piece of a message the user sent after the question was asked
 * (prompts/history, on word boundaries, the test of the answer file's quote rule); every other line stays as the lead wrote it and is checked as English. The answer stays the lead's.
 * @param {Context} ctx @param {string} text byte string @param {string} asked the question's asked_at epoch, '' when unknown
 */
function quoteUserWords(ctx, text, asked) {
  const said = userMessages(ctx, asked === '' ? 0 : Number(asked));
  if (said.length === 0) return text;
  return text.split('\n').map((l) => (l.trim() === '' || /^[ \t]*>/.test(l) || !userSaid(said, approvalNormSpace(l)) ? l : `> ${l}`)).join('\n');
}

/** The answer typed by the lead arrives on stdin. @param {Context} ctx */
function readStdin(ctx) {
  const given = /** @type {{ stdinText?: string }} */ (ctx.io).stdinText; // handed over by the Node hook, which runs this in its own process
  if (given !== undefined) return Buffer.from(given, 'utf8').toString('latin1');
  try { return readFileSync(0, 'latin1'); } catch { return ''; }
}

/** `status_block_update ID answer`: best effort. The block is built in process; the locks are released before the adapter child runs, so a slow tracker never holds them. @param {Context} ctx @param {string} id */
function statusBlock(ctx, id) { ctx.locks?.releaseAll(); statusBlockUpdate(ctx, id, 'answer'); }



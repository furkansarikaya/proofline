// @ts-check
// The lexical side of a user's answer (A347, A350): accepted forms of a user-only question, the hedge check and the segments of a message that holds approvals beside an answer.
// A leaf module (no import of approve.mjs or answer.mjs): approve.mjs reads it for the multi-approval scan and answer.mjs for the answer, without an import cycle. Nothing here writes a file.
import { existsSync } from 'node:fs';
import { approvalNormSpace, projectRuns, sharedDirOf, sortedNames, textHasApproval, validApprovalKind } from './approvals.mjs';
import { fileLines, gateField } from './records.mjs';
import { asciiLower } from './shellglob.mjs';
import { runDir } from './runs.mjs';

/** @typedef {import('./context.mjs').Context} Context */

// A347: the hedge check runs on decoded, folded TEXT (fold below), not on bytes. Whole words (the English list as before, and the Turkish whole words), then Turkish STEMS matched as
// prefixes of a word (a Turkish word is inflected: değil, değildir; istemi, istemiyorum). A finite list, not language understanding; a "?" anywhere is a question, not an answer.
const NEG_WORDS = "not|never|no|nope|n't|don't|dont|do not|only if|if|unless|but|except|until|yet|wait|without|maybe|reject|rejected|decline|declined|or|actually|instead|rather|değil|degil|hayır|hayir|reddet|reddediyorum|yerine|olmasın|olmasin|sadece eğer|sadece eger|ama|eğer|eger";
const NEG_STEMS = 'değil|degil|istemi|istemem|yapma|etme|asla|fakat|ancak|bekle|bekli|iptal|vazgeç|vazgec|sanmam|emin|belki|hayir|reddet|olmasin|yerine|henüz|henuz';
const NEG_WORD_RE = new RegExp(`(^|[^\\p{L}\\p{M}])(${NEG_WORDS})([^\\p{L}\\p{M}]|$)`, 'u');
const NEG_STEM_RE = new RegExp(`(^|[^\\p{L}\\p{M}])(${NEG_STEMS})`, 'u');
/** Does folded text hold a negation, a condition, a hedge or a question mark? @param {string} t */
const hedgedText = (t) => t.includes('?') || NEG_WORD_RE.test(` ${t} `) || NEG_STEM_RE.test(` ${t} `);
/** The same for a byte string (the form the core holds text in). @param {string} b */
export const hedged = (b) => hedgedText(fold(text(b)));


/** The user-only kind a question carries: SPLIT (the split override of freeze, A171), USER_ONLY (an intent scope or batch pre-flight question). @param {string[]} lines */
export function userOnlyKind(lines) {
  for (const l of lines) { const m = /^[ \t]*(SPLIT|USER_ONLY):/.exec(l); if (m) return m[1]; }
  return '';
}


/** A latin1 byte string (how the core holds text) as real text, and back. @param {string} s */
export const text = (s) => Buffer.from(s, 'latin1').toString('utf8').normalize('NFC');
/** @param {string} s */
export const bytes = (s) => Buffer.from(s, 'utf8').toString('latin1');
/** Case folding for answer forms: Turkish İ, I, ı and i all compare as i (an English "FIX IT" and a Turkish "KIZ" both match), then lower case. @param {string} s */
export const fold = (s) => s.replace(/[İIı]/g, 'i').toLocaleLowerCase('en-US');   // on DECODED text, never on a byte string (verify-fixes: ASCII-only case mapping of bytes); en-US so the locale cannot change the mapping

/** The options line of a question as text, or null. @param {string[]} lines */
export function optionsLine(lines) {
  for (const l of lines) { const t = text(l); if (/^[ \t]*(options|seçenekler|secenekler):/iu.test(t)) return t; }
  return null;
}
/** The listed forms of a question as text, as written (quotes and a leading `a)` removed). @param {string[]} lines */
export function formsOf(lines) {
  const opt = optionsLine(lines);
  if (opt === null) return [];
  return [...new Set(opt.slice(opt.indexOf(':') + 1).split(/\|/).map((x) => (/"([^"]+)"/.exec(x)?.[1] ?? x.trim().replace(/^[a-z]\)\s*/i, '').replace(/^['`]|['`]$/g, '')).trim()).filter((x) => x !== ''))];
}
/** The answer forms a question lists, as byte strings (for a message to the user). @param {string[]} lines */
export function acceptedForms(lines) { return formsOf(lines).map(bytes); }

/**
 * The answer forms a question lists: the items of its `options:` / `seçenekler:` line (separated by |, quotes and a leading `a)` removed). A
 * message is an accepted answer when, with case folded the Turkish way (A347) and the white space folded, it starts with exactly ONE listed form
 * (followed by the end or a non-letter) and the rest holds no negation or condition. Anything else (two forms, none, a hedge) records nothing.
 * Question and message are byte strings (A210 design): both are decoded to text for the comparison; the negation check runs on the bytes again.
 * @param {string} norm @param {string[]} lines
 */
export function matchesAcceptedForm(norm, lines) {
  const forms = [...new Set(formsOf(lines).map(fold))];
  if (forms.length === 0 || norm.includes('?')) return false;
  const msg = fold(text(norm)).replace(/^[ \t\n]+/, '').replace(/[.!]+$/, '');
  const hits = forms.filter((f) => msg === f || (msg.startsWith(f) && !/[\p{L}\p{N}\p{M}]/u.test(msg.charAt(f.length))));
  if (hits.length !== 1) return false;
  // no OTHER listed form may be named anywhere in the message ("report it and fix it" gives neither decision)
  if (forms.some((f) => f !== hits[0] && !hits[0].includes(f) && msg.includes(f))) return false;
  return !hedgedText(` ${msg.slice(hits[0].length)} `);
}


// ---- the option UI of a runtime (A367, issue 338 U1) ---------------------------------------------------------------------------------------------------------

/** The options of a question as {form, desc} (the form as written, quotes removed; desc the text after the quoted form, outer parentheses removed), duplicates dropped. @param {string[]} lines */
function optionItems(lines) {
  const opt = optionsLine(lines);
  if (opt === null) return [];
  /** @type {Array<{ form: string, desc: string }>} */ const out = [];
  for (const x of opt.slice(opt.indexOf(':') + 1).split(/\|/)) {
    const q = /"([^"]+)"/.exec(x);
    const form = (q?.[1] ?? x.trim().replace(/^[a-z]\)\s*/i, '').replace(/^['`]|['`]$/g, '')).trim();
    if (form === '' || out.some((o) => o.form === form)) continue;
    const rest = q ? x.slice(q.index + q[0].length).trim() : '';
    out.push({ form, desc: rest.replace(/^\(([\s\S]*)\)$/, '$1').trim() });
  }
  return out;
}

const QUESTION_MARKER = /^[ \t]+(USER_ONLY|SPLIT|ASSUMPTION|options|seçenekler|secenekler|recommended|önerilen|why|neden|source|kaynak):/iu;

/**
 * The numbered questions of a question file, in order: the number and the lines from its `N. ` line to the next one (byte strings). @param {string[]} lines
 * @returns {Array<{ n: number, lines: string[] }>}
 */
export function questionBlocks(lines) {
  /** @type {Array<{ n: number, lines: string[] }>} */ const out = [];
  for (const l of lines) {
    const m = /^([0-9]+)\. /.exec(l);
    if (m) out.push({ n: Number(m[1]), lines: [l] });
    else if (out.length > 0) out[out.length - 1].lines.push(l);
  }
  return out;
}

/** An option that asks for the user's own words cannot be a click (as for the batch pre-flight, A381). */
const OWN_WORDS = /in your answer|your own words|say which|name (it|them|which)/i;

/**
 * One question of the option UI from the lines of ONE numbered question: the question text, HEADER, and one option per listed form (2 to 4, each at most 60 characters,
 * no quote or question mark, each itself an accepted answer of those lines); REC marks the form of the `recommended:` line in its description. null when not offered.
 * @param {string[]} lines @param {string} header @param {boolean} rec
 */
function oneAsk(lines, header, rec) {
  const items = optionItems(lines);
  if (items.length < 2 || items.length > 4) return null;
  for (const it of items) if (it.form.length > 60 || /["?]/.test(it.form) || (rec && (OWN_WORDS.test(it.form) || OWN_WORDS.test(it.desc))) || !matchesAcceptedForm(bytes(it.form), lines)) return null;
  const at = lines.findIndex((l) => /^[0-9]+\. /.test(l));
  if (at < 0) return null;
  const parts = [text(lines[at]).replace(/^[0-9]+\.[ \t]+/, '')];
  for (let i = at + 1; i < lines.length && !QUESTION_MARKER.test(text(lines[i])) && !/^[0-9]+\. /.test(lines[i]); i++) parts.push(text(lines[i]));
  const q = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (q === '') return null;
  let best = '';
  if (rec) { const r = lines.map((l) => /^[ \t]*(recommended|önerilen|onerilen):[ \t]*(.*)$/iu.exec(text(l))).find((x) => x !== null); best = fold((r?.[2] ?? '').trim().replace(/^["'`]|["'`]$/g, '').trim()); }
  return {
    question: [...q].slice(0, 500).join(''), header, multiSelect: /** @type {false} */ (false),
    options: items.map((it) => { const d = it.desc === '' ? it.form : it.desc; return { label: it.form, description: [...(best !== '' && fold(it.form) === best ? `${d} (recommended)` : d)].slice(0, 200).join('') }; }),
  };
}

/**
 * The input of Claude Code's AskUserQuestion for a question file of the control plane, or null when it is not offered as options. Never for an `ASSUMPTION:` token (its second
 * answer is free text). A user-only question (`SPLIT:`, `USER_ONLY:`, A367) is ONE question, header `Split` or the word after `USER_ONLY:`. Any other question file (a
 * specialist's NEEDS_INPUT, the lead's `ask`; issue 370 item 5) is offered when it holds 1 to 4 numbered questions and EVERY one is closed (2 to 4 short listed forms, none
 * asking for the user's own words): one tool call answers them all, header `Question` (several: `Question <n>`), the recommended form marked in its description. The text,
 * headers and options are DERIVED from the question file (nothing else is stored); the hook accepts a selection only when the tool input is exactly this value. Real text
 * (not bytes). @param {string[]} lines the question file's lines (byte strings)
 * @returns {{ questions: Array<{ question: string, header: string, multiSelect: false, options: Array<{ label: string, description: string }> }> } | null}
 */
export function askSpec(lines) {
  if (lines.some((l) => /^[ \t]*ASSUMPTION: /.test(l))) return null;
  const kind = userOnlyKind(lines);
  if (kind !== '') {
    const m = /^[ \t]*USER_ONLY:[ \t]*([^ \t]+)/.exec(lines.find((l) => /^[ \t]*USER_ONLY:/.test(l)) ?? '');
    const word = kind === 'SPLIT' ? 'Split' : (m?.[1] ?? 'Question');
    const header = [...word.replace(/^[a-z]/, (c) => String.fromCharCode(c.charCodeAt(0) - 32))].slice(0, 12).join('');
    const one = oneAsk(lines, header, false);
    return one === null ? null : { questions: [one] };
  }
  const blocks = questionBlocks(lines);
  if (blocks.length < 1 || blocks.length > 4) return null;
  const qs = blocks.map((b) => oneAsk(b.lines, blocks.length === 1 ? 'Question' : `Question ${b.n}`.slice(0, 12), true));
  if (qs.some((q) => q === null)) return null;
  const all = /** @type {NonNullable<ReturnType<typeof oneAsk>>[]} */ (qs);
  // Claude Code keys the answers by the question text: two questions with one text cannot be told apart
  if (new Set(all.map((q) => q.question)).size !== all.length) return null;
  return { questions: all };
}

/** @typedef {NonNullable<ReturnType<typeof askSpec>>} AskSpec */
/** @param {unknown} o @param {string[]} keys */
const keysAre = (o, keys) => typeof o === 'object' && o !== null && !Array.isArray(o) && Object.keys(o).every((k) => keys.includes(k));

/** The options of one asked question equal the spec's exactly (labels, descriptions, order, no other key). @param {any} q @param {AskSpec['questions'][number]} w */
const sameOptions = (q, w) => Array.isArray(q.options) && q.options.length === w.options.length
  && w.options.every((o, k) => keysAre(q.options[k], ['label', 'description']) && q.options[k].label === o.label && q.options[k].description === o.description);

/** Does the tool input the runtime ran equal the spec exactly (the same questions in order, each with the same keys, text, header and options)? @param {unknown} input @param {AskSpec} spec */
export function sameAsk(input, spec) {
  const i = /** @type {any} */ (input);
  if (!keysAre(i, ['questions']) || !Array.isArray(i.questions) || i.questions.length !== spec.questions.length) return false;
  return spec.questions.every((w, k) => {
    const q = i.questions[k];
    return keysAre(q, ['question', 'header', 'multiSelect', 'options']) && q.question === w.question && q.header === w.header && (q.multiSelect === undefined || q.multiSelect === false) && sameOptions(q, w);
  });
}

// A381 (issue 338 U1): the option tool of each runtime. Claude Code: AskUserQuestion with the ask= block; Codex: request_user_input with the ask-codex= block, the same question,
// header and options plus the question id Codex needs. The Codex payload was observed with Codex CLI 0.172.0 (A381): PostToolUse `tool_name: "request_user_input"`, `tool_input`
// {questions: [{id, header, question, options: [{label, description}]}]}, `tool_response` the JSON text {"answers": {<id>: {"answers": [<label or typed text>]}}}.
/** The tool name of a runtime's option UI. @type {Record<string, string>} */
export const UI_TOOLS = { claude: 'AskUserQuestion', codex: 'request_user_input' };
/** How the lead uses the blocks (printed by `questions` and `batch-plan`). */
export const ASK_USE = "Claude Code (interactive): call AskUserQuestion ONCE per ask= line with exactly its JSON (not one character changed); Codex (plan mode, or the feature default_mode_request_user_input): call request_user_input ONCE per ask-codex= line with exactly its JSON; then stop: the runtime hook records the user's selection. fallback: written options (no such tool, headless or -p mode, codex exec, or the tool is refused): relay the question and its options as written text; the user types an accepted answer";

/** The Codex id of question K of a spec: ID itself for one question, `<ID>_<k>` (1-based) for several. @param {AskSpec} spec @param {string} id @param {number} k */
const codexId = (spec, id, k) => (spec.questions.length === 1 ? id : `${id}_${k + 1}`);

/** The Codex input of the same questions: the id first, no multiSelect key (Codex has none). @param {AskSpec} spec @param {string} id */
export function codexAsk(spec, id) {
  return { questions: spec.questions.map((w, k) => ({ id: codexId(spec, id, k), header: w.header, question: w.question, options: w.options.map((o) => ({ label: o.label, description: o.description })) })) };
}

/** Does the tool input of RUNTIME equal the spec exactly (Codex: also the question ids, and no other key such as isSecret or isOther)? @param {string} runtime @param {unknown} input @param {AskSpec} spec @param {string} id */
export function sameUiAsk(runtime, input, spec, id) {
  if (runtime === 'claude') return sameAsk(input, spec);
  if (runtime !== 'codex') return false;
  const i = /** @type {any} */ (input);
  if (!keysAre(i, ['questions']) || !Array.isArray(i.questions) || i.questions.length !== spec.questions.length) return false;
  return spec.questions.every((w, k) => {
    const q = i.questions[k];
    return keysAre(q, ['id', 'header', 'question', 'options']) && q.id === codexId(spec, id, k) && q.question === w.question && q.header === w.header && sameOptions(q, w);
  });
}

/**
 * The user's answers in the tool result of RUNTIME as text, one per question of the spec in order, or null when the result does not hold exactly one answer to every
 * question (cancelled, refused, an error string, another question, more than one answer). Claude Code: `answers` keyed by the question text (several questions: no other
 * key); Codex: the JSON text (or object) `answers` keyed by the question ids, exactly one string each and no other id.
 * @param {string} runtime @param {unknown} response @param {AskSpec} spec @param {string} id @returns {string[] | null}
 */
export function uiPicks(runtime, response, spec, id) {
  const n = spec.questions.length;
  if (runtime === 'claude') {
    const r = /** @type {any} */ (response);
    const answers = r !== null && typeof r === 'object' ? r.answers : null;
    if (answers === null || typeof answers !== 'object') return null;
    if (n > 1 && Object.keys(answers).length !== n) return null;
    /** @type {string[]} */ const out = [];
    for (let k = 0; k < n; k++) {
      const qtext = spec.questions[k].question;
      if (!Object.hasOwn(answers, qtext) || typeof answers[qtext] !== 'string') return null;
      if (Array.isArray(r.questions) && r.questions.length > 0 && r.questions[k]?.question !== qtext) return null;
      out.push(answers[qtext]);
    }
    return out;
  }
  if (runtime !== 'codex') return null;
  let r = /** @type {any} */ (response);
  if (typeof r === 'string') { try { r = JSON.parse(r); } catch { return null; } }
  const answers = r !== null && typeof r === 'object' && !Array.isArray(r) ? r.answers : null;
  if (answers === null || typeof answers !== 'object' || Array.isArray(answers) || Object.keys(answers).length !== n) return null;
  /** @type {string[]} */ const out = [];
  for (let k = 0; k < n; k++) {
    const qid = codexId(spec, id, k);
    if (!Object.hasOwn(answers, qid)) return null;
    const a = answers[qid];
    if (!keysAre(a, ['answers']) || !Array.isArray(a.answers) || a.answers.length !== 1 || typeof a.answers[0] !== 'string') return null;
    out.push(a.answers[0]);
  }
  return out;
}

/** The single answer of a one-question spec (the batch pre-flight and the user-only questions), or null. @param {string} runtime @param {unknown} response @param {AskSpec} spec @param {string} id */
export function uiPick(runtime, response, spec, id) {
  if (spec.questions.length !== 1) return null;
  const p = uiPicks(runtime, response, spec, id);
  return p === null ? null : p[0];
}

// ---- an answer beside approvals in one message (A350) -------------------------------------------------------------------------------------------------------

const PLAIN_KINDS = ['plan', 'destructive', 'single_step', 'scope', 'budget', 'mutation_budget', 'tree', 'commit', 'push', 'pr', 'merge', 'cleanup', 'report', 'commands', 'rename', 'known-issue', 'scale', 'delivery'];
/** `soru 1:`, `question 1:`, `q1)` at the start of a segment: the answer is for that question number. */
const QPREFIX = /^(?:soru|question|q)[ \t]*([0-9]+)[ \t]*[:.)-][ \t]*/i;

/** The kinds a segment may approve: the plain kinds and the kinds of the requests on record (`kind:` of every request file of the run and of the shared folder). @param {Context} ctx @param {string} runId */
export function approvalKindsOf(ctx, runId) {
  const kinds = new Set(PLAIN_KINDS);
  const dirs = [`${sharedDirOf(ctx, 'approvals')}`];
  if (runId !== '' && runId !== '-') dirs.push(`${runDir(ctx, runId)}/approvals`);
  for (const d of dirs) for (const n of sortedNames(d, /^[0-9]{3}-request-.*\.yaml$/)) { const k = gateField(ctx, `${d}/${n}`, 'kind'); if (validApprovalKind(k)) kinds.add(k); }
  return [...kinds];
}

/** Is this segment one approval phrase of some kind (every word is a phrase, a filler or a kind word, a kind word is present)? A lexical test: it records nothing. @param {Context} ctx @param {string} runId @param {string} seg */
export function isApprovalSegment(ctx, runId, seg) {
  const kinds = approvalKindsOf(ctx, runId);
  return kinds.some((k) => textHasApproval(ctx, `${seg}\n`, k, '', kinds));
}

/** The form an option letter stands for (`a) "böl" | b) "devam"` gives "böl" for `a`), or null. @param {string[]} lines @param {string} letter folded, one letter */
export function labelForm(lines, letter) {
  const opt = optionsLine(lines);
  if (opt === null) return null;
  for (const x of opt.slice(opt.indexOf(':') + 1).split('|')) {
    const m = /^\s*([a-z])\)\s*(.*)$/i.exec(x);
    if (m && fold(m[1]) === letter) { const f = (/"([^"]+)"/.exec(m[2])?.[1] ?? m[2].trim().replace(/^['`]|['`]$/g, '')).trim(); return f === '' ? null : f; }
  }
  return null;
}

/**
 * The lettered options of a question (A410): `a) "böl" | b) "devam et"` (the form after each letter) and the control plane's own `(a) text; (b) text` (the text up to the next `;`),
 * as letter -> text (text, not bytes). @param {string[]} lines @returns {Map<string, string>}
 */
export function optionLetters(lines) {
  /** @type {Map<string, string>} */ const out = new Map();
  const opt = optionsLine(lines);
  if (opt === null) return out;
  const body = opt.slice(opt.indexOf(':') + 1);
  for (const x of body.split('|')) {
    const m = /^\s*([a-z])\)\s*(.*)$/i.exec(x);
    if (m) { const f = (/"([^"]+)"/.exec(m[2])?.[1] ?? m[2].trim().replace(/^['`]|['`]$/g, '')).trim(); if (f !== '' && !out.has(fold(m[1]))) out.set(fold(m[1]), f); }
  }
  for (const m of body.matchAll(/(?:^|[;|])\s*\(([a-z])\)\s*([^;|]*)/gi)) { const f = m[2].trim(); if (f !== '' && !out.has(fold(m[1]))) out.set(fold(m[1]), f); }
  return out;
}

/**
 * A closed question the user answers by typing (A410, issue 402): ONE numbered question whose options line lists at least two answer forms or lettered options. The lead's `ask`
 * and the control plane's own questions (the tests-review cap) are such questions; free text questions are not. @param {string[]} lines
 */
export function closedQuestion(lines) {
  if (questionBlocks(lines).length !== 1) return false;
  return formsOf(lines).length >= 2 || optionLetters(lines).size >= 2;
}

/**
 * A run prefix `<RUN>:` at the start of a piece (A410): `named` when it is RUNID (removed from `rest`), null when it is another real run of the project (the piece is for that run),
 * else the piece as it is. @param {Context} ctx @param {string} piece byte string @param {string} runId
 * @returns {{ rest: string, named: boolean } | null}
 */
export function runPrefix(ctx, piece, runId) {
  const m = /^[ \t]*([A-Za-z0-9_-]+)[ \t]*:[ \t]*/.exec(piece);
  if (!m) return { rest: piece, named: false };
  const id = asciiLower(m[1]);
  if (id === asciiLower(runId)) return { rest: piece.slice(m[0].length), named: true };
  if (projectRuns(ctx).some((r) => asciiLower(r.id) === id)) return null;
  return { rest: piece, named: false };
}

/** The part of a segment after its `soru N:` prefix, and the form a letter stands for: null when the prefix names another question. @param {string} seg byte string @param {string[]} lines @param {number} n */
export function afterPrefix(seg, lines, n) {
  const t = seg.trim();
  const m = QPREFIX.exec(t);
  if (!m) return { rest: t, prefixed: false };
  if (Number(m[1]) !== n) return null;
  const rest = t.slice(m[0].length).trim();
  return { rest: letterForm(lines, rest), prefixed: true };
}

/** A bare option letter (`b`, `b)`, `(b)`, `b.`) as the form or option text it stands for; any other piece as it is. @param {string[]} lines @param {string} piece byte string */
function letterForm(lines, piece) {
  const m = /^[ \t]*\(?([a-zA-Z])\)?[.!]?[ \t]*$/.exec(piece);
  const f = m ? optionLetters(lines).get(fold(m[1])) : undefined;
  return f === undefined ? piece : bytes(f);
}

/** Does this answer text match the question: one accepted form, or (for lettered options) exactly the text of one option? @param {string} ans byte string @param {string[]} lines */
function isAnswer(ans, lines) {
  const n = approvalNormSpace(ans);
  if (matchesAcceptedForm(n, lines)) return true;
  if (n.includes('?')) return false;
  const t = fold(text(n));
  return [...optionLetters(lines).values()].some((v) => fold(v) === t);
}

/**
 * The user's answer to question N of RUNID in a message (A410, issue 402), or null. Tried in order, each piece with a run prefix `<RUNID>:` removed (a piece for another run is never
 * this run's answer) and a bare option letter read as its option: the whole message; the message without its approval segments (A350); the FIRST line of a message of several
 * lines; the first sentence of a long message (over 80 characters). The answer itself holds no hedge and no question mark, and for the first line or sentence the rest of the
 * message names no other listed form of the question. `named`: the run was named by its prefix.
 * @param {Context} ctx @param {string} runId @param {string} message byte string @param {string[]} lines @param {number} n
 * @returns {{ answer: string, whole: boolean, named: boolean } | null}
 */
export function findAnswer(ctx, runId, message, lines, n) {
  /** @param {string} piece @param {'any' | 'line' | 'none'} [letters] which bare option letters stand for their option: any form (`b`, `(b)`, `b.`), only `b` or `b)`, none */
  const one = (piece, letters = 'any') => {
    const rp = runPrefix(ctx, piece.trim(), runId);
    if (rp === null) return null;
    const a = afterPrefix(rp.rest, lines, n);
    if (a === null) return null;
    const bare = /^[ \t]*\(?[a-zA-Z]\)?[.!]?[ \t]*$/.test(a.rest);
    if (bare && !a.prefixed && (letters === 'none' || (letters === 'line' && !/^[ \t]*[a-zA-Z]\)?[ \t]*$/.test(a.rest)))) return null;
    const ans = letterForm(lines, a.rest);
    return isAnswer(ans, lines) ? { answer: ans, named: rp.named } : null;
  };
  const forms = [...new Set([...formsOf(lines), ...optionLetters(lines).values()].map(fold))];
  const letters = [...optionLetters(lines).keys()];
  const esc = (/** @type {string} */ w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /** A whole-word match in folded text. @param {string} hay @param {string} w */
  const word = (hay, w) => new RegExp(`(^|[^\\p{L}\\p{N}\\p{M}])${esc(w)}($|[^\\p{L}\\p{N}\\p{M}])`, 'u').test(hay);
  /**
   * The text after the answer is no retraction either (security review of A410): no hedge and no question mark (the rest check of matchesAcceptedForm), no lone option letter
   * (`a`, `a)`, `(a)`) and no other option's text as a whole word (also one the chosen answer contains: "Copy link ... just Copy"). PICK is the folded answer.
   * @param {string} rest byte string @param {string} pick
   */
  const restOk = (rest, pick) => {
    const low = fold(text(rest));
    if (low.includes('?') || hedgedText(` ${low} `)) return false;
    if (forms.some((f) => f !== pick && word(low, f))) return false;
    return !(/^\s*\(?[a-z]\)?[.!]?\s*$/u.test(low) || letters.some((l) => new RegExp(`(^|[^\\p{L}\\p{N}])\\(?${esc(l)}\\)([^\\p{L}\\p{N}]|$)`, 'u').test(low)));
  };
  const whole = one(message);
  if (whole !== null) {
    // the whole message starts with a listed form and goes on (A347 accepts that): the rest is checked like the rest of a first line
    const msg = fold(text(approvalNormSpace(message))).replace(/^[ \t\n]+/, '');
    const f = forms.filter((x) => msg.startsWith(x) && !/[\p{L}\p{N}\p{M}]/u.test(msg.charAt(x.length))).sort((x, y) => y.length - x.length)[0];
    if (f === undefined || msg.replace(/[.!]+$/, '').length === f.length) return { ...whole, whole: whole.answer.trim() === message.trim() };
    if (!restOk(bytes(msg.slice(f.length)), f)) return null;
    const orig = [...formsOf(lines), ...optionLetters(lines).values()].find((x) => fold(x) === f) ?? f;
    return { answer: bytes(orig), named: whole.named, whole: false };
  }
  const red = reduceToAnswer(ctx, runId, message, lines, n);
  if (red !== null) { const r = one(red); if (r !== null) return { ...r, whole: false }; }
  /** The first line or sentence as the answer, only when the rest passes `restOk`. @param {string} head @param {string} rest @param {'line' | 'none'} mode */
  const lead = (head, rest, mode) => {
    const r = one(head, mode);
    if (r === null || !restOk(rest, fold(text(approvalNormSpace(r.answer))))) return null;
    return { ...r, whole: false };
  };
  const ls = message.split('\n');
  const at = ls.findIndex((l) => l.trim() !== '');
  if (at >= 0 && ls.slice(at + 1).some((l) => l.trim() !== '')) { const r = lead(ls[at], ls.slice(at + 1).join('\n'), 'line'); if (r !== null) return r; }
  if (text(message).trim().length > 80) {
    // the first sentence: a full option form only, never a bare letter ("B. Smith said ...")
    const m = /^([^\n]*?[^.!\s])[.!](?:[ \t]|$)/.exec(message.trim());
    if (m) { const r = lead(m[1], message.trim().slice(m[0].length), 'none'); if (r !== null) return r; }
  }
  return null;
}

/** Does this segment answer an open user-only or closed question of the run (an accepted form, an option letter, or `soru N: <form or option letter>`, with or without the run prefix, A410)? @param {Context} ctx @param {string} runId @param {string} seg */
export function answersOpenQuestion(ctx, runId, seg) {
  if (runId === '' || runId === '-') return false;
  const dir = runDir(ctx, runId);
  for (const f of sortedNames(`${dir}/questions`, /^[0-9]{3}\.md$/)) {
    if (existsSync(`${dir}/questions/${f.slice(0, -3)}.answer.md`)) continue;
    const lines = fileLines(ctx, `${dir}/questions/${f}`);
    if (userOnlyKind(lines) === '' && !closedQuestion(lines)) continue;
    const rp = runPrefix(ctx, seg, runId);
    if (rp === null) continue;
    const a = afterPrefix(rp.rest, lines, Number(f.slice(0, 3)));
    if (a !== null && isAnswer(letterForm(lines, a.rest), lines)) return true;
  }
  return false;
}

/**
 * A message that holds approvals beside the answer: the approval segments (split on `;`, `,` and lines) are dropped and a `soru N:` prefix is removed; what is left is checked
 * like any answer (one accepted form, no hedge). Null when nothing changed or nothing is left. The message is the user's own text; nothing is recorded from here.
 * @param {Context} ctx @param {string} runId @param {string} message byte string @param {string[]} lines @param {number} n
 */
export function reduceToAnswer(ctx, runId, message, lines, n) {
  const parts = message.split(/([;,\n])/);
  /** @type {Array<{ sep: string, piece: string }>} */ const kept = [];
  let changed = false;
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i].trim() === '' || isApprovalSegment(ctx, runId, parts[i])) { changed = true; continue; }
    // A410: a piece for another run (`GH-46: b`) is not this run's; this run's own prefix is dropped
    const rp = runPrefix(ctx, parts[i], runId);
    if (rp === null) { changed = true; continue; }
    if (rp.named) changed = true;
    kept.push({ sep: i > 0 ? parts[i - 1] : '', piece: rp.rest });
  }
  if (kept.length === 0) return null;
  const joined = kept.map((k, i) => (i === 0 ? '' : k.sep) + k.piece).join('');
  const a = afterPrefix(joined, lines, n);
  if (a === null) return null;
  return changed || a.prefixed ? a.rest : null;
}


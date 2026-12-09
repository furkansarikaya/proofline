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


// ---- the numbered questions of a question file ------------------------------------------------------------------------------------------------------------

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
 * Issue 448 (AC-3): the option texts of a question with ONE numbered question, as text: the items of its options line (split on `|`, `;` and an `(a)` / `a)` letter marker) and its
 * lettered option lines (`   a) text`, `   (b) text`); of each item the quoted part when it has one, else the item without its letter marker, quotes, backticks and ONE trailing
 * parenthetical remark (`continue in risk order (recommended)` gives `continue in risk order`). Fewer than two options: none (a free-text question). @param {string[]} lines
 */
export function optionTexts(lines) {
  const blocks = questionBlocks(lines);
  if (blocks.length !== 1) return [];
  /** @type {string[]} */ const items = [];
  const opt = optionsLine(lines);
  if (opt !== null) items.push(...opt.slice(opt.indexOf(':') + 1).split(/[|;]|(?:^|\s)(?=\(?[a-z]\)\s)/i));
  for (const l of blocks[0].lines.slice(1)) { const t = text(l); if (/^[ \t]+\(?[a-z]\)[ \t]+\S/i.test(t)) items.push(t); }
  /** @type {string[]} */ const out = [];
  for (const it of items) {
    const q = /"([^"]+)"/.exec(it);
    const o = (q ? q[1] : it.trim().replace(/^\(?[a-z]\)\s*/i, '').replace(/[`'"]/g, '').replace(/\s*\([^()]*\)\s*$/, '')).replace(/[\s.,;:]+$/, '').replace(/\s+/g, ' ').trim();
    if (o !== '' && !out.some((x) => fold(x) === fold(o))) out.push(o);
  }
  return out.length >= 2 ? out : [];
}

/**
 * Issue 448 (AC-3): the option of a question the message IS, or null: the message with white space folded, case folded (fold) and a final `.` or `!` removed equals exactly one
 * option text (optionTexts). Strict on purpose: no first line, no sentence around it, no hedge (nothing is around it), no letter. @param {string} message byte string @param {string[]} lines
 */
export function exactOption(message, lines) {
  const m = fold(text(approvalNormSpace(message))).replace(/[.!]+$/, '').trim();
  if (m === '' || m.includes('?')) return null;
  const hits = optionTexts(lines).filter((o) => fold(o) === m);
  return hits.length === 1 ? hits[0] : null;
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


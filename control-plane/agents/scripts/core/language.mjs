// @ts-check
// The write-time language check (agent.sh `language_check`, A171, A172): run artifacts are English. A text with three or more non-English letters
// outside the exempt lines is refused, unless the foreign text is a QUOTATION of product text: an inline code span, a double-quoted span, a `> `
// quote line or a fenced line whose whole inner text (white space normalised, at least 4 characters, at most 1000) occurs on word boundaries in the
// run's TASK.md, in a captured user prompt (prompts/history), in a changed file of the run's own task diff (a path its plan scope authorizes, committed
// or not, A409) or in a file COMMITTED to git (HEAD, outside .agents/; any other staged, modified or untracked file is no source). The lookup of a piece
// in the committed text is a `git grep` on HEAD for each piece the other sources do not hold, so a cache file that something forged can vouch for
// nothing. An English write costs no process.
import { readFileSync } from 'node:fs';
import { sharedDirOf, sortedNames } from './approvals.mjs';
import { patternBytes } from './grepfile.mjs';
import { isFile } from './paths.mjs';
import { hgit } from './hgit.mjs';
import { readBytes, sectionValue, textLines } from './records.mjs';
import { taskOwnedPaths } from './gates.mjs';
import { fsAt } from './wirebytes.mjs';

/** A409: a changed file of the task diff larger than this is not read for quotes (a generated bundle). */
const DIFF_FILE_MAX = 4 * 1024 * 1024;

/** @typedef {import('./context.mjs').Context} Context */

const FOREIGN = /\xc3[\x80-\x96\x98-\xb6\xb8-\xbf]|[\xc4\xc5\xce\xcf\xd0-\xd4]|[\xe3-\xe9][\x80-\xbf]/g;
const WSP = '[ \\t\\n\\v\\f\\r]';
const trim = (/** @type {string} */ t) => t.replace(new RegExp(`^${WSP}+|${WSP}+$`, 'g'), '');
const norm = (/** @type {string} */ t) => trim(t.replace(new RegExp(`${WSP}+`, 'g'), ' '));
const nchars = (/** @type {string} */ t) => t.replace(/[\x80-\xbf]/g, '').length;

/** The index of the first `"` of a text that no backslash escapes (JSON), -1 for none. @param {string} t */
function jsonQuote(t) {
  for (let i = 0; i < t.length; i++) { if (t[i] === '\\') i++; else if (t[i] === '"') return i; }
  return -1;
}

/** The text a JSON string holds (A352): the escapes decoded, a `\uXXXX` (a surrogate pair too) written as the UTF-8 bytes the files carry; bytes that are not escapes stay as they are. @param {string} t */
function jsonDecode(t) {
  const simple = /** @type {Record<string, string>} */ ({ '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' });
  const utf8 = (/** @type {string} */ u) => Buffer.from(u, 'utf8').toString('latin1');
  return t.replace(/\\(?:u([0-9a-fA-F]{4})\\u([0-9a-fA-F]{4})|u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g, (m, hi, lo, one, ch) => {
    if (ch !== undefined) return simple[ch];
    if (one !== undefined) return utf8(String.fromCharCode(parseInt(one, 16)));
    const h = parseInt(hi, 16); const l = parseInt(lo, 16);
    if (h >= 0xd800 && h < 0xdc00 && l >= 0xdc00 && l < 0xe000) return utf8(String.fromCharCode(h, l));
    return utf8(String.fromCharCode(h)) + m.slice(6);
  });
}

/** `language_question_file PATH` @param {string} p */
function questionFile(p) {
  let r = `/${p}`;
  const at = r.indexOf('/.agents/runs/');
  if (at < 0) return false;
  r = r.slice(at + '/.agents/runs/'.length);
  const s = r.indexOf('/');
  if (s < 0) return false;
  return /^questions\/[0-9]{3}\.md$/.test(r.slice(s + 1));
}

/**
 * `language_awk`: scan mode returns the line where the third foreign letter appears (0 for none); with `collect` it gathers the quoted pieces to look up
 * instead. `ok` is the set of pieces known to be product text.
 * @param {string} text @param {string} file the path the rules look at @param {string} hint @param {string[]} history the captured prompts, one entry per history file (a message)
 * @param {Set<string> | null} ok @param {Set<string> | null} collect @param {number[] | null} [epochs] the send time of each history entry (its file name), for the answer-file rule
 */
export function scanLine(text, file, hint, history, ok = null, collect = null, epochs = null) {
  if (/\/runs\/[^]*\/reviews\/visual-proof\/|\/runs\/[^]*\/reports\/qa-evidence\//.test(file)) return 0; // machine output (A172)
  if (/\/runs\/[^/]+\/reviews\/[^/]+\/[^/]+\/evidence\//.test(file)) return 0; // A388: tool output under reviews/<skill>/<focus>/evidence/ (strings extracted from the project); the reports beside it stay checked
  if (questionFile(file)) return 0;
  const json = /\.jsonl?$/.test(file); // A352: the strings of a JSON file are compared decoded
  const own = /\/approvals\/|\/runs\/[^]*\/TASK\.md$/.test(file);
  // issue 420 (AC-4): in an answer file a `> ` line is the user's words, so it is exempt only when it is a captured message of the user (a line of one, or a piece of one on word
  // boundaries); a quote of any other text, or a non-English line outside a quote, is refused as in any run file
  const answerFile = /\/questions\/[^/]*\.answer(\.amended-[^/]*)?\.md$/.test(file);
  const lines = textLines(text);
  // one message at a time: the history files carry no line end (capture.mjs), so a line must never join the end of one message to the start of the next (A247)
  const blob = new Set(history.flatMap((m) => textLines(m)));
  const inprod = (/** @type {string} */ t0) => {
    const t = norm(t0);
    if (nchars(t) < 4 || t.length > 1000) return false;
    if (collect) { collect.add(t); return false; }
    return ok !== null && ok.has(t);
  };
  const quoted = (/** @type {string} */ t0) => { const t = trim(t0); return t === '' || blob.has(t); };
  // A425 review: only the messages sent at or after the question was asked (its asked_at; all of them when the question or its time is not on disk)
  /** @type {Said[] | null} */ let said = null;
  const inHistory = (/** @type {string} */ t0) => {
    if (said === null) { const since = answerFile ? askedAtOf(file) : 0; said = history.filter((_, k) => epochs === null || (epochs[k] ?? 0) >= since).map(toSaid); }
    return userSaid(said, norm(t0));
  };
  const count = (/** @type {string} */ t) => (t.match(FOREIGN) ?? []).length;
  /** @param {string} t @param {boolean} js whether the text is a line of a JSON file (its quotes may be escaped) @returns {string} */
  const stripSpans = (t, js = json) => {
    let out = ''; let rest = t;
    for (;;) {
      let b = 0; let bo = '';
      for (const open of ['`', '"', '\xe2\x80\x9c']) {
        const i = js && open === '"' ? jsonQuote(rest) : rest.indexOf(open);
        if (i >= 0 && (b === 0 || i + 1 < b)) { b = i + 1; bo = open; }
      }
      if (b === 0) break;
      const closer = bo === '\xe2\x80\x9c' ? '\xe2\x80\x9d' : bo;
      const after = rest.slice(b - 1 + bo.length);
      const jsq = js && bo === '"';
      const j = jsq ? jsonQuote(after) : after.indexOf(closer);
      if (j < 0) break;
      const inner = jsq ? jsonDecode(after.slice(0, j)) : after.slice(0, j);
      if (inprod(inner)) out += `${rest.slice(0, b - 1)} `;
      else if (jsq) out += `${rest.slice(0, b - 1)} ${stripSpans(inner, false)} `; // the decoded value: a quote inside it is a quote of its own
      else out += rest.slice(0, b - 1 + bo.length + j + closer.length);
      rest = after.slice(j + closer.length);
    }
    return out + rest;
  };
  let fence = false; let total = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (new RegExp(`^${WSP}*\`\`\``).test(line)) { fence = !fence; continue; }
    let t = line; let skip = false;
    if (answerFile && !fence && new RegExp(`^${WSP}*>`).test(line)) {
      const q = t.replace(new RegExp(`^${WSP}*>${WSP}?`), '');
      if (trim(q) === '' || inHistory(q)) skip = true;
    } else if (fence || new RegExp(`^${WSP}*>`).test(line)) {
      if (own) skip = true;
      else { t = t.replace(new RegExp(`^${WSP}*>${WSP}?`), ''); if (quoted(t) || inprod(t)) skip = true; }
    }
    if (skip || count(json ? jsonDecode(t) : t) === 0) continue; // A352: a \uXXXX escape is the letter it stands for
    const c = count(stripSpans(t));
    if (c > 0) { total += c; if (total >= 3 && !collect) return i + 1; }
  }
  return 0;
}

/** The ERE `language_confirm` builds for a piece (spaces match any white space run; word boundaries unless the piece starts or ends on punctuation). @param {string} piece */
function confirmPattern(piece) {
  const pat = piece.replace(/[\][\\.^$*+?(){}|]/g, '\\$&').replace(/ /g, '[[:space:]]+');
  const pre = /^[!-/:-@[-`{-~ \t\n\v\f\r\x00-\x1f\x7f]/.test(piece) ? '' : '(^|[[:punct:][:space:]])';
  const post = /[!-/:-@[-`{-~ \t\n\v\f\r\x00-\x1f\x7f]$/.test(piece) ? '' : '($|[[:punct:][:space:]])';
  return `${pre}${pat}${post}`;
}

const squeezeWs = (/** @type {string} */ t) => t.replace(new RegExp(`${WSP}+`, 'g'), ' ');

/** @typedef {{ corpus: string, lines: Set<string> }} Said one captured message: its text white space squeezed, and each of its lines white space normalised */
/** @param {string} m a captured message @returns {Said} */
const toSaid = (m) => ({ corpus: squeezeWs(m), lines: new Set(textLines(m).map(norm).filter((l) => l !== '')) });

/**
 * Issue 420: is this text (white space normalised) the user's own words: a whole line of one captured message (any length; a trailing space, a CR or an indentation does not count), or a
 * piece of at most 1000 characters of one on word boundaries? The answer file's quote rule (above) and `answer` (which writes such lines as `> ` quote lines) use this one test.
 * @param {Said[]} said the captured messages @param {string} piece
 */
export function userSaid(said, piece) {
  if (piece === '') return false;
  return said.some((s) => s.lines.has(piece)) || (piece.length <= 1000 && said.some((s) => inCorpus(s.corpus, piece)));
}

/** The send time of a history entry from its name `<epoch>-<sha8>.txt` (0 when the name has none). @param {string} n */
const epochOf = (n) => { const m = /^([0-9]+)-/.exec(n); return m ? Number(m[1]) : 0; };

/** The `asked_at` of the question an answer file answers (`NNN.answer[.amended-K].md` -> `NNN.md`), 0 when unknown. @param {string} file */
function askedAtOf(file) {
  const m = /^(.*\/questions\/[0-9]{3})\.answer(\.amended-[^/]*)?\.md$/.exec(file);
  const q = m ? readBytes(`${m[1]}.md`) : null;
  const a = q === null ? null : /^asked_at: ([0-9]+)$/m.exec(q);
  return a ? Number(a[1]) : 0;
}

/**
 * The captured messages of the user (prompts/history, named `<epoch>-<sha8>.txt`), one entry per message, for `userSaid`; with SINCE only those sent at or after that epoch.
 * @param {Context} ctx @param {number} [since]
 */
export function userMessages(ctx, since = 0) {
  const prompts = `${sharedDirOf(ctx, 'prompts')}/history`;
  return sortedNames(prompts, /^[0-9]+-[0-9a-f]+\.txt$/).filter((n) => epochOf(n) >= since).map((n) => toSaid(readBytes(`${prompts}/${n}`) ?? ''));
}

/** The captured messages (prompts/history) and the send time of each. @param {Context} ctx */
function historyOf(ctx) {
  const prompts = `${sharedDirOf(ctx, 'prompts')}/history`;
  const names = sortedNames(prompts, /\.txt$/);
  return { history: names.map((n) => readBytes(`${prompts}/${n}`) ?? ''), epochs: names.map(epochOf) };
}

/** Whether the piece occurs on word boundaries in a text (white space squeezed). @param {string} corpus @param {string} piece */
function inCorpus(corpus, piece) {
  const NONWORD = '[\\x00-\\x2f\\x3a-\\x40\\x5b-\\x60\\x7b-\\x7f]';
  const esc = piece.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/ /g, `${WSP}+`);
  const startsNonWord = new RegExp(`^${NONWORD}`).test(piece); const endsNonWord = new RegExp(`${NONWORD}$`).test(piece);
  return new RegExp(`${startsNonWord ? '' : `(?:^|${NONWORD})`}${esc}${endsNonWord ? '' : `(?:$|${NONWORD})`}`).test(corpus);
}

const FAIL_TEXT = (/** @type {string} */ where) => `language: run artifacts are English, but ${where} holds non-English text. Do NOT transliterate it to ASCII (never turn the Turkish letters into plain c, s, g, i, u, o: product text and quotes stay as the project writes them) and do NOT ask the user: quote the text that exists in the project instead. A quote is exempt when it is inline code (\`...\`), a double-quoted span ("..."), a '> ' quote line or a JSON string value and its exact text (whitespace normalized, at least 4 characters) occurs in this run's TASK.md, in a changed file of this task's own diff (a path its plan scope authorizes, committed or not) or in a product file COMMITTED to git (HEAD; any other staged, modified or untracked file is no source) outside .agents/, on word boundaries; the user's own messages are quoted verbatim in a '> ' block. Text of a file outside the task's plan scope cannot be quoted until it is committed, except through TASK.md: put the text in TASK.md to quote it (A171, A172, A409). Write everything else in English`;

/**
 * The role that owns a run file and must rewrite it (A352), from the path of a hit (`.agents/runs/ID/<path>`): who reports where is `artifactPaths` of `resultutil.mjs`.
 * @param {string} hit a path, or a `path:line` hit
 */
export function languageOwner(hit) {
  const m = /(?:^|\/)\.agents\/runs\/[^/]+\/(.+?)(?::[0-9]+)?$/.exec(hit);
  if (m === null) return '';
  const rel = m[1];
  // A434: a snapshot submit made carries its author's role in its name (`reports/snapshots/<sha12>-<role>-<path>`); it is not the implementer's file
  const sn = /^reports\/snapshots\/[0-9a-f]{12}-([a-z_]+)-/.exec(rel);
  if (sn !== null) return sn[1];
  const roles = /** @type {Array<[RegExp, string]>} */ ([
    [/^(TASK\.md|design\/INTENT\.md)$/, 'task_author'],
    [/^(QA_PLAN\.md|QA_REPORT\.md|reviews\/visual-proof\/|reviews\/test-trust\/qa\/)/, 'qa'],
    [/^(VERIFY\.md|design\/SYNC\.md)$/, 'verifier'],
    [/^security\//, 'security_reviewer'],
    [/^reviews\//, 'reviewer'],
    [/^design\//, 'architect, data_architect or designer (whoever wrote that file)'],
    [/^(reports|worker-evidence)\//, 'implementer'],
    [/^(PLAN\.md|EVIDENCE\.md|COMPLETION_REPORT\.md|results\/)/, 'lead'],
  ]);
  for (const [re, role] of roles) if (re.test(rel)) return role;
  return '';
}

/**
 * A475 (issue 521; fix round 1): a file name is product text. In a file of a run, a non-English path is read as the word `PATH` by the language check only when it is a name the run
 * did not make up: it holds a `/` or a `.`, it EXISTS IN THE RUN'S BASE COMMIT (`repository.base_sha`, `git cat-file -e`, hardened git), and it is replaced only as a whole path token
 * (bounded by the line start or end, a blank, a quote, a backtick, `:`, `,`, `=` or `;`), never inside a word; while the base is PENDING the base is HEAD. After the freeze the names are the FROZEN scope (`freeze.scope_paths`
 * of RUN.yaml, written by freeze, not the live PLAN.md), in every file of the run (a `target:`, a `scope_snapshot:`, a sentence); before the freeze only the value of a `  - path:`
 * line of the plan's own front matter (the line the freeze reads; a new file is quoted from TASK.md as before). Line numbers do not change.
 * @param {Context} ctx @param {string} p the file, or the hint it is judged under @param {string} text
 */
function withoutScopeNames(ctx, p, text) {
  if (!/[\x80-\xff]/.test(text) || !p.includes('.agents/runs/')) return text;
  const run = p.slice(p.indexOf('.agents/runs/') + '.agents/runs/'.length).split('/')[0];
  if (!/^[A-Za-z0-9._-]+$/.test(run)) return text;
  const dir = `${ctx.root}/.agents/runs/${run}`;
  if (!isFile(`${dir}/RUN.yaml`)) return text;
  // the base commit; while it is PENDING (before the run's first handoff) the commit it will be, HEAD (as A474 reads it)
  const b0 = sectionValue(ctx, dir, 'repository', 'base_sha');
  const base = b0 === '' || b0 === 'PENDING' ? 'HEAD' : b0;
  if (base !== 'HEAD' && !/^[0-9a-f]{40,64}$/.test(base)) return text;
  const f0 = sectionValue(ctx, dir, 'freeze', 'scope_paths');
  const frozen = f0 === 'PENDING' ? '' : f0;
  const atBase = (/** @type {string} */ n) => ctx.once(`lang:base:${base}:${n}`, () => hgit(ctx, ctx.root, ['cat-file', '-e', `${base}:${n}`], { stdio: ['ignore', 'ignore', 'ignore'], readOnly: true }).status === 0);
  const usable = (/** @type {string} */ n) => /[./]/.test(n) && (n.match(FOREIGN) ?? []).length > 0 && !/[\x00-\x1f\x7f]/.test(n) && atBase(n);
  const esc = (/** @type {string} */ n) => n.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const B = '[ \\t"\'`:,=;]';
  if (frozen === '') {
    // before the freeze: the value of a plan front-matter `  - path:` line, whole
    if (!/\/PLAN\.md$/.test(p)) return text;
    let fm = 0;   // 1 inside the first front matter block, 2 after it
    return text.split('\n').map((l) => {
      if (l.replace(/\r$/, '') === '---' && fm < 2) { fm += 1; return l; }
      const m = fm === 1 ? /^ {2}- path: (.+)$/.exec(l) : null;
      return m !== null && usable(m[1]) ? '  - path: PATH' : l;
    }).join('\n');
  }
  const names = frozen.split(',').filter((n) => n !== '' && usable(n)).sort((a, b) => b.length - a.length);
  let out = text;
  for (const n of names) out = out.replace(new RegExp(`(?<=^|${B})${esc(n)}(?=$|${B})`, 'gm'), 'PATH');
  return out;
}

/**
 * The line of the third foreign letter of one text that is not quoted product text, 0 when there is none (the core of `language_scan` for one file).
 * @param {Context} ctx @param {string} file @param {string} text0 @param {string} hint @param {string[]} history the captured prompts, one entry per message
 * @param {number[] | null} [epochs] the send time of each entry of HISTORY
 */
export function languageHit(ctx, file, text0, hint, history, epochs = null) {
  const text = withoutScopeNames(ctx, hint !== '' ? hint : file, text0);
  const first = scanLine(text, file, hint, history, null, null, epochs);
  if (first === 0) return 0;
  // the quoted pieces: product text of the run's TASK.md, of the user's prompts, or of the committed files
  const pieces = new Set();
  scanLine(text, file, hint, history, null, pieces, epochs);
  let run = '';
  const p = hint !== '' ? hint : file;
  if (p.includes('.agents/runs/')) run = p.slice(p.indexOf('.agents/runs/') + '.agents/runs/'.length).split('/')[0];
  if (run === '') run = (readBytes(`${ctx.root}/.agents/local/ACTIVE_RUN`) ?? '').split('\n')[0];
  if (!/^[A-Za-z0-9._-]+$/.test(run)) run = '';
  const task = run === '' ? '' : (readBytes(`${ctx.root}/.agents/runs/${run}/TASK.md`) ?? '');
  const squeeze = (/** @type {string} */ t) => t.replace(new RegExp(`${WSP}+`, 'g'), ' ');
  const corpora = [task, ...history].map(squeeze); // the task and each message on its own: a piece never spans two of them
  const ok = new Set();
  /** @type {string[] | null} */ let diff = null;
  // A409: the text of the files of the run's own task diff (the changed paths its plan scope authorizes, committed or not; `taskOwnedPaths`), read only when a piece
  // is in neither TASK.md nor a prompt. A changed file outside the scope, a file the user had changed before the run and anything under .agents/ vouch for nothing
  const diffCorpora = () => {
    if (diff !== null) return diff;
    diff = [];
    if (run === '' || !isFile(`${ctx.root}/.agents/runs/${run}/PLAN.md`)) return diff;
    const mark = ctx.chunks.length;
    /** @type {string[]} */ let owned = [];
    let why = '';
    try { owned = taskOwnedPaths(ctx, `${ctx.root}/.agents/runs/${run}`).map(([q]) => q); } catch (e) { owned = []; why = e instanceof Error ? e.message.split('\n')[0] : 'unknown error'; }
    ctx.chunks.length = mark;
    if (why !== '') ctx.err(`note: the changed files of ${run}'s task diff could not be listed for quotes (${why}); only TASK.md, the prompts and committed files count\n`);
    for (const q of owned) {
      if (q.startsWith('.agents/')) continue;
      const t = isFile(fsAt(ctx.root, q)) ? readBytes(fsAt(ctx.root, q)) : null;
      if (t !== null && t.length <= DIFF_FILE_MAX) diff.push(squeeze(t));
    }
    return diff;
  };
  for (const piece of pieces) {
    if (corpora.some((c) => inCorpus(c, piece))) { ok.add(piece); continue; }
    if (diffCorpora().some((c) => inCorpus(c, piece))) { ok.add(piece); continue; }
    const r = hgit(ctx, ctx.root, ['grep', '-q', '-I', '-E', '-f', '-', 'HEAD', '--', '.', ':(exclude).agents'], { input: patternBytes(confirmPattern(piece)), stdio: ['pipe', 'ignore', 'ignore'], readOnly: true }); // the pattern goes in on stdin, never as an argument (A250)
    if (r.status === 0) ok.add(piece);
  }
  return scanLine(text, file, hint, history, ok, null, epochs);
}

/**
 * `language_scan FILE...`: the "relative-path:line" hits of the files that hold non-English text; a missing file is skipped. AS maps a file to the path its rules are judged under (A434: a
 * report submit snapshots is judged as the snapshot it becomes, so a path exemption of the report does not hide a snapshot that DONE scans); the hit names the file itself.
 * @param {Context} ctx @param {string[]} files @param {string} [hint] @param {Map<string, string>} [as]
 */
export function languageScanFiles(ctx, files, hint = '', as = new Map()) {
  const { history, epochs } = historyOf(ctx);
  /** @type {string[]} */ const hits = [];
  for (const f of files) {
    if (!isFile(f)) continue;
    const text = readBytes(f);
    if (text === null) continue;
    const hit = languageHit(ctx, as.get(f) ?? f, text, hint, history, epochs);
    if (hit !== 0) hits.push(`${f.startsWith(`${ctx.root}/`) ? f.slice(ctx.root.length + 1) : f}:${hit}`);
  }
  return hits;
}

/**
 * A451 (issue 487): the hit of a text that is not on disk yet, judged under the path it will be written to (a worker-evidence record before it is written): the line of the third
 * foreign letter that is not quoted product text, 0 for none. The same rules as `languageScanFiles`. @param {Context} ctx @param {string} file @param {string} text latin1 bytes
 */
export function languageHitOfText(ctx, file, text) {
  const { history, epochs } = historyOf(ctx);
  return languageHit(ctx, file, text, '', history, epochs);
}

/** `language_fail_text WHERE` @param {string} where @param {string[] | null} [ownerHits] the hits whose owner is named from the path (all of WHERE by default; A434: the artifact of a gate record names its role elsewhere) */
export function languageFailText(where, ownerHits = null) {
  // A352: who must fix which file; the owner rewrites it, no other role edits it and nobody transliterates it
  const owners = [...new Set((ownerHits ?? where.split(/\s+/)).map((h) => { const r = languageOwner(h); const f = h.replace(/:[0-9]+$/, '');
    if (r === '') return '';
    // A434: a snapshot submit made is a hashed copy a gate record may bind: no role edits it, the role writes a new report (past IMPLEMENTED through an artifact-only amend)
    if (/(?:^|\/)\.agents\/runs\/[^/]+\/reports\/snapshots\//.test(f)) return `${f} is a snapshot of the ${r} role that is never edited in place: the ${r} role writes a new report and submits it (after CODE_DONE, when the snapshot is the artifact of a current gate record, through an artifact-only amend that names it)`;
    return `the ${r} role must rewrite ${f}`; }).filter((x) => x !== ''))];
  return `${FAIL_TEXT(where)}${owners.length > 0 ? `. owner: ${owners.join('; ')} (the lead does not edit another role's file; a sentence that is not product text is written in English, or its text is put in TASK.md first)` : ''}`;
}

/**
 * `language_check FILE|- [PATH]`: exit 0 when the text is English (or its non-English part is quoted product text), else exit 1 and the refusal on
 * stdout. @param {Context} ctx @param {string[]} args @param {string} stdin the text for `-`
 */
export function languageCheck(ctx, args, stdin) {
  const f = args[0] === undefined || args[0] === '' ? '-' : args[0];
  const hint = args[1] ?? '';
  const stdinMode = f === '-';
  const file = stdinMode ? '/proofline-lang.stdin' : f;
  const text = stdinMode ? stdin : (isFile(f) ? readBytes(f) : null);
  if (text === null) return 0; // language_scan: `[ -f FILE ] || continue`
  const { history, epochs } = historyOf(ctx);
  const hit = languageHit(ctx, file, text, hint, history, epochs);
  if (hit === 0) return 0;
  const owner = languageOwner(f);
  ctx.out(`${FAIL_TEXT(`line ${hit}`)}${owner === '' ? '' : `. owner: the ${owner} role must rewrite ${f.startsWith(`${ctx.root}/`) ? f.slice(ctx.root.length + 1) : f}`}\n`);
  return 1;
}

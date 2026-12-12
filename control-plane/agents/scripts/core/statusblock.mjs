// @ts-check
// The status block (A202): the one live status of a task, updated in place. The content is written from RECORDED state only (RUN.yaml, the
// ledger, the questions, the delivery records, the metrics records, the batch state); the three recorded reasons (a question, a park, a failure)
// go through `scrub`, an allowlist. The adapter op `statusblock` (a task adapter script, run as a child) places it. The update is best effort:
// bounded in time, it never fails a run or a gate, an unreachable tracker is a logged note.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { bytes } from './config.mjs';
import { now } from './clock.mjs';
import { ProoflineError } from './errors.mjs';
import { git } from './git.mjs';
import { humanChecks } from './taskfile.mjs';
import { isFile } from './paths.mjs';
import { asciiLower } from './shellglob.mjs';
import { adapterExists, runTaskAdapter } from './adapters/index.mjs';
import { isMcp, mcpStatusBlock } from './mcpsource.mjs';
import { fileLines, fileText, ledgerRows, sectionValue, textLines, validTaskId } from './records.mjs';
import { runDir } from './runs.mjs';
import { knownIssueFacts, knownIssuesListed } from './knownissues.mjs';
import { tmScaled } from './timeouts.mjs';
import { unrecordedIssue } from './trackersync.mjs';
import { latin1Buf } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** The word after a credential word is redacted. */
const CRED = /^(password|passwd|secret|token|apikey|api_key|bearer|authorization|credential|credentials)s?:?$/;

/**
 * A464 (issue 481): a Latin letter with a diacritic and its base letter(s), by a fixed table (no library, no Unicode data of the runtime): Latin-1 (U+00C0..U+00FF),
 * Latin Extended-A and -B (U+0100..U+024F) and Latin Extended Additional (U+1E00..U+1EFF, Vietnamese); `_` is a code point with no base letter. A few by hand:
 * `ı` i, `ß` ss, `ẞ` SS, `æ` ae, `œ` oe, `ø` o, `ł` l, `đ` d, `þ` th. Each row: the first code point, then one entry per code point.
 */
const FOLD_ROWS = /** @type {Array<[number, string]>} */ ([
  [0xc0, 'A A A A A A AE C E E E E I I I I D N O O O O O _ O U U U U Y TH ss a a a a a a ae c e e e e i i i i d n o o o o o _ o u u u u y th y'],
  [0x100, 'A a A a A a C c C c C c C c D d D d E e E e E e E e E e G g G g G g G g H h H h I i I i I i I i I i IJ ij J j K k k L l L l L l L'],
  [0x140, 'l L l N n N n N n n N n O o O o O o OE oe R r R r R r S s S s S s S s T t T t T t U u U u U u U u U u U u W w Y y Y Z z Z z Z z s'],
  [0x180, 'b _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ O o _ _ _ _ _ _ _ _ _ _ _ _ _ U u _ _ _ _ _ _ _ _ _ _ _ _ _ _ _'],
  [0x1c0, '_ _ _ _ _ _ _ _ _ _ _ _ _ A a I i O o U u U u U u U u U u _ A a A a _ _ _ _ G g K k O o O o _ _ j _ _ _ G g _ _ N n A a _ _ _ _'],
  [0x200, 'A a A a E e E e I i I i O o O o R r R r U u U u S s T t _ _ H h _ _ _ _ _ _ A a E e O o O o O o O o Y y _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _'],
  [0x1e00, 'A a B b B b B b C c D d D d D d D d D d E e E e E e E e E e F f G g H h H h H h H h H h I i I i K k K k K k L l L l L l L l M m'],
  [0x1e40, 'M m M m N n N n N n N n O o O o O o O o P p P p R r R r R r R r S s S s S s S s S s T t T t T t T t U u U u U u U u U u V v V v'],
  [0x1e80, 'W w W w W w W w W w X x X x Y y Z z Z z Z z h t w y _ _ _ _ SS _ A a A a A a A a A a A a A a A a A a A a A a A a E e E e E e E e'],
  [0x1ec0, 'E e E e E e E e I i I i O o O o O o O o O o O o O o O o O o O o O o O o U u U u U u U u U u U u U u Y y Y y Y y Y y _ _ _ _ _ _'],

]);
/**
 * Dashes read as `-` and the ellipsis as `...`; the look-alikes of the characters a redaction rule keys on read as that character, so the rule still fires
 * (`∕etc∕passwd` is a path, `bob＠example.com` an address): `/ \ @ = ~ : .`. Every other mark is a separator (foldUnits), as every non-ASCII byte was before A464.
 */
const PUNCT_ROWS = /** @type {Array<[number, string]>} */ ([[0x2010, '-'], [0x2011, '-'], [0x2012, '-'], [0x2013, '-'], [0x2014, '-'], [0x2015, '-'], [0x2026, '...'],
  [0x2044, '/'], [0x2215, '/'], [0x29f8, '/'], [0xff0f, '/'], [0x2216, '\\'], [0x29f9, '\\'], [0xfe68, '\\'], [0xff3c, '\\'], [0xfe6b, '@'], [0xff20, '@'],
  [0xfe66, '='], [0xff1d, '='], [0x223c, '~'], [0xff5e, '~'], [0x2236, ':'], [0xfe55, ':'], [0xff1a, ':'], [0x2024, '.'], [0x3002, '.'], [0xfe52, '.'], [0xff0e, '.'],
  [0xff61, '.']]);
/** @type {Map<number, string>} */
const FOLD = new Map(PUNCT_ROWS);
for (const [first, row] of FOLD_ROWS) row.split(' ').forEach((b, i) => { if (b !== '_') FOLD.set(first + i, b); });
/** Stands for a letter or digit with no mapping until the word holding it becomes the marker (no character of the folded text is a C0 control). */
const UNMAPPED = '\x01';
const MARKER = '[text]';
/** The addresses the scrub replaces before it splits words (IPv4, IPv6, link-local). */
const ADDRESSES = [/[0-9]{1,3}(\.[0-9]{1,3}){3}/g, /([0-9A-Fa-f]{0,4}:){3,}[0-9A-Fa-f]{0,4}/g, /[Ff][Ee]80::[0-9A-Fa-f:]*/g];

/**
 * A464: the characters of TEXT, each with its ASCII form. TEXT is a byte string holding UTF-8 (the core reads files as latin1) or, when it is not valid UTF-8 or holds a
 * character above U+00FF, a string of characters. Printable ASCII is itself and a control character a space, as before; a letter of FOLD_ROWS is its base letter(s),
 * a dash `-`; a combining mark and an invisible format character (zero-width, bidi control, soft hyphen, BOM: Unicode M* and Cf) are dropped, so a word they sit in
 * is read whole; a letter or digit of another script (Alphabetic, N*: Cyrillic, Greek, CJK, a fullwidth, circled or mathematical look-alike) is UNMAPPED; anything else (a symbol, a
 * punctuation mark, a space, an emoji: S*, P*, Z*, other C*) separates words like a space.
 * @param {string} text @returns {Array<[string, string]>}
 */
function foldUnits(text) {
  let s = text;
  if (!/[^\x00-\xff]/.test(s) && /[\x80-\xff]/.test(s)) { try { s = new TextDecoder('utf-8', { fatal: true }).decode(latin1Buf(s)); } catch { /* not UTF-8: characters */ } }
  /** @type {Array<[string, string]>} */ const out = [];
  for (const ch of s) {
    const c = /** @type {number} */ (ch.codePointAt(0));
    if (c < 0x80) out.push([ch, c >= 0x20 && c < 0x7f ? ch : ' ']);
    else out.push([ch, FOLD.get(c) ?? (/[\p{M}\p{Cf}]/u.test(ch) ? '' : /[\p{Alphabetic}\p{N}]/u.test(ch) ? UNMAPPED : ' ')]);
  }
  return out;
}

/**
 * The words of one view of the text: CELLS holds the text of each character in that view; a word keeps the range of characters it came from. The addresses are
 * replaced first (`REDACTEDX`), then the text is split at blanks and at `< > \` | ( ) [ ] { } " ' , ; :`, as `sb_scrub` did.
 * @param {string[]} cells @returns {Array<{ t: string, lo: number, hi: number }>}
 */
function viewWords(cells) {
  /** @type {Array<{ c: string, lo: number, hi: number }>} */ let xs = [];
  cells.forEach((s, i) => { for (const c of s) xs.push({ c, lo: i, hi: i }); });
  for (const re of ADDRESSES) {
    const str = xs.map((x) => x.c).join('');
    /** @type {typeof xs} */ const ys = []; let last = 0;
    for (const m of str.matchAll(re)) {
      const a = /** @type {number} */ (m.index); const b = a + m[0].length;
      if (b === a) continue;
      ys.push(...xs.slice(last, a));
      const lo = /** @type {{ lo: number }} */ (xs[a]).lo; const hi = /** @type {{ hi: number }} */ (xs[b - 1]).hi;
      for (const c of 'REDACTEDX') ys.push({ c, lo, hi });
      last = b;
    }
    ys.push(...xs.slice(last)); xs = ys;
  }
  /** @type {Array<{ t: string, lo: number, hi: number }>} */ const out = [];
  /** @type {{ t: string, lo: number, hi: number } | null} */ let cur = null;
  for (const x of xs) {
    if (/[ \t\n\v\f\r<>`|()[\]{}"',;:]/.test(x.c)) { if (cur) out.push(cur); cur = null; continue; }
    if (cur === null) cur = { t: '', lo: x.lo, hi: x.hi };
    cur.t += x.c; cur.hi = Math.max(cur.hi, x.hi);
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * What the scrub does with each word: `show`, `path`, `redacted` or (A464, folded view only) `text`, the marker. A word naming a credential redacts the word after it;
 * in the folded view (FRESH) a marker word does too, and a credential word redacted that way keeps redaction on for the word after it (review round 1, A1).
 * @param {Array<{ t: string }>} ws @param {boolean} fresh @returns {string[]}
 */
function judgeWords(ws, fresh) {
  let nx = false;
  return ws.map(({ t }) => {
    if (fresh && t.includes(UNMAPPED)) { nx = true; return 'text'; }
    const cred = CRED.test(asciiLower(t));
    if (nx) { nx = fresh && cred; return 'redacted'; }
    if (t.includes('REDACTEDX') || t.length > 40) return 'redacted';
    if (/[/\\]/.test(t) || t.startsWith('~') || /^[A-Za-z]:/.test(t)) return 'path';
    if (t.includes('@') || t.includes('=')) return 'redacted';
    if (/^(ghp_|gho_|ghs_|ghu_|ghr_|github_pat_|sk-|sk_|pk_|rk_|AKIA|xox|AIza|eyJ)/.test(t) || t.includes('BEGIN') || /_(live|test)_/.test(t)) return 'redacted';
    if (t.length >= 24 && /[0-9]/.test(t) && /[A-Za-z]/.test(t)) return 'redacted';
    if (cred) nx = true;
    return 'show';
  });
}

/**
 * `sb_scrub`: any text to one safe line. A464 (issue 481, review round 1): redaction is decided on two views of the text and the union is redacted. (1) The view
 * of A202 before A464, where every character outside printable ASCII splits words, decides exactly what that scrub redacted: every character of a word it would
 * redact or show as a path is redacted in the output, so a key, a credential value, a path or an address glued to an accented letter (`éAKIA...`, `ápassword x`)
 * or split by an invisible character stays hidden. (2) The folded view (foldUnits) decides what the folded text redacts in addition (`pässwörd=x`, `ghp_çabc`) and
 * gives the words shown: an accented Latin letter as its base letter, a word holding a letter or digit of another script as one marker `[text]` (a run of them is
 * one marker) after which the next word is redacted, as after a credential word (a look-alike `раssword` cannot show its value). In each view IPv4 and IPv6
 * addresses are replaced first; a word with a slash, a backslash, a leading ~, a drive letter, an at sign, an `=`, a known key prefix, a word over 40 characters
 * or 24+ letters-and-digits is replaced; a word naming a credential redacts the word after it. Only letters, digits and `. _ % + - ! ? & #` remain (the fixed
 * words `[text]`, `[path]` and `[redacted]` are added after that allowlist); 160 characters at most.
 * @param {string} text a byte string holding UTF-8, or a string
 */
export function scrub(text) {
  const units = foldUnits(text);
  const old = viewWords(units.map(([ch]) => (/^[\x20-\x7e]$/.test(ch) ? ch : ' ')));
  /** @type {number[]} */ const mark = units.map(() => 0);   // 1: a path in the old view, 2: redacted in the old view
  judgeWords(old, false).forEach((k, i) => {
    if (k === 'show') return;
    const w = /** @type {{ lo: number, hi: number }} */ (old[i]);
    for (let u = w.lo; u <= w.hi; u++) mark[u] = Math.max(mark[u] ?? 0, k === 'redacted' ? 2 : 1);
  });
  const ws = viewWords(units.map(([, f]) => f));
  const kinds = judgeWords(ws, true);
  let out = '';
  let marked = false;
  ws.forEach((w, i) => {
    let k = kinds[i];
    if (k === 'text') { if (!marked) out += (out === '' ? '' : ' ') + MARKER; marked = true; return; }
    let pm = 0;
    for (let u = w.lo; u <= w.hi; u++) pm = Math.max(pm, mark[u] ?? 0);
    if (pm === 2 || (pm === 1 && k === 'show')) k = pm === 2 ? 'redacted' : 'path';
    const t = k === 'redacted' ? '[redacted]' : k === 'path' ? '[path]' : w.t.replace(/[^A-Za-z0-9._%+!?&#-]/g, '');
    if (t === '') return;
    out += (out === '' ? '' : ' ') + t;
    marked = false;
  });
  return out.slice(0, 160);
}

/** `sb_pr_link N`: the pull request address, only for a github.com origin. @param {Context} ctx @param {string} n */
function prLink(ctx, n) {
  const r = git(ctx, ['remote', 'get-url', 'origin']);
  if (r.status !== 0) return '';
  const u = r.out.replace(/\n+$/, '');
  let p;
  if (u.startsWith('https://github.com/') && u.slice(19).includes('/')) p = u.slice(19);
  else if (u.startsWith('git@github.com:') && u.slice(15).includes('/')) p = u.slice(15);
  else if (u.startsWith('ssh://git@github.com/') && u.slice(21).includes('/')) p = u.slice(21);
  else return '';
  p = p.replace(/\.git$/, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(p)) return '';
  return `https://github.com/${p}/pull/${n}`;
}

/** `tr -cd KEEP | cut -c1-N` @param {string} s @param {RegExp} drop @param {number} n */
const keep = (s, drop, n) => s.replace(drop, '').slice(0, n);

/** The task type of a TASK.md for the block (front matter `type:` or `**Type:**`). @param {string} text */
function blockType(text) {
  let fm = false; let seen = false;
  const lines = textLines(text);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (i === 0 && l !== '---' && /^# /.test(l)) continue;
    if (/^---[ \t\n\v\f\r]*$/.test(l)) { fm = !fm; if (!fm && seen) return ''; seen = true; continue; }
    if (fm && l.startsWith('type:')) return asciiLower(l.replace(/^type:[ \t]*/, '').replace(/["']/g, '')).replace(/[ \r]/g, '');
    if (l.startsWith('**Type:**')) return asciiLower(l.replace(/^\*\*Type:\*\*[ \t]*/, '')).replace(/[ \r]/g, '');
  }
  return '';
}

/** `task_size_of ID`: front matter `size:` of the frozen TASK.md. @param {string} text */
function sizeOf(text) {
  let fm = false; let seen = false;
  for (const l of textLines(text)) {
    if (/^---[ \t\n\v\f\r]*$/.test(l)) { fm = !fm; if (!fm && seen) return ''; seen = true; continue; }
    if (fm && l.startsWith('size:')) return keep(l.replace(/^size:[ \t]*/, ''), /[^A-Za-z0-9 ._-]/g, 16);
  }
  return '';
}

/**
 * `status_block_body ID EVENT [PR]`: the block lines (`- key: value`).
 * @param {Context} ctx @param {string} id @param {string} event0 @param {string} prArg @returns {string}
 */
export function statusBlockBody(ctx, id, event0, prArg) {
  const dir = runDir(ctx, id);
  const has = isFile(`${dir}/RUN.yaml`);
  const ev = ['run-start', 'ask', 'answer', 'parked', 'unparked', 'code-done', 'pr-opened', 'merged', 'failed'].includes(event0) ? event0 : 'update';
  let out = '';
  const kv = (/** @type {string} */ k, /** @type {string} */ v) => { out += `- ${k}: ${v}\n`; };
  const sv = (/** @type {string} */ s, /** @type {string} */ k) => sectionValue(ctx, dir, s, k);
  kv('run', id);
  if (has) {
    const type = blockType(fileText(ctx, `${dir}/TASK.md`) ?? '');
    if (['feature', 'bug', 'refactor', 'content', 'docs', 'chore'].includes(type)) kv('type', type);
    const c = sv('pipeline', 'classification');
    if (['TRIVIAL', 'STANDARD', 'COMPLEX', 'CRITICAL'].includes(c)) kv('class', c);
  }
  let park = '';
  for (const l of fileLines(ctx, `${ctx.sharedMain()}/.agents/local/batch/state.tsv`)) {
    const f = l.split('\t');
    if (f[0] === id && f[1] === 'parked') { park = f[2] ?? ''; break; }
  }
  let state = 'PLANNING'; let hs = 'PLANNED'; let wait = false;
  if (has) { state = sv('execution', 'state'); hs = sv('handoff', 'state'); wait = sv('execution', 'awaiting_input') === 'true'; }
  let stage;
  if (ev === 'failed' || state === 'FAILED' || state === 'BLOCKED') stage = `PARKED (${state})`;
  else if (ev === 'pr-opened') stage = 'PR OPEN (waiting for the merge)';
  else if (ev === 'merged') stage = 'MERGED';
  else if (wait) stage = 'PARKED (waiting for your answer)';
  else if (park !== '') stage = 'PARKED (by the lead)';
  else if (!has) stage = 'NOT STARTED';
  else if (hs === 'CODE_DONE' || hs === 'DONE') stage = 'CODE_DONE (delivery next)';
  else stage = `RUNNING (${state}, handoff ${hs})`;
  kv('stage', stage); kv('event', ev); kv('updated', now().iso);
  if (has) {
    const b = keep(sv('repository', 'task_branch'), /[^A-Za-z0-9._/-]/g, 120);
    if (b !== '' && b !== 'PENDING') kv('branch', b);
    const sha = keep(sv('repository', 'base_sha'), /[^0-9a-f]/g, 12);
    if (sha.length >= 7) kv('start_commit', sha);
    kv('runtime', keep(ctx.config().get('runtime.lead', 'claude'), /[^A-Za-z0-9._-]/g, 32));
    const e = ctx.env;
    const sess = keep(e.CLAUDE_CODE_SESSION_ID || e.CODEX_SESSION_ID || e.CODEX_THREAD_ID || '', /[^A-Za-z0-9_-]/g, 64);
    if (sess !== '') kv('session', sess);
  }
  if (wait) {
    let q = ''; let qn = '';
    let names = [];
    try { names = readdirSync(`${dir}/questions`).filter((n) => /^[0-9]{3}\.md$/.test(n)).sort(); } catch { /* none */ }
    for (const n of names) {
      if (isFile(`${dir}/questions/${n.slice(0, -3)}.answer.md`)) continue;
      qn = n.slice(0, -3);
      const first = fileLines(ctx, `${dir}/questions/${n}`).find((l) => /^[0-9]+\. [^ \t\n\v\f\r]/.test(l));
      q = first === undefined ? '' : scrub(first);
    }
    kv('question', `${qn !== '' ? `#${qn} ` : ''}${q !== '' ? q : 'pending'}`);
    kv('answer', 'answer in your next message in the session; the prompt hook records it when it matches an accepted form');
  }
  if (has && knownIssuesListed(ctx)) {
    const ki = knownIssueFacts(ctx, id).map((x) => { const [a, b, c] = x.split(':'); return `${a} (${b}, follow-up ${c})`; }).join(', ').replace(/[^A-Za-z0-9 ._(),-]/g, '');
    if (ki !== '') kv('known_issues', ki);
  }
  if (park !== '') kv('park', scrub(park));
  if (state === 'FAILED' || state === 'BLOCKED') {
    let fr = '';
    const terms = ledgerRows(ctx, dir, 'terminate');
    const m = terms.length > 0 ? /^reason: (.*); evidence: .*$/.exec(terms[terms.length - 1].detail) : null;
    if (m) fr = scrub(m[1]);
    kv('failure', `${state}${fr !== '' ? `: ${fr}` : ''}`);
  }
  const dd = `${ctx.root}/.agents/local/deliver/${id}`;
  let pr = prArg;
  if (pr === '') pr = (fileText(ctx, `${dd}/PR`) ?? '').split('\n')[0];
  if (!/^[0-9]+$/.test(pr)) pr = '';
  if (ev === 'pr-opened' || ev === 'merged') {
    if (pr !== '') { const lk = prLink(ctx, pr); kv('pr', `#${pr}${lk !== '' ? ` ${lk}` : ''}`); }
    const ci = fileLines(ctx, `${dd}/SUMMARY.md`).find((l) => l.startsWith('ci: '));
    const cis = ci === undefined ? '' : scrub(ci.slice(4));
    if (cis !== '') kv('ci', cis);
  }
  if (ev === 'merged') {
    const r = git(ctx, ['rev-parse', '-q', '--verify', 'HEAD']);
    const mc = r.status === 0 ? keep(r.out, /[^0-9a-f]/g, 12) : '';
    if (mc.length >= 7) kv('delivered_commit', mc);
  }
  if (has) {
    const sz = sizeOf(fileText(ctx, `${dir}/TASK.md`) ?? '');
    if (sz !== '') kv('estimate', `size ${sz}`);
    const first = fileLines(ctx, `${dir}/LEDGER.log`)[0];
    const t0 = first === undefined ? null : /.* epoch=([0-9]*) .*/.exec(first);
    if (t0 && t0[1] !== '') { const s = now().epoch - Number(t0[1]); if (s >= 0) kv('duration', `${Math.floor(s / 60)} min`); }
    let s = 0; let d = 0;
    const want = `"task":"${id}"`;
    for (const l of textLines(readJsonl(`${ctx.sharedMain()}/.agents/local/metrics/records.jsonl`))) {
      if (!l.includes(want)) continue;
      const m = /"tokens_total":([0-9]+)/.exec(l);
      if (!m) continue;
      if (l.includes('"kind":"step"')) s += Number(m[1]); else if (l.includes('"kind":"dispatch"')) d += Number(m[1]);
    }
    const tk = s > 0 ? s : d > 0 ? d : 0;
    if (tk > 0) kv('tokens', String(tk));
    const qa = fileText(ctx, `${dir}/QA_REPORT.md`);
    if (qa !== null) for (const h of humanChecks(qa)) { if (h !== '') kv('look_at', scrub(h)); }
  }
  return out;
}

/**
 * A437 (issue 449): the task adapter of a run: `markdown` when the run recorded it as its task source (RUN.yaml `completion_report.adapter`; a local task started from free text
 * under a tracker), else `tasks.adapter`. The status blocks, the completion report and the delivery's task-file steps read it. @param {Context} ctx @param {string} dir
 */
export function runSourceAdapter(ctx, dir) {
  return sectionValue(ctx, dir, 'completion_report', 'adapter') === 'markdown' ? 'markdown' : ctx.config().get('tasks.adapter', 'markdown');
}

/** @param {string} f */
function readJsonl(f) { try { return readFileSync(f, 'latin1'); } catch { return ''; } }

/**
 * `status_block_run ID EVENT [PR]`: build the block and hand it to the configured adapter. Returns null on success, else the failure text.
 * @param {Context} ctx @param {string} id @param {string} event @param {string} pr @param {number} seconds
 * @returns {string | null}
 */
function run(ctx, id, event, pr, seconds) {
  if (!validTaskId(id)) return 'invalid task id';
  const adapter = runSourceAdapter(ctx, runDir(ctx, id));
  if (!adapterExists(ctx.controlRoot, adapter)) return `unknown task-integration adapter: ${adapter}`;
  // A396: a tracker's issue gets the block only when the run records it as its source (the same check as every tracker sync)
  const unrecorded = unrecordedIssue(ctx, adapter, id, fileText(ctx, `${runDir(ctx, id)}/TASK.md`) ?? '');
  if (unrecorded !== '') return unrecorded;
  const tmp = mkdtempSync(`${tmpdir()}/agent-status-block.`);
  try {
    const file = `${tmp}/block`;
    const body = statusBlockBody(ctx, id, event, pr);
    writeFileSync(file, latin1Buf(body));
    // C8d: the `pr-opened` event is sent by the pr step (no number yet) and again by the merge step (with it); a repeat of a step, or of the merge step with the same number, found the
    // block already saying the same thing. The block is the same but for its times, `updated` and the run's `duration` (A382: a minute that passed between the two made the
    // repeat a new update): that update is not sent again (and not logged twice).
    const sig = event === 'pr-opened' ? `${ctx.sharedMain()}/.agents/local/status-block-sent/${id}.pr-opened` : '';
    const same = body.split('\n').filter((l) => !l.startsWith('- updated: ') && !l.startsWith('- duration: ')).join('\n');
    if (sig !== '' && (fileText(ctx, sig) ?? '') === same) return null;
    const r = runTaskAdapter(ctx, adapter, ['statusblock', id, file], { timeoutMs: seconds * 1000 });
    if (r === null) return `unknown task-integration adapter: ${adapter}`;
    if (r.status === 0) {
      if (adapter === 'mcp' && isMcp(ctx)) mcpStatusBlock(ctx, id, body); // A394: the checked block goes to the lead as one update request
      if (sig !== '') { try { mkdirSync(`${ctx.sharedMain()}/.agents/local/status-block-sent`, { recursive: true }); writeFileSync(sig, same); } catch { /* best effort */ } }
      return null;
    }
    // a child stopped by the time bound ends with a signal (128 + n)
    return r.status > 128 && r.stderr.length === 0 ? `timed out after ${seconds}s` : r.stderr.toString('latin1');
  } catch (e) {
    return e instanceof ProoflineError ? e.message : `${e}`;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

/**
 * `status_block_update ID EVENT [PR]`: the lifecycle hook. Best effort in every way (it never throws for the adapter or the records), bounded in
 * time (tasks.status_block_seconds, default 20, scaled), a note in .agents/local/status-block.log. `tasks.status_block: off` switches it off.
 * @param {Context} ctx @param {string} id @param {string} event @param {string} [pr]
 */
export function statusBlockUpdate(ctx, id, event, pr = '') {
  const cfg = ctx.config();
  if (cfg.get('tasks.status_block', 'on') === 'off') return;
  let max = cfg.get('tasks.status_block_seconds', '20');
  if (!/^[0-9]+$/.test(max)) max = '20';
  let n = Number(max.replace(/^0+(?=[^])/, ''));
  if (n < 1) n = 1;
  if (n > 300) n = 300;
  n = tmScaled(cfg, n, 1, 900);
  const failure = run(ctx, id, event, pr, n);
  if (failure === null) return;
  const msg = scrub(failure.split('\n').slice(0, 3).join(' '));
  ctx.err(`note: the status block of ${id} was not updated (${event}): ${msg !== '' ? msg : 'the adapter failed'}; the run goes on\n`);
  try {
    const log = `${ctx.sharedMain()}/.agents/local/status-block.log`;
    mkdirSync(`${ctx.sharedMain()}/.agents/local`, { recursive: true });
    // C8d: the same refusal of the same event is one line, not one per attempt
    const tail = ((() => { try { return readFileSync(log, 'latin1'); } catch { return ''; } })().split('\n').filter((l) => l !== '').pop() ?? '').replace(/^[^ ]+ /, '');
    const line = `${id} ${event} ${msg !== '' ? msg : 'failed'}`;
    if (tail !== line) appendFileSync(log, `${now().iso} ${line}\n`);
  } catch { /* best effort */ }
}

/** `status-block ID [EVENT [PR]]` (lead). @param {Context} ctx @param {string[]} args */
export function statusBlockCommand(ctx, args) {
  if (ctx.role !== 'lead') throw new ProoflineError(`command denied for ${ctx.role} (lead only)`, 1);
  const id = bytes(args[0] ?? '');
  if (!validTaskId(id)) throw new ProoflineError('usage: agent.sh status-block <ID> [EVENT]', 1);
  statusBlockUpdate(ctx, id, args[1] === undefined || args[1] === '' ? 'update' : bytes(args[1]), bytes(args[2] ?? ''));
  return 0;
}

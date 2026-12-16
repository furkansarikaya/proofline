// @ts-check
// The git queries of the control plane. Every call goes through proc.mjs (counted); output is kept as byte strings (latin1) so that
// quoted paths and byte order are what the shell saw. `git -C <root>` with LC_ALL=C, like agent.sh.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { unsupported } from './errors.mjs';
import { blankNames, hermeticEnv } from './hgit.mjs';
import { hooksOff } from './hooksoff.mjs';
import * as proc from './proc.mjs';
import { onDisk } from './pathin.mjs';
import { argText, utf8Text } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** @typedef {{ status: number, out: string }} GitResult */

/**
 * Run git in the project root (`tree`: in another working tree, the main tree of a run worktree, A472). Every argument goes through `argText` (A475).
 * @param {Context} ctx @param {string[]} args @param {{ env?: Record<string, string>, input?: string | Buffer, tree?: string }} [opt]
 * @returns {GitResult}
 */
export function git(ctx, args, opt = {}) {
  const tree = opt.tree ?? ctx.root;
  // A475: an argument the core holds as a byte string (a path from a plan, a record or git output) is given to git as the text it spells (`argText`), never encoded twice;
  // core.quotePath off, so every name git prints is its raw bytes (a name with a control character, a double quote or a backslash is still c-quoted, and refused where read)
  const r = proc.run('git', ['-C', tree, '-c', 'core.quotePath=false', ...args.map(argText)], {
    cwd: ctx.cwd, env: hermeticEnv({ ...ctx.childEnv(), ...(opt.env ?? {}) }, blankNames(ctx, tree, 'git', ctx.childEnv()), hooksOff()), input: opt.input, stdio: ['pipe', 'pipe', 'ignore'],
  });
  return { status: r.status, out: r.stdout.toString('latin1') };
}

/** `LC_ALL=C sort -u` over lines (byte order: the strings are byte strings). @param {string[]} lines */
export function sortUnique(lines) { return [...new Set(lines)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); }

/**
 * Can a changed path NOT be carried by the core (A475, issue 521; A268 made it a function of its own so the rule is tested without creating a file)? The paths are read
 * NUL-separated (`-z`, raw bytes), so a non-ASCII name is carried as its bytes: refused are only a name with a control character (C0, DEL, or a C1 code point), a double
 * quote or a backslash (the records hold paths in lines and quoted values), a name that is not valid UTF-8 (no process argument and no Windows name can spell it), and a
 * name that holds a character that reorders or hides text (the rule of `cQuote`, A464). Before A475 any byte of 0x80 or more was refused.
 * @param {string} name a byte string
 */
export function needsCQuote(name) {
  if (/[\x00-\x1f\x7f"\\]/.test(name)) return true;
  if (!/[\x80-\xff]/.test(name)) return false;
  if (/[^\x00-\xff]/.test(name) || utf8Text(name) === null) return true;
  return cQuote(name) !== name;
}

/**
 * A475 fix round 1: the characters that show nothing or nothing of their own: every format (Cf, the soft hyphen U+00AD, the tags U+E0000..), control (Cc), line and paragraph separator
 * (Zl, Zp) by category, and the default-ignorable letters and marks no category catches (the combining grapheme joiner U+034F, the Hangul fillers U+115F, U+1160, U+3164, U+FFA0, the
 * Khmer inherent vowels U+17B4, U+17B5, the Mongolian selectors U+180B..U+180F, the variation selectors U+FE00..U+FE0F and U+E0100..U+E01EF); every Default_Ignorable_Code_Point and every unassigned code point (Cn: U+FFF0..U+FFF8, U+E0080..U+E00FF, U+E01F0..U+E0FFF; the
 * runtime's Unicode data decides). U+00A0 and every letter stay.
 */
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cn}\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\ufe00-\ufe0f\uffa0\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/u;

/**
 * A455 (review round 2): NAME in git's c-quoted form (`core.quotePath`) when it holds a control character (C0, DEL or C1), a double quote or a backslash, else as it is
 * (non-ASCII letters and spaces print raw, fix round 3): `\a \b \t \n \v \f \r \" \\` by name, any other control byte, DEL and a byte of 0x80 or more as three octal
 * digits. A message that names a path prints no raw control character. A464: NAME is a latin1 byte string holding UTF-8, so a byte of 0x80..0x9F is mostly the
 * continuation byte of a letter (`ş` is C5 9F) and forces no quoting; a C1 control is quoted only as the code point it is (the UTF-8 sequence C2 80..C2 9F). A name
 * that is not valid UTF-8 (or a string with a character above U+00FF) keeps the byte rule: any 0x80..0x9F quotes it. A line or paragraph separator, a bidi
 * control or a zero-width character quotes it as well. @param {string} name
 */
export function cQuote(name) {
  let txt = name;
  // A475 fix round 1: ignoreBOM, so a leading U+FEFF stays in the text and quotes the name (the decoder drops it otherwise)
  if (!/[^\x00-\xff]/.test(name) && /[\x80-\xff]/.test(name)) { try { txt = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(name, 'latin1')); } catch { /* not UTF-8: by bytes */ } }
  // review round 1 (N2): a character that reorders or hides text (line and paragraph separators, bidi controls, zero-width characters, the BOM) quotes it too; A475 fix round 1: so
  // does any other invisible or default-ignorable character of a decoded name (`HIDDEN`)
  const decoded = txt !== name || /[^\x00-\xff]/.test(name);
  if (!/[\x00-\x1f\x7f-\x9f"\\\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/.test(txt) && !(decoded && HIDDEN.test(txt))) return name;
  const named = /** @type {Record<string, string>} */ ({ '\x07': '\\a', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\v': '\\v', '\f': '\\f', '\r': '\\r', '"': '\\"', '\\': '\\\\' });
  let out = '"';
  for (const c of name) {
    const n = c.charCodeAt(0);
    if (named[c] !== undefined) out += named[c];
    else if (n < 0x20 || n >= 0x7f) for (const b of n > 0xff ? Buffer.from(c, 'utf8') : [n]) out += `\\${b.toString(8).padStart(3, '0')}`;
    else out += c;
  }
  return `${out}"`;
}

/**
 * One `git status` for both lists (the working tree against the index, the index against HEAD, and the untracked files): the same paths as
 * `diff --name-only`, `diff --cached --name-only` and `ls-files --others --exclude-standard`, in one process. Not used for a delivered
 * run (its paths are measured from the base commit). Read-only (`--no-optional-locks`: the index is not refreshed on disk).
 * @param {Context} ctx @returns {{ tracked: string[], untracked: string[] }}
 */
function statusLists(ctx) {
  return ctx.once('changed:status', () => {
    const r = git(ctx, ['--no-optional-locks', '-c', 'status.renames=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all']);
    /** @type {string[]} */ const tracked = []; /** @type {string[]} */ const untracked = [];
    for (const e of r.out.split('\0')) {
      if (e.length < 4) continue;
      // A475: `-z` gives the raw bytes of a name, so a non-ASCII name is carried; only a name the records cannot hold is refused (`needsCQuote`)
      if (needsCQuote(e.slice(3))) throw unsupported('a changed path git would c-quote');
      (e.startsWith('??') ? untracked : tracked).push(e.slice(3));
    }
    return { tracked: sortUnique(tracked), untracked: sortUnique(untracked) };
  });
}

/** `current_tracked_paths`: the paths changed against the index and against HEAD (or against a delivered run's base). @param {Context} ctx @returns {string[]} */
export function trackedPaths(ctx) {
  const base = ctx.ctpBase;
  if (base === '') return statusLists(ctx).tracked;
  return sortUnique(zNames(git(ctx, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', base]).out));
}

/**
 * A475: the names of a `-z` listing (raw bytes, never c-quoted). Fix round 1: a name the records cannot carry is refused here as in `statusLists` (`needsCQuote`), never passed on raw.
 * @param {string} out
 */
export function zNames(out) {
  const names = out.split('\0').filter((l) => l !== '');
  for (const n of names) if (needsCQuote(n)) throw unsupported('a changed path git would c-quote');
  return names;
}

/** The repository's `info/exclude` (absolute), or '' outside a repository. @param {Context} ctx */
function excludeFile(ctx) {
  const r = git(ctx, ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']);
  return r.status === 0 ? r.out.replace(/\n+$/, '') : '';
}
/** The anchored, escaped `info/exclude` line of one path (A389). @param {string} rel */
const excludeLine = (rel) => `/${rel.replace(/[\\*?[]/g, (c) => `\\${c}`).replace(/ $/, '\\ ')}`;

/**
 * A395: does git ignore REL BECAUSE of the line `excludeLocalFile` wrote for exactly this path? `git check-ignore -v` names the pattern that decides: it must be that
 * anchored line of the repository's `info/exclude` (a later `!` line, a `.gitignore` negation or another rule that decides is no), and git must track nothing there.
 * Only one part of the task-copy test (taskcopy.mjs adds the name, the place, the file kind and the recorded source). ROOT: the working tree REL is in (a run worktree).
 * @param {Context} ctx @param {string} rel @param {string} [root]
 */
export function excludedByProofline(ctx, rel, root = ctx.root) { return ignoreRule(ctx, rel, root) === 'proofline'; }

/**
 * A395 (re-review item 7): is REL untracked and ignored by ANY rule that decides (a negation that decides is no)? For the copy start recorded, which a project's own
 * `.gitignore` (`*.md`, `.agents/tasks/`) may already ignore before start's line. @param {Context} ctx @param {string} rel @param {string} [root]
 */
export function ignoredUntracked(ctx, rel, root = ctx.root) { const w = ignoreRule(ctx, rel, root); return w === 'proofline' || w === 'other'; }

/**
 * Which rule makes git ignore REL: 'proofline' (start's own anchored line of info/exclude), 'other' (any other ignoring rule), '' (not ignored, a negation decides, or git
 * tracks a file there). @param {Context} ctx @param {string} rel @param {string} root @returns {'proofline' | 'other' | ''}
 */
function ignoreRule(ctx, rel, root) {
  const pre = root === ctx.root ? [] : ['-C', root];
  const r = git(ctx, [...pre, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']);
  const f = r.status === 0 ? r.out.replace(/\n+$/, '') : '';
  if (f === '') return '';
  const v = git(ctx, [...pre, 'check-ignore', '-v', '-z', '--stdin'], { input: Buffer.from(`${rel}\0`, 'latin1') }); // a negation (`!`) that decides is printed too, with its `!`
  if (v.status !== 0) return '';
  const [src = '', , pattern = '', p = ''] = v.out.split('\0');
  if (p !== rel || pattern === '' || pattern.startsWith('!')) return '';
  if (git(ctx, [...pre, 'ls-files', '--error-unmatch', '--', rel]).status === 0) return '';
  let same = false;
  try { same = realpathSync(path.resolve(root, src)) === realpathSync(f); } catch { same = false; }
  return same && pattern === excludeLine(rel) ? 'proofline' : 'other';
}

/**
 * Keep one untracked file out of every commit (A389): an anchored, escaped line for PATH (relative to the root, a byte string) in the repository's `info/exclude`
 * (the common git folder, so the main tree and every worktree see it), written once. Returns '' when git now ignores the file, else the reason it does not
 * (no repository, an unwritable exclude file, a negation in a .gitignore that wins over info/exclude). A tracked file is never touched: an ignore rule does not apply to it.
 * @param {Context} ctx @param {string} rel @returns {string}
 */
export function excludeLocalFile(ctx, rel) {
  const f = excludeFile(ctx);
  if (f === '') return 'not a git repository';
  const line = excludeLine(rel);
  try {
    const have = existsSync(f) ? readFileSync(f, 'latin1') : '';
    if (!have.split('\n').includes(line)) {
      mkdirSync(path.dirname(f), { recursive: true });
      appendFileSync(f, Buffer.from(`${have === '' || have.endsWith('\n') ? '' : '\n'}# proofline: a task file of a tracker-sourced run stays local (A389)\n${line}\n`, 'latin1'));
    }
  } catch (e) { return `${f} could not be written (${/** @type {Error} */ (e).message})`; }
  return git(ctx, ['check-ignore', '-q', '--', rel]).status === 0 ? '' : 'a .gitignore rule un-ignores it';
}

/** `current_untracked_paths` @param {Context} ctx @returns {string[]} */
export function untrackedPaths(ctx) { return statusLists(ctx).untracked; }

/** `git diff --no-renames --name-only BASE --` (the task's tracked changes against its base), sorted. @param {Context} ctx @param {string} base */
export function diffNames(ctx, base) {
  return sortUnique(zNames(git(ctx, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', base, '--']).out));
}

/** `git branch --show-current`, asked once per invocation (the `branch` command forgets it after its checkout). @param {Context} ctx */
export function currentBranch(ctx) { return ctx.once('git:branch', () => git(ctx, ['branch', '--show-current']).out.replace(/\n+$/, '')); }

/** `git rev-parse HEAD` ('' when it fails). @param {Context} ctx */
export function headSha(ctx) { const r = git(ctx, ['rev-parse', 'HEAD']); return r.status === 0 ? r.out.replace(/\n+$/, '') : ''; }

/** `git rev-parse -q --verify REV` ('' when unknown). @param {Context} ctx @param {string} rev */
export function verifyRev(ctx, rev) { const r = git(ctx, ['rev-parse', '-q', '--verify', rev]); return r.status === 0 ? r.out.replace(/\n+$/, '') : ''; }

/** `git cat-file -e OBJECT` @param {Context} ctx @param {string} object */
export function objectExists(ctx, object) { return git(ctx, ['cat-file', '-e', object]).status === 0; }

/** `git merge-base --is-ancestor A B` @param {Context} ctx @param {string} a @param {string} b */
export function isAncestor(ctx, a, b) { return git(ctx, ['merge-base', '--is-ancestor', a, b]).status === 0; }

/** `git show REV:PATH` as bytes, null when it fails. @param {Context} ctx @param {string} spec */
export function show(ctx, spec) { const r = git(ctx, ['show', '--no-ext-diff', '--no-textconv', spec]); return r.status === 0 ? r.out : null; }

/** `git cat-file -p TREE:PATH`, null when it fails. @param {Context} ctx @param {string} spec */
export function catFile(ctx, spec) { const r = git(ctx, ['cat-file', '-p', spec]); return r.status === 0 ? r.out : null; }

/**
 * `git diff --numstat --no-renames BASE -- PATH...` in ONE call: path -> lines added + deleted (a binary file counts 100000).
 * @param {Context} ctx @param {string} base @param {string[]} paths @returns {Map<string, number>}
 */
export function numstat(ctx, base, paths) {
  /** @type {Map<string, number>} */ const m = new Map();
  if (paths.length === 0) return m;
  const r = git(ctx, ['diff', '--no-ext-diff', '--no-textconv', '--numstat', '--no-renames', '-z', base, '--', ...paths]);
  for (const rec of r.out.split('\0')) {
    if (rec === '') continue;
    const mm = /^([0-9]+|-)\t([0-9]+|-)\t([^]*)$/.exec(rec);
    if (!mm) continue;
    m.set(mm[3], (m.get(mm[3]) ?? 0) + (mm[1] === '-' ? 100000 : Number(mm[1]) + Number(mm[2])));
  }
  return m;
}

/** `git ls-files --error-unmatch -- PATH` for many paths at once: the set of tracked ones. @param {Context} ctx @param {string[]} paths */
export function trackedSet(ctx, paths) {
  if (paths.length === 0) return new Set();
  const r = git(ctx, ['ls-files', '-z', '--', ...paths]);
  return new Set(r.out.split('\0').filter((x) => x !== ''));
}

/** `git rev-parse --git-path index` and `--git-path objects`, absolute (one process). @param {Context} ctx @returns {{ index: string, objects: string }} */
export function gitPaths(ctx) {
  const r = git(ctx, ['rev-parse', '--git-path', 'index', '--git-path', 'objects']);
  const [i = '', o = ''] = r.out.split('\n');
  const abs = (/** @type {string} */ p) => onDisk(ctx.root, p);
  return { index: abs(i), objects: abs(o) };
}

/**
 * Many objects in ONE `git cat-file --batch` process: spec ("REV:PATH") -> content bytes, or null when the object is missing.
 * @param {Context} ctx @param {string[]} specs @returns {Map<string, string | null>}
 */
export function catBatch(ctx, specs) {
  /** @type {Map<string, string | null>} */ const out = new Map();
  if (specs.length === 0) return out;
  // A472 fix round 3: the hardened environment (no replace refs, no grafts, hooks and drivers off), as every other read here
  const r = proc.run('git', ['-C', ctx.root, 'cat-file', '--batch'], {
    cwd: ctx.cwd, env: hermeticEnv(ctx.childEnv(), blankNames(ctx, ctx.root, 'git', ctx.childEnv()), hooksOff()), input: Buffer.from(`${specs.join('\n')}\n`, 'latin1'), stdio: ['pipe', 'pipe', 'ignore'],
  });
  const buf = r.stdout;
  let pos = 0;
  for (const spec of specs) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0) { out.set(spec, null); continue; }
    const head = buf.subarray(pos, nl).toString('latin1');
    pos = nl + 1;
    const m = /^[0-9a-f]+ (\w+) ([0-9]+)$/.exec(head);
    if (!m) { out.set(spec, null); continue; }
    const size = Number(m[2]);
    out.set(spec, m[1] === 'blob' ? buf.subarray(pos, pos + size).toString('latin1') : null);
    pos += size + 1;
  }
  return out;
}

/**
 * `git diff --no-renames -U0 BASE -- PATH...` in one call, split per file: path -> the lines the diff adds.
 * @param {Context} ctx @param {string} base @param {string[]} paths @returns {Map<string, string[]>}
 */
export function addedLines(ctx, base, paths) {
  if (paths.length === 0) return new Map();
  return ctx.once(`git:added:${base}:${paths.join('\0')}`, () => addedLinesNow(ctx, base, paths));
}

/** @param {Context} ctx @param {string} base @param {string[]} paths @returns {Map<string, string[]>} */
function addedLinesNow(ctx, base, paths) {
  /** @type {Map<string, string[]>} */ const out = new Map();
  // A475: core.quotePath is off in `git` (above), so a non-ASCII name is printed as its bytes in the `diff --git` line (a name with a control character, a quote or a backslash stays quoted)
  const r = git(ctx, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '-U0', base, '--', ...paths]);
  /** @type {string[] | null} */ let cur = null;
  let hunk = false;
  for (const l of r.out.split('\n')) {
    if (l.startsWith('diff --git a/')) {
      const rest = l.slice('diff --git a/'.length);
      const p = rest.slice(0, (rest.length - 3) / 2);
      cur = [];
      out.set(p, cur);
      hunk = false;
      continue;
    }
    if (l.startsWith('diff --git ')) { cur = null; hunk = false; continue; } // a quoted name: the caller asks for that path alone
    if (l.startsWith('@@')) { hunk = true; continue; }
    if (hunk && cur && l.startsWith('+')) cur.push(l.slice(1));
  }
  return out;
}

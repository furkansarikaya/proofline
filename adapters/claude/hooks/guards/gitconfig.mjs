// @ts-check
// A389 (issue #376): a role (any specialist: a subagent, or AGENT_ROLE other than lead) never writes the LOCAL git configuration of the project's repository. The target is
// decided by where git would write, never by guessing which repository the role made: the folder the command runs in (the shell's working directory, a literal `cd`
// before it, `git -C <dir>`, `--git-dir`) is walked up to its `.git` without a git process, and when that repository's common git folder is the one of the project root,
// its main tree or the run's worktree (one `.git/config` serves them all) the write is refused. A repository the role made elsewhere (an evidence repository under $TMPDIR)
// stays allowed; so do reads, `git -c key=value` for one command, `--global`, `--system`, `--file` and `--blob`. A folder git cannot be told from the text (a variable,
// a substitution, `~`) is refused (in doubt, the safe side). The lead is not refused here: the pre-commit tells the user to set a repository-local identity.
// A trap for honest mistakes, not a boundary (A386): a program a role writes and runs, or a cd this heuristic scanner does not follow, is not seen.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { cParts, deny } from './kit.mjs';

/** ASCII-only lower case (no locale, no Unicode folding). @param {string} s */
const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

/** Global options of git that take the next word as their value (when not written as `--opt=value`). */
const GLOBAL_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--exec-path', '--attr-source']);
/** Options of `git config` that take the next word as their value (when not written as `--opt=value`). */
const CONFIG_VALUE = new Set(['--type', '--default', '-f', '--file', '--blob', '--comment', '--value', '-t']);
const WRITE_FLAGS = new Set(['--unset', '--unset-all', '--replace-all', '--add', '--rename-section', '--remove-section', '--edit', '-e']);
const READ_FLAG = /^(-l|--list|--get|--get-all|--get-regexp|--get-urlmatch|--get-color|--get-colorbool)$/;

/**
 * The arguments of one `git` command (after the word git) split at the subcommand: the global options and their values are skipped by position.
 * @param {string[]} a @returns {{ globals: Array<[string, string]>, sub: string, rest: string[] }}
 */
export function gitSplit(a) {
  /** @type {Array<[string, string]>} */ const globals = [];
  let i = 0;
  while (i < a.length) {
    const w = /** @type {string} */ (a[i]);
    if (!w.startsWith('-') || w === '-') break;
    if (w === '--') { i++; break; }
    const eq = w.indexOf('=');
    if (w.startsWith('--') && eq > 0) { globals.push([w.slice(0, eq), w.slice(eq + 1)]); i++; continue; }
    if (GLOBAL_VALUE.has(w)) { globals.push([w, a[i + 1] ?? '']); i += 2; continue; }
    globals.push([w, '']); i++;
  }
  return { globals, sub: a[i] ?? '', rest: a.slice(i + 1) };
}

/**
 * Is `git config REST` a write of the repository's own configuration (local, or the worktree's)? An explicit --global, --system, --file or --blob is not; a read is not.
 * Read and write are told by the position of the words once the options and their values are removed. @param {string[]} rest
 */
export function configWriteArgs(rest) {
  /** @type {string[]} */ const flags = []; /** @type {string[]} */ const pos = [];
  for (let i = 0; i < rest.length; i++) {
    const w = /** @type {string} */ (rest[i]);
    if (w === '--') { pos.push(...rest.slice(i + 1)); break; }
    if (!w.startsWith('-') || w === '-') { pos.push(w); continue; }
    const name = w.startsWith('--') && w.includes('=') ? w.slice(0, w.indexOf('=')) : w;
    flags.push(name);
    if (CONFIG_VALUE.has(w)) i++;
  }
  if (flags.some((f) => f === '--global' || f === '--system' || f === '-f' || f === '--file' || f === '--blob')) return false;
  if (flags.some((f) => WRITE_FLAGS.has(f))) return true;
  const sc = pos[0] ?? '';
  if (['set', 'unset', 'edit', 'rename-section', 'remove-section'].includes(sc)) return true;
  if (sc === 'get' || sc === 'list' || flags.some((f) => READ_FLAG.test(f))) return false;
  return pos.length >= 2;   // `git config KEY VALUE`; `git config KEY` reads
}

/** Is the whole git argument list (after the word git) a local configuration write? @param {string[]} a */
export function gitConfigWrite(a) {
  const s = gitSplit(a);
  return s.sub === 'config' && configWriteArgs(s.rest);
}

/** @param {string} p */
const real = (p) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };

/** The common git folder of the repository git finds from DIR (walking up to `.git`; a `.git` file is followed with its commondir), or '' outside one. @param {string} dir */
export function commonDirOf(dir) {
  let d = path.resolve(dir);
  for (;;) {
    const g = path.join(d, '.git');
    let st = null;
    try { st = statSync(g); } catch { st = null; }
    if (st?.isDirectory()) return real(g);
    if (st?.isFile()) return gitDirCommon(d, readText(g));
    const up = path.dirname(d);
    if (up === d) return '';
    d = up;
  }
}
/** @param {string} f */
function readText(f) { try { return readFileSync(f, 'utf8'); } catch { return ''; } }
/** The common folder of the git folder a `.git` file in DIR names. @param {string} dir @param {string} text */
function gitDirCommon(dir, text) {
  const m = /^gitdir:[ \t]*(.+?)[ \t\r]*$/m.exec(text);
  if (!m) return '';
  return commonOfGitDir(path.resolve(dir, /** @type {string} */ (m[1])));
}
/** @param {string} gd a git folder */
function commonOfGitDir(gd) {
  const c = readText(path.join(gd, 'commondir')).trim();
  return real(c === '' ? gd : path.resolve(gd, c));
}

/**
 * The comparison key of a folder: resolved, one separator kind, no trailing separator, and case-folded on Windows (its volumes fold case; a drive letter comes in either
 * case). Two common git folders are the same repository only when their keys are EQUAL: no prefix test, so a sibling folder (`p1-evidence` beside `p1`) is never the
 * project. The path module and the platform are parameters so the Windows behaviour is tested on any host. @param {string} p @param {typeof path} [pm] @param {string} [platform]
 */
export function pathKey(p, pm = path, platform = process.platform) {
  const k = pm.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? k.toLowerCase() : k;
}

/** A word git would read as a folder that the text does not show (a variable, a substitution, a tilde, a glob). @param {string} w */
const opaque = (w) => /[$`~*?[]/.test(w);

/**
 * @param {import('../lib/context.mjs').HookContext} ctx
 * @param {import('../command-scan.mjs').ScanResult} scan
 */
export function gitConfigGuard(ctx, scan) {
  if (!(ctx.sub || ctx.role !== 'lead')) return;
  if (ctx.root === '') return;
  /** @type {Set<string>} */ const own = new Set();
  for (const r of [ctx.root, ctx.mainRoot, ctx.sroot]) { if (r !== '') { const c = commonDirOf(r); if (c !== '') own.add(pathKey(c)); } }
  if (own.size === 0) return;
  let at = '';
  for (const rec of scan.records) {
    if (rec.kind === 'V' && rec.value.startsWith('cwd\t')) { at = rec.value.slice(4); continue; }
    if (rec.kind !== 'C') continue;
    const here = at; at = '';
    const { cw, args } = cParts(rec);
    // A401: the base name after the last '/' or backslash (a quoted Windows path such as "C:\Program Files\Git\cmd\git.exe"), ASCII case folded, without a .exe suffix
    const base = asciiLower(cw.split(/[\\/]/).pop() ?? '').replace(/\.exe$/, '');
    if (base !== 'git') continue;
    const a = args.split('\n').filter((w) => w !== '');
    if (!gitConfigWrite(a)) continue;
    const { globals } = gitSplit(a);
    if (opaque(here)) deny(`git config writes the local configuration of a repository this hook cannot place (the folder is a variable or a substitution): a role never writes the project's git configuration (A389). Use git -c key=value for one command, or a repository you created under $TMPDIR, named literally`);
    let dir = here === '' ? ctx.cwd : path.resolve(ctx.cwd, here);
    let gitDir = '';
    for (const [k, v] of globals) {
      if (k === '-C') { if (opaque(v)) deny(`git -C with a folder this hook cannot place writes a local configuration it cannot judge: a role never writes the project's git configuration (A389). Name the folder literally`); dir = path.resolve(dir, v); }
      if (k === '--git-dir') { if (opaque(v)) deny(`git --git-dir with a folder this hook cannot place writes a local configuration it cannot judge: a role never writes the project's git configuration (A389). Name the folder literally`); gitDir = path.resolve(dir, v); }
    }
    const common = gitDir !== '' ? commonOfGitDir(gitDir) : commonDirOf(dir);
    if (common !== '' && own.has(pathKey(common))) {
      deny(`git config writes the local configuration of the project's repository (${path.dirname(common)}; one .git/config serves the main tree and every run worktree): a role never changes it, identity, hooks and remotes there are the user's (A389). For one command pass git -c key=value; in a repository you created under $TMPDIR the write is allowed. Report to the lead what should change`);
    }
  }
}

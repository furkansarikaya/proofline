// @ts-check
// The stash guard (A71, A111) and the read role's tree-changing commands (A143): a specialist runs no `git stash` subcommand (list and show
// included) against the project's working tree; a registered evidence worktree is free. The target directory is the hook cwd moved by `cd` and
// `git -C` / --work-tree in the scanned commands, and it is the PROJECT whenever the text cannot say.
//   stashGuard(ctx, cmd, scan)    denies (throws) or returns
//   stashNetCount(cmd)            how many `git [options] stash` (or a `$`/backtick where the subcommand goes) sit in command position, not after a
//                                 printing or searching word. The awk of the shell hook matched with POSIX leftmost-longest; this is a matcher that
//                                 explores every path of the same expression and takes the longest (tests/hook/stash-net.test.mjs runs both)
import path from 'node:path';
import { cParts, deny, envChdirOpt, grepq, isAbsolute, physDir, stashPath, worktrees } from './kit.mjs';
import { fold, insensitiveAt } from '../lib/fscase.mjs';
import { roTail } from './paths.mjs';
import { withoutDataBodies } from './readonly-git.mjs';

const S = ' \\t\\n\\v\\f\\r';
const RO_W = 'rm|mv|cp|tee|truncate|ed|ex|patch|install|dd|chmod|chown|ln|shred|unlink|rmdir|touch';
const RO_G = 'reset|clean|restore|switch|rebase|merge|cherry-pick|revert|am|apply|checkout|stash|rm|mv|pull';
const RO_I = '(sed|gsed|perl|ruby)( +[^ ]+)* +(-[A-Za-z0-9]*i[^ ]*|--in-place)( |$)';
const RO_FIND_WRITER = new RegExp(`(^| )-delete( |$)|(^| )-(exec|execdir|ok|okdir) +(/[^ ]*/)?((${RO_W})( |$)|${RO_I}|(awk|gawk)( .*)?inplace|git +(-C +[^ ]+ +)?(${RO_G})( |$))`);
const RO_XARGS_WRITER = new RegExp(`xargs[^;&|]* (/[^ ]*/)?((${RO_W})( |$)|${RO_I}|git +(-C +[^ ]+ +)?(${RO_G})( |$))`);

const MSG = 'git stash (every subcommand, list and show included) must not run in the project working tree from a specialist (A71). Use an evidence worktree: create it in its own call (git worktree add "$TMPDIR/<name>" HEAD), then run git -C "$TMPDIR/<name>" stash ... in a separate call with a literal path that exists (a variable, substitution, cd -, a missing directory, a cd inside a subshell or pipe, or a git stash behind a wrapper is read as the project)';

/** `set -- $x` with IFS=\003: empty fields stay, a trailing separator makes no field. @param {string} s */
function splitSep(s) {
  if (s === '') return [];
  const f = s.split('\x03');
  if (f[f.length - 1] === '') f.pop();
  return f;
}

/** P is a physical path (its folders in their on-disk case) and WTS are the registered worktrees: in the lower-case world (a folding volume) both sides are compared folded. @param {string} p @param {string[]} wts @param {import('../lib/context.mjs').HookContext} ctx */
function inWorktree(p, wts, ctx) {
  if (p === '') return false;
  const f = (/** @type {string} */ x) => (ctx.lower ? fold(x) : x).replace(/^\/private/, '');
  const rootN = f(ctx.root);
  for (const w of wts) {
    if (w === '') continue;
    const wn = f(w);
    if (wn === rootN) continue;
    if (`${f(p)}/`.startsWith(`${wn}/`)) return true;
  }
  return false;
}

const GIT_WRITERS = ['reset', 'clean', 'restore', 'switch', 'rebase', 'merge', 'cherry-pick', 'revert', 'am', 'apply', 'checkout', 'rm', 'mv', 'pull'];
const VALUE_OPTS = ['--namespace', '--config-env', '--super-prefix', '--git-dir', '--exec-path', '--attr-source', '--list-cmds', '--exec'];

/** @param {import('../lib/context.mjs').HookContext} ctx @param {string} cmd @param {import('../command-scan.mjs').ScanResult} scan */
export async function stashGuard(ctx, cmd, scan) {
  if (!ctx.ro) liveGitGuard(ctx, cmd, scan);
  const wts = await worktrees(ctx);
  let cd = ctx.cwd;
  let cdseen = false; let ok = 0; let rok = 0; let force = false;
  // C9a: the bodies of data here-documents (cat, tee, git commit -F -, agent.sh) are text, not commands: the text nets below read the command without them
  const text = withoutDataBodies(cmd);
  const pre = cmd.includes('stash') ? cmd.slice(0, cmd.lastIndexOf('stash')) : cmd;
  const nl = pre.split('\n').map((l) => l.replace(/&&/g, '').replace(/[0-9]*>&[0-9-]*/g, '').replace(/&>/g, '')).join('\n');
  const nonlin = /[(|&{`]/.test(nl);
  // A274: the expression `(^|[^A-Za-z0-9_.-])(env|sudo|doas)[${S}]+([^;&|]*[${S}])?(-[A-Za-z]*[CD]|--chdir|--chdir=)` per line, as a linear scan
  if (cmd.split('\n').some((l) => envChdirOpt(l, true))) cd = '';
  for (const rec of scan.records) {
    if (rec.kind !== 'C') continue;
    const { cw, rest } = cParts(rec);
    switch (cw) {
      case 'cd': {
        cdseen = true;
        const a = splitSep(rest);
        while (a.length > 0 && ['-P', '-L', '-e', '-@', '--'].includes(/** @type {string} */ (a[0]))) a.shift();
        cd = a.length === 0 ? '' : stashPath(ctx, /** @type {string} */ (a[0]), cd);
        break;
      }
      case 'pushd': case 'popd': cdseen = true; cd = ''; break;
      case 'find': {
        // a read role's `find -delete` or `find -exec <writer>` starts in an evidence worktree or is refused (A143)
        if (!ctx.ro) break;
        if (!grepq(RO_FIND_WRITER, rest.replace(/\x03/g, ' '))) break;
        let fd = cd;
        const f1 = rest.split('\x03')[0] ?? '';
        if (!(f1.startsWith('-') || f1 === '(' || f1 === '!' || f1 === '')) fd = stashPath(ctx, f1, cd);
        if (!inWorktree(fd, wts, ctx)) deny(`find with -delete or -exec of a command that writes starts outside an evidence worktree (or its start directory cannot be read from the command text)${roTail(ctx)}`);
        break;
      }
      case 'env': if (rest.startsWith('GIT_WORK_TREE=') || rest.startsWith('GIT_DIR=')) { cd = ''; force = true; } break;
      case 'git': {
        let dir = cd;
        if (cdseen && nonlin) dir = '';
        const a = splitSep(rest);
        let hit = false; let wtopt = force; let sub = 'stash';
        for (let i = 0; i < a.length; i++) {
          const w = /** @type {string} */ (a[i]);
          if (w === '-C') { if (a.length - i < 2) break; i++; dir = stashPath(ctx, /** @type {string} */ (a[i]), dir); continue; }
          if (w === '--work-tree') { if (a.length - i < 2) break; i++; wtopt = true; continue; }
          if (w.startsWith('--work-tree=')) { wtopt = true; continue; }
          if (w === '-c') {
            if (a.length - i < 2) break;
            i++;
            if (/^[Cc][Oo][Rr][Ee]\.[Ww][Oo][Rr][Kk][Tt][Rr][Ee][Ee]=/.test(/** @type {string} */ (a[i]))) wtopt = true;
            continue;
          }
          if (VALUE_OPTS.includes(w)) { if (a.length - i < 2) break; i++; continue; }
          if (w.startsWith('-')) continue;
          if (w === 'stash') { hit = true; sub = 'stash'; break; }
          if (GIT_WRITERS.includes(w)) {
            // a read role changes no file of the project tree with git either (A143)
            if (ctx.ro) { hit = true; sub = w; }
            break;
          }
          // a first word that is not a plausible subcommand name (a value of an option this list does not know) followed by the word stash is read as a stash
          if (/[^a-z-]/.test(w)) { for (const x of a.slice(i + 1)) if (x === 'stash') hit = true; }
          break;
        }
        if (!hit) break;
        // --work-tree, core.worktree and GIT_WORK_TREE move the target away from what -C or cd says: the project
        if (wtopt) dir = '';
        if (!inWorktree(dir, wts, ctx)) {
          if (sub === 'stash') deny(`${MSG}${roTail(ctx)}`);
          deny(`git ${sub} changes the project working tree; its directory is not a registered evidence worktree (or cannot be read from the command text: a variable, substitution, cd -, a missing directory, a cd inside a subshell or pipe)${roTail(ctx)}`);
        }
        if (sub === 'stash') ok++; else rok++;
        break;
      }
      default: break;
    }
  }
  // `xargs <writer>` takes its files from stdin, so the directory the command ends in must be an evidence worktree.
  if (ctx.ro && RO_XARGS_WRITER.test(text.replace(/[\n\t]/g, ' '))) {
    if (!inWorktree(cd, wts, ctx)) deny(`xargs of a command that writes runs outside an evidence worktree (or the directory cannot be read from the command text)${roTail(ctx)}`);
  }
  // Safety net on the text: every `git ... stash` in command position that the records above did not resolve to an evidence worktree is refused
  if (stashNetCount(text) > ok) deny(`${MSG}${roTail(ctx)}`);
  // The same net for a read role's other tree-changing subcommands (wrappers such as find -exec hide them from the records).
  if (ctx.ro) {
    const re = new RegExp(`(^|[^A-Za-z0-9_.-])git[${S}]+(-C[${S}]+[^${S}]+[${S}]+)?(reset|clean|restore|switch|rebase|merge|cherry-pick|revert|am|apply|checkout|rm|mv|pull)([${S}]|$)`, 'g');
    let rn = 0;
    for (const l of text.split('\n')) rn += l.match(re)?.length ?? 0;
    if (rn > rok) deny(`git changes the project working tree, or a wrapper hides which directory it runs in; use git -C <evidence worktree> or cd there with a literal path${roTail(ctx)}`);
  }
}

/** A439: the git subcommands that change a working tree (checkout only with `--`), refused to a specialist in the project's live tree. */
const LIVE_GIT = ['reset', 'clean', 'restore', 'switch', 'rebase', 'merge', 'cherry-pick', 'revert', 'am', 'apply', 'checkout'];
/** A439: a -C value that names the working directory or the project through a variable: read as the project. */
const PWDISH = /^(\$PWD|\$\{PWD\}|\$\(pwd\)|`pwd`|\$CLAUDE_PROJECT_DIR|\$\{CLAUDE_PROJECT_DIR\})(\/|$)/;
export const LIVE_GIT_MSG = 'git must not change the live working tree from a specialist (stash, reset, clean, restore, checkout --, switch, apply, ...): the project root, a folder inside it and an ancestor of it are the live tree, also through git -C or --work-tree; run mutation evidence in a separate worktree (git worktree add, then git -C <worktree> ...) and leave the tree as you found it. The one git writer allowed in the project is the replay of a recorded mutation diff in the mutation copy, exactly: git -C .agents/runs/<ID>/scratch/mutant-copy apply [-R] ../../reviews/test-trust/tests/mutants/<name>.diff';
const LIVE_NET = new RegExp(`(^|[^A-Za-z0-9_.-])git([${S}]+(-C|-c|--git-dir|--work-tree|--namespace|--exec-path|--config-env|--super-prefix|--attr-source)[${S}]+[^${S}]+|[${S}]+--?[A-Za-z][^${S}]*)*[${S}]+(reset|clean|restore|switch|rebase|merge|cherry-pick|revert|am|apply|checkout[${S}]+(--|[^${S}-][^${S}]*[${S}]+--))([${S}]|$)`, 'g');

/**
 * A439 (review of A438): a specialist's git writer (LIVE_GIT) is judged by the folder it acts on, not by the spelling `git -C`: the shell's folder moved by a literal `cd`,
 * then `-C` (each resolved against the last) and `--work-tree`. Refused when that folder is the project root, the main tree or the run's worktree, a folder inside one of
 * them or an ancestor of one, or cannot be read from the text (an unresolvable cd, `$PWD`, core.worktree, GIT_WORK_TREE). Allowed: a folder outside them (an evidence
 * worktree, a clone), a literal -C folder that does not exist (git cannot run there), a -C value behind another variable (`git -C $W`, A132: a trap for honest mistakes, not a
 * boundary), and inside the project exactly `git -C <root>/.agents/runs/<ID>/scratch/mutant-copy apply [-R] <diff>` whose one diff resolves, from the copy, to a `.diff` file directly
 * in `<root>/.agents/runs/<ID>/reviews/test-trust/tests/mutants/` (no other option: `--directory`, `--index` and a second patch are refused). A text net counts the git writers in
 * command position (with any global options) and refuses when the records did not judge as many (a wrapper or a shell string hides one).
 * @param {import('../lib/context.mjs').HookContext} ctx @param {string} cmd @param {import('../command-scan.mjs').ScanResult} scan
 */
export function liveGitGuard(ctx, cmd, scan) {
  // the comparison key of a folder: physical (a Windows 8.3 short name expanded, as ctx.root is), forward slashes, case folded unless the volume is proven to keep case
  // (a refusal folds in doubt, fscase.mjs) or on Windows; the working directory the runtime hands over is not physical, so it is keyed the same way
  const ci = insensitiveAt(ctx.root);
  const key = (/** @type {string} */ x) => folderKey(physDir(x) || x, ci);
  const roots = [...new Set([ctx.root, ctx.mainRoot, ctx.sroot].filter((r) => r !== '').map(key))];
  const text = withoutDataBodies(cmd);
  const nl = text.split('\n').map((l) => l.replace(/&&/g, '').replace(/[0-9]*>&[0-9-]*/g, '').replace(/&>/g, '')).join('\n');
  const nonlin = /[(|&{`]/.test(nl);
  // a GIT_WORK_TREE or GIT_DIR assignment or export anywhere in the text moves every git command of it to a folder this hook does not read: the project
  let cd = physDir(ctx.cwd) || ctx.cwd; let cdseen = false; let force = /(^|[^A-Za-z0-9_])GIT_(WORK_TREE|DIR)=|(^|[^A-Za-z0-9_])export[ \t]+[^;&|\n]*\bGIT_(WORK_TREE|DIR)\b/.test(cmd); let ok = 0;
  if (cmd.split('\n').some((l) => envChdirOpt(l, true))) cd = '';
  for (const rec of scan.records) {
    if (rec.kind !== 'C') continue;
    const { cw, rest } = cParts(rec);
    if (cw === 'cd') {
      cdseen = true;
      const a = splitSep(rest);
      while (a.length > 0 && ['-P', '-L', '-e', '-@', '--'].includes(/** @type {string} */ (a[0]))) a.shift();
      cd = a.length === 0 ? '' : stashPath(ctx, /** @type {string} */ (a[0]), cd);
      continue;
    }
    if (cw === 'pushd' || cw === 'popd') { cdseen = true; cd = ''; continue; }
    if (cw === 'env') { if (rest.startsWith('GIT_WORK_TREE=') || rest.startsWith('GIT_DIR=')) force = true; continue; }
    if (cw !== 'git') continue;
    const a = splitSep(rest);
    /** @type {string} 'unknown' (the project), 'free' (a folder git cannot be in, or one this hook does not read) or a physical path */
    let dir = cdseen && nonlin ? 'unknown' : (cd === '' ? 'unknown' : cd);
    if (force) dir = 'unknown';
    /** @param {string} v */
    const move = (v) => {
      // a substitution (`$(...)`, a backtick) is read as the project: `git -C $(git rev-parse --show-toplevel)` is the project root; a plain variable (`$W`, A132) stays free
      if (/\$\(|`/.test(v)) { dir = 'unknown'; return; }
      if (/[$`]/.test(v) && !/^(\$TMPDIR|\$\{TMPDIR\}|\$HOME|\$\{HOME\})\//.test(v)) { dir = PWDISH.test(v) ? 'unknown' : 'free'; return; }
      if (dir === 'free' && !isAbsolute(v) && !v.startsWith('$')) return;
      const base = dir === 'unknown' || dir === 'free' ? '' : dir;
      if (!isAbsolute(v) && !v.startsWith('$') && !v.startsWith('~') && base === '') { dir = 'unknown'; return; }
      const r = stashPath(ctx, v, base);
      dir = r === '' ? 'free' : r;   // a literal folder that does not exist: git cannot change into it
    };
    let i = 0; let sub = '';
    for (; i < a.length; i++) {
      const w = /** @type {string} */ (a[i]);
      if (w === '-C' || w === '--work-tree') { if (i + 1 >= a.length) break; move(/** @type {string} */ (a[++i])); continue; }
      if (w.startsWith('--work-tree=')) { move(w.slice(12)); continue; }
      if (w === '-c') { if (i + 1 >= a.length) break; i++; if (/^core\.worktree=/i.test(/** @type {string} */ (a[i]))) dir = 'unknown'; continue; }
      if (VALUE_OPTS.includes(w)) { i++; continue; }
      if (w.startsWith('-')) continue;
      sub = w; break;
    }
    const args = a.slice(i + 1);
    if (force) dir = 'unknown';   // GIT_WORK_TREE / GIT_DIR outrank -C
    if (!LIVE_GIT.includes(sub) || (sub === 'checkout' && !args.includes('--'))) continue;
    // `git apply --directory` / `--unsafe-paths` writes where the patch says, not in the folder git runs in: refused wherever it runs (the replay takes neither)
    if (sub === 'apply' && args.some((x) => /^--(directory|unsafe-paths)(=|$)/.test(x))) deny(LIVE_GIT_MSG);
    if (dir === 'free' || (dir !== 'unknown' && !liveFolder(key(dir), roots))) { ok++; continue; }
    if (dir !== 'unknown' && sub === 'apply') {
      // the diff made physical the same way as the folder (physicalPath), resolved from the physical folder git runs in
      const d0 = dir;
      if (replayOk(key(dir), args.map((x) => physicalPath(x, d0)), roots, ci)) { ok++; continue; }
    }
    deny(LIVE_GIT_MSG);
  }
  if (liveNetCount(text) > ok) deny(LIVE_GIT_MSG);
}

/** The words that may stand before a command word and still let it run (assignments aside): wrappers, keywords and their option or number arguments. */
const RUN_PREFIX = /^(env|command|exec|nohup|time|sudo|doas|xargs|nice|ionice|timeout|setsid|stdbuf|then|do|else|elif|if|while|until|!|\{|-\S*|[0-9][0-9.]*[smhd]?)$/;
/** A shell that runs its quoted program text (`sh -c "..."`, `eval "..."`): the text before the quote ends with it. */
const SHELL_TEXT = /(^|[^A-Za-z0-9_.-])((sh|bash|zsh|dash|ksh|mksh)([ \t]+-[A-Za-z]+)*[ \t]+-[A-Za-z]*c[A-Za-z]*|eval)[ \t]+$/;

/**
 * A439 round 2: how many git writers (LIVE_NET) stand where a shell can run them. Quoted text is data (a search pattern, a test name, a commit message, `--grep=`) and is blanked,
 * except the program text of `sh -c` / `eval`, which is read as commands; a substitution becomes one word; a match counts only when the words before it in its command are
 * assignments, wrappers or keywords (RUN_PREFIX), so `echo git reset --hard` and `rg "git apply -R"` are not counted. Escaped quotes and here-strings are not modelled.
 * @param {string} text
 */
export function liveNetCount(text) {
  let t = '';
  for (let i = 0; i < text.length;) {
    const c = /** @type {string} */ (text[i]);
    if (c === "'" || c === '"') {
      const j = text.indexOf(c, i + 1);
      if (j < 0) { t += text.slice(i); break; }
      t += SHELL_TEXT.test(t) ? `; ${text.slice(i + 1, j)} ;` : `${c}q${c}`;
      i = j + 1; continue;
    }
    t += c; i++;
  }
  t = t.replace(/\$\([^()]*\)|`[^`]*`/g, '$SUBST');
  let n = 0;
  for (const m of t.matchAll(LIVE_NET)) {
    const at = (m.index ?? 0) + (m[1] ?? '').length;
    let k = at - 1;
    while (k >= 0 && !';&|(\n`'.includes(/** @type {string} */ (t[k]))) k--;
    const before = t.slice(k + 1, at).trim().split(/[ \t]+/).filter((w) => w !== '' && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
    if (before.every((w) => RUN_PREFIX.test(w))) n++;
  }
  return n;
}

/**
 * A439: the comparison key of a folder path P: forward slashes, no `\\?\` prefix or trailing separator, folded when CI. Pure: the caller makes P physical (physDir).
 * @param {string} p @param {boolean} ci
 */
export function folderKey(p, ci) { return fold(p.replace(/\\/g, '/').replace(/^\/\/\?\//, '').replace(/\/+$/, ''), ci); }

/** A439: is the folder D (a key) the live tree: a root R (a key), a folder inside it or an ancestor of it? Pure. @param {string} d @param {string[]} roots */
export function liveFolder(d, roots) { return roots.some((r) => d === r || d.startsWith(`${r}/`) || r.startsWith(`${d}/`)); }

/** A439: a word git takes as a path that the hook cannot place: a variable, a substitution, a glob, or a leading `~` (an 8.3 name such as RUNNER~1 has a `~` inside and is a plain path). @param {string} x */
const unplaced = (x) => /[$`*?[]/.test(x) || x.startsWith('~');

/**
 * A439: the physical spelling of the path X (resolved from BASE with the path module PM): the deepest folder of it that exists made physical by PD (physDir: realpath native, which
 * expands a Windows 8.3 name such as RUNNER~1), the rest appended with `/`. An option or a word the hook cannot place is returned as given. PM and PD are seams for the tests.
 * @param {string} x @param {string} base @param {typeof path} [pm] @param {(p: string) => string} [pd]
 */
export function physicalPath(x, base, pm = path, pd = physDir) {
  if (x.startsWith('-') || unplaced(x)) return x;
  const abs = pm.resolve(base, x);
  let cur = pm.dirname(abs); const tail = [pm.basename(abs)];
  while (pd(cur) === '' && pm.dirname(cur) !== cur) { tail.unshift(pm.basename(cur)); cur = pm.dirname(cur); }
  const p = pd(cur);
  return p ? [p, ...tail].join('/') : abs;
}

/**
 * A439: is `git -C DIR apply ARGS` the replay of a recorded mutation diff in a run's mutation copy (see liveGitGuard)? DIR and ROOTS are keys (folderKey); the one diff is
 * resolved from DIR with the path module PM (win32 on Windows: a drive letter, backslashes) and keyed the same way. Pure, so the Windows semantics are tested on every host.
 * @param {string} dir @param {string[]} args @param {string[]} roots @param {boolean} ci @param {typeof path} [pm]
 */
export function replayOk(dir, args, roots, ci, pm = path) {
  const rest = args[0] === '-R' ? args.slice(1) : args;
  if (rest.length !== 1) return false;
  const p = /** @type {string} */ (rest[0]);
  if (p.startsWith('-') || unplaced(p)) return false;
  for (const r of roots) {
    const pre = `${r}/.agents/runs/`;
    if (!dir.startsWith(pre)) continue;
    const m = /^([A-Za-z0-9._-]+)\/scratch\/mutant-copy$/.exec(dir.slice(pre.length));
    if (!m) continue;
    const want = `${pre}${m[1]}/reviews/test-trust/tests/mutants/`;
    const got = folderKey(pm.resolve(dir, p), ci);
    if (got.startsWith(want) && !got.slice(want.length).includes('/') && got.endsWith('.diff')) return true;
  }
  return false;
}

const VOPT = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--exec-path', '--config-env', '--attr-source', '--list-cmds', '--exec'];
const PRINTERS = /^(echo|printf|grep|egrep|fgrep|rg|ag|ack|cat|less|more|man|sed|awk|head|tail|wc|tr|cut|sort|uniq|jq|diff|ls|test|type|which|true)$/;
/** @param {string | undefined} c a character of `[^ \t;&|"'`]` */
const NOSEP = (c) => c !== undefined && !' \t;&|"\'`'.includes(c);

/** The possible ends of one `val` at p: ("..."|'...'|$(...)|`...`|[^ \t;&|"'`]+). @param {string} s @param {number} p @returns {number[]} */
function valEnds(s, p) {
  /** @type {number[]} */ const out = [];
  const c = s[p];
  if (c === '"' || c === "'" || c === '`') { const j = s.indexOf(c, p + 1); if (j >= 0) out.push(j + 1); }
  if (c === '$' && s[p + 1] === '(') { const j = s.indexOf(')', p + 2); if (j >= 0) out.push(j + 1); }
  let e = p;
  while (e < s.length && NOSEP(s[e])) e++;
  if (e > p) out.push(e);
  return out;
}

/** The longest end of `([ \t]+(opt|-[^ \t;&|]+))*[ \t]+(stash([ \t;&|)$`{}]|$)|[$`])` starting right after the word git; -1 when none. @param {string} s @param {number} p0 */
function longestAfterGit(s, p0) {
  let best = -1;
  /** @param {number} p */
  const go = (p) => {
    let q = p;
    while (q < s.length && (s[q] === ' ' || s[q] === '\t')) q++;
    if (q === p) return;
    if (s.startsWith('stash', q)) {
      const c = s[q + 5];
      if (c === undefined) best = Math.max(best, q + 5);
      else if (' \t;&|)$`{}'.includes(c)) best = Math.max(best, q + 6);
    }
    if (s[q] === '$' || s[q] === '`') best = Math.max(best, q + 1);
    for (const o of VOPT) {
      if (!s.startsWith(o, q)) continue;
      let r = q + o.length;
      const w = r;
      while (r < s.length && (s[r] === ' ' || s[r] === '\t')) r++;
      if (r === w) continue;
      for (const e of valEnds(s, r)) go(e);
    }
    if (s[q] === '-') {
      let e = q + 1;
      while (e < s.length && !' \t;&|'.includes(/** @type {string} */ (s[e]))) e++;
      if (e > q + 1) go(e);
    }
  };
  go(p0);
  return best;
}

/** `stash_net_count`. @param {string} text */
export function stashNetCount(text) {
  let n = 0;
  let s = text;
  let off = 0;
  for (;;) {
    // the leftmost match of (^|[^A-Za-z0-9_.-])git ..., the longest from there
    let st = -1; let ln = 0;
    for (let g = 0; g + 3 <= s.length; g++) {
      if (!s.startsWith('git', g)) continue;
      if (g > 0 && /[A-Za-z0-9_.-]/.test(/** @type {string} */ (s[g - 1]))) continue;
      const e = longestAfterGit(s, g + 3);
      if (e < 0) continue;
      st = g === 0 ? 0 : g - 1; ln = e - st;
      break;
    }
    if (st < 0) break;
    const gs = s[st] === 'g' ? st : st + 1;
    const before = text.slice(0, off + gs);
    let k = -1;
    for (let i = before.length - 1; i >= 0; i--) { const c = before[i]; if (c === ';' || c === '&' || c === '|' || c === '(' || c === '{' || c === '\n' || c === '`') { k = i; break; } }
    let t = before.slice(k + 1);
    for (;;) { const m = /^[ \t]*[A-Za-z_][A-Za-z0-9_]*=[^ \t]*[ \t]+/.exec(t); if (!m) break; t = t.slice(m[0].length); }
    t = t.replace(/^[ \t]+/, '');
    const wd = t.split(/[ \t]+/);
    // `git -C $W status`: the `$` the pattern stopped at is the VALUE of a value-taking option, not a subcommand
    const m = s.slice(st, st + ln);
    let skip = false;
    if (new RegExp(`(^|[ \\t])(${VOPT.join('|')})[ \\t]+[$\`]$`).test(m)) {
      const mt = m.split(/[ \t]+/);
      const nt = mt.length;
      if (nt < 3 || !VOPT.includes(/** @type {string} */ (mt[nt - 3]))) {
        let rest = s.slice(st + ln);
        const lc = m[m.length - 1];
        if (lc === '`') { const j = rest.indexOf('`'); rest = j >= 0 ? rest.slice(j + 1) : ''; } else if (rest[0] === '(') { const j = rest.indexOf(')'); rest = j >= 0 ? rest.slice(j + 1) : ''; } else if (rest[0] === '{') { const j = rest.indexOf('}'); rest = j >= 0 ? rest.slice(j + 1) : ''; } else { let e = 0; while (e < rest.length && NOSEP(rest[e])) e++; rest = rest.slice(e); }
        if (/^[ \t]+[A-Za-z][A-Za-z0-9_-]*([ \t;&|)\n]|$)/.test(rest)) skip = true;
      }
    }
    if (!skip && !PRINTERS.test(wd[0] ?? '')) n++;
    off += st + ln;
    s = text.slice(off);
  }
  return n;
}

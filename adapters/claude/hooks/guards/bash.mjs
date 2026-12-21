// @ts-check
// The PreToolUse guard for a shell command (proofline-hook.sh, the `[ -n "$cmd" ]` branch of the pretool event). Every rule that inspects a Bash
// command text lives here or in the modules it calls, in the shell hook's order, with its texts and verdicts:
//   not installed        the merge guard and the kill guard only (A136, A156)
//   always               the dispatch marker (A171), probe switches (A102); in a run: the tripwires (ADR 0001 5.3 and 7)
//   specialists          git on the live tree, strays under /tmp, git stash (A111), the agent.sh forms per role, shell writes by role (A143)
//   everyone             sed -i backup suffix (S), git hook bypass (B), the report-turn marker (A169), merge (A136), kill (A156/A161), database (A50)
//   no run, the lead     nr_bash_guard (A169), scratch (D10), /tmp (A52)
// `bashGuard(input, ctx)` returns null (allow) or { decision: 'deny', reason }; the router renders it.
import { accessSync, constants, readFileSync } from 'node:fs';
import { delimiter } from 'node:path';
import { canon, cmdSubst, isWin, safe, winSpell } from '../lib/text.mjs';
import { isFile, mkdirp, put } from '../lib/fsx.mjs';
import { Deny, deny, foldCommands, foldCtx, foldWorld, grepq, scanFor, SP } from './kit.mjs';
import { alwaysProtected, controlRecord, erasable, nrPathOk, relpath, roOperand, roTail, targetOk } from './paths.mjs';
import { dbGuardCmd } from './db.mjs';
import { killGuard } from './kill.mjs';
import { gitConfigGuard } from './gitconfig.mjs';
import { dataBodyRanges, readonlyGit, SUBST_CW, withoutDataBodies } from './readonly-git.mjs';
import { scanCommand } from '../command-scan.mjs';
import { mergeGuard } from './merge.mjs';
import { stashGuard } from './stash.mjs';
import { leadTmpCheck, scratchDir, scratchGuard, strayTmpPath, tmpIsScratchRoot } from './scratch.mjs';
import { rewriteAnsiC, safeRoleActions } from './rolewrites.mjs';
import { NODE_OPTIONS_PRELOAD, PROOFLINE_ASSIGN, twCoreNode, twNodeOperand } from './tripwires.mjs';

/** @param {unknown} input @param {import('../lib/context.mjs').HookContext} ctx @returns {Promise<{ decision: 'deny', reason: string } | null>} */
export async function bashGuard(input, ctx) {
  const cmd = ctx.get('tool_input.command', 'tool_input.cmd');
  try {
    await check(ctx, cmd);
    return null;
  } catch (e) {
    if (e instanceof Deny) return { decision: 'deny', reason: e.reason };
    throw e;
  }
}

/** The text with quotes, backslashes and variable references removed, line by line (the sed of the shell hook). @param {string} cmd */
export function normalForm(cmd) {
  if (!/["'\\$]/.test(cmd)) return cmd;
  return cmd.split('\n').map((l) => dropBraceVars(l.replace(/["'\\]/g, '')).replace(/\$[A-Za-z_][A-Za-z0-9_]*/g, '')).join('\n');
}

/**
 * `l.replace(/\$\{[^}]*\}/g, '')` in linear time (A274): the expression scanned to the end of the line from every unclosed `${` (44 s for 110000 of them).
 * After the first `${` with no `}` behind it, no later one has one either.
 * @param {string} l @param {{ steps: number }} [probe] counts the searches made (for the test of the linear bound)
 */
export function dropBraceVars(l, probe) {
  let out = '';
  let i = 0;
  for (;;) {
    const a = l.indexOf('${', i);
    if (a < 0) break;
    const b = l.indexOf('}', a + 2);
    if (probe) probe.steps++;
    if (b < 0) break;
    out += l.slice(i, a);
    i = b + 1;
  }
  return out + l.slice(i);
}

/** `command -v rtk` @param {NodeJS.ProcessEnv} env */
function rtkOnPath(env) {
  for (const d of (env.PATH ?? '').split(delimiter)) {
    if (d === '' || !d.startsWith('/')) continue;
    try { accessSync(`${d}/rtk`, constants.X_OK); if (isFile(`${d}/rtk`)) return true; } catch { /* next */ }
  }
  return false;
}

/** `grep -qs WORD FILE` @param {string} file @param {string} word */
function grepFile(file, word) {
  try { return readFileSync(file).toString('latin1').includes(word); } catch { return false; }
}

const EV_RE = new RegExp(`agent[.]sh${SP}+(build-record|verify-[a-z-]+)|(^|[;&|(]|${SP})((npm|pnpm|yarn|bun)${SP}+(run${SP}+)?(test|build|lint)|pytest|go${SP}+(test|build|vet)|cargo${SP}+(test|build|clippy)|dotnet${SP}+(test|build)|mvn|gradle|jest|vitest|make${SP}+(test|build|check)|node${SP}+--test|sh${SP}+tests/)(${SP}|$)`);
const GIT_DIFF_RE = new RegExp(`(^|[;&|(]|${SP})git${SP}+(-C${SP}+[^ \\t\\n\\v\\f\\r]+${SP}+)?(diff|show)(${SP}|$)`);
/** A371: words that run another command (wrappers, runners, shells); `proofline upgrade` after one of them, or alone, is the user's command. */
const UP_WRAP = new Set(['env', 'sudo', 'doas', 'command', 'exec', 'nohup', 'time', 'nice', 'ionice', 'timeout', 'setsid', 'stdbuf', 'xargs', 'npx', 'pnpx', 'bunx', 'pnpm', 'npm', 'yarn', 'dlx', 'exec', 'node', 'nodejs', 'bash', 'sh', 'zsh', 'dash', 'ksh']);
/**
 * A371: does a command text run `proofline upgrade` (also --check and --rollback)? The text is read with quotes, backslashes and `$(` removed, cut into simple commands at `; & | ( ) { }` and newlines, each into words.
 * A segment qualifies when its first word (after bare VAR=x assignments) is `proofline` (or `proofline.mjs`, with any path) or a wrapper (env, sudo, timeout, nice, nohup, xargs, npx, pnpm dlx, node, sh -c, bash -lc ...)
 * followed, anywhere, by `proofline`, and the next word that is not an option (or an option's value) is `upgrade`. A tripwire: variables, aliases, base64 piped to a shell and other obfuscation are not closed;
 * the boundary is the user's own terminal. @param {string} text
 */
function runsUpgrade(text) {
  const bn = (/** @type {string} */ x) => x.slice(x.lastIndexOf('/') + 1);
  const isPl = (/** @type {string} */ x) => /^proofline(\.mjs)?$/.test(bn(x));
  for (const seg of text.replace(/\$\(/g, ' ').replace(/['"\\]/g, '').split(/[;&|\n(){}`]/)) {
    const w = seg.split(/[ \t]+/).filter((x) => x !== '');
    let i = 0;
    while (i < w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i])) i++;
    if (i >= w.length) continue;
    let j = i;
    if (!isPl(w[i])) {
      if (!UP_WRAP.has(bn(w[i]))) continue;
      j = w.findIndex((x, k) => k > i && isPl(x));
      if (j < 0) continue;
    }
    for (let k = j + 1; k < w.length && k <= j + 9; k++) {
      if (w[k] === 'upgrade') return true;
      if (w[k].startsWith('-') || w[k - 1].startsWith('-')) continue;
      break;
    }
  }
  return false;
}
/** A376: the config keys an agent session may set with `proofline config <key> <value>`; equal to AGENT_KEYS of the core's configcmd.mjs (a test keeps them in step). */
export const AGENT_CONFIG_KEYS = Object.freeze(['output_cap_bytes', 'tasks.status_block_seconds', 'timeouts.warn_percent']);
const PL_WORD = /(^|[^A-Za-z0-9_.-])proofline(\.mjs)?([^A-Za-z0-9_./-]|$)/i;
const CONFIG_WORD = /(^|[^A-Za-z0-9_./-])config([^A-Za-z0-9_./-]|$)/i;
/** A376 round 2: programs that give a command a terminal (they defeat the CLI's terminal check); with `env -i` / `env -` (which clear the agent markers) a command that names either word is refused */
const PTY_WRAPPERS = Object.freeze(['script', 'unbuffer', 'expect', 'socat', 'pty', 'openpty', 'forkpty', 'zpty', 'node-pty', 'ptyprocess', 'pexpect', 'tmux', 'screen']);
const PTY_WORD = new RegExp(`(^|[^A-Za-z0-9_-])(${PTY_WRAPPERS.map((w) => w.replace(/-/g, '\\-')).join('|')})([^A-Za-z0-9_-]|$)`, 'i');
const ENV_CLEAR = /(^|[^A-Za-z0-9_.-])env(\s+\S+)*?\s+(-[A-Za-z]*i[A-Za-z]*|--ignore-environment|-)(\s|$)/;
/**
 * A376 round 2: the words a shell word holding a brace group becomes (`{a,b}x` -> `ax bx`), at most 256. Only what the shell expands is expanded: a group with a top-level comma,
 * and a sequence (`{a..z}`, which leaves `*`: fail closed); `{}`, `{x}` and an unmatched brace stay literal, as in the shell (CI round: `xargs node {}` is no pattern). More results
 * than the bound leave `*` for every brace and comma. @param {string} w @returns {string[]}
 */
function braceWords(w) {
  /** @param {string} s @returns {{ open: number, close: number, commas: number[], seq: boolean } | null} the first group the shell would expand */
  const group = (s) => {
    for (let o = s.indexOf('{'); o >= 0; o = s.indexOf('{', o + 1)) {
      let depth = 0; /** @type {number[]} */ const commas = [];
      for (let i = o; i < s.length; i++) {
        if (s[i] === '{') depth++;
        else if (s[i] === '}') { depth--; if (depth === 0) { const body = s.slice(o + 1, i); if (commas.length > 0 || /^[^{}]*\.\.[^{}]*$/.test(body)) return { open: o, close: i, commas, seq: commas.length === 0 }; break; } }
        else if (s[i] === ',' && depth === 1) commas.push(i);
      }
    }
    return null;
  };
  /** @type {string[]} */ let out = [w];
  for (let round = 0; round < 32; round++) {
    /** @type {string[]} */ const next = []; let changed = false;
    for (const s of out) {
      const g = group(s);
      if (g === null) { next.push(s); continue; }
      changed = true;
      const pre = s.slice(0, g.open); const post = s.slice(g.close + 1);
      if (g.seq) { next.push(`${pre}*${post}`); continue; }
      let from = g.open + 1;
      for (const c of [...g.commas, g.close]) { next.push(`${pre}${s.slice(from, c)}${post}`); from = c + 1; }
    }
    if (next.length > 256) return [w.replace(/[{},]/g, '*')];
    out = next;
    if (!changed) break;
  }
  return out;
}

/**
 * A376 round 3: every bracket expression of B as `?` (any one character), parsed as the shell parses it: after `[` and an optional `!` or `^`, a `]` is a member, not the end;
 * `[:class:]`, `[.x.]` and `[=x=]` inside are units. Returns null (fail closed: the word may be anything) when an expression is not terminated or holds a POSIX class, collating
 * symbol or equivalence class. A `[` that ends the word (the `[` command) is literal. @param {string} b @returns {string | null}
 */
function bracketsAsAny(b) {
  if (/^\[+$/.test(b)) return b;   // `[` and `[[`, the test commands
  let out = '';
  for (let i = 0; i < b.length; i++) {
    if (b[i] !== '[') { out += b[i]; continue; }
    if (i === b.length - 1) { out += '['; continue; }
    let j = i + 1;
    if (b[j] === '!' || b[j] === '^') j++;
    if (b[j] === ']') j++;
    let end = -1;
    for (; j < b.length; j++) {
      if (b[j] === '[' && (b[j + 1] === ':' || b[j + 1] === '.' || b[j + 1] === '=')) return null;
      if (b[j] === ']') { end = j; break; }
    }
    if (end < 0) return null;
    out += '?';
    i = end;
  }
  return out;
}

/**
 * A376 round 2: could the shell word W (one that holds a glob or brace character `* ? [ ] { }`) become `proofline` (the whole word or a path component; the CLI is `bin/proofline`,
 * there is no `proofline.mjs` to glob for) or `config` (the whole word) once the shell expands it? The pattern must be able to spell the whole word: its literal characters stay
 * literal, `*` is any run and `?` and a bracket class any one character (over-approximated, fail closed); an unmatched bracket or brace is literal, as in the shell. A pattern the
 * regular expression cannot be built from names both. `bare` says that the match came only from wildcards (no letter or digit in the part that matched), as in `ls *`.
 * @param {string} w @returns {Array<{ pl: boolean, cfg: boolean, bare: boolean, word: string }>} one entry per word the braces make
 */
function globNames(w) {
  if (!/[*?[\]{}]/.test(w)) return [];
  return braceWords(w).map((b) => {
    const g = bracketsAsAny(b);
    // an unterminated bracket expression or one with a POSIX class (`[[:alpha:]]`, `[[.r.]]`, `[[=r=]]`) may stand for any word: it names both. Like `*` it is a wildcard-only
    // match, so one such word that is the only evidence for both (a grep with one POSIX class) does not count; with any other word that names either, everything is refused
    if (g === null) return { pl: true, cfg: true, bare: true, word: b };
    /** @param {string} part */
    const rx = (part) => new RegExp(`^${part.replace(/[.+^$()|\\{}[\]]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
    const test = (/** @type {string} */ part, /** @type {string[]} */ names) => { try { const r = rx(part); return names.some((x) => r.test(x)); } catch { return true; } };
    const plParts = g.split('/').filter((p) => p !== '' && test(p, ['proofline']));
    const pl = plParts.length > 0 || test(g, ['proofline']);
    const cfgParts = g.split('/').filter((p) => p !== '' && test(p, ['config']));   // final review: a glob path whose last part can be config counts, as for proofline
    const cfg = cfgParts.length > 0 || test(g, ['config']);
    const bare = !/[A-Za-z0-9]/.test(plParts.join('') + cfgParts.join('') + (cfg && cfgParts.length === 0 ? g : ''));
    return { pl, cfg, bare, word: g };
  });
}
/** A386: command words that run a program text of their own (an interpreter, a shell, eval, source, xargs) or give a command a terminal: their arguments are not plain data */
const CFG_RUNNERS = new RegExp(`^(${['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'fish', 'csh', 'tcsh', 'node', 'nodejs', 'bun', 'deno', 'npx', 'python[0-9.]*', 'perl', 'ruby', 'php', 'lua', 'awk', 'gawk', 'mawk', 'osascript', 'pwsh', 'powershell', 'tclsh', 'eval', 'source', '\\.', 'exec', 'xargs', 'parallel', 'env', ...PTY_WRAPPERS].join('|')})$`, 'i');
/**
 * A386 (issue 370): the command only MENTIONS proofline and config, it cannot run `proofline config`: a commit message, a pull request title, an echo of one sentence, a report
 * body of a data here-document. Judged on the scanner's simple commands (quotes removed, `sh -c`, `$(...)` and backticks scanned as commands, here-document bodies of a data
 * sink not run). True only when the scanner saw every command literally (no X record), no command word runs a program text or gives a terminal (CFG_RUNNERS), no word or
 * argument could expand to either name (a glob or brace word), and no command has a word or argument that is `proofline` (any path, `.mjs`) while some word or argument of the
 * text is `config`. Anything else goes to the text verdict below, unchanged (fail closed). A tripwire for honest mistakes; the boundary is the CLI's terminal check (A376.1).
 * @param {string} cmd
 */
function configMentionOnly(cmd) {
  const scan = scanCommand(cmd);
  if (scan.records.some((r) => r.kind === 'X' || r.kind === 'B')) return false;
  if (SUBST_CW.test(cmd)) return false;
  const tokens = scan.commands.flatMap((c) => [c.word, ...c.args]);
  if (scan.commands.some((c) => CFG_RUNNERS.test(c.word.replace(/^.*\//, '')))) return false;
  // a glob or brace word, as the scanner returned it or as written (the scanner reads a leading `{` as a group): the strict verdict judges it
  if ([...tokens, ...cmd.split(/[\s;&|()<>`]+/)].some((t) => /[*?[\]{}]/.test(t) && globNames(t).some((g) => g.pl || g.cfg))) return false;
  if (scan.records.some((r) => r.kind === 'V' && r.value.startsWith('xargs'))) return false; // A412 review round 2: xargs runs a command with words read from stdin
  if (!scan.commands.every(mentionsAsData)) return false;
  const pl = tokens.some((t) => /^proofline(\.mjs)?$/i.test(unquoted(t).replace(/^.*\//, '')));
  const cf = tokens.some((t) => /^config$/i.test(unquoted(t)));
  return !(pl && cf);
}
/** A412 review round 2: a git grep that opens its hits in a "pager" (`-O<cmd>`, `--open-files-in-pager[=<cmd>]`, abbreviations from `--op`), which runs through a shell. @param {{ word: string, args: string[] }} c */
const gitGrepPager = (c) => c.word === 'git' && c.args.includes('grep') && c.args.some((a) => /^-[A-Za-z]*O/.test(a) || (a.length >= 4 && '--open-files-in-pager'.startsWith(a.split('=')[0])));
/** A412 review round 2: a token as configEvidence normalises it: quotes and backslashes inside it removed (`con""fig`, `con\fig`). @param {string} t */
const unquoted = (t) => t.replace(/['"\\]/g, '');
/**
 * A412 (review round 1): an argument that names both words is a mention only where the program reads it as data: an echo or printf argument, a git commit or tag message, a gh
 * title, body or notes, or the pattern of a grep or rg with allowlisted options only (READ_OPTS). Anywhere else it may be a program text the command runs
 * (`git grep -O'<cmd>'`, `git -c core.pager='<cmd>' log`), so the strict verdict judges it. @param {{ word: string, args: string[] }} c
 */
function mentionsAsData(c) {
  // review round 2: a git grep that opens its hits in a "pager" runs that text through a shell (`-O<cmd>`, `--open-files-in-pager[=<cmd>]` and its abbreviations from `--op`)
  if (gitGrepPager(c)) return false;
  const both = (/** @type {string} */ t) => PL_WORD.test(unquoted(t)) && CONFIG_WORD.test(unquoted(t));
  if (!c.args.some(both)) return true;
  if (c.word === 'echo' || c.word === 'printf') return true;
  const at = c.args.map((t, i) => (both(t) ? i : -1)).filter((i) => i >= 0);
  if (c.word === 'git') {
    let i = 0;
    while (c.args[i] === '-C') i += 2;
    return (c.args[i] === 'commit' || c.args[i] === 'tag') && at.every((k) => k > i && GIT_MSG.test(c.args[k - 1] ?? ''));
  }
  if (c.word === 'gh') return ['pr', 'issue', 'release'].includes(c.args[0] ?? '') && ['create', 'edit', 'comment', 'review'].includes(c.args[1] ?? '') && at.every((k) => k > 1 && GH_MSG.test(c.args[k - 1] ?? ''));
  if (Object.hasOwn(READ_OPTS, c.word) && ['grep', 'egrep', 'fgrep', 'rg'].includes(c.word) && onlyKnownOptions(c.args, READ_OPTS[c.word])) return true;
  return false;
}
/**
 * A412: the read-only tools and, per tool, the ALLOWLIST of options known to only read (review round 1: a denylist did not hold, `git grep -O<cmd>`, `rg --hostname-bin`,
 * `tree -o`, `file -C` run a program or write a file). `s`: short flags without a value; `v`: short options with a value, given as the next word or as attached digits only
 * (`-A3`, `-n5`); `l`: long options (or find's single-dash predicates), compared whole, `--name=value` by its name; `num`: `-<digits>` (head -5, git log -3). An option token
 * outside the set, an abbreviation (`--op`) included, makes the command not read-only. `echo` and `printf` are never read-only here (an echo of `proofline config <key> <value>`
 * fails closed, A376).
 * @type {Record<string, { s: string, v: string, l: string[], num?: boolean, any?: string }>}
 */
const READ_OPTS = {
  cat: { s: 'AbeEnstTuv', v: '', l: ['--number', '--number-nonblank', '--show-all', '--show-ends', '--show-tabs', '--squeeze-blank'] },
  ls: { s: 'aAlhRrtS1dFGiknpsuUcCmQT', v: '', l: ['--all', '--almost-all', '--human-readable', '--recursive', '--reverse', '--color', '--directory', '--classify'] },
  grep: { s: 'rRniIlLcwvxsqFEGPHhoZz', v: 'eABCm', l: ['--recursive', '--line-number', '--ignore-case', '--files-with-matches', '--files-without-match', '--count', '--word-regexp', '--line-regexp', '--invert-match', '--fixed-strings', '--extended-regexp', '--perl-regexp', '--include', '--exclude', '--exclude-dir', '--color', '--colour', '--regexp', '--context', '--after-context', '--before-context', '--max-count', '--with-filename', '--no-filename', '--only-matching', '--quiet', '--silent', '--no-messages'] },
  rg: { s: 'inlcwvxFHSsuULNo', v: 'eABCmgt', l: ['--line-number', '--ignore-case', '--files-with-matches', '--files-without-match', '--count', '--word-regexp', '--line-regexp', '--invert-match', '--fixed-strings', '--hidden', '--no-ignore', '--glob', '--type', '--context', '--after-context', '--before-context', '--max-count', '--smart-case', '--case-sensitive', '--files', '--no-heading', '--with-filename', '--no-filename', '--only-matching', '--color', '--regexp'] },
  head: { s: 'qv', v: 'nc', l: ['--lines', '--bytes', '--quiet', '--silent', '--verbose'], num: true },
  tail: { s: 'qvfFr', v: 'nc', l: ['--lines', '--bytes', '--quiet', '--silent', '--verbose', '--follow'], num: true },
  wc: { s: 'lwcmL', v: '', l: ['--lines', '--words', '--bytes', '--chars', '--max-line-length'] },
  stat: { s: 'Llsrx', v: 'fct', l: ['--dereference', '--format', '--printf', '--terse'] },
  diff: { s: 'uNraqbiwBsy', v: 'UC', l: ['--unified', '--recursive', '--brief', '--new-file', '--text', '--ignore-all-space', '--ignore-space-change', '--ignore-case', '--ignore-blank-lines', '--report-identical-files', '--side-by-side', '--color', '--context'] },
  cmp: { s: 'lsb', v: 'in', l: ['--verbose', '--silent', '--quiet', '--print-bytes'] },
  jq: { s: 'rcnsSejaC', v: '', l: ['--raw-output', '--compact-output', '--null-input', '--slurp', '--sort-keys', '--exit-status', '--join-output', '--ascii-output', '--color-output', '--monochrome-output', '--tab', '--arg', '--argjson'] },
  pwd: { s: 'LP', v: '', l: [] },
  find: { s: 'LHP', v: '', l: ['-name', '-iname', '-path', '-ipath', '-wholename', '-type', '-maxdepth', '-mindepth', '-print', '-print0', '-size', '-mtime', '-mmin', '-newer', '-empty', '-not', '-o', '-or', '-a', '-and', '-regex', '-iregex', '-prune', '-depth', '-perm', '-user', '-group', '-links'] },
  // A416: filters of a pipe; `any`: short options whose attached value may be any text (`cut -c1-360`, `cut -d,`, `sort -k2,2`): they select columns and run nothing
  cut: { s: 'sn', v: '', any: 'cfbd', l: ['--characters', '--fields', '--bytes', '--delimiter', '--only-delimited', '--complement'] },
  tr: { s: 'cCdst', v: '', l: ['--complement', '--delete', '--squeeze-repeats', '--truncate-set1'] },
  sort: { s: 'bdfghiMnRrsuVz', v: '', any: 'kt', l: ['--numeric-sort', '--reverse', '--unique', '--key', '--field-separator', '--human-numeric-sort', '--version-sort', '--ignore-case', '--stable'] },
};
READ_OPTS.egrep = READ_OPTS.grep; READ_OPTS.fgrep = READ_OPTS.grep;
const GIT_LOG_OPTS = { s: 'pswR', v: 'nU', l: ['--oneline', '--stat', '--shortstat', '--numstat', '--name-only', '--name-status', '--graph', '--decorate', '--all', '--format', '--pretty', '--since', '--until', '--after', '--before', '--author', '--grep', '--max-count', '--reverse', '--no-merges', '--merges', '--first-parent', '--patch', '--cached', '--staged', '--word-diff', '--color', '--no-color', '--abbrev-commit', '--date', '--follow', '--unified', '--no-patch', '--'], num: true };
/** git read verbs and their option allowlists (no `git grep`: its -O/--open-files-in-pager runs a command, review round 1) @type {Record<string, { s: string, v: string, l: string[], num?: boolean }>} */
const GIT_READ = {
  log: GIT_LOG_OPTS, show: GIT_LOG_OPTS, diff: GIT_LOG_OPTS, shortlog: { s: 'sne', v: '', l: ['--summary', '--numbered', '--email', '--'] },
  status: { s: 'sbu', v: '', l: ['--short', '--branch', '--porcelain', '--untracked-files', '--'] },
  blame: { s: 'wse', v: 'L', l: ['--'] }, 'ls-files': { s: 'omdcsz', v: '', l: ['--others', '--modified', '--deleted', '--cached', '--exclude-standard', '--'] },
  'rev-parse': { s: '', v: '', l: ['--show-toplevel', '--abbrev-ref', '--short', '--verify', '--git-dir', '--is-inside-work-tree', '--'] },
  describe: { s: '', v: '', l: ['--tags', '--always', '--abbrev'] }, 'cat-file': { s: 'ptse', v: '', l: [] },
};
const GIT_BRANCH_LIST = { s: 'alrv', v: '', l: ['--list', '--all', '--remotes', '--verbose', '--show-current', '--contains', '--merged', '--no-merged', '--sort', '--format', '--no-color'] };
const GH_READ = new Set(['view', 'list', 'status', 'diff', 'checks']);
const GH_NOUNS = new Set(['issue', 'pr', 'repo', 'run', 'release', 'workflow', 'label']); // built-in nouns only: a gh alias may run a shell
const GH_OPTS = { s: 'wcq', v: 'RLstSlABHq', l: ['--repo', '--json', '--jq', '--template', '--limit', '--state', '--search', '--label', '--author', '--assignee', '--base', '--head', '--web', '--comments', '--name-only', '--patch', '--color', '--branch', '--workflow', '--status', '--log', '--log-failed', '--required', '--watch'] };
/** A416 (issue 410 AC-4): `gh api` as a GET only: no -X/--method, -f/-F/--field/--raw-field or --input (each makes it a write), no option outside this list */
const GH_API_OPTS = { s: 'i', v: 'qH', l: ['--jq', '--header', '--include', '--paginate', '--slurp', '--silent', '--template', '--cache', '--hostname', '--verbose'] };
/** Whether every option token of ARGS is in SPEC (A412). @param {string[]} args @param {{ s: string, v: string, l: string[], num?: boolean, any?: string }} spec */
function onlyKnownOptions(args, spec) {
  return args.every((a) => {
    if (!a.startsWith('-') || a === '-') return true;
    if (spec.num && /^-[0-9]+$/.test(a)) return true;
    if (spec.l.includes(a.split('=')[0])) return true;
    if (a.startsWith('--')) return false;
    for (let i = 1; i < a.length; i++) {
      const ch = /** @type {string} */ (a[i]);
      if (spec.any?.includes(ch)) return true; // A416: the rest of the word is this option's value
      if (spec.v.includes(ch)) return /^[0-9]*$/.test(a.slice(i + 1)); // a value attached only as digits; any other text could be read as more flags
      if (!spec.s.includes(ch)) return false;
    }
    return true;
  });
}
/**
 * A412: one simple command only reads: a tool of READ_OPTS, git with a read verb of GIT_READ after `-C <dir>`, `--no-pager`, gh with `<noun> view|list|status|diff|checks`, or
 * (A416) `gh api` as a GET; each with allowlisted options only. @param {{ word: string, args: string[] }} c
 */
function readsOnly(c) {
  if (c.word === 'git') {
    let i = 0;
    while (c.args[i] === '-C' || c.args[i] === '--no-pager') i += c.args[i] === '-C' ? 2 : 1;
    const verb = c.args[i] ?? '';
    // A416: `git branch` lists only with --list/-l (a plain operand would create a branch) or with no operand at all
    if (verb === 'branch') { const rest = c.args.slice(i + 1); return onlyKnownOptions(rest, GIT_BRANCH_LIST) && (rest.includes('--list') || rest.includes('-l') || rest.every((a) => a.startsWith('-'))); }
    return Object.hasOwn(GIT_READ, verb) && onlyKnownOptions(c.args.slice(i + 1), GIT_READ[verb]);
  }
  // A416: `sed -n <first>[,<last>]p [file...]` prints lines; any other script (s///, w, e, r) may write a file or run a command
  if (c.word === 'sed') return c.args.includes('-n') && c.args.every((a) => a === '-n' || /^(\d+|\$)(,(\d+|\$))?p$/.test(a) || !a.startsWith('-')) && c.args.filter((a) => !a.startsWith('-')).length >= 1 && /^(\d+|\$)(,(\d+|\$))?p$/.test(c.args.find((a) => !a.startsWith('-')) ?? '');
  // A416: `uniq` with at most one operand (a second operand is the file it writes)
  if (c.word === 'uniq') return onlyKnownOptions(c.args, { s: 'cdiu', v: '', l: ['--count', '--repeated', '--ignore-case', '--unique'] }) && c.args.filter((a) => a === '-' || !a.startsWith('-')).length <= 1;   // `-` is an operand (stdin), so `uniq - FILE` writes FILE
  if (c.word === 'gh' && c.args[0] === 'api') return onlyKnownOptions(c.args.slice(1), GH_API_OPTS);
  if (c.word === 'gh') return GH_NOUNS.has(c.args[0] ?? '') && GH_READ.has(c.args[1] ?? '') && onlyKnownOptions(c.args.slice(2), GH_OPTS);
  return Object.hasOwn(READ_OPTS, c.word) && onlyKnownOptions(c.args, READ_OPTS[c.word]);
}
/**
 * A412 (issue 402 finding 10): every simple command only reads (READ_OPTS; git with a read verb of GIT_READ after `-C <dir>`, `--no-pager`; gh with `<noun> view|list|status|diff|checks`),
 * each with allowlisted options only, the scanner saw each literally (no X or B record, no substitution as a command word, no xargs feeding one) and nothing is written but
 * /dev/null. Such a command cannot run or change `proofline config` whatever words it names (`gh issue view 1 -R o/proofline | grep config`). Anything else keeps the strict
 * verdict below. @param {string} cmd
 */
function readOnlyNaming(cmd) {
  const scan = scanCommand(cmd);
  if (scan.commands.length === 0 || SUBST_CW.test(cmd)) return false;
  for (const r of scan.records) {
    if (r.kind === 'X' || r.kind === 'B' || r.kind === 'E' || r.kind === 'P' || r.kind === 'Q' || r.kind === 'N' || r.kind === 'H') return false;
    if (r.kind === 'W' && r.value !== '/dev/null') return false;
    if (r.kind === 'V' && r.value.startsWith('xargs')) return false;
  }
  const pathWord = pathWords(scan);
  return scan.commands.every((c, i) => !pathWord[i] && readsOnly(c));
}
/**
 * A416 review round 2: per simple command, whether its command word was written as a path (the scanner's F record comes before its C record and the C word is the base name):
 * a read-tool allowance holds only for a word written bare, since a path may be any program (a copy or link of the CLI named grep). @param {import('../command-scan.mjs').ScanResult} scan
 */
function pathWords(scan) {
  /** @type {boolean[]} */ const out = [];
  let pending = false;
  for (const r of scan.records) { if (r.kind === 'F') pending = true; else if (r.kind === 'C') { out.push(pending); pending = false; } }
  return out;
}
/**
 * A416 review round 1: a shell builtin, an assignment or a function changes which program a later word runs (hash -p pointing grep at the proofline CLI, then a grep
 * with config words; a PATH assignment; a function named grep), so a line holding one gets no own-words allowance. Matched on the text as written, anywhere (a word in an
 * argument loses the allowance too: fail closed). command -v or -V only prints and stays allowed.
 */
const SHELL_STATE = new RegExp([
  `(^|[\\s;&|(){}])(${['hash', 'rehash', 'alias', 'unalias', 'enable', 'builtin', 'exec', 'eval', 'source', 'export', 'declare', 'typeset', 'local', 'readonly', 'set', 'unset', 'shopt', 'setopt', 'unsetopt', 'functions', 'function', 'autoload', 'zmodload', 'trap', 'env'].join('|')})(?=[\\s;&|)]|$)`,
  '(^|[;&|(){}\\n]\\s*)\\.\\s', '(^|[;&|(){}\\n!]\\s*)[A-Za-z_][A-Za-z0-9_]*\\+?=', '[A-Za-z0-9_.-]\\s*\\(\\s*\\)', '(^|[\\s;&|(){}])command(?!\\s+-[vV](\\s|$))(?=[\\s;&|)]|$)',
].join('|'));
/** A416: commands that read no program from their input and run nothing (they print their own words or change the directory) @type {ReadonlySet<string>} */
const NO_INPUT = new Set(['echo', 'printf', 'cd', 'true', 'false', ':']);
/**
 * A416 (issue 408 AC-5, issue 410 AC-4): each simple command is judged by its OWN words. A program gets only its own arguments, so a proofline upgrade piped to tail and
 * followed by a find whose -path pattern is a quoted wildcard cannot run `proofline config`: the proofline command names no config, and the find that holds the wildcard (a
 * word that could become `config`) only reads. True only when:
 *   - nothing can carry a word from one command to another: no `$` (a variable or a substitution), no backtick, no process substitution, no here-document, no xargs, no
 *     record of a command the scanner could not read (X, B), no nested runtime (N), no in-place edit (P, Q), no brace group the shell expands, no terminal wrapper or `env -i`;
 *   - no write or delete names config or holds a wildcard;
 *   - a command whose words could be `config` (CONFIG_WORD, as written or unquoted, or a wildcard word that can become it) only reads (readsOnly);
 *   - after such a command, every later command only reads or is one of NO_INPUT without such a word: its output never reaches a program that runs its input
 *     (`grep config x | sh` stays refused).
 * Anything else goes to the strict verdict, unchanged (fail closed). A tripwire like the rest of this rule: a name built at run time is not seen.
 * @param {string} cmd
 */
function ownWordsOnly(cmd) {
  if (/[$\x60]|[<>]\(/.test(cmd)) return false;   // \x60: a backtick
  if (SHELL_STATE.test(cmd)) return false;
  const scan = scanCommand(cmd);
  if (scan.commands.length === 0 || SUBST_CW.test(cmd)) return false;
  for (const r of scan.records) {
    if (['X', 'B', 'H', 'N', 'P', 'Q'].includes(r.kind)) return false;
    if (r.kind === 'V' && !r.value.startsWith('cwd\t')) return false;   // xargs, psub
    if ((r.kind === 'W' || r.kind === 'E') && (/config/i.test(r.value) || /[*?[\]{}]/.test(r.value))) return false;
  }
  if (cmd.split(/[\s;&|()<>]+/).some((w) => braceWords(w).length > 1)) return false;
  if (configEvidence(cmd).wrapper || scan.commands.some(gitGrepPager)) return false;
  /** @param {string} t */
  const cfgWord = (t) => CONFIG_WORD.test(t) || CONFIG_WORD.test(unquoted(t)) || globNames(t).some((g) => g.cfg) || globNames(unquoted(t)).some((g) => g.cfg);
  const pathWord = pathWords(scan);
  let seen = false;
  for (const [i, c] of scan.commands.entries()) {
    const cfg = [c.word, ...c.args].some(cfgWord);
    const ro = !pathWord[i] && readsOnly(c);
    if (cfg && !ro) return false;
    if (seen && !ro && !NO_INPUT.has(c.word)) return false;
    if (cfg) seen = true;
  }
  return true;
}
const PL_PATH = '(?:[A-Za-z0-9_./-]*/)?proofline(?:\\.mjs)?';
const CONFIG_READ = new RegExp(`^${PL_PATH} config(?: [A-Za-z0-9_.-]+)?$`);
const CONFIG_AGENT_SET = new RegExp(`^${PL_PATH} config (?:${AGENT_CONFIG_KEYS.map((k) => k.replace(/\./g, '\\.')).join('|')}) [0-9]{1,15}$`);
/**
 * The evidence that a word of TEXT names proofline or config: a literal word (id '') or a glob/brace word (its own id per expansion; `bare` when only wildcards matched), as
 * written and with backslash-newlines, quotes and backslashes removed; `wrapper`: a terminal wrapper or `env -i` is named. @param {string} text
 */
function configEvidence(text, globText = text) {
  const flat = text.replace(/\\\r?\n/g, '');
  const norm = flat.replace(/['"\\]/g, '');
  const gFlat = globText.replace(/\\\r?\n/g, '');
  const globs = [globText, gFlat, gFlat.replace(/['"\\]/g, '')];
  /** @type {Array<{ id: string, bare: boolean }>} */ const pls = []; /** @type {Array<{ id: string, bare: boolean }>} */ const cfgs = [];
  for (const [k, t] of [text, flat, norm].entries()) {
    if (PL_WORD.test(t)) pls.push({ id: '', bare: false });
    if (CONFIG_WORD.test(t)) cfgs.push({ id: '', bare: false });
    for (const w of /** @type {string} */ (globs[k]).split(/[\s;&|()<>`]+/)) for (const g of globNames(w)) { const id = g.word.replace(/[\x22\x27\\]/g, ''); if (g.pl) pls.push({ id, bare: g.bare }); if (g.cfg) cfgs.push({ id, bare: g.bare }); }
  }
  return { pls, cfgs, wrapper: [text, flat, norm].some((t) => PTY_WORD.test(t) || ENV_CLEAR.test(t)) };
}
/** A418 (item 1): a word that makes a shell (or a remote or wrapped shell) read text again, where a quoted glob would be expanded after all */
const RESHELL = /(^|[^A-Za-z0-9_.-])(sh|bash|zsh|dash|ksh|ash|fish|csh|tcsh|mksh|yash|busybox|eval|source|xargs|parallel|watch|ssh|su|script|expect|tmux|screen)([^A-Za-z0-9_-]|$)|-exec|(^|[;&|(){}\n]\s*)\.\s/;
const GLOB_CH = /[*?[\]{}]/g;
const AGENT_SH = /(^|[\s;&|(])(sh|bash)\s+(?:(?:\.|\$PWD|"\$PWD"|\/[\w.~-]+(?:\/[\w.~-]+)*)\/)?\.agents\/scripts\/agent\.sh(?=\s|$)/g;
/**
 * A418 (item 1): TEXT with the glob characters that no shell expands made inert (`_`): those inside single quotes (also `$'...'`) and in the body of a here-document with a
 * QUOTED delimiter (`python3 - <<'PY'`), so `rows=[]` in a Python program is no word that could become proofline or config. Unquoted words, double-quoted text and the body of
 * an unquoted here-document keep theirs. TEXT is returned unchanged (every glob counts, as before) when the shell's own words (unquoted and double-quoted text, and a
 * single-quoted span without a blank, which may be a command word: `'sh' -c`) name a program that makes a shell read text again (RESHELL: `sh -c '...'`, `bash <<'EOF'`, eval,
 * xargs, ssh ...), when it has a command substitution or a backtick outside single quotes, when a here-document operator is not read, or when a quote is not terminated. A
 * tripwire for honest mistakes: a program that globs by itself (`glob.glob('prooflin?')`) is a name built at run time, not seen. @param {string} text
 */
function shellGlobText(text) {
  if (!/[*?[\]{}]/.test(text)) return text;
  const lines = text.split('\n');
  /** @type {string[]} */ const out = [];
  /** @type {Array<{ delim: string, strip: boolean, quoted: boolean }>} */ const bodies = [];
  let q = '';   // '', "'", "$'" or '"'
  let view = ''; let span = '';   // the shell's own words (RESHELL is read on them); the current single-quoted span
  for (const l of lines) {
    const body = bodies[0];
    if (body !== undefined) {
      if ((body.strip ? l.replace(/^\t+/, '') : l) === body.delim) { bodies.shift(); out.push(l); continue; }
      out.push(body.quoted ? l.replace(GLOB_CH, '_') : l); continue;
    }
    let s = '';
    for (let i = 0; i < l.length; i++) {
      const c = /** @type {string} */ (l[i]);
      if (q === "'" || q === "$'") {
        if (q === "$'" && c === '\\') { s += '__'; span += l.slice(i, i + 2); i++; continue; }
        if (c === "'") { q = ''; s += c; view += /\s/.test(span) ? ' ' : span; continue; }
        s += c.replace(GLOB_CH, '_'); span += c; continue;
      }
      if (c === '\\') { s += l.slice(i, i + 2); view += l.slice(i, i + 2); i++; continue; }
      if (c === '`' || (c === '$' && l[i + 1] === '(')) return text;
      if (q === '"') { if (c === '"') q = ''; s += c; view += c; continue; }
      if (c === "'") { q = s.endsWith('$') ? "$'" : "'"; s += c; span = ''; continue; }
      if (c === '"') { q = '"'; s += c; view += c; continue; }
      if (c === '#' && (i === 0 || /[\s;&|()<>]/.test(/** @type {string} */ (l[i - 1])))) { s += l.slice(i); break; }   // a comment: its quotes are text
      if (c === '<' && l[i + 1] === '<') {
        if (l[i + 2] === '<') { s += '<<<'; view += '<<<'; i += 2; continue; }
        const m = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\([A-Za-z_][\w-]*)|([A-Za-z_][\w-]*))/.exec(l.slice(i));
        if (m === null) return text;
        bodies.push({ delim: /** @type {string} */ (m[2] ?? m[3] ?? m[4] ?? m[5]), strip: m[1] === '-', quoted: m[5] === undefined });
        s += m[0]; view += ' << '; i += m[0].length - 1; continue;
      }
      s += c; view += c;
    }
    if (bodies.length > 0 && (q !== '' || l.endsWith('\\'))) return text;   // the here-document line goes on: where the body starts is not read
    out.push(s); view += '\n';
    if (q === "'" || q === "$'") span += '\n';
  }
  // the launcher `sh .agents/scripts/agent.sh <command>` runs the control plane, not text of this command
  // a shell named by a path or with quotes in its name (`/bin/sh -c`, `./sh -c`, `"s"h -c`) is that shell: quotes and backslashes go, a path before the name counts as a boundary
  return q === '' && !RESHELL.test(view.replace(AGENT_SH, ' ').replace(/["'\\]/g, '')) ? out.join('\n') : text;
}
/**
 * A388 (issue 379, item 1): the text the word verdict reads. A data here-document body (`cat > f <<'EOF'`, `tee f <<'EOF'`; dataBodyRanges) is a file being written: it runs only
 * when a later command runs that file, and then each of its lines (continuations joined) is one command. So a body keeps only the lines that name both words (or a wrapper and
 * either word) by themselves; a test file that has `proofline` in one line and `config` in another is written, `proofline config <key> <value>` on one line stays refused. A body a
 * program reads (`cat <<EOF | sh`, `python3 - <<EOF`, an unquoted body with a substitution) is no data body and stays whole. @param {string} cmd
 */
function bodyLinesNamingBoth(cmd) {
  const ranges = dataBodyRanges(cmd);
  if (ranges.length === 0) return cmd;
  const lines = cmd.split('\n');
  /** @type {string[]} */ const out = [];
  let at = 0;
  for (const [a, b] of ranges) {
    out.push(...lines.slice(at, a));
    for (const l of lines.slice(a, b).join('\n').replace(/\\\r?\n/g, '').split('\n')) {
      const e = configEvidence(l);
      if ((e.pls.length > 0 && e.cfgs.length > 0) || ((e.pls.length > 0 || e.cfgs.length > 0) && e.wrapper)) out.push(l);
    }
    at = b;
  }
  out.push(...lines.slice(at));
  return out.join('\n');
}
/**
 * A376 (security review round 1): the verdict on a command text that may run `proofline config`. The arguments are NOT parsed by position (redirections, `!`, `if ... then`,
 * `xargs`, continuation lines and wrappers put them anywhere): a text that has `proofline` and `config` as words, as written or with quotes, backslashes and backslash-newlines
 * removed, is allowed only when the whole command, trimmed, is exactly `proofline config` or `proofline config <key>` (a read, any session) or, for the lead,
 * `proofline config <agent key> <digits>`; `proofline` may carry a plain path (`bin/proofline`). Everything else is refused, a mention in an echo or a commit message too
 * (fail closed). Returns '' (allowed or not a config command), `read-only` (a specialist tried more than a read) or `user-key` (the lead tried more than an agent-key set).
 * Round 2: a shell word with a glob or brace character that could expand to either word names it too (`bin/prooflin?`, `conf{ig,}`), and a pty wrapper or `env -i` in a command
 * that names either word is refused (`wrapper`). A tripwire: a name built at run time (a variable, `$(...)`, an alias, base64 piped to a shell, a script file) is not seen; the
 * boundary is the user's review of config changes.
 * @param {string} cmd @param {boolean} specialist @returns {'' | 'read-only' | 'user-key' | 'wrapper'}
 */
export function configCommandVerdict(cmd, specialist) {
  if (configMentionOnly(cmd) || readOnlyNaming(cmd) || ownWordsOnly(cmd)) return '';
  // A412 review round 2: a git grep pager text runs through a shell and its words may be glued to the option (`-O'pro""ofline config ...'`): either word anywhere refuses it
  if (scanCommand(cmd).commands.some(gitGrepPager) && /proofline|config/i.test(unquoted(cmd))) return specialist ? 'read-only' : 'user-key';
  const judged = bodyLinesNamingBoth(cmd);
  // A418 (item 1): a glob word counts only where a shell expands it (shellGlobText); a literal proofline or config word counts everywhere
  const { pls, cfgs, wrapper } = configEvidence(judged, shellGlobText(judged));
  if ((pls.length > 0 || cfgs.length > 0) && wrapper) return 'wrapper';
  if (pls.length === 0 || cfgs.length === 0) return '';
  // one pure-wildcard word (`ls *`) that is the only evidence for both names does not count: a shell word that becomes both needs files named proofline and config in the folder,
  // and then the command word is the first of them in sort order (`config`); two words, or any letter in the pattern, count
  const ids = new Set([...pls, ...cfgs].map((e) => e.id));
  if (ids.size === 1 && !ids.has('') && [...pls, ...cfgs].every((e) => e.bare)) return '';
  const exact = cmd.trim();
  if (CONFIG_READ.test(exact)) return '';
  if (specialist) return 'read-only';
  return CONFIG_AGENT_SET.test(exact) ? '' : 'user-key';
}
const DISPATCH_GLOB = new RegExp(`\\.agents/[^/ \\t\\n\\v\\f\\r]*[*?[]|\\.agents/local/[^/ \\t\\n\\v\\f\\r]*[*?[]|find${SP}[^;&|]*\\.agents(/local)?/?(${SP}|$)`);

/** A386: the message options of `git commit`, `git tag` and `gh pr|issue|release create|edit|comment|review`, whose value git or gh stores and never runs */
const GIT_MSG = /^(-m|--message|-[A-Za-z]*m)$/;
const GH_MSG = /^(-t|--title|-b|--body|-n|--notes)$/;
/**
 * A386 (issue 370): COMMAND with the text of every message argument blanked (`-m 'text'` becomes `-m ''`), so a rule that reads the command text does not refuse a commit
 * message, a tag message or a pull request title or body that merely names what it guards (`docs: PROOFLINE_DISPATCH`, `fix: git stash`, `rm -rf /tmp/x`). Exact or nothing:
 * the text is returned unchanged unless it is plain POSIX quoting the lexer below reads exactly: no backslash, no `$(`, backtick, `$'` or `$"`, no here-document, no comment,
 * no function, alias, eval or source anywhere. Only a value that is ONE quoted span is blanked, single-quoted or double-quoted without `$`, of a simple command whose words
 * start `git [-C x|-c x]... commit|tag` or `gh pr|issue|release create|edit|comment|review`. What runs is the same command: the guards see every word of it but the message.
 * @param {string} command @returns {string}
 */
export function inertMessages(command) {
  if (!/(^|[\s;&|(])(git|gh)\s/.test(command)) return command;
  if (/[\\`]|\$[('"]|<<|\beval\b|\balias\b|\bfunction\b|\bsource\b|\(\s*\)|(^|[;&|(\n]\s*)\.\s/.test(command)) return command;
  /** @type {Array<{ start: number, end: number, raw: string, value: string, sep: boolean }>} */ const words = [];
  let i = 0;
  const n = command.length;
  while (i < n) {
    const c = command[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (';&|()<>\n'.includes(/** @type {string} */ (c))) { words.push({ start: i, end: i + 1, raw: c, value: c, sep: true }); i++; continue; }
    if (c === '#') return command;   // a comment: its quotes would mislead the lexer
    const start = i; let value = '';
    while (i < n && !' \t;&|()<>\n'.includes(/** @type {string} */ (command[i]))) {
      const q = command[i];
      if (q === "'" || q === '"') {
        const close = command.indexOf(q, i + 1);
        if (close < 0) return command;   // an unterminated quote: not read
        value += command.slice(i + 1, close); i = close + 1;
      } else { value += q; i++; }
    }
    words.push({ start, end: i, raw: command.slice(start, i), value, sep: false });
  }
  /** @type {Array<[number, number, string]>} */ const blanks = [];
  /** @param {{ raw: string, start: number }} w @param {number} off the offset of the value in the word (after `--message=`) */
  const blank = (w, off) => {
    const v = w.raw.slice(off); const q = v[0];
    if ((q !== "'" && q !== '"') || v.length < 2 || v.indexOf(q, 1) !== v.length - 1) return;   // ONE quoted span, nothing glued to it
    if (q === '"' && v.includes('$')) return;
    blanks.push([w.start + off, w.start + w.raw.length, `${q}message${q}`]);   // a word, not an empty argument (the review roles refuse an empty one)
  };
  for (let s = 0; s < words.length;) {
    let e = s; while (e < words.length && !words[e]?.sep) e++;
    const cw = words.slice(s, e); const v = cw.map((w) => w.value);
    let k = 1;
    if (v[0] === 'git') { while ((v[k] === '-C' || v[k] === '-c') && k + 1 < v.length) k += 2; }
    const isGit = v[0] === 'git' && (v[k] === 'commit' || v[k] === 'tag');
    const isGh = v[0] === 'gh' && ['pr', 'issue', 'release'].includes(v[1] ?? '') && ['create', 'edit', 'comment', 'review'].includes(v[2] ?? '');
    if (isGit || isGh) {
      for (let j = isGit ? k + 1 : 3; j < cw.length; j++) {
        const w = /** @type {typeof words[number]} */ (cw[j]);
        const opt = isGit ? GIT_MSG : GH_MSG;
        if (opt.test(w.value) && j + 1 < cw.length) { blank(/** @type {typeof words[number]} */ (cw[j + 1]), 0); j++; continue; }
        const eq = /^(--message|--title|--body|--notes)=/.exec(w.raw);
        if (eq && (isGit ? eq[1] === '--message' : eq[1] !== '--message')) blank(w, eq[0].length);
      }
    }
    s = e + 1;
  }
  let out = command;
  for (const [a, b, t] of blanks.reverse()) out = `${out.slice(0, a)}${t}${out.slice(b)}`;
  return out;
}

/** On a volume that folds case the command is judged as typed and, in addition, in the LOWER-CASE WORLD (A278 round 4): the whole text folded (NFC and full case folding, no parsing, so the folded text has the structure of the original for every parser) against the context folded the same way. A case variant therefore gets the verdict of its lower-case twin by construction: a program name, a protected path, an environment name, a here-document body, a substitution, a misread `<<`. Text that the fold does not change needs no second pass. The second pass can only refuse more. @param {import('../lib/context.mjs').HookContext} ctx @param {string} typed */
async function check(ctx, typed) {
  // A386 (issue 370): a commit, tag or pull request message is data for git or gh, never a command: its text is blanked before any rule reads the command (inertMessages)
  const cmd = inertMessages(typed);
  await checkOne(ctx, cmd);
  const lower = foldWorld(cmd);
  if (lower !== cmd && foldCommands(ctx, cmd)) await checkOne(foldCtx(ctx, cmd), lower, true);
}

/** `folded`: the second pass of `check` (A278 round 3). It runs the DENY-class rules only (protected words, paths, refs, commands, tripwires, kill, stash, merge, database, hook bypass). The scope ALLOW lists (run artifacts, owns and PLAN scope, scratch, worktree and tmp allowances, containment) are case-exact and the fold has lower-cased the run id and the file names they compare, so their verdict comes from the exact first pass alone. @param {import('../lib/context.mjs').HookContext} ctx @param {string} cmd @param {boolean} [folded] */
async function checkOne(ctx, cmd, folded = false) {
  const strictRole = ctx.role === 'implementer' || ctx.role === 'designer';
  let scan = scanFor(ctx, cmd);
  // A274: the scanner of the lead ends a `$'...'` string at its first `'`, so `echo $'a\'b'; touch X` hides the touch. The two roles are judged on the records of both readings
  if (strictRole && cmd.includes("$'")) { const alt = scanFor(ctx, rewriteAnsiC(cmd)); scan = { ...scan, records: [...scan.records, ...alt.records] }; }
  // A293: the review roles never push and never create a branch or a tag, a run open or not, proofline installed or not
  readonlyGit(ctx, cmd, scan);
  // A389: a role never writes the local git configuration of the project's repository (identity, hooks, remotes are the user's); a repository it made elsewhere stays its own
  gitConfigGuard(ctx, scan);
  if (!ctx.installed) { await mergeGuard(ctx, cmd, scan); await killGuard(ctx, cmd, scan); return; }
  const act = ctx.act;
  const role = ctx.role;
  // A171: the dispatch marker is set by dispatch.sh alone; a model never sets it to record a decision ahead of a dispatch. Checked on the text as written
  // and with quotes, backslashes and variable references removed. A386: the text-only tripwires down to the Node ones read the command without the bodies of data
  // here-documents (a report or a commit message given to cat, tee, agent.sh or `git commit -F -`, which no shell runs; withoutDataBodies keeps any body a shell may run)
  const norm = normalForm(cmd);
  const tx = withoutDataBodies(cmd);
  const txNorm = tx === cmd ? norm : normalForm(tx);
  const both = tx + txNorm;
  if (both.includes('PROOFLINE_DISPATCH') || both.includes('DISPATCH=') || both.includes('nonce-') || both.includes('.agents/local/dispatch')) {
    deny('PROOFLINE_DISPATCH is set by dispatch.sh alone (A171). To only read a decision run: sh .agents/scripts/agent.sh decide <ID> <role> --dry');
  }
  const dnHit = txNorm.includes('PROOFLINE') && txNorm.includes('DISPATCH');
  if (dnHit || (tx.includes('.agents') && grepq(DISPATCH_GLOB, tx))) {
    deny("PROOFLINE_DISPATCH and the dispatch nonce are dispatch.sh's alone (A171); a glob or find over .agents or .agents/local is refused. Name the folder or file literally: ls .agents/skills, ls .agents/local, cat .agents/skills/<name>/SKILL.md");
  }
  // A102: the capability probes' self-test switches are never set by a model
  if (tx.includes('PROOFLINE_PROBE_ROOT') || tx.includes('PROOFLINE_SELFTEST')) {
    deny('PROOFLINE_PROBE_ROOT and PROOFLINE_SELFTEST are self-test switches of the capability probes (A102); a model command never sets or names them');
  }
  // the internal seams are never named by a model command, with or without an open run (a tripwire, not the boundary)
  for (const t of [tx, txNorm]) {
    if (grepq(PROOFLINE_ASSIGN, t)) deny('a model command never names PROOFLINE_BRIDGED, PROOFLINE_TEST* or the retired PROOFLINE_ENGINE*: they are the core\'s internal hand-over and the test seams, which only the core or a test harness sets');
  }
  // ADR 0001 sections 5.3 and 7 (tripwires, not the boundary): this model Bash command text in an installed project with an open run
  if (act !== '') {
    for (const t of [tx, txNorm]) {
      if (twCoreNode(t)) deny('a model command never starts Node on the control plane (the core under .agents/scripts, proofline-core.mjs): run it only through sh .agents/scripts/agent.sh <command>, which applies the role gate, the locks and the ledger. The whole command text is read, so a here-document body that a program may run and names node and .agents/scripts together is refused too: write that text to a file under the scratch folder with the Write tool and pass the path (agent.sh submit ... --report-file <path>)');
      if (grepq(NODE_OPTIONS_PRELOAD, t)) deny('a model command never sets NODE_OPTIONS with --require, --import, -r or --loader: it would run a file before any node script, outside what the hook can read');
      if (twNodeOperand(t)) deny('a model command runs node only on a script path written out literally (no variable, substitution, glob, tilde, brace or quote splicing, and no script fed by xargs, find -exec or stdin): the hook cannot read the file such a command starts, and the control plane is reached only through sh .agents/scripts/agent.sh <command>. For a specialist report, give submit a literal --report-file <path>');
    }
  }
  const specialist = ctx.sub || role !== 'lead';
  // A371: `proofline upgrade` replaces the control plane and the files that enforce the rules; it is the user's command, never a specialist's
  if (specialist && (runsUpgrade(withoutDataBodies(cmd)) || runsUpgrade(norm))) {
    deny("proofline upgrade (also --check and --rollback) replaces the control plane and the files that enforce the rules, so it is the user's command: a specialist never runs it (A371). Report to the lead that the user should run it from the terminal");
  }
  // A376: `proofline config <key> <value>` changes .agents/config.yaml. A specialist only reads; the lead sets only the keys of AGENT_CONFIG_KEYS, in the one plain form:
  // codex.*, commands.* and every other key are the user's (the CLI refuses them without the user's terminal too). The whole text is judged, a heredoc body included
  const cv = configCommandVerdict(cmd, specialist);
  if (cv === 'wrapper') deny(`a command that names proofline or config together with a terminal wrapper (${PTY_WRAPPERS.join(', ')}) or env -i / env - is refused (A376): they defeat the checks of proofline config. To change a setting, tell the user to edit .agents/config.yaml yourself or run this in your own terminal`);
  if (cv === 'read-only') deny('a command that names proofline and config: a specialist only reads the config, with exactly `proofline config` or `proofline config <key>` and nothing else on the line (A376). Report to the lead what should change; the user edits .agents/config.yaml');
  if (cv === 'user-key') deny(`a command that names proofline and config: the lead runs only \`proofline config\`, \`proofline config <key>\` or \`proofline config <key> <number>\` for ${AGENT_CONFIG_KEYS.join(', ')}, as the whole command with nothing else on the line (A376). Every other key (codex.*, commands.* and the rest) is the user's setting: tell the user to edit .agents/config.yaml yourself or run this in your own terminal`);
  // A specialist never mutates the live tree with git: mutation evidence runs in a separate worktree (A439: judged by the folder git acts on, stash.mjs liveGitGuard, run by stashGuard below)
  // A439: a FIFO or device node made in a run's recorded mutation diffs folder (mkfifo/mknod are no writers to the general scanner; the strict roles' own scan sees them already)
  for (const c of scan.commands) {
    if (!/^(mkfifo|mknod)$/.test(c.word)) continue;
    for (const a of c.args) {
      if (/(^|\/)\.agents\/runs\/[^/]+\/reviews\/test-trust\/tests\/mutants(\/|$)/.test(a.replace(/\\/g, '/').replace(/\/\.\//g, '/'))) deny(`${a} is written only by agent.sh and the runtime hooks (the recorded mutation diffs, A439)`);
    }
  }
  // A194: a command that produces evidence never runs through the user's rtk hook, which compresses output
  let rtkNeed = grepq(EV_RE, cmd);
  if (!rtkNeed && ['reviewer', 'security_reviewer', 'verifier'].includes(role) && grepq(GIT_DIFF_RE, cmd)) rtkNeed = true;
  if (rtkNeed && !(cmd.includes('RTK_DISABLED=1') || cmd.includes('rtk bypass'))) {
    const home = ctx.env.HOME || '/nonexistent';
    if (ctx.env.PROOFLINE_RTK !== 'no' && rtkOnPath(ctx.env) && [`${home}/.claude/settings.json`, `${ctx.root}/.claude/settings.json`, `${ctx.root}/.claude/settings.local.json`].some((f) => grepFile(f, 'rtk'))) {
      deny('rtk is installed and its hook compresses command output, but this command produces evidence (agent.sh, build record, verification, tests, review diff) and must run uncompressed: prefix it with RTK_DISABLED=1, for example RTK_DISABLED=1 <command> (rtk configuration docs)');
    }
  }
  if (!folded && act !== '' && specialist && !tmpIsScratchRoot(ctx)) {
    const stray = strayTmpPath(ctx, cmd, scan);
    if (stray !== '') deny(`${stray} is outside the project. Allowed: reading the runtime's own background task output (/tmp/claude-*/**/tasks/<id>.output). Scratch files go under ${scratchDir(ctx)} (mkdir -p it first); only git worktrees go under $TMPDIR (${ctx.env.TMPDIR || 'unset'})`);
  }
  // A111: every `git stash` subcommand is refused in the project tree for a specialist (evidence worktrees are free).
  if (act !== '' && specialist) await stashGuard(ctx, cmd, scan);
  // Hook and gate bypasses: never, for anyone, while proofline is installed.
  for (const rec of scan.records) {
    const v = cmdSubst(rec.value);
    switch (rec.kind) {
      case 'S': deny(`${v}: on BSD/macOS sed the text glued to -i or the word after it is the backup suffix, so it leaves a stray file named like the target plus that token (QA_PLAN.md-E) that blocks handoff. Write the file with the Write/Edit tool, or sed -E ... file > scratch && mv scratch file, or perl -pi -e ... (sed -i '' is BSD-only, bare sed -i GNU-only)`); break;
      case 'B': deny(`git hook bypass is never allowed (${v}); the git hooks enforce identity, gates and approvals`); break;
      case 'A': {
        const sc = v.slice(v.indexOf('\t') + 1);
        if (sc === 'approve' || sc === 'approve-pending') deny(`no model runs agent.sh ${sc}: an approval is the user's. The runtime records it from the user's reply (the prompt hook) and agent.sh refuses it without that reply; wait for the user's answer, then run agent.sh next`);
        // A169: the turn runs a command that ends in a final report: the Stop hook checks the identifiers of this turn's last message
        if (['publish-completion-report', 'cleanup', 'terminate', 'deliver-plan', 'deliver-step', 'delivery-check', 'batch-status', 'batch-check'].includes(sc) && role === 'lead' && !ctx.sub) {
          let rt = safe(ctx.get('session_id'));
          if (rt === '') rt = 'unknown';
          const dir = `${ctx.localDir}/report-turn`;
          if (mkdirp(dir)) { try { put(`${dir}/${rt}`, ''); } catch { /* the marker is a convenience */ } }
        }
        break;
      }
      case 'W': {
        const rel = await relpath(ctx, v);
        if (alwaysProtected(rel)) deny(`the command writes '${v}', which wires the git hooks; it is never changed by an agent (git hook bypass)`);
        if (controlRecord(rel)) deny(`the command writes '${v}': the record of the tracker issues proofline created is written only by agent.sh (A442)`);
        break;
      }
      default: break;
    }
  }
  // The merge guard is not run-scoped either (A136).
  await mergeGuard(ctx, cmd, scan);
  await killGuard(ctx, cmd, scan);
  // The database guard is not run-scoped: a task author or an explorer runs before any run exists (A50).
  await dbGuardCmd(ctx, scan, cmd);
  if (folded) return; // the scope allow lists below are judged on the exact text only
  if (act === '') {
    if (role === 'lead' && !ctx.sub) await nrBashGuard(ctx, scan);
    await scratchGuard(ctx, scan);
    leadTmpCheck(ctx, cmd, scan);
    return;
  }
  const hasRole = scan.records.some((r) => r.kind === 'R');
  const lineOf = scan.records.map((r) => `${r.kind}\t${Buffer.from(r.raw, 'latin1').toString('utf8')}`);
  /** @type {string[]} */ const extraW = [];
  if (strictRole) {
    // A274: the operands the scanner does not record (rolewrites.mjs), also inside substitutions and shell strings: `>&` targets, a substitution inside a write program's operands, -t/--target forms, mkdir, every file of an in-place editor, patch, ed, tar
    const ra = safeRoleActions(cmd, undefined, foldCommands(ctx, cmd));
    /** @param {string} v @param {string} cwd @param {boolean} bad */
    const judgeAt = async (v, cwd, bad) => {
      if (bad && !ABS_RE.test(v)) deny(`the command writes '${v}' after a cd to a directory that cannot be resolved, so the target cannot be resolved (${ROLE_TAIL})`);
      const at = cwd !== '' && !ABS_RE.test(v) ? `${cwd}/${v}` : v;
      await writeRule(ctx, at, lineOf);
      extraW.push(at);
    };
    /** The writes the role tokens show, each judged whatever the lead's scanner recorded (a variable or substitution in one is refused). @type {Array<{ v: string, cwd: string, bad: boolean }>} */
    const found = [];
    for (const a of ra.actions) {
      if (a.kind === 'deny') deny(`${a.why} (${ROLE_TAIL})`);
      if (a.kind === 'redir') { if (a.word.v !== '') found.push({ v: a.word.v, cwd: a.cwd, bad: a.bad }); continue; }
      if (a.kind === 'scan') {
        // a write program the scanner of the lead knows, rebuilt from the role tokens and judged by the lead's own rules (W records by writeRule, L records by the link rule)
        for (const rec of scanFor(ctx, a.text).records) {
          const v = cmdSubst(rec.value);
          if (rec.kind === 'W' && v !== '') found.push({ v, cwd: a.cwd, bad: a.bad });
          else if (rec.kind === 'L') await linkRule(ctx, v);
        }
        continue;
      }
      const w = a.word;
      if (w.sub || w.vr || w.glob) deny(`the command writes '${w.v}', which cannot be resolved (${ROLE_TAIL})`);
      await judgeAt(w.v, a.cwd, a.bad);
    }
    for (const f of found) await judgeAt(f.v, f.cwd, f.bad);
    // the scanner of the lead reads each nested region (substitution, shell string) as a command of its own, so a writer it knows is judged wherever it sits
    for (const text of ra.texts) {
      for (const rec of scanFor(ctx, rewriteAnsiC(text)).records) {
        if (rec.kind !== 'W') continue;
        const v = cmdSubst(rec.value);
        if (v === '') continue;
        await writeRule(ctx, v, lineOf);
        extraW.push(v);
      }
    }
    // after a cd the scanner cannot place (a variable, a substitution, `-`, ...) every later relative write the scanner records is unresolvable; rolewrites.mjs decides where that starts
    if (ra.badAt >= 0) {
      for (const rec of scanFor(ctx, rewriteAnsiC('('.repeat(ra.badParen) + cmd.slice(ra.badAt))).records) {
        const v = cmdSubst(rec.value);
        if ((rec.kind === 'W' || rec.kind === 'E' || rec.kind === 'P' || rec.kind === 'Q') && v !== '' && !/^([/]|[A-Za-z]:|\\\\)/.test(v) && !v.startsWith('/dev/')) deny(`the command writes '${v}' after a cd to a directory that cannot be resolved, so the target cannot be resolved (${ROLE_TAIL})`);
      }
    }
  }
  for (const rec of scan.records) {
    const k = rec.kind;
    const v = cmdSubst(rec.value);
    switch (k) {
      case 'X': deny(`${v} is not allowed while run ${act} is active; write agent.sh, AGENT_ROLE and the command word literally; only an argument may be a variable the same command assigns a plain literal: ID=T-1; sh .agents/scripts/agent.sh status $ID (not A=.agents/scripts/agent.sh; $A status)`); break;
      case 'R': if (canon(v) !== role) deny(`AGENT_ROLE=${v} does not match the caller's role (${role}); a role never acts as another`); break;
      case 'N': deny(`specialists run through dispatch.sh (window, decision and recording), never as a nested runtime started by hand (${v})`); break;
      case 'L': await linkRule(ctx, v); break;
      case 'A': agentRule(ctx, cmd, v, hasRole); break;
      case 'W': await writeRule(ctx, v, lineOf); break;
      case 'P': case 'Q': {
        if (!ctx.ro) break;
        const why = await roOperand(ctx, k, v);
        if (why !== null) deny(`the command edits '${v}' in place: ${why}${roTail(ctx)}`);
        break;
      }
      default: break;
    }
  }
  // A274: the operands found beyond the scanner's W records are judged by the same outside-the-project rule
  await scratchGuard(ctx, extraW.length === 0 ? scan : { ...scan, records: [...scan.records, ...extraW.map((value) => ({ kind: 'W', raw: value, value }))] });
  leadTmpCheck(ctx, cmd, scan);
}

/** A link made while a run is active: never into or out of .agents/. @param {import('../lib/context.mjs').HookContext} ctx @param {string} v */
async function linkRule(ctx, v) {
  if (v.includes('.agents')) deny(`ln '${v}': links into or out of .agents/ are never made during a run`);
  const r = await relpath(ctx, v);
  if (r === '.agents' || r.startsWith('.agents/')) deny(`ln '${v}': links into or out of .agents/ are never made during a run`);
}

const ABS_RE = /^([/~]|[A-Za-z]:|\\\\)/;
const ROLE_TAIL = 'shell write detection is a heuristic; write the target literally, not through a variable, substitution or glob, or use the Write tool on an allowed path';
const DEV_OK = /^\/dev\/(null|zero|full|stdout|stderr|stdin|tty|fd\/[0-9]+)$/;

/** The agent.sh forms per role (D12, D13, D16). @param {import('../lib/context.mjs').HookContext} ctx @param {string} cmd @param {string} v the A record value @param {boolean} hasRole */
function agentRule(ctx, cmd, v, hasRole) {
  const t = v.indexOf('\t');
  const lit = v.slice(0, t < 0 ? v.length : t);
  const sc = t < 0 ? v : v.slice(t + 1);
  const role = ctx.role;
  if (lit !== '1') deny(`agent.sh subcommand '${sc}' is not literal. Allowed form: ID=T-1; sh .agents/scripts/agent.sh next $ID (a variable the same command assigns a plain literal) or write the subcommand out`);
  if (sc === 'record' || sc === 'gate') deny(`verdicts enter a run only through agent.sh submit, recorded for the SubagentStop hook or dispatch.sh (agent.sh ${sc} is never run by the lead or a subagent, D12)`);
  if (sc === 'window-open' || sc === 'window-close') deny('implementer and designer windows are opened and closed (and the designer planning attestation is recorded) only by the runtime hooks and dispatch.sh');
  if (!(ctx.sub || role !== 'lead')) return;
  if (sc === 'approve' || sc === 'waive' || sc === 'answer') deny('a subagent never approves, waives or answers; only the user does, through the lead (D13, D16)');
  if (['status', 'pipeline', 'fingerprint', 'build-record', 'plan-section', 'config-get'].includes(sc) || ((sc === 'diff-digest' || sc === 'design-rationales') && role !== 'implementer') || sc.startsWith('verify-')) return; // build-record: `run` is refused for a non-lead role by the script itself; plan-section and config-get are read-only (the roles' texts send every role to plan-section; 7% of the calls of earlier runs were refused here, A235); diff-digest: the core's role gate decides the rest
  if (sc === 'submit') {
    if (role === 'lead') deny('the lead never submits a specialist result (D12)');
    if (!hasRole) deny(`agent.sh submit runs as your role: prefix AGENT_ROLE=${role}`);
    if (ctx.aid !== '') {
      let stok = '';
      for (const l of cmd.split('\n')) { const m = /^.*--agent[ =]+([A-Za-z0-9_.-]*).*$/.exec(l); if (m) { stok = m[1] ?? ''; break; } }
      if (stok !== ctx.aidf) deny(`agent.sh submit needs your agent token: add --agent ${ctx.aidf}`);
    }
    return;
  }
  if (role === 'implementer' && sc === 'worker-evidence') { if (!hasRole) deny('agent.sh worker-evidence runs only as the implementer: prefix AGENT_ROLE=implementer'); return; }
  if (role === 'implementer') deny(`the implementer runs only agent.sh worker-evidence status pipeline fingerprint build-record plan-section config-get verify-* (not ${sc})`);
  if (sc === 'next') return;
  deny(`role ${role} runs only the read-only agent.sh status pipeline fingerprint build-record plan-section config-get diff-digest design-rationales next verify-*${role === 'lead' ? '' : ' and submit'} (not ${sc}); state changes belong to the lead`);
}

/** A274: the scratch exemption of the implementer and the designer takes the plain `$TMPDIR/` and `${TMPDIR}/` forms only (no `${TMPDIR%%/*}`, `${TMPDIR:0:0}`), and no `..`, variable or substitution in the rest. @param {string} v */
function tmpExempt(v) {
  const m = /^(?:\/tmp\/|\/private\/tmp\/|\$TMPDIR\/|\$\{TMPDIR\}\/)(.*)$/s.exec(v);
  return m !== null && !/(^|\/)\.\.(\/|$)|[$`*?[{]/.test(m[1] ?? '');
}

/** A shell write (W record) while a run is open. @param {import('../lib/context.mjs').HookContext} ctx @param {string} v @param {string[]} lineOf */
export async function writeRule(ctx, v, lineOf) {
  const strict = ctx.role === 'implementer' || ctx.role === 'designer';
  // A274: for the implementer and the designer only /dev/null and the standard streams pass; `/dev/$X`, `/dev/*` and `/dev/null/../x` are judged like any other target
  if (v === '' || (v.startsWith('/dev/') && (!strict || DEV_OK.test(v))) || (isWin() && winSpell(v).nul)) return;
  if (strict && v.startsWith('/dev/') && !/[$*?[]/.test(v)) deny(`the command writes '${v}', outside the project; only /dev/null and the standard streams are device targets. Scratch files go under ${scratchDir(ctx)} (mkdir -p it first)`);
  // A read role writes through no `..` component: $TMPDIR/<worktree>/../../<project path> would pass the worktree check
  if (ctx.ro && `/${isWin() ? v.replace(/\\/g, '/') : v}/`.includes('/../')) deny(`the command writes '${v}', which goes through a .. component and cannot be placed inside an evidence worktree${roTail(ctx)}`);
  if (/[$*?[]/.test(v)) {
    if (strict ? tmpExempt(v) : (v.startsWith('/tmp/') || v.startsWith('/private/tmp/') || v.startsWith('$TMPDIR/') || v.startsWith('${TMPDIR'))) return;
    if (ctx.role === 'implementer' || ctx.role === 'designer') {
      if (v.includes('.agents') || v.includes('.claude/settings') || v.includes('.codex/') || v.includes('.git/')) deny(`the command writes '${v}', which may be protected run state`);
      // A274 (issue #264): a target the hook cannot resolve (a variable, a substitution, a glob) is refused for these two roles exactly as for the lead (A257): `echo x > $OLDPWD/x` reached outside the project
      deny(`the command writes '${v}', which cannot be resolved; while run ${ctx.act} is active the ${ctx.role} writes only paths its role owns (shell write detection is a heuristic; write the target literally, not through a variable, substitution or glob, or use the Write tool on an allowed path)`);
    }
    deny(`the command writes '${v}', which cannot be resolved; while run ${ctx.act} is active the lead and read-only roles write only their run artifacts (shell write detection is a heuristic; write the target literally, for example > .agents/runs/${ctx.act}/scratch/out.txt, not through a variable or glob, or use the Write tool on an allowed path)${roTail(ctx)}`);
  }
  // A file the run created (untracked, or a link in scratch/) may be deleted by `rm`/`unlink` when that is the only write to it.
  const why = await targetOk(ctx, v);
  if (why === null) return;
  const w = lineOf.filter((x) => x === `W\t${v}`).length;
  const e = lineOf.filter((x) => x === `E\t${v}`).length;
  if (w === e && (await erasable(ctx, v))) return;
  deny(`the command writes '${v}': ${why}${roTail(ctx)}`);
}

/** `nr_bash_guard` (A169): the shell writes the scanner found, judged by nr_path_ok; the lead's main session while no run is active. @param {import('../lib/context.mjs').HookContext} ctx @param {import('../command-scan.mjs').ScanResult} scan */
async function nrBashGuard(ctx, scan) {
  for (const rec of scan.records) {
    if (rec.kind !== 'W') continue;
    const v = cmdSubst(rec.value);
    if (v === '' || v.startsWith('/dev/') || (isWin() && winSpell(v).nul)) continue;
    if (/[$*?[]/.test(v)) {
      if (v.startsWith('/tmp/') || v.startsWith('/private/tmp/') || v.startsWith('$TMPDIR/') || v.startsWith('${TMPDIR')) continue;
      deny(`the command writes '${v}', which cannot be resolved, and no run is active (A169): the lead edits no product file itself. Propose a light run with '/proofline run <text>', or write an allowed path literally (not through a variable or glob), for example > .agents/local/scratch/out.txt`);
    }
    const why = await nrPathOk(ctx, await relpath(ctx, v));
    if (why !== null) deny(`the command writes '${v}': ${why}`);
  }
}

// @ts-check
// `proofline doctor` in Node (D8, A232; the former bin/lib/doctor.sh): verifies the install and that each enforced rule is really enforced, with live probes in a throwaway
// repository (the project's own installed hooks and scripts are copied there). Prints PASS / WARN / FAIL lines and exits non-zero on any FAIL. It runs from the plugin's core
// (bin/proofline calls it in process, A233) for the project it was started in: a project whose own engine is broken or missing is still diagnosed. PL_HOME names the
// plugin checkout and PROOFLINE_VERSION its version. Text here is JavaScript text; the byte strings of the core (config values, command outputs) are decoded with `u`.
import { configStateText, worktreeConfigState } from './configmain.mjs';
import { accessSync, closeSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { loadavg, availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { agentCall } from './batch.mjs';
import { ciCheckResult, ciTaskCommandText } from './commands/checks.mjs';
import { Config } from './config.mjs';
import { configBasics } from './configbasics.mjs';
import { SHIPPED_GITHOOKS, clean as cleanText, cleanLines, codeAudit, githooksFolder, problemText, shaTolerant, shippedCode } from './codetrust.mjs';
import { cfgSet } from './configset.mjs';
import { contextRows, reportText } from './contextsize.mjs';
import { applyCommands, emptyKinds, proposeCommands } from './commandsprop.mjs';
import { discoverCommands, runWithTimeout } from './discover.mjs';
import { ProoflineError } from './errors.mjs';
import { emailOf, forbidden } from './githooks.mjs';
import { sha256File } from './hash.mjs';
import { leftoverWorktrees } from './leftover.mjs';
import { githubLabelsMissing, userScript } from './adapters/index.mjs';
import { isDir, isFile, skillFile, skillScript, skillsHome } from './paths.mjs';
import { strayRunFolders } from './runs.mjs';
import { eolText, nullDevice, realpathPosix, samePath } from './pathin.mjs';
import { detectPlatform, droppedNetVars, warnText } from './platform.mjs';
import * as proc from './proc.mjs';
import { codexConfigDir, codexTrust, permissionLine, sandboxPermission, trustStep } from './codexsandbox.mjs';
import { binOf, commandV } from './runtimedetect.mjs';
import { applyScale, proposeScale } from './scale.mjs';
import { cLocaleOf, envHas, projectCommandVars, trustedDefinition } from './commandenv.mjs';

/** @typedef {import('./context.mjs').Context} Context */

export const MANIFEST_REL = '.agents/.proofline-manifest';
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop', 'Stop'];
const HOOK_NAME = /proofline-hook[.]mjs/;

/** A byte string of the core (one char per byte) as the JavaScript text it holds. @param {string} s */
const u = (s) => Buffer.from(s, 'latin1').toString('utf8');
/** `head -n N` of a text and `tr '\n' ' '`: the first N lines joined by spaces; a space stays after the last one when more lines follow. @param {string} text @param {number} n */
export function headJoined(text, n) {
  const lines = text.replace(/\n+$/, '').split('\n');
  return lines.slice(0, n).join(' ') + (lines.length > n ? ' ' : '');
}

/**
 * `hook_has FILE EVENT`: does the JSON hook file wire a proofline-hook command to EVENT?
 * @param {string} file @param {string} event
 */
export function hookHas(file, event) {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    const g = (j && typeof j === 'object' ? j.hooks : null)?.[event];
    if (!Array.isArray(g)) return false;
    return g.some((/** @type {any} */ x) => Array.isArray(x?.hooks) && x.hooks.some((/** @type {any} */ h) => typeof h?.command === 'string' && HOOK_NAME.test(h.command)));
  } catch { return false; }
}

/** A matcher that matches every tool or event: absent, empty, `*` or `.*`. @param {unknown} m */
const wildMatcher = (m) => m === undefined || m === '' || m === '*' || m === '.*';
/** Claude Code reads a matcher as a regular expression; only this form is a plain list of names. @param {unknown} m */
const plainList = (m) => typeof m === 'string' && /^[a-zA-Z0-9_|]+$/.test(m);
/** The values a SessionStart matcher is compared with (the sources Claude Code names); the other events have no list to enumerate. */
const EVENT_SOURCES = /** @type {Record<string, string[]>} */ ({ SessionStart: ['startup', 'resume', 'clear', 'compact'] });

/**
 * A238 (user decision of 2026-11-08, A232): is a hook group's matcher at least as wide as the shipped one? A narrower matcher (a tool name that never fires, one tool of the
 * shipped list) leaves proofline's hook off for the rest while the file still names proofline-hook.mjs. Claude Code reads a matcher as a REGULAR EXPRESSION, so only the
 * plain form (letters, digits, `_` and `|`) is read as a list of names; any other matcher counts only when it is a wildcard or EXACTLY the shipped string, else it is
 * narrower or unknown (a regular expression that never matches looks like a list of every tool). A wildcard shipped matcher needs a wildcard, except for an event with a
 * known set of values (SessionStart sources): a plain list that names all of them is as wide.
 * @param {unknown} have the matcher of the group in the settings @param {unknown} want the matcher of the shipped fragment @param {string} [event]
 */
export function matcherCovers(have, want, event = '') {
  if (wildMatcher(have)) return true;
  if (wildMatcher(want)) {
    const all = EVENT_SOURCES[event];
    return all !== undefined && plainList(have) && all.every((n) => String(have).split('|').includes(n));
  }
  if (have === want) return true;
  return plainList(have) && plainList(want) && String(want).split('|').every((n) => String(have).split('|').includes(n));
}

/**
 * The hook command with the way it names the hook script normalised: `node "<dir>/.agents/hooks/proofline-hook.mjs" rest` for any directory spelling
 * (`$CLAUDE_PROJECT_DIR`, `${CLAUDE_PROJECT_DIR}`, an absolute or relative path), so a command compares with the shipped one by its shape, not by a substring.
 * @param {unknown} cmd @returns {string}
 */
export function hookCommandShape(cmd) {
  if (typeof cmd !== 'string') return '';
  // the directory part has no white space or shell metacharacter; the script path is quoted on both ends or on neither
  const dir = '(?:\\$CLAUDE_PROJECT_DIR|\\$\\{CLAUDE_PROJECT_DIR\\}|\\$\\(git rev-parse --show-toplevel\\)|[^\\s"\'$;&|`<>()\\\\#]*)';
  const re = new RegExp(`^node +(?:"${dir}/?\\.agents/hooks/proofline-hook\\.mjs"|${dir.replace('|\\$\\(git rev-parse --show-toplevel\\)', '')}/?\\.agents/hooks/proofline-hook\\.mjs)(?= |$)`);
  return cmd.replace(re, 'node <HOOK>');
}

/** One doctor record as written: every logical line cleaned on its own, every continuation line indented (so no field can start a verdict line at the left margin). @param {string} line */
export function recordText(line) {
  return line.split('\n').map((p, i) => (i === 0 ? cleanLines(p) : /^ {4}/.test(p) ? cleanLines(p) : `    ${cleanLines(p)}`)).join('\n');
}

/**
 * The foreign context hooks of one settings file (`doctor_foreign`): `[event, command text]` for every SessionStart and UserPromptSubmit command that is not proofline's. A command
 * that is not text makes the whole file count for nothing (the former jq program failed on it).
 * @param {string} file @returns {Array<[string, string]>}
 */
export function foreignHooks(file) {
  /** @type {Array<[string, string]>} */ const out = [];
  let j;
  try { j = JSON.parse(readFileSync(file, 'utf8')); } catch { return out; }
  const hooks = j && typeof j === 'object' && j.hooks && typeof j.hooks === 'object' ? j.hooks : {};
  if (Array.isArray(hooks)) return out;
  for (const e of Object.keys(hooks)) {
    if (e !== 'SessionStart' && e !== 'UserPromptSubmit') continue;
    const groups = hooks[e];
    if (!Array.isArray(groups)) continue;
    for (const grp of groups) {
      const hs = grp && typeof grp === 'object' && Array.isArray(grp.hooks) ? grp.hooks : [];
      for (const h of hs) {
        const c = h && typeof h === 'object' ? h.command : undefined;
        if (c !== undefined && c !== null && c !== false && typeof c !== 'string') return [];
        const cmd = typeof c === 'string' ? c : '';
        if (!HOOK_NAME.test(cmd)) out.push([e, cleanText(Array.from(cmd).slice(0, 80).join(''))]);
      }
    }
  }
  return out;
}

/** The version order of `sort -t. -k1,1n -k2,2n -k3,3n`: negative when A sorts first. @param {string} a @param {string} b */
function versionCompare(a, b) {
  const pa = a.split('.'); const pb = b.split('.');
  for (let i = 0; i < 3; i++) {
    const x = Number.parseInt(pa[i] ?? '', 10) || 0; const y = Number.parseInt(pb[i] ?? '', 10) || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** `node_status`: `ok:vX.Y.Z`, `old:vX.Y.Z` or `missing` for the `node` on the PATH. @param {NodeJS.ProcessEnv} env @param {string} cwd */
function nodeStatus(env, cwd) {
  const r = proc.run('node', ['--version'], { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] });
  const v = r.started && r.status === 0 ? eolText(r.stdout.toString('utf8')).replace(/\n+$/, '') : '';
  const n = v.startsWith('v') ? v.slice(1) : v;
  const maj = n.split('.')[0] ?? ''; const rest = n.includes('.') ? n.slice(n.indexOf('.') + 1) : n; const min = rest.split('.')[0] ?? '';
  if (!/^[0-9]+$/.test(`${maj}${min}`)) return 'missing';
  const M = Number(maj); const m = Number(min);
  return M > 22 || (M === 22 && m >= 13) ? `ok:${v}` : `old:${v}`;
}

/**
 * `doctor_load` (item 30): machine load above the core count, as one WARN text; '' when the load is fine or cannot be read. PROOFLINE_DOCTOR_LOAD and PROOFLINE_DOCTOR_CORES
 * override the readings (tests). The executable with the most processes is named (never its arguments).
 * @param {NodeJS.ProcessEnv} env @param {() => string} [topProcess] the name of the executable with the most processes
 */
export function loadWarning(env, topProcess = psTop) {
  let l = env.PROOFLINE_DOCTOR_LOAD ?? '';
  if (l === '') { const x = loadavg()[0]; l = Number.isFinite(x) && x >= 0 ? x.toFixed(2) : ''; }
  const c = env.PROOFLINE_DOCTOR_CORES ?? String(availableParallelism());
  if (!/^[0-9]+$/.test(c) || Number(c) === 0) return '';
  l = l.replace(/,/g, '.');
  if (l === '' || /[^0-9.]/.test(l)) return '';
  if (!(Number(l) > Number(c))) return '';
  const t = topProcess();
  return `load: machine load ${l} is above its ${c} cores${t !== '' ? `; the executable with the most processes: ${t}` : ''}. Hooks and tests slow down until it settles`;
}

/** The name of the executable that started the most processes (`ps -A -o comm=`). */
function psTop() {
  const r = proc.run('ps', ['-A', '-o', 'comm='], { stdio: ['ignore', 'pipe', 'ignore'] });
  if (!r.started || r.status !== 0) return '';
  /** @type {Map<string, number>} */ const count = new Map();
  for (const line of r.stdout.toString('utf8').split('\n')) {
    if (line === '') continue;
    const n = line.split('/').pop() ?? '';
    count.set(n, (count.get(n) ?? 0) + 1);
  }
  const rows = [...count].map(([n, c]) => `${c} ${n}`).sort((a, b) => (Number.parseInt(b, 10) - Number.parseInt(a, 10)) || (a < b ? 1 : a > b ? -1 : 0));
  return rows.length > 0 ? rows[0].slice(rows[0].indexOf(' ') + 1) : '';
}

/** A path as the file system resolves it, also when its last parts do not exist yet (the folder `.agents/githooks` before its files are placed). @param {string} p @returns {string} */
function realish(p) {
  try { return realpathPosix(p); } catch { /* the part that exists is resolved, the rest is appended */ }
  const parent = path.dirname(p);
  return parent === p ? p : path.join(realish(parent), path.basename(p));
}

/**
 * A238 (user decision of 2026-11-08, A233): the `core.hooksPath` git resolves for the repository at ROOT, from any scope, and whether it is proofline's folder
 * (`.agents/githooks`). The value is read EXPANDED BY GIT (`--type=path`: `~`, `~user`, `%(prefix)/`), so no spelling is guessed here; a relative result is resolved
 * against ROOT and both sides are compared as real paths (a symbolic link to the folder is the folder).
 * @param {(args: string[]) => { status: number | null, stdout: Buffer }} git a git call inside the repository @param {string} root
 * @returns {{ state: 'unset' } | { state: 'same' | 'other', value: string, scope: string, origin: string }}
 */
export function hooksPathState(git, root) {
  const r = git(['config', '--type=path', '-z', '--show-scope', '--show-origin', '--get', 'core.hooksPath']);
  if (r.status !== 0) return { state: 'unset' };
  const parts = r.stdout.toString('utf8').split('\0');
  if (parts.length < 3) return { state: 'unset' };
  const scope = parts[0]; const value = parts[2];
  const origin = parts[1].startsWith('file:') ? parts[1].slice(5) : parts[1].replace(/:$/, '');
  if (value === '') return { state: 'unset' };
  const same = samePath(realish(path.resolve(root, value)), realish(path.join(root, '.agents', 'githooks')));
  return { state: same ? 'same' : 'other', value, scope, origin };
}

/**
 * The text `init`/`upgrade` and `doctor` share for a `core.hooksPath` that is set to another folder: which path, from where, and what to do to use proofline's git hooks.
 * A global or system value keeps the wording of the former WARN (`a global/system git core.hooksPath`).
 * @param {string} value @param {string} [scope] @param {string} [origin]
 */
export function globalHookspathMessage(value, scope = 'global', origin = '') {
  // a path is data from a config file: no control character reaches the terminal or forges a line
  value = value.replace(/[\x00-\x1f\x7f]/g, '?'); origin = origin.replace(/[\x00-\x1f\x7f]/g, '?');
  const from = origin === 'command line' ? 'the git command line' : origin !== '' ? `${scope} git config ${origin}` : `${scope} git config`;
  const wide = scope === 'global' || scope === 'system';
  const lead = wide ? `a global/system git core.hooksPath ('${value}') exists (${from}) and is NOT overwritten` : `core.hooksPath is '${value}' (${from}) and is NOT overwritten`;
  return `${lead}; the proofline git hooks (.agents/githooks) are NOT active. To use them, run: git config --local core.hooksPath .agents/githooks${wide ? ' (this repository only; the global value stays and applies to your other repositories)' : ' (this replaces the value above), or chain them from that hook folder'}`;
}


export { SHIPPED_GITHOOKS, githooksFolder };

/** @param {string} p */
function isExecutable(p) { try { accessSync(p, constants.X_OK); return true; } catch { return false; } }
/** @param {string} p */
function nonEmpty(p) { try { return statSync(p).size > 0; } catch { return false; } }

/** Run a program with its standard output and error in one string (the shell's `2>&1`); the status is the program's. @param {string} program @param {string[]} args @param {import('./proc.mjs').ProcOptions} opt */
function runMerged(program, args, opt) {
  const r = proc.runMerged(program, args, opt);
  return { status: r.status, text: Buffer.from(r.text, 'latin1').toString('utf8') };
}

/**
 * The environment of a probe command (A249): an allowlist of what git and node need, HOME in the throwaway folder, no global or system git configuration, and nothing else:
 * no SSH_AUTH_SOCK, no tokens, no proxy or credential variable of the user, and no PROOFLINE_* switch.
 * @param {NodeJS.ProcessEnv} env @param {string} home
 */
export function probeEnv(env, home) {
  /** @type {NodeJS.ProcessEnv} */ const e = {};
  for (const [k, v] of Object.entries(env)) if (/^(PATH|LANG|LANGUAGE|LC_[A-Z]+|TZ|TMPDIR|SYSTEMROOT|COMSPEC|PATHEXT|USER|LOGNAME)$/.test(k)) e[k] = v;
  e.HOME = home; e.GIT_CONFIG_GLOBAL = nullDevice(); e.GIT_CONFIG_NOSYSTEM = '1'; e.GIT_TERMINAL_PROMPT = '0';
  e.PROOFLINE_NO_TTY = '1';
  return e;
}

/**
 * A396: the doctor line of the GitHub state labels, or null (another adapter, a project's own script, or gh cannot tell). @param {Context} ctx
 * @returns {{ ok: boolean, text: string } | null}
 */
export function labelsLine(ctx) {
  if (ctx.config().get('tasks.adapter', 'markdown') !== 'github' || userScript(ctx.controlRoot, 'github') !== '') return null;
  const missing = githubLabelsMissing(ctx, 10000);
  if (missing === null) return null;
  if (missing.length === 0) return { ok: true, text: 'labels: the repository has the six proofline:<state> labels the GitHub task adapter sets' };
  return { ok: false, text: `labels: the repository lacks ${missing.join(' ')}; the GitHub task adapter creates them at its first label write when gh may (write access), else every state change is dropped. Create them now: ${missing.map((l) => `gh label create ${l}`).join('; ')}` };
}

class Doctor {
  /** @param {Context} ctx */
  constructor(ctx) {
    this.ctx = ctx;
    this.root = ctx.root;
    this.agent = `${ctx.root}/.agents/scripts/agent.sh`;
    this.plHome = ctx.env.PL_HOME ?? '';
    this.version = ctx.env.PROOFLINE_VERSION ?? '';
    this.home = ctx.env.HOME ?? '';
    this.fails = 0; this.warns = 0;
    this.runtimes = '';
    /** @type {boolean} */ this.hooksSame = false; this.skipNoted = false;
    /** @type {Set<string> | undefined} */ this.hookSaid = undefined;
    /** @type {{ problems: import('./codetrust.mjs').CodeProblem[], unreadable: boolean } | undefined} */ this.code = undefined;
    /** @type {Config} */ this.cfg = Config.load(this.cfgFile);   // A468: the resolver's file (for an unconfirmed worktree its own, for the report only)
  }

  /** @param {string} line */
  write(line) {
    // a record is the first line plus the continuation lines the writer's own callers add (an indented report): each logical line is cleaned on its own, and a continuation
    // is always indented, so no line break inside a field can start a standalone verdict line at the left margin
    this.ctx.io.stdout.write(Buffer.from(`${recordText(line)}\n`, 'utf8'));
  } // every line: repository text (a hook command, a folder name, a JSON error, a relayed core line) never reaches the terminal as an escape sequence
  /** @param {string} m */ pass(m) { this.write(`PASS ${m}`); }
  /** @param {string} m */ warn(m) { this.write(`WARN ${m}`); this.warns++; }
  /** @param {string} m */ fail(m) { this.write(`FAIL ${m}`); this.fails++; }

  /** `cfg_val`: the value of a key, or the default when absent or empty. @param {string} key @param {string} [def] */
  val(key, def = '') { return u(this.cfg.get(key, Buffer.from(def, 'utf8').toString('latin1'))); }
  /** @param {string[]} args */
  git(args) { return proc.run('git', ['-C', this.root, ...args], { cwd: this.ctx.cwd, env: this.ctx.env, stdio: ['ignore', 'pipe', 'ignore'] }); }
  /** @param {string[]} args */
  gitOut(args) { const r = this.git(args); return r.status === 0 ? r.stdout.toString('utf8').replace(/\n+$/, '') : ''; }
  /** @param {string} rt */
  hasRuntime(rt) { return ` ${this.runtimes} `.includes(` ${rt} `); }

  /** `manifest_meta KEY` @param {string} key */
  manifestMeta(key) {
    let text;
    try { text = readFileSync(`${this.root}/${MANIFEST_REL}`, 'utf8'); } catch { return ''; }
    for (const l of text.split('\n')) { const m = new RegExp(`^# ${key}: *(.*)$`).exec(l); if (m) return m[1]; }
    return '';
  }

  /**
   * A396: with tasks.adapter github (built in), the six `proofline:<state>` labels the repository lacks are a warning with the commands that make them (the adapter also
   * makes them at its first label write, when gh may). Nothing is said when gh cannot tell (not installed, not logged in, offline): the platform line covers the tool.
   */
  /**
   * The config file doctor reads (A468): the resolver's; for a run worktree whose main tree cannot be confirmed (A454) the root's own, only so that the report can say what
   * is installed beside its FAIL line (doctor decides nothing).
   */
  get cfgFile() { try { return this.ctx.configFile; } catch (e) { if (unconfirmed(e)) return `${this.root}/.agents/config.yaml`; throw e; } }

  /** A468: a run worktree whose own config is missing or differs from the main tree's (the one its run reads) is a WARN that names the keys (printable names only), never a value. */
  doctorWorktreeConfig() {
    const t = configStateText(worktreeConfigState(this.ctx));
    if (t !== '') this.warn(`config: ${t}`);
  }

  doctorLabels() {
    const l = labelsLine(this.ctx);
    if (l !== null) { if (l.ok) this.pass(l.text); else this.warn(l.text); }
  }

  /** A344: run folders without RUN.yaml are not runs; they are reported with the remedy. */
  doctorStrayRuns() {
    for (const d of strayRunFolders(this.ctx)) this.warn(`runs: ${d} has no RUN.yaml, so it is not a run (a role wrote there from the wrong directory, or a cleanup was cut short); remove it: rm -rf ${d}`);
  }

  doctorPlatform() {
    const info = detectPlatform(this.ctx);
    const text = warnText(info);
    const p = info.platform; const c = info.cli; const w = u(info.web);
    const src = info.source === 'config' ? 'config: git.platform' : info.source === 'env' ? 'env: PROOFLINE_PLATFORM' : 'auto: origin URL';
    if (info.url === '') {
      this.warn('platform: the project has no origin remote yet, so the platform is unknown; with one, proofline detects GitHub, GitLab, Azure DevOps and Bitbucket from its address');
      return;
    }
    const lw = u(text).replace(/\n+$/, '');
    if (lw !== '') this.warn(`platform: ${lw.replace(/^warning: /, '')}`);
    const tool = p === 'gitlab' ? 'glab' : p === 'azure' ? 'az' : 'gh';
    if (p === 'github' && c === 'gh') this.pass(`platform: github (source ${src}), tool gh installed; merge rule: proofline opens and merges the pull request, every check must be green, and a pull request without checks is merged only after build and test pass in a clean copy (verified locally, no CI)`);
    else if (p === 'gitlab' && c === 'glab') this.pass(`platform: gitlab (source ${src}), tool glab installed; merge rule: proofline opens and merges the merge request, the pipeline must be green, and a merge request without a pipeline is merged only after build and test pass in a clean copy (verified locally, no CI)`);
    else if (p === 'azure' && c === 'az') this.pass(`platform: azure devops (source ${src}), tool az installed; merge rule: proofline opens and merges the pull request, every build policy must be approved, and a pull request without one is merged only after build and test pass in a clean copy (verified locally, no CI)`);
    else if (p === 'github' || p === 'gitlab' || p === 'azure') this.warn(`platform: ${p} (source ${src}), but its tool (${tool}) is not installed; merge rule: manual. proofline pushes the branch and prints the pull request address (${w}); YOU open and merge it`);
    else if (p === 'bitbucket') this.warn(`platform: bitbucket (source ${src}); merge rule: manual. proofline has no adapter: it pushes the branch and prints the pull request address (${w}); YOU open and merge it`);
    else this.warn(`platform: not recognized (${w !== '' ? w : 'the origin address'}; source ${src}; a private host is named with git.platform and git.platform_host in .agents/config.yaml); merge rule: manual. proofline pushes the branch and prints the manual steps; YOU open and merge the pull request`);
  }

  doctorContext() {
    let text = '';
    try { text = reportText(contextRows('project', this.root, this.ctx.env.PL_HOME || this.root)); } catch { text = ''; }
    text = text.replace(/\n+$/, '');
    if (text === '') { this.warn('context: the size of the text loaded into every session could not be measured'); return; }
    this.pass(text.split('\n').map((l, i) => (i === 0 ? l.replace(/^ */, '') : `    ${l}`)).join('\n'));
  }

  doctorRules() {
    if (!isFile(this.agent) || !this.mayRunProjectCode('the config check, the approval timing, the rules report, the time limits and the lead model check were')) return;
    const r = agentCall(this.ctx, ['rules', 'report']);
    if (r.status !== 0) return;
    const out = u(r.out).replace(/\n+$/, '');
    if (out === 'project rules: none') return;
    if (/\(OVER\)|^ {2}(merge|ask the user|remove):/m.test(out)) this.warn(out.split('\n').map((l, i) => (i === 0 ? l.replace(/^ */, '') : `    ${l}`)).join('\n'));
    else this.pass(out.split('\n')[0] ?? '');
  }

  doctorIdentity() {
    const ae = emailOf(this.ctx, 'GIT_AUTHOR_IDENT'); const ce = emailOf(this.ctx, 'GIT_COMMITTER_IDENT');
    if (ae === '' || ce === '') { this.warn('identity: git has no commit identity here; set a repository-local one (git config --local user.email ...)'); return; }
    const src = this.gitOut(['config', '--local', '--get', 'user.email']) !== '' ? 'repository-local config'
      : (this.ctx.env.GIT_AUTHOR_EMAIL ?? '') !== '' ? 'GIT_AUTHOR_EMAIL environment' : 'global or system config (consider a repository-local identity)';
    const config = readFileSync(this.cfgFile, 'latin1');
    let bad = '';
    if (forbidden(this.ctx, config, ae)) bad = 'author';
    if (forbidden(this.ctx, config, ce)) bad = `${bad !== '' ? `${bad} and ` : ''}committer`;
    if (bad !== '') this.fail(`identity: the ${bad} identity (${src}) matches git.forbidden_identities; the pre-commit hook will block commits. Set another identity: git config --local user.email ...`);
    else this.pass(`identity: commits use ${this.gitOut(['var', 'GIT_AUTHOR_IDENT']).split('\n')[0].replace(/ [0-9]* [-+][0-9]*$/, '')} from ${src}; no git.forbidden_identities match`);
    // A389 (issue #376): a repository-local user.name that is not the global one is what a stray `git config user.name ...` of a test or tool leaves behind; every commit here carries it
    const localName = this.gitOut(['config', '--local', '--get', 'user.name']);
    const globalName = localName === '' ? '' : this.gitOut(['config', '--global', '--get', 'user.name']);
    if (localName !== '' && globalName !== '' && localName !== globalName) {
      this.warn(`identity: the repository-local user.name '${localName}' differs from the global user.name '${globalName}'; every commit in this repository is authored as '${localName}'. If you did not set it (a test or a tool can), restore the global one: git config --local --unset user.name`);
    }
  }

  /**
   * Live probes in a throwaway repository. They run the SHIPPED hooks and scripts (copied from the plugin), never the project's own: a cloned repository controls its
   * `.agents` code, and the probe would run it as the user (A249). When the project's code is not the shipped copy the probes are skipped, with the reason.
   */
  doctorProbes() {
    const env = this.ctx.env;
    if (env.PROOFLINE_DOCTOR_PROBES === '0') { this.warn('probes: skipped (PROOFLINE_DOCTOR_PROBES=0)'); return; }
    const bad = this.untrustedCode(true);
    if (bad === null) { this.warn('probes: skipped, the shipped hooks and scripts could not be read from the proofline plugin'); return; }
    if (bad.length > 0) {
      this.warn(`probes: skipped, because the project's own hooks or scripts are not proofline's shipped copy (${bad.slice(0, 3).map((p) => problemText(p)).join('; ')}${bad.length > 3 ? '; and more' : ''}); the probes would test or run code from the repository. Review them; if you did not edit them, run: proofline upgrade`);
      return;
    }
    let PD;
    try { PD = mkdtempSync(path.join(tmpdir(), 'proofline-doctor.')); } catch { this.warn('probes: cannot create a temp directory'); return; }
    const cleanup = () => { try { rmSync(PD, { recursive: true, force: true }); } catch { /* gone */ } };
    process.once('exit', cleanup);
    try { this.probes(PD, env); } finally { cleanup(); process.removeListener('exit', cleanup); }
  }

  /** @param {string} PD @param {NodeJS.ProcessEnv} env */
  probes(PD, env) {
    const repo = `${PD}/repo`; const remote = `${PD}/remote.git`;
    mkdirSync(repo, { recursive: true }); mkdirSync(remote, { recursive: true });
    const clean = probeEnv(env, PD);
    const init = (/** @type {string[]} */ a) => proc.run('git', a, { env: clean, stdio: 'ignore' }).status === 0;
    if (!(init(['init', '-q', '--bare', remote]) && init(['init', '-q', repo]))) { this.warn('probes: git init failed'); return; }
    // the throwaway repository is built from SHIPPED files only (the plugin's control-plane folder: scripts, git hooks, roles, owns.conf, the default config.yaml, templates; and the
    // Node hook tree), never from the project's `.agents`: a committed symbolic link (a config.yaml that points at a file outside the project) would otherwise let the probe's
    // config edits write through it. Nothing is dereferenced and nothing of the project is copied.
    const shippedAgents = `${this.plHome}/control-plane/agents`;
    try { cpSync(shippedAgents, `${repo}/.agents`, { recursive: true, filter: (src) => !/\/(skills|runs|local)$/.test(src) }); } catch { this.warn('probes: skipped, the shipped control-plane files could not be copied'); return; }
    for (const [rel, abs] of shippedCode(this.plHome)) {
      if (!rel.startsWith('.agents/hooks/')) continue;
      try { mkdirSync(path.dirname(`${repo}/${rel}`), { recursive: true }); cpSync(abs, `${repo}/${rel}`); } catch { this.warn(`probes: could not place the shipped ${cleanText(rel)}`); return; }
    }
    const pc = `${repo}/.agents/config.yaml`;
    const pe = clean;
    /** @param {string[]} a @param {NodeJS.ProcessEnv} [e] */
    const pg = (a, e = pe) => proc.run('git', a, { cwd: repo, env: e, stdio: ['ignore', 'ignore', 'pipe'] });
    /** @param {Buffer} b */
    const firstLine = (b) => b.toString('utf8').split('\n')[0] ?? '';
    pg(['config', 'user.name', 'probe']); pg(['config', 'user.email', 'probe@ok.invalid']); pg(['config', 'commit.gpgsign', 'false']);
    if (pg(['commit', '-q', '--allow-empty', '-m', 'init']).status !== 0) { this.warn('probes: could not create the probe commit'); return; }
    pg(['config', 'core.hooksPath', '.agents/githooks']);
    cfgSet(pc, 'git.protected_branches', ''); cfgSet(pc, 'git.forbidden_identities', '*@blocked.invalid');

    pg(['config', 'user.email', 'x@blocked.invalid']);
    let r = pg(['commit', '-q', '--allow-empty', '-m', 'probe']);
    if (r.status === 0) this.fail('probe: the pre-commit identity guard let a forbidden identity commit');
    else if (r.stderr.toString('utf8').includes('git.forbidden_identities')) this.pass('probe: pre-commit blocks a forbidden identity (names git.forbidden_identities)');
    else this.fail(`probe: pre-commit blocked the commit for another reason: ${firstLine(r.stderr)}`);
    pg(['config', 'user.email', 'probe@ok.invalid']);
    r = pg(['commit', '-q', '--allow-empty', '-m', 'probe2']);
    if (r.status === 0) this.pass('probe: pre-commit lets other identities commit');
    else this.fail(`probe: pre-commit blocks a legitimate commit: ${firstLine(r.stderr)}`);

    cfgSet(pc, 'git.push_requires_approval', 'false'); cfgSet(pc, 'git.protected_branches', 'probe-protected');
    const push = (/** @type {string} */ branch, /** @type {NodeJS.ProcessEnv} */ e = pe) => pg(['push', '-q', remote, `HEAD:refs/heads/${branch}`], e).status === 0;
    if (push('probe-protected')) this.fail('probe: pre-push let an agent push to a protected branch');
    else if (push('probe-open')) this.pass('probe: pre-push blocks a protected branch and allows others');
    else this.fail('probe: pre-push blocks an unprotected branch although push approval is off');
    cfgSet(pc, 'git.push_requires_approval', 'true'); cfgSet(pc, 'git.protected_branches', '');
    if (push('probe-other')) this.fail('probe: pre-push let an agent push without approval');
    else this.pass('probe: pre-push blocks a push without approval');
    // human detection: agent session markers decide, not a terminal (no TTY here; the markers are cleared or set)
    const human = { ...pe };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'AGENT_ROLE', 'PROOFLINE_NO_TTY', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CODEX_CI', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID']) delete human[k];
    const agent = { ...pe }; for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'AGENT_ROLE', 'PROOFLINE_NO_TTY']) delete agent[k];
    agent.CLAUDECODE = '1';
    if (push('probe-human', human) && !push('probe-agent', agent)) this.pass('probe: a push without a terminal or agent markers passes as a human; one with agent markers is blocked');
    else this.fail('probe: human detection is wrong (a push without agent markers must pass, one with CLAUDECODE set must be blocked)');

    if (commandV('node', env) === null) { this.warn('probe: runtime hooks not probed (the hook needs node)'); return; }
    const hook = `${repo}/.agents/hooks/proofline-hook.mjs`;
    mkdirSync(`${repo}/.agents/local`, { recursive: true }); mkdirSync(`${repo}/src`, { recursive: true });
    const he = { ...pe }; delete he.AGENT_ROLE; he.CLAUDE_PROJECT_DIR = repo; he.PROOFLINE_NO_TTY = '1';
    /** @param {string} rt @param {string} json */
    const hookDenies = (rt, json) => {
      const o = proc.run('node', [hook, 'pretool', rt], { cwd: repo, env: he, input: json, stdio: ['pipe', 'pipe', 'ignore'] });
      return o.stdout.toString('utf8').includes('"permissionDecision":"deny"');
    };
    const tool = (/** @type {string} */ name, /** @type {object} */ input) => JSON.stringify({ hook_event_name: 'PreToolUse', cwd: repo, tool_name: name, tool_input: input });
    const editJson = tool('Edit', { file_path: `${repo}/src/probe.js` });
    writeFileSync(`${repo}/.agents/local/ACTIVE_RUN`, 'DOCTOR-1\n');
    if (this.hasRuntime('claude')) {
      if (hookDenies('claude', editJson)) this.pass('probe: the Claude PreToolUse hook denies a lead edit of product code during a run');
      else this.fail('probe: the Claude PreToolUse hook did not deny a lead edit during an active run');
    }
    if (this.hasRuntime('codex')) {
      if (hookDenies('codex', tool('Bash', { command: 'printf x > src/probe.js' }))) this.pass('probe: the Codex PreToolUse hook denies a lead shell write during a run');
      else this.fail('probe: the Codex PreToolUse hook did not deny a lead shell write during an active run');
    }
    writeFileSync(`${repo}/.agents/local/ACTIVE_RUN`, '');
    // A169: the lead's ban on product files holds without a run too; a task file stays writable
    const taskJson = tool('Write', { file_path: `${repo}/.agents/tasks/probe.md` });
    if (!hookDenies('claude', editJson)) this.fail('probe: the PreToolUse hook did not deny a lead edit of product code although no run is active (A169)');
    else if (hookDenies('claude', taskJson)) this.fail('probe: the PreToolUse hook denies a task file without an active run');
    else this.pass('probe: without an active run the PreToolUse hook denies a lead product edit and lets a task file through');
  }

  /** Foreign context sources (WARN only, never FAIL): hooks that add context to the prompt and skills whose name overlaps a proofline method skill. */
  doctorForeign() {
    const home = this.home;
    /** @param {string} dir @returns {string[]} */
    const subdirs = (dir) => { try { return readdirSync(dir).filter((n) => !n.startsWith('.')).sort().map((n) => `${dir}/${n}`); } catch { return []; } };
    const cacheDirs = (/** @type {string} */ tail) => subdirs(`${home}/.claude/plugins/cache`).flatMap((a) => subdirs(a)).flatMap((b) => subdirs(b)).map((c) => `${c}/${tail}`);
    const files = [`${this.root}/.claude/settings.json`, `${this.root}/.claude/settings.local.json`, `${home}/.claude/settings.json`, ...cacheDirs('hooks/hooks.json')];
    for (const f of files) {
      if (!isFile(f)) continue;
      if (f.includes('/plugins/cache/proofline/')) continue;
      const label = cleanText(f.startsWith(`${home}/`) ? f.slice(home.length + 1) : f);
      const rows = foreignHooks(f).map(([e, c]) => `WARN foreign hook: ${e} in ${label} may add context to the prompt: ${c}`);
      if (rows.length === 0) continue;
      for (const row of rows) this.write(row);
      this.warns += rows.length;
    }
    const skillDirs = [...subdirs(`${home}/.claude/skills`), ...subdirs(`${this.root}/.claude/skills`), ...cacheDirs('skills').flatMap((d) => subdirs(d))];
    for (const d of skillDirs) {
      if (!isDir(d)) continue;
      if (d.includes('/plugins/cache/proofline/')) continue;
      const n = d.slice(d.lastIndexOf('/') + 1);
      if (n.startsWith('proofline')) continue;
      if (isDir(`${this.root}/.agents/skills/${n}`)) continue;
      if (!/(^|-)(tdd|debug|debugging|review|plan|planning|plans|ui-audit)(-|$)|test-driven/.test(n)) continue;
      this.warn(`overlapping skill: ${cleanText(n)} (${cleanText(d.split('/').slice(0, -2).join('/'))}) overlaps a proofline method skill; during a run proofline's own skill is used`);
    }
  }

  /** 0.0.26: the language runtimes the project's CI specifies against the ones installed here (WARN only). */
  doctorToolchain() {
    const home = skillsHome(this.ctx, 'plugin');   // the plugin's own copy (PL_HOME), never a project's
    if (this.plHome === '' || !isFile(skillFile(home, 'verify-proof', 'runtime-versions.mjs'))) return;
    const r = proc.run(process.execPath, [skillScript(home, 'verify-proof', 'runtime-versions.mjs')], { cwd: this.root, env: this.ctx.env, stdio: ['ignore', 'pipe', 'ignore'] });
    if (r.status !== 0) return;
    /** @type {any} */ let defn = null;
    try { defn = JSON.parse(readFileSync(`${this.plHome}/control-plane/agents/ecosystems.json`, 'utf8')); } catch { defn = null; }
    for (const line of r.stdout.toString('utf8').split('\n')) {
      const f = line.split(/[ \t]+/).filter((x) => x !== '');
      if (f[0] !== 'runtime:') continue;
      const n = f[1] ?? '';
      if (n === 'none') continue;
      const strip = (/** @type {string|undefined} */ v, /** @type {string} */ p) => { const s = v ?? ''; return s.startsWith(p) ? s.slice(p.length) : s; };
      const l = strip(f[2], 'local='); const c = strip(f[3], 'ci='); const src = strip(f[4], 'source='); const st = strip(f[5], 'status=');
      let unit = 'major';
      if (defn) {
        const eco = (defn.ecosystems ?? []).find((/** @type {any} */ e) => e?.runtime?.name === n);
        if (eco) unit = String(eco.runtime.compare ?? '') === '1' ? 'major' : 'major.minor';
      }
      const inst = strip(f[6], 'installed=');
      // A279: the tool is installed, but the version CI/the project pins is not (its version command fails): installed versions come from the definition's list command
      if (inst !== '' && st === 'mismatch') this.warn(`toolchain ${n}: ${c} (${src}) is not installed here; installed: ${inst.replace(/,/g, ', ')}, so a green local run may not hold in CI`);
      else if (l === 'missing') this.warn(`toolchain ${n}: not installed here${c === 'none' ? '' : `, CI specifies ${c} (${src})`}`);
      else if (st === 'mismatch') this.warn(`toolchain ${n}: local ${l}, CI specifies ${c} (${src}); the ${unit} version differs, so a green local run may not hold in CI`);
      else if (c === 'none') this.pass(`toolchain ${n}: local ${l} (no CI-specified version found)`);
      else if (st === 'match') this.pass(`toolchain ${n}: local ${l} matches CI ${c} (${src})`);
      else this.pass(`toolchain ${n}: local ${l}, CI specifies ${c} (${src}), not comparable`);
    }
  }

  /** A174: the review risk paths and the dependency signal read .agents/ecosystems.json; a missing, empty or invalid definition would silently shrink them, so doctor FAILs (A245: no tsv, no sh reader). */
  doctorEcosystems() {
    const j = `${this.root}/.agents/ecosystems.json`; const m = `${this.root}/.agents/ecosystems.mjs`;
    if (!nonEmpty(j)) { this.fail('ecosystems: .agents/ecosystems.json is missing or empty, so the risky-path and dependency sets are empty (run: proofline upgrade)'); return; }
    try { JSON.parse(readFileSync(j, 'utf8')); } catch { this.fail('ecosystems: .agents/ecosystems.json is not valid JSON (run: proofline upgrade)'); return; }
    if (!isFile(m)) { this.fail('ecosystems: .agents/ecosystems.mjs is missing, so the definition cannot be read (run: proofline upgrade)'); return; }
    if (!this.mayRunProjectCode('the config check, the approval timing, the rules report, the time limits and the lead model check were')) return;
    const o = runMerged(process.execPath, [m, 'check'], { cwd: this.ctx.cwd, env: this.ctx.env });
    if (o.status === 0) this.pass('ecosystems: .agents/ecosystems.json is a valid definition');
    else this.fail(`ecosystems: ${headJoined(o.text, 2)} (run: proofline upgrade)`);
  }

  /**
   * A453 (issue 486): the `command_env` variables the control plane adds to the project's commands and to the role runtimes (read-only; nothing is printed for a project whose
   * ecosystems carry none). A variable the user already set is kept and named; beside a C or POSIX locale nothing is added, and that is a WARN.
   */
  doctorCommandEnv() {
    // the main tree's .agents/ecosystems.json through the trusted resolution the project's own core uses (commandenv.mjs trustedDefinition), never the plugin's copy beside this doctor
    const p = projectCommandVars(this.root, trustedDefinition(this.ctx));
    for (const r of p.refused) this.warn(`command environment: ${r} of ecosystems.json is not a language variable proofline accepts, so it is never added (A453)`);
    if (p.vars.length === 0) return;
    const named = p.vars.map(([k, v]) => `${k}=${v}`).join(' ');
    const loc = cLocaleOf(this.ctx.env);
    if (loc !== '') { this.warn(`command environment: ${named} (ecosystems: ${p.ids.join(' ')}) is NOT added, because your environment holds ${loc} and the two together are not safe (A453); unset it to get English tool output`); return; }
    const added = p.vars.filter(([k]) => !envHas(this.ctx.env, k));
    const kept = p.vars.filter(([k]) => envHas(this.ctx.env, k));
    this.pass(`command environment: ${added.length === 0 ? 'nothing' : added.map(([k, v]) => `${k}=${v}`).join(' ')} added to the project's commands and the roles' runtimes (ecosystems: ${p.ids.join(' ')})${kept.length === 0 ? '' : `; kept your own ${kept.map(([k]) => k).join(' ')}`}`);
  }

  doctorVersion() {
    const inst = this.val('proofline_version', '');
    if (inst === '') return;
    if (inst === this.version) { this.pass(`version: plugin and project install are both ${inst}`); return; }
    if (versionCompare(inst, this.version) < 0) this.warn(`version: plugin ${this.version}, project install ${inst}; the project is older. Next step: /proofline upgrade`);
    else this.warn(`version: plugin ${this.version}, project install ${inst}; the project is newer than the plugin. Next step: update the plugin`);
  }

  doctorTools() {
    const env = this.ctx.env;
    const ag = commandV('ast-grep', env); const rtk = commandV('rtk', env);
    const a = ag !== null ? `ast-grep installed (${ag})` : 'ast-grep not installed (rg/grep are used)';
    const r = rtk !== null ? `rtk installed (${rtk}); evidence commands run with RTK_DISABLED=1 (rtk configuration docs)` : 'rtk not installed';
    this.pass(`tools: ${a}; ${r}`);
  }

  doctorNode() {
    const s = nodeStatus(this.ctx.env, this.ctx.cwd);
    if (s.startsWith('ok:')) this.pass(`node: ${s.slice(3)} (Node 22.13 or newer is a runtime requirement)`);
    else if (s.startsWith('old:')) this.warn(`node: ${s.slice(4)} is older than 22.13; the commands that run in Node exit non-zero and the guards that need them deny (install Node 22.13 or newer)`);
    else this.fail('node: not found on PATH; proofline needs Node 22.13 or newer (the commands that run in Node exit 127 and the guards that need them deny; install it)');
  }

  doctorEngine() {
    if (!isFile(`${this.root}/.agents/scripts/proofline-core.mjs`) || !isDir(`${this.root}/.agents/scripts/core`)) {
      this.fail('engine: .agents/scripts/proofline-core.mjs or .agents/scripts/core/ is missing, so the moved commands cannot run in Node 22.13 or newer and exit 127 (run: proofline upgrade)');
      return;
    }
    // a shipped code file that is gone is no hostile code (nothing to run) but a broken install, and a manifest that does not list it (a committed one can omit the row) would show only
    // 'differ': name it here. The git hooks are reported by doctorGitHooks. A missing skill script is a WARN (a skill the project removed is its choice), the rest a FAIL.
    const gone = (this.code?.problems ?? []).filter((p) => p.kind === 'missing' && !p.rel.startsWith('.agents/githooks'));
    const core = gone.filter((p) => !p.rel.startsWith('.agents/skills/')); const skills = gone.filter((p) => p.rel.startsWith('.agents/skills/'));
    const names = (/** @type {import('./codetrust.mjs').CodeProblem[]} */ l) => `${l.slice(0, 4).map((p) => cleanText(p.rel)).join(', ')}${l.length > 4 ? ` and ${l.length - 4} more` : ''}`;
    if (core.length > 0) this.fail(`engine: ${core.length} file(s) proofline ships are missing from .agents (${names(core)}); the commands that need them fail (run: proofline upgrade)`);
    if (skills.length > 0) this.warn(`engine: ${skills.length} skill script(s) proofline ships are missing (${names(skills)}); the skill steps that start them fail (run: proofline upgrade)`);
    if (core.length === 0) this.pass('engine: the commands run in Node');
  }

  doctorManifest() {
    const mf = `${this.root}/${MANIFEST_REL}`;
    if (!isFile(mf)) { this.warn(`manifest: ${MANIFEST_REL} missing; upgrade cannot tell your edits from proofline's files`); return; }
    const critical = (/** @type {string} */ p) => ['.agents/scripts/agent.sh', '.agents/scripts/dispatch.sh', '.agents/scripts/proofline-core.mjs', '.agents/owns.conf', '.agents/roles/owns.conf', '.agents/tools.conf', '.agents/roles.conf'].includes(p)
      || ['.agents/scripts/core/', '.agents/githooks/', '.agents/hooks/', '.agents/skills/proofline-lead/'].some((d) => p.startsWith(d));
    let bad = 0; let gone = 0; /** @type {string[]} */ const crit = [];
    for (const line of readFileSync(mf, 'utf8').split('\n')) {
      if (line.startsWith('#') || line.trim() === '') continue;
      const m = /^[ \t]*([^ \t]*)[ \t]*(.*?)[ \t]*$/.exec(line);
      const sum = m?.[1] ?? ''; const rel = m?.[2] ?? '';
      if (!existsSync(`${this.root}/${rel}`)) {
        if (critical(rel)) crit.push(rel); else gone++;
      } else if (shaTolerant(`${this.root}/${rel}`, rel) !== sum) bad++;
    }
    // A249: a code file the manifest does not list was kept as the user's (the installer records only what it installed); it cannot pass as matching
    {
      const listed = new Set(readFileSync(mf, 'utf8').split('\n').filter((l) => !l.startsWith('#') && l.trim() !== '').map((l) => (/^[ \t]*[^ \t]*[ \t]*(.*?)[ \t]*$/.exec(l)?.[1] ?? '')));
      for (const rel of shippedCode(this.plHome).keys()) if (!rel.startsWith('.agents/hooks/') && !listed.has(rel)) bad++;
    }
    for (const c of crit) this.fail(`manifest: required control-plane file missing: ${c} (run: proofline upgrade)`);
    if (gone > 0) this.warn(`manifest: ${gone} installed file(s) are missing (proofline upgrade restores them)`);
    if (bad > 0) this.warn(`manifest: ${bad} installed file(s) differ from the installed version (modified by you; upgrade keeps them)`);
    if (gone === 0 && bad === 0 && crit.length === 0) this.pass('manifest: every installed file matches');
  }

  /**
   * A249: the problems that make the project's code something doctor must not RUN: a link, a file that differs from the shipped one, a file proofline does not ship in a
   * code folder. (A staged or committed difference does not change what is on disk now; it is reported, not a reason to skip.) An unreadable shipped tree is untrusted too.
   * @param {boolean} [withGitHooks] also the git hooks (the probes: they test the project's lock; the sections never start a git hook)
   * @returns {import('./codetrust.mjs').CodeProblem[] | null} null when the shipped tree could not be read
   */
  untrustedCode(withGitHooks = false) {
    if (this.code === undefined || this.code.unreadable) return null;
    return this.code.problems.filter((p) => (withGitHooks || !p.rel.startsWith('.agents/githooks')) && (p.kind === 'link' || p.kind === 'differs' || (p.kind === 'extra' && !p.rel.startsWith('.agents/githooks'))));
  }

  /** @param {string} what the sections that need the project's scripts @returns {boolean} true when the project's scripts may be run; otherwise says once why not */
  mayRunProjectCode(what) {
    const bad = this.untrustedCode();
    if (bad !== null && bad.length === 0) return true;
    if (!this.skipNoted) {
      this.skipNoted = true;
      this.warn(`doctor: ${what} not run, because the project's own scripts and hooks under .agents are ${bad === null ? 'not comparable with the shipped copies (the proofline plugin could not be read)' : `not proofline's shipped copy (${bad.slice(0, 3).map((p) => problemText(p)).join('; ')}${bad.length > 3 ? '; and more' : ''})`}, and running them would run code from the repository. Review them; if you did not edit them, run: proofline upgrade`);
    }
    return false;
  }

  doctorGitHooks() {
    const st = hooksPathState((a) => this.git(a), this.root);
    this.hooksSame = st.state === 'same';
    /** the git hook problems this section prints itself: doctorCode leaves out exactly these and never anything else (a problem nobody prints would be hidden) @type {Set<string>} */
    const said = this.hookSaid = new Set();
    // A249: the code the hooks load, compared with the SHIPPED copies (working file sha256, index and HEAD blobs); never with the manifest, which a cloned repository writes (audited once, in report())
    if (this.code === undefined) this.code = codeAudit(this.root, this.plHome, this.ctx.env);
    if (st.state === 'same') {
      let ok = true;
      const folder = githooksFolder(this.root);
      if (folder.unsafe !== '') { this.hookSaid.add('*'); this.fail(`git hooks: ${folder.unsafe} is a symbolic link or not a folder; git would run whatever it points to. Replace it with the real folder: proofline init`); ok = false; }
      else {
        for (const h of SHIPPED_GITHOOKS) {
          const f = `${this.root}/.agents/githooks/${h}`;
          const e = folder.entries.find((x) => x.name === h);
          if (e === undefined || !isExecutable(f)) { said.add(`.agents/githooks/${h}`); this.fail(`git hooks: .agents/githooks/${h} is missing or not executable`); ok = false; continue; }
          if (e.kind !== 'file') { said.add(`.agents/githooks/${h}`); this.fail(`git hooks: .agents/githooks/${h} is ${e.kind === 'symlink' ? 'a symbolic link' : 'not a regular file'}; git would run its target. Replace it with proofline's copy: delete it and run proofline init`); ok = false; continue; }
          if (this.code.unreadable) { this.warn(`git hooks: the shipped ${h} could not be read, so .agents/githooks/${h} was not compared`); continue; }
          const eolOnly = this.code.problems.some((p) => p.rel === `.agents/githooks/${h}` && p.kind === 'differs' && p.eol === true);
          if (eolOnly) { said.add(`.agents/githooks/${h}`); this.fail(`git hooks: .agents/githooks/${h} is proofline's copy except for its line endings (CRLF, usually core.autocrlf=true on Windows): sh fails on the CR, so the hook does not work. Run: git config core.autocrlf false, then check the file out again (git checkout -- .agents/githooks/${h})`); ok = false; }
          else if (this.code.problems.some((p) => p.rel === `.agents/githooks/${h}` && p.kind === 'differs')) {
            said.add(`.agents/githooks/${h}`);
            this.fail(`git hooks: .agents/githooks/${h} differs from the copy proofline ships (sha256 mismatch): git runs this file at every ${h === 'pre-push' ? 'push' : 'commit'}, so it may be code from the repository and not proofline's lock. If you did not edit it (an older proofline left it), run: proofline upgrade; otherwise review it, and to go back to proofline's copy delete it and run: proofline init`); ok = false;
          }
        }
        for (const e of folder.entries) {
          if (SHIPPED_GITHOOKS.includes(e.name)) continue;
          said.add(`.agents/githooks/${e.name}`);
          this.fail(`git hooks: .agents/githooks/${cleanText(e.name)} is not a file proofline ships; git may run it (a hook name) and proofline did not review it. Review it or remove it`); ok = false;
        }
      }
      // SEC-E: a hook-named entry that is only TRACKED (the index or HEAD holds it, the disk does not: a case-only rename, a deleted file) is on no disk listing and would be reported by nobody; git
      // writes it back with `restore`, `stash` or `reset --hard` and runs it at the next commit
      for (const p of this.code.problems) {
        if (p.kind !== 'extra' || !p.rel.startsWith('.agents/githooks/') || said.has(p.rel) || said.has('*')) continue;
        said.add(p.rel);
        this.fail(`git hooks: ${problemText(p)}; it is tracked${folder.entries.some((x) => `.agents/githooks/${x.name}` === p.rel || p.rel.startsWith(`.agents/githooks/${x.name}/`)) || existsSync(`${this.root}/${p.rel}`) ? '' : ' (staged or committed) but not on disk'}, so a restore, stash or reset brings it back and git runs it. Remove it from the index (git rm --cached -- <name>) and commit before you rely on the hooks`);
        ok = false;
      }
      // a staged or committed hook that is not the shipped one is reported by doctorCode; the PASS is not printed over it
      if (this.code.problems.some((p) => p.rel.startsWith('.agents/githooks') && (p.kind === 'index' || p.kind === 'head'))) ok = false;
      if (ok) this.pass('git hooks: core.hooksPath = .agents/githooks, pre-commit and pre-push executable and identical to the shipped copies');
    } else if (st.state === 'unset') this.fail('git hooks: core.hooksPath is not set; the commit and push locks are inactive. Fix: git config --local core.hooksPath .agents/githooks');
    else {
      this.fail(`git hooks: core.hooksPath is '${st.value.replace(/[\x00-\x1f\x7f]/g, '?')}', not .agents/githooks; the proofline locks are inactive`);
      this.warn(`git hooks: ${globalHookspathMessage(st.value, st.scope, st.origin)}`);
    }
  }

  /**
   * A249: the scripts the git hooks start (`.agents/scripts/proofline-core.mjs`, `core/**`), the Node hook tree and the git hooks themselves are CODE; each must be the shipped
   * file (sha256), not a link, and, when tracked, staged and committed as the shipped bytes (a clean working copy over a hostile blob comes back with `git restore .`).
   */
  doctorCode() {
    if (this.code === undefined || this.code.unreadable) {
      this.warn('code: the shipped files could not be read from the proofline plugin, so the scripts and hooks of the project were not compared');
      return;
    }
    const hooksReported = (/** @type {import('./codetrust.mjs').CodeProblem} */ p) => this.hooksSame && p.rel.startsWith('.agents/githooks') && p.kind !== 'index' && p.kind !== 'head' && this.hookSaid !== undefined && (this.hookSaid.has('*') || this.hookSaid.has(p.rel));
    // a MISSING file is no hostile code (nothing to run): doctorEngine reports it as a broken install; only present, different code is reported here
    const rest = this.code.problems.filter((p) => p.kind !== 'missing' && !hooksReported(p));
    // R3: the working file IS proofline's copy and only the index or HEAD lags behind: the normal state right after `upgrade` (it writes the new files, nobody committed them yet). A WARN, no
    // PASS over it; a working file that differs, links or is extra stays a FAIL, and so does a lagging blob of a file that also differs on disk.
    const lag = (/** @type {import('./codetrust.mjs').CodeProblem} */ p) => (p.kind === 'index' || p.kind === 'head') && p.symlink !== true && !this.code?.problems.some((q) => q.rel === p.rel && q.kind !== 'index' && q.kind !== 'head');
    const laggards = rest.filter(lag);
    const failing = rest.filter((p) => !lag(p));
    for (const p of failing.filter((x) => x.rel.startsWith('.agents/githooks'))) this.fail(`code: ${problemText(p)}; ${p.kind === 'index' || p.kind === 'head' ? 'review it and run: git checkout -- ' + cleanText(p.rel) + ' only after you know what it is' : 'review it'}`);
    // one entry per file (the first problem found; the audit lists a difference on disk before a staged or committed one)
    const other = failing.filter((x) => !x.rel.startsWith('.agents/githooks')).filter((x, i, all) => all.findIndex((y) => y.rel === x.rel) === i);
    if (other.length > 0) {
      const names = other.slice(0, 4).map((p) => problemText(p)).join('; ');
      this.fail(`code: ${other.length} script or hook file(s) of .agents are not proofline's shipped copy (${names}${other.length > 4 ? '; and more' : ''}); the git hooks and the runtime hooks run them. If you did not edit them (an older proofline left them), run: proofline upgrade; otherwise review them before you commit or run anything here`);
    }
    if (laggards.length > 0) {
      const paths = [...new Set(laggards.map((p) => cleanText(p.rel)))];
      const where = [...new Set(laggards.map((p) => (p.kind === 'index' ? 'staged' : 'committed (HEAD)')))].join(' and ');
      this.warn(`code: ${paths.length} file(s) are ${where} with content that is not proofline's copy, while the file on disk is proofline's (${paths.slice(0, 4).join(', ')}${paths.length > 4 ? ', and more' : ''}). Right after \`proofline upgrade\` that is expected: commit proofline's copy (git add .agents && git commit); until then, with core.hooksPath active, the staged or committed content is what a checkout, restore or reset brings back and what runs at the next commit. If you did not just upgrade, review the old content first (git diff HEAD -- <file>): a checkout, restore or reset brings it back`);
    }
  }

  doctorConfigAndApproval() {
    if (!this.mayRunProjectCode('the config check, the approval timing, the rules report, the time limits and the lead model check were')) return;
    const c = runMerged(proc.SCRIPT_SHELL, [this.agent, 'config-check'], { cwd: this.root, env: this.ctx.env });
    if (c.status === 0) this.pass(`config: ${c.text.replace(/\n+$/, '').split('\n')[0]}`);
    else this.fail(`config: agent.sh config-check failed: ${headJoined(c.text, 2)}`);
    // A376: an unknown key (a typo) is a WARN that names the closest known key
    for (const l of c.text.split('\n')) if (l.startsWith('warning: unknown config key ')) this.warn(`config: ${l.slice('warning: '.length)}`);
    // A202 item 28: how long the approval path takes on THIS machine against the hook's approval budget
    let b = this.val('hook.approve_budget_seconds', '20');
    b = /^[0-9]+$/.test(b) ? b : '20';
    let budget = Number(b); if (budget < 5) budget = 5; if (budget > 25) budget = 25;
    const t0 = Date.now();
    for (const a of [['fingerprint'], ['approve-pending', '-']]) proc.runScript([this.agent, ...a], { cwd: this.root, env: this.ctx.env, stdio: 'ignore' });
    const ms = Date.now() - t0;
    if (ms >= budget * 500) this.warn(`approval path: ${ms} ms on this machine, ${budget * 1000} ms hook budget (hook.approve_budget_seconds); close to or over half of it. A slow machine can raise hook.approve_budget_seconds in .agents/config.yaml (5 to 25); the cause is usually a large unignored folder or a loaded machine`);
    else this.pass(`approval path: ${ms} ms (hook budget ${budget * 1000} ms)`);
  }

  doctorTimeouts() {
    if (!this.mayRunProjectCode('the config check, the approval timing, the rules report, the time limits and the lead model check were')) return;
    const sc = this.val('timeouts.scale', '1.0');
    const info = u(agentCall(this.ctx, ['timeouts']).out);
    const mx = /^dispatch\.CRITICAL=(.*)$/m.exec(info)?.[1] ?? '';
    this.pass(`time limits: timeouts.scale ${sc}, a dispatched step may take up to ${mx !== '' ? mx : '?'} s (CRITICAL); the approval budget is never scaled. This machine's speed: proofline doctor --scale`);
  }

  doctorLeadModel() {
    const core = `${this.root}/.agents/scripts/proofline-core.mjs`;
    if (this.val('runtime.lead', 'claude') !== 'codex' || !isFile(core) || !this.mayRunProjectCode('the config check, the approval timing, the rules report, the time limits and the lead model check were')) return;
    if (!/^ {2}lead_base_model:/m.test(readFileSync(this.cfgFile, 'latin1'))) this.warn('lead model: .agents/config.yaml has no execution_policy.lead_base_model (the built-in base is used; run: proofline upgrade)');
    const run = (/** @type {string[]} */ a) => { const r = agentCall(this.ctx, ['cli', 'exec-policy', ...a]); return r; };
    const res = run(['resolve', '--role', 'lead', '--class', 'STANDARD', '--tier', 'full']);
    const lm = res.status === 0 ? (/^model=(.*)$/m.exec(res.out)?.[1] ?? '') : '';
    if (lm !== '') {
      const chk = run(['check-lead', '--runtime', 'codex', '--model', lm]);
      if (chk.status === 0) this.pass(`lead model: codex lead resolves to ${lm} (base model or stronger)`);
      else this.fail(`lead model: ${u(chk.out + chk.err).split('\n')[0]}`);
    } else this.warn('lead model: could not resolve the codex lead model (the execution-policy resolve failed)');
  }

  doctorRuntimes() {
    const used = ` ${this.val('runtime.lead', 'claude')} ${this.val('runtime.worker', '')} ${this.val('runtime.reviewers', '')} `;
    for (const rt of ['claude', 'codex']) {
      const bin = binOf(this.ctx, rt) ?? rt;
      const found = commandV(bin, this.ctx.env);
      if (found !== null) {
        const v = proc.run(bin, ['--version'], { cwd: this.ctx.cwd, env: this.ctx.env, stdio: ['ignore', 'pipe', 'ignore'] });
        this.pass(`runtime ${rt}: ${eolText(v.stdout.toString('utf8')).split('\n')[0] ?? ''} (${found})`);
      } else if (used.includes(` ${rt} `)) this.warn(`runtime ${rt}: not installed, but config.yaml uses it (failover/dispatch to ${rt} will be BLOCKED)`);
      else this.pass(`runtime ${rt}: not installed (not used by config.yaml)`);
    }
    this.doctorCodexSandbox(used);
  }

  /** A372, A386, A415: the Codex worker permission (no OS sandbox, as for a Claude worker; the failover), shown whenever Codex is used or a key is set. @param {string} used */
  doctorCodexSandbox(used) {
    const p = sandboxPermission(this.cfg);
    if (!used.includes(' codex ') && !p.failover && p.invalid.length === 0 && p.retired.length === 0) return;
    this.pass(`codex sandbox: ${permissionLine(p)}`);
    if (p.retired.length > 0) this.warn(`codex sandbox: ${p.retired.join(' and ')} no longer change anything (A386: a Codex worker always has network and a loopback test server, as a Claude worker does); delete ${p.retired.length > 1 ? 'these lines' : 'this line'} from .agents/config.yaml`);
    for (const m of p.invalid) this.warn(`codex sandbox: ${m}`);
  }

  doctorHooks() {
    const h = `${this.root}/.agents/hooks`;
    if (!isFile(`${h}/proofline-hook.mjs`)) this.fail('hooks: .agents/hooks/proofline-hook.mjs missing (run: proofline upgrade)');
    else if (!isDir(`${h}/events`) || !isDir(`${h}/guards`) || !isDir(`${h}/lib`) || !isFile(`${h}/command-scan.mjs`)) this.fail('hooks: .agents/hooks/ lacks events/, guards/, lib/ or command-scan.mjs of the Node hook (run: proofline upgrade)');
    else this.pass('hooks: .agents/hooks/proofline-hook.mjs present');
    if (this.hasRuntime('claude')) this.doctorClaudeSettings();
    if (this.hasRuntime('codex')) {
      const miss = EVENTS.filter((e) => !hookHas(`${this.root}/.codex/hooks.json`, e)).map((e) => ` ${e}`).join('');
      if (miss === '') this.pass('codex hooks: .codex/hooks.json wires all 7 proofline events');
      else this.fail(`codex hooks: .codex/hooks.json lacks proofline hooks for:${miss} (run: proofline init)`);
      // A415: the check the dispatcher makes before it starts a Codex worker (the Codex config of this HOME must trust the project, or Codex runs none of its hooks)
      const dir = codexConfigDir(this.ctx.env); const file = dir === '' ? '' : `${dir}/config.toml`;
      let text = null; try { text = file === '' ? null : readFileSync(file, 'utf8'); } catch { /* missing */ }
      let real = this.root; try { real = realpathSync(this.root); } catch { /* as given */ }
      const t = codexTrust(text, [this.root, real]);
      if (t.trusted) this.pass(`codex trust: ${file} trusts ${real}, so Codex runs the project's hooks (a dispatched worker passes --dangerously-bypass-hook-trust; in your own codex session approve them once with /hooks)`);
      else this.warn(`codex trust: Codex loads project hooks only once the project is trusted, and ${real} is not trusted in ${file === '' ? 'the Codex config (no HOME)' : file} (${t.why}); a Codex worker is refused until then. ${trustStep(file === '' ? '~/.codex/config.toml' : file, real)} (A415)`);
    }
  }

  /**
   * A238 (user decision of 2026-11-08, A232): the Claude Code settings of the project FAIL when they cannot carry proofline's hooks: a file that is not a JSON object,
   * `disableAllHooks: true`, an event without a string command naming proofline-hook.mjs, or one whose matcher is narrower than the shipped fragment's.
   */
  doctorClaudeSettings() {
    const files = ['.claude/settings.json', '.claude/settings.local.json'];
    /** @type {Array<{ rel: string, json: any }>} */ const parsed = [];
    let projectBroken = false; let outerOff = false;
    for (const rel of files) {
      const f = `${this.root}/${rel}`;
      if (!existsSync(f)) continue;
      let j; let why = '';
      try { j = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { why = e instanceof Error ? e.message : String(e); }
      if (why === '' && (j === null || typeof j !== 'object' || Array.isArray(j))) why = 'the top level is not an object';
      if (why !== '') {
        this.fail(`claude hooks: ${rel} is not a valid JSON object (${why.split('\n')[0].slice(0, 120)}); Claude Code cannot read it, so no proofline hook runs from it. Fix the file by hand${rel === files[0] ? ' (init does not overwrite it), then run: proofline init' : ''}`);
        if (rel === files[0]) projectBroken = true;
        continue;
      }
      parsed.push({ rel, json: j });
      if (j.disableAllHooks !== undefined && j.disableAllHooks !== false) this.fail(`claude hooks: disableAllHooks is ${JSON.stringify(j.disableAllHooks)} in ${rel} (only absent or false leaves the hooks on); Claude Code runs no hook at all, so every proofline guard is off. Remove the key or set it to false`);
    }
    // R2 (A249): Claude Code honours `disableAllHooks` in the user's settings and in the managed (administrator) settings too; a file there that is not JSON is not ours to judge
    const outer = [[`${this.home}/.claude/settings.json`, '~/.claude/settings.json'], [this.ctx.env.PROOFLINE_CLAUDE_MANAGED_SETTINGS ?? (process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode/managed-settings.json' : '/etc/claude-code/managed-settings.json'), 'the managed settings']];
    for (const [f, label] of outer) {
      if (this.home === '' && label.startsWith('~')) continue;
      try {
        const j = JSON.parse(readFileSync(f, 'utf8'));
        if (j !== null && typeof j === 'object' && !Array.isArray(j) && j.disableAllHooks !== undefined && j.disableAllHooks !== false) {
          this.fail(`claude hooks: disableAllHooks is ${JSON.stringify(j.disableAllHooks)} in ${label} (only absent or false leaves the hooks on); Claude Code runs no hook at all in any project, so every proofline guard is off. Remove the key or set it to false`);
          outerOff = true;
        }
      } catch { /* absent or not JSON */ }
    }
    if (projectBroken) return;
    /** @type {any} */ let frag = null;
    try { frag = JSON.parse(readFileSync(`${this.plHome}/adapters/claude/settings.fragment.json`, 'utf8')); } catch { /* reported below */ }
    if (frag === null) this.warn('claude hooks: the shipped adapters/claude/settings.fragment.json could not be read, so the matchers were not compared');
    /** @type {string[]} */ const missing = []; /** @type {string[]} */ const narrow = [];
    for (const ev of EVENTS) {
      /** @type {any[]} */ const groups = parsed.flatMap((x) => (Array.isArray(x.json.hooks?.[ev]) ? x.json.hooks[ev] : []));
      // the command must have the shape of the shipped one (node + the hook script + its arguments), not merely contain the name of the script
      const shipped = hookCommandShape(frag?.hooks?.[ev]?.[0]?.hooks?.[0]?.command);
      const mine = groups.filter((g) => Array.isArray(g?.hooks) && g.hooks.some((/** @type {any} */ h) => typeof h?.command === 'string' && HOOK_NAME.test(h.command)
        && (shipped === '' ? /^node +\S*proofline-hook[.]mjs\b/.test(h.command) : hookCommandShape(h.command) === shipped)));
      if (mine.length === 0) { missing.push(ev); continue; }
      const want = frag?.hooks?.[ev]?.[0]?.matcher;
      if (frag !== null && !mine.some((g) => matcherCovers(g.matcher, want, ev))) narrow.push(ev);
    }
    if (missing.length === 0 && narrow.length === 0) {
      if (!outerOff && !parsed.some((x) => x.json.disableAllHooks !== undefined && x.json.disableAllHooks !== false)) this.pass('claude hooks: .claude/settings.json wires all 7 proofline events');
    } else if (this.pluginListsProofline()) this.pass('claude hooks: provided by the proofline plugin (project settings do not need them)');
    else {
      if (missing.length > 0) this.fail(`claude hooks: .claude/settings.json lacks proofline hooks for:${missing.map((e) => ` ${e}`).join('')} (run: proofline init)`);
      if (narrow.length > 0) this.fail(`claude hooks: .claude/settings.json wires proofline hooks with a narrower matcher than proofline's for:${narrow.map((e) => ` ${e}`).join('')}; the hook does not run for the other tools or events (run: proofline init, which adds proofline's group beside it)`);
    }
  }

  /** `claude plugin list` (20 s, its own process group): is proofline among the plugins? */
  pluginListsProofline() {
    const dir = mkdtempSync(path.join(tmpdir(), 'proofline-pl-'));
    try {
      const r = runWithTimeout(20, [this.ctx.env.PROOFLINE_CLAUDE_BIN || 'claude', 'plugin', 'list'], { cwd: this.ctx.cwd, env: this.ctx.env, outFile: `${dir}/out` });
      void r;
      return /proofline/i.test(readFileSync(`${dir}/out`, 'utf8'));
    } catch { return false; } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  doctorCommands() {
    const empty = emptyKinds(this.ctx);
    if (empty.length > 0) this.warn(`commands: empty in .agents/config.yaml: ${empty.join(' ')} (the verify gate has nothing to run for them and no build record can be made). Fix: proofline doctor --commands finds the commands, proves each by one run and asks you once (A200)`);
  }

  doctorNetenv() {
    const rows = droppedNetVars(this.ctx).filter((d) => /^[A-Za-z0-9_]{1,64}$/.test(d.name) && /^[A-Za-z0-9 ,.()_/:-]{1,200}$/.test(d.reason));
    if (rows.length === 0) return;
    const list = rows.map((d) => `${d.name} (${d.reason})`).join('; ');
    this.warn(`network: these proxy or certificate variables are set here but NOT passed to gh, glab, az and the merge-proof git (values are never shown): ${list}. Allowed, with a value that passes the check: HTTPS_PROXY, HTTP_PROXY, NO_PROXY, SSL_CERT_FILE, NODE_EXTRA_CA_CERTS, REQUESTS_CA_BUNDLE, GIT_SSL_CAINFO`);
  }

  /** A163, A180: no pull_request check is a warning (the commit is then verified locally before the merge), with the fix line. */
  doctorCi() {
    const ci = ciCheckResult(this.ctx);
    const text = u(ci.text).replace(/\n+$/, '');
    const first = text.split('\n')[0] ?? '';
    if (first === 'ci: absent') {
      let build = ''; let test = '';
      try { const f = discoverCommands(this.root); build = f.build.join('\n'); test = f.test.join('\n'); } catch { /* nothing discovered */ }
      const saved = this.ctx.env;
      this.ctx.env = { ...saved, PROOFLINE_CI_BUILD: Buffer.from(build, 'utf8').toString('latin1'), PROOFLINE_CI_TEST: Buffer.from(test, 'utf8').toString('latin1') };
      const fix = u(ciTaskCommandText(this.ctx));
      this.ctx.env = saved;
      this.warn(`ci: ${text.split('\n')[1] ?? ''} Fix: ${fix}`);
    } else if (first.startsWith('ci: present')) this.pass(text);
  }

  doctorWorktrees() {
    for (const l of leftoverWorktrees(this.ctx)) {
      this.warn(`worktrees: the worktree of ${l.id} is a leftover: its run is DONE and ${u(l.reason)}, but .agents/local/worktrees/${l.id} is still present. To remove it (the run records are archived first), run: ${l.command}`);
    }
  }

  doctorLoad() {
    const w = loadWarning(this.ctx.env);
    if (w !== '') this.warn(w);
  }

  /** The whole report; the status is 1 on any FAIL. */
  /** The runtimes of the install: the manifest's, else the ones the config names. */
  initRuntimes() {
    this.runtimes = this.manifestMeta('runtimes');
    if (this.runtimes === '') {
      const words = `${this.val('runtime.lead', 'claude')} ${this.val('runtime.worker', '')} ${this.val('runtime.reviewers', '')}`.split(' ').filter((x) => x !== '');
      this.runtimes = [...new Set(words)].sort().join(' ');
    }
  }

  /** A371: the cheap checks `proofline upgrade` runs when it is done: the engine files, the manifest, the config check and the hook wiring (no probes, no tool runs). */
  quick() {
    this.initRuntimes();
    // only the WARN and FAIL lines are printed (a PASS line would be taken for a doctor verdict of its own); the PASS lines are counted
    let passes = 0;
    const say = this.write.bind(this);
    this.write = (/** @type {string} */ line) => { if (line.startsWith('PASS ')) passes++; else say(line); };
    this.doctorEngine();
    this.doctorManifest();
    const c = runMerged(proc.SCRIPT_SHELL, [this.agent, 'config-check'], { cwd: this.root, env: this.ctx.env });
    if (c.status === 0) { say('self-check: config valid'); passes++; } else this.fail(`config: agent.sh config-check failed: ${headJoined(c.text, 2)}`);
    for (const l of c.text.split('\n')) if (l.startsWith('warning: unknown config key ')) this.warn(`config: ${l.slice('warning: '.length)}`);
    this.doctorHooks();
    say(`self-check: ${passes} passed, ${this.fails} FAIL, ${this.warns} WARN (proofline doctor runs the full set)`);
    return this.fails === 0 ? 0 : 1;
  }

  report() {
    if (!isFile(this.cfgFile) || !isFile(this.agent)) {
      this.fail(`installed: .agents/config.yaml or .agents/scripts/agent.sh missing in ${this.root} (run: proofline init)`);
      this.write(`doctor: ${this.fails} FAIL, ${this.warns} WARN`);
      return 1;
    }
    this.initRuntimes();
    this.pass(`installed: proofline ${this.val('proofline_version', '?')} in ${this.root} (runtimes: ${this.runtimes}, profile ${this.val('profile', 'balanced')})`);
    this.code = codeAudit(this.root, this.plHome, this.ctx.env);
    // A454: a run worktree whose main tree cannot be confirmed is ONE FAIL line that names the stop and the way out; the checks that need the shared root are skipped, the others run
    let stopped = false;
    try { this.ctx.sharedMain(); } catch (e) { if (!unconfirmed(e)) throw e; stopped = true; this.fail(`shared root: ${e.message.replace(/^proofline: /, '')}`); }
    for (const check of [this.doctorNode, this.doctorEngine, this.doctorManifest, this.doctorGitHooks, this.doctorCode, this.doctorConfigAndApproval, this.doctorWorktreeConfig, this.doctorTimeouts, this.doctorEcosystems, this.doctorCommandEnv, this.doctorLeadModel, this.doctorRuntimes, this.doctorHooks, this.doctorCommands, this.doctorPlatform, this.doctorNetenv, this.doctorCi, this.doctorLabels, this.doctorWorktrees, this.doctorStrayRuns, this.doctorContext, this.doctorRules, this.doctorVersion, this.doctorLoad, this.doctorTools, this.doctorToolchain, this.doctorForeign, this.doctorIdentity, this.doctorProbes]) {
      try { check.call(this); } catch (e) { if (!(stopped && unconfirmed(e))) throw e; }
    }
    this.write(`doctor: ${this.fails} FAIL, ${this.warns} WARN`);
    return this.fails === 0 ? 0 : 1;
  }
}

/** Is E the stop of a run worktree whose main tree could not be confirmed (A454, paths.sharedRoot)? @param {unknown} e @returns {e is ProoflineError} */
const unconfirmed = (e) => e instanceof ProoflineError && e.code === 'UNCONFIRMED_MAIN';

/** The cheap self-check after an upgrade (A371). @param {Context} ctx */
export function quickCheck(ctx) { return new Doctor(ctx).quick(); }

/** `proofline: MSG`, status 1 (the front end appends the user's next step). @param {string} msg */
const die = (msg) => new ProoflineError(`proofline: ${msg}`, 1);

/** `require_installed` @param {Context} ctx */
export function requireInstalled(ctx) {
  if (!isFile(ctx.configFile) || !isFile(`${ctx.scripts}/agent.sh`)) throw die(`proofline is not installed in ${ctx.root} (.agents/config.yaml missing); run: proofline init`);
}

/**
 * `proofline doctor [--commands|--apply-commands|--scale|--apply-scale|--config]`. The root is the project the CLI was started in (ctx.root).
 * @param {Context} ctx @param {string[]} args
 */
export function doctorCommand(ctx, args) {
  const a = args[0] ?? '';
  if (a === '--commands') { requireInstalled(ctx); return proposeCommands(ctx); }
  if (a === '--apply-commands') { requireInstalled(ctx); return applyCommands(ctx); }
  if (a === '--config') { requireInstalled(ctx); return configBasics(ctx); }
  if (a === '--scale') { requireInstalled(ctx); return proposeScale(ctx); }
  if (a === '--apply-scale') { requireInstalled(ctx); return applyScale(ctx); }
  if (a !== '') throw die(`doctor: unknown argument: ${a}`);
  return new Doctor(ctx).report();
}

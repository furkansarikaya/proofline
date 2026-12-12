// @ts-check
// The hook context: everything the shell hook worked out before its `case "$ev"` (lines 17-375 of proofline-hook.sh), once per process.
//
//   ctx.ev, ctx.rt           the event name (pretool|posttool|subagent-start|subagent-stop|prompt|stop|session) and the runtime (claude|codex)
//   ctx.input, ctx.parsed    the event JSON (parsed=false: stdin was not JSON); ctx.get('a.b', 'c') is the shell hook's `jget a.b c`
//   ctx.cwd, ctx.root        the working directory the runtime named, the project root (physical)
//   ctx.mainRoot, ctx.sharedLocal   the main working tree and its .agents/local (state that belongs to no run, A185)
//   ctx.sroot, ctx.localDir, ctx.agentPath   the worktree that owns the run (else the root), its .agents/local, its agent.sh
//   ctx.installed            .agents/config.yaml and .agents/scripts/agent.sh exist
//   ctx.act                  the active run: '' (none), 'INVALID' (malformed ACTIVE_RUN, fail closed) or the id
//   ctx.role, ctx.prole, ctx.aid, ctx.aidf, ctx.sub, ctx.ro   the caller (lead / subagent role / headless specialist)
//   ctx.agent(argv, opt)     one agent.sh command (see agent.mjs); ctx.line/step: the hook-times spool; ctx.once(): the duplicate guard
import { realpathSync, readdirSync, statSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Agents } from './agent.mjs';
import { bn, dn } from '../guards/kit.mjs';
import { append, isDir, isFile, mkdirp, put, readText, rmf } from './fsx.mjs';
import { canon, cmdSubst, isAbsPath, isWin, jget, posix, safe, sha256, validRole, winSpell } from './text.mjs';

export const EVENTS = ['pretool', 'posttool', 'subagent-start', 'subagent-stop', 'prompt', 'stop', 'session'];

/** The roles that work in the project tree without writing to it (A143). */
const READ_ROLES = ['qa', 'reviewer', 'security_reviewer', 'verifier'];

export class HookContext {
  /** @param {string} ev @param {string} rt @param {Buffer} raw @param {NodeJS.ProcessEnv} env */
  constructor(ev, rt, raw, env) {
    this.ev = ev;
    this.rt = rt;
    this.raw = raw;
    this.env = env;
    this.pid = process.pid;
    // a millisecond clock only for the events a person waits on, else whole seconds times 1000 (hk_fine)
    this.fine = ['prompt', 'session', 'stop', 'subagent-start', 'subagent-stop'].includes(ev);
    this.v = 0; this.s = 0;
    this.tick();
    this.t0 = this.v;
    /** @type {unknown} */ this.input = null;
    this.parsed = false;
    this.cwd = '';
    this.root = '';
    this.mainRoot = '';
    /** A454: why the main tree of this run worktree cannot be confirmed, as far as the hook sees it without a process ('' = nothing seen) */
    this.unconfirmed = '';
    /** A468: the main tree whose proofline files (config, launcher) are missing while the run worktree holds its own ('' = none): a stop of its own, with its own way out */
    this.mainMissing = '';
    this.sharedLocal = '';
    this.sroot = '';
    this.localDir = '';
    this.agentPath = '';
    this.installed = false;
    this.lower = false; // true only on the derived context of the second, lower-case pass of the Bash guard (A278 round 4, guards/kit.mjs foldCtx)
    this.unfolded = ''; // on that derived context: the command as typed, before the fold (A404: the kill guard asks whether a literal said `skill` in lower case)
    this.act = '';
    this.role = 'lead'; this.prole = ''; this.aid = ''; this.atype = ''; this.aidf = ''; this.sub = false; this.ro = false;
    this.lockWait = 8; this.approveBudget = 20; this.nextBudget = 10;
    /** @type {string} */ this.mark = '';
    /** @type {string} */ this.intake = '';
    /** @type {Agents | null} */ this.agents = null;
    /** @type {Array<() => void>} */ this.exitHooks = [];
  }

  /** `hk_tick`: the clock (epoch milliseconds in v, epoch seconds in s). */
  tick() {
    const now = Date.now();
    this.v = this.fine ? now : Math.floor(now / 1000) * 1000;
    this.s = Math.floor(now / 1000);
    return this.v;
  }

  /** `jget PATH...` @param {...string} paths */
  get(...paths) { return this.parsed ? jget(this.input, ...paths) : ''; }

  /** The project's core/capture.mjs (the one writer of the prompt capture), or null when the project has none. */
  capture() {
    const f = `${this.mainRoot}/.agents/scripts/core/capture.mjs`;
    return isFile(f) ? import(pathToFileURL(f).href).catch(() => null) : Promise.resolve(null);
  }

  /**
   * A454: the sentence of a run worktree whose main tree could not be confirmed ('' when it was): what the hook saw itself, else the stop a command of the core
   * reported. Every guard that fails closed names it in place of its usual reason.
   */
  get mainStop() {
    if (this.mainMissing !== '') return mainMissingText(this.mainMissing);
    const why = this.unconfirmed !== '' ? this.unconfirmed : (this.agents?.stop ?? '');
    return why === '' ? '' : unconfirmedText(why);
  }

  /** One agent.sh command. @param {string[]} argv @param {import('./agent.mjs').AgentOptions} [opt] */
  agent(argv, opt) { return /** @type {Agents} */ (this.agents).run(argv, opt); }

  /** `hk_line NAME MS RESULT [NOTE]`: a line of the hook-times spool, stamped with the clock of the last tick. @param {string} name @param {number} ms @param {string} result @param {string} [note] */
  line(name, ms, result, note = '') {
    if (!this.installed) return;
    try { append(`${this.localDir}/hook-times`, `${this.s}|${name}|${ms}|${result}|${note}\n`); } catch { /* the spool is a convenience */ }
  }

  /** `hk_step NAME T0`: the time of one step of this hook. @param {string} name @param {number} t0 */
  step(name, t0) { this.tick(); this.line(`${this.ev}.${name}`, this.v - t0, 'ok'); }

  /** The in-flight markers of hooks that are gone without finishing (the runtime killed them at its time limit): a timeout line each. */
  sweep() {
    const dir = `${this.localDir}/hooks-inflight`;
    let list;
    try { list = readdirSync(dir).sort(); } catch { return; }
    for (const n of list) {
      const f = `${dir}/${n}`;
      if (f === this.mark || !isFile(f)) continue;
      const txt = readText(f).split('\n')[0] ?? '';
      const m = /^([0-9]+) ([0-9]+)$/.exec(txt);
      if (!m) { rmf(f); continue; }
      if (alive(Number(m[1]))) continue;
      const name = n.includes('.') ? n.slice(0, n.lastIndexOf('.')) : n;
      this.tick();
      this.line(name, this.v - Number(m[2]), 'timeout', 'killed-before-finish');
      rmf(f);
    }
  }

  /** `hk_flush`: move the spool into the ledger of the active run; never waits long for the locks. */
  async flush() {
    let size = 0;
    try { size = statSync(`${this.localDir}/hook-times`).size; } catch { /* none */ }
    if (size === 0 || this.act === '' || this.act === 'INVALID') return;
    await this.agent(['hook-time', this.act], { lockWait: 3 });
  }

  /**
   * `once`: the same hook registered from several places (plugin, project, user; Codex runs it up to three times) runs once per identical event;
   * a copy that starts less than two seconds after the first returns false. Only for events with side effects (prompt, session).
   */
  once() {
    const dir = `${this.localDir}/hooklock`;
    if (!isDir(dir) && !mkdirp(dir)) return true;
    pruneOld(dir, 5 * 60000);
    const key = `${dir}/${this.ev}.${sha256(this.raw).slice(0, 16)}`;
    const n = this.s;
    try { put(key, `${n}\n`, { exclusive: true }); return true; } catch { /* a first copy exists */ }
    let p = Number(readText(key).trim());
    if (readText(key).trim() === '') return false; // the first copy is still writing its stamp
    if (!Number.isFinite(p)) p = 0;
    if (n - p <= 1) return false;
    // an old stamp: one copy takes it over (mkdir is atomic), then checks that no other copy did
    try { mkdirSync(`${key}.t`); } catch { return false; }
    const t = readText(key).trim();
    p = /^[0-9]+$/.test(t) ? Number(t) : 0;
    if (n - p <= 1) { try { rmSync(`${key}.t`, { recursive: true }); } catch { /* gone */ } return false; }
    try { put(key, `${n}\n`); } catch { /* ignore */ }
    try { rmSync(`${key}.t`, { recursive: true }); } catch { /* gone */ }
    return true;
  }
}

/** `kill -0` @param {number} pid */
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

/** `find DIR -type f -mmin +N -exec rm -f`, N in milliseconds @param {string} dir @param {number} ms */
function pruneOld(dir, ms) {
  let list;
  try { list = readdirSync(dir); } catch { return; }
  const limit = Date.now() - ms;
  for (const n of list) {
    try { const st = statSync(`${dir}/${n}`); if (st.isFile() && st.mtimeMs < limit) rmSync(`${dir}/${n}`, { force: true }); } catch { /* gone */ }
  }
}

/** The nearest folder at or above DIR that holds a .git (what `git rev-parse --show-toplevel` answers), else null. @param {string} dir */
export function gitToplevel(dir) {
  let d = dir;
  for (;;) {
    try { statSync(`${d}/.git`); return d; } catch { /* keep walking */ }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/** The logical working directory of the process, as the shell's $PWD. */
function shellPwd(env) {
  const cwd = process.cwd();
  const pwd = env.PWD;
  if (pwd && path.isAbsolute(pwd)) { try { if (realpathSync(pwd) === realpathSync(cwd)) return pwd; } catch { /* fall through */ } }
  return cwd;
}

/** A path from the runtime in POSIX form (Windows drive and backslash spellings are converted before anything resolves them). @param {string} p */
function inputPath(p) {
  if (isWin()) return winSpell(p).p; // A271: the one Windows rule (drive, UNC, MSYS, backslashes, trailing dots)
  if (!/^[A-Za-z]:[\\/]/.test(p) && !p.includes('\\')) return p;
  return p.replace(/\\/g, '/');
}

/**
 * `hk_cfgnum KEY DEFAULT MIN MAX`: a number of the `hook:` section of .agents/config.yaml, moved to the nearest bound, else the default.
 * @param {string} cfgText @param {string} key @param {number} def @param {number} min @param {number} max
 */
export function cfgNum(cfgText, key, def, min, max) {
  let cv = String(def);
  let inHook = false;
  for (const l of cfgText.split('\n')) {
    if (l.startsWith('hook:')) { inHook = true; continue; }
    if (l !== '' && !l.startsWith(' ') && !l.startsWith('#')) inHook = false;
    if (!inHook || !l.startsWith(`  ${key}:`)) continue;
    cv = l.slice(l.indexOf(':') + 1);
    const hash = cv.indexOf('#');
    if (hash >= 0) cv = cv.slice(0, hash);
    cv = cv.replace(/[ \t"]/g, '');
    while (/^0./.test(cv)) cv = cv.slice(1);
    if (cv === '' || /[^0-9]/.test(cv)) cv = String(def);
    else if (cv.length >= 6) cv = String(max);
    else cv = String(Math.min(max, Math.max(min, Number(cv))));
  }
  return Number(cv);
}

/** The environment override of a time knob: a short number without leading zeros, else the config value. @param {string | undefined} envVal @param {number} cfgVal */
function knob(envVal, cfgVal) {
  let v = envVal ?? '';
  if (v === '') return cfgVal;
  while (/^0./.test(v)) v = v.slice(1);
  return v === '' || /[^0-9]/.test(v) || v.length >= 6 ? cfgVal : Number(v);
}

/**
 * Build the context. Returns null when the shell hook would have exited silently (a root that cannot be entered).
 * @param {string} ev @param {string} rt @param {Buffer} raw @param {NodeJS.ProcessEnv} env
 * @returns {Promise<HookContext | null>}
 */
export async function buildContext(ev, rt, raw, env) {
  const c = new HookContext(ev, rt, raw, env);
  // A202 item 28: the user's prompt is on disk FIRST, before any parse or lookup (the project named by the runtime, when it names one)
  if (env.CLAUDE_PROJECT_DIR) intakeWrite(c, inputPath(env.CLAUDE_PROJECT_DIR));
  try {
    // the existing test seam of the shell hook: PROOFLINE_JSON=none means "no JSON parser" (the input then counts as unparsable)
    if (env.PROOFLINE_JSON === 'none') throw new Error('no JSON parser');
    const text = raw.toString('utf8');
    c.input = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    c.parsed = true;
  } catch { c.parsed = false; }
  let cwd = c.get('cwd');
  if (cwd !== '') cwd = inputPath(cwd);
  if (cwd === '' || !isDir(cwd)) cwd = shellPwd(env);
  c.cwd = cwd;
  let rootIn = env.CLAUDE_PROJECT_DIR ? inputPath(env.CLAUDE_PROJECT_DIR) : '';
  if (rootIn === '') rootIn = gitToplevel(realOr(cwd)) ?? cwd;
  try { c.root = posix(realpathSync.native(rootIn)); } catch { return null; }   // physical (a Windows 8.3 short name expanded), forward slashes (A246)
  intakeWrite(c, c.root);
  c.agentPath = `${c.root}/.agents/scripts/agent.sh`;
  c.installed = isFile(`${c.root}/.agents/config.yaml`) && isFile(c.agentPath);
  c.mainRoot = c.root;
  // A454 (issue 492): a root in a run worktree (<main>/.agents/local/worktrees/<name>) takes its main tree from the PATH, the outermost such main, never from the worktree's .git
  // file (a role can rewrite it): the main tree holds the shared state and the code that runs (agent.mjs). No process is started; the core confirms the main tree with git (paths.mjs
  // sharedRoot) and stops a command it cannot confirm, and a main tree without a core fails closed (agent.mjs). Any other root is its own main tree.
  const wt = runWorktreeMain(c.root);
  if (wt !== null) {
    c.mainRoot = wt.main;
    // what the hook can see without a process fails closed here with the reason (the core states the rest when a command stops, agent.mjs)
    if (c.root.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32)) !== wt.dir.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32))) c.unconfirmed = `the project root ${c.root} is not the run worktree folder ${wt.dir} itself but a folder inside it`;
    else if (!isFile(`${wt.main}/.agents/scripts/proofline-core.mjs`) || !isDir(`${wt.main}/.agents/scripts/core`)) c.unconfirmed = `${wt.main} holds no control-plane core`;
  }
  // A468: in a run worktree the project is installed when EITHER the main tree or the worktree holds the proofline files (each side is writable by a role, so neither
  // alone may switch the guards off); the decisions read only the main tree's config, so when the main tree lacks its config or launcher the hook fails closed with that
  // reason (the stop of A454), never with the worktree's copy. Neither side: a project that does not use proofline, whose path merely has the shape.
  if (wt !== null) {
    const mainHas = isFile(`${c.mainRoot}/.agents/config.yaml`) && isFile(`${c.mainRoot}/.agents/scripts/agent.sh`);
    c.installed = mainHas || c.installed;
    if (c.installed && !mainHas && c.unconfirmed === '') c.mainMissing = c.mainRoot;
  }
  c.agents = new Agents({ root: c.root, mainRoot: c.mainRoot, agentPath: c.agentPath, env, lockWait: c.lockWait, cwd: process.cwd() });
  c.sharedLocal = `${c.mainRoot}/.agents/local`;
  c.sroot = c.root;
  if (c.installed && c.mainRoot === c.root) await findRunWorktree(c);
  c.localDir = `${c.sroot}/.agents/local`;
  c.agents.s.agentPath = c.agentPath;
  // the time knobs (config values; the environment variables of A200 remain an override)
  const cfg = readText(`${c.mainRoot}/.agents/config.yaml`);   // A468: the main tree's config in a run worktree (mainRoot from the path, no process)
  c.lockWait = knob(env.PROOFLINE_HOOK_LOCK_WAIT, cfgNum(cfg, 'lock_wait_seconds', 8, 1, 20));
  c.approveBudget = knob(env.PROOFLINE_HOOK_APPROVE_BUDGET, cfgNum(cfg, 'approve_budget_seconds', 20, 5, 25));
  c.nextBudget = knob(env.PROOFLINE_HOOK_NEXT_BUDGET, cfgNum(cfg, 'next_budget_seconds', 10, 2, 20));
  c.agents.s.lockWait = c.lockWait;
  // the active run: the selector's single id; anything malformed counts as active (fail closed)
  c.act = readActiveRun(c.localDir);
  if (c.installed) markInflight(c);
  // the caller
  c.aid = c.get('agent_id'); c.atype = c.get('agent_type');
  const envrole = canon(env.AGENT_ROLE ?? '');
  const t = c.atype.includes(':') ? c.atype.slice(c.atype.lastIndexOf(':') + 1) : c.atype;
  if (t.startsWith('proofline-')) {
    const r = canon(t.slice('proofline-'.length).replace(/-/g, '_'));
    if (validRole(r) && r !== 'lead') c.prole = r;
  }
  c.sub = c.aid !== '' || c.atype !== '';
  if (c.sub) { if (c.prole !== '') c.role = c.prole; } else if (envrole !== '' && envrole !== 'lead' && validRole(envrole)) c.role = envrole;
  c.aidf = safe(c.aid === '' ? 'unknown' : c.aid);
  c.ro = READ_ROLES.includes(c.role);
  return c;
}

/**
 * The main tree of a root in a run worktree by its path: P (physical, forward slashes) holds `<main>/.agents/local/worktrees/<name>`; `{ main, dir }` with the OUTERMOST main
 * and the worktree folder, the folder names matched with the ASCII case folded. null for any other path. A copy of the rule of core/pathin.mjs runWorktreeOf: the hook never imports
 * the core statically (it loads the PROJECT's core at run time, agent.mjs), so it keeps its own; tests/core/trusted-root-492.test.mjs holds both to one table.
 * @param {string} p @returns {{ main: string, dir: string } | null}
 */
export function runWorktreeMain(p) {
  const mark = '/.agents/local/worktrees/';
  const i = p.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32)).indexOf(mark);
  if (i < 0) return null;
  const name = p.slice(i + mark.length).split('/')[0];
  return name === '' ? null : { main: p.slice(0, i), dir: p.slice(0, i + mark.length + name.length) };
}

/**
 * A468: the sentence of a run worktree whose main tree lacks its proofline files (the worktree's copy is never used in their place). @param {string} main
 */
export function mainMissingText(main) {
  return `the proofline files of the main tree are missing (${main}/.agents/config.yaml or ${main}/.agents/scripts/agent.sh), so proofline fails closed in this run worktree. Restore them in ${main} from a terminal or a session started in the main tree (for example git -C ${main} checkout -- .agents/config.yaml), or work from the main tree (tell the user; a model command in this worktree cannot fix it)`;
}

/**
 * The sentence of the stop (A454; the way out of core/paths.mjs UNCONFIRMED_WAY_OUT). @param {string} why
 */
export function unconfirmedText(why) {
  return `the main tree of this run worktree could not be confirmed (${why}), so proofline stops here and fails closed: repair the worktree (git -C <main> worktree repair <worktree>), remove it from the main tree (sh .agents/scripts/agent.sh worktree-remove <ID>), or work from the main tree (tell the user; a model command cannot fix it)`;
}

/** @param {string} p */
function realOr(p) { try { return realpathSync(p); } catch { return p; } }

/** The raw event, written by one call before anything else (only for a prompt, only once). @param {HookContext} c @param {string} dir */
function intakeWrite(c, dir) {
  if (c.ev !== 'prompt' || c.intake !== '' || !isDir(`${dir}/.agents/local`)) return;
  const d = `${dir}/.agents/local/prompts/intake`;
  if (!isDir(d) && !mkdirp(d)) return;
  const f = `${d}/${c.v}-${c.pid}.json`;
  try { put(f, c.raw); c.intake = f; } catch { /* the capture below is the record that counts */ }
}

/** The selector: the lines that hold more than white space, spaces and tabs removed, joined by newlines; malformed is INVALID. @param {string} localDir */
function readActiveRun(localDir) {
  const f = `${localDir}/ACTIVE_RUN`;
  if (!isFile(f)) return '';
  const lines = [];
  for (const l of readText(f).split('\n')) {
    if (!/[^ \t\r\n\v\f]/.test(l)) continue;
    lines.push(l.replace(/[ \t]/g, ''));
  }
  const act = lines.join('\n');
  return act === '' || /^[A-Za-z0-9_-]*$/.test(act) ? act : 'INVALID';
}

/** A185: per-run state lives in the worktree that owns the run; agent.sh worktree-root decides which worktree a path belongs to. @param {HookContext} c */
async function findRunWorktree(c) {
  let evp = '';
  if (c.parsed && (c.ev === 'pretool' || c.ev === 'posttool')) evp = inputPath(c.get('tool_input.file_path', 'tool_input.notebook_path', 'tool_input.path'));
  for (const cand of [evp, c.cwd]) {
    if (cand === '') continue;
    const phys = physicalPath(cand, c.cwd);
    if (phys === '') continue;
    if (phys.startsWith(`${c.root}/.agents/local/worktrees/`)) {
      const r = await c.agent(['worktree-root', phys], { keepRole: true });
      const w = cmdSubst(r.stdout);
      if (r.status === 0 && w !== '' && isFile(`${w}/.agents/config.yaml`) && isFile(`${w}/.agents/scripts/agent.sh`)) { c.sroot = w; c.agentPath = `${w}/.agents/scripts/agent.sh`; }
      break;
    }
    if (phys === c.root || phys.startsWith(`${c.root}/`)) break; // inside the project but outside every run worktree: the main tree decides
  }
}

/** `ev_phys`: the physical absolute path with existing parents resolved; '' when it cannot be resolved. @param {string} p @param {string} cwd */
export function physicalPath(p, cwd) {
  if (isWin()) return winPhysical(p, cwd);
  let q = p.startsWith('/') ? p : `${cwd}/${p}`;
  q = q.replace(/\/+$/, '') || '/';
  let d = path.posix.dirname(q);
  let tail = path.posix.basename(q);
  while (!isDir(d)) {
    const up = path.posix.dirname(d);
    if (up === d) return '';
    tail = `${path.posix.basename(d)}/${tail}`;
    d = up;
  }
  try { return `${realpathSync.native(d)}/${tail}`; } catch { return ''; } // native: a differently cased spelling of an existing folder gets the case it has on disk (A278)
}

/**
 * `physicalPath` on a Windows host (A271): a drive or UNC path is absolute (it was `<cwd>/C:/x`, a path under the project that is not there, which could
 * attribute a path elsewhere to a run worktree and so choose the agent.sh that decides); one that cannot be placed gives '' (not inside anything).
 * @param {string} p @param {string} cwd
 */
function winPhysical(p, cwd) {
  const s = winSpell(p);
  if (s.bad) return '';
  const a = winSpell(isAbsPath(s.p) ? s.p : `${cwd}/${s.p}`);
  if (a.bad || a.p.startsWith('//')) return ''; // a UNC path is never looked up (it would open a connection to the named server)
  if (/^([A-Za-z]:\/|\/\/[^/]+\/[^/]+)$/.test(a.p)) return a.p; // a drive or share root is its own parent
  let d = dn(a.p);
  let tail = bn(a.p);
  while (!isDir(d)) {
    const up = dn(d);
    if (up === d) return '';
    tail = `${bn(d)}/${tail}`;
    d = up;
  }
  try { const r = posix(realpathSync.native(d)); return `${r.endsWith('/') ? r.slice(0, -1) : r}/${tail}`; } catch { return ''; }
}

/** The in-flight marker of this hook (a hook the runtime kills leaves it; the next prompt or session hook turns it into a timeout line). @param {HookContext} c */
function markInflight(c) {
  const dir = `${c.localDir}/hooks-inflight`;
  if (!isDir(dir) && !mkdirp(dir)) return;
  const f = `${dir}/${c.ev}.${c.pid}`;
  try { put(f, `${c.pid} ${c.t0}\n`); c.mark = f; } catch { c.mark = ''; }
}

/** What runs when the hook ends, whatever way: the finish line and the removal of the marker (the shell's EXIT trap). @param {HookContext} c */
export function finish(c) {
  for (const h of c.exitHooks) { try { h(); } catch { /* an exit hook never fails the hook */ } }
  if (c.mark !== '') {
    c.tick();
    c.line(c.ev, c.v - c.t0, 'ok');
    rmf(c.mark);
  }
}


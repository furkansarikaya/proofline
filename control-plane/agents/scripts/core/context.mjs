// @ts-check
// Per-invocation context: the paths, the role, the config, the output. It lives for one `run()` and is dropped at its end, even inside
// one hook process (A203 rejected caching across commands). Output is collected in order and written when the command is done, so a
// command that must be handed back to the shell code has written nothing yet.
import path from 'node:path';
import { Config, bytes } from './config.mjs';
import { ProoflineError } from './errors.mjs';
import { projectRoot, sharedRoot } from './paths.mjs';
import { realpathPosix, runWorktreeOf, samePath } from './pathin.mjs';

/**
 * @typedef {object} Io
 * @property {NodeJS.ProcessEnv} env
 * @property {string} cwd
 * @property {{ write(chunk: Buffer): unknown }} stdout
 * @property {{ write(chunk: Buffer): unknown }} stderr
 * @property {NodeJS.ReadableStream | null} [stdin]
 * @property {boolean} [isProcess] true when stdout and stderr are this process's own descriptors (the CLI): a child may inherit them
 * @property {boolean} [viaAgent] the core was started by agent.sh (the leading `--pl-argv0`): the `cli` names of bin/proofline are then refused
 * @property {string} [argv0] agent.sh's own $0 as typed, already checked to name the core's sibling agent.sh (see main() in proofline-core.mjs)
 * @property {(req: { url: string, body: string, timeoutMs: number, maxBytes: number }) => ({ status: number, body: Buffer | string } | { error: 'timeout' | 'redirect' | 'network' | 'too_large' | 'scheme' | 'unsupported' })} [http] the one HTTP POST of `advisory-check` (A373), synchronous; absent = the real request by a child process. Only code that builds the Io sets it (tests); never a command line, file or variable
 * @property {typeof import('./proc.mjs').run} [restore] A495: answers in place of the package restore of `freeze`; absent = the real program. Only code that builds the Io sets it (tests), like `http`
 * @property {string} [scriptPath] the file whose folder is <root>/.agents/scripts (agent.sh or proofline-core.mjs); default: this core
 * @property {string} [stdinText] the text on stdin of a command run in process: the Node hook hands over the stdin of the command it runs in its own process (adapters/claude/hooks/lib/agent.mjs), tests hand over theirs; absent = descriptor 0. Read by answer, questions, the hook commands, tools and (A395) lifeutil.readStdin(ctx). Only code that builds the Io sets it, never a command line, file or variable
 * @property {string} [mainRoot] A468: the main tree the runtime hook took from the root's PATH (A454, no process): a command the hook runs in process reads the config of THAT main tree when the
 *   root is that main tree's run worktree folder, so a tool call pays no `git worktree list` for the config path. Only code that builds the Io sets it (the hook), never a command line, file or variable
 * @property {TrackerTools} [tools] A395: the tracker and platform tools of a call made in process (tests): `gh` and `glab` answer in place of the programs (the task adapters and the
 *   pull request view of the delivery), `net` answers a Jira or Linear adapter operation in place of its child process. Only code that builds the Io sets it (tests), like `http`
 */

/**
 * @typedef {{ status: number, out: string, err: string }} ToolAnswer
 * @typedef {{ gh?: (args: string[]) => ToolAnswer, glab?: (args: string[]) => ToolAnswer, net?: (name: string, args: string[]) => { status: number, stdout: Buffer, stderr: Buffer } }} TrackerTools
 */

/** @param {string} role */
export function canonRole(role) {
  switch (role) {
    case 'full_lifecycle': return 'lead';
    case 'implementation_worker': return 'implementer';
    case 'independent_reviewer': return 'reviewer';
    case 'independent_qa': return 'qa';
    case 'independent_verifier': return 'verifier';
    default: return role;
  }
}

/** @param {string} role */
export function validRole(role) {
  return ['lead', 'task_author', 'explorer', 'architect', 'data_architect', 'designer', 'qa', 'implementer', 'reviewer', 'security_reviewer', 'verifier'].includes(role);
}

// A315, A491: copying the I/O must preserve the lazy stdin accessor.
/** @param {Io} io @param {Partial<Io>} [overrides] @returns {Io} */
export function copyIo(io, overrides = {}) {
  return /** @type {Io} */ (Object.defineProperties({}, {
    ...Object.getOwnPropertyDescriptors(io),
    ...Object.getOwnPropertyDescriptors(overrides),
  }));
}

export class Context {
  /** @param {Io} io @param {string} scriptPath */
  constructor(io, scriptPath) {
    this.io = io;
    this.env = io.env;
    this.cwd = io.cwd;
    this.scriptPath = scriptPath;
    this.scriptDir = path.dirname(scriptPath);
    this.root = projectRoot(scriptPath, this.env, this.cwd);
    this.agents = `${this.root}/.agents`;
    /** an explicit config file (`bin/proofline` names the project it acts on); null = the resolver's (A468) @type {string | null} */ this._configFile = null;
    this.scripts = `${this.agents}/scripts`;
    this.rawRole = this.env.AGENT_ROLE ?? '';
    this.role = canonRole(this.rawRole === '' ? 'lead' : this.rawRole);
    /** @type {Config | null} */ this._config = null;
    /** @type {string | null} */ this._shared = null;
    /** @type {ProoflineError | null} */ this._sharedStop = null;
    /** @type {Array<['out' | 'err', Buffer]>} */ this.chunks = [];
    /** @type {Map<string, unknown>} */ this.memo = new Map();
    /** lines the handler declares must survive the output cap (A365, outputshape.mjs): only the control plane's own state registers one, never text it reads @type {string[]} */
    this.protectedLines = [];
    /** the bytes a table command may print (A365, outputshape.mjs prepare); null = no limit @type {number | null} */ this.rowBudget = null;
    /** fp_fast of agent.sh: 'no' (always hash), 'yes' (read-only commands: use the fingerprint cache), 'refresh' (sealing commands: hash, then store) */
    this.fpMode = 'no';
    /** ctp_base of agent.sh: set by delivered mode; task paths are then measured from this commit instead of HEAD */
    this.ctpBase = '';
    /** `-c filter.<n>.<key>=` pairs that blank the repository's filter drivers for the git queries (A238); empty unless deliver-merged found some. @type {string[]} */
    this.gitBlank = [];
    /** the lock set of this invocation (set by the entry), so that a command may release its locks before it starts a command that takes them itself */
    /** @type {{ releaseAll(): void } | null} */ this.locks = null;
    /** runs one more command of this core in process, with a context of its own (set by the entry; the stand-in for `sh agent.sh ...`) @type {((argv: string[], io: Io) => number) | null} */ this.runner = null;
  }

  /**
   * Read once per invocation: the value for KEY, made by MAKE on the first call. The context lives for one command, so nothing is cached
   * across commands (A203). A writer drops what it changed with forget().
   * @template T @param {string} key @param {() => T} make @returns {T}
   */
  once(key, make) {
    if (!this.memo.has(key)) this.memo.set(key, make());
    return /** @type {T} */ (this.memo.get(key));
  }

  /** Drop the remembered values whose key starts with PREFIX (every writer calls it, like sv_reset). @param {string} prefix */
  forget(prefix) {
    for (const k of [...this.memo.keys()]) if (k.startsWith(prefix)) this.memo.delete(k);
  }

  /**
   * The project config file this command reads (A468, paths.configPath): the confirmed main tree's in a run worktree, the root's own anywhere else (no process). The
   * worktree's own copy is read only where the difference itself is the answer (the `next` note and `proofline doctor`, worktreeConfigNote of configmain.mjs).
   */
  get configFile() {
    if (this._configFile !== null) return this._configFile;
    return this.controlFile('.agents/config.yaml');
  }
  set configFile(f) { this._configFile = f; }

  /**
   * A472 (issue 507): the tree whose control files decide this command (paths.sharedRoot, as configFile): the confirmed main tree in a run worktree, the root anywhere else (no process).
   * The hook's main tree (`io.mainRoot`, from the path, A454) is taken for the root that IS its run worktree folder, so a tool call pays no `git worktree list`; anything
   * else confirms with git (sharedMain), and an unconfirmed worktree stops at the first read (UNCONFIRMED_MAIN).
   */
  get controlRoot() {
    const given = this.io.mainRoot;
    if (given !== undefined && given !== '' && this._shared === null) {
      // the hook's main tree, by the same path rule (pathin.runWorktreeOf): taken only for the root that IS its run worktree folder; anything else confirms with git as before
      let real = ''; try { real = realpathPosix(this.root); } catch { /* unresolvable: confirm below */ }
      const wt = real === '' ? null : runWorktreeOf(real);
      if (wt !== null && samePath(real, wt.dir) && samePath(wt.main, given)) return wt.main;
    }
    return this.sharedMain();
  }

  /**
   * A472 (issue 507): the control file REL (`.agents/roles/<role>.md`, `.agents/tools.conf`, `.agents/roles.conf`, `.agents/owns.conf`, `.agents/modes/<mode>.yaml`,
   * `.agents/.proofline-manifest`, `.claude/agents/proofline-<role>.md`, ...) of `controlRoot`: in a run worktree the main tree's, so a copy its task rewrote decides
   * nothing until its merge. @param {string} rel a path relative to the project root, in POSIX form
   */
  controlFile(rel) { return `${this.controlRoot}/${rel}`; }

  /** The config, read once. */
  config() {
    if (!this._config) this._config = Config.load(this.configFile);
    return this._config;
  }

  /** The main working tree (`sr_main`). */
  sharedMain() {
    if (this._shared === null) {
      if (this._sharedStop !== null) throw this._sharedStop;   // A454: an unconfirmed main tree stops every use, without another git process
      try { this._shared = sharedRoot(this.root, this.env); } catch (e) { if (e instanceof ProoflineError) this._sharedStop = e; throw e; }
    }
    return this._shared;
  }

  /**
   * The scripts folder whose helper scripts (platform.sh, the test suites of `agent.sh test`) this command may start: the project's own. In a run worktree the
   * worktree's copy is never started (it is tracked content a task could have rewritten), so the main tree's serves. A454: sharedMain differs from the root only for a
   * confirmed run worktree and stops the command when it cannot confirm one, so this is never the worktree's own folder.
   */
  get trustedScripts() {
    const main = this.sharedMain();
    return main !== this.root ? `${main}/.agents/scripts` : this.scripts;
  }

  /** `run_dir ID` @param {string} id */
  runDir(id) { return `${this.root}/.agents/runs/${id}`; }

  /** @param {string} text a byte string */
  out(text) { this.chunks.push(['out', Buffer.from(text, 'latin1')]); }
  /** Print a line the output cap must never drop, and register it as protected (A365). @param {string} text a byte string with its newline */
  keep(text) { this.out(text); this.protectedLines.push(text); }
  /** @param {string} text a byte string */
  err(text) { this.chunks.push(['err', Buffer.from(text, 'latin1')]); }

  /** Write what was collected, in order. */
  flush() {
    for (const [stream, buf] of this.chunks) (stream === 'out' ? this.io.stdout : this.io.stderr).write(buf);
    this.chunks = [];
  }

  /** Forget what was collected (the command is handed to the shell code). */
  discard() { this.chunks = []; }

  /** The environment every child of the shell code inherits from agent.sh's own start (lines 8-10, 27). */
  childEnv() {
    return { ...this.env, LC_ALL: 'C', RTK_DISABLED: '1', PROOFLINE_SHARED_ROOT: this.sharedMain() };
  }

  /**
   * Has the caller stopped waiting for this command? The prompt hook runs an approval step on a worker thread under a time budget and sets this flag when
   * the budget ends (a bridged child of the worker cannot be killed, so the step is told instead): a record that would be written after that is not.
   * Never settable from a command line, a file or the environment (the hook builds io in its own process).
   */
  cancelled() {
    const c = /** @type {{ cancel?: Int32Array }} */ (this.io).cancel;
    return c !== undefined && Atomics.load(c, 0) !== 0;
  }

  /** Print the message of an error like `fail` does. @param {ProoflineError} e */
  printError(e) { if (e.message !== '') this.err(`${e.message}\n`); }
}

export { bytes };

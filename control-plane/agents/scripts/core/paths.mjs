// @ts-check
// Root and worktree resolution (agent.sh lines 13-27), POSIX form for stored paths, Windows input paths.
import { lstatSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { ProoflineError } from './errors.mjs';
import { posixForm, realpathPosix, runWorktreeOf, samePath } from './pathin.mjs';
import { asciiUpper } from './shellglob.mjs';
import * as proc from './proc.mjs';

/** @param {string | Buffer} p */
export function isFile(p) { try { return statSync(p).isFile(); } catch { return false; } }
/** @param {string | Buffer} p */
export function isDir(p) { try { return statSync(p).isDirectory(); } catch { return false; } }
/** @param {string} p */
function real(p) { try { return realpathSync(p); } catch { return p; }}

/**
 * The project root: two directories above the folder of the script, in the logical form `cd "$self_dir/../.." && pwd` gives (symbolic
 * links in the working directory stay as the shell shows them, through PWD).
 * @param {string} scriptPath absolute path of the script folder's file (agent.sh or proofline-core.mjs)
 * @param {NodeJS.ProcessEnv} env @param {string} cwd
 */
export function projectRoot(scriptPath, env, cwd) {
  const physical = path.resolve(path.dirname(scriptPath), '..', '..');
  const pwd = env.PWD;
  if (!pwd || !path.isAbsolute(pwd) || pwd === cwd || real(pwd) !== real(cwd)) return physical;
  // PWD is another spelling of the working directory (a symbolic link in its path). A script path given in that spelling is already
  // what the shell would use. Otherwise it was relative: node resolved it against the physical directory, the shell against PWD.
  if (scriptPath === pwd || scriptPath.startsWith(pwd + path.sep)) return physical;
  const rel = path.relative(cwd, scriptPath);
  return path.resolve(pwd, path.dirname(rel), '..', '..');
}

/**
 * The main working tree whose .agents/local holds the state that belongs to no single run (A185). In the main tree it is the root; in a
 * linked worktree that proofline made under <main>/.agents/local/worktrees/ it is the main tree.
 *
 * A454 (issue 492): a root whose path (as given or real) lies in `<main>/.agents/local/worktrees/<name>` takes its main tree from the PATH (the outermost such
 * main, `pathin.runWorktreeOf`), never from the worktree's `.git` file, which a role can rewrite. The main tree is then checked: it holds the control-plane core in a real
 * `.agents/scripts` folder, and git run IN THAT MAIN TREE (without GIT_DIR, GIT_COMMON_DIR and GIT_WORK_TREE of the environment) names it as the main working tree and lists the
 * worktree folder. Anything else stops the command (a ProoflineError that names the worktree and what was found): there is no fallback to the worktree's own folder. Any
 * other root is its own shared root, and no git process is started for it.
 * @param {string} root @param {NodeJS.ProcessEnv} env
 */
export function sharedRoot(root, env) {
  const given = posixForm(path.resolve(root));
  const real = realOr(root);
  const byReal = runWorktreeOf(real);
  const byGiven = runWorktreeOf(given);
  if (byReal === null && byGiven === null) return root;
  /** @param {string} found @returns {never} */
  const stop = (found) => {
    throw new ProoflineError(`proofline: ${root} lies in a run worktree folder (<main>/.agents/local/worktrees/<name>), but its main tree could not be confirmed: ${found}. ${UNCONFIRMED_WAY_OUT}`, 1, 'UNCONFIRMED_MAIN');
  };
  if (byReal === null) stop(`its real path ${real} is not inside a run worktree folder`);
  // a root deeper than the worktree folder (an independent project inside a run worktree) is no run worktree of that main tree; the launcher refuses it too
  if (!samePath(real, byReal.dir)) stop(`the root is not the worktree folder ${byReal.dir} itself but a folder inside it`);
  if (byGiven !== null && !samePath(realOr(byGiven.main), byReal.main)) stop(`the path names the main tree ${byGiven.main}, its real path ${byReal.main}`);
  const main = byReal.main;
  const scripts = `${main}/.agents/scripts`;
  if (!isRealDir(scripts) || !isFile(`${scripts}/proofline-core.mjs`) || !isDir(`${scripts}/core`)) stop(`${main} holds no control-plane core (.agents/scripts/proofline-core.mjs and core/ in a folder that is not a link)`);
  const r = proc.run('git', ['-C', main, 'worktree', 'list', '--porcelain'], { env: withoutGitDirs(env), stdio: ['ignore', 'pipe', 'ignore'] });
  const listed = r.status === 0 ? r.stdout.toString('utf8').split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length)) : [];
  if (listed.length === 0) stop(`git worktree list failed in ${main}`);
  if (!samePath(realOr(listed[0]), main)) stop(`git names ${listed[0]} as the main working tree, not ${main}`);
  if (!listed.some((w) => samePath(realOr(w), byReal.dir))) stop(`git in ${main} does not list ${byReal.dir} as one of its worktrees`);
  return main;
}

/**
 * A468 (issue 500): THE project config file a command reads, `<shared root>/.agents/config.yaml`. In a confirmed run worktree it is the MAIN tree's file (the worktree's own
 * copy is tracked content its task can rewrite: a relaxed limit, guard or approval word would decide the run that wrote it), so a task's change to the config takes effect
 * after its merge, as the skill scripts and the ecosystem data of A458; a worktree that cannot be confirmed stops the command (UNCONFIRMED_MAIN, A454). Any other root reads
 * its own file and starts no process. `Context.configFile` is this path for the command's root; every reader of the core, the hook (its `mainRoot`) and the skill scripts the
 * control plane starts (their `--config` argument) goes through it (tests/core/config-main-500.test.mjs lists the few that must read another file).
 * @param {string} root @param {NodeJS.ProcessEnv} env
 */
export function configPath(root, env) { return `${sharedRoot(root, env)}/.agents/config.yaml`; }

/** The way out the stop of an unconfirmed run worktree names (docs/concepts/enforcement-layers.md, "Paths inside a run worktree"). */
export const UNCONFIRMED_WAY_OUT = 'Nothing of the worktree is used in its place: repair the worktree (git -C <main> worktree repair <worktree>), remove it from the main tree (sh .agents/scripts/agent.sh worktree-remove <ID>), or run the command from the main tree';

/** The real path in the form the core compares, or P in that form when it cannot be resolved. @param {string} p */
function realOr(p) { try { return realpathPosix(p); } catch { return posixForm(p); } }
/** A folder that is not a link. @param {string} p */
function isRealDir(p) { try { return lstatSync(p).isDirectory(); } catch { return false; } }
/** ENV without the variables that point git at another repository or work tree (names compared with the ASCII case folded: Windows). @param {NodeJS.ProcessEnv} env */
function withoutGitDirs(env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE'].includes(asciiUpper(k))));
}

/** The shell's `shared_dir NAME`. @param {string} sr_main @param {string} name */
export function sharedDir(sr_main, name) { return `${sr_main}/.agents/local/${name}`; }

/** Paths kept in files stay in POSIX form. @param {string} p */
export function toPosix(p) { return p.split(path.win32.sep).join(path.posix.sep); }

/**
 * Input paths from a runtime on Windows, to the POSIX form every stored path has: `C:\x\y`, `C:/x/y` and mixed `C:\x/y\z` become
 * `C:/x/y/z` (drive letter upper case, `.` and `..` resolved, no trailing slash); the long-path prefixes `\\?\C:\x` and `\\.\C:\x` lose
 * the prefix; a UNC path `\\srv\share\x` becomes `//srv/share/x`; the Git-for-Windows form `/c/x/y` and the Cygwin form
 * `/cygdrive/c/x/y` become `C:/x/y` on a Windows host only (elsewhere `/c` is an ordinary folder). Anything else is returned with its
 * backslashes turned into slashes. Pure, so it is tested with the Windows rules on every platform.
 * @param {string} p @param {string} [platform]
 */
export function normalizeInputPath(p, platform = process.platform) {
  const lp = /^\\\\[?.]\\([A-Za-z]:[\\/].*)$/s.exec(p);
  if (lp) p = lp[1];
  const drive = /^([A-Za-z]):[\\/]+(.*)$/s.exec(p);
  if (drive) {
    const full = path.win32.normalize(`${drive[1].toUpperCase()}:\\${drive[2]}`).split(path.win32.sep).join('/');
    return full.length > 3 ? full.replace(/\/$/, '') : `${full.slice(0, 2)}/`;
  }
  const msys = platform === 'win32' ? /^(?:\/cygdrive)?\/([A-Za-z])(?:\/(.*))?$/s.exec(p) : null;
  if (msys) {
    const rest = path.posix.normalize(msys[2] || '.').replace(/^\.$/, '').replace(/\/$/, '');
    return `${msys[1].toUpperCase()}:/${rest}`;
  }
  return toPosix(p);
}

/**
 * A stored (POSIX form) path as an argument for a program the hook starts: on a Windows host `C:/x/y` becomes `C:\x\y` (and `/c/x` too),
 * a relative `a/b` becomes `a\b`; on every other platform the path is returned unchanged. The reverse of `normalizeInputPath` for spawn
 * arguments (Node accepts both slashes, native tools and `cmd` do not always).
 * @param {string} p @param {string} [platform]
 */
export function toNativePath(p, platform = process.platform) {
  if (platform !== 'win32') return p;
  const n = normalizeInputPath(p, platform);
  return n.split('/').join(path.win32.sep);
}

/**
 * A stored path as an argument for a program that runs under Git Bash or MSYS (`sh`): `C:/x/y` becomes `/c/x/y`; any other path is
 * unchanged. Windows hosts only; elsewhere unchanged.
 * @param {string} p @param {string} [platform]
 */
export function toMsysPath(p, platform = process.platform) {
  if (platform !== 'win32') return p;
  const n = normalizeInputPath(p, platform);
  const m = /^([A-Za-z]):\/(.*)$/s.exec(n);
  return m ? `/${m[1].replace(/[A-Z]/, (c) => c.toLowerCase())}${m[2] ? `/${m[2]}` : ''}` : n;
}

/**
 * A458 (issue 495): the folder whose `skills/` holds the skill scripts the control plane starts or reads, as a value only `skillsHome` makes (a string path cannot be passed to
 * `skillScript`, `skillFile` or `skillDir`, so a call site cannot name `${ctx.root}/.agents/skills` by mistake).
 */
export class SkillsHome {
  /** @type {string} */ #dir;
  /** @type {string} */ #worktreeAgents;
  /** @param {string} dir @param {string} worktreeAgents the run worktree's own .agents ('' elsewhere) @param {symbol} key */
  constructor(dir, worktreeAgents, key) {
    if (key !== HOME_KEY) throw new TypeError('a SkillsHome is made by skillsHome(ctx) only');
    this.#dir = dir; this.#worktreeAgents = worktreeAgents;
  }
  /** The folder that holds `skills/`. */
  get dir() { return this.#dir; }
  /** The run worktree's own `.agents`, '' outside a run worktree (for the one-line note of `skillMissingNote`). */
  get worktreeAgents() { return this.#worktreeAgents; }
}
const HOME_KEY = Symbol('skills-home');

/**
 * THE home of the skill scripts (A458): `which` 'project' (default) is the `.agents` folder of the TRUSTED scripts (`ctx.trustedScripts`): the project's own in the main tree, the
 * confirmed main tree's in a run worktree (A454; an unconfirmed one stops the command), never the worktree's tracked copy, which a role can rewrite. 'plugin' is the plugin's own
 * folder (`PL_HOME`, doctor), '' when it is not set. @param {{ trustedScripts: string, scripts?: string, env?: NodeJS.ProcessEnv }} ctx @param {'project' | 'plugin'} [which] @returns {SkillsHome}
 */
export function skillsHome(ctx, which = 'project') {
  if (which === 'plugin') return new SkillsHome(ctx.env?.PL_HOME ?? '', '', HOME_KEY);
  const ts = ctx.trustedScripts;
  const own = typeof ctx.scripts === 'string' && path.resolve(ts) !== path.resolve(ctx.scripts) ? path.dirname(ctx.scripts) : '';
  return new SkillsHome(path.dirname(ts), own, HOME_KEY);
}

/** @param {unknown} home @returns {SkillsHome} */
function homeOf(home) {
  if (!(home instanceof SkillsHome)) throw new TypeError('a skill path needs the SkillsHome of skillsHome(ctx), not a path');
  return home;
}
/** The folder of SKILL under HOME. @param {SkillsHome} home @param {string} skill */
export function skillDir(home, skill) { return `${homeOf(home).dir}/skills/${skill}`; }
/** The script SCRIPT of SKILL under HOME (its `scripts/` folder), not resolved: for a presence check or a read. @param {SkillsHome} home @param {string} skill @param {string} script */
export function skillFile(home, skill, script) { return `${skillDir(home, skill)}/scripts/${script}`; }
/** The project-relative name of a skill script, for a message. @param {string} skill @param {string} script */
export function skillShown(skill, script) { return `.agents/skills/${skill}/scripts/${script}`; }

/**
 * A458 (fix round 1, R1): the one line a command says when the main tree lacks SKILL (or its SCRIPT) that the run worktree's own tree has (an upgrade or a change made in the
 * worktree, not merged yet); '' otherwise. The command then behaves exactly as when the skill is not installed at all. @param {SkillsHome} home @param {string} skill @param {string} [script]
 */
export function skillMissingNote(home, skill, script) {
  const h = homeOf(home);
  if (h.worktreeAgents === '') return '';
  const rel = script === undefined ? `skills/${skill}` : `skills/${skill}/scripts/${script}`;
  const there = script === undefined ? isDir(`${h.worktreeAgents}/${rel}`) : isFile(`${h.worktreeAgents}/${rel}`);
  const here = script === undefined ? isDir(`${h.dir}/${rel}`) : isFile(`${h.dir}/${rel}`);
  if (!there || here) return '';
  return `note: the main tree ${path.dirname(h.dir)} has no .agents/${rel}, which this run worktree has; a run worktree is judged by the main tree's skills (A458), so this run is judged as if it were not installed: merge the change or run proofline upgrade in the main tree`;
}

/**
 * THE path the control plane starts a skill script by (A455, A458): SCRIPT of SKILL under HOME, by its REAL path. A455 (review round 2): several skill scripts run their main()
 * only when `process.argv[1]` resolves to their own path, and Node gives a main module its real path: started through a linked project path a validator did nothing and exited 0,
 * which the caller read as accepted. A458: that real path must lie inside HOME's real `skills` folder; a script missing at that point or one that resolves elsewhere (a link out of
 * the folder, also in the main tree) stops the command (a ProoflineError naming both), there is no fallback to another copy. Every spawn site passes through here
 * (tests/core/skill-spawn-realpath.test.mjs keeps the list). @param {SkillsHome} home @param {string} skill @param {string} script @returns {string}
 */
export function skillScript(home, skill, script) {
  const p = skillFile(home, skill, script);
  const top = `${homeOf(home).dir}/skills`;
  let real = ''; let dir = '';
  try { real = realpathSync.native(p); dir = realpathSync.native(top); } catch {
    throw new ProoflineError(`proofline: the skill script ${p} is missing, so it cannot run (A458: the control plane starts the main tree's copy, never a run worktree's; install the skill there: proofline upgrade)`, 1, 'SKILL_SCRIPT');
  }
  const r = path.relative(dir, real);
  if (r === '' || r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r) || !isFile(real)) throw new ProoflineError(`proofline: the skill script ${p} resolves to ${real}, outside ${top} or not a file: refused, it is not started (A458)`, 1, 'SKILL_SCRIPT');
  return real;
}

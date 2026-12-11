// @ts-check
// Root and worktree resolution (agent.sh lines 13-27), POSIX form for stored paths, Windows input paths.
import { lstatSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { ProoflineError } from './errors.mjs';
import { posixForm, realpathPosix, runWorktreeOf, samePath } from './pathin.mjs';
import { asciiUpper } from './shellglob.mjs';
import * as proc from './proc.mjs';

/** @param {string} p */
export function isFile(p) { try { return statSync(p).isFile(); } catch { return false; } }
/** @param {string} p */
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
 * A455 (review round 2): the path the control plane starts a skill script by. Several skill scripts run their main() only when `process.argv[1]` resolves to their own path, and
 * Node gives a main module its REAL path: started through a linked project path (a temporary folder on macOS, a linked checkout) such a validator did nothing and exited 0, which
 * the caller read as accepted. Every spawn site of a skill script passes its path through here (tests/core/skill-spawn-realpath.test.mjs keeps the list). @param {string} p
 */
export function skillScript(p) {
  try { return realpathSync.native(p); } catch { return p; }
}

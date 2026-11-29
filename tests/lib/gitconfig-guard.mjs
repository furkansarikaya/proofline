// @ts-check
// A git configuration write of local scope happens only in a repository the test created (A389, issue #376). A test that runs `git config user.name foo` in a folder
// that has no repository of its own writes into the repository git finds above it: with a temporary folder inside the checkout (tests/core/.fake-tools/...) or a
// wrong working directory that is the proofline checkout itself (or the user's project). The guard decides "created by the test" by an explicit marker, never by
// guessing from the path: the helper that ran `git init` writes `proofline-test-created` into the common git folder of the repository that init created (its directory
// operand, else the working folder; a copy of such a repository and its worktrees share it). A write in any other repository throws (or, from the command line, exits 2)
// naming the repository, and nothing is written, so its `.git/config` stays byte-identical. Read and write are judged as the hook's role rule judges them
// (adapters/claude/hooks/guards/gitconfig.mjs). A trap for honest mistakes in the tests, not a boundary against a test that writes the file itself (A386).
//   node tests/lib/gitconfig-guard.mjs <dir> <git config arguments...>   the guarded `git config` in DIR (exit 2 on a refusal, else git's status)
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gitConfigWrite, gitSplit } from '../../adapters/claude/hooks/guards/gitconfig.mjs';

export const MARKER = 'proofline-test-created';

/** The repository git finds from DIR, or null outside one. @param {string} dir @param {NodeJS.ProcessEnv} [env] */
export function repoOf(dir, env = process.env) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'], { env, encoding: 'utf8' });
  if (r.status !== 0) return null;
  const [common = '', top = ''] = r.stdout.split('\n');
  return common === '' ? null : { common, top: top === '' ? common : top };
}

/** Mark the repository the caller just created in DIR (after its `git init`). @param {string} dir @param {NodeJS.ProcessEnv} [env] */
export function markCreated(dir, env = process.env) {
  const r = repoOf(dir, env);
  if (r === null) throw new Error(`gitconfig-guard: no repository in ${dir} to mark`);
  writeFileSync(path.join(r.common, MARKER), 'created by a proofline test helper (tests/lib/gitconfig-guard.mjs)\n');
}

/**
 * Is this `git` argument list a configuration write of the repository (any scope but an explicit --global, --system, --file or --blob)? Every leading global option is
 * skipped by position, and read and write are told by position. @param {string[]} args
 */
export function configWrite(args) { return gitConfigWrite(args); }

/** The folder the git arguments run in (each leading `-C DIR` moves it). @param {string} dir @param {string[]} args */
function cwdOf(dir, args) {
  let d = dir;
  for (const [k, v] of gitSplit(args).globals) if (k === '-C') d = path.resolve(d, v);
  return d;
}

/** Options of `git init` that take the next word as their value. */
const INIT_VALUE = new Set(['--template', '--separate-git-dir', '-b', '--initial-branch', '--object-format', '--ref-format']);
/**
 * The folder whose repository a `git init` of ARGS (run in DIR) creates: its directory operand, else the working folder; null when ARGS is not a non-bare init.
 * @param {string} dir @param {string[]} args @returns {string | null}
 */
export function initTarget(dir, args) {
  const s = gitSplit(args);
  if (s.sub !== 'init') return null;
  /** @type {string[]} */ const pos = [];
  for (let i = 0; i < s.rest.length; i++) {
    const w = /** @type {string} */ (s.rest[i]);
    if (w === '--bare') return null;
    if (w === '--') { pos.push(...s.rest.slice(i + 1)); break; }
    if (w.startsWith('-')) { if (INIT_VALUE.has(w)) i++; continue; }
    pos.push(w);
  }
  const base = cwdOf(dir, args);
  return pos[0] === undefined ? base : path.resolve(base, pos[0]);
}

/**
 * Throws when ARGS (the arguments of a `git` call in DIR) write the local configuration of a repository without the marker; returns otherwise.
 * @param {string} dir @param {string[]} args @param {NodeJS.ProcessEnv} [env]
 */
export function guardConfigWrite(dir, args, env = process.env) {
  if (!configWrite(args)) return;
  const r = repoOf(cwdOf(dir, args), env);
  if (r === null) return;   // no repository: git refuses the write itself
  if (!existsSync(path.join(r.common, MARKER))) {
    throw new Error(`gitconfig-guard: refusing a local git config write in ${r.top}: that repository was not created by this test (no ${MARKER} marker in ${r.common}); create the repository with the test helper (git init through tests/lib/harness.mjs) or pass -c to the command instead`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [dir = '', ...a] = process.argv.slice(2);
  if (dir === '' || a.length === 0) { process.stderr.write('usage: node tests/lib/gitconfig-guard.mjs <dir> <git config arguments...>\n'); process.exit(2); }
  const args = ['config', ...a];
  try { guardConfigWrite(dir, args); } catch (e) { process.stderr.write(`${/** @type {Error} */ (e).message}\n`); process.exit(2); }
  process.exit(spawnSync('git', args, { cwd: dir, stdio: 'inherit' }).status ?? 1);
}

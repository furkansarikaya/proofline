// @ts-check
// A git configuration write of local scope happens only in a repository the test created (A389, issue #376). A test that runs `git config user.name foo` in a folder
// that has no repository of its own writes into the repository git finds above it: with a temporary folder inside the checkout (tests/core/.fake-tools/...) or a
// wrong working directory that is the proofline checkout itself (or the user's project). The guard decides "created by the test" by an explicit marker, never by
// guessing from the path: the helper that ran `git init` writes `proofline-test-created` into the new repository's common git folder (a copy of such a repository
// and its worktrees share it). A write in any other repository throws (or, from the command line, exits 2) naming the repository, and nothing is written, so its
// `.git/config` stays byte-identical. A trap for honest mistakes in the tests, not a boundary against a test that writes the file itself (A386).
//   node tests/lib/gitconfig-guard.mjs <dir> <git config arguments...>   the guarded `git config` in DIR (exit 2 on a refusal, else git's status)
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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

/** Is this `git` argument list a configuration write (any scope but an explicit --global, --system or --file one)? @param {string[]} args */
export function configWrite(args) {
  let i = 0;
  while (i < args.length && (args[i] === '-c' || args[i] === '-C')) i += 2;
  if (args[i] !== 'config') return false;
  const rest = args.slice(i + 1);
  if (rest.some((x) => x === '--global' || x === '--system' || x === '-f' || x.startsWith('--file') || x.startsWith('--blob'))) return false;
  if (rest.some((x) => x === '-l' || /^--(get|get-all|get-regexp|get-urlmatch|get-color|get-colorbool|list|show-origin|show-scope|default|type)/.test(x))) {
    if (!rest.some((x) => /^--(unset|unset-all|replace-all|add|rename-section|remove-section|edit)$/.test(x))) return false;
  }
  const pos = rest.filter((x) => !x.startsWith('-'));
  if (pos[0] === 'get' || pos[0] === 'list') return false;
  if (rest.some((x) => /^(--unset|--unset-all|--replace-all|--add|--rename-section|--remove-section|--edit|-e)$/.test(x))) return true;
  if (['set', 'unset', 'edit', 'rename-section', 'remove-section'].includes(pos[0] ?? '')) return true;
  return pos.length >= 2;   // `git config KEY VALUE`; `git config KEY` only reads
}

/** The folder the git arguments run in (a leading `-C DIR` moves it). @param {string} dir @param {string[]} args */
function cwdOf(dir, args) {
  let d = dir;
  for (let i = 0; i < args.length && (args[i] === '-c' || args[i] === '-C'); i += 2) if (args[i] === '-C') d = path.resolve(d, args[i + 1] ?? '.');
  return d;
}

/**
 * Throws when ARGS (the arguments of a `git` call in DIR) write the local configuration of a repository without the marker; returns otherwise.
 * @param {string} dir @param {string[]} args @param {NodeJS.ProcessEnv} [env]
 */
export function guardConfigWrite(dir, args, env = process.env) {
  if (!configWrite(args)) return;
  const at = cwdOf(dir, args);
  const r = repoOf(at, env);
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

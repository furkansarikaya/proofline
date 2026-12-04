// @ts-check
// The release tag of THIS repository (A349 rules, moved here from `proofline merge` by A427): run it after a version pull request is merged.
//   node tests/ci/release-tag.mjs [--base <branch>]     (default base: main; run in this repository's checkout, the remote is `origin`)
// It reads the tip of the base branch on origin race-free (`ls-remote` names it, the commit is fetched BY that id, never through FETCH_HEAD), walks the first-parent commits back
// from that tip and collects each commit whose `.claude-plugin/plugin.json` version (the line tests/ci/bump-version.mjs reads) differs from its parent's. The walk stops at the
// first version whose tag `v<version>` is already on origin at that commit (that release and every older one are tagged), so a release whose tag was missed is tagged on the
// next run; it also stops after MAX_CHANGES version changes without a tagged one (refused: tag by hand). Each collected version, oldest first, gets the lightweight tag
// `v<version>` on its commit and is pushed to origin WITHOUT force. A tag at the same commit (local or on origin) is fine; a tag at another commit is refused and never moved.
// A failure prints the exact commands that finish the job. Exit 0: everything tagged (or nothing to tag); 1: a tag refused or failed; 2: usage or not this repository.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** At most this many version changes are walked without finding a tagged one. */
export const MAX_CHANGES = 20;
const VERSION_LINE = /^ {2}"version": "([0-9]+\.[0-9]+\.[0-9]+)",$/m;

/**
 * @param {string[]} argv @param {{ cwd?: string, out?: (s: string) => void, err?: (s: string) => void }} [io]
 * @returns {number} the exit code
 */
export function releaseTag(argv, io = {}) {
  const out = io.out ?? ((s) => { process.stdout.write(s); });
  const err = io.err ?? ((s) => { process.stderr.write(s); });
  let base = 'main';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base' && i + 1 < argv.length) base = argv[++i];
    else { err('usage: node tests/ci/release-tag.mjs [--base <branch>]\n'); return 2; }
  }
  if (!/^[A-Za-z0-9_./-]+$/.test(base) || base.startsWith('-')) { err(`release-tag: invalid base branch: ${base}\n`); return 2; }
  /** git in the top folder; hooks off (the tag push is no delivery), stdin closed. @param {string[]} a @param {string} cwd */
  const git = (a, cwd) => spawnSync('git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', ...a], { cwd, encoding: 'utf8', input: '', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  const topRun = git(['rev-parse', '--show-toplevel'], io.cwd ?? process.cwd());
  const top = topRun.status === 0 ? topRun.stdout.trim() : '';
  if (top === '' || !existsSync(path.join(top, '.claude-plugin', 'plugin.json')) || !existsSync(path.join(top, 'tests', 'ci', 'bump-version.mjs'))) {
    err('release-tag: not proofline\'s own repository (no .claude-plugin/plugin.json or tests/ci/bump-version.mjs at the top of this checkout); nothing was tagged\n');
    return 2;
  }
  const g = (/** @type {string[]} */ a) => git(a, top);
  const lineOf = (/** @type {{ stdout: string }} */ r) => r.stdout.replace(/\n+$/, '');
  const versionAt = (/** @type {string} */ commit) => VERSION_LINE.exec(lineOf(g(['cat-file', 'blob', `${commit}:.claude-plugin/plugin.json`])))?.[1] ?? '';
  const head200 = (/** @type {string} */ s) => s.trim().slice(0, 200);

  // the tip of the base branch on origin, race-free
  const ls = g(['ls-remote', 'origin', `refs/heads/${base}`]);
  const tip = ls.status === 0 ? (ls.stdout.split('\n')[0] ?? '').split(/\s+/)[0] ?? '' : '';
  if (!/^[0-9a-f]{40}$/.test(tip)) { err(`release-tag: origin/${base} could not be read (${head200(ls.stderr) || 'no such branch'}); nothing was tagged\n`); return 1; }
  if (g(['fetch', '--no-tags', '-q', 'origin', tip]).status !== 0 || g(['rev-parse', '-q', '--verify', `${tip}^{commit}`]).status !== 0) { err(`release-tag: the tip ${tip} of origin/${base} could not be fetched; nothing was tagged\n`); return 1; }

  /** The commit of `refs/tags/<tag>` on origin ('' none), or null when origin cannot be asked. @param {string} tag */
  const remoteTag = (tag) => {
    const r = g(['ls-remote', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
    if (r.status !== 0) return null;
    const rows = r.stdout.split('\n').filter((x) => x !== '').map((x) => x.split(/\s+/));
    return (rows.find((x) => x[1] === `refs/tags/${tag}^{}`) ?? rows.find((x) => x[1] === `refs/tags/${tag}`))?.[0] ?? '';
  };

  // the version changes on the first-parent line, newest first, until one whose tag is on origin at its commit
  /** @type {Array<{ version: string, commit: string }>} */ const todo = [];
  let found = false;
  let failed = false;
  for (const c of lineOf(g(['rev-list', '--first-parent', tip])).split('\n').filter((x) => x !== '')) {
    const v = versionAt(c);
    if (v === '') continue;
    const parent = lineOf(g(['rev-parse', '-q', '--verify', `${c}^`]));
    if (parent !== '' && versionAt(parent) === v) continue;
    const tag = `v${v}`;
    const at = remoteTag(tag);
    if (at === null) { err(`release-tag: origin could not be asked for its tags; nothing was tagged\n`); return 1; }
    if (at === c) { out(`release-tag: ${tag} is already on origin at ${c}\n`); found = true; break; }
    if (at !== '') { err(`release-tag: origin already has ${tag} at ${at}, not at the version commit ${c}. A tag is never moved; decide by hand\n`); failed = true; found = true; break; }
    todo.push({ version: v, commit: c });
    if (todo.length > MAX_CHANGES) break;
  }
  if (!found && todo.length > MAX_CHANGES) {
    err(`release-tag: none of the last ${MAX_CHANGES} version changes of origin/${base} has its tag on origin; nothing was tagged. Tag the release by hand: git tag v<version> <commit> && git push origin refs/tags/v<version>\n`);
    return 1;
  }
  for (const { version, commit } of todo.reverse()) {
    const tag = `v${version}`; const ref = `refs/tags/${tag}`;
    const localTag = lineOf(g(['rev-parse', '-q', '--verify', `${ref}^{commit}`]));
    let tagged = localTag === commit; // the local tag exists at the commit: the hint is then the push alone (a repeated `git tag` would fail the chain exactly when it is needed)
    const finishBy = () => `${tagged ? '' : `git tag ${tag} ${commit} && `}git push origin ${ref}`;
    const fail = (/** @type {string} */ why) => { failed = true; err(`release-tag: ${tag} was NOT ${tagged ? 'pushed (it exists locally)' : 'created'}: ${why}\n`); };
    if (localTag !== '' && localTag !== commit) { fail(`the tag exists locally at ${localTag}, not at the version commit ${commit}. A tag is never moved; decide by hand`); continue; }
    if (!tagged && g(['tag', tag, commit]).status !== 0) { fail(`git tag ${tag} ${commit} failed. To finish: ${finishBy()}`); continue; }
    tagged = true;
    const push = g(['push', 'origin', `${ref}:${ref}`]);
    if (push.status !== 0) { fail(`git push origin ${ref} failed (${head200(push.stderr)}). To finish: ${finishBy()}`); continue; }
    out(`release-tag: ${tag} created at ${commit} and pushed to origin\n`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(releaseTag(process.argv.slice(2)));

// @ts-check
// A498 (issue 551): the ONE answer to "which changed paths are the delivery commit?", asked by deliver-plan (the summary), by the commit steps (the paths they stage) and by the
// pre-commit hook. A control-plane change the plan scope does not name (the paths the scope check reports as "not task changes") is left out of the commit and named.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { blocksButCommands, COPIED } from './ctlcheck.mjs';
import { git, needsCQuote, show } from './git.mjs';
import { unsupported } from './errors.mjs';
import { taskSourceBookkeepingOnly } from './lifecycle.mjs';
import { authorizedPath, planScope } from './records.mjs';
import { knownControlArtifact, runDir } from './runs.mjs';
import { inKnowledgeScope } from './scope.mjs';
import { controlPlaneOnly } from './signals.mjs';
import { fsAt } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */
/** One changed path: the two status letters of `git status --porcelain` and its name (a byte string). @typedef {{ xy: string, path: string }} ChangedPath */

const CONFIG = '.agents/config.yaml';
export const CARRIED_PREFIX = `  control-plane change in this commit: ${CONFIG} (sha256 `;

const lf = (/** @type {string} */ s) => s.replace(/\r\n/g, '\n');
const configDigest = (/** @type {string} */ s) => createHash('sha256').update(lf(s), 'latin1').digest('hex');

/** Compare the approved config digest with the actual index or commit blob.
 * @param {Context} ctx @param {string[]} lines @param {string} tree Empty for the index.
 */
export function carriedConfigMatches(ctx, lines, tree) {
  const carried = lines.filter((line) => line.startsWith(CARRIED_PREFIX));
  if (carried.length === 0) return true;
  const expected = /^([0-9a-f]{64})\):/.exec(carried[0].slice(CARRIED_PREFIX.length));
  const blob = git(ctx, ['cat-file', 'blob', `${tree}:${CONFIG}`]);
  return carried.length === 1 && expected !== null && blob.status === 0 && configDigest(blob.out) === expected[1];
}

/** The change of the root's config is its `commands:` block alone (A200: the commands carried by the task's commit). @param {Context} ctx */
function commandsOnlyDigest(ctx) {
  const head = show(ctx, `HEAD:${CONFIG}`);
  if (head === null) return null;
  let disk; try { disk = readFileSync(fsAt(ctx.root, CONFIG), 'latin1'); } catch { return null; }
  return blocksButCommands(lf(head)) === blocksButCommands(lf(disk)) ? configDigest(disk) : null;
}

/**
 * The changed paths of the working tree of run ID (never the run records or `.agents/local/`), read NUL-separated without rename detection, so a rename is its two paths and
 * a name with a space or a non-ASCII letter is its raw bytes. `rows`: the commit. `left`: control-plane changes outside the plan scope, not part of it. `carried`: the rows
 * that are a control-plane change outside the plan scope and still part of the commit (A200), with the sha256 of its LF-normalized content.
 * Task files and knowledge documents are no control-plane files here (as in ctlcheck.mjs), wherever the project keeps them.
 * @param {Context} ctx @param {string} id @returns {{ rows: ChangedPath[], left: ChangedPath[], carried: Array<{ path: string, sha256: string }> }}
 */
export function commitPaths(ctx, id) {
  const r = git(ctx, ['--no-optional-locks', '-c', 'status.renames=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (r.status !== 0) throw unsupported('git status failed');
  const sc = planScope(ctx, runDir(ctx, id));
  const maps = sc.ok ? sc.rows : [];
  const tasks = ctx.config().get('tasks.dir', '.agents/tasks').replace(/\/+$/, '');
  /** @type {ChangedPath[]} */ const rows = []; /** @type {ChangedPath[]} */ const left = [];
  /** @type {Array<{ path: string, sha256: string }>} */ const carried = [];
  for (const e of r.out.split('\0')) {
    if (e.length < 4) continue;
    const row = { xy: e.slice(0, 2), path: e.slice(3) };
    const p = row.path;
    if (p.startsWith('.agents/runs/') || p.startsWith('.agents/local/')) continue;
    if (needsCQuote(p)) throw unsupported('a changed path git would c-quote');
    const mine = authorizedPath(maps, p) || knownControlArtifact(ctx, id, p) || taskSourceBookkeepingOnly(ctx, id, p) || p.startsWith(`${tasks}/`) || inKnowledgeScope(ctx, p);
    const control = !mine && (p.startsWith('.agents/') || controlPlaneOnly(ctx, p) || (row.xy === '??' && COPIED.includes(p) && ctx.controlRoot !== ctx.root));
    const digest = control && p === CONFIG ? commandsOnlyDigest(ctx) : null;
    if (!control) rows.push(row);
    else if (digest !== null) { rows.push(row); carried.push({ path: p, sha256: digest }); }
    else left.push(row);
  }
  return { rows, left, carried };
}

/** Is something of this path in the index that HEAD does not have (or the other way round)? @param {ChangedPath} r */
export const isStaged = (r) => !/^[ ?!]/.test(r.xy);

/** The pathspec file of git's `--pathspec-from-file ... --pathspec-file-nul`: every path literal, from the top of the working tree, whatever it holds. @param {string[]} paths */
export const pathspecText = (paths) => paths.map((p) => `:(top,literal)${p}\0`).join('');

// @ts-check
// A468 (issue 500): in a run worktree the WHOLE project config is the confirmed main tree's `.agents/config.yaml` (paths.configPath, Context.configFile). This module holds what
// the user sees of that rule: the keys in which the worktree's own copy differs (the `next` note and the `proofline doctor` WARN; key names only, never a value, which may be a
// secret), and the refusal of the commands that WRITE the config when they are started inside a run worktree (they would write a file this run does not read).
import { readFileSync } from 'node:fs';
import { configLines } from './config.mjs';
import { ProoflineError } from './errors.mjs';
import { sharedRoot } from './paths.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** The config lines of FILE (`key=value`), or null when it cannot be read. @param {string} file */
function linesOf(file) { try { return configLines(readFileSync(file, 'latin1').replace(/\r\n/g, '\n')); } catch { return null; } }

/**
 * How the worktree's own `.agents/config.yaml` stands beside the main tree's (the one the run reads): `none` in any root that is no run worktree, `missing` when the worktree
 * has no copy (a git-ignored config), `same`, or `differs` with the keys whose value differs (sorted, a list item counted as its list key). The worktree's copy is read only to
 * name the difference: it decides nothing. Throws the stop of an unconfirmed run worktree (A454) like every reader.
 * @param {Context} ctx @returns {{ kind: 'none' | 'missing' | 'same' | 'differs', keys: string[], file: string }}
 */
export function worktreeConfigState(ctx) {
  const file = ctx.configFile;
  if (ctx.sharedMain() === ctx.root) return { kind: 'none', keys: [], file };
  const own = linesOf(`${ctx.root}/.agents/config.yaml`);
  if (own === null) return { kind: 'missing', keys: [], file };
  const used = linesOf(file) ?? [];
  const a = new Set(own); const b = new Set(used);
  const keys = new Set();
  for (const l of [...own.filter((x) => !b.has(x)), ...used.filter((x) => !a.has(x))]) keys.add(l.slice(0, l.indexOf('=')).replace(/(\.[0-9]+)+$/, ''));
  return keys.size === 0 ? { kind: 'same', keys: [], file } : { kind: 'differs', keys: [...keys].sort(), file };
}

/** The differing keys (empty unless the worktree's copy exists and differs). @param {Context} ctx @returns {string[]} */
export function worktreeConfigDiff(ctx) { return worktreeConfigState(ctx).keys; }

/** A key name that may be printed: plain letters, digits, `_`, `.` and `-`, at most 64 (a worktree's config is the task's text: no escape code or free text reaches the lead). */
const SHOWABLE = /^[A-Za-z0-9_.-]{1,64}$/;

/** At most three printable keys, then how many more (the keys that may not be printed are counted, never shown). @param {string[]} keys */
export function keysShown(keys) {
  const shown = keys.filter((k) => SHOWABLE.test(k)).slice(0, 3);
  const more = keys.length - shown.length;
  if (shown.length === 0) return `${more} key${more === 1 ? '' : 's'}`;
  return `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** The sentence of the note and the doctor WARN, or '' when there is nothing to say. @param {{ kind: string, keys: string[], file: string }} st */
export function configStateText(st) {
  if (st.kind === 'missing') return `this run uses the main tree's config (${st.file}); this run worktree has no copy of .agents/config.yaml`;
  if (st.kind === 'differs') return `this run uses the main tree's config (${st.file}); the worktree's copy differs in ${keysShown(st.keys)}; a change to the worktree's copy takes effect after its merge`;
  return '';
}

/** The ONE note line of `next` (and `status`) when the worktree's config is missing or differs from the main tree's; '' otherwise. @param {Context} ctx */
export function worktreeConfigNote(ctx) {
  const t = configStateText(worktreeConfigState(ctx));
  return t === '' ? '' : `note=CONFIG (A468): ${t}\n`;
}

/**
 * Refuse a command that writes the project config when its root is a run worktree (A468): the run reads the main tree's file, so a write to the worktree's copy would change
 * nothing it uses, and the main tree's is the user's to change from the main tree. WHAT names the command. @param {Context} ctx @param {string} what
 */
export function refuseConfigWrite(ctx, what) {
  if (ctx.sharedMain() === ctx.root) return;
  throw new ProoflineError(`proofline: ${what} writes .agents/config.yaml, and ${ctx.root} is a run worktree: its run reads the main tree's config (A468), so run ${what} in the main tree ${ctx.sharedMain()}; a change of the config that belongs to the task is edited in the worktree's file and takes effect after the merge`, 1, 'CONFIG_IN_WORKTREE');
}

/**
 * The same refusal for the commands of `bin/proofline` that act on a project root without a context (`init`, `upgrade`): ROOT in a run worktree is refused. @param {string} root
 * @param {NodeJS.ProcessEnv} env @param {string} what
 */
export function refuseInRunWorktree(root, env, what) {
  const main = sharedRoot(root, env);
  if (main === root) return;
  throw new ProoflineError(`proofline: ${what} writes the project's .agents (its config.yaml among them), and ${root} is a run worktree: its run reads the main tree's config and code (A454, A458, A468), so run ${what} in the main tree ${main}`, 1, 'CONFIG_IN_WORKTREE');
}

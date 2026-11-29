// @ts-check
// The tracker state of a task (A390, issue #377). The lifecycle calls `trackerSync` at a run start, a pull request, a failure, a recorded merge, a reopen and a batch
// cancel; it sends the built-in GitHub, GitLab, Jira or Linear adapter one operation (`status`, `close` or `reopen`). With tasks.status_map unset only the merge (close
// the GitHub or GitLab issue as completed; Jira and Linear were moved to done by the publish already) and the rollbacks (reopen, cancel) send anything; with the map set
// the run start (in-progress), the pull request (review) and a failure (parked) do too. The issue is the one the run's RECORDED source names (the first line of the first
// `## Context` section of the run's TASK.md, written by the import): a run whose source names another issue is never sent anything. Best effort in every way: bounded in
// time, a failure is one warning line naming the issue, nothing is thrown, the caller's exit code is unchanged; what was done (each step of a walk) is a ledger row.
// A project's own adapter script and the markdown adapter are never sent these operations (their contract is unchanged).
import { readFileSync } from 'node:fs';
import { runTaskAdapter, userScript } from './adapters/index.mjs';
import { statusMapOf } from './adapters/lib.mjs';
import { ledgerAppend } from './lock.mjs';
import { runDir } from './runs.mjs';
import { tmScaled } from './timeouts.mjs';

/** @typedef {import('./context.mjs').Context} Context */

export const TRACKERS = Object.freeze(['github', 'gitlab', 'jira', 'linear']);

/**
 * The task ID of the issue the run's task text was imported from, or null: the first non-empty line after the first `## Context` heading outside a code fence must be
 * the importer's `Source: <adapter> <url>` line (an issue's own text comes later or inside a fence, and cannot take its place).
 * @param {string} adapter @param {string} text the run's TASK.md
 * @returns {string | null}
 */
export function recordedRef(adapter, text) {
  const lines = text.split('\n');
  let fence = false;
  let i = 0;
  for (; i < lines.length; i++) {
    if (/^[ \t]*(```|~~~)/.test(lines[i])) fence = !fence;
    else if (!fence && /^## Context[ \t\r]*$/.test(lines[i])) break;
  }
  for (i++; i < lines.length && lines[i].trim() === ''; i++) { /* blank lines */ }
  const m = i < lines.length ? /^Source: ([a-z]+) (\S+)[ \t\r]*$/.exec(lines[i]) : null;
  if (!m || m[1] !== adapter) return null;
  const url = m[2];
  let r;
  if (adapter === 'github' && (r = /^https:\/\/[^/]+\/[^/]+\/[^/]+\/issues\/([0-9]+)$/.exec(url))) return `GH-${r[1]}`;
  if (adapter === 'gitlab' && (r = /^https:\/\/[^/]+\/.+\/-\/issues\/([0-9]+)$/.exec(url))) return `GL-${r[1]}`;
  if (adapter === 'jira' && (r = /^https:\/\/[^/]+\/browse\/([A-Z][A-Z0-9_]*-[0-9]+)$/.exec(url))) return r[1];
  if (adapter === 'linear' && (r = /^https:\/\/[^/]+\/[^/]+\/issue\/([A-Za-z][A-Za-z0-9]*-[0-9]+)(\/[^/]*)?$/.exec(url))) return r[1].toUpperCase();
  return null;
}

/** Does the run's task come from ADAPTER at all (a Source line of it opens the Context)? @param {string} adapter @param {string} text */
const fromTracker = (adapter, text) => new RegExp(`^## Context[ \\t\\r]*\\n+Source: ${adapter} `, 'm').test(text);

/**
 * What EVENT sends to the adapter, or null for nothing.
 * @param {string} adapter @param {boolean} mapped @param {string} event @param {string} id @returns {string[] | null}
 */
export function trackerOperation(adapter, mapped, event, id) {
  switch (event) {
    case 'start': return mapped ? ['status', id, 'in-progress'] : null;
    case 'review': return mapped ? ['status', id, 'review'] : null;
    case 'parked': return mapped ? ['status', id, 'parked'] : null;
    case 'done': return mapped || adapter === 'github' || adapter === 'gitlab' ? ['close', id] : null;
    case 'reopen': return ['reopen', id, 'in-progress'];
    case 'cancel': return ['reopen', id, 'todo'];
    default: return null;
  }
}

/** One line of text, bounded. @param {string} s */
const line = (s) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 300);

/**
 * The lifecycle hook. EVENT: start | review | parked | done | reopen | cancel. `opt.dir` is the run folder when it is not where runDir finds it (a batch cancel reads the
 * worktree's), `opt.run` replaces the adapter door (tests).
 * @param {Context} ctx @param {string} id @param {string} event
 * @param {{ dir?: string, run?: typeof runTaskAdapter }} [opt]
 */
export function trackerSync(ctx, id, event, opt = {}) {
  /** @param {string} s */
  const warn = (s) => { try { ctx.err(`warning: ${id}: ${s}; the run goes on\n`); } catch { /* best effort */ } };
  try {
    const cfg = ctx.config();
    const adapter = cfg.get('tasks.adapter', 'markdown');
    if (!TRACKERS.includes(adapter) || userScript(ctx.root, adapter) !== '') return;
    const args = trackerOperation(adapter, Object.keys(statusMapOf(cfg)).length > 0, event, id);
    if (args === null) return;
    const dir = opt.dir ?? runDir(ctx, id);
    let task = '';
    try { task = readFileSync(`${dir}/TASK.md`, 'latin1'); } catch { task = ''; }
    if (!fromTracker(adapter, task)) return;
    /** @param {string} to @param {string} detail */
    const record = (to, detail) => { try { ledgerAppend(dir, ctx.role, 'tracker-state', event, to, `${adapter} ${args.join(' ')}${detail !== '' ? `: ${detail}` : ''}`); } catch { /* a record, not a gate */ } };
    if (recordedRef(adapter, task) !== id) {
      warn(`the tracker state was not changed (${event}): the recorded source of the run does not name the ${adapter} issue ${id}`);
      record('refused', 'the recorded source names another issue');
      return;
    }
    let max = cfg.get('tasks.status_block_seconds', '20');
    if (!/^[0-9]{1,3}$/.test(max)) max = '20';
    const secs = tmScaled(cfg, Math.min(300, Math.max(1, Number(max))), 1, 900);
    const r = (opt.run ?? runTaskAdapter)(ctx, adapter, args, { timeoutMs: secs * 1000 });
    if (r === null) return;
    const out = r.stdout.toString('latin1').split('\n').map(line).filter((l) => l !== '');
    const err = r.stderr.toString('latin1').split('\n').map(line).filter((l) => l !== '');
    const steps = out.filter((l) => l.startsWith('step: ') || l.startsWith('unmapped: '));
    if (r.status === 0) {
      for (const e of err.slice(0, 3)) warn(e);
      record(out.length > 0 ? out[out.length - 1].replace(/\s.*/, '') : 'done', [...steps, ...err.slice(0, 3)].join('; '));
      return;
    }
    const why = err.length > 0 ? err[err.length - 1] : r.status > 128 ? `the ${adapter} adapter timed out after ${secs}s (${event})` : `the ${adapter} adapter failed (${event}, exit ${r.status})`;
    warn(why);
    record('failed', [...steps, why].join('; '));
  } catch (e) {
    warn(`the tracker state was not changed (${event}): ${e instanceof Error ? line(e.message) : 'failed'}`);
  }
}

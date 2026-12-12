// @ts-check
// The CI result of a delivery on the tracker (A427, issue #431). The completion report is published before the delivery (`handoff DONE` needs it), so it never saw the
// pull request's CI. `proofline merge` (GitHub) writes the CI result as a SEPARATE comment on the run's issue, from what gh reported about the pull request's checks:
// `pass` only when every check of the merged head passed, `red` with the failed checks, `not known` while a check is still running; a `ci-rerun <job>: <proof>` ledger
// note of the run (DELIVERY.md, A406) adds the re-run of that job and its proof. The comment has its own marker and is edited in place on the next merge attempt (a CI-fix
// round turns `red` into `pass`); the report comment, its digest and verify-completion-report are untouched. Written only for a delivery of THIS project whose PR record
// (`.agents/local/deliver/<ID>/PR`, in the main tree or a run worktree) names the pull request, whose run recorded its GitHub issue as its source and whose report was
// published to it. Best effort: a failure is one warning line and a `ci-result` ledger row; it never changes the merge's exit code.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { userScript, runTaskAdapter } from './adapters/index.mjs';
import { Config } from './config.mjs';
import { ledgerAppend } from './lock.mjs';
import { configPath, isFile } from './paths.mjs';
import { ledgerRows } from './records.mjs';
import { recordedIssue, recordedSource } from './adapters/lib.mjs';
import { asciiLower } from './shellglob.mjs';
import { recordedRef } from './trackersync.mjs';

/** @typedef {import('./context.mjs').Context} Context */
/** @typedef {{ result: 'pass' | 'red' | 'not known' | 'no CI', detail: string }} CiVerdict */

/** One line, control characters dropped, bounded. @param {string} s @param {number} [max] */
const one = (s, max = 600) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** A file's text (a byte string), or '' when it cannot be read. @param {string} f */
const textOf = (f) => { try { return readFileSync(f, 'latin1'); } catch { return ''; } };

/** The marker that makes the CI comment findable again. @param {string} id */
export const ciMarker = (id) => `<!-- proofline:ci:${id} -->`;

/**
 * The delivery of THIS project whose PR record names pull request PR: the tree that holds it (the main tree or a run worktree) and the task id, or null.
 * @param {string} top the main tree @param {string} pr
 * @returns {{ root: string, id: string } | null}
 */
export function deliveryOf(top, pr) {
  const trees = [top];
  try { for (const n of readdirSync(`${top}/.agents/local/worktrees`)) trees.push(`${top}/.agents/local/worktrees/${n}`); } catch { /* no worktree */ }
  for (const root of trees) {
    let ids = [];
    try { ids = readdirSync(`${root}/.agents/local/deliver`); } catch { continue; }
    for (const id of ids) {
      if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
      const f = `${root}/.agents/local/deliver/${id}/PR`;
      if (isFile(f) && textOf(f).replace(/\n+$/, '') === pr) return { root, id };
    }
  }
  return null;
}

/**
 * The text of the CI comment (a byte string): the marker, a heading, the CI line, and per `ci-rerun` note of the run its job, the re-run and the note's proof text.
 * @param {string} id @param {string} pr @param {string} sha @param {CiVerdict} v @param {string[]} reruns the details of the run's `ci-rerun` notes
 */
export function ciText(id, pr, sha, v, reruns) {
  const lines = [ciMarker(id), '**CI of the delivery** (written by `proofline merge` from the checks gh reports for the pull request; the completion report above was published before CI ran and is unchanged)', ''];
  lines.push(`- CI: pull request #${pr}, head ${sha}: ${v.result}${v.detail !== '' ? ` (${one(v.detail, 400)})` : ''}`);
  for (const r of reruns) {
    const m = /^ci-rerun ([^:]+): ([^]*)$/.exec(r);
    const job = one(m ? m[1] : 'a job', 120); const proof = one(m ? m[2] : r.replace(/^ci-rerun\s*/, ''));
    lines.push(`- Re-run: the red job ${job} was re-run once (A406); the proof the lead recorded first (ledger note ci-rerun): ${proof}`);
  }
  if (reruns.length > 0) lines.push(`- Final result after the re-run: ${v.result}`);
  return `${lines.join('\n')}\n`;
}

/**
 * The `-R` value as { host, slug } (`owner/repo`, `host/owner/repo`, `https://host/owner/repo[.git]`), lower case; host '' for a bare owner/repo; null when it is none of those.
 * @param {string} r
 */
export function repoRef(r) {
  const m = /^(?:https?:\/\/)?(?:([A-Za-z0-9.-]+\.[A-Za-z]{2,}(?::[0-9]+)?)\/)?([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(r.trim());
  return m ? { host: asciiLower(m[1] ?? '').replace(/^www\./, ''), slug: asciiLower(m[2]) } : null;
}

/**
 * Post the CI result of pull request PR (head SHA) to the issue of its delivery. Best effort: returns the line to print ('' when there is no tracker delivery here).
 * REPO is the merge's `-R` value ('' none). The PR record holds only a number, so a merge with `-R` posts only when it names the repository of the run's issue (review
 * SEC, fix round 1): pull request 70 of another repository is never reported on this project's issue. Without `-R`, gh targets this checkout's repository, which the
 * adapter checks against the issue's (sourceRepoCheck).
 * @param {Context} ctx @param {string} top the main tree @param {string} pr @param {string} sha @param {CiVerdict} v @param {string} [repo]
 * @returns {string}
 */
export function postCiResult(ctx, top, pr, sha, v, repo = '') {
  try {
    const d = deliveryOf(top, pr);
    if (d === null) return '';
    const cfg = Config.load(d.root === ctx.root ? ctx.configFile : configPath(d.root, ctx.env));   // A468
    const adapter = cfg.get('tasks.adapter', 'markdown');
    if (!['github', 'gitlab', 'jira', 'linear'].includes(adapter) || userScript(d.root, adapter) !== '') return '';
    const dir = `${d.root}/.agents/runs/${d.id}`;
    const task = textOf(`${dir}/TASK.md`);
    if (recordedRef(adapter, task) !== d.id) return '';
    if (repo !== '') {
      // security round 2: the repository AND its host must be the issue's; a bare owner/repo is taken on the issue's host
      const src = recordedIssue(adapter, task);
      const ref = repoRef(repo);
      const issueHost = asciiLower((/^https:\/\/([^/]+)\//.exec(recordedSource(task)?.url ?? '')?.[1] ?? '')).replace(/^www\./, '');
      if (adapter !== 'github' || src === null || src.repo === '' || ref === null || ref.slug !== asciiLower(src.repo) || (ref.host !== '' && ref.host !== issueHost)) return `warning: the CI result was not posted to ${d.id}: pull request ${pr} of ${repo} is not known to be its delivery (its issue is in ${src?.repo || 'another repository'})`;
    }
    if (!ledgerRows(ctx, dir, 'publish-completion-report').some((r) => r.detail.startsWith(`${adapter} `))) return `warning: the CI result of ${d.id} was not posted: its completion report was not published to the ${adapter} issue`;
    if (adapter !== 'github') return `warning: the CI result of ${d.id} was not posted: proofline writes it to a GitHub issue only (A427)`;
    const reruns = ledgerRows(ctx, dir, 'note').map((r) => r.detail).filter((t) => t.startsWith('ci-rerun '));
    const text = ciText(d.id, pr, sha, v, reruns);
    const tmp = mkdtempSync(path.join(tmpdir(), 'pl-ci-'));
    let r;
    try {
      writeFileSync(`${tmp}/ci.md`, Buffer.from(text, 'latin1'));
      r = runTaskAdapter(ctx, adapter, ['ciresult', d.id, `${tmp}/ci.md`], { root: d.root, cwd: d.root, timeoutMs: 120000 });
    } finally { rmSync(tmp, { recursive: true, force: true }); }
    const ok = r !== null && r.status === 0;
    const why = r === null ? 'no adapter' : one(r.stderr.toString('latin1').split('\n').filter((l) => l.trim() !== '').pop() ?? `exit ${r.status}`, 300);
    try { ledgerAppend(dir, ctx.role, 'ci-result', '-', ok ? 'posted' : 'failed', `${adapter} pr=${pr} head=${sha} result=${v.result.replace(/ /g, '-')} reruns=${reruns.length}${ok ? '' : `: ${why}`}`); } catch { /* a record, not a gate */ }
    return ok ? `CI result of ${d.id} posted to its issue: ${v.result}` : `warning: the CI result of ${d.id} was not posted (${why}); the merge is unaffected`;
  } catch (e) {
    return `warning: the CI result was not posted (${e instanceof Error ? one(e.message, 200) : 'failed'}); the merge is unaffected`;
  }
}

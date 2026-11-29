// @ts-check
// `cleanup --batch [--discard-changes]` (issue 370 item 4): the lead cancels the batch in force at the user's request and cleans up what belongs to it, so the user is
// never handed an `rm` command. ONLY the tasks of that batch (`.agents/local/batch/order.tsv`) are touched: per task its run worktree (`.agents/local/worktrees/<ID>`), its
// run records (archived first, as `worktree-remove` and `cleanup` do), its assignments and delivery folders, its evidence worktrees (`$TMPDIR/verify-<ID>[.<focus>]`, the
// rule of A327), then the batch's own files (the `history/` of earlier batches stays). Every other run, worktree and record is left alone. Work is never destroyed silently:
// when a run worktree holds a change git does not have in a commit, or a commit no branch holds, NOTHING is removed and the command names the files; only with
// `--discard-changes`, which the lead adds only after the user said in their own words to discard that work, does it go. Task branches and pull requests stay (they are
// the user's to delete or close), and the sleep inhibitor ends with the session as before.
import { existsSync, lstatSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { requireLead } from './approve.mjs';
import { bdOf } from './batch.mjs';
import { wtLinked } from './commands/runcmds.mjs';
import { fail } from './errors.mjs';
import { git } from './git.mjs';
import { removeEvidenceWorktrees } from './handoff.mjs';
import { hgit } from './hgit.mjs';
import { ledgerAppend } from './lock.mjs';
import { isDir, isFile } from './paths.mjs';
import { fileText, readBytes, sectionValue, textLines, validTaskId } from './records.mjs';
import { copyName, copyUnchanged, isTaskCopy } from './taskcopy.mjs';
import { recordedSource } from './adapters/lib.mjs';
import { archiveRun, sbBlockOnly, worktreeDepFolders } from './runend.mjs';
import { trackerSync } from './trackersync.mjs';
import { rwDir, rwRegistered, worktreeRemove } from './worktree.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** `[ -L P ]` @param {string} p */
function isLink(p) { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } }

/** The run folders under a `.agents/runs` folder. @param {string} d */
function runsIn(d) { try { return readdirSync(d).filter((n) => !n.startsWith('.') && isDir(`${d}/${n}`) && !isLink(`${d}/${n}`)).sort(); } catch { return []; } }

/**
 * The work in a run worktree that removing it would destroy: changed, untracked and git-ignored files (not the run's own records under `.agents/runs/` and `.agents/local/`,
 * not a file the preparation copied in that is still the main tree's exact copy, not a regenerable dependency folder of `worktree_deps.folders`, not the task's own file under the tasks folder (A395: a tracker run's unchanged local copy, or the file a markdown run records
 * and the tracked place it left; the main tree keeps its copy)), and
 * a HEAD that no branch or remote branch holds (commits made on the detached HEAD). `null` when git cannot tell (the worktree is then kept as work).
 * @param {Context} ctx @param {string} wt @param {string} id @returns {string[] | null}
 */
export function unsavedWork(ctx, wt, id) {
  // git-ignored files count too (a notes folder, a local .env): only the regenerable dependency folders of the ecosystems (worktree_deps.folders) and a copied file that is
  // still byte-for-byte the main tree's copy are left out
  const st = hgit(ctx, wt, ['status', '--porcelain', '--ignored=matching', '--untracked-files=all']);
  if (st.status !== 0) return null;
  const copied = textLines(fileText(ctx, `${wt}/.agents/local/worktree-copied`) ?? '');
  const deps = worktreeDepFolders(ctx);
  const main = ctx.sharedMain();
  const sameAsMain = (/** @type {string} */ p) => { const a = readBytes(`${wt}/${p}`); const b = readBytes(`${main}/${p}`); return a !== null && b !== null && a === b; };
  let out = textLines(st.stdout.toString('latin1')).map((l) => l.slice(3)).filter((p) => p !== '' && !p.startsWith('.agents/runs/') && !p.startsWith('.agents/local/')
    && !deps.some((f) => p === f || p === `${f}/` || p.startsWith(`${f}/`) || p.includes(`/${f}/`))
    && !(copied.includes(p) && sameAsMain(p)));
  // the run's own bookkeeping of its task file (A395). A tracker-sourced run: its local copy (isTaskCopy, the test `start` and the worktree cleanup use), and only while its
  // bytes are the ones start recorded (an edited copy is work). A markdown run: the file the run records as its task (`start --task-file` moved it to in-progress/, or
  // the create wrote it there; the status block changes it) and the tracked place it left. Nothing else of that name counts (the task file of the main tree stays).
  const td = ctx.config().get('tasks.dir', '.agents/tasks').replace(/\/+$/, '');
  const rd = `${wt}/.agents/runs/${id}`;
  const rs = recordedSource(fileText(ctx, `${rd}/TASK.md`) ?? '');
  const source = rs !== null && rs.tracker !== 'markdown' ? `${rs.tracker} ${rs.url}` : '';
  const taskPath = existsSync(`${rd}/RUN.yaml`) ? sectionValue(ctx, rd, 'task_source', 'path') : '';
  const own = (/** @type {string} */ p) => {
    if (source !== '') return isTaskCopy(ctx, p, id, source, wt) && copyUnchanged(ctx, id, p, wt);
    if (!p.startsWith(`${td}/`) || !copyName(p.slice(p.lastIndexOf('/') + 1), id)) return false;
    return p === taskPath || git(ctx, ['-C', wt, 'cat-file', '-e', `HEAD:${p}`]).status === 0;
  };
  out = out.filter((p) => !own(p) && !sbBlockOnly(ctx, wt, p, id));
  const held = git(ctx, ['-C', wt, 'for-each-ref', '--contains', 'HEAD', '--count=1', '--format=%(refname)', 'refs/heads', 'refs/remotes']);
  if (held.status !== 0) return null;
  if (held.out.trim() === '') out.push('(commits on its HEAD that no branch holds)');
  return out;
}

/** @param {Context} ctx @param {string[]} args the arguments after `--batch` */
export function batchCancel(ctx, args) {
  requireLead(ctx);
  const usage = 'usage: agent.sh cleanup --batch [--discard-changes]';
  if (args.some((a) => a !== '--discard-changes')) fail(usage);
  const discard = args.includes('--discard-changes');
  if (wtLinked(ctx)) fail('cleanup --batch runs in the main working tree, not inside a task worktree');
  const bd = bdOf(ctx);
  if (isLink(bd) || !isFile(`${bd}/order.tsv`)) fail('cleanup --batch: there is no batch to cancel (.agents/local/batch/order.tsv is missing); a single run is cleaned up with: agent.sh cleanup <ID>');
  const ids = [...new Set(textLines(readBytes(`${bd}/order.tsv`) ?? '').map((l) => l.split('\t')[0]).filter((x) => x !== '' && validTaskId(x) && !/^[^A-Za-z0-9]/.test(x) && !x.includes('..')))];
  const main = ctx.sharedMain();
  // look first, remove nothing: a worktree with work stops the whole cancel unless the user said to discard it
  /** @type {string[]} */ const held = [];
  for (const id of ids) {
    const wt = rwDir(ctx, id);
    if (!rwRegistered(ctx, wt)) continue;
    const w = unsavedWork(ctx, wt, id);
    if (w === null) held.push(`${id}: git could not read its worktree ${wt}`);
    else if (w.length > 0) held.push(`${id}: ${w.slice(0, 6).join(' ')}${w.length > 6 ? ` (+${w.length - 6} more)` : ''}`);
  }
  if (held.length > 0 && !discard) {
    fail(`cleanup --batch refused, nothing was removed: a task worktree of the batch holds work that is in no commit (changed, untracked or git-ignored files):\n  ${held.join('\n  ')}\nTell the user which files these are and ask: they commit or keep them, or they say in their own words to discard them; only then run: agent.sh cleanup --batch --discard-changes`);
  }
  const merged = new Set(textLines(readBytes(`${bd}/merged.tsv`) ?? '').map((l) => l.split('\t')[0]));
  for (const id of ids) {
    const wt = rwDir(ctx, id);
    // A390: a cancelled tracker task goes back to todo (reopened when it was closed), before its run records go; a task the batch merged stays delivered; a failure is a warning
    const own = [`${wt}/.agents/runs/${id}`, `${main}/.agents/runs/${id}`].find((d) => isDir(d) && !isLink(d));
    if (own !== undefined && !merged.has(id)) trackerSync(ctx, id, 'cancel', { dir: own });
    if (rwRegistered(ctx, wt)) {
      for (const r of runsIn(`${wt}/.agents/runs`)) { try { ledgerAppend(`${wt}/.agents/runs/${r}`, 'lead', 'batch-cancel', '-', '-', `cleanup --batch${discard ? ' --discard-changes' : ''}`); } catch { /* the row is a record, not a gate */ } }
      worktreeRemove(ctx, [id, '--force']);
    }
    // a run of the batch in the main tree (not the usual place in a batch, A169): its records are archived and removed; the files of the main tree are not touched
    const rd = `${main}/.agents/runs/${id}`;
    if (isDir(rd) && !isLink(rd)) {
      try { ledgerAppend(rd, 'lead', 'batch-cancel', '-', '-', 'cleanup --batch'); } catch { /* a record, not a gate */ }
      archiveRun(ctx, id, rd);
      rmSync(rd, { recursive: true, force: true });
      const marker = `${main}/${ctx.config().get('active_run_file', '.agents/local/ACTIVE_RUN')}`;
      if (isFile(marker) && textLines(fileText(ctx, marker) ?? '').filter((l) => l.trim() !== '').join('\n') === id) writeFileSync(marker, '');
      ctx.out(`run records removed: ${id} (archived under .agents/local/archive/${id})\n`);
    }
    for (const sub of ['assignments', 'deliver']) {
      const d = `${main}/.agents/local/${sub}/${id}`;
      if (isLink(`${main}/.agents/local/${sub}`) || isLink(d)) continue;
      if (isDir(d)) rmSync(d, { recursive: true, force: true });
    }
    for (const p of removeEvidenceWorktrees(ctx, id)) ctx.out(`evidence worktree removed: ${p}\n`);
  }
  // the batch's own files; the folders of earlier batches (history/) stay
  let names = [];
  try { names = readdirSync(bd); } catch { names = []; }
  for (const n of names) { const f = `${bd}/${n}`; if (isFile(f) && !isLink(f)) rmSync(f, { force: true }); }
  ctx.forget('file:');
  ctx.out(`batch cancelled: ${ids.join(' ')}; its run worktrees, run records (archived), evidence worktrees and batch files are removed; other tasks were not touched\n`);
  ctx.out('kept: the task branches and any pull request of these tasks (the user deletes or closes them), the task files, the archive of each run; the sleep inhibitor ends with this session\n');
  if (existsSync(`${bd}/history`)) ctx.out('kept: the records of earlier batches (.agents/local/batch/history/)\n');
  return 0;
}

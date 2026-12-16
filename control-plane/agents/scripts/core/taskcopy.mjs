// @ts-check
// A395: the local task copy a tracker-sourced run leaves in tasks.dir (A389: `start` wrote it, kept it out of every commit through one anchored line of info/exclude,
// and it stays on disk after the run). Two places retire such a copy: a later `start` of the same issue (the markdown create would refuse the task otherwise) and the
// cleanup of the run's worktree after its proven merge (the copy is no work of the user's). Both use the ONE test of this module, and neither deletes text a person may
// have edited: a copy whose bytes are not the ones `start` recorded is moved to .agents/local/task-copies/ with a note, never removed.
import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { recordedSource } from './adapters/lib.mjs';
import { excludedByProofline, ignoredUntracked } from './git.mjs';
import { sha256File } from './hash.mjs';
import { fsAt } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** The folder of the recorded hashes and the moved copies (the main tree's, shared by every worktree). @param {Context} ctx */
const store = (ctx) => `${ctx.sharedMain()}/.agents/local/task-copies`;

/** Is NAME a task file name of ID (`<ID>.md`, `<ID>-<slug>.md`, never a follow-up `<ID>-FU<n>...`)? @param {string} name @param {string} id */
export const copyName = (name, id) => name === `${id}.md` || (name.startsWith(`${id}-`) && name.endsWith('.md') && !/^-FU[0-9]/.test(name.slice(id.length)));

/** Is P a real folder (no symbolic link)? @param {string} p */
function realDir(p) { try { const s = lstatSync(p); return s.isDirectory() && !s.isSymbolicLink(); } catch { return false; } }

/**
 * Is REL (relative to the root) the task copy of the run ID whose recorded source is SOURCE (`<tracker> <url>`)? All of: directly in tasks.dir or in one of its folders
 * (no `..`, no symbolic link on the way), named like the task, a regular file, its recorded source exactly SOURCE, and ignored by git because of the line start wrote
 * (excludedByProofline: that anchored line decides, nothing negates it, nothing is tracked there). A user's ignored `.env`, notes or a copy un-ignored by `!` is none.
 * @param {Context} ctx @param {string} rel @param {string} id @param {string} source @param {string} [root] the working tree REL is in (default the context's)
 */
export function isTaskCopy(ctx, rel, id, source, root = ctx.root) {
  if (source === '') return false;
  const tasks = ctx.config().get('tasks.dir', '.agents/tasks').replace(/\/+$/, '');
  if (!rel.startsWith(`${tasks}/`)) return false;
  const parts = rel.slice(tasks.length + 1).split('/');
  if (parts.length > 2 || parts.some((x) => x === '' || x === '.' || x === '..')) return false;
  if (!copyName(parts[parts.length - 1], id)) return false;
  if (!realDir(`${root}/${tasks}`) || (parts.length === 2 && !realDir(`${root}/${tasks}/${parts[0]}`))) return false;
  let text;
  try {
    const st = lstatSync(fsAt(root, rel));
    if (!st.isFile() || st.isSymbolicLink()) return false;
    text = readFileSync(fsAt(root, rel), 'latin1');
  } catch { return false; }
  const s = recordedSource(text);
  if (s === null || `${s.tracker} ${s.url}` !== source) return false;
  if (excludedByProofline(ctx, rel, root)) return true;
  // re-review item 7: a project rule (`*.md`, `.agents/tasks/` in its .gitignore) may ignore the copy before start's own line; then git names that rule. The copy is still
  // proofline's when it is the very file start recorded (this path in task-copies/<ID>.tsv) and git ignores it by any rule; a file with no record (a user's <ID>-notes.md) is not
  return recordedPath(ctx, id) === rel && ignoredUntracked(ctx, rel, root);
}

/** The path start recorded for ID's copy, or ''. @param {Context} ctx @param {string} id */
function recordedPath(ctx, id) {
  try { return readFileSync(`${store(ctx)}/${id}.tsv`, 'latin1').split('\t')[0] ?? ''; } catch { return ''; }
}

/** Record the bytes of the copy start just wrote (best effort: without a record a later retire moves the copy instead of removing it). @param {Context} ctx @param {string} id @param {string} rel */
export function recordCopy(ctx, id, rel) {
  try {
    mkdirSync(store(ctx), { recursive: true });
    writeFileSync(`${store(ctx)}/${id}.tsv`, `${rel}\t${sha256File(fsAt(ctx.root, rel))}\n`);
  } catch { /* the move below is the safe side */ }
}

/** Are the bytes of the copy REL (in ROOT) still the ones start recorded for ID? No record is no. @param {Context} ctx @param {string} id @param {string} rel @param {string} [root] */
export function copyUnchanged(ctx, id, rel, root = ctx.root) {
  let rec = '';
  try { rec = readFileSync(`${store(ctx)}/${id}.tsv`, 'latin1'); } catch { return false; }
  const [rp = '', rh = ''] = rec.replace(/\n+$/, '').split('\t');
  return rp === rel && rh !== '' && sha256File(fsAt(root, rel)) === rh;
}

/**
 * Retire the copy REL of ID (isTaskCopy said yes): removed when its bytes are the ones start recorded for it, else moved to .agents/local/task-copies/<ID>-<n>.md (a
 * person may have edited it). Never throws: a failure (the file swapped for a folder, a permission) is one warning and the copy stays. Returns the note to print, or ''.
 * @param {Context} ctx @param {string} id @param {string} rel @param {{ rm?: (f: string | Buffer) => void, unchanged?: typeof copyUnchanged }} [fsx] injectable for the tests
 */
export function retireCopy(ctx, id, rel, fsx = {}) {
  const file = fsAt(ctx.root, rel);
  try {
    if ((fsx.unchanged ?? copyUnchanged)(ctx, id, rel)) {
      (fsx.rm ?? rmSync)(file); // a folder swapped in after the check throws (EISDIR): caught below, nothing is removed
      return `note: ${rel}, the local copy of ${id} from an earlier run, was removed (unchanged since its run started)\n`;
    }
    mkdirSync(store(ctx), { recursive: true });
    // a free slot, taken exclusively (COPYFILE_EXCL: an earlier moved copy is never overwritten); the original goes only after its copy is written
    let n = 1;
    for (; n < 1000; n++) {
      try { copyFileSync(file, `${store(ctx)}/${id}-${n}.md`, constants.COPYFILE_EXCL); break; } catch (e) { if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'EEXIST') throw e; }
    }
    if (n >= 1000) throw new Error(`.agents/local/task-copies holds ${id}-1.md to ${id}-999.md already; remove the ones you do not need`);
    rmSync(file);
    return `note: ${rel}, the local copy of ${id} from an earlier run, is not the one its run recorded (changed, or started before its bytes were recorded): it was moved to .agents/local/task-copies/${id}-${n}.md, nothing was deleted\n`;
  } catch (e) {
    return `warning: ${rel} (the local copy of ${id}) was left where it is: ${e instanceof Error ? e.message.replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 200) : 'it could not be moved'}\n`;
  }
}

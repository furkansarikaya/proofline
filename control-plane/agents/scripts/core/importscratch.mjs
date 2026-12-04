// @ts-check
// A426 (#423 AC-5): the folder the lead made under `.agents/local/scratch/` for the import of a tracker issue (`mktemp -d .agents/local/scratch/XXXXXX`, then the
// import into it, then `agent.sh start <ID>` with that text on stdin). During the run the hook refuses every write under `.agents/local/` (the lead's `rm -rf` too), so the
// folder used to stay behind. `start` finds it by the bytes it read: the one folder directly under `.agents/local/scratch/` that holds, directly, a regular file with exactly
// those bytes; it records the folder in the ledger (`import-scratch`), and the run's cleanup removes that folder and nothing else. No other folder or file of the scratch
// space is ever touched: a folder of another run's import holds other bytes, a file the user keeps there is in no recorded folder.
import { lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { byCodePoint, realpathPosix } from './pathin.mjs';

/** @typedef {import('./context.mjs').Context} Context */

const SCRATCH = '.agents/local/scratch';
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

/** A plain folder, not a link. @param {string} p */
function plainDir(p) { try { const s = lstatSync(p); return s.isDirectory() && !s.isSymbolicLink(); } catch { return false; } }

/**
 * The project-relative import folder whose direct regular file has exactly BODY's bytes, or '' when there is none or more than one (then nothing is recorded).
 * @param {Context} ctx @param {Buffer} body @returns {string}
 */
export function findImportFolder(ctx, body) {
  const root = `${ctx.root}/${SCRATCH}`;
  if (body.length === 0 || !plainDir(`${ctx.root}/.agents`) || !plainDir(`${ctx.root}/.agents/local`) || !plainDir(root)) return '';
  /** @type {string[]} */ const hits = [];
  let names = [];
  try { names = readdirSync(root).sort(byCodePoint); } catch { return ''; }
  for (const n of names) {
    if (!NAME.test(n) || !plainDir(`${root}/${n}`)) continue;
    let files = [];
    try { files = readdirSync(`${root}/${n}`); } catch { continue; }
    const same = files.some((f) => {
      try {
        const st = lstatSync(`${root}/${n}/${f}`);
        return st.isFile() && st.size === body.length && readFileSync(`${root}/${n}/${f}`).equals(body);
      } catch { return false; }
    });
    if (same) hits.push(`${SCRATCH}/${n}`);
  }
  return hits.length === 1 ? hits[0] : '';
}

/**
 * Remove the recorded import folder REL at the run's cleanup. It must still be a plain folder directly under `.agents/local/scratch/` that resolves to itself, and hold only
 * plain files and folders (no link, no nested repository); otherwise it is kept and named. Returns the line to print ('' when the folder is already gone). Never throws.
 * @param {Context} ctx @param {string} rel @param {string} id
 */
export function removeImportFolder(ctx, rel, id) {
  if (!rel.startsWith(`${SCRATCH}/`) || !NAME.test(rel.slice(SCRATCH.length + 1))) return `note: the recorded import folder '${rel}' of ${id} is not a folder of ${SCRATCH}/; nothing was removed\n`;
  const abs = `${ctx.root}/${rel}`;
  try { lstatSync(abs); } catch { return ''; }
  const keep = (/** @type {string} */ why) => `note: ${rel}, the import folder of ${id}, was kept (${why}); remove it yourself when you no longer need it\n`;
  for (const p of [`${ctx.root}/.agents`, `${ctx.root}/.agents/local`, `${ctx.root}/${SCRATCH}`, abs]) if (!plainDir(p)) return keep(`${p.slice(ctx.root.length + 1)} is not a plain folder`);
  try { if (realpathPosix(abs) !== `${realpathPosix(ctx.root)}/${rel}`) return keep('it resolves elsewhere'); } catch { return keep('it cannot be resolved'); }
  /** @param {string} d @returns {string} */
  const why = (d) => {
    let names = [];
    try { names = readdirSync(d); } catch { return 'it cannot be read'; }
    for (const n of names) {
      if (n === '.git') return 'it holds a repository';
      let st;
      try { st = lstatSync(`${d}/${n}`); } catch { return 'it cannot be read'; }
      if (st.isSymbolicLink()) return 'it holds a link';
      if (st.isDirectory()) { const w = why(`${d}/${n}`); if (w !== '') return w; } else if (!st.isFile()) return 'it holds a special file';
    }
    return '';
  };
  const w = why(abs);
  if (w !== '') return keep(w);
  try { rmSync(abs, { recursive: true }); } catch { return keep('it could not be removed'); }
  return `removed the import folder of ${id}: ${rel}\n`;
}

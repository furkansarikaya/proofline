// @ts-check
// The ecosystem definition as flat rows `[id, path, value]` (A245). ecosystems.json is the single source (A173); the flat tsv copy and its sh reader are
// gone, so every reader of the risky/dependency globs, the worktree dependency folders and the capability probes goes through here.
// A458 (issue 495): safe by default. In a run worktree, whose `.agents/ecosystems.json` is tracked content a role can rewrite, `ecosystemRows` and `ecosystemRowsOwn` give the
// TRUSTED definition only (`trustedDefinition`: the confirmed main tree's copy, read once per command); a reader whose key only ADDS a demand asks for the union with
// the worktree's copy by name (`ecosystemRowsUnion`, `ecosystemRowsAll`). The table of every reader is decision A458; tests/core/trusted-scripts-data-495.test.mjs keeps it.
// A458 (fix round 1, R3): this module is the ONLY one that reads or parses the definition file; `rowsOf`, `flattenDefinition`, `readDefinition` and `ecosystemRowsAt` are its
// low-level readers, exported for tests only (no other core or hook module imports them: the test fails on one).
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sharedRoot } from './paths.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** @param {unknown} v */
const scalar = (v) => v === null || typeof v !== 'object';

/**
 * The flat rows `[id, path, value]` of a parsed definition: the same walk as `flatten` of ecosystems.mjs (a test compares the two on the shipped file). It is kept
 * here, not imported, so that a project whose `.agents/ecosystems.mjs` was removed still runs every command (doctor reports the missing file).
 * @param {any} data @returns {string[][]}
 */
export function flattenDefinition(data) {
  /** @type {string[][]} */ const rows = [];
  /** @param {string} id @param {string} p @param {any} v */
  const walk = (id, p, v) => {
    if (Array.isArray(v)) {
      if (v.every(scalar)) for (const x of v) rows.push([id, p, String(x)]);
      else v.forEach((o, i) => { if (scalar(o)) throw new Error(`${id} ${p}: mixed array`); walk(id, `${p}.${i}`, o); });
    } else if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(id, p ? `${p}.${k}` : k, x);
    } else rows.push([id, p, String(v)]);
  };
  walk('*', '', Object.fromEntries(Object.entries(data.global)));
  for (const e of data.ecosystems) {
    const { id, ...rest } = e;
    rows.push([id, 'id', id]);
    walk(id, '', rest);
  }
  return rows;
}

/** The most bytes a definition file may have (the shipped one is about 65 KB). */
const MAX_DEFINITION_BYTES = 4 * 1024 * 1024;

/** The parsed definition in FILE: a regular file (never a symbolic link, a folder or a device) of at most MAX_DEFINITION_BYTES that is valid JSON; null otherwise. @param {string} file */
export function readDefinition(file) {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > MAX_DEFINITION_BYTES) return null;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch { return null; }
}

/** The file name of the definition, the one place it is spelled. */
const FILE = 'ecosystems.json';

/** The definition shipped beside the running core (its own copy). */
export function coreDefinition() { return readDefinition(fileURLToPath(new URL(`../../${FILE}`, import.meta.url))); }

/**
 * THE definition `command_env` is read from (A453), for every reader that has a context (the control plane's runs, the dispatcher, doctor, `discover --verify`, the commands proposal):
 * the definition in the folder above the TRUSTED scripts (`ctx.trustedScripts`): the project's `.agents` copy of the MAIN tree, also when the command runs for a run worktree, so a
 * copy in a worktree (which a role can edit) is never read. In an installed project that main-tree file is the project's installed copy: proofline's code-trust check compares it
 * with the plugin's (codetrust.mjs CODE_DIRS, doctor). When it is missing, not a regular file, larger than the cap or not JSON, the running core's own copy is read, never another
 * project path. A458: the one resolver of the trusted ecosystem data, read once per command (`ctx.once`). The parsed value is shared: never change it. @param {Context} ctx
 */
export function trustedDefinition(ctx) {
  const f = () => readDefinition(path.join(path.resolve(ctx.trustedScripts, '..'), FILE)) ?? coreDefinition();
  return typeof ctx.once === 'function' ? ctx.once('eco-trusted-definition', f) : f();
}

/** The rows of a parsed definition, or null. @param {any} def @returns {string[][] | null} */
function rowsOfDefinition(def) { try { return def ? flattenDefinition(def) : null; } catch { return null; } }

/** The trusted definition (`trustedDefinition`), or the running core's own copy for a stand-in context without the trusted scripts folder (a test's). @param {Context} ctx */
export function trustedDefinitionData(ctx) { return typeof (/** @type {any} */ (ctx).trustedScripts) === 'string' ? trustedDefinition(ctx) : coreDefinition(); }

/**
 * The rows of the trusted definition (A455 `trustedMigrationSets`): `trustedDefinition`, or the running core's own copy for a stand-in context without the trusted scripts folder
 * (a test's). @param {Context} ctx @returns {string[][] | null}
 */
export function trustedDefinitionRows(ctx) {
  return typeof (/** @type {any} */ (ctx).trustedScripts) === 'string' ? trustedRows(ctx) : rowsOfDefinition(coreDefinition());
}

/**
 * The rows of the definition beside a control-plane scripts folder SCRIPTS (`<scripts>/../ecosystems.json`): the runtime hook's reader of `generated_paths`, which has no context
 * and names the main tree's core folder (A454 `coreDir`) or its own. @param {string} scripts @returns {string[][] | null}
 */
export function rowsBesideScripts(scripts) { return rowsOf(`${path.dirname(scripts)}/${FILE}`); }

/**
 * A458 (fix round 1, R4): the rows of the project whose main tree a caller NAMES (`cli worktree-deps <MAIN> <DIR>`, the worktree preparation): the main tree of MAIN by the A454
 * rule (a MAIN inside a run worktree folder resolves to its confirmed main tree, an unconfirmed one stops), then that main tree's own definition, else the running core's. The
 * invoking command's own project gives `ecosystemRows` (the same rows, read once). @param {Context} ctx @param {string} main @returns {string[][] | null}
 */
export function ecosystemRowsForMain(ctx, main) {
  const m = sharedRoot(main, ctx.env);
  if (path.resolve(m) === path.resolve(ctx.root)) return ecosystemRows(ctx);
  return rowsOf(`${m}/.agents/${FILE}`) ?? rowsOfDefinition(coreDefinition());
}

/** @param {string} f */
function size(f) { try { return statSync(f).size; } catch { return 0; } }

/** The rows of one ecosystems.json, or null when it is missing, empty, not JSON or not a definition. @param {string} file @returns {string[][] | null} */
export function rowsOf(file) {
  if (size(file) === 0) return null;
  try { return flattenDefinition(JSON.parse(readFileSync(file, 'utf8'))); } catch { return null; }
}

/**
 * The project's definition (`<agents>/ecosystems.json`), else the control plane's own (the folder above the scripts folder): a project without its own
 * definition, or with an unreadable one, still gets the shipped data. Null when neither is readable (a missing definition grants nothing).
 * @param {string} agents the project's .agents folder @param {string} shipped the control plane's own folder (holds ecosystems.json) @returns {string[][] | null}
 */
export function ecosystemRowsAt(agents, shipped) {
  const own = rowsOf(`${agents}/${FILE}`);
  if (own) return own;
  if (path.resolve(shipped) !== path.resolve(agents) && existsSync(`${shipped}/${FILE}`)) return rowsOf(`${shipped}/${FILE}`);
  return null;
}

/**
 * Does this command run for a confirmed run worktree (its trusted scripts are the main tree's, A454)? A stand-in context without the trusted scripts folder (a test's) does not.
 * An unconfirmed run worktree stops the command here (the ProoflineError of `sharedRoot`). @param {Context} ctx
 */
export function inRunWorktree(ctx) {
  const c = /** @type {any} */ (ctx);
  if (typeof c.scripts !== 'string') return false;
  const ts = c.trustedScripts;
  return typeof ts === 'string' && path.resolve(ts) !== path.resolve(c.scripts);
}

/** The rows of the trusted definition (`trustedDefinition`), once per command; null when it is not a definition. @param {Context} ctx @returns {string[][] | null} */
function trustedRows(ctx) {
  return ctx.once('eco-rows-trusted', () => rowsOfDefinition(trustedDefinition(ctx)));
}

/** The rows of the project's own copy (`.agents/ecosystems.json` of the root, else the copy beside the running scripts): the main tree's rule. @param {Context} ctx */
const projectRows = (ctx) => ecosystemRowsAt(ctx.agents, path.resolve(ctx.scriptDir, '..'));

/**
 * The rows for this invocation, safe for every key (A458): in the main tree, the project's definition, as before; in a run worktree the trusted definition ONLY, so a key whose
 * entries remove or relax a demand, a check, a budget or a cleanup can never be changed by the worktree's copy. @param {Context} ctx @returns {string[][] | null}
 */
export function ecosystemRows(ctx) {
  return ctx.once('eco-rows', () => (inRunWorktree(ctx) ? trustedRows(ctx) : projectRows(ctx)));
}

/**
 * A458: the rows for a reader whose key only ADDS a demand (A455 `ecosystemSets`: the risky, dependency, UI and migration globs): in a run worktree the trusted definition followed by
 * the worktree's copy, so a copy can add an entry and never remove one; in the main tree the same rows as `ecosystemRows`. @param {Context} ctx @returns {string[][] | null}
 */
export function ecosystemRowsUnion(ctx) {
  return ctx.once('eco-rows-union', () => {
    if (!inRunWorktree(ctx)) return ecosystemRows(ctx);
    const tr = trustedRows(ctx); const local = projectRows(ctx);
    return tr && local ? [...tr, ...local] : tr ?? local;
  });
}

/**
 * The rows of EVERY copy of the definition this invocation can see, one after the other: the control plane's own (the folder above its scripts), the trusted scripts' (the main
 * tree's, when the command runs in a run worktree) and the project's `.agents/ecosystems.json`. A reader that must not be blinded (the scan for real waits, issue 265) takes the
 * union: a copy the project ships adds names and cannot remove one of another copy. That holds when another copy exists (the dev layout; a run worktree, where the main tree's trusted copy is a different file); in an installed project the trusted copy and the project's are the same file and the defence is the owns guard, codeAudit and the eco-pin (A276). Null when none is readable.
 * @param {Context} ctx @returns {string[][] | null}
 */
export function ecosystemRowsAll(ctx) {
  return ctx.once('eco-rows-all', () => {
    const files = [...new Set([`${path.resolve(ctx.scriptDir, '..')}/${FILE}`, `${path.resolve(ctx.trustedScripts, '..')}/${FILE}`, `${ctx.agents}/${FILE}`])];
    /** @type {string[][]} */ const all = [];
    for (const f of files) { const r = rowsOf(f); if (r) all.push(...r); }
    return all.length > 0 ? all : null;
  });
}

/**
 * The rows of the control plane's own copy only (the folder above its scripts), for what a project must not be able to change, such as the folders a scan does not walk and the
 * advisory sources. A458: in a run worktree the folder above the scripts is the worktree's tracked copy, so the trusted definition is read instead. @param {Context} ctx @returns {string[][] | null}
 */
export function ecosystemRowsOwn(ctx) { return inRunWorktree(ctx) ? trustedRows(ctx) : rowsOf(`${path.resolve(ctx.scriptDir, '..')}/${FILE}`); }

// @ts-check
// PreToolUse guard of the file-writing tools (Write, Edit, MultiEdit, NotebookEdit) and, through fileTool, of Codex's patch tools. The non-Bash
// part of the `pretool)` case of proofline-hook.sh, in its order: the git-hook files, the database guard, the lead's ban on product files
// without a run (A169), then with a run: links and hard links, the role's paths, the copy's boundary (A120), the language of run files (A171).
// A refusal is thrown as kit.Deny (the router renders it); a guard that finds nothing to refuse returns null. The router has run baseline() and
// handles the Skill tool; Codex's patch tools come here too (their file headers are the targets).
import { deny } from './kit.mjs';
import { alwaysProtected, controlRecord, erasable, mainCopyOfWorktreeRun, nrPathOk, outsideOk, relpath, relpathAbs, roTail, targetOk } from './paths.mjs';
import { dbCheckToken, dbLoad } from './db.mjs';
import { jget } from '../lib/text.mjs';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** @typedef {import('../lib/context.mjs').HookContext} Ctx */

/** @param {unknown} input @param {Ctx} ctx */
export async function writeGuard(input, ctx) {
  const tool = jget(input ?? ctx.input, 'tool_name');
  return fileTool(ctx, tool);
}

/** The targets a tool names: the path of a file tool, the file headers of a Codex patch. @param {Ctx} ctx @param {string} tool @returns {{ targets: string[], erase: string[] } | null} null: no target path while nothing is active (the shell exits there) */
function collectTargets(ctx, tool) {
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const p = ctx.get('tool_input.file_path', 'tool_input.notebook_path', 'tool_input.path');
    if (p === '') {
      if (ctx.act !== '') deny(`${tool} without a target path`);
      return null;
    }
    const t = p.split('\n');
    if (t.length > 1) t.push(p); // a path with a newline is also one whole path
    return { targets: t, erase: [] };
  }
  if (/[Pp]atch/.test(tool)) {
    const text = ctx.get('tool_input');
    /** @type {string[]} */ const targets = []; /** @type {string[]} */ const erase = [];
    for (const line of text.split('\n')) {
      for (const m of line.matchAll(/\*\*\* (Add|Update|Delete) File: [^\\"]+|\*\*\* Move to: [^\\"]+/g)) {
        const t = m[0].replace(/^\*\*\* [A-Za-z ]*: /, '');
        targets.push(t);
        if (m[1] === 'Delete') erase.push(m[0].replace(/^\*\*\* Delete File: /, ''));
      }
    }
    return { targets, erase };
  }
  return { targets: [], erase: [] };
}

/**
 * The pipeline of a tool that names files (or none: Read, Grep, Glob).
 * @param {Ctx} ctx @param {string} tool @returns {Promise<null>}
 */
export async function fileTool(ctx, tool) {
  if (!ctx.installed) return null;
  const got = collectTargets(ctx, tool);
  if (!got) return null;
  const { targets, erase } = got;
  for (const tg of targets) if (alwaysProtected(await relpath(ctx, tg))) deny(`${tool} ${tg} wires the git hooks; it is never changed by an agent`);
  if (tool !== 'Read' && tool !== 'Grep' && tool !== 'Glob') for (const tg of targets) if (controlRecord(await relpath(ctx, tg))) deny(`${tool} ${tg}: the record of the tracker issues proofline created is written only by agent.sh (A442)`);
  if (/^(Read|Edit|Write|MultiEdit|NotebookEdit|Grep|Glob)$/.test(tool) || /[Pp]atch/.test(tool)) await dbGuardFiles(ctx, tool, targets);
  // A396: never a copy of a worktree run's files in the main tree (with or without an active run in this tree)
  if (tool !== 'Read' && tool !== 'Grep' && tool !== 'Glob') for (const tg of targets) { const why = await mainCopyOfWorktreeRun(ctx, tg); if (why !== null) deny(`${tool} ${tg}: ${why}`); }
  if (ctx.act === '') { // A169: no run, the lead's main session: the ban on product files holds here too
    if (ctx.role === 'lead' && !ctx.sub) {
      for (const tg of targets) {
        const why = await nrPathOk(ctx, await relpath(ctx, tg));
        if (why !== null) deny(`${tool} ${tg}: ${why}`);
      }
    }
    return null;
  }
  // A455 (issue 488 B-4): a generated file (ecosystems.json `generated_paths`) is not edited by hand while a run is open, whoever asks: the tool that generates it may write it
  if (tool !== 'Read' && tool !== 'Grep' && tool !== 'Glob') {
    for (const tg of targets) {
      const { rel, ci } = await relpathAbs(ctx, tg);
      if (!rel.startsWith('@') && await generatedPath(ctx, rel, ci)) deny(`${tool} ${tg}: ${rel} is a generated file (generated_paths of .agents/ecosystems.json: the migration tool writes it beside the migration); do not edit it by hand: run the tool that generates it through the shell instead (A455)`);
    }
  }
  for (const tg of targets) {
    let why = await targetOk(ctx, tg);
    if (why !== null) {
      // a patch that only deletes a file the run created (see erasable)
      if (targets.filter((x) => x === tg).length === 1 && erase.includes(tg) && await erasable(ctx, tg)) continue;
      deny(`${tool} ${tg}: ${why}${roTail(ctx)}`);
    }
    // A120: the file tools write nothing outside the copy (the shell guard handles shell writes, A97)
    if (await relpath(ctx, tg) === '@outside') {
      why = await outsideOk(ctx, tg);
      if (why !== null) deny(`${tool} ${tg}: ${why}`);
    }
  }
  // A171: run files are English; the text about to be written goes through `agent.sh language-check`
  if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit') await languageCheck(ctx, tool);
  return null;
}

/**
 * The database guard of a file tool: the targets, then the path and pattern fields of the input (`db_load` and the dbt loop of the shell hook).
 * @param {Ctx} ctx @param {string} tool @param {string[]} targets
 */
export async function dbGuardFiles(ctx, tool, targets) {
  await dbLoad(ctx);
  /** @type {string[]} */ const toks = [...targets];
  for (const k of ['tool_input.file_path', 'tool_input.notebook_path', 'tool_input.path', 'tool_input.pattern']) toks.push(...ctx.get(k).split('\n'));
  for (const t of toks) if (t !== '') dbCheckToken(ctx, t, tool);
}

/** @param {Ctx} ctx @param {string} tool */
async function languageCheck(ctx, tool) {
  const { rel: lp, ci } = await relpathAbs(ctx, ctx.get('tool_input.file_path', 'tool_input.path')); // A278: on a volume that folds case `.MD` and `Questions/` are the same files
  // A178: exactly .agents/runs/<ID>/questions/NNN.md (the question block for the user, in the user's language) is not checked
  if (lp.startsWith('.agents/runs/') && lp.indexOf('/', 13) >= 0) {
    const lq = lp.slice(lp.indexOf('/', 13) + 1);
    if (/^questions\/[0-9][0-9][0-9]\.md$/.test(lq)) return;
  }
  const g = (/** @type {string} */ s) => new RegExp(`^${s.replace(/[.]/g, '\\.').replace(/\*/g, '.*')}$`, ci ? 'si' : 's').test(lp);
  if (['.agents/runs/*/dispatch/*', '.agents/runs/*/scratch/*', '.agents/runs/*/gates/*', '.agents/runs/*/LEDGER.log', '.agents/runs/*/HOOKS.log', '.agents/runs/*/reviews/visual-proof/*', '.agents/runs/*/reports/qa-evidence/*'].some(g)) return;
  if (!['.agents/runs/*/*.md', '.agents/runs/*/*.yaml', '.agents/runs/*/*.json'].some(g)) return;
  let text;
  if (tool === 'MultiEdit') { // the new_string of every edit, as text (a JSON array would hide the line starts)
    const edits = /** @type {any} */ (ctx.input)?.tool_input?.edits;
    text = '';
    if (Array.isArray(edits)) for (const e of edits) if (e && typeof e.new_string === 'string') text += `${e.new_string}\n`;
  } else text = `${ctx.get('tool_input.content', 'tool_input.new_string')}\n`;
  const r = await ctx.agent(['language-check', '-', lp], { input: text });
  if (r.status !== 0) deny(`${tool} ${lp}: ${(r.stdout + r.stderr).replace(/\n+$/, '')}`);
}

/** Per-event memo of the generated-path matcher. @type {WeakMap<object, Promise<((rel: string, ci: boolean) => boolean) | null>>} */
const GENERATED = new WeakMap();

/**
 * A455: is REL a generated path? The globs are the `generated_paths` of the main tree's `.agents/ecosystems.json`, read in this process through the project's own core
 * (core/ecodata.mjs rows, core/shellglob.mjs matcher): no process is started and nothing is walked. When that file cannot be read (missing, not JSON), the core's own shipped
 * copy is read (the control plane's `ecosystems.json` beside the core this hook belongs to); only when neither is readable is nothing refused (a tripwire, not a boundary,
 * docs/limits.md A455.1). On a volume that folds case both sides are compared in ASCII lower case (a refusal: the wider match is the safe one). @param {Ctx} ctx @param {string} rel @param {boolean} ci
 */
async function generatedPath(ctx, rel, ci) {
  let m = GENERATED.get(ctx);
  if (!m) {
    m = (async () => {
      const own = fileURLToPath(new URL('../../../../control-plane/agents/scripts', import.meta.url));   // the core shipped with this hook (a checkout or the plugin)
      const project = ctx.agents?.coreDir ?? '';
      const core = project !== '' && existsSync(`${project}/core/ecodata.mjs`) ? project : own;
      try {
        let eco = await import(pathToFileURL(`${core}/core/ecodata.mjs`).href);
        // A458: the definition is read by ecodata.mjs `rowsBesideScripts` only; a project core older than it is read through the core shipped with this hook
        if (typeof eco.rowsBesideScripts !== 'function') eco = await import(pathToFileURL(`${own}/core/ecodata.mjs`).href);
        const sg = await import(pathToFileURL(`${core}/core/shellglob.mjs`).href);
        const rows = (project !== '' ? eco.rowsBesideScripts(project) : null) ?? eco.rowsBesideScripts(own) ?? [];
        const globs = [...new Set(rows.filter((/** @type {string[]} */ r) => r[0] !== '*' && r[1] === 'generated_paths' && r[2] !== '').map((/** @type {string[]} */ r) => r[2]))].join(' ');
        if (globs === '') return null;
        const low = sg.asciiLower(globs);
        return (/** @type {string} */ p, /** @type {boolean} */ fold) => (fold ? sg.pathMatches(sg.asciiLower(p), low) : sg.pathMatches(p, globs));
      } catch { return null; }
    })();
    GENERATED.set(ctx, m);
  }
  const f = await m;
  return f !== null && !rel.includes('\n') && f(rel, ci);
}

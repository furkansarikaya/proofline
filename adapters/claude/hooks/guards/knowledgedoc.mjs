// @ts-check
// A497 (issue 550 AC-1): in the knowledge step the lead may only add lines at the end of a document that the plan scope names (A424) or of a design contract that existed before the run; any
// other write to it makes the gates not pass or goes unreviewed, so it is refused before it is made, with the way a fix takes. The rule is the core's (commands/verify.mjs `knowledgeEditRefusal`); this file only tells the core what the
// file will hold after the write.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** @param {string} t @param {unknown} e one edit of Edit or MultiEdit @returns {string | null} the text after it, null when the edit does not apply */
function edited(t, e) {
  const { old_string: from0, new_string: to0, replace_all: all } = /** @type {Record<string, unknown>} */ (e ?? {});
  if (typeof from0 !== 'string' || typeof to0 !== 'string' || from0 === '') return null;
  const crlf = (/** @type {string} */ s) => s.replace(/\r?\n/g, '\r\n');
  const [from, to] = !t.includes(from0) && t.includes('\r\n') ? [crlf(from0), crlf(to0)] : [from0, to0];   // the file tools match a CRLF file by its LF text
  if (!t.includes(from)) return null;
  return all === true ? t.split(from).join(to) : t.replace(from, () => to);
}

/**
 * Does the shell COMMAND only add to REL? It names REL as the target of `>>`, and its file name occurs nowhere else (another part could write it through `cd` or another spelling of the
 * path), unless the whole command is one plain echo or printf. @param {string} command @param {string} rel
 */
function appendsOnly(command, rel) {
  const q = rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rest = command.replace(new RegExp(`>>[ \\t]*(["']?)[^\\s"'<>|&;()]*${q}\\1(?=$|[\\s<>|&;)])`, 'g'), '');
  if (rest === command) return false;
  const name = rel.slice(rel.lastIndexOf('/') + 1).toLowerCase();
  return !rest.replace(/["'\\]/g, '').toLowerCase().includes(name) || /^\s*(echo|printf)\s[^;&|<>()\x60$\n]*$/.test(rest.trimEnd());
}

/** What REL will hold: its bytes, 'append', or null when the write cannot be read from the call. @param {import('../lib/context.mjs').HookContext} ctx @param {string} rel @returns {Buffer | 'append' | null} */
function after(ctx, rel) {
  const { tool_name: tool, tool_input: input } = /** @type {any} */ (ctx.input) ?? {};
  if (tool === 'Bash') return appendsOnly(String(input?.command ?? ''), rel) ? 'append' : null;
  if (tool === 'Write') return typeof input?.content === 'string' ? Buffer.from(input.content, 'utf8') : null;
  if (tool !== 'Edit' && tool !== 'MultiEdit') return null;
  /** @type {string | null} */ let t;
  try { t = readFileSync(`${ctx.sroot}/${rel}`, 'utf8'); } catch { return null; }
  for (const e of tool === 'Edit' ? [input] : Array.isArray(input?.edits) ? input.edits : [null]) { t = edited(t, e); if (t === null) return null; }
  return Buffer.from(t, 'utf8');
}

/** @param {import('../lib/context.mjs').HookContext} ctx @param {string} rel @returns {Promise<string | null>} the refusal, null when the write may go on */
export async function knowledgeDocRefusal(ctx, rel) {
  if (!ctx.agents) return null;
  const core = `${ctx.agents.coreDir}/core`;
  const { knowledgeEditRefusal } = await import(pathToFileURL(`${core}/commands/verify.mjs`).href);
  if (typeof knowledgeEditRefusal !== 'function') return null;   // a project core older than this rule: `next` and DONE still see the change
  const { Context } = await import(pathToFileURL(`${core}/context.mjs`).href);
  // the core works on byte strings (latin1), the hook on text
  const c = new Context({ env: { ...ctx.env, AGENT_ROLE: ctx.role }, cwd: ctx.sroot, mainRoot: ctx.mainRoot }, ctx.agentPath);
  const why = knowledgeEditRefusal(c, ctx.act, Buffer.from(rel, 'utf8').toString('latin1'), after(ctx, rel));
  return why === '' ? null : Buffer.from(why, 'latin1').toString('utf8');
}

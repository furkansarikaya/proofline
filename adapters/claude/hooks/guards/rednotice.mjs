// @ts-check
// A494 (issue 552 AC-4): an implementer that writes a scope path with no RED record is told before its next write (Claude Code and Codex: PreToolUse `additionalContext`).
// A notice, never a refusal: a failing test often needs a stub first. The rule is the core's (commands/verify.mjs `writeWithoutRedNotice`, the rule of the DONE check); this file
// only keeps the once-only rule for a path in a session (.agents/local/red-notice/<run>.<session>-<agent>, one path a line) and hands the core the paths the guards saw written.
import { pathToFileURL } from 'node:url';
import { append, mkdirp, names, readText, rmf } from '../lib/fsx.mjs';
import { safe } from '../lib/text.mjs';

/** @param {import('../lib/context.mjs').HookContext} ctx @param {string[]} rels the project-relative paths this call writes @returns {Promise<string>} '' when there is nothing to say */
export async function redNotice(ctx, rels) {
  const dir = `${ctx.localDir}/red-notice`;
  const file = `${dir}/${ctx.act}.${safe(ctx.get('session_id'))}-${ctx.aidf}`;
  const told = new Set(readText(file).split('\n'));
  const fresh = rels.filter((r) => !told.has(r) && !r.startsWith('.agents/') && !r.includes('\n'));
  if (fresh.length === 0 || !ctx.agents) return '';
  try {
    const core = `${ctx.agents.coreDir}/core`;
    const { Context } = await import(pathToFileURL(`${core}/context.mjs`).href);
    const { writeWithoutRedNotice } = await import(pathToFileURL(`${core}/commands/verify.mjs`).href);
    // the core works on byte strings (latin1), the hook on text
    const c = new Context({ env: { ...ctx.env, AGENT_ROLE: ctx.role }, cwd: ctx.sroot, mainRoot: ctx.mainRoot }, ctx.agentPath);
    const got = writeWithoutRedNotice(c, ctx.act, fresh.map((r) => Buffer.from(r, 'utf8').toString('latin1')));
    if (got.text === '') return '';
    for (const n of names(dir)) if (!n.startsWith(`${ctx.act}.`)) rmf(`${dir}/${n}`);   // the markers of earlier runs
    if (!mkdirp(dir)) return '';   // a notice that cannot be remembered would come with every write (append throws for the same reason)
    append(file, got.paths.map((/** @type {string} */ p) => `${Buffer.from(p, 'latin1').toString('utf8')}\n`).join(''));
    return Buffer.from(got.text, 'latin1').toString('utf8');
  } catch { return ''; }   // information only: an unreadable run or an older project core never stops a write; the DONE check stays
}

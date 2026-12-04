// @ts-check
// PostToolUse (issue 420: the option UI of A367 and A381 is gone; every question is answered in writing): (1) the lead's TaskStop of a specialist clears its running markers (A398: SubagentStop does not run for a stopped subagent);
// (2) relay the record and window outcomes that subagent hooks wrote (SubagentStop context reaches only the subagent) to the lead.
import { readFileSync, rmdirSync } from 'node:fs';
import { isFile, names, rmf } from '../lib/fsx.mjs';
import { jesc, cmdSubst } from '../lib/text.mjs';

/** @param {import('../lib/context.mjs').HookContext} ctx */
export async function handle(ctx) {
  if (!ctx.parsed || ctx.sub || ctx.role !== 'lead') return undefined;
  let line = '';
  if (ctx.get('tool_name') === 'TaskStop') line = await (await import('../guards/launch.mjs')).clearStopped(ctx);
  const dir = `${ctx.localDir}/records`;
  let all = '';
  for (const n of names(dir)) {
    if (!n.endsWith('.txt') || n.startsWith('.')) continue;
    const f = `${dir}/${n}`;
    if (!isFile(f)) continue;
    all += readFileSync(f, 'utf8');
    rmf(f);
    try { rmdirSync(`${f.slice(0, -4)}.lock`); } catch { /* not there or not empty */ }
  }
  if (all === '' && line === '') return undefined;
  const text = `${line}${line !== '' && all !== '' ? ' ' : ''}${cmdSubst(all)}`;
  return `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"${jesc(text)}"}}\n`;
}

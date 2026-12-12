// @ts-check
// SessionStart: tell the lead its skill, the active run and the next step (bounded, A200), and say when plugin and project install differ (A194).
import { fileURLToPath } from 'node:url';
import { isFile, readText } from '../lib/fsx.mjs';
import { jesc } from '../lib/text.mjs';

/** The text of lib/session-head.txt, placeholders unexpanded (the context budget measures the file, not this constant). */
const HEAD_TEMPLATE = "proofline installed; you are the lead; use the proofline-lead skill (${skill}) (never through the Skill tool: proofline skills are not model-invocable); active run: ${act !== '' ? act : 'none'}; next step: ${next}";

/** @param {import('../lib/context.mjs').HookContext} ctx */
export async function handle(ctx) {
  if (ctx.role !== 'lead' || ctx.sub) return undefined;
  if (!ctx.once()) return undefined;
  try { ctx.sweep(); await ctx.flush(); } catch { /* housekeeping never blanks the session message */ }
  const plugin = ctx.env.CLAUDE_PLUGIN_ROOT ?? '';
  let skill;
  if (ctx.rt === 'codex') skill = '.agents/skills/proofline-lead/SKILL.md';
  else skill = plugin !== '' ? `${plugin}/skills/proofline-lead/SKILL.md` : '.agents/skills/proofline-lead/SKILL.md';
  const act = ctx.act;
  let nxt;
  if (act !== '' && act !== 'INVALID') {
    // A200: bounded (hook.next_budget_seconds of the runtime's 30): the session starts at once and the lead asks `agent.sh next` itself
    /** @type {import('../lib/agent.mjs').AgentResult} */
    let r;
    try { r = await ctx.agent(['next', act], { keepRole: true, budgetMs: ctx.nextBudget * 1000 }); } catch (e) { r = { status: 70, stdout: '', stderr: String(e), timedOut: false }; } // said, not hidden
    nxt = (r.stdout + r.stderr).split('\n').filter((l) => l.startsWith('next=')).map((l) => l.slice(5)).join('; ');
    if (r.timedOut) nxt = `run sh .agents/scripts/agent.sh next ${act} (the session check did not finish within the hook's time budget)`;
    // a moved command that failed (a missing node: 127) is said, not hidden: SessionStart cannot block, the PreToolUse guards deny until it is fixed
    if (r.status !== 0 && !r.timedOut && nxt === '') nxt = `agent.sh next exited ${r.status}: this command runs in Node; the user must check that Node 22.13 or newer is on PATH (every tool call is denied until then)`;
  } else nxt = 'no active run: start one with the proofline-lead skill';
  // A194: the plugin and the project's install are different versions: one line, and the lead says so before it starts a run
  let svMsg = '';
  if (plugin !== '' && isFile(`${plugin}/.claude-plugin/plugin.json`)) {
    const sp = /"version"[ \t\r\n]*:[ \t\r\n]*"([^"]*)"/.exec(readText(`${plugin}/.claude-plugin/plugin.json`).split('\n').find((l) => /"version"[ \t]*:[ \t]*"[^"]*"/.test(l)) ?? '')?.[1] ?? '';
    let si = '';
    for (const l of readText(`${ctx.mainRoot}/.agents/config.yaml`).split('\n')) {   // A468: the main tree's config
      const m = /^proofline_version:[ \t\r\n]*"?([0-9][0-9.]*)/.exec(l);
      if (m) { si = m[1]; break; }
    }
    if (sp !== '' && si !== '' && sp !== si) svMsg = `proofline version mismatch: plugin ${sp}, this project's install ${si}; run /proofline upgrade (or update the plugin if the project is the newer one)`;
  }
  const next = nxt !== '' ? nxt : `agent.sh next ${act} failed`;
  // A230: the text is the template file lib/session-head.txt (its size is what `proofline doctor` and the context budget measure, without reading this code)
  // a missing or empty file (an old install, a partial upgrade) must not blank the message: the same text is embedded here (a test keeps the two equal)
  const tpl = readText(fileURLToPath(new URL('../lib/session-head.txt', import.meta.url))).replace(/\n$/, '') || HEAD_TEMPLATE;
  const head = tpl.replace(/\$\{skill\}|\$\{act !== '' \? act : 'none'\}|\$\{next\}/g, (m) => (m === '${skill}' ? skill : m === '${next}' ? next : act !== '' ? act : 'none'));
  if (svMsg !== '') {
    const c = `${head}. ${svMsg}. Tell the user this before you start a run.`;
    return `{"systemMessage":"${jesc(svMsg)}","hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"${jesc(c)}"}}\n`;
  }
  return `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"${jesc(head)}"}}\n`;
}

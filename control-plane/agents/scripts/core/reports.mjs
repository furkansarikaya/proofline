// @ts-check
// Read-only views of a run built from its records: `summary` (and the `--status` form), `digest`, `plan-section`, `report-tokens`,
// `report-execution` and `report-facts` (agent.sh 7363-7420, 8880-8940). Counts and statuses come from the records, never from text.
import { readFileSync, statSync } from 'node:fs';
import { fail, ProoflineError, unsupported } from './errors.mjs';
import { gateFingerprint } from './fingerprint.mjs';
import { edgeCaseChainLines, followupNoteLines } from './edgecases.mjs';
import { fixRoundsFactsText, fixRoundsUsed, gateFocusStatus, gateStatus, gateUnsupportedFocuses, maxFixRounds, maxSecretsFixRounds, requiredGates, secretsFixRoundsLedger, secretsFixRoundsUsed, statusBeforeAmend, taskOwnedPaths } from './gates.mjs';
import { listNames } from './ledger.mjs';
import { driftFollowUps } from './contractdocs.mjs';
import { DEFAULT_FALLBACK, knowledgeDefaultTaken, knowledgeSuggestions } from './ksuggest.mjs';
import { gateFacts, knownIssuesListed } from './knownissues.mjs';
import { frictionCount, gateReportIds, nextStep, nextWithoutRun } from './next.mjs';
import { isFile } from './paths.mjs';
import { PathKinds, scopeKindRows } from './pathkind.mjs';
import { fileLines, fileText, gatesEnforced, ledgerRows, sectionValue, textLines, WS } from './records.mjs';
import { activeRun, requireRun, runDir } from './runs.mjs';
import { pipelineClass, pipelineClassValid, pipelineDeclared, riskGateFocuses, tierEffective } from './signals.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** `ua`: the value, or the word `unavailable`. @param {string} s */
const ua = (s) => (s !== '' ? s : 'unavailable');
/** @param {string} f */
function exists(f) { try { statSync(f); return true; } catch { return false; } }

/** `resolve_topology` as `summary` calls it (stderr dropped, failure = nothing). @param {Context} ctx @param {string} d */
function topology(ctx, d) {
  const t = sectionValue(ctx, d, 'execution', 'topology');
  if (t === 'standalone' || t === 'orchestrated') return t;
  const c = ctx.config().get('default_topology', '');
  return c === 'standalone' || c === 'orchestrated' ? c : '';
}

/** `gate_label ID GATE MODE NOW` @param {Context} ctx @param {string} d @param {string} id @param {string} g @param {string} now */
function gateLabel(ctx, d, id, g, now) {
  let s = gateStatus(ctx, d, id, g, 'reuse', now);
  // A434: the gate line shows the status before the amend only when every focus of the gate is missing (a focus recorded since, or carried, keeps the worst status as it is)
  if (s === 'missing' && ['-', ...riskGateFocuses(ctx, d, g)].every((fc) => gateFocusStatus(ctx, d, id, g, fc, 'reuse', now) === 'missing')) s = endedLabel(ctx, d, id, g, '-', s);
  const u = gateUnsupportedFocuses(ctx, d, id, g, 'reuse', now);
  const k = knownIssuesListed(ctx) ? gateFacts(ctx, id, g).join(' ') : '';
  if (k !== '') s = `${s} (known issue: ${k})`;
  return u !== '' ? `${s} (unsupported: ${u})` : s;
}

/**
 * A434 (issue 446 AC-4): in a run that ended (FAILED, BLOCKED) after an amend, a gate focus with no record since the amend shows the status its last record before the amend had,
 * marked as such (`pass (before amend 054)`), instead of `missing`. History only: nothing is satisfied by it. @param {Context} ctx @param {string} d @param {string} id @param {string} g
 * @param {string} fc @param {string} s the current status
 */
function endedLabel(ctx, d, id, g, fc, s) {
  if (s !== 'missing' || !['FAILED', 'BLOCKED'].includes(sectionValue(ctx, d, 'execution', 'state'))) return s;
  const before = statusBeforeAmend(ctx, d, id, g, fc);
  return before === '' ? s : before;
}

/** `fix_rounds_done ID` @param {Context} ctx @param {string} d */
export function fixRoundsDone(ctx, d) { const u = fixRoundsUsed(ctx, d); const m = maxFixRounds(ctx, d); return u > m ? m : u; }

/** `summary_run [ID] [--status]` @param {Context} ctx @param {string} given @param {string} flag */
export function summaryRun(ctx, given, flag) {
  let id = given;
  if (id === '') id = activeRun(ctx);
  if (id === '') fail('no active task: pass a TASK-ID');
  requireRun(ctx, id);
  const d = runDir(ctx, id);
  ctx.keep(`STATUS: ${ua(sectionValue(ctx, d, 'execution', 'state'))} (handoff ${ua(sectionValue(ctx, d, 'handoff', 'state'))}, knowledge ${ua(sectionValue(ctx, d, 'execution', 'knowledge_state'))})\n`);
  if (flag === '--status') return;
  const t = fileLines(ctx, `${d}/TASK.md`)[0];
  const title = t !== undefined && t.startsWith('#') ? t.replace(new RegExp(`^#${WS}*`), '').replace(/[\0-\x1f\x7f]/g, '') : '';
  ctx.out(`TASK: ${id} ${title}\n`);
  const cls = pipelineClass(ctx, d);
  ctx.keep(`CLASS/TOPOLOGY: ${ua(cls.includes('PENDING') ? '' : cls)} / ${ua(topology(ctx, d))}\n`);
  if (pipelineDeclared(ctx, d) && pipelineClassValid(cls)) {
    const fp = gateFingerprint(ctx);
    ctx.keep(`TIER: ${tierEffective(ctx, d)}\n`);
    for (const g of requiredGates(ctx, d)) ctx.keep(`${g}: ${gateLabel(ctx, d, id, g, fp)}\n`);
    ctx.keep(`FIX ROUNDS: ${fixRoundsDone(ctx, d)} of ${maxFixRounds(ctx, d)}${secretsFixRoundsUsed(ctx, d) > 0 ? ` (SECRETS rounds apart: ${secretsFixRoundsUsed(ctx, d)} of ${maxSecretsFixRounds(ctx)})` : ''}\n`);
  }
  ctx.keep(`DELIVERY: completion report published ${ua(sectionValue(ctx, d, 'completion_report', 'published'))}\n`);
}

/** `digest_run ID` @param {Context} ctx @param {string} id */
export function digestRun(ctx, id) {
  requireRun(ctx, id);
  const d = runDir(ctx, id);
  let q = 0;
  for (const n of listNames(`${d}/questions`, /^[0-9]{3}\.md$/)) if (!exists(`${d}/questions/${n.slice(0, -3)}.answer.md`)) q++;
  summaryRun(ctx, id, '');
  ctx.keep(`OPEN QUESTIONS: ${q}\n`);
  // A202: the scope by derived kind, computed here and not written in any document
  const plan = fileText(ctx, `${d}/PLAN.md`);
  if (plan !== null) {
    const rows = scopeKindRows(new PathKinds(ctx), plan);
    if (rows.replace(/\n+$/, '') !== '') {
      /** @type {Record<string, number>} */ const n = { code: 0, test: 0, content: 0 };
      let bad = '';
      for (const l of textLines(rows)) {
        const f = l.split('\t');
        n[f[3]] = (n[f[3]] ?? 0) + 1;
        if (f[1] !== '-' && f[1] !== f[2] && !(f[1] === 'doc' && f[2] === 'content')) bad += ` ${f[0]}`;
      }
      ctx.keep(`SCOPE: code=${n.code} test=${n.test} content=${n.content}${bad !== '' ? ` (kind claimed wrongly, counted as code:${bad})` : ''}\n`);
    }
  }
  // next_step runs in a pipe there: its lines are filtered, and a failure inside it ends only that part
  let text = '';
  try { nextStep(ctx, id, (t) => { text += t; }); } catch (e) {
    if (!(e instanceof ProoflineError)) throw e;
    ctx.err(`${e.message}\n`);
  }
  for (const l of textLines(text)) {
    if (l.startsWith('next=')) ctx.keep(`NEXT: ${l.slice(5)}\n`);
    else if (l.startsWith('reason=')) ctx.keep(`WHY: ${l.slice(7)}\n`);
  }
}

/**
 * `digest ID --brief` (A365, issue 338 C5): the resume brief for a lead after a context reset or a long session, at most 6 lines made from the digest: status, task,
 * class and tier, the gates as one line, fix rounds and open questions, the next step. Nothing is added to the digest; it is the same facts, shorter.
 * @param {Context} ctx @param {string} id
 */
export function briefRun(ctx, id) {
  const before = ctx.chunks.length; const keptBefore = ctx.protectedLines.length;
  digestRun(ctx, id);
  const mine = ctx.chunks.splice(before);
  ctx.protectedLines.length = keptBefore; // the brief's own lines are the protected ones
  const lines = textLines(Buffer.concat(mine.filter(([s]) => s === 'out').map(([, b]) => b)).toString('latin1'));
  const keys = ['STATUS', 'TASK', 'CLASS/TOPOLOGY', 'TIER', 'FIX ROUNDS', 'DELIVERY', 'OPEN QUESTIONS', 'SCOPE', 'NEXT', 'WHY'];
  /** @param {string} k */ const val = (k) => (lines.find((l) => l.startsWith(`${k}: `)) ?? '').slice(k.length + 2);
  const cut = (/** @type {string} */ t, /** @type {number} */ n) => (t.length > n ? `${t.slice(0, n)}...` : t);
  const gates = lines.filter((l) => !keys.includes(l.split(': ')[0])).map((l) => l.replace(': ', '='));
  ctx.keep(`STATUS: ${val('STATUS')}\nTASK: ${cut(val('TASK'), 160)}\n`);
  ctx.keep(`CLASS: ${val('CLASS/TOPOLOGY')}${val('TIER') !== '' ? ` tier ${val('TIER')}` : ''}\n`);
  if (gates.length > 0) ctx.keep(`GATES: ${cut(gates.join('; '), 800)}\n`);
  ctx.keep(`FIX ROUNDS: ${val('FIX ROUNDS') || 'n/a'}; OPEN QUESTIONS: ${val('OPEN QUESTIONS') || '0'}\n`);
  ctx.keep(`NEXT: ${cut(val('NEXT'), 600)}\n`);
}

/** `next [ID]` @param {Context} ctx @param {string} id */
export function nextCommand(ctx, id) {
  // the steps and the wait for the user are the control plane's own `next=` and `waiting for the user:` lines: the output cap never drops one (A365)
  const emit = (/** @type {string} */ t) => { ctx.out(t); for (const l of t.split('\n')) if (l.startsWith('next=') || l.startsWith('waiting for the user: ')) ctx.protectedLines.push(`${l}\n`); };
  if (id !== '') nextStep(ctx, id, emit); else nextWithoutRun(ctx, emit);
}

/** `plan_section ID SECTION` @param {Context} ctx @param {string} id @param {string} name */
export function planSection(ctx, id, name) {
  requireRun(ctx, id);
  const f = `${runDir(ctx, id)}/PLAN.md`;
  if (!isFile(f)) fail(`PLAN.md not found: ${id}`);
  const lines = fileLines(ctx, f);
  if (name === 'scope') {
    let i = false;
    for (let k = 0; k < lines.length; k++) {
      const l = lines[k];
      if (k === 0 && new RegExp(`^---${WS}*$`).test(l)) { i = true; continue; }
      if (i && new RegExp(`^---${WS}*$`).test(l)) break;
      if (i) ctx.out(`${l}\n`);
    }
    return;
  }
  // the section name is a basic regular expression (A210: a name with a meaning of its own is read as grep read it: . * and closed [...] only)
  const head = new RegExp(`^## ${breToJs(name)}${WS}*$`);
  if (!lines.some((l) => head.test(l))) {
    const names = lines.map((l) => /^## (.*[^ \t\n\v\f\r])[ \t\n\v\f\r]*$/.exec(l)).filter((m) => m !== null).map((m) => `${m?.[1]} `).join('');
    fail(`no PLAN.md section '${name}' in ${id} (sections: scope ${names})`);
  }
  let i = false;
  for (const l of lines) {
    if (head.test(l)) { i = true; ctx.out(`${l}\n`); continue; }
    if (i && l.startsWith('## ')) break;
    if (i) ctx.out(`${l}\n`);
  }
}

/** A basic regular expression of grep, limited to what a section name can sensibly use: `.`, `*` and a closed bracket expression; every other character is literal. @param {string} name */
function breToJs(name) {
  const lit = (/** @type {string} */ c) => c.replace(/[\\^$+?(){}|[\]]/g, '\\$&');
  let out = '';
  for (let i = 0; i < name.length; i++) {
    const ch = name[i];
    if (ch === '.' || ch === '*') { out += ch; continue; }
    if (ch === '[') {
      const neg = name[i + 1] === '^';
      const start = i + 1 + (neg ? 1 : 0);
      const close = name.indexOf(']', start + 1);
      const body = close < 0 ? '' : name.slice(start, close);
      if (close < 0 || /\[[:.=]/.test(body)) { out += '\\['; continue; }
      out += `[${neg ? '^' : ''}${body.replace(/[\\\]^]/g, '\\$&')}]`;
      i = close;
      continue;
    }
    out += lit(ch);
  }
  return out;
}

/** `report_tokens ID` @param {Context} ctx @param {string} id */
export function reportTokens(ctx, id) {
  requireRun(ctx, id);
  const d = runDir(ctx, id);
  const st = sectionValue(ctx, d, 'execution', 'state');
  if (!['CODE_DONE', 'DONE', 'FAILED', 'BLOCKED'].includes(st)) return;
  if (!(gatesEnforced(ctx, d) && pipelineClassValid(pipelineClass(ctx, d)))) return;
  ctx.out(`${st}\n${pipelineClass(ctx, d)}\n`);
  for (const g of requiredGates(ctx, d)) ctx.out(`${g}\n`);
  if (st === 'CODE_DONE' || st === 'DONE') ctx.out('commit\npush\n');
  if (listNames(`${d}/worker-evidence`, /^RED-.*\.yaml$/).length && listNames(`${d}/worker-evidence`, /^GREEN-.*\.yaml$/).length) ctx.out('RED\nGREEN\n');
}

/** `decision_files ID` @param {string} d */
function decisionFiles(d) { return listNames(`${d}/decisions`, /^[0-9]{3}-.*\.decision$/); }

/** `report_execution ID` @param {Context} ctx @param {string} id */
export function reportExecution(ctx, id) {
  requireRun(ctx, id);
  const d = runDir(ctx, id);
  const files = decisionFiles(d);
  if (!files.length) return;
  ctx.out(`## Execution\n\nGenerated from the decision records by \`agent.sh report-execution ${id}\` when the report is published; never edited by hand.\n\n| role | focus | runtime | model | effort | signals | note |\n|---|---|---|---|---|---|---|\n`);
  let stream = '';
  for (const f of files) stream += `${fileText(ctx, `${d}/decisions/${f}`) ?? ''}@@END@@\n`;
  const c = (/** @type {string} */ s) => s.replace(/\|/g, '/');
  let role = ''; let focus = ''; let rt = ''; let model = ''; let effort = ''; let sig = ''; let rr = ''; let esc = ''; let xr = ''; let via = '';
  const flush = () => {
    if (role === '') return;
    let n = '';
    if (/AUTOMATIC_FAILOVER/.test(rr)) n += `failover (automatic) to ${rt}; `;
    else if (/OPERATOR_OVERRIDE/.test(rr)) n += 'runtime set by the operator; ';
    if (esc === 'yes') n += `escalated (${xr}); `;
    if (via === 'agent-path') n += 'agent path; ';
    n = n.replace(/; $/, '');
    ctx.out(`| ${c(role)} | ${focus === '' ? '-' : c(focus)} | ${c(rt)} | ${c(model)} | ${c(effort)} | ${sig === '' ? 'none' : c(sig)} | ${n === '' ? '-' : c(n)} |\n`);
    role = focus = rt = model = effort = sig = rr = esc = xr = via = '';
  };
  for (const line of textLines(stream)) {
    if (line === '@@END@@') { flush(); continue; }
    const k = line.split('=')[0];
    const v = line.slice(k.length + 1);
    if (k === 'role') role = v;
    if (k === 'focus') focus = v;
    if (k === 'runtime') rt = v;
    if (k === 'model') model = v;
    if (k === 'effort') effort = v;
    if (k === 'signals') sig = v;
    if (k === 'runtime_reason') rr = v;
    if (k === 'escalated') esc = v;
    if (k === 'escalation_reason') xr = v;
    if (k === 'via') via = v;
  }
}

/** `evidence_run_counts ID`: the worker-evidence records and those that ended pass. @param {Context} ctx @param {string} d */
export function evidenceRunCounts(ctx, d) {
  let n = 0; let p = 0;
  for (const kind of ['RED', 'GREEN', 'REFACTOR', 'FIX']) {
    for (const f of listNames(`${d}/worker-evidence`, new RegExp(`^${kind}-.*\\.yaml$`))) {
      if (!isFile(`${d}/worker-evidence/${f}`)) continue;
      n++;
      if (fileLines(ctx, `${d}/worker-evidence/${f}`).some((l) => l.startsWith('result: "pass"'))) p++;
    }
  }
  return [n, p];
}

const FACTS_BEGIN = '<!-- proofline:facts:begin -->';
const FACTS_END = '<!-- proofline:facts:end -->';

/**
 * A365 (issue 338 C5): the newest `lead` record of tools.jsonl that carries the context numbers (the lead's session so far; informational), as one Facts line, or ''.
 * @param {Context} ctx
 */
function leadContextFact(ctx) {
  let text = '';
  try { text = readFileSync(`${ctx.sharedMain()}/.agents/local/metrics/tools.jsonl`, 'utf8'); } catch { return ''; }
  for (const l of text.split('\n').reverse()) {
    if (!l.includes('"kind":"lead"') || !l.includes('"ctx_mean"')) continue;
    try {
      const d = JSON.parse(l);
      const ok = [d.ctx_turns, d.ctx_mean, d.ctx_p90, d.cache_read].every((x) => Number.isSafeInteger(x) && x >= 0);
      if (ok) return `- Lead context (informational, from the session log): ${d.ctx_turns} turns, mean ${d.ctx_mean} tokens, p90 ${d.ctx_p90}, cache re-read ${d.cache_read} tokens\n`;
    } catch { /* a damaged line */ }
  }
  return '';
}

/**
 * U7 (A368): the checks QA cannot evaluate (language naturalness, tone, brand voice of a page that is not English), from `design.human_checks` of reviews/visual-proof/report.json
 * (made by measure.mjs from the page facts, one per page; validate-visual.mjs requires one for every language page). null when there is no readable report; entries of a shape that
 * is not a clean path and language code are left out, so no text of the report is copied.
 * @param {Context} ctx @param {string} d @returns {{ path: string, lang: string }[] | null}
 */
function visualHumanChecks(ctx, d) {
  const f = `${d}/reviews/visual-proof/report.json`;
  if (!exists(f)) return null;
  let rep;
  try { rep = JSON.parse(readFileSync(f, 'utf8')); } catch { return null; }
  const list = rep && rep.design && Array.isArray(rep.design.human_checks) ? rep.design.human_checks : [];
  /** @type {{ path: string, lang: string }[]} */ const out = [];
  for (const h of list) {
    if (!h || h.kind !== 'language_naturalness' || typeof h.path !== 'string' || typeof h.lang !== 'string') continue;
    if (!/^[A-Za-z0-9_./@~+%-]{1,120}$/.test(h.path) || h.path.startsWith('/') || h.path.split('/').includes('..') || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(h.lang) || /^en(-|$)/i.test(h.lang)) continue;
    if (!out.some((x) => x.path === h.path && x.lang === h.lang)) out.push({ path: h.path, lang: h.lang });
  }
  return out.slice(0, 50);
}

/** A423: one Facts line per automatic runtime failover the dispatcher ledgered (`failover from=X to=Y reason=R worker=W`). @param {Context} ctx @param {string} d */
function failoverLines(ctx, d) {
  /** @type {string[]} */ const out = [];
  if (!exists(`${d}/LEDGER.log`)) return out;
  for (const r of ledgerRows(ctx, d, 'note')) {
    const m = /^failover from=([a-z]+) to=([a-z]+) reason=(\S+) worker=([a-z_]+)( |$)/.exec(r.detail);
    if (m) out.push(`- Runtime failover (automatic, no question): ${m[4]} from ${m[1]} to ${m[2]}, reason ${m[3]}${m[3] === 'provider_refusal' ? ' (the provider refused the content as a possible cybersecurity risk; the same prompt and gate rules ran on the other runtime)' : ''}\n`);
  }
  return out;
}

/** `report_facts ID` @param {Context} ctx @param {string} id */
export function reportFacts(ctx, id) {
  requireRun(ctx, id);
  const d = runDir(ctx, id);
  const fp = gateFingerprint(ctx);
  const gl = requiredGates(ctx, d);
  const [wt, wp] = evidenceRunCounts(ctx, d);
  ctx.out(`${FACTS_BEGIN}\n## Facts\n\nGenerated from the run records by \`agent.sh report-facts ${id}\` when the report is published; never edited by hand. Numbers in the text above must match it.\n\n`);
  ctx.out(`- Class: ${pipelineClass(ctx, d)}\n- Required gates: ${gl.length}\n`);
  for (const g of gl) {
    const ids = (/** @type {string} */ f) => { const x = gateReportIds(ctx, d, g, f).join(' '); return x === '' ? 'none' : x; };
    ctx.out(`- Gate ${g}: ${gateLabel(ctx, d, id, g, fp)}; findings: ${ids('-')}\n`);
    // each risk sub-focus on a line of its own: its status and findings are never folded into the gate's
    for (const fc of riskGateFocuses(ctx, d, g)) ctx.out(`  - Focus ${g}:${fc}: ${endedLabel(ctx, d, id, g, fc, gateFocusStatus(ctx, d, id, g, fc, 'reuse', fp))}; findings: ${ids(fc)}\n`);
  }
  // A202 item 27: a listed finding is shown, never hidden (its gate record keeps it)
  if (knownIssuesListed(ctx)) {
    for (const g of gl) {
      for (const k of gateFacts(ctx, id, g)) {
        const [rec = '', fid = '', fu = ''] = k.split(':');
        ctx.out(`- Known issue (not blocking, the gate record keeps the finding): ${fid} in gate ${g}, record ${rec}, follow-up task ${fu}\n`);
      }
    }
  }
  const hcs = visualHumanChecks(ctx, d);
  if (hcs !== null) {
    ctx.out(`- Human checks (not evaluated by QA): ${hcs.length}\n`);
    for (const h of hcs) ctx.out(`  - Human check: language naturalness, tone and brand voice of ${h.path} (${h.lang}); QA cannot judge them, the user confirms or names what to change\n`);
  }
  const ks = sectionValue(ctx, d, 'execution', 'knowledge_state'); const kr = sectionValue(ctx, d, 'execution', 'knowledge_reason');
  ctx.out(`- Friction notes recorded (A200): proofline_bug ${frictionCount(ctx, d, 'proofline_bug')}, user-command ${frictionCount(ctx, d, 'user-command')}, user-shell ${frictionCount(ctx, d, 'user-shell')}\n`);
  ctx.out(leadContextFact(ctx));
  ctx.out(`- Knowledge step: ${ks === '' ? 'not_started' : ks}${kr !== '' ? `; not_applicable reason: ${kr}` : ''}\n`);
  // A497: drift of a design contract outside the plan scope, which this run did not correct
  if (ks === 'KNOWLEDGE_DONE' || ks === 'not_applicable') for (const t of driftFollowUps(ctx, d)) ctx.out(`- Open follow-up (design drift not corrected in this run, needs a task of its own): ${t}\n`);
  const sugg = knowledgeSuggestions(ctx, d);
  for (const t of sugg) ctx.out(`- Suggestion to the user (knowledge): ${t}\n`);
  if (sugg.length === 0 && knowledgeDefaultTaken(ctx, d)) ctx.out(`- ${DEFAULT_FALLBACK}\n`); // A291: an unattended batch asks nothing; the proposal is shown here
  const refreezes = exists(`${d}/LEDGER.log`) ? String(ledgerRows(ctx, d, 'refreeze').length) : '';
  // `task_owned_paths ... 2>/dev/null`: its stderr is dropped
  const mark = ctx.chunks.length;
  const owned = taskOwnedPaths(ctx, d).length;
  ctx.chunks = ctx.chunks.filter((c, i) => i < mark || c[0] === 'out');
  // A433 (issue 447 AC-5): counted per reopen segment, each against its own bound (`3 of 3, then 3 of 3 after reopen 034`, not `6 of 3`)
  ctx.out(`- Fix rounds: ${fixRoundsFactsText(ctx, d)}\n`);
  // A423 (issue 430 AC-5): the rounds SECRETS alone opened, on a line of their own; they are not counted against max_fix_rounds
  // A423: a run that took a SECRETS fix round states it on a line of its own (a run without one keeps the Facts block it had)
  const secretsRounds = secretsFixRoundsLedger(ctx, d);
  if (secretsRounds > 0) ctx.out(`- SECRETS fix rounds: ${secretsRounds} of ${maxSecretsFixRounds(ctx)} (not counted against max_fix_rounds)\n`);
  // A423 (issue 426 AC-1, AC-4, AC-6): the chains of narrower edge cases per path, the follow-up notes the user accepted, and each automatic runtime failover with its reason
  for (const l of edgeCaseChainLines(ctx, d)) ctx.out(l);
  for (const l of followupNoteLines(ctx, d)) ctx.out(l);
  for (const l of failoverLines(ctx, d)) ctx.out(l);
  ctx.out(`- Refreezes: ${refreezes}\n- Files changed (task-owned paths): ${owned}\n`);
  ctx.out(`- Worker-evidence run records: total ${wt}, ended pass ${wp}, ended fail ${wt - wp} (a RED record ends fail on purpose; this is not a count of failing tests)\n`);
  ctx.out(`- Test cases: no record carries the number of individual tests, so no such number is stated here.\n${FACTS_END}\n`);
}

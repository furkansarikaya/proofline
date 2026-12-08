// @ts-check
// A423 (issue 426 AC-1 to AC-5): fix rounds that only find narrower edge cases of the path the previous round fixed end in ONE question to the user, not in FAILED.
//
// A reviewer marks a blocking finding in its evidence column (segments separated by `;`, as `scan:` and `instances:`):
//   edge_of: <FINDING-ID>          a narrower edge case of that blocking finding of the previous failing round (AC-1)
//   beyond_sufficiency: <NAME>     a case outside the plan's sufficiency line NAME (`## Sufficiency lines` of the frozen PLAN.md: `- <name>: <path>: <the cases that path must handle>`, AC-3)
//   data_loss: no | yes            the reviewer's data-loss category; a mark without `data_loss: no` counts as data loss (the safe side: asked as now, AC-4, AC-5)
// `record` checks each mark mechanically (AC-2): `edge_of` must name a blocking finding of the previous round (the failing records of the latest earlier content since the last reopen, SECRETS and
// SECURITY never) and the row's location must lie in a line the fix round between the two changed (git diff -U0 of the two contents); `beyond_sufficiency` must name a line of the frozen plan whose
// path is the row's file. A SECRETS or SECURITY row is never marked. The gate record keeps one `edge_case:` or `beyond_sufficiency:` line per checked mark.
// When the review fix rounds are spent and every open blocking finding carries a checked mark with `data_loss: no` (none from SECRETS or SECURITY), `next` offers `agent.sh ask <ID> --followups`
// instead of `terminate FAILED`: the control plane writes ONE question listing those findings with the options "accept as follow-up notes" | "one more fix round" | "stop". Only the user's own
// answer counts (the prompt hook's record; the sealed answer row carries the choice): "accept as follow-up notes" lets `agent.sh waive <ID> <FINDING-ID>` waive exactly the listed findings of the
// listed records with that answer as the approval (the completion report lists them as follow-up notes); "one more fix round" adds one round to max_fix_rounds (gates.mjs extraFixRounds); "stop" ends
// the run as now. Nothing here reads model text to decide: the marks are checked against the records and the diff, the acceptance against the sealed rows.
import { fail } from './errors.mjs';
import { hashFile } from './fingerprint.mjs';
import { git } from './git.mjs';
import {
  blockingFindingIds, failFullyWaived, findingRows, findingWaived, fixRoundsSpent, gateLatestFile, gateNames, gateStatus, gatesDir, lastReopenSeq, requiredGates,
} from './gates.mjs';
import { recordSurvivorUnits } from './survivors.mjs';
import { listNames } from './ledger.mjs';
import { oneLine } from './lifeutil.mjs';
import { fileLines, fileText, gateField, ledgerRows, textLines } from './records.mjs';
import { requireLead, requireOpenRun } from './approve.mjs';
import { askQuestion } from './questions.mjs';
import { requireRun, runDir } from './runs.mjs';
import { asciiLower, asciiUpper } from './shellglob.mjs';
import { riskGateFocuses } from './signals.mjs';

/** @typedef {import('./context.mjs').Context} Context */

export const FOLLOWUP_ACCEPT = 'accept as follow-up notes';
export const FOLLOWUP_MORE = 'one more fix round';
export const FOLLOWUP_STOP = 'stop';
/** The choices sealed on the answer row of a followups question, by the form the user chose. */
export const FOLLOWUP_CHOICES = /** @type {const} */ ([[FOLLOWUP_ACCEPT, 'followups-accept'], [FOLLOWUP_MORE, 'followups-more-round'], [FOLLOWUP_STOP, 'followups-stop']]);
const FU_LINE = /^[ \t]+FOLLOWUP: ([A-Za-z0-9_-]+) gate=([A-Z_]+) record=([0-9]{3}-[A-Z_]+\.yaml)( |$)/;
const NEVER = new Set(['SECRETS', 'SECURITY']);

/**
 * The marks of a finding's evidence column. `bad` names a segment that starts like a mark but has not its form (the record is refused, so a typo never passes as unmarked by accident).
 * @param {string} evidence @returns {{ edgeOf: string, beyond: string, dataLoss: string, bad: string }}
 */
export function findingMarks(evidence) {
  let edgeOf = ''; let beyond = ''; let dataLoss = ''; let bad = '';
  for (const seg of evidence.split(';')) {
    const x = seg.trim();
    if (/^edge_of:/i.test(x)) { const m = /^edge_of:[ \t]*([A-Za-z0-9_-]+)$/.exec(x); if (m) edgeOf = m[1]; else bad = x; } else if (/^beyond_sufficiency:/i.test(x)) {
      const m = /^beyond_sufficiency:[ \t]*([A-Za-z0-9_.-]+)$/.exec(x); if (m) beyond = m[1]; else bad = x;
    } else if (/^data_loss:/i.test(x)) { const m = /^data_loss:[ \t]*(yes|no)$/i.exec(x); if (m) dataLoss = asciiLower(m[1]); else bad = x; }
  }
  return { edgeOf, beyond, dataLoss, bad };
}

/** The sufficiency lines of a plan: `- <name>: <path>: <cases>` under `## Sufficiency lines`. @param {string} plan @returns {Array<{ name: string, path: string, cases: string }>} */
export function sufficiencyLines(plan) {
  /** @type {Array<{ name: string, path: string, cases: string }>} */ const out = [];
  let on = false;
  for (const l of textLines(plan)) {
    if (/^## /.test(l)) { on = /^## Sufficiency lines[ \t]*$/i.test(l); continue; }
    if (!on) continue;
    const m = /^- ([A-Za-z0-9_.-]+): ([^ \t:]+): (.*[^ \t].*)$/.exec(l);
    if (m) out.push({ name: m[1], path: m[2], cases: m[3].trim() });
  }
  return out;
}

/**
 * The previous failing round: the content (fingerprint) of the latest failing record of a gate other than SECRETS and SECURITY since the last reopen whose content is not FP, and the blocking findings of that content's failing records
 * (SECRETS and SECURITY left out: no mark may name them). null when there is none. @param {Context} ctx @param {string} dir @param {string} fp
 * @returns {{ fp: string, ids: Map<string, { id: string, rec: string }> } | null}
 */
export function previousRound(ctx, dir, fp) {
  const reopen = lastReopenSeq(ctx, dir, 'any');
  let best = 0; let prev = '';
  for (const n of gateNames(ctx, dir)) {
    const f = `${gatesDir(dir)}/${n}`;
    const s = Number(gateField(ctx, f, 'seq'));
    // a content on which only SECRETS or SECURITY failed is no review round: the previous review round is the latest content a review gate failed on
    if (gateField(ctx, f, 'result') !== 'fail' || !(s > reopen) || gateField(ctx, f, 'fingerprint') === fp || !(s > best) || NEVER.has(gateField(ctx, f, 'gate'))) continue;
    best = s; prev = gateField(ctx, f, 'fingerprint');
  }
  if (prev === '') return null;
  /** @type {Map<string, { id: string, rec: string }>} */ const ids = new Map();
  for (const n of gateNames(ctx, dir)) {
    const f = `${gatesDir(dir)}/${n}`;
    if (gateField(ctx, f, 'result') !== 'fail' || !(Number(gateField(ctx, f, 'seq')) > reopen) || gateField(ctx, f, 'fingerprint') !== prev || NEVER.has(gateField(ctx, f, 'gate'))) continue;
    for (const x of blockingFindingIds(ctx, f)) ids.set(asciiUpper(x), { id: x, rec: n });
  }
  return { fp: prev, ids };
}

/** Is P (taken literally) a file of TREE? @param {Context} ctx @param {string} tree @param {string} p */
export function treeFile(ctx, tree, p) {
  if (p === '' || p.startsWith('/') || p.startsWith(':') || p.split('/').some((x) => x === '' || x === '.' || x === '..') || !/^[0-9a-f]{7,64}$/.test(tree)) return false;
  const t = git(ctx, ['cat-file', '-t', `${tree}:${p}`]);
  return t.status === 0 && t.out.trim() === 'blob';
}

/**
 * Does the diff between the trees OLD and NEW change line N of PATH (`path:line`, a range `path:a-b` by its first line)? A line inside a hunk of the new side, or next to a pure deletion.
 * @param {Context} ctx @param {string} oldTree @param {string} newTree @param {string} loc
 */
export function lineChanged(ctx, oldTree, newTree, loc) {
  const colon = loc.lastIndexOf(':');
  if (colon <= 0) return false;
  const p = loc.slice(0, colon); const n0 = loc.slice(colon + 1).replace(/-[^]*$/, '');
  if (!/^[0-9]+$/.test(n0) || !(Number(n0) > 0) || !/^[0-9a-f]{7,64}$/.test(oldTree) || !/^[0-9a-f]{7,64}$/.test(newTree)) return false;
  const n = Number(n0);
  // the path is the reviewer's text: read literally (no pathspec magic or glob) and only when it is a file of the new tree
  if (!treeFile(ctx, newTree, p)) return false;
  const d = git(ctx, ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U0', oldTree, newTree, '--', p]);
  if (d.status !== 0) return false;
  for (const l of d.out.split('\n')) {
    const m = /^@@ -[0-9,]+ \+([0-9]+)(?:,([0-9]+))? @@/.exec(l);
    if (m === null) continue;
    const cs = Number(m[1]); const cd = m[2] === undefined ? 1 : Number(m[2]);
    if (cd > 0 ? n >= cs && n <= cs + cd - 1 : n === cs || n === cs + 1) return true;
  }
  return false;
}

/**
 * `record`'s check of the marks of a gate result (AC-2): '' and the lines the gate record keeps, or the refusal naming the row. @param {Context} ctx @param {string} dir @param {string} gate
 * @param {string} fp the content the result is for @param {string[]} findings the rows `id|severity|loc|text|evidence` @returns {{ err: string, extra: string[] }}
 */
export function checkMarks(ctx, dir, gate, fp, findings) {
  /** @type {string[]} */ const extra = [];
  /** @type {ReturnType<typeof previousRound> | undefined} */ let prev;
  /** @type {ReturnType<typeof sufficiencyLines> | undefined} */ let lines;
  for (const r of findings) {
    const c = r.split('|');
    const id = c[0] ?? '';
    const mk = findingMarks(c.slice(4).join('|'));
    if (mk.bad !== '') return { err: `finding ${id}: malformed mark '${mk.bad}' (want edge_of: <FINDING-ID>, beyond_sufficiency: <name>, data_loss: yes|no)`, extra: [] };
    if (mk.edgeOf === '' && mk.beyond === '') continue;
    if (NEVER.has(gate)) return { err: `finding ${id}: a ${gate} finding is never marked as a narrower edge case or as beyond a sufficiency line (it is never waived or accepted as a follow-up note)`, extra: [] };
    if (c[1] !== 'blocking') continue;
    const loc = (c[2] ?? '').replace(/[ \t]/g, '');
    const file = loc.includes(':') ? loc.slice(0, loc.lastIndexOf(':')) : '';
    const dl = mk.dataLoss === 'no' ? 'no' : mk.dataLoss === 'yes' ? 'yes' : 'unknown';
    if (mk.edgeOf !== '') {
      if (prev === undefined) prev = previousRound(ctx, dir, fp);
      if (prev === null) return { err: `finding ${id}: edge_of ${mk.edgeOf}: the run has no earlier failing round whose finding it could narrow`, extra: [] };
      const named = prev.ids.get(asciiUpper(mk.edgeOf));
      if (named === undefined) return { err: `finding ${id}: edge_of ${mk.edgeOf} names no blocking finding of the previous round (content ${prev.fp.slice(0, 12)}: ${[...prev.ids.values()].map((x) => x.id).join(' ') || 'none'}; SECRETS and SECURITY are never named)`, extra: [] };
      if (file === '' || !lineChanged(ctx, prev.fp, fp, loc)) return { err: `finding ${id}: edge_of ${named.id}: its location ${loc === '' ? '-' : loc} lies outside the diff of the fix round between the two rounds (${prev.fp.slice(0, 12)}..${fp.slice(0, 12)}): a narrower edge case is marked only on a line that fix round changed`, extra: [] };
      extra.push(`edge_case: ${id} of=${named.id} record=${named.rec} path=${file} data_loss=${dl}`);
    }
    if (mk.beyond !== '') {
      if (lines === undefined) lines = sufficiencyLines(fileText(ctx, `${dir}/PLAN.md`) ?? '');
      const line = lines.find((x) => x.name === mk.beyond);
      if (line === undefined) return { err: `finding ${id}: beyond_sufficiency ${mk.beyond} names no line of the frozen plan's ## Sufficiency lines (${lines.map((x) => x.name).join(' ') || 'none'})`, extra: [] };
      if (file !== line.path || !treeFile(ctx, fp, file)) return { err: `finding ${id}: beyond_sufficiency ${mk.beyond}: its location ${loc === '' ? '-' : loc} is not on the path of that line (${line.path})`, extra: [] };
      extra.push(`beyond_sufficiency: ${id} line=${line.name} path=${file} data_loss=${dl}`);
    }
  }
  return { err: '', extra };
}

/** The checked marks a gate record keeps: finding id -> its mark lines. @param {Context} ctx @param {string} rec @returns {Map<string, Array<{ kind: string, of: string, record: string, line: string, path: string, dataLoss: string }>>} */
export function recordMarks(ctx, rec) {
  /** @type {Map<string, Array<{ kind: string, of: string, record: string, line: string, path: string, dataLoss: string }>>} */ const out = new Map();
  for (const l of fileLines(ctx, rec)) {
    const m = /^(edge_case|beyond_sufficiency): ([A-Za-z0-9_-]+) (.*)$/.exec(l);
    if (m === null) continue;
    const kv = (/** @type {string} */ k) => new RegExp(`(?:^| )${k}=(\\S+)`).exec(m[3])?.[1] ?? '';
    const list = out.get(m[2]) ?? [];
    list.push({ kind: m[1], of: kv('of'), record: kv('record'), line: kv('line'), path: kv('path'), dataLoss: kv('data_loss') });
    out.set(m[2], list);
  }
  return out;
}

/**
 * The open blocking findings of the current content when every one may go to the user as a follow-up (AC-4), else why not (AC-5): a failing SECRETS or SECURITY, an unmarked finding, a mark
 * without `data_loss: no`. @param {Context} ctx @param {string} dir @param {string} id
 * @returns {{ why: string, rows: Array<{ fid: string, gate: string, rec: string, loc: string, text: string, mark: string }> }}
 */
export function followupCandidates(ctx, dir, id) {
  /** @type {Array<{ fid: string, gate: string, rec: string, loc: string, text: string, mark: string }>} */ const rows = [];
  for (const g of requiredGates(ctx, dir)) {
    if (gateStatus(ctx, dir, id, g) !== 'fail') continue;
    if (NEVER.has(g)) return { why: `${g} fails (never accepted as a follow-up note)`, rows: [] };
    for (const fc of ['-', ...riskGateFocuses(ctx, dir, g)]) {
      const lf = gateLatestFile(ctx, dir, g, fc);
      if (lf === '' || gateField(ctx, lf, 'result') !== 'fail') continue;
      const marks = recordMarks(ctx, lf);
      for (const fid of blockingFindingIds(ctx, lf)) {
        if (findingWaived(ctx, dir, lf, fid)) continue;
        const ms = marks.get(fid) ?? [];
        if (ms.length === 0) return { why: `${fid} (${g}) is not marked as a narrower edge case of the previous round or as beyond a sufficiency line`, rows: [] };
        if (!ms.some((x) => x.dataLoss === 'no')) return { why: `${fid} (${g}) is in the data-loss category (its mark does not say data_loss: no)`, rows: [] };
        const row = (findingRows(ctx, lf).find((r) => r.split('|')[0] === fid) ?? '').split('|');
        const m = ms[0];
        rows.push({ fid, gate: g, rec: lf.slice(lf.lastIndexOf('/') + 1), loc: (row[2] ?? '').replace(/ /g, ''), text: oneLine(row[3] ?? '').replace(/\|/g, '/').slice(0, 160), mark: m.kind === 'edge_case' ? `narrower edge case of ${m.of} (${m.record})` : `beyond the sufficiency line ${m.line}` });
      }
    }
  }
  return rows.length === 0 ? { why: 'no open blocking finding', rows } : { why: '', rows };
}

/** True when the question file is a followups question of the control plane (its header says so). @param {string[]} lines */
export function isFollowupsQuestion(lines) {
  const end = lines.indexOf('---');
  return end > 0 && lines.slice(0, end).includes('kind: followups');
}

/**
 * The followups questions since the last reopen whose sealed `ask` row still matches the file, with the LAST answer row's choice when the user gave it ('' when unanswered or not the user's);
 * `survivors` marks the question of A433 (stale survivor rounds), the others are the narrower-edge-case question of A423.
 * @param {Context} ctx @param {string} dir @returns {Array<{ question: string, answer: string, choice: string, answered: boolean, survivors: boolean, items: Array<{ fid: string, gate: string, rec: string }> }>}
 */
export function followupQuestions(ctx, dir) {
  /** @type {Array<{ question: string, answer: string, choice: string, answered: boolean, survivors: boolean, items: Array<{ fid: string, gate: string, rec: string }> }>} */ const out = [];
  const since = ledgerRows(ctx, dir, 'REOPEN').reduce((a, r) => Math.max(a, r.seq), 0);
  const asks = ledgerRows(ctx, dir, 'ask').filter((r) => r.seq > since && /(^| )followups=[0-9]+( |$)/.test(r.detail));
  if (asks.length === 0) return out;
  const answers = ledgerRows(ctx, dir, /^answer(-amend)?$/);
  for (const a of asks) {
    const m = /^questions\/([0-9]{3})\.md@([0-9a-f]{64})( |$)/.exec(a.detail);
    if (m === null) continue;
    const q = `${dir}/questions/${m[1]}.md`;
    if (hashFile(q) !== m[2]) continue;
    const lines = fileLines(ctx, q);
    if (!isFollowupsQuestion(lines)) continue;
    /** @type {Array<{ fid: string, gate: string, rec: string }>} */ const items = [];
    for (const l of lines) { const f = FU_LINE.exec(l); if (f) items.push({ fid: f[1], gate: f[2], rec: f[3] }); }
    const last = answers.filter((r) => r.detail.startsWith(`${m[1]}.md `)).pop();
    const ans = `${dir}/questions/${m[1]}.answer.md`;
    const user = last !== undefined && /(^| )answered_by=user( |$)/.test(last.detail) && gateField(ctx, ans, 'answered_by') === 'user';
    const choice = user ? (/(?:^| )choice=(followups-[a-z-]+)(?: |$)/.exec(last?.detail ?? '')?.[1] ?? '') : '';
    const head = lines.slice(0, lines.indexOf('---'));
    out.push({ question: `questions/${m[1]}.md`, answer: `questions/${m[1]}.answer.md`, choice, answered: last !== undefined, survivors: head.includes(SURVIVORS_HEAD), items });
  }
  return out;
}

/** Does question Q list exactly the candidate rows (the same finding ids of the same records)? @param {{ items: Array<{ fid: string, rec: string }> }} q @param {Array<{ fid: string, rec: string }>} rows */
function listsExactly(q, rows) {
  const key = (/** @type {{ fid: string, rec: string }} */ x) => `${x.rec}#${x.fid}`;
  const a = new Set(q.items.map(key)); const b = new Set(rows.map(key));
  return a.size === b.size && [...a].every((k) => b.has(k));
}

/**
 * The accepted followups question that lists FINDING of REC, or null. SECRETS and SECURITY are never covered (whatever a question file says), and only the user's answer that chose
 * "accept as follow-up notes" counts. @param {Context} ctx @param {string} dir @param {string} rec @param {string} finding @returns {{ question: string, answer: string } | null}
 */
export function followupCover(ctx, dir, rec, finding) {
  const gate = gateField(ctx, rec, 'gate');
  if (NEVER.has(gate) || !blockingFindingIds(ctx, rec).includes(finding)) return null;
  const name = rec.slice(rec.lastIndexOf('/') + 1);
  for (const q of followupQuestions(ctx, dir)) {
    if (q.choice !== 'followups-accept') continue;
    if (q.items.some((x) => x.fid === finding && x.rec === name && x.gate === gate)) return { question: q.question, answer: q.answer };
  }
  return null;
}

/**
 * `agent.sh ask <ID> --followups`: the ONE question of AC-4, written by the control plane. Only when the review fix rounds are spent, every open blocking finding may go as a follow-up note and no
 * followups question for the same findings waits for its answer. @param {Context} ctx @param {string} id
 */
export function askFollowupsCommand(ctx, id) {
  requireLead(ctx);
  requireRun(ctx, id);
  requireOpenRun(ctx, id);
  const dir = runDir(ctx, id);
  if (fixRoundsSpent(ctx, dir).kind !== 'review') fail('ask --followups: the review fix rounds are not spent (it replaces terminate FAILED after the last allowed round only)');
  const c = followupCandidates(ctx, dir, id);
  if (c.why !== '') fail(`ask --followups: ${c.why}; the run ends as now ('agent.sh terminate ${id} FAILED')`);
  if (followupQuestions(ctx, dir).some((q) => !q.survivors && listsExactly(q, c.rows) && (!q.answered || q.choice !== ''))) fail(`ask --followups: a followups question for these findings was already asked (agent.sh questions ${id})`);
  const lines = c.rows.map((x) => `   FOLLOWUP: ${x.fid} gate=${x.gate} record=${x.rec} at=${x.loc} | ${x.mark}: ${x.text}`);
  const body = `1. The review fix rounds are used. Every open finding is a narrower edge case of a path an earlier round fixed, or lies beyond a sufficiency line of the plan, and none is a SECRETS, SECURITY or data-loss finding. What now?\n${lines.join('\n')}\n`
    + `   options: "${FOLLOWUP_ACCEPT}" | "${FOLLOWUP_MORE}" | "${FOLLOWUP_STOP}"\n`
    + '   recommended: none (the user decides)\n'
    + `   why: "${FOLLOWUP_ACCEPT}" waives exactly the findings listed here, with your answer as the approval, and the completion report lists them as follow-up notes; "${FOLLOWUP_MORE}" allows one more fix round; "${FOLLOWUP_STOP}" ends the run FAILED\n`;
  const n = askQuestion(ctx, id, body, { head: 'kind: followups\n', mark: `followups=${lines.length}` });
  ctx.out(`question recorded: ${id} ${n} (relay it verbatim with 'agent.sh questions ${id}')\n`);
  return 0;
}

/**
 * The lines `next` prints after the last allowed fix round instead of terminate FAILED (AC-4), or [] when the run ends as now (AC-5, or the user answered "stop"). @param {Context} ctx
 * @param {string} id @param {string} dir @returns {string[]}
 */
export function followupNext(ctx, id, dir) {
  const c = followupCandidates(ctx, dir, id);
  if (c.why !== '') return [];
  const qs = followupQuestions(ctx, dir).filter((q) => !q.survivors && listsExactly(q, c.rows));
  const last = qs[qs.length - 1];
  if (last === undefined) return [`agent.sh ask ${id} --followups   (A423: ONE question to the user instead of terminate FAILED; every open finding is a marked narrower edge case or beyond a sufficiency line; relay it verbatim)`];
  if (last.choice === 'followups-accept') return c.rows.map((x) => `agent.sh waive ${id} ${x.fid}   (a follow-up note the user accepted in ${last.answer}; no approval is asked)`);
  if (!last.answered) return [`agent.sh questions ${id}   (the followups question ${last.question} waits for the user's answer)`];
  if (last.choice === '') return [`agent.sh questions ${id}   (the followups question ${last.question} has no answer of the user: only the user's own reply counts; relay it again)`];
  return [];
}

/** The follow-up notes of the run: the waivers an accepted followups question wrote (AC-4), for the Facts block. @param {Context} ctx @param {string} dir @returns {string[]} */
export function followupNoteLines(ctx, dir) {
  /** @type {string[]} */ const out = [];
  for (const n of listNames(`${dir}/waivers`, /^[0-9]{3}-.*\.yaml$/)) {
    const f = `${dir}/waivers/${n}`;
    const q = gateField(ctx, f, 'followup_question');
    if (q === '') continue;
    const rec = `${gatesDir(dir)}/${gateField(ctx, f, 'gate_record')}`;
    const fid = gateField(ctx, f, 'finding');
    const row = (findingRows(ctx, rec).find((r) => r.split('|')[0] === fid) ?? '').split('|');
    out.push(`- Follow-up note (accepted by the user in ${gateField(ctx, f, 'approval')}, not fixed in this run): ${fid} (${gateField(ctx, f, 'gate')}) ${(row[2] ?? '').replace(/ /g, '') || '-'}: ${oneLine(row[3] ?? '').slice(0, 160)}\n`);
  }
  return out;
}

/**
 * The chains of narrower edge cases per path (AC-1), for the Facts block: each `edge_case` mark links its finding to the one it narrows; a chain starts at a finding no mark narrows.
 * @param {Context} ctx @param {string} dir @returns {string[]}
 */
export function edgeCaseChainLines(ctx, dir) {
  const reopen = lastReopenSeq(ctx, dir, 'any');
  /** @type {Map<string, string[]>} */ const next = new Map();
  /** @type {Map<string, string>} */ const pathOf = new Map();
  /** @type {Set<string>} */ const narrowed = new Set();
  for (const n of gateNames(ctx, dir)) {
    const f = `${gatesDir(dir)}/${n}`;
    if (gateField(ctx, f, 'result') !== 'fail' || !(Number(gateField(ctx, f, 'seq')) > reopen)) continue;
    for (const [fid, ms] of recordMarks(ctx, f)) {
      for (const m of ms) {
        if (m.kind !== 'edge_case') continue;
        const from = `${m.of}@${m.record.slice(0, 3)}`; const to = `${fid}@${n.slice(0, 3)}`;
        const tos = next.get(from) ?? [];
        if (!tos.includes(to)) tos.push(to);
        next.set(from, tos); narrowed.add(to); pathOf.set(from, m.path); pathOf.set(to, m.path);
      }
    }
  }
  /** @type {string[]} */ const out = [];
  // one line per branch: a finding narrowed by two findings of the next round starts two chains
  /** @param {string[]} chain */
  const walk = (chain) => {
    const tos = (next.get(chain[chain.length - 1]) ?? []).filter((k) => !chain.includes(k));
    if (tos.length === 0) { out.push(`- Narrower edge cases on ${pathOf.get(chain[0]) ?? '-'}: ${chain.map((x) => `${x.slice(0, x.indexOf('@'))} (gates/${x.slice(x.indexOf('@') + 1)})`).join(' -> ')}\n`); return; }
    for (const k of tos) walk([...chain, k]);
  };
  for (const start of next.keys()) if (!narrowed.has(start)) walk([start]);
  return out;
}

// ---- A433 (issue 447 AC-4): rounds that only find surviving mutants on code the fix round did not change --------------------------------------------------
//
// In T-1 every REVIEW_TESTS round after the first found hollow tests of a unit the previous round had not swept, while no product code changed. Such a round is STALE: its open blocking
// findings are all surviving mutants of the tests review (`survivor:` and `survivor_unit:` lines the control plane wrote from findings.json), each on a product file whose bytes are the
// same in the previous failing REVIEW_TESTS content and in this one, and no other gate fails on this content. After the SECOND stale round since the last reopen the lead gets ONE
// question (`agent.sh ask <ID> --survivors`), instead of a silent third round: "one more fix round" | "accept as follow-up notes" (waive exactly the listed survivors with the user's
// words) | "stop". A further stale round after "one more fix round" asks again. `handoff IMPLEMENTING` refuses the fix round while the question is due or unanswered. The files and the
// trees are compared by git. The unit's file is the reviewer's (findings.json `observed.unit`, as the A408 survivor lines): a wrong one only moves the question a round earlier or later; it never
// passes a gate or waives a finding (the question stops a round, the user decides: the safe side).

export const SURVIVORS_HEAD = 'trigger: survivors';

/**
 * The stale REVIEW_TESTS rounds since the last reopen, oldest first: the latest failing REVIEW_TESTS record of each content, when every open blocking finding of it is a surviving
 * mutant on a product file the round did not change. @param {Context} ctx @param {string} dir
 * @returns {{ rounds: string[], last: string, lastStale: boolean, rows: Array<{ fid: string, gate: string, rec: string, loc: string, text: string, mark: string }> }}
 */
export function staleSurvivorRounds(ctx, dir) {
  const reopen = lastReopenSeq(ctx, dir, 'any');
  /** @type {Array<{ rec: string, seq: number, fp: string }>} */ const recs = [];
  for (const n of gateNames(ctx, dir)) {
    const f = `${gatesDir(dir)}/${n}`;
    const seq = Number(gateField(ctx, f, 'seq'));
    if (gateField(ctx, f, 'gate') !== 'REVIEW_TESTS' || gateField(ctx, f, 'result') !== 'fail' || !(seq > reopen)) continue;
    const fp = gateField(ctx, f, 'fingerprint');
    const i = recs.findIndex((r) => r.fp === fp);
    if (i < 0) recs.push({ rec: f, seq, fp }); else if (seq > recs[i].seq) recs[i] = { rec: f, seq, fp };
  }
  recs.sort((a, b) => a.seq - b.seq);
  /** @type {string[]} */ const rounds = [];
  /** @type {Array<{ fid: string, gate: string, rec: string, loc: string, text: string, mark: string }>} */ let rows = [];
  let lastStale = false;
  for (let i = 1; i < recs.length; i++) {
    const r = recs[i]; const prev = recs[i - 1].fp;
    const rs = staleRows(ctx, dir, r.rec, r.fp, prev);
    lastStale = rs !== null;
    if (rs !== null) { rounds.push(r.rec); rows = rs; }
  }
  return { rounds, last: recs.length > 0 ? recs[recs.length - 1].rec : '', lastStale, rows: lastStale ? rows : [] };
}

/** The bytes of PATH in TREE as a git object id, '' when it is not a file there. @param {Context} ctx @param {string} tree @param {string} p */
function blobOf(ctx, tree, p) {
  if (!treeFile(ctx, tree, p)) return '';
  const r = git(ctx, ['rev-parse', '--verify', '-q', `${tree}:${p}`]);
  return r.status === 0 ? r.out.trim() : '';
}

/**
 * The open findings of REC (content FP, previous failing REVIEW_TESTS content PREV) when the round is stale, else null. @param {Context} ctx @param {string} dir @param {string} rec
 * @param {string} fp @param {string} prev @returns {Array<{ fid: string, gate: string, rec: string, loc: string, text: string, mark: string }> | null}
 */
function staleRows(ctx, dir, rec, fp, prev) {
  const units = recordSurvivorUnits(ctx, rec);
  if (units.size === 0) return null;   // no surviving mutant on record: nothing else is read
  // another gate failing on the same content is a real finding of this round: not stale
  for (const n of gateNames(ctx, dir)) {
    const f = `${gatesDir(dir)}/${n}`;
    if (f === rec || gateField(ctx, f, 'result') !== 'fail' || gateField(ctx, f, 'fingerprint') !== fp || gateField(ctx, f, 'gate') === 'REVIEW_TESTS') continue;
    if (!failFullyWaived(ctx, dir, f)) return null;
  }
  const name = rec.slice(rec.lastIndexOf('/') + 1);
  /** @type {Array<{ fid: string, gate: string, rec: string, loc: string, text: string, mark: string }>} */ const out = [];
  for (const fid of blockingFindingIds(ctx, rec)) {
    if (findingWaived(ctx, dir, rec, fid)) continue;
    const file = units.get(fid);
    if (file === undefined) return null;
    const now = blobOf(ctx, fp, file);
    if (now === '' || now !== blobOf(ctx, prev, file)) return null;
    const row = (findingRows(ctx, rec).find((x) => x.split('|')[0] === fid) ?? '').split('|');
    out.push({ fid, gate: 'REVIEW_TESTS', rec: name, loc: (row[2] ?? '').replace(/ /g, ''), text: oneLine(row[3] ?? '').replace(/\|/g, '/').slice(0, 160), mark: `surviving mutant on ${file}, unchanged since the previous round` });
  }
  return out.length === 0 ? null : out;
}

/**
 * What the survivors rule asks now: `due` when the latest REVIEW_TESTS round is stale, it is the second (or a later) stale round since the last reopen, and the user's "one more fix round"
 * answers do not cover it; `question` is the latest survivors question listing exactly these findings, if any. @param {Context} ctx @param {string} dir @param {string} id
 */
export function survivorsState(ctx, dir, id) {
  const s = staleSurvivorRounds(ctx, dir);
  const qs = followupQuestions(ctx, dir).filter((q) => q.survivors);
  const more = qs.filter((q) => q.choice === 'followups-more-round').length;
  const due = s.lastStale && gateStatus(ctx, dir, id, 'REVIEW_TESTS') === 'fail' && s.rounds.length >= 2 && more < s.rounds.length - 1;
  const question = due ? qs.filter((q) => listsExactly(q, s.rows)).pop() : undefined;
  return { due, rounds: s.rounds.length, rows: s.rows, question };
}

/**
 * The lines `next` prints instead of a fix round when the survivors question is due, or [] (no question due, or the user chose "one more fix round"). @param {Context} ctx @param {string} id
 * @param {string} dir @returns {string[]}
 */
export function survivorsNext(ctx, id, dir) {
  const st = survivorsState(ctx, dir, id);
  if (!st.due) return [];
  const q = st.question;
  if (q === undefined) return [`agent.sh ask ${id} --survivors   (A433: ${st.rounds} REVIEW_TESTS rounds found only surviving mutants on code their fix round did not change; ONE question to the user instead of a silent fix round; relay it verbatim)`];
  if (q.choice === 'followups-accept') return st.rows.map((x) => `agent.sh waive ${id} ${x.fid}   (a surviving mutant the user accepted in ${q.answer}; no approval is asked)`);
  if (q.choice === 'followups-stop') return [`agent.sh terminate ${id} FAILED (reason and evidence on stdin: the user chose stop in ${q.answer} after ${st.rounds} rounds of surviving mutants on unchanged code)`];
  if (!q.answered) return [`agent.sh questions ${id}   (the survivors question ${q.question} waits for the user's answer)`];
  return [`agent.sh questions ${id}   (the survivors question ${q.question} has no answer of the user: only the user's own reply counts; relay it again)`];
}

/** The refusal of a fix round while the survivors question is due and not answered with "one more fix round" ('' when the round may start). @param {Context} ctx @param {string} id @param {string} dir */
export function survivorsStopText(ctx, id, dir) {
  const st = survivorsState(ctx, dir, id);
  if (!st.due) return '';
  return `${st.rounds} REVIEW_TESTS rounds found only surviving mutants on code their fix round did not change (A433): a further fix round needs the user's answer first (${st.question === undefined ? `agent.sh ask ${id} --survivors` : `agent.sh questions ${id}`}): one more fix round, accept the survivors as follow-up notes, or stop`;
}

/** `agent.sh ask <ID> --survivors`: the ONE question of AC-4, written by the control plane when it is due. @param {Context} ctx @param {string} id */
export function askSurvivorsCommand(ctx, id) {
  requireLead(ctx);
  requireRun(ctx, id);
  requireOpenRun(ctx, id);
  const dir = runDir(ctx, id);
  const st = survivorsState(ctx, dir, id);
  if (!st.due) fail(`ask --survivors: not due (it is asked after the second REVIEW_TESTS round whose only open findings are surviving mutants on code the fix round did not change; ${st.rounds} such round(s) since the last reopen)`);
  if (st.question !== undefined && (!st.question.answered || st.question.choice !== '')) fail(`ask --survivors: the survivors question for these findings was already asked (agent.sh questions ${id})`);
  const lines = st.rows.map((x) => `   FOLLOWUP: ${x.fid} gate=${x.gate} record=${x.rec} at=${x.loc} | ${x.mark}: ${x.text}`);
  const body = `1. ${st.rounds} rounds of the tests review found only surviving mutants on code their fix round did not change: each round swept a unit the last one skipped, and no product code changed. What now?\n${lines.join('\n')}\n`
    + `   options: "${FOLLOWUP_MORE}" | "${FOLLOWUP_ACCEPT}" | "${FOLLOWUP_STOP}"\n`
    + '   recommended: none (the user decides)\n'
    + `   why: "${FOLLOWUP_MORE}" allows one more fix round (a further round of the same kind asks again); "${FOLLOWUP_ACCEPT}" waives exactly the surviving mutants listed here, with your answer as the approval, and the completion report lists them as follow-up notes; "${FOLLOWUP_STOP}" ends the run FAILED\n`;
  // `spent=0|1`: the survivors question can come while review rounds are left; only one asked with the rounds spent adds a round to the bound (A423's rule); otherwise "one more fix
  // round" is the next of the rounds left (extraFixRounds in gates.mjs reads the mark).
  const spent = fixRoundsSpent(ctx, dir).kind === 'review' ? 1 : 0;
  const n = askQuestion(ctx, id, body, { head: `kind: followups\n${SURVIVORS_HEAD}\n`, mark: `followups=${lines.length} survivors=1 spent=${spent}` });
  ctx.out(`question recorded: ${id} ${n} (relay it verbatim with 'agent.sh questions ${id}')\n`);
  return 0;
}

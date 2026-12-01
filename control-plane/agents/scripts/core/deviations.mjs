// @ts-check
// A414 (issue 409 AC-1 and AC-2): known deviations the user accepts with ONE answer. The lead names open blocking findings (`agent.sh ask <ID> --deviations <FINDING-ID>,...
// --reason TEXT`); the control plane writes the question itself: one numbered question, a `DEVIATION:` line per finding with the finding's STABLE KEY (gates.mjs
// findingWaiverKey: gate, focus, file, the content of the finding's line and its place among equal lines; never the reviewer's wording or the id), the reason and the three
// options "accept deviations" | "widen the task" | "stop". Its sealed `ask` row carries `deviations=<n>` (a question the lead wrote with plain `ask` never does), and the
// user's answer, recorded only from the message the prompt hook hands over (or the option UI), carries `choice=accept-deviations` on its sealed `answer` row.
// A later finding is covered (`deviationCover`) only when: the gate is not SECRETS or SECURITY; it has a key; the question file still hashes to its `ask` row; the LAST answer
// row of that question is the user's and chose to accept; a DEVIATION line names the same gate and key; and the record holds no more findings with that key than the question
// listed. Then `agent.sh waive <ID> <FINDING-ID>` writes the waiver without a new approval request: its approval is the user's answer file and its reason the question's reason.
// Nothing here reads text a model wrote to decide the tie: the key is computed from the gate records, the acceptance from the sealed rows.
// The record is the question file plus its answer (questions/NNN.md, NNN.answer.md); #410 AC-6 (design lines a plan cannot meet, asked at plan approval) can write the same
// record with another key kind (the DEVIATION line's `key=` names a mechanical key; a reader compares key kinds and values exactly).
import { hashFile } from './fingerprint.mjs';
import { blockingFindingIds, findingRows, findingWaiverKey } from './gates.mjs';
import { fail } from './errors.mjs';
import { justificationOk, oneLine } from './lifeutil.mjs';
import { fileLines, gateField, ledgerRows } from './records.mjs';
import { requireRun, runDir } from './runs.mjs';
import { requireLead, requireOpenRun, waiveCanon, waiveTarget } from './approve.mjs';
import { askQuestion } from './questions.mjs';

/** @typedef {import('./context.mjs').Context} Context */

export const ACCEPT_FORM = 'accept deviations';
export const ACCEPT_CHOICE = 'choice=accept-deviations';
const DEV_LINE = /^[ \t]+DEVIATION: ([A-Za-z0-9_-]+) gate=([A-Z_]+) record=([0-9]{3}-[A-Z_]+\.yaml) key=([0-9a-f]{40})( |$)/;

/**
 * `agent.sh ask <ID> --deviations <FINDING-ID>[,<FINDING-ID>...] --reason TEXT`: the deviations question, built by the control plane. Every finding must be an open blocking finding
 * of the current content with a key; SECRETS and SECURITY findings are refused (`waiveTarget`). @param {Context} ctx @param {string} id @param {string[]} args
 */
export function askDeviationsCommand(ctx, id, args) {
  requireLead(ctx);
  requireRun(ctx, id);
  requireOpenRun(ctx, id);
  let reason = ''; /** @type {string[]} */ const fids = [];
  for (let i = 0; i < args.length;) {
    if (args[i] === '--reason') { reason = args[i + 1] ?? ''; i += 2; } else { for (const f of (args[i] ?? '').split(',')) if (f !== '') fids.push(f); i++; }
  }
  if (fids.length === 0) fail('usage: agent.sh ask <ID> --deviations <FINDING-ID>[,<FINDING-ID>...] --reason TEXT');
  if (!justificationOk(reason)) fail('ask --deviations requires a specific --reason (>=20 chars): what the deviation is and why the plan cannot meet it');
  /** @type {string[]} */ const lines = [];
  for (const f0 of [...new Set(fids)]) {
    const fid = waiveCanon(ctx, id, f0);
    const rec = waiveTarget(ctx, id, fid);
    const key = findingWaiverKey(ctx, rec, fid);
    const gate = gateField(ctx, rec, 'gate');
    if (key === '') fail(`${fid} has no stable key (its location is not a line of a file), so a later finding cannot be tied to it: ask for its waiver by name ('agent.sh request-approval ${id} waive:${fid}')`);
    const row = (findingRows(ctx, rec).find((r) => r.split('|')[0] === fid) ?? '').split('|');
    const text = oneLine(row[3] ?? '').replace(/\|/g, '/').slice(0, 160);
    lines.push(`   DEVIATION: ${fid} gate=${gate} record=${rec.slice(rec.lastIndexOf('/') + 1)} key=${key} at=${(row[2] ?? '').replace(/ /g, '')} | ${text}`);
  }
  const body = `1. Accept the findings below as known deviations? ${oneLine(reason)}\n${lines.join('\n')}\n   reason: ${oneLine(reason)}\n`
    + `   options: "${ACCEPT_FORM}" | "widen the task" | "stop"\n`
    + '   why: with "accept deviations" a later review finding of the same gate on the same line (the same file, line content and place, whatever its wording or id) is waived with this answer and its reason, and no approval is asked for it again; a finding on another line, of another gate, or a SECRETS or SECURITY finding is asked as now; the completion report lists every such waiver\n';
  const n = askQuestion(ctx, id, body, { head: 'kind: deviations\n', mark: `deviations=${lines.length}` });
  ctx.out(`question recorded: ${id} ${n} (relay it verbatim with 'agent.sh questions ${id}')\n`);
  return 0;
}

/** True when the question file is a deviations question of the control plane: its header says so (above the first `---`). @param {string[]} lines */
export function isDeviationsQuestion(lines) {
  const end = lines.indexOf('---');
  return end > 0 && lines.slice(0, end).includes('kind: deviations');
}

/**
 * The deviations questions the user accepted: the sealed `ask` row with `deviations=N` whose token still matches the file, the LAST answer row of that question by the user with
 * `choice=accept-deviations`, and the DEVIATION lines of the file. @param {Context} ctx @param {string} dir
 * @returns {Array<{ question: string, answer: string, reason: string, devs: Array<{ fid: string, gate: string, key: string }> }>}
 */
export function acceptedDeviations(ctx, dir) {
  return ctx.once(`deviations:${dir}`, () => {
    /** @type {Array<{ question: string, answer: string, reason: string, devs: Array<{ fid: string, gate: string, key: string }> }>} */ const out = [];
    const asks = ledgerRows(ctx, dir, 'ask').filter((r) => /(^| )deviations=[0-9]+( |$)/.test(r.detail));
    if (asks.length === 0) return out;
    const answers = ledgerRows(ctx, dir, /^answer(-amend)?$/);
    for (const a of asks) {
      const m = /^questions\/([0-9]{3})\.md@([0-9a-f]{64})( |$)/.exec(a.detail);
      if (m === null) continue;
      const q = `${dir}/questions/${m[1]}.md`;
      if (hashFile(q) !== m[2]) continue;
      const lines = fileLines(ctx, q);
      if (!isDeviationsQuestion(lines)) continue;
      const last = answers.filter((r) => r.detail.startsWith(`${m[1]}.md `)).pop();
      if (last === undefined || !/(^| )answered_by=user( |$)/.test(last.detail) || !new RegExp(`(^| )${ACCEPT_CHOICE}( |$)`).test(last.detail)) continue;
      const ans = `${dir}/questions/${m[1]}.answer.md`;
      if (gateField(ctx, ans, 'answered_by') !== 'user') continue;
      /** @type {Array<{ fid: string, gate: string, key: string }>} */ const devs = [];
      for (const l of lines) { const d = DEV_LINE.exec(l); if (d) devs.push({ fid: d[1], gate: d[2], key: d[4] }); }
      const reason = (lines.find((l) => /^[ \t]+reason: /.test(l)) ?? '').replace(/^[ \t]+reason: /, '');
      if (devs.length > 0) out.push({ question: `questions/${m[1]}.md`, answer: `questions/${m[1]}.answer.md`, reason, devs });
    }
    return out;
  });
}

/**
 * The accepted deviation that covers FINDING of REC, or null (AC-2: SECRETS, SECURITY, a finding with no key, another gate or another line is never covered; a record with more
 * findings of that key than the question listed is not covered, it cannot be told which one is new). @param {Context} ctx @param {string} dir @param {string} rec @param {string} finding
 * @returns {{ question: string, answer: string, reason: string } | null}
 */
export function deviationCover(ctx, dir, rec, finding) {
  const gate = gateField(ctx, rec, 'gate');
  if (gate === 'SECRETS' || gate === 'SECURITY' || !blockingFindingIds(ctx, rec).includes(finding)) return null;
  const key = findingWaiverKey(ctx, rec, finding);
  if (key === '') return null;
  const here = blockingFindingIds(ctx, rec).filter((x) => findingWaiverKey(ctx, rec, x) === key).length;
  for (const d of acceptedDeviations(ctx, dir)) {
    const n = d.devs.filter((x) => x.gate === gate && x.key === key).length;
    if (n > 0 && here <= n) return { question: d.question, answer: d.answer, reason: d.reason };
  }
  return null;
}

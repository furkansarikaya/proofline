// @ts-check
// A414 (issue 409 AC-1 and AC-2): known deviations the user accepts with ONE answer. The lead names open blocking findings (`agent.sh ask <ID> --deviations <FINDING-ID>,...
// --reason TEXT`); the control plane writes the question itself: one numbered question, a `DEVIATION:` line per finding with the finding's STABLE KEY (gates.mjs
// findingWaiverKey: gate, focus, file, the content of the finding's line and its place among equal lines; never the reviewer's wording or the id), the reason and the three
// options "accept deviations" | "widen the task" | "stop". Its sealed `ask` row carries `deviations=<n>` (a question the lead wrote with plain `ask` never does), and the
// user's answer, recorded only from the message the prompt hook hands over, carries `choice=accept-deviations` on its sealed `answer` row.
// A later finding is covered (`deviationCover`) only when: the gate is not SECRETS or SECURITY; it has a key; the question file still hashes to its `ask` row; the LAST answer
// row of that question is the user's and chose to accept; a DEVIATION line names the same gate and key; and the record holds no more findings with that key than the question
// listed. Then `agent.sh waive <ID> <FINDING-ID>` writes the waiver without a new approval request: its approval is the user's answer file and its reason the question's reason.
// Nothing here reads text a model wrote to decide the tie: the key is computed from the gate records, the acceptance from the sealed rows.
// The record is the question file plus its answer (questions/NNN.md, NNN.answer.md); #410 AC-6 (design lines a plan cannot meet, asked at plan approval) can write the same
// record with another key kind (the DEVIATION line's `key=` names a mechanical key; a reader compares key kinds and values exactly).
import { hashFile } from './fingerprint.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { blockingFindingIds, designLineKey, findingDesignKey, findingRows, findingWaiverKey } from './gates.mjs';
import { fail } from './errors.mjs';
import { justificationOk, oneLine } from './lifeutil.mjs';
import { fileLines, gateField, ledgerRows } from './records.mjs';
import { requireRun, runDir } from './runs.mjs';
import { designDocPaths } from './scope.mjs';
import { requireLead, requireOpenRun, waiveCanon, waiveTarget } from './approve.mjs';
import { askQuestion } from './questions.mjs';
import { findingRuleId } from './findingrules.mjs';
import { fsAt } from './wirebytes.mjs';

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
    // A424 review round 2: a row filed as rule: security is asked by name every round, never accepted as a deviation
    if (ruleOf(ctx, rec, fid) === 'security') fail(`${fid} is filed as rule: security: it is never a known deviation; ask for its waiver by name ('agent.sh request-approval ${id} waive:${fid}')`);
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
      for (const l of lines) { const d = DEV_LINE.exec(l); if (d) devs.push({ fid: d[1], gate: d[2], key: d[4] }); const e = DESIGN_DEV_LINE.exec(l); if (e) devs.push({ fid: e[1], gate: DESIGN_KIND, key: e[3] }); }
      const reason = (lines.find((l) => /^[ \t]+reason: /.test(l)) ?? '').replace(/^[ \t]+reason: /, '');
      if (devs.length > 0) out.push({ question: `questions/${m[1]}.md`, answer: `questions/${m[1]}.answer.md`, reason, devs });
    }
    return out;
  });
}

/**
 * The accepted deviation that covers FINDING of REC, or null (AC-2: SECRETS, SECURITY, a finding with no key, another gate or another line is never covered; a record with more
 * findings of that key than the question listed is not covered, it cannot be told which one is new). A417 (issue 410 AC-6): a design line the user accepted at the plan approval
 * (a `kind=design` DEVIATION line) covers a finding of any gate but SECRETS and SECURITY located at that same design line (`findingDesignKey`: the file, the line's trimmed
 * content and its place; never the wording), with the same count rule. @param {Context} ctx @param {string} dir @param {string} rec @param {string} finding
 * @returns {{ question: string, answer: string, reason: string } | null}
 */
export function deviationCover(ctx, dir, rec, finding) {
  const gate = gateField(ctx, rec, 'gate');
  if (gate === 'SECRETS' || gate === 'SECURITY' || !blockingFindingIds(ctx, rec).includes(finding)) return null;
  // A424 review round 2: a row filed as rule: security is never covered, not by a finding key and not by an accepted design line
  if (ruleOf(ctx, rec, finding) === 'security') return null;
  const key = findingWaiverKey(ctx, rec, finding);
  if (key !== '') {
    const here = blockingFindingIds(ctx, rec).filter((x) => findingWaiverKey(ctx, rec, x) === key).length;
    for (const d of acceptedDeviations(ctx, dir)) {
      const n = d.devs.filter((x) => x.gate === gate && x.key === key).length;
      if (n > 0 && here <= n) return { question: d.question, answer: d.answer, reason: d.reason };
    }
  }
  const loc = ((findingRows(ctx, rec).find((r) => r.split('|')[0] === finding) ?? '').split('|')[2] ?? '').replace(/ /g, '');
  if (!loc.includes(':') || !isDesignDocPath(ctx, loc.slice(0, loc.lastIndexOf(':')))) return null;
  const dk = findingDesignKey(ctx, rec, finding);
  if (dk === '') return null;
  const hereD = blockingFindingIds(ctx, rec).filter((x) => findingDesignKey(ctx, rec, x) === dk).length;
  for (const d of acceptedDeviations(ctx, dir)) {
    const n = d.devs.filter((x) => x.gate === DESIGN_KIND && x.key === dk).length;
    if (n > 0 && hereD <= n) return { question: d.question, answer: d.answer, reason: d.reason };
  }
  return null;
}

/** The rule id (A424) of finding FID of the gate record REC ('' when none). @param {Context} ctx @param {string} rec @param {string} fid */
function ruleOf(ctx, rec, fid) {
  return findingRuleId((findingRows(ctx, rec).find((r) => r.split('|')[0] === fid) ?? '').split('|').slice(4).join('|')).id;
}

// ---- A417 (issue 410 AC-6): the design lines a plan cannot meet, asked with the plan approval -----------------------------------------------------------------

/**
 * A design document of the project (review: only a design line may key a later finding; a product file never does): a path of `designDocPaths` (DESIGN.md, a surface document,
 * ARCHITECTURE.md, DATA_MODEL.md, API.md) or a file inside the folder of one of them (`docs/design/` by default). A relative, plain path only. @param {Context} ctx @param {string} p
 */
function isDesignDocPath(ctx, p) {
  if (p === '' || p.startsWith('/') || p.includes('\\') || p.split('/').some((x) => x === '..' || x === '.' || x === '')) return false;
  for (const d of designDocPaths(ctx)) {
    if (p === d) return true;
    const dir = d.includes('/') ? d.slice(0, d.lastIndexOf('/') + 1) : '';
    if (dir !== '' && p.startsWith(dir)) return true;
  }
  return false;
}

/** The `gate` a design DEVIATION line is read under (no gate has this name). */
const DESIGN_KIND = 'design';
const DESIGN_DEV_LINE = /^[ \t]+DEVIATION: ([A-Za-z0-9_-]+) kind=design source=(results\/[0-9]{3}-(?:architect|designer)\.result\.md) key=([0-9a-f]{40}) /;
/** The text of an `info` row of the architect's or the designer's result that names a design line the plan cannot meet inside its scope. */
const GAP_TEXT = /^DESIGN GAP: (.+?); reason: (.+)$/;

/**
 * The design gaps of the run: every `info` row of the latest architect result and the latest designer result whose text is `DESIGN GAP: <the design line>; reason: <why the plan
 * cannot meet it inside its scope>` (roles/architect.md, roles/designer.md), in result order. @param {string} dir
 * @returns {Array<{ id: string, source: string, at: string, what: string, reason: string }>}
 */
export function designGaps(dir) {
  /** @type {Array<{ id: string, source: string, at: string, what: string, reason: string }>} */ const out = [];
  let names = [];
  try { names = readdirSync(`${dir}/results`).sort(); } catch { return out; }
  for (const role of ['architect', 'designer']) {
    const last = names.filter((n) => new RegExp(`^[0-9]{3}-${role}\\.result\\.md$`).test(n)).pop();
    if (last === undefined) continue;
    let text = '';
    try { text = readFileSync(`${dir}/results/${last}`, 'latin1'); } catch { continue; }
    for (const l of text.split('\n')) {
      if (!l.startsWith('|')) continue;
      const c = l.split('|').slice(1, -1).map((x) => x.trim());
      if (c.length < 4 || c[1] !== 'info') continue;
      const g = GAP_TEXT.exec(c[3]);
      if (g === null) continue;
      out.push({ id: c[0].replace(/[^A-Za-z0-9_-]/g, ''), source: `results/${last}`, at: c[2].replace(/ /g, ''), what: oneLine(g[1]).slice(0, 200), reason: oneLine(g[2]).slice(0, 200) });
    }
  }
  return out;
}

/**
 * The rows of the plan approval request for the design gaps (A417, issue 410 AC-6), '' when there are none. The control plane writes them once as a deviations question (the A414
 * record: `kind: deviations`, a `DEVIATION: <row id> kind=design source=<result> key=<design line key> at=<path:line>` line per gap whose location is a readable design line, the
 * options "accept deviations" | "widen the task" | "stop"); the user's answer to that question, recorded only from the user's message, is the record a later finding at one of
 * those design lines reads (`deviationCover`). A request made again for the same gaps reuses the question. @param {Context} ctx @param {string} id
 */
export function planDesignGapRows(ctx, id) {
  const dir = runDir(ctx, id);
  const gaps = designGaps(dir);
  if (gaps.length === 0) return '';
  /** @type {string[]} */ const numbered = []; /** @type {string[]} */ const devs = [];
  gaps.forEach((g, i) => {
    numbered.push(`   ${i + 1}. ${g.at}: ${g.what} (reason: ${g.reason}) [${g.id}, ${g.source}]`);
    const p = g.at.includes(':') ? g.at.slice(0, g.at.lastIndexOf(':')) : '';
    let text = null;
    const design = isDesignDocPath(ctx, p);
    try { text = !design ? null : readFileSync(fsAt(ctx.root, p), 'latin1'); } catch { text = null; }
    const key = designLineKey(g.at, text);
    devs.push(key === '' ? `   NOTE: ${g.id} source=${g.source} at=${g.at} | ${design ? 'not a readable, non-blank line of that design document' : 'not a line of a design document (a product file, a run file or a section name)'}: listed for the user's decision only; a later finding there is asked as now`
      : `   DEVIATION: ${g.id} kind=design source=${g.source} key=${key} at=${g.at} | ${g.what.replace(/\|/g, '/')}`);
  });
  const keyed = devs.filter((l) => l.startsWith('   DEVIATION: ')).length;
  const reason = `the plan cannot meet these design lines inside its scope: ${gaps.map((g) => `${g.at} (${g.reason})`).join('; ')}`;
  const body = `1. The plan cannot meet the design lines below inside its scope (the architect's and the designer's results). Accept them as known deviations?\n${numbered.join('\n')}\n${devs.join('\n')}\n   reason: ${oneLine(reason)}\n`
    + `   options: "${ACCEPT_FORM}" | "widen the task" | "stop"\n`
    + '   why: with "accept deviations" a later finding located at one of these design lines (the same file, line content and place) is waived with this answer and its reason, and no approval is asked for it again; "widen the task" changes the plan scope first (a new plan approval); "stop" ends the task; a SECRETS or SECURITY finding is never covered\n';
  // the same gaps asked before (the plan request made again): the question stands, its answer counts
  let n = '';
  let qs = [];
  try { qs = readdirSync(`${dir}/questions`).filter((x) => /^[0-9]{3}\.md$/.test(x)).sort(); } catch { qs = []; }
  for (const q of qs) {
    const lines = fileLines(ctx, `${dir}/questions/${q}`);
    if (!isDeviationsQuestion(lines)) continue;
    const at = lines.indexOf('---');
    if (lines.slice(at + 1).join('\n') === body.replace(/\n$/, '')) n = q.slice(0, 3);
  }
  if (n === '') n = askQuestion(ctx, id, body, { head: 'kind: deviations\n', mark: `deviations=${keyed}` });
  return `2. Design lines the plan cannot meet inside its scope (question ${n}: answer it apart from the plan approval, with one of its options):\n${numbered.join('\n')}\n   options: "${ACCEPT_FORM}" | "widen the task" | "stop"\n   recommended: none (the user decides)`;
}

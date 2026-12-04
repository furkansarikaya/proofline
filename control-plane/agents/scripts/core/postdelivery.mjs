// @ts-check
// A428 (issue 422 AC-3 to AC-5): a QA_PLAN.md scenario that can only be observed on the delivery pull request (GH-50 QA-9: the cache restore of a re-run of the
// delivery pull request's CI) is marked `stage: post-delivery` in the plan. The mark is read only from the frozen QA plan, and the freeze refuses it unless every
// criterion of the scenario names the delivery pull request (a TASK.md criterion line with the words "delivery pull request"); a QA scenario correction never adds,
// changes or removes it (qacorrect.mjs). Before delivery the QA report lists the scenario as `pending-delivery` (no verdict effect, validate-qa.mjs) and the completion
// report names it under `## Known Limitations / Follow-up` as pending delivery. `proofline merge` refuses while such a scenario has no pass record: a lead's ledger note
// `post-delivery <QA-n> pass|fail run=<CI run id>: <log line>`; the last note of a scenario decides, a fail record refuses too, and on GitHub the merge checks that the run
// belongs to the head it merges and that its log holds the line (merge.mjs).
// Fix round 1: the mark also needs the scenario's own input: or run: line to name the delivery pull request's CI, an `expected:` that quotes the log text (`...`)
// the recorded line must hold, and no adversarial category. The deliver merge step writes the scenarios and the frozen plan's hash into
// .agents/local/deliver/<ID>/POST_DELIVERY, so a run folder removed before the merge or a QA_PLAN.md removed or changed after it refuses the merge (no fail-open).
import { readFileSync, readdirSync } from 'node:fs';
import { hashFile } from './fingerprint.mjs';
import { isFile } from './paths.mjs';
import { fileText, ledgerRows, sectionValue, textLines } from './records.mjs';
import { asciiLower, asciiUpper } from './shellglob.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** The one value of the mark. */
export const POST_DELIVERY = 'post-delivery';
/** What a criterion must say for its scenario to be checked after delivery. */
const DELIVERY_PR = /\bdelivery pull request\b/i;

/** A scenario id or criterion by key (case-insensitive, leading zeros ignored, as validate-qa.mjs compares them). @param {string} s */
export const idKey = (s) => asciiUpper(s).replace(/-0+([0-9])/g, '-$1');

/** @typedef {{ id: string, acs: string[], category: string, stage: string, input: string, run: string, expected: string, sec?: string }} Staged */
/**
 * The scenarios of a QA plan that carry a `stage:` line: id, criteria (keys), adversarial category, the stage value and the input, run and expected lines as written.
 * @param {string} text @returns {Staged[]}
 */
export function stagedScenarios(text) {
  // The rule of validate-qa.mjs scenarios() (fix round 1): HTML comments removed; a scenario runs until the next scenario head or `## ` section, blank, comment or
  // prose lines in between do not end it; `key:` with or without a space after the colon. Every section is read (the validator reads the two scenario sections), so
  // a mark the validator sees is always seen here, and a mark elsewhere is checked by the freeze too (the safe side).
  /** @type {Staged[]} */ const all = [];
  let sec = '';
  for (const l of text.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    const h2 = /^## (.+?)\s*$/.exec(l);
    if (h2) { sec = h2[1]; continue; }
    const h = /^- ([Qq][Aa]-\d+) \(([Aa][Cc]-\d+(?:,\s*[Aa][Cc]-\d+)*)\)(?: \[([a-z-]+)\])?: (.+)$/.exec(l);
    if (h) { all.push({ id: h[1], acs: h[2].split(/,\s*/).map(idKey), category: h[3] ?? '', stage: '', input: '', run: '', expected: '', sec }); continue; }
    const kv = QA_KV.exec(l);
    const cur = all[all.length - 1];
    if (kv && cur !== undefined && cur.sec === sec && (kv[1] === 'stage' || kv[1] === 'input' || kv[1] === 'run' || kv[1] === 'expected')) cur[kv[1]] = kv[2].trim();
  }
  return all.filter((x) => x.stage !== '').map(({ sec: _s, ...x }) => x);
}
/** A scenario's `key: value` line (validate-qa.mjs uses the same). */
export const QA_KV = /^\s+(input|expected|run|execution|reason|human-check|stage):\s*(\S.*)$/;

/** The log text an expected: line quotes (`...`): the recorded log line must hold each. @param {string} expected */
export const expectedQuotes = (expected) => [...expected.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
/** An input: or run: line names the delivery pull request's CI. @param {string} l */
const namesDeliveryCi = (l) => DELIVERY_PR.test(l) && /\bCI\b/.test(l);

/** The text of criterion AC (its line in TASK.md and the indented lines under it). @param {string} task @param {string} ac a key */
export function criterionText(task, ac) {
  const lines = textLines(task);
  for (let i = 0; i < lines.length; i++) {
    const m = /^(?:[-*][ \t]+)?(AC-[0-9]+):/i.exec(lines[i]);
    if (!m || idKey(m[1]) !== ac) continue;
    const out = [lines[i]];
    for (let j = i + 1; j < lines.length && /^[ \t]+[^ \t]/.test(lines[j]); j++) out.push(lines[j]);
    return out.join('\n');
  }
  return '';
}

/**
 * The freeze check of the marks (verify-qa-plan): each refusal as text. A mark other than `post-delivery`, a scenario without criteria, or a criterion that does not
 * name the delivery pull request is refused; the scenario then runs before delivery as every other one.
 * @param {string} qaText @param {string} taskText @returns {string[]}
 */
export function stageProblems(qaText, taskText) {
  /** @type {string[]} */ const bad = [];
  for (const s of stagedScenarios(qaText)) {
    if (s.stage !== POST_DELIVERY) { bad.push(`${s.id}: 'stage: ${s.stage}' is not a stage (the only one is 'stage: ${POST_DELIVERY}')`); continue; }
    if (s.acs.length === 0) { bad.push(`${s.id}: a post-delivery scenario names its criteria`); continue; }
    if (s.category !== '') { bad.push(`${s.id}: an adversarial scenario ([${s.category}]) runs before delivery; only an acceptance scenario is marked ${POST_DELIVERY}`); continue; }
    if (!namesDeliveryCi(s.input) && !namesDeliveryCi(s.run)) bad.push(`${s.id}: marked ${POST_DELIVERY}, but neither its input: nor its run: line names the delivery pull request's CI`);
    if (expectedQuotes(s.expected).length === 0) bad.push(`${s.id}: marked ${POST_DELIVERY}, but its expected: line quotes no log text (\`...\`) the recorded CI log line must hold`);
    const miss = s.acs.filter((a) => !DELIVERY_PR.test(criterionText(taskText, a)));
    if (miss.length > 0) bad.push(`${s.id}: marked ${POST_DELIVERY}, but ${miss.join(', ')} does not name the delivery pull request as the place it is observed`);
  }
  return bad;
}

/**
 * The post-delivery scenarios of a run: read from QA_PLAN.md only while it is the frozen QA plan (its sha256 is `freeze.qa_plan_sha256`). `frozen` is false when the
 * file is there but is not the frozen one (a reader that must decide refuses then).
 * @param {Context} ctx @param {string} dir @returns {{ ids: string[], scenarios: Array<{ id: string, expect: string[] }>, sha: string, frozen: boolean }}
 */
export function postDeliveryScenarios(ctx, dir) {
  const f = `${dir}/QA_PLAN.md`;
  const want = sectionValue(ctx, dir, 'freeze', 'qa_plan_sha256');
  if (!isFile(f)) return { ids: [], scenarios: [], sha: '', frozen: !/^[0-9a-f]{64}$/.test(want) };   // a frozen QA plan that is gone is not "no plan"
  // a plan never frozen (no freeze hash) with no stage line has nothing to check; with one, or changed after its freeze, it cannot be read (the safe side)
  if (!/^[0-9a-f]{64}$/.test(want)) return { ids: [], scenarios: [], sha: '', frozen: stagedScenarios(fileText(ctx, f) ?? '').length === 0 };
  if (hashFile(f) !== want) return { ids: [], scenarios: [], sha: '', frozen: false };
  const scenarios = stagedScenarios(fileText(ctx, f) ?? '').filter((s) => s.stage === POST_DELIVERY).map((s) => ({ id: s.id, expect: expectedQuotes(s.expected) }));
  return { ids: scenarios.map((s) => s.id), scenarios, sha: want, frozen: true };
}

/** The file of the delivery folder that keeps the post-delivery scenarios of the frozen QA plan for `proofline merge`. */
export const DELIVERY_RECORD = 'POST_DELIVERY';
/**
 * The text of DELIVERY_RECORD for the run DIR (written by the deliver merge step), or null when its QA plan is not the frozen one.
 * @param {Context} ctx @param {string} dir @returns {string | null}
 */
export function deliveryRecordText(ctx, dir) {
  const p = postDeliveryScenarios(ctx, dir);
  return p.frozen ? `${JSON.stringify({ qa_plan_sha256: p.sha, scenarios: p.scenarios })}\n` : null;
}
/** @param {string} file @returns {{ sha: string, scenarios: Array<{ id: string, expect: string[] }> } | null} */
function readDeliveryRecord(file) {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof j?.qa_plan_sha256 !== 'string' || !Array.isArray(j.scenarios)) return null;
    const scenarios = j.scenarios.map((/** @type {any} */ s) => ({ id: String(s?.id ?? ''), expect: Array.isArray(s?.expect) ? s.expect.map(String) : [] }));
    return scenarios.every((s) => /^QA-[0-9]+$/i.test(s.id)) ? { sha: j.qa_plan_sha256, scenarios } : null;
  } catch { return null; }
}

/**
 * The last record of each post-delivery scenario: the lead's ledger note `post-delivery <QA-n> pass|fail run=<id>: <log line>`. A note of another shape is not a record.
 * @param {Context} ctx @param {string} dir @returns {Map<string, { result: 'pass' | 'fail', run: string, line: string, failedRun?: string }>}
 */
export function postDeliveryRecords(ctx, dir) {
  /** @type {Map<string, { result: 'pass' | 'fail', run: string, line: string, failedRun?: string }>} */ const out = new Map();
  /** @type {Map<string, bigint>} */ const lastFail = new Map();
  for (const r of ledgerRows(ctx, dir, 'note')) {
    const m = /^post-delivery (QA-[0-9]+) (pass|fail) run=([0-9]{1,20}): (.*\S.*)$/i.exec(r.detail);
    if (!m) continue;
    const k = idKey(m[1]); const result = /** @type {'pass' | 'fail'} */ (asciiLower(m[2])); const run = BigInt(m[3]);
    const failed = lastFail.get(k);
    if (result === 'fail') lastFail.set(k, failed !== undefined && failed > run ? failed : run);
    // a pass after a fail names a later run (a run of the fixed head), never the failed run or an earlier one
    if (result === 'pass' && failed !== undefined && run <= failed) { out.set(k, { result: 'fail', run: m[3], line: m[4].trim(), failedRun: String(failed) }); continue; }
    out.set(k, { result, run: m[3], line: m[4].trim() });
  }
  return out;
}

/**
 * What stops a merge: per post-delivery scenario without a pass record, the reason; a QA plan that is not the frozen one stops it too. RECORD is the delivery's
 * POST_DELIVERY file: when it exists its scenarios count (the run's QA_PLAN.md, when there, must still be the plan it recorded); without it the run folder must be there.
 * @param {Context} ctx @param {string} dir @param {string} [record] @returns {{ open: string[], passed: Array<{ id: string, run: string, line: string, expect: string[] }> }}
 */
export function postDeliveryState(ctx, dir, record = '') {
  /** @type {Array<{ id: string, expect: string[] }>} */ let scenarios;
  if (record !== '' && isFile(record)) {
    const rec = readDeliveryRecord(record);
    if (rec === null) return { open: [`the post-delivery record ${record} cannot be read`], passed: [] };
    // round 2: the file is a copy, never the authority: with the run's freeze hash it must name that hash, and with the plan there it must hold the plan's own scenarios
    const frozenSha = isFile(`${dir}/RUN.yaml`) ? sectionValue(ctx, dir, 'freeze', 'qa_plan_sha256') : '';
    if (/^[0-9a-f]{64}$/.test(frozenSha) && rec.sha !== frozenSha) return { open: [`the post-delivery record ${record} does not name the frozen QA plan's hash`], passed: [] };
    if (isFile(`${dir}/QA_PLAN.md`)) {
      const p = postDeliveryScenarios(ctx, dir);
      if (!p.frozen || (rec.sha !== '' && p.sha !== rec.sha)) return { open: ['QA_PLAN.md is not the frozen QA plan the delivery recorded'], passed: [] };
      if (JSON.stringify(p.scenarios) !== JSON.stringify(rec.scenarios)) return { open: [`the post-delivery record ${record} does not hold the post-delivery scenarios of the frozen QA plan`], passed: [] };
    } else if (rec.sha !== '' && rec.scenarios.length > 0) return { open: ['the frozen QA plan of the delivery (QA_PLAN.md) is gone, so its post-delivery records cannot be checked'], passed: [] };
    scenarios = rec.scenarios;
  } else {
    if (!isFile(`${dir}/RUN.yaml`)) return { open: [`the run folder ${dir} cannot be read, so its post-delivery scenarios cannot be checked`], passed: [] };
    const p = postDeliveryScenarios(ctx, dir);
    if (!p.frozen) return { open: ['QA_PLAN.md is not the frozen QA plan, so its post-delivery scenarios cannot be read'], passed: [] };
    scenarios = p.scenarios;
  }
  if (scenarios.length === 0) return { open: [], passed: [] };
  const recs = postDeliveryRecords(ctx, dir);
  /** @type {string[]} */ const open = []; /** @type {Array<{ id: string, run: string, line: string, expect: string[] }>} */ const passed = [];
  for (const { id, expect } of scenarios) {
    const r = recs.get(idKey(id));
    if (r === undefined) open.push(`${id} is pending delivery and has no record (ledger-note "post-delivery ${id} pass run=<CI run id>: <log line>")`);
    else if (r.failedRun !== undefined) open.push(`${id}: the pass record names run ${r.run}, not a run later than the failed run ${r.failedRun}`);
    else if (r.result === 'fail') open.push(`${id} failed after delivery (run ${r.run}: ${r.line})`);
    // round 2: the line is the quoted text or starts with it (a line that only mentions it, "not Cache restored", is not the expected line)
    else if (!expect.some((q) => r.line === q || r.line.startsWith(q))) open.push(`${id}: the recorded line "${r.line}" is not and does not start with a text its expected: line quotes (${expect.map((q) => `\`${q}\``).join(', ')})`);
    else passed.push({ id, run: r.run, line: r.line, expect });
  }
  return { open, passed };
}

/** The file of the delivery folder that names the branch of the delivery pull request (written by the deliver pr step). */
export const DELIVERY_BRANCH = 'BRANCH';
/**
 * Round 2: the runs of this clone and its worktrees a pull request without a PR record can belong to: a delivery whose BRANCH file names BRANCH, or a run whose
 * `repository.task_branch` is BRANCH; with BRANCH '' every delivery that reached the pr step. Each with its post-delivery state (nothing to check is left out).
 * @param {Context} ctx @param {string} top @param {string} branch @returns {Array<{ id: string, open: string[], passed: Array<{ id: string, run: string, line: string, expect: string[] }>, root: string }>}
 */
export function branchDeliveries(ctx, top, branch) {
  const trees = [top];
  try { for (const n of readdirSync(`${top}/.agents/local/worktrees`)) trees.push(`${top}/.agents/local/worktrees/${n}`); } catch { /* no worktree */ }
  /** @type {Array<{ id: string, open: string[], passed: Array<{ id: string, run: string, line: string, expect: string[] }>, root: string }>} */ const out = [];
  for (const root of trees) {
    /** @type {Set<string>} */ const ids = new Set();
    for (const d of [`${root}/.agents/local/deliver`, `${root}/.agents/runs`]) { try { for (const n of readdirSync(d)) if (/^[A-Za-z0-9_-]+$/.test(n)) ids.add(n); } catch { /* none */ } }
    for (const id of ids) {
      const bf = `${root}/.agents/local/deliver/${id}/${DELIVERY_BRANCH}`;
      const marked = isFile(bf) ? (fileText(ctx, bf) ?? '').replace(/\n+$/, '') : '';
      const dir = `${root}/.agents/runs/${id}`;
      const tb = isFile(`${dir}/RUN.yaml`) ? sectionValue(ctx, dir, 'repository', 'task_branch') : '';
      if (branch === '' ? marked === '' : marked !== branch && tb !== branch) continue;
      const st = postDeliveryState(ctx, dir, `${root}/.agents/local/deliver/${id}/${DELIVERY_RECORD}`);
      if (st.open.length > 0 || st.passed.length > 0) out.push({ id, root, ...st });
    }
  }
  return out;
}

/** The text of a `gh run view --log` line: without the job and step columns (tab-separated) and the leading timestamp. @param {string} l */
export const logText = (l) => (l.split('\t').length >= 3 ? l.split('\t').slice(2).join('\t') : l).replace(/^\uFEFF?[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z ?/, '').replace(/\r$/, '').trim();

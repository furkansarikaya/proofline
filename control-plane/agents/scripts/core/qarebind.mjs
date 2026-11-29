// @ts-check
// A392 (issue 379 AC-8): `refreeze ID AMENDMENT --rebind-qa`. An amendment that changes no acceptance criterion and no `## Contracts` line leaves every QA scenario as it was, yet the QA plan cites the
// hash of the plan it was derived from, so the QA agent was dispatched again only to change its `Plan sha256:` line. This script rebinds that line instead, and only when the records
// prove nothing the scenarios rest on changed: every freeze and refreeze of a run with a QA plan writes a `qa-bind` row to the sealed ledger (the plan hash and the digests of the
// criteria and contract lines), the rebind finds the row of the plan the QA plan cites and compares. A changed part, or no row at all (a run frozen before this version), is refused:
// the QA plan is re-derived as before (Core invariant 6). The coverage check of `verify-qa-plan` runs on the rebound file; when it fails, the file is put back byte for byte.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { verifyQaPlanBound } from './commands/verify.mjs';
import { fail } from './errors.mjs';
import { hashFile } from './fingerprint.mjs';
import { sha256 } from './hash.mjs';
import { led } from './lifeutil.mjs';
import { isFile } from './paths.mjs';
import { fileText, gatesEnforced, ledgerRows, sectionValue, textLines } from './records.mjs';
import { runDir } from './runs.mjs';
import { asciiUpper } from './shellglob.mjs';
import { pipelineNeeds } from './signals.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** The lines of a `## <name>` section (to the next `## ` heading), trailing blanks cut and blank lines dropped: what the section says, not how it is spaced. @param {string} text @param {string} name */
function sectionLines(text, name) {
  /** @type {string[]} */ const out = [];
  let inside = false;
  for (const l of textLines(text)) {
    if (l.startsWith('## ')) { inside = l.slice(3).trim() === name; continue; }
    const t = l.replace(/[ \t\r]+$/, '');
    if (inside && t !== '') out.push(t);
  }
  return out;
}

/**
 * The parts of a plan the QA scenarios rest on (A392), each as a digest: the `## Behavior` section (the acceptance criteria), the criterion ids of the scope (`criteria: [AC-n]`),
 * the `## Contracts` section and the `## Acceptance criteria` section of TASK.md. An amendment that changes any of them needs a re-derived QA plan.
 * @param {Context} ctx @param {string} dir @returns {Record<'behavior' | 'criteria' | 'contracts' | 'task', string>}
 */
export function qaDigest(ctx, dir) {
  const plan = fileText(ctx, `${dir}/PLAN.md`) ?? '';
  const task = fileText(ctx, `${dir}/TASK.md`) ?? '';
  const ids = [...new Set(textLines(plan).filter((l) => /^[ \t]*criteria:[ \t]*\[/.test(l)).flatMap((l) => [...asciiUpper(l).matchAll(/AC-0*([0-9]+)/g)].map((m) => `AC-${m[1]}`)))].sort();
  const h = (/** @type {string[]} */ lines) => sha256(lines.map((l) => `${l}\n`).join(''));
  return { behavior: h(sectionLines(plan, 'Behavior')), criteria: h(ids), contracts: h(sectionLines(plan, 'Contracts')), task: h(sectionLines(task, 'Acceptance criteria')) };
}

const PARTS = /** @type {const} */ (['behavior', 'criteria', 'contracts', 'task']);
const PART_TEXT = { behavior: 'PLAN.md ## Behavior (the acceptance criteria)', criteria: 'the criterion ids of the PLAN.md scope', contracts: 'PLAN.md ## Contracts', task: 'TASK.md ## Acceptance criteria' };

/** At every freeze and refreeze of a run whose pipeline has a QA plan: the `qa-bind` row (the frozen plan's hash and its digests). @param {Context} ctx @param {string} id */
export function recordQaBind(ctx, id) {
  const dir = runDir(ctx, id);
  if (!gatesEnforced(ctx, dir) || pipelineNeeds(ctx, dir, 'qa') !== 'yes' || !isFile(`${dir}/PLAN.md`)) return;
  const d = qaDigest(ctx, dir);
  led(ctx, id, 'qa-bind', '-', '-', `plan=${hashFile(`${dir}/PLAN.md`)} ${PARTS.map((p) => `${p}=${d[p]}`).join(' ')}`);
}

/**
 * `refreeze ID AMENDMENT --rebind-qa` (lead; called by the refreeze before it checks the QA plan's binding): rebind QA_PLAN.md's `Plan sha256:` line to the amended PLAN.md when no
 * criterion and no contract line changed, then run the coverage check of `verify-qa-plan` on it. Every refusal leaves QA_PLAN.md as it was.
 * @param {Context} ctx @param {string} id
 */
export function rebindQaPlan(ctx, id) {
  const dir = runDir(ctx, id);
  const redo = `re-derive the QA plan from the amended plan (dispatch qa), then run the refreeze without --rebind-qa`;
  if (pipelineNeeds(ctx, dir, 'qa') !== 'yes') fail(`qa rebind refused (A392): the pipeline of ${id} has no QA plan; run the refreeze without --rebind-qa`);
  if (!isFile(`${dir}/QA_PLAN.md`) || !isFile(`${dir}/PLAN.md`)) fail(`qa rebind refused (A392): ${id} has no QA_PLAN.md or no PLAN.md`);
  const qaFile = `${dir}/QA_PLAN.md`;
  const original = readFileSync(qaFile, 'latin1');
  const lines = original.split('\n');
  const at = lines.findIndex((l) => /^Plan sha256: [0-9a-f]{64}[ \t\r]*$/.test(l));
  if (at < 0) fail(`qa rebind refused (A392): QA_PLAN.md has no 'Plan sha256: <64 hex>' line; ${redo}`);
  const cited = lines[at].slice('Plan sha256: '.length, 'Plan sha256: '.length + 64);
  const now = hashFile(`${dir}/PLAN.md`);
  if (cited === now) { ctx.out(`QA plan already bound to PLAN.md: ${id} (nothing to rebind)\n`); return; }
  // the row of the plan the QA plan was derived from (the one it was frozen with); the newest one wins when the same plan was frozen twice
  const row = ledgerRows(ctx, dir, 'qa-bind').filter((r) => r.detail.startsWith(`plan=${cited} `)).pop();
  if (row === undefined) fail(`qa rebind refused (A392): no qa-bind record for the plan the QA plan cites (${cited.slice(0, 12)}...): it was not frozen with this QA plan, or the run was frozen before A392; ${redo}`);
  const want = Object.fromEntries(row.detail.split(' ').map((kv) => kv.split('=')));
  const have = qaDigest(ctx, dir);
  const changed = PARTS.filter((p) => want[p] !== have[p]);
  if (changed.length > 0) fail(`qa rebind refused (A392): the amendment changes ${changed.map((p) => PART_TEXT[p]).join(', ')}; the QA scenarios rest on it, so ${redo}`);
  lines[at] = `Plan sha256: ${now}`;
  writeFileSync(`${qaFile}.tmp`, Buffer.from(lines.join('\n'), 'latin1'));
  renameSync(`${qaFile}.tmp`, qaFile);
  ctx.forget('file:');
  try {
    verifyQaPlanBound(ctx, id); // the coverage check of verify-qa-plan, on the rebound file: it is never skipped
  } catch (e) {
    writeFileSync(`${qaFile}.tmp`, Buffer.from(original, 'latin1'));
    renameSync(`${qaFile}.tmp`, qaFile);
    ctx.forget('file:');
    throw e;
  }
  const s = sectionValue(ctx, dir, 'handoff', 'state');
  led(ctx, id, 'qa-rebind', s, s, `from=${cited} to=${now}`);
  ctx.out(`QA plan rebound to PLAN.md: ${id} (Plan sha256 ${cited.slice(0, 12)}... -> ${now.slice(0, 12)}...; no acceptance criterion and no ## Contracts line changed; coverage checked)\n`);
}

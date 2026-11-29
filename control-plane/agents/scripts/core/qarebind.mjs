// @ts-check
// A392 (issue 379 AC-8): `refreeze ID AMENDMENT --rebind-qa`. An amendment that changes no acceptance criterion and no `## Contracts` line leaves every QA scenario as it was, yet the QA plan cites the
// hash of the plan it was derived from, so the QA agent was dispatched again only to change its `Plan sha256:` line. This script rebinds that line instead, and only when the records
// prove nothing the scenarios rest on changed: every freeze and refreeze of a run with a QA plan writes a `qa-bind` row to the sealed ledger (the plan hash and the digests of TASK.md,
// the scope's criterion ids and every PLAN.md section but the free-text ones), the rebind finds the row of the plan the QA plan cites and compares. A changed part, or no row of this
// version at all (a run frozen before it), is refused:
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

/**
 * The PLAN.md sections that shape no QA scenario: free text about how the change is built and how its tests are named or bounded. EVERY other section (Behavior, Contracts, Validation,
 * Test budgets, Data, UI, Verification commands, Dependencies, Out of scope, any section this list does not know, and the text outside a section) is fingerprinted (Core invariant 6: in doubt it counts).
 */
const FREE_SECTIONS = new Set(['Architecture', 'Tests', 'Sibling tests', 'Risk', 'Assumptions', 'Test exceptions', 'Test review budget']);
/** The version of the `qa-bind` row: a row without it (the four-part row of the first A392 version) is never rebound. */
const BIND_VERSION = '2';

/** Lines as the digest reads them: trailing blanks cut, blank lines dropped. @param {string[]} lines */
const norm = (lines) => lines.map((l) => l.replace(/[ \t\r]+$/, '')).filter((l) => l !== '');
const h = (/** @type {string[]} */ lines) => sha256(lines.map((l) => `${l}\n`).join(''));
/** A section name as a ledger key: `sec:` and the name with every character outside [A-Za-z0-9] as `_`. @param {string} name */
const secKey = (name) => `sec:${name.replace(/[^A-Za-z0-9]/g, '_')}`;

/**
 * What the QA plan rests on (A392), as digests keyed by part: `task` (the whole TASK.md), `criteria` (the sorted criterion ids of the scope's `criteria:` lines) and `sec:<name>` for every
 * PLAN.md section outside FREE_SECTIONS (`sec:_preamble` is the text before the first section, after the front matter). An amendment that changes, adds or removes any part needs a re-derived QA plan.
 * @param {Context} ctx @param {string} dir @returns {Map<string, string>}
 */
export function qaDigest(ctx, dir) {
  const plan = textLines(fileText(ctx, `${dir}/PLAN.md`) ?? '');
  const task = textLines(fileText(ctx, `${dir}/TASK.md`) ?? '');
  const ids = [...new Set(plan.filter((l) => /^[ \t]*criteria:[ \t]*\[/.test(l)).flatMap((l) => [...asciiUpper(l).matchAll(/AC-0*([0-9]+)/g)].map((m) => `AC-${m[1]}`)))].sort();
  /** @type {Map<string, string[]>} */ const secs = new Map();
  let i = 0;
  if (plan[0] !== undefined && /^---[ \t\r]*$/.test(plan[0])) { i = 1; while (i < plan.length && !/^---[ \t\r]*$/.test(plan[i])) i++; i++; }
  let cur = '(preamble)';
  for (; i < plan.length; i++) {
    const l = plan[i];
    if (l.startsWith('## ')) cur = l.slice(3).trim();
    const lines = secs.get(cur) ?? [];
    secs.set(cur, lines);
    if (!l.startsWith('## ')) lines.push(l);
  }
  /** @type {Map<string, string>} */ const out = new Map([['task', h(norm(task))], ['criteria', h(ids)]]);
  for (const [name, lines] of secs) {
    if (FREE_SECTIONS.has(name)) continue;
    const n = norm(lines);
    if (name === '(preamble)' && n.length === 0) continue;
    const k = name === '(preamble)' ? 'sec:_preamble' : secKey(name);
    const prev = out.get(k);
    out.set(k, h(prev === undefined ? n : [prev, ...n])); // two sections whose names fold to the same key are hashed together
  }
  return out;
}

/** A part key as text for a refusal. @param {string} k */
const partText = (k) => (k === 'task' ? 'TASK.md' : k === 'criteria' ? 'the criterion ids of the PLAN.md scope' : k === 'sec:_preamble' ? 'the PLAN.md text before its first section' : `PLAN.md ## ${k.slice(4).replace(/_/g, ' ')}`);

/** At every freeze and refreeze of a run whose pipeline has a QA plan: the `qa-bind` row (the frozen plan's hash and its digests). @param {Context} ctx @param {string} id */
export function recordQaBind(ctx, id) {
  const dir = runDir(ctx, id);
  if (!gatesEnforced(ctx, dir) || pipelineNeeds(ctx, dir, 'qa') !== 'yes' || !isFile(`${dir}/PLAN.md`)) return;
  const d = qaDigest(ctx, dir);
  led(ctx, id, 'qa-bind', '-', '-', `plan=${hashFile(`${dir}/PLAN.md`)} v=${BIND_VERSION} ${[...d].map(([k, v]) => `${k}=${v}`).join(' ')}`);
}

/**
 * `refreeze ID AMENDMENT --rebind-qa` (lead; called by the refreeze before it checks the QA plan's binding): rebind QA_PLAN.md's `Plan sha256:` line to the amended PLAN.md when no
 * part the QA plan rests on changed (qaDigest), then run the coverage check of `verify-qa-plan` on it. Every refusal leaves QA_PLAN.md as it was. The refreeze calls `restore` when a later
 * check of its own fails and `commit` (the `qa-rebind` row) only once it has succeeded, so a failed refreeze leaves neither the rebound file nor the row.
 * @param {Context} ctx @param {string} id @returns {{ restore: () => void, commit: () => void } | null} null when the QA plan already cites the current plan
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
  if (cited === now) { ctx.out(`QA plan already bound to PLAN.md: ${id} (nothing to rebind)\n`); return null; }
  // the row of the plan the QA plan was derived from (the one it was frozen with); the newest one wins when the same plan was frozen twice
  const row = ledgerRows(ctx, dir, 'qa-bind').filter((r) => r.detail.startsWith(`plan=${cited} `)).pop();
  if (row === undefined) fail(`qa rebind refused (A392): no qa-bind record for the plan the QA plan cites (${cited.slice(0, 12)}...): it was not frozen with this QA plan, or the run was frozen before A392; ${redo}`);
  /** @type {Map<string, string>} */ const want = new Map(row.detail.split(' ').filter((kv) => kv.includes('=')).map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]));
  if (want.get('v') !== BIND_VERSION) fail(`qa rebind refused (A392): the qa-bind record of the cited plan is of an older version that did not fingerprint every section the QA plan rests on; ${redo}`);
  want.delete('plan'); want.delete('v');
  const have = qaDigest(ctx, dir);
  const changed = [...new Set([...want.keys(), ...have.keys()])].filter((k) => want.get(k) !== have.get(k));
  if (changed.length > 0) fail(`qa rebind refused (A392): the amendment changes ${changed.map(partText).join(', ')}; the QA scenarios rest on it, so ${redo}`);
  const write = (/** @type {string} */ text) => { writeFileSync(`${qaFile}.tmp`, Buffer.from(text, 'latin1')); renameSync(`${qaFile}.tmp`, qaFile); ctx.forget('file:'); };
  lines[at] = `Plan sha256: ${now}`;
  write(lines.join('\n'));
  const restore = () => write(original);
  try {
    verifyQaPlanBound(ctx, id); // the coverage check of verify-qa-plan, on the rebound file: it is never skipped
  } catch (e) { restore(); throw e; }
  return {
    restore,
    /** after the refreeze succeeded: the ledger row and the line for the lead */
    commit() {
      const s = sectionValue(ctx, dir, 'handoff', 'state');
      led(ctx, id, 'qa-rebind', s, s, `from=${cited} to=${now}`);
      ctx.out(`QA plan rebound to PLAN.md: ${id} (Plan sha256 ${cited.slice(0, 12)}... -> ${now.slice(0, 12)}...; nothing the QA scenarios rest on changed; coverage checked)\n`);
    },
  };
}

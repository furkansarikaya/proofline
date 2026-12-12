// @ts-check
// A408 (issue 402 AC-2): `submit ID --correct-scenario QA-n --report <corrected QA_PLAN.md> --reason TEXT` (role qa). A QA gate FAIL whose finding is a defect of one scenario of the frozen
// QA_PLAN.md (GH-47: QA-13 expected a config without `headers` to be rejected, the design says the opposite) is corrected on the frozen run, without a refreeze that would void every gate and
// without a user waiver. `--rebind-qa` (A392) rewrites only the `Plan sha256:` line, so it cannot carry it. What a correction may change is narrow, so it can never hide a lost acceptance check
// (Core invariant 6): only the title and the `expected:` line of that ONE scenario (and the reason and human-check of a manual one), never its id, criteria, category, input, run or `execution:`
// value, never a key written twice (the validator keeps the last), never another line of the file, and once per scenario per run; the latest QA
// record must be a FAIL that names the scenario; the coverage check of verify-qa-plan (and the qa-plan skill's validator when installed) runs on the corrected file, which is put back byte for
// byte on any refusal. One sealed ledger row `qa-correct` keeps the scenario id and the old and new sha256, and the old bytes stay as a snapshot. The other gates keep their records (their
// `qa_plan_sha256` reaches the current one through that row: gates.mjs `gateBoundToContract`); the QA gate and VERIFY, which read the QA plan, are recorded again.
import { skillFile, skillMissingNote, skillScript, skillsHome } from './paths.mjs';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { verifyQaPlanBound } from './commands/verify.mjs';
import { fail } from './errors.mjs';
import { hashFile } from './fingerprint.mjs';
import { gateLatestFile, gateBoundToContract } from './gates.mjs';
import { languageFailText, languageScanFiles } from './language.mjs';
import { setRunValue } from './lifecycle.mjs';
import { led } from './lifeutil.mjs';
import * as proc from './proc.mjs';
import { fileLines, gateField, gatesEnforced, ledgerRows, sectionValue } from './records.mjs';
import { runDir } from './runs.mjs';
import { asciiLower, asciiUpper } from './shellglob.mjs';
import { pipelineNeeds } from './signals.mjs';
import { latin1Buf } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** A scenario id by key (case-insensitive, leading zeros ignored, as validate-qa.mjs compares them). @param {string} s */
const key = (s) => asciiUpper(s).replace(/-0+([0-9])/, '-$1');
/** The head line of a scenario: id, criteria, optional category, title. */
const HEAD = /^- (QA-[0-9]+) \(([^)]*)\)( \[([a-z-]+)\])?: (.*)$/i;

/** The scenario blocks of a QA plan: the head line and the indented lines under it. @param {string[]} lines @returns {Array<{ id: string, at: number, end: number }>} */
function blocks(lines) {
  /** @type {Array<{ id: string, at: number, end: number }>} */ const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = HEAD.exec(lines[i]);
    if (!m) continue;
    let j = i + 1;
    while (j < lines.length && /^[ \t]+[^ \t\r]/.test(lines[j])) j++;
    out.push({ id: m[1], at: i, end: j });
  }
  return out;
}
/** The criteria of a head line as sorted keys. @param {string} s */
const criteria = (s) => [...asciiUpper(s).matchAll(/AC-0*([0-9]+)/g)].map((m) => `AC-${m[1]}`).sort().join(',');
/**
 * The keyed lines of a block's indented lines: `key -> value` (a line without a `key:` continues the value before it, so no line escapes the comparison), and the keys written more than
 * once (validate-qa.mjs keeps the LAST value of a repeated key, so a repeated key could hide a second `execution:`: refused). @param {string[]} b
 */
function keyed(b) {
  /** @type {Map<string, string>} */ const kv = new Map(); /** @type {string[]} */ const dup = [];
  let cur = '(head)';
  for (const l of b) {
    const m = /^[ \t]+([A-Za-z][A-Za-z_-]*):(.*)$/.exec(l);
    if (m) { cur = asciiLower(m[1]); if (kv.has(cur)) dup.push(cur); kv.set(cur, m[2].trim()); } else kv.set(cur, `${kv.get(cur) ?? ''}\n${l.trim()}`);
  }
  return { kv, dup };
}

/**
 * Correct ONE scenario of the frozen QA plan (see the file comment). Refuses with the reason; on success writes QA_PLAN.md, the freeze hash, the snapshot and the ledger row.
 * @param {Context} ctx @param {string} id @param {string} scenario @param {string} text the corrected QA_PLAN.md (a byte string) @param {string} reason
 * @returns {{ from: string, to: string, scenario: string }}
 */
export function correctQaScenario(ctx, id, scenario, text, reason) {
  const dir = runDir(ctx, id);
  const refuse = (/** @type {string} */ why) => fail(`qa scenario correction refused (A408): ${why}`);
  if (ctx.role !== 'qa') refuse('only the qa role corrects a scenario of its QA plan');
  if (!/^QA-[0-9]+$/i.test(scenario)) refuse(`--correct-scenario wants a scenario id QA-<n>, got ${scenario}`);
  if (!gatesEnforced(ctx, dir) || pipelineNeeds(ctx, dir, 'qa') !== 'yes') refuse(`the pipeline of ${id} has no frozen QA plan`);
  if (reason.replace(/\s+/g, ' ').trim().length < 20) refuse('--reason must say in at least 20 characters why the scenario is a defect (what the plan, design or a review says instead)');
  const state = sectionValue(ctx, dir, 'handoff', 'state');
  if (state !== 'IMPLEMENTED') refuse(`a scenario is corrected after a QA gate FAIL, while the run is IMPLEMENTED (it is ${state})`);
  const qaFile = `${dir}/QA_PLAN.md`;
  const frozen = sectionValue(ctx, dir, 'freeze', 'qa_plan_sha256');
  const from = hashFile(qaFile);
  if (frozen === '' || frozen !== from) refuse('QA_PLAN.md is not the frozen QA plan: never edit it in place; restore its frozen bytes and hand the corrected file over with --report');
  // the correction follows a QA FAIL of the current contract whose blocking row names this scenario (path, text or evidence; the row id QA-<n> is the gate's own numbering)
  const rec = gateLatestFile(ctx, dir, 'QA', '-');
  const names = (/** @type {string} */ l) => { const p = l.slice('finding: '.length).split('|'); return p[1] === 'blocking' && p.slice(2).some((c) => [...c.matchAll(/QA-[0-9]+/gi)].some((m) => key(m[0]) === key(scenario))); };
  if (rec === '' || gateField(ctx, rec, 'result') !== 'fail' || !gateBoundToContract(ctx, dir, rec) || !fileLines(ctx, rec).some((l) => l.startsWith('finding: ') && names(l))) {
    refuse(`the latest QA record of ${id} is not a FAIL of the frozen QA plan with a blocking row that names ${scenario}: submit the QA gate first, with the scenario defect as its finding`);
  }
  const original = readFileSync(qaFile, 'latin1');
  const was = original.split('\n'); const now = text.split('\n');
  const bo = blocks(was).filter((b) => key(b.id) === key(scenario)); const bn = blocks(now).filter((b) => key(b.id) === key(scenario));
  if (bo.length !== 1) refuse(`the frozen QA plan has ${bo.length === 0 ? 'no' : 'more than one'} scenario ${scenario}`);
  if (bn.length !== 1) refuse(`the corrected QA plan must keep scenario ${scenario} exactly once (a scenario is never removed by a correction)`);
  const o = bo[0]; const n = bn[0];
  const same = (/** @type {string[]} */ a, /** @type {string[]} */ b) => a.length === b.length && a.every((l, i) => l === b[i]);
  if (!same(was.slice(0, o.at), now.slice(0, n.at)) || !same(was.slice(o.end), now.slice(n.end))) refuse(`the corrected QA plan changes lines outside scenario ${scenario}; a correction changes that one scenario only (another change is an amendment and a refreeze)`);
  const ho = /** @type {RegExpExecArray} */ (HEAD.exec(was[o.at])); const hn = /** @type {RegExpExecArray} */ (HEAD.exec(now[n.at]));
  if (ho[1] !== hn[1] || criteria(ho[2]) !== criteria(hn[2]) || (ho[4] ?? '') !== (hn[4] ?? '')) refuse(`scenario ${scenario} keeps its id, its criteria (${ho[2]}) and its category; a change of what it proves is an amendment and a refreeze`);
  // review of A408: only the `expected:` line changes (and the reason and human-check of a manual scenario); input, run, execution and any other line stay, and no key is written twice
  const ko = keyed(was.slice(o.at + 1, o.end)); const kn = keyed(now.slice(n.at + 1, n.end));
  if (ko.dup.length > 0 || kn.dup.length > 0) refuse(`scenario ${scenario} writes ${[...new Set([...ko.dup, ...kn.dup])].join(', ')} more than once; each line of a scenario appears once`);
  if ((ko.kv.get('stage') ?? '') !== (kn.kv.get('stage') ?? '')) refuse(`scenario ${scenario} keeps its stage: line; a scenario is marked post-delivery only when the QA plan is frozen (A428), never by a correction`);
  if ((ko.kv.get('execution') ?? '') !== (kn.kv.get('execution') ?? '')) refuse(`scenario ${scenario} keeps its execution: value; a correction never turns an automatic check into a manual one`);
  const free = new Set(['expected', ...(ko.kv.get('execution') === 'manual' ? ['reason', 'human-check'] : [])]);
  const fixed = [...new Set([...ko.kv.keys(), ...kn.kv.keys()])].filter((k) => !free.has(k) && ko.kv.get(k) !== kn.kv.get(k));
  if (fixed.length > 0) refuse(`scenario ${scenario} keeps its ${fixed.map((k) => (k === '(head)' ? 'text under the title' : `${k}:`)).join(', ')} line; a correction changes the title and the expected: line only (another change is an amendment and a refreeze)`);
  if (ledgerRows(ctx, dir, 'qa-correct').some((r) => { const m = /(?:^| )scenario=(QA-[0-9]+) /i.exec(r.detail); return m !== null && key(m[1]) === key(scenario); })) refuse(`scenario ${scenario} was corrected once in this run already; a second correction is an amendment and a refreeze`);
  if (same(was.slice(o.at, o.end), now.slice(n.at, n.end))) refuse(`scenario ${scenario} is unchanged in the corrected QA plan`);
  const write = (/** @type {string} */ t) => { writeFileSync(`${qaFile}.tmp`, latin1Buf(t)); renameSync(`${qaFile}.tmp`, qaFile); ctx.forget('file:'); };
  write(text);
  try {
    const hits = languageScanFiles(ctx, [qaFile], `${dir}/`);
    if (hits.length > 0) fail(languageFailText(hits.join(' ')));
    verifyQaPlanBound(ctx, id); // the coverage check of verify-qa-plan: never skipped
    const home = skillsHome(ctx);   // A458: the main tree's copy in a run worktree
    const note = skillMissingNote(home, 'qa-plan', 'validate-qa.mjs'); if (note !== '') ctx.err(`${note}\n`);
    if (existsSync(skillFile(home, 'qa-plan', 'validate-qa.mjs'))) {
      const r = proc.run(process.execPath, [skillScript(home, 'qa-plan', 'validate-qa.mjs'), 'plan', qaFile, '--task', `${dir}/TASK.md`, '--plan', `${dir}/PLAN.md`, '--config', ctx.configFile], { cwd: ctx.root, env: ctx.childEnv(), input: '', stdio: ['pipe', 'pipe', 'pipe'] });
      if (r.status !== 0) fail(`validate-qa.mjs rejects the corrected QA plan: ${(r.stdout.toString('latin1') + r.stderr.toString('latin1')).replace(/\n+/g, ' ').trim()}`);
    }
  } catch (e) { write(original); throw e; }
  const to = hashFile(qaFile);
  // the old bytes stay readable next to the reports: what the scenario expected before is never lost
  mkdirSync(`${dir}/reports/snapshots`, { recursive: true });
  writeFileSync(`${dir}/reports/snapshots/${from.slice(0, 12)}-qa-QA_PLAN.md`, latin1Buf(original));
  setRunValue(ctx, id, 'freeze', 'qa_plan_sha256', to);
  led(ctx, id, 'qa-correct', state, state, `scenario=${scenario} from=${from} to=${to} reason=${reason.replace(/\s+/g, ' ').trim()}`);
  return { from, to, scenario };
}

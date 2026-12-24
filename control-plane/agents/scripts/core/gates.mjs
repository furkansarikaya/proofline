// @ts-check
// Gate records and their evaluation (agent.sh 3279-3640, 3700-3850, 3915-4020): which gates a run requires, the state of each gate
// (pass, pass_low, waived, fail, stale, missing, unsupported) and of each risk focus, selective repetition, fix rounds, the task-owned
// patch fingerprint, mutation ownership and `verify-gates`. Read-only.
// A finding is waived by a listed known issue, an accepted batch finding or a ledger-bound waiver (the persistent key included), all decided here (4B).
import { asciiLower } from './shellglob.mjs';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fail, unsupported } from './errors.mjs';
import { baselineFingerprint, fullFingerprint, gateFingerprint, knowledgeGated, pathFingerprint } from './fingerprint.mjs';
import { catFile, git, objectExists, sortUnique, trackedPaths, untrackedPaths } from './git.mjs';
import { sha256 } from './hash.mjs';
import { boundNames, listNames, verifySeal } from './ledger.mjs';
import { isFile } from './paths.mjs';
import { canonRel } from './resultutil.mjs';
import { authorizedPath, fileLines, fileText, gateField, gatesEnforced, ledgerRows, parseLedgerLine, planScope, planSectionPresent, sectionValue, textLines, WS } from './records.mjs';
import { knownControlArtifact, runDir } from './runs.mjs';
import { findingBatchAccepted, findingKnownIssue, findingStandingWaived } from './knownissues.mjs';
import { findingStandingMeasured } from './standingmeasure.mjs';
import { pathMatches } from './scope.mjs';
import { TEST_PATH_GLOBS, testCodePath } from './testpaths.mjs';
import { EXECUTABLE_CODE_DEFAULT } from './pathkind.mjs';
import { parseReviewBudget, reviewLoopClock, reviewMinutesUsed } from './testreviewbudget.mjs';
import { now } from './clock.mjs';
import { findingRuleId } from './findingrules.mjs';
import { recordCellLines, visualCellLines } from './rerunscope.mjs';
import { designSurfacePaths, strictTestPath, uiPathHit, ecosystemSets, pipelineClassValid, pipelineClass, pipelineDeclared, pipelineNeeds, riskGateFocuses, riskNames, riskPaths, riskSignals, tierEffective } from './signals.mjs';
import { probePerformance, probeVisual } from './probes.mjs';

/** @typedef {import('./context.mjs').Context} Context */

const GATE_FILE = /^[0-9]{3}-(SECRETS|REVIEW_SMALL|REVIEW_PLAN|REVIEW_RULES|REVIEW_TESTS|REVIEW_DATA|SECURITY|QA|VERIFY|REOPEN)\.yaml$/;

/** `gates_dir ID` @param {string} dir */
export function gatesDir(dir) { return `${dir}/gates`; }
export { gatesDir as gatesDirOf };

/** `gate_owner GATE` @param {string} g */
export function gateOwner(g) {
  if (g.startsWith('REVIEW_')) return 'reviewer';
  return g === 'SECURITY' ? 'security_reviewer' : g === 'QA' ? 'qa' : g === 'VERIFY' ? 'verifier' : g === 'SECRETS' ? 'secret-scan' : '';
}

/** `gate_focus GATE` @param {string} g */
export function gateFocus(g) {
  switch (g) {
    case 'REVIEW_SMALL': return 'rules+tests'; case 'REVIEW_PLAN': return 'plan'; case 'REVIEW_RULES': return 'rules';
    case 'REVIEW_TESTS': return 'tests'; case 'REVIEW_DATA': return 'data'; default: return '';
  }
}

/** `gate_names ID`: the gate record files bound in the ledger chain by the command that wrote them, sorted. @param {Context} ctx @param {string} dir @returns {string[]} */
export function gateNames(ctx, dir) {
  return ctx.once(`gates:names:${dir}`, () => {
    const all = listNames(gatesDir(dir), GATE_FILE);
    return boundNames(ctx, dir, 'gates', '(gate:|REOPEN$)', all).sort();
  });
}

/** @param {Context} ctx @param {string} dir @param {string} name */
const gf = (ctx, dir, name) => `${gatesDir(dir)}/${name}`;

/** `last_reopen_seq ID [any|terminal]` @param {Context} ctx @param {string} dir @param {string} [mode] */
export function lastReopenSeq(ctx, dir, mode = 'amend') {
  let n = '0';
  for (const f of gateNames(ctx, dir)) {
    if (!f.endsWith('-REOPEN.yaml')) continue;
    const t = gateField(ctx, gf(ctx, dir, f), 'reopened_from');
    const ok = (mode === 'amend' && t === '') || mode === 'any' || (mode === 'terminal' && t !== '');
    if (!ok) continue;
    n = gateField(ctx, gf(ctx, dir, f), 'seq');
  }
  return n === '' ? 0 : Number(n);
}

/** `gate_latest_file ID GATE [FOCUS]` @param {Context} ctx @param {string} dir @param {string} gate @param {string} [focus] */
export function gateLatestFile(ctx, dir, gate, focus) {
  const reopen = lastReopenSeq(ctx, dir);
  let fc = focus ?? '';
  if (fc === '-') fc = gateFocus(gate);
  let last = '';
  for (const n of gateNames(ctx, dir)) {
    const f = gf(ctx, dir, n);
    if (gateField(ctx, f, 'gate') !== gate || !(Number(gateField(ctx, f, 'seq')) > reopen)) continue;
    if (focus !== undefined && focus !== '' && gateField(ctx, f, 'focus') !== fc) continue;
    last = f;
  }
  return last;
}

// ---- validity of a record -------------------------------------------------------------------------------------------------------

/**
 * `gate_bound_to_contract` @param {Context} ctx @param {string} dir @param {string} rec
 * A408: across a scenario correction of the QA plan the records of the other gates keep their status (issue 402 AC-2), although a reviewer reads QA_PLAN.md too: their `qa_plan_sha256`
 * reaches the frozen one through the sealed `qa-correct` rows (A408.2 in docs/limits.md). QA and VERIFY records are recorded again.
 */
export function gateBoundToContract(ctx, dir, rec) {
  if (!['task', 'evidence'].every((k) => gateField(ctx, rec, `${k}_sha256`) === sectionValue(ctx, dir, 'freeze', `${k}_sha256`))) return false;
  if (gateField(ctx, rec, 'plan_sha256') !== sectionValue(ctx, dir, 'freeze', 'plan_sha256')) return secretsBoundAcrossDependencies(ctx, dir, rec);
  const was = gateField(ctx, rec, 'qa_plan_sha256'); const now = sectionValue(ctx, dir, 'freeze', 'qa_plan_sha256');
  if (was === now) return true;
  if (['QA', 'VERIFY'].includes(gateField(ctx, rec, 'gate'))) return false;
  return qaCorrectedTo(ctx, dir, was) === now;
}

/**
 * The secret scanner reads changed path bytes. The narrow amendment preserves
 * scope and all other bindings used to choose those paths.
 * @param {Context} ctx @param {string} dir @param {string} rec
 */
function secretsBoundAcrossDependencies(ctx, dir, rec) {
  if (gateField(ctx, rec, 'gate') !== 'SECRETS' || gateField(ctx, rec, 'role') !== 'secret-scan'
    || gateField(ctx, rec, 'focus') !== '') return false;
  const rows = ledgerRows(ctx, dir, /^(refreeze|dependency-gate-carry)$/);
  if (rows.at(-1)?.event !== 'dependency-gate-carry') return false;
  const fingerprint = gateField(ctx, rec, 'fingerprint');
  if (fingerprint !== gateFingerprint(ctx) || fingerprint !== fullFingerprint(ctx)) return false;
  let plan = sectionValue(ctx, dir, 'freeze', 'plan_sha256');
  let qa = sectionValue(ctx, dir, 'freeze', 'qa_plan_sha256');
  for (let index = rows.length - 1; index > 0; index -= 2) {
    const row = rows[index];
    if (row.event !== 'dependency-gate-carry' || rows[index - 1].event !== 'refreeze') return false;
    const fields = Object.fromEntries(row.detail.split(' ').map((entry) => entry.split('=')));
    if (fields.to !== plan || fields.nextQa !== qa || fields.tree !== fingerprint || fields.gateTree !== fingerprint) return false;
    plan = fields.from;
    qa = fields.qa;
    if (plan === gateField(ctx, rec, 'plan_sha256') && qa === gateField(ctx, rec, 'qa_plan_sha256')) return true;
  }
  return false;
}

/** The QA plan hash a chain of `qa-correct` ledger rows (A408) leads to from FROM, in ledger order; FROM itself when no row starts there. @param {Context} ctx @param {string} dir @param {string} from */
function qaCorrectedTo(ctx, dir, from) {
  let cur = from;
  for (const r of ledgerRows(ctx, dir, 'qa-correct')) {
    const m = /(?:^| )from=([0-9a-f]{64}) to=([0-9a-f]{64})(?: |$)/.exec(r.detail);
    if (m && m[1] === cur) cur = m[2];
  }
  return cur;
}

/** `gate_bound_after_refreeze` (A200): a refreeze that changed only the QA plan keeps a SECRETS or SECURITY pass. @param {Context} ctx @param {string} dir @param {string} rec */
function gateBoundAfterRefreeze(ctx, dir, rec) {
  for (const k of ['task', 'evidence', 'plan']) if (gateField(ctx, rec, `${k}_sha256`) !== sectionValue(ctx, dir, 'freeze', `${k}_sha256`)) return false;
  if (gateField(ctx, rec, 'result') !== 'pass') return false;
  const g = gateField(ctx, rec, 'gate');
  return g === 'SECRETS' || g === 'SECURITY';
}

/** `hash_file` through the context's memo (a record is hashed once). @param {Context} ctx @param {string} file */
function hashOnce(ctx, file) { return ctx.once(`hash:${file}`, () => { const t = fileText(ctx, file); return t === null ? '' : sha256(t); }); }

/**
 * A467 (issue 491): why the result file a gate record was recorded from (`result_file`, hashed as `result_sha256` by `writeGate`) no longer holds; '' when it holds or the record names
 * none (a SECRETS record, a `gate` record: judged as before). Fail closed: a path that is not a plain name directly under the run's `results/` folder, a `results/` folder or a file that is
 * a link (never followed), a file that cannot be read, a record with no hash, or other bytes. The bytes are read once per command (`fileText`, the read `currentBindings` takes the cites
 * from) and hashed as read, the bytes `writeGate` hashed. Part of `validGateFile`, so every reader that judges a record judges this too.
 * @param {Context} ctx @param {string} dir @param {string} rec @returns {'' | 'outside results/' | 'a link' | 'missing' | 'changed'}
 */
export function resultFileProblem(ctx, dir, rec) {
  const rf = gateField(ctx, rec, 'result_file');
  if (rf === '') return '';
  return ctx.once(`result-file:${dir}:${rec}`, () => {
    const name = rf.startsWith('results/') ? rf.slice('results/'.length) : '';
    if (!/^[A-Za-z0-9_.-]+$/.test(name) || name === '.' || name === '..') return 'outside results/';
    /** @param {string} f @returns {import('node:fs').Stats | null} */
    const ls = (f) => { try { return lstatSync(f); } catch { return null; } };
    const folder = ls(`${dir}/results`); const file = ls(`${dir}/${rf}`);
    if (folder === null || file === null) return 'missing';
    if (folder.isSymbolicLink() || file.isSymbolicLink()) return 'a link';
    if (!folder.isDirectory() || !file.isFile()) return 'missing';
    const want = gateField(ctx, rec, 'result_sha256');
    const text = fileText(ctx, `${dir}/${rf}`);
    if (text === null) return 'missing';
    return want !== '' && sha256(text) === want ? '' : 'changed';
  });
}

/**
 * A467: the line that says why a record does not count because of its result file, '' when it does. @param {Context} ctx @param {string} dir @param {string} rec @param {string} way the command that records the gate again
 */
export function resultFileNote(ctx, dir, rec, way) {
  if (rec === '' || !resultFileDisqualifies(ctx, dir, rec)) return '';
  const why = resultFileProblem(ctx, dir, rec);
  return `the record gates/${rec.slice(rec.lastIndexOf('/') + 1)} does not count: its result file ${gateField(ctx, rec, 'result_file')} changed or missing since it was recorded (${why}); record the gate again: ${way}`;
}

/**
 * A467 (security verification): the result-file check takes away only a record that would count toward passing (a pass, a low-confidence pass, an UNSUPPORTED, a fully waived FAIL); a
 * FAIL that blocks is judged as without the check, so a role that removes or edits a FAIL's result file gets the fix round, never a fresh review. @param {Context} ctx @param {string} dir @param {string} rec
 */
export function resultFileDisqualifies(ctx, dir, rec) {
  if (resultFileProblem(ctx, dir, rec) === '') return false;
  return gateField(ctx, rec, 'result') !== 'fail' || failFullyWaived(ctx, dir, rec);
}

/** The command that records a gate focus again ('-' for the gate's own focus; never SECRETS, which `agent.sh secret-scan` records). @param {string} id @param {string} g @param {string} fc */
export function gateRecordWay(id, g, fc) {
  if (fc !== '-') return `dispatch.sh ${id} ${gateOwner(g)} --focus ${fc}`;
  return g.startsWith('REVIEW_') ? `dispatch.sh ${id} reviewer --focus ${gateFocus(g)}` : `dispatch.sh ${id} ${gateOwner(g)}`;
}

/**
 * A467: the `resultFileNote` of each focus of a gate whose current record stopped counting because of its result file. At CODE_DONE and DONE no gate result can be recorded, so the way
 * named is the amend (`resultFileAmendWay`). @param {Context} ctx @param {string} dir @param {string} id @param {string} g
 */
export function gateResultFileNotes(ctx, dir, id, g) {
  const hs = sectionValue(ctx, dir, 'handoff', 'state');
  const done = hs === 'CODE_DONE' || hs === 'DONE';
  return ['-', ...riskGateFocuses(ctx, dir, g)].map((fc) => resultFileNote(ctx, dir, currentGateRecord(ctx, dir, id, g, fc), done ? resultFileAmendWay(ctx, dir, id) : gateRecordWay(id, g, fc))).filter((x) => x !== '');
}

/**
 * A467 (review): the current records of the required gate focuses whose result file changed or is missing, with the `GATE:FOCUS` key an amend's `redo:` list uses.
 * @param {Context} ctx @param {string} dir @param {string} id @returns {Array<{ key: string, rec: string, file: string }>}
 */
export function brokenResultRecords(ctx, dir, id) {
  /** @type {Array<{ key: string, rec: string, file: string }>} */ const out = [];
  if (!gatesEnforced(ctx, dir)) return out;
  for (const g of requiredGates(ctx, dir)) {
    for (const fc of ['-', ...riskGateFocuses(ctx, dir, g)]) {
      const rec = currentGateRecord(ctx, dir, id, g, fc);
      if (rec === '' || !resultFileDisqualifies(ctx, dir, rec)) continue;
      out.push({ key: `${g}:${fc === '-' ? gateFocus(g) : fc}`, rec, file: gateField(ctx, rec, 'result_file') });
    }
  }
  return out;
}

/**
 * A467 (review): the one way out of CODE_DONE or DONE when required gates stopped counting only because their result files changed or are missing: the artifact-only amend (A434) that
 * names those result files. It sends their gate focuses back to be recorded again from new result files; every other check of the amend holds. @param {Context} ctx @param {string} dir @param {string} id
 */
export function resultFileAmendWay(ctx, dir, id) {
  const files = brokenResultRecords(ctx, dir, id).map((b) => `.agents/runs/${id}/${b.file}`).join(',');
  return `ask the user to authorize an artifact-only amend, then printf 'reason: the result file of a gate record changed or is missing since it was recorded\\nfix_scope: ${files}\\nfix_instruction: no file changes: the named gates are recorded again from new result files\\nauthorized_by: <the user's words>\\n' | agent.sh amend ${id}; agent.sh handoff ${id} IMPLEMENTED; agent.sh secret-scan ${id}; dispatch the role of each named gate again (agent.sh next ${id})`;
}

/** `valid_gate_file ID RECORD`: task, frozen contract, policy and pipeline, manifest, author role and the bound artifact. @param {Context} ctx @param {string} dir @param {string} id @param {string} rec */
export function validGateFile(ctx, dir, id, rec, ignoreResultFile = false) {
  if (gateField(ctx, rec, 'task_id') !== id) return false;
  if (!gateBoundToContract(ctx, dir, rec) && !gateBoundAfterRefreeze(ctx, dir, rec)) return false;
  if (gateField(ctx, rec, 'policy_sha256') !== sectionValue(ctx, dir, 'freeze', 'policy_sha256')) return false;
  if (gateField(ctx, rec, 'pipeline') !== sectionValue(ctx, dir, 'freeze', 'pipeline')) return false;
  const m = `${rec.replace(/\.yaml$/, '')}.manifest`;
  if (!isFile(m)) return false;
  if (gateField(ctx, rec, 'manifest_sha256') !== hashOnce(ctx, m)) return false;
  if (gateField(ctx, rec, 'role') !== gateOwner(gateField(ctx, rec, 'gate'))) return false;
  const art = gateField(ctx, rec, 'artifact');
  if (art !== '' && !(isFile(`${dir}/${art}`) && gateField(ctx, rec, 'artifact_sha256') === hashOnce(ctx, `${dir}/${art}`))) return false;
  const ue = gateField(ctx, rec, 'unsupported_evidence').replace(/@[^@]*$/, '');
  if (ue !== '' && !(isFile(`${dir}/${ue}`) && gateField(ctx, rec, 'unsupported_evidence_sha256') === hashOnce(ctx, `${dir}/${ue}`))) return false;
  if (!ignoreResultFile && gateField(ctx, rec, 'result') !== 'fail' && resultFileProblem(ctx, dir, rec) !== '') return false;   // a FAIL: see resultFileDisqualifies
  if (!recordedReadSetHolds(ctx, rec)) return false;
  return true;
}

// ---- the read-set of a gate (A353) -----------------------------------------------------------------------------------------------

/** The gates whose read-set is narrower than the whole task-owned patch: they judge the plan and the product code, not the tests (A200 item 5). Every other gate reads the whole patch. */
const NARROW_READERS = ['REVIEW_PLAN', 'REVIEW_RULES', 'REVIEW_DATA', 'SECURITY'];

/**
 * True when a path of the task-owned patch is NOT in the read-set of a gate: the gate is one of NARROW_READERS, the path is test code (no manifest, lock, environment, configuration or contract file) that the plan does not claim as
 * another kind, and, for SECURITY, its name carries no security word. The control plane decides this from the path and the frozen plan; an agent's statement of what it read plays no part (Core invariant 4).
 * @param {Context} ctx @param {string} dir @param {string} gate @param {string} p
 */
function outsideReadSet(ctx, dir, gate, p) {
  if (!NARROW_READERS.includes(gate)) return false;
  const test = testCodePath(ctx, p);
  if (!test && !(FIXTURE_READERS.includes(gate) && fixtureDataPath(ctx, p))) return false;
  const k = planPathClaim(ctx, dir, p);
  if (k !== '' && k !== 'test') return false;
  return !(gate === 'SECURITY' && new RegExp(SECURITY_TEST_WORDS, 'i').test(p));
}

/** A391 (issue 379 AC-6): the gates that do not read test-data fixtures either. REVIEW_DATA and SECURITY keep reading them (a fixture can hold a schema sample or a credential). */
const FIXTURE_READERS = ['REVIEW_PLAN', 'REVIEW_RULES'];

/** A391: the extensions of inert test data, an ALLOWLIST: every other extension, and an extensionless or hidden file, is read. No markup, script, notebook, stub, archive, SVG or configuration format. */
const TEST_DATA_EXT = ['json', 'txt', 'csv', 'tsv', 'snap', 'golden', 'xml', 'bin', 'png', 'jpg', 'jpeg', 'gif', 'webp'];
/** A391: a word in a file name that makes the file read whatever its extension: a manifest, lock, configuration, settings, environment, schema or contract file, or a secret. */
const TEST_DATA_NAME_DENY = 'lock|config|setting|require|constrain|depend|package|composer|openapi|swagger|schema|env|cred|key';
/** A391: folders that are test data wherever they are, and the test roots a `fixtures/` folder must sit under (a bare `fixtures/` elsewhere is seed data, such as a web framework's app fixtures, and is read). */
const TEST_DATA_DIRS = ['testdata', '__snapshots__', '__fixtures__'];
const TEST_ROOTS = ['tests', 'test', '__tests__', 'spec'];

/**
 * A391: a test-data fixture, decided by an allowlist; in doubt the file is read (Core invariant 6). Compared lower-cased: the path has no empty, `.` or `..` segment and no backslash; one of its folders is
 * `testdata/`, `__snapshots__/` or `__fixtures__/`, or a `fixtures/` folder below a test root (`tests/`, `test/`, `__tests__/`, `spec/`); the file name is not hidden, its extension is in TEST_DATA_EXT and it
 * carries no word of TEST_DATA_NAME_DENY; `review.executable_code` does not name it; it is no risky, dependency or `review.risky_paths` path; ecosystem data is loaded.
 * @param {Context} ctx @param {string} p
 */
export function fixtureDataPath(ctx, p) {
  const l = asciiLower(p);
  if (l.includes('\\')) return false;
  const segs = l.split('/');
  if (segs.some((x) => x === '' || x === '.' || x === '..')) return false;
  const dirs = segs.slice(0, -1);
  const name = segs[segs.length - 1] ?? '';
  const fx = dirs.indexOf('fixtures');
  const located = dirs.some((x) => TEST_DATA_DIRS.includes(x)) || (fx > 0 && dirs.slice(0, fx).some((x) => TEST_ROOTS.includes(x)));
  if (!located || name.startsWith('.') || !name.includes('.')) return false;
  if (!TEST_DATA_EXT.includes(name.slice(name.lastIndexOf('.') + 1)) || new RegExp(`${TEST_DATA_NAME_DENY}|${SECURITY_TEST_WORDS}`).test(name)) return false;
  const exe = ctx.config().get('review.executable_code', EXECUTABLE_CODE_DEFAULT);
  if (pathMatches(p, exe) || pathMatches(l, exe)) return false;
  const eco = ecosystemSets(ctx);
  if (!eco.loaded) return false;
  const risky = `${eco.risky} ${eco.dependency} ${ctx.config().get('review.risky_paths', '')}`;
  return !pathMatches(p, risky) && !pathMatches(l, asciiLower(risky));
}

/**
 * `gate_read_set`: the "path|fingerprint" lines of the task-owned patch (a patch manifest) that the gate reads, sorted. This is the conservative superset: every changed path the gate is not provably blind to
 * (outsideReadSet), with the content hash of the manifest line, so a changed byte of any of them changes the set. The frozen contract (task, evidence, plan, QA plan, policy, pipeline) is bound by every record apart.
 * @param {Context} ctx @param {string} dir @param {string} gate @param {string[]} manifest "path|fingerprint" lines
 */
export function gateReadSetLines(ctx, dir, gate, manifest) {
  return sortUnique(manifest.filter((l) => l !== '' && !outsideReadSet(ctx, dir, gate, l.includes('|') ? l.slice(0, l.indexOf('|')) : l)));
}

/** The record's own read-set file (`<name>.readset`). @param {string} rec */
const readSetFile = (rec) => `${rec.replace(/\.yaml$/, '')}.readset`;

/**
 * The read-set a record holds is the one the control plane derives from the record's own manifest (itself bound by manifest_sha256): a record whose read-set file is missing, was edited (its hash is in the record), or lists
 * fewer or other files than the derivation gives is not trusted (fail safe: the gate runs again). A record written before the read-set existed has none and is derived at the comparison.
 * @param {Context} ctx @param {string} rec
 */
function recordedReadSetHolds(ctx, rec) {
  const want = gateField(ctx, rec, 'readset_sha256');
  if (want === '') return true;
  const dir = rec.slice(0, rec.lastIndexOf('/gates/'));
  const f = readSetFile(rec);
  if (!isFile(f) || hashOnce(ctx, f) !== want) return false;
  const stored = textLines(fileText(ctx, f) ?? '').filter((l) => l !== '');
  const derived = gateReadSetLines(ctx, dir, gateField(ctx, rec, 'gate'), textLines(fileText(ctx, `${rec.replace(/\.yaml$/, '')}.manifest`) ?? '').filter((l) => l !== ''));
  return stored.length === derived.length && stored.every((l, i) => l === derived[i]);
}

/**
 * True when the read-set of the gate is the same in the record and in the current task-owned patch (path and content hash of each file it reads). Both sides are derived by the control plane from a manifest; a gate that
 * claimed another set is not believed. @param {Context} ctx @param {string} dir @param {string} rec @param {string} gate
 */
function readSetUnchanged(ctx, dir, rec, gate) {
  const mt = fileText(ctx, `${rec.replace(/\.yaml$/, '')}.manifest`);
  if (mt === null) return false;
  const before = gateReadSetLines(ctx, dir, gate, textLines(mt));
  const after = gateReadSetLines(ctx, dir, gate, patchManifest(ctx, dir));
  return before.length === after.length && before.every((l, i) => l === after[i]);
}

// ---- findings and waivers -------------------------------------------------------------------------------------------------------

/** `blocking_finding_ids FILE`: the ids of the findings whose severity is not info. @param {Context} ctx @param {string} rec */
export function blockingFindingIds(ctx, rec) {
  /** @type {string[]} */ const out = [];
  for (const l of fileLines(ctx, rec)) {
    const m = /^finding: ([^|]*)\|([a-z]*)\|/.exec(l);
    if (m && m[2] !== 'info') out.push(m[1]);
  }
  return out;
}

/** The text and evidence of the not-mutated row `submit` adds to a REVIEW_TESTS record (A402); a reviewer's own row never has this evidence (`agent.sh` is reserved for the script). */
export const NOT_MUTATED_TEXT = 'NOT MUTATED: ';
export const NOT_MUTATED_EVIDENCE = 'agent.sh submit read scope.diff.not_mutated of findings.json (A402)';

/**
 * The not-mutated row of a REVIEW_TESTS record (A402): `{ id, text }` (text without the `NOT MUTATED: ` prefix), or null when the record has none. Only the row the control plane wrote
 * counts: blocking, its text starting `NOT MUTATED: ` and its evidence the script's own. @param {Context} ctx @param {string} rec
 */
export function notMutatedFinding(ctx, rec) {
  if (rec === '') return null;
  for (const l of fileLines(ctx, rec)) {
    if (!l.startsWith('finding: ')) continue;
    const p = l.slice('finding: '.length).split('|');
    if (p[1] === 'blocking' && (p[3] ?? '').startsWith(NOT_MUTATED_TEXT) && p.slice(4).join('|') === NOT_MUTATED_EVIDENCE) return { id: p[0], text: (p[3] ?? '').slice(NOT_MUTATED_TEXT.length) };
  }
  return null;
}

/** The rows `finding: id|severity|loc|text|evidence` of a record. @param {Context} ctx @param {string} rec */
export function findingRows(ctx, rec) {
  return fileLines(ctx, rec).filter((l) => l.startsWith('finding: ')).map((l) => l.slice('finding: '.length));
}

/**
 * `finding_waived ID RECORD FINDING`: a listed known issue, an accepted batch finding, or a ledger-bound waiver for exactly this record.
 * @param {Context} ctx @param {string} dir @param {string} rec @param {string} finding
 */
export function findingWaived(ctx, dir, rec, finding) {
  const gate = gateField(ctx, rec, 'gate');
  if (gate === 'SECRETS' || gate === 'SECURITY') return false;
  const id = dir.slice(dir.lastIndexOf('/') + 1);
  // A402: the user's acceptance of the not-mutated criteria never stands while SECRETS or SECURITY fails (checked here, where the waiver counts, not only when it was written)
  if (gate === 'REVIEW_TESTS' && notMutatedFinding(ctx, rec)?.id === finding && ['SECRETS', 'SECURITY'].some((g) => requiredGates(ctx, dir).includes(g) && gateStatus(ctx, dir, id, g) === 'fail')) return false;
  if (findingKnownIssue(ctx, id, rec, finding) !== null) return true; // A202 item 27: a listed, untouched, already-existing finding
  if (findingBatchAccepted(ctx, id, rec, finding)) return true; // the user accepted this listed finding for the approved batch with one answer
  if (findingStandingWaived(ctx, id, rec, finding)) return true; // A361: the user waived this pre-existing finding (same rule, file and content) once; the project carries it
  if (findingStandingMeasured(ctx, id, rec, finding)) return true; // A380: a measured visual item the user waived with standing for this check, threshold and page or kind, no worse
  const all = listNames(`${dir}/waivers`, /^[0-9]{3}-.*\.yaml$/);
  if (all.length === 0) return false;
  const rs = hashOnce(ctx, rec);
  const base = rec.slice(rec.lastIndexOf('/') + 1);
  const bound = boundNames(ctx, dir, 'waivers', 'waive$', all);
  for (const n of bound) {
    const f = `${dir}/waivers/${n}`;
    if (gateField(ctx, f, 'gate_record') === base && gateField(ctx, f, 'gate_record_sha256') === rs && gateField(ctx, f, 'finding') === finding) return true;
  }
  return carriedWaiver(ctx, dir, rec, finding, bound) !== '';
}

/**
 * A414 (issues 409 and 410): the earlier ledger-bound waiver that covers FINDING of REC because it was given for the same finding on an earlier record of the same gate: the
 * same stable key (gate, focus, file, the content of the finding's line and its place among equal lines; never the reviewer's wording or the finding id, which change between
 * rounds). The waiver's own key is computed from ITS gate record (unchanged since: the hash the waiver recorded), never read from a field an agent could edit. Several findings
 * on one line share a key: the record may carry at most as many of them as one earlier record had waived findings with that key, else none is carried (it cannot be told which one
 * is new; the safe side). SECRETS and SECURITY never reach here. '' when none. @param {Context} ctx @param {string} dir @param {string} rec @param {string} finding @param {string[]} bound
 */
export function carriedWaiver(ctx, dir, rec, finding, bound) {
  const gate = gateField(ctx, rec, 'gate');
  if (gate === 'SECRETS' || gate === 'SECURITY') return '';
  if (gate === 'VERIFY') { const v = visualEntryWaiver(ctx, dir, rec, finding, bound); if (v !== '') return v; }
  const ck = findingWaiverKey(ctx, rec, finding);
  if (ck === '') return '';
  return waiverByKey(ctx, dir, gate, ck, blockingFindingIds(ctx, rec).filter((x) => findingWaiverKey(ctx, rec, x) === ck).length, bound);
}

/**
 * The bound waiver of GATE whose waived finding has the key CK (A414), when a record carries HERE blocking findings with that key and an earlier waived record had at least as many; '' else.
 * @param {Context} ctx @param {string} dir @param {string} gate @param {string} ck @param {number} here @param {string[]} bound
 */
function waiverByKey(ctx, dir, gate, ck, here, bound) {
  const same = bound.filter((n) => gateField(ctx, `${dir}/waivers/${n}`, 'gate') === gate);
  if (same.length === 0) return '';
  /** @type {Map<string, Set<string>>} */ const perRecord = new Map();
  let first = '';
  for (const n of same) {
    const f = `${dir}/waivers/${n}`;
    const wr = gateField(ctx, f, 'gate_record');
    if (!/^[0-9]{3}-[A-Z_]+\.yaml$/.test(wr)) continue;
    const wrec = `${gatesDir(dir)}/${wr}`;
    if (!isFile(wrec) || hashOnce(ctx, wrec) !== gateField(ctx, f, 'gate_record_sha256')) continue;
    const fid = gateField(ctx, f, 'finding');
    if (!blockingFindingIds(ctx, wrec).includes(fid) || findingWaiverKey(ctx, wrec, fid) !== ck) continue;
    const s = perRecord.get(wr) ?? new Set(); s.add(fid); perRecord.set(wr, s);
    if (first === '') first = n;
  }
  if (first === '') return '';
  const most = Math.max(...[...perRecord.values()].map((s) => s.size));
  return here <= most ? first : '';
}

/**
 * A433 (issue 447 AC-3): the waiver that will carry each blocking row of a result before it is recorded, so the result file prints `waived (waivers/NNN)` for a finding the user
 * already waived and never `blocking` again. The same key and the same count rule as `carriedWaiver` (the gate's own decision on the record, which this does not replace: the record
 * keeps the row blocking and `findingWaived` still decides). SECRETS and SECURITY never; the not-mutated row of A402 never (its waiver stands only while SECRETS and SECURITY pass,
 * which is decided on the record). @param {Context} ctx @param {string} dir @param {string} gate @param {string} focus @param {string} fp the content the result is for
 * @param {string[]} rows `severity|path:line|finding|evidence` @returns {string[]} per row the waiver file name, or ''
 */
export function carriedWaiversForRows(ctx, dir, gate, focus, fp, rows) {
  const none = rows.map(() => '');
  if (gate === '' || gate === 'SECRETS' || gate === 'SECURITY') return none;
  const bound = boundNames(ctx, dir, 'waivers', 'waive$', listNames(`${dir}/waivers`, /^[0-9]{3}-.*\.yaml$/));
  if (bound.length === 0) return none;
  const keys = rows.map((r) => {
    const c = r.split('|');
    return c[0] !== 'blocking' || (c[2] ?? '').startsWith(NOT_MUTATED_TEXT) ? '' : rowWaiverKey(ctx, gate, focus, fp, `-|${r}`);
  });
  return keys.map((k) => (k === '' ? '' : waiverByKey(ctx, dir, gate, k, keys.filter((x) => x === k).length, bound)));
}

/** The run-relative path a finding's location names (`.agents/runs/<ID>/` and a `:line` suffix dropped). @param {string} loc @param {string} id */
function runRelative(loc, id) {
  let p = loc.replace(/ /g, '');
  const m = /:[0-9]+(?:-[0-9]+)?$/.exec(p);
  if (m) p = p.slice(0, m.index);
  const pre = `.agents/runs/${id}/`;
  return p.startsWith(pre) ? p.slice(pre.length) : p;
}
const VISUAL_REPORT = 'reviews/visual-proof/report.json';

/**
 * A417 (issue 410 AC-3): the QA waiver that covers a VERIFY finding about the visual-proof entry (its location is reviews/visual-proof/report.json), or ''. In GH-48 the user waived
 * QA-17 (the focus_order items of the report) and was asked again for VERIFY-1 ("AC-3 MISSING: its visual-proof entry is failed") about the same report. The tie is mechanical:
 * the waived finding is a blocking row of a QA visual record (unchanged since the waiver: its recorded sha256) located at the report; that record keeps one digest per measured
 * cell (`visual_cell:`, A413) and they equal the cells of the report as it is NOW, on the same fingerprint as the VERIFY record; EVERY blocking row of that record at the report
 * was waived by the user for that record; and the VERIFY record has no more findings at the report than that record had. A record without cell digests (written before A413), a
 * re-measured or edited report, another fingerprint or another file: asked as now (Core invariant 6). SECRETS and SECURITY never reach here (Core invariant 2).
 * @param {Context} ctx @param {string} dir @param {string} rec @param {string} finding @param {string[]} bound
 */
function visualEntryWaiver(ctx, dir, rec, finding, bound) {
  const id = dir.slice(dir.lastIndexOf('/') + 1);
  const at = (/** @type {string} */ r, /** @type {string} */ f) => runRelative((findingRows(ctx, r).find((x) => x.split('|')[0] === f) ?? '').split('|')[2] ?? '', id) === VISUAL_REPORT;
  if (!blockingFindingIds(ctx, rec).includes(finding) || !at(rec, finding)) return '';
  const here = blockingFindingIds(ctx, rec).filter((x) => at(rec, x)).length;
  let report = null;
  try { report = JSON.parse(readFileSync(`${dir}/${VISUAL_REPORT}`, 'latin1')); } catch { return ''; }
  const cur = visualCellLines(report).sort();
  if (cur.length === 0) return '';
  const fp = gateField(ctx, rec, 'fingerprint');
  for (const n of bound) {
    const f = `${dir}/waivers/${n}`;
    if (gateField(ctx, f, 'gate') !== 'QA') continue;
    const wr = gateField(ctx, f, 'gate_record');
    if (!/^[0-9]{3}-QA\.yaml$/.test(wr)) continue;
    const wrec = `${gatesDir(dir)}/${wr}`;
    if (!isFile(wrec) || hashOnce(ctx, wrec) !== gateField(ctx, f, 'gate_record_sha256')) continue;
    if (gateField(ctx, wrec, 'focus') !== 'visual' || fp === '' || gateField(ctx, wrec, 'fingerprint') !== fp) continue;
    const fid = gateField(ctx, f, 'finding');
    if (!blockingFindingIds(ctx, wrec).includes(fid) || !at(wrec, fid)) continue;
    const cells = recordCellLines(ctx, wrec).sort();
    if (cells.length !== cur.length || cells.some((c, i) => c !== cur[i])) continue;
    const there = blockingFindingIds(ctx, wrec).filter((x) => at(wrec, x));
    const waived = (/** @type {string} */ x) => bound.some((m) => gateField(ctx, `${dir}/waivers/${m}`, 'gate_record') === wr && gateField(ctx, `${dir}/waivers/${m}`, 'gate_record_sha256') === hashOnce(ctx, wrec) && gateField(ctx, `${dir}/waivers/${m}`, 'finding') === x);
    if (!there.every(waived) || here > there.length) continue;
    // review: the failing entries the VERIFY finding names (its measured ids, checks and criteria) must all be entries the waived QA findings named; none named, or one more, is asked
    const textOf = (/** @type {string} */ r, /** @type {string} */ x) => (findingRows(ctx, r).find((y) => y.split('|')[0] === x) ?? '').split('|')[3] ?? '';
    const want = visualEntriesNamed(report, textOf(rec, finding));
    const have = new Set(there.flatMap((x) => [...visualEntriesNamed(report, textOf(wrec, x))]));
    if (want.size === 0 || [...want].some((e) => !have.has(e))) continue;
    return n;
  }
  return '';
}

/** @param {string} s */
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * A417 review: the failing measured items of REPORT a finding's TEXT names: an item by its id (`M-254`), every failing item of a check it names (`focus_order`), and every
 * failing item of a criterion it names (`AC-3`). Read from the text only to NARROW the carry (an entry the text does not name is never added). @param {any} report @param {string} text
 * @returns {Set<string>} the ids of the failing items
 */
function visualEntriesNamed(report, text) {
  /** @type {Set<string>} */ const out = new Set();
  const items = Array.isArray(report?.measured) ? report.measured.filter((m) => m && m.status === 'fail' && typeof m.id === 'string') : [];
  const word = (/** @type {string} */ w) => new RegExp(`(^|[^A-Za-z0-9_-])${reEsc(w)}($|[^A-Za-z0-9_])`).test(text);
  for (const m of items) {
    const crit = Array.isArray(m.criteria) ? m.criteria.filter((c) => typeof c === 'string') : [];
    if (word(m.id) || (typeof m.check === 'string' && m.check !== '' && word(m.check)) || crit.some((c) => word(c))) out.add(m.id);
  }
  return out;
}

/**
 * A414: the findings of the latest record of each required gate that an earlier waiver carries (no waiver of their own on that record), with their current text: the completion
 * report names each one, so a carried decision stays visible to the user. @param {Context} ctx @param {string} dir
 * @returns {Array<{ gate: string, id: string, text: string, waiver: string }>}
 */
export function carriedFindings(ctx, dir) {
  /** @type {Array<{ gate: string, id: string, text: string, waiver: string }>} */ const out = [];
  const bound = boundNames(ctx, dir, 'waivers', 'waive$', listNames(`${dir}/waivers`, /^[0-9]{3}-.*\.yaml$/));
  if (bound.length === 0) return out;
  for (const g of requiredGates(ctx, dir)) {
    if (g === 'SECRETS' || g === 'SECURITY') continue;
    const rec = gateLatestFile(ctx, dir, g, '-');
    if (rec === '' || !isFile(rec)) continue;
    const base = rec.slice(rec.lastIndexOf('/') + 1);
    for (const id of blockingFindingIds(ctx, rec)) {
      const own = bound.some((n) => gateField(ctx, `${dir}/waivers/${n}`, 'gate_record') === base && gateField(ctx, `${dir}/waivers/${n}`, 'finding') === id);
      if (own) continue;
      const w = carriedWaiver(ctx, dir, rec, id, bound);
      if (w === '') continue;
      const textOf = (/** @type {string} */ r, /** @type {string} */ f) => (findingRows(ctx, r).find((x) => x.split('|')[0] === f) ?? '').split('|')[3] ?? '';
      const text = textOf(rec, id);
      // the same words as the waived finding were carried before A414 too; a reworded one is named with its new text
      const was = textOf(`${gatesDir(dir)}/${gateField(ctx, `${dir}/waivers/${w}`, 'gate_record')}`, gateField(ctx, `${dir}/waivers/${w}`, 'finding'));
      if (text !== was) out.push({ gate: g, id, text, waiver: w });
    }
  }
  return out;
}

/** `git hash-object --stdin` of a text without a final newline (macOS and GNU sed keep a missing final newline missing; the key must equal the one `waive` computes). @param {string} text */
function blobId(text) {
  const body = Buffer.from(text, 'latin1');
  return createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body])).digest('hex');
}

/** `tr -cs 'a-z0-9' ' ' | sed 's/^ //;s/ $//'` over the lower-cased text. @param {string} t */
function wordsOf(t) {
  return asciiLower(t).replace(/[^a-z0-9]+/g, ' ').replace(/^ /, '').replace(/ $/, '');
}

/** `finding_key FINGERPRINT LOCATION TEXT`: the identity of an observation across revisions. @param {Context} ctx @param {string} fp @param {string} loc0 @param {string} txt */
export function findingKey(ctx, fp, loc0, txt) {
  const loc = loc0.replace(/ /g, '');
  const t = treeLine(ctx, fp, loc);
  const path0 = loc.includes(':') ? loc.slice(0, loc.lastIndexOf(':')) : loc;
  if (/[^ \t\n\v\f\r]/.test(t)) {
    const trimmed = t.replace(/^[ \t\n\v\f\r]*/, '').replace(/[ \t\n\v\f\r]*$/, '');
    return `${path0}@${blobId(trimmed).slice(0, 12)}`;
  }
  return `${path0}~${blobId(wordsOf(txt)).slice(0, 12)}`;
}

/**
 * Return a leading rule or criterion code such as `R002` or `C003` (the first of a slash-separated list),
 * a leading test-trust category, or an empty string. Outside REVIEW_TESTS a sequential id forms a
 * code with the category immediately after it. REVIEW_TESTS drops that id and skips separators and
 * at most one flat parenthesized remark before reading the category (A480).
 * @param {string} txt @param {boolean} [testReview]
 */
export function findingCode(txt, testReview = false) {
  const t = txt.replace(/^[ \t]+/, '');
  const cat = /^(over_budget|real_wait|clock_not_injected|not_measured|hollow|slow|flaky_[a-z_]+)(?![A-Za-z0-9_])/;
  const m = /^([A-Z]{1,3})([0-9]{1,4})(?![A-Za-z0-9])/.exec(t);
  if (testReview) {
    if (m && !SEQUENTIAL_ID.test(m[1])) return m[0];
    const clause = t.slice(m?.[0].length ?? 0).replace(/^[ \t:,-]*(?:\([^()\r\n]*\)[ \t:,-]*)?/, '');
    return cat.exec(clause)?.[1] ?? '';
  }
  if (m) {
    // review round 2: F, S and N ids are a review's own sequential finding numbers (they restart at F001 every review, test-trust DIFF.md), not rules: such an id is a code
    // only together with the category word right after it (`F004 over_budget`); without one there is no code
    if (!SEQUENTIAL_ID.test(m[1])) return `${m[1]}${m[2]}`;
    const c = cat.exec(t.slice(m[0].length).replace(/^[ \t:,-]+/, ''));
    return c ? `${m[1]}${m[2]} ${c[1]}` : '';
  }
  const c = cat.exec(t);
  return c ? c[1] : '';
}
/** The prefixes of sequential finding ids (not rule or criterion codes). */
const SEQUENTIAL_ID = /^[FSN]$/;

/**
 * `finding_waiver_key RECORD FINDING-ID`: the persistent identity of a finding, so that a waiver follows the finding and not the gate record; empty when
 * no order can be told (the waiver then binds the record only, the safe side). A414 (issues 409 and 410): the gate, its focus, the file, the content of the cited
 * line or of every line of a cited range (trimmed; not its number: an edit above it keeps the key), the place of that content among equal (trimmed) contents of the file,
 * and the shipped rule id and any leading code. For REVIEW_TESTS, `other` uses the finding's words.
 * Words also supply the fallback when the finding has neither a shipped rule id nor a recognizable
 * code. A finding filed as `security` or without a readable, non-blank line or range has no key.
 * @param {Context} ctx @param {string} rec @param {string} fid
 */
export function findingWaiverKey(ctx, rec, fid) {
  return ctx.once(`waiver-key:${rec}:${hashOnce(ctx, rec)}:${fid}`, () => {
    const row = findingRows(ctx, rec).find((r) => r.split('|')[0] === fid);
    if (row === undefined) return '';
    return rowWaiverKey(ctx, gateField(ctx, rec, 'gate'), gateField(ctx, rec, 'focus'), gateField(ctx, rec, 'fingerprint'), row);
  });
}

/**
 * The key of `findingWaiverKey` for a row `id|severity|loc|text|evidence` of GATE and focus FC on the content FP (A433: also for a row not yet recorded).
 * @param {Context} ctx @param {string} gate @param {string} fc @param {string} fp @param {string} row
 */
function rowWaiverKey(ctx, gate, fc, fp, row) {
  const cols = row.split('|');
  const loc = (cols[2] ?? '').replace(/ /g, '');
  if (!loc.includes(':')) return '';
  const p = loc.slice(0, loc.lastIndexOf(':'));
  const m = /^([0-9]+)(?:-([0-9]+))?$/.exec(loc.slice(loc.lastIndexOf(':') + 1));
  if (m === null || p === '') return '';
  const from = Number(m[1]); const to = m[2] === undefined ? from : Number(m[2]);
  if (!(from >= 1 && to >= from && to - from < 2000)) return '';
  const text = treeText(ctx, `${fp}:${p}`);
  if (text === null) return '';
  const lines = text.split('\n').map((l) => l.replace(/^[ \t\n\v\f\r]*/, '').replace(/[ \t\n\v\f\r]*$/, ''));
  if (to > lines.length) return '';
  const content = lines.slice(from - 1, to).join('\n');
  if (!/[^ \t\n\v\f\r]/.test(content)) return '';
  // the place among equal (trimmed) contents before it, counted on the same trimmed form the key hashes
  let ord = 0;
  for (let i = 0; i + (to - from) < from - 1; i++) if (lines.slice(i, i + (to - from) + 1).join('\n') === content) ord++;
  // A424 (issue 421 AC-5): the reviewer's rule id from the shipped list (`rule:` in the evidence) is the stable part first, narrowed by the A414 code when the finding has one
  // (`F004 over_budget` and `F004 real_wait` are both test-slow); `other` carries nothing (the words decide); `security` has no key: such a row is asked every round
  const rule = findingRuleId(cols.slice(4).join('|')).id;
  if (rule === 'security') return '';
  const testReview = gate === 'REVIEW_TESTS';
  const code = testReview && rule === 'other' ? '' : findingCode(cols[3] ?? '', testReview);
  const detail = code !== '' ? `code ${code}` : `words ${wordsOf(cols[3] ?? '')}`;
  const what = rule !== '' && rule !== 'other'
    ? `rule ${rule}${code !== '' ? ` ${detail}` : ''}`
    : detail;
  return blobId(`${gate}\t${fc === '' ? '-' : fc}\t${p}@${blobId(content).slice(0, 12)}\t${ord}\t${what}\n`);
}

/**
 * A417 (issue 410 AC-6): the key of a design line: the file, the trimmed content of the line (or of every line of a range) and its place among equal trimmed contents; no gate,
 * no wording. The plan approval's deviations question keys each design line the plan cannot meet with it, and a later finding located at that same line has the same key. ''
 * when LOC is not a readable, non-blank line or range of TEXT. @param {string} loc `path:N` or `path:N-M` @param {string | null} text the file's content
 */
export function designLineKey(loc, text) {
  const l = loc.trim();
  if (!l.includes(':') || text === null) return '';
  const p = l.slice(0, l.lastIndexOf(':'));
  const m = /^([0-9]+)(?:-([0-9]+))?$/.exec(l.slice(l.lastIndexOf(':') + 1));
  if (m === null || p === '') return '';
  const from = Number(m[1]); const to = m[2] === undefined ? from : Number(m[2]);
  if (!(from >= 1 && to >= from && to - from < 2000)) return '';
  const lines = text.split('\n').map((x) => x.replace(/^[ \t\n\v\f\r]*/, '').replace(/[ \t\n\v\f\r]*$/, ''));
  if (to > lines.length) return '';
  const content = lines.slice(from - 1, to).join('\n');
  if (!/[^ \t\n\v\f\r]/.test(content)) return '';
  let ord = 0;
  for (let i = 0; i + (to - from) < from - 1; i++) if (lines.slice(i, i + (to - from) + 1).join('\n') === content) ord++;
  return blobId(`design\t${p}@${blobId(content).slice(0, 12)}\t${ord}\n`);
}

/** A417: the design-line key of finding FID of REC: its location read in the record's own fingerprint tree (`designLineKey`); '' when it has none. @param {Context} ctx @param {string} rec @param {string} fid */
export function findingDesignKey(ctx, rec, fid) {
  const row = findingRows(ctx, rec).find((r) => r.split('|')[0] === fid);
  if (row === undefined) return '';
  const loc = (row.split('|')[2] ?? '').trim();
  if (!loc.includes(':')) return '';
  return designLineKey(loc, treeText(ctx, `${gateField(ctx, rec, 'fingerprint')}:${loc.slice(0, loc.lastIndexOf(':'))}`));
}

/** `[ -s FILE ]` @param {string} file */
function nonEmptyFile(file) { try { return statSync(file).size > 0; } catch { return false; } }

/** `fail_fully_waived ID RECORD` @param {Context} ctx @param {string} dir @param {string} rec */
export function failFullyWaived(ctx, dir, rec) {
  let any = false;
  for (const x of blockingFindingIds(ctx, rec)) { any = true; if (!findingWaived(ctx, dir, rec, x)) return false; }
  return any;
}

/** A485: return the last fully waived current failure on this patch, or an empty string. Keep records across terminal reopen.
 * @param {Context} ctx @param {string} dir @param {string} latest @param {string} patch
 */
export function unchangedFindingsWaived(ctx, dir, latest, patch) {
  if (latest === '' || gateField(ctx, latest, 'result') !== 'fail'
    || gateField(ctx, latest, 'patch_sha256') !== patch) return '';
  const records = new Map();
  for (const n of gateNames(ctx, dir)) {
    const f = gf(ctx, dir, n);
    if (gateBoundToContract(ctx, dir, f)) records.set(`${gateField(ctx, f, 'gate')}:${gateField(ctx, f, 'focus')}`, f);
  }
  let last = '';
  for (const f of records.values()) {
    if (gateField(ctx, f, 'result') !== 'fail' || gateField(ctx, f, 'patch_sha256') !== patch) continue;
    if (!failFullyWaived(ctx, dir, f)) return '';
    if (f > last) last = f;
  }
  return last;
}

// ---- the task-owned patch -------------------------------------------------------------------------------------------------------

/**
 * `task_owned_paths ID`: the changed paths the plan scope authorizes (tracked, then untracked), sorted. Sorted unique; a path whose
 * fingerprint cannot be taken (a symlink) prints its error and ends that listing, like the shell's subshell does.
 * @param {Context} ctx @param {string} dir @returns {Array<[string, string]>} path and its fingerprint
 */
export function taskOwnedPaths(ctx, dir) {
  return ctx.once(`patch:owned:${dir}`, () => {
    if (!isFile(`${dir}/PLAN.md`)) throw unsupported('PLAN.md is not readable');
    const sc = planScope(ctx, dir);
    if (!sc.ok) return [];
    const id = dir.slice(dir.lastIndexOf('/') + 1);
    /** @type {Map<string, string>} */ const got = new Map();
    for (const type of ['tracked', 'untracked']) {
      const paths = type === 'tracked' ? trackedPaths(ctx) : untrackedPaths(ctx);
      for (const changed of paths) {
        if (changed === '') continue;
        if (knownControlArtifact(ctx, id, changed)) continue;
        const prior = baselineFingerprint(ctx, type, changed, dir);
        let current;
        try { current = pathFingerprint(ctx, changed); } catch (e) {
          if (e instanceof Error && e.name === 'ProoflineError') { ctx.err(`${e.message}\n`); break; }
          throw e;
        }
        // A424 (issue 429 AC-3): at the knowledge step a knowledge document counts with the base CODE_DONE recorded while the step only added to it
        // (a document the task had not changed by then is left out, as it was then)
        const kg = knowledgeGated(ctx, dir, changed);
        if (kg !== null && !kg.owned) continue;
        if (kg !== null) current = createHash('sha256').update(kg.pre).digest('hex');
        if (prior !== '' && prior === current) continue;
        if (!authorizedPath(sc.rows, changed)) continue;
        got.set(changed, current);
      }
    }
    return sortUnique([...got.keys()]).map((p) => /** @type {[string, string]} */ ([p, got.get(p) ?? '']));
  });
}

/** `task_patch_fingerprint ID`: the digest of the task-owned paths and their fingerprints. @param {Context} ctx @param {string} dir */
export function taskPatchFingerprint(ctx, dir) {
  return ctx.once(`patch:fp:${dir}`, () => sha256(taskOwnedPaths(ctx, dir).map(([p, h]) => `${p} ${h}\n`).join('')));
}

/** `patch_manifest ID`: "path|fingerprint" lines. @param {Context} ctx @param {string} dir */
export function patchManifest(ctx, dir) { return taskOwnedPaths(ctx, dir).map(([p, h]) => `${p}|${h}`); }

/** A497: path -> hash of the task-owned patch CODE_DONE accepted: the gate manifest whose digest is `code_done_patch_sha256`; null when no gate record holds it. @param {Context} ctx @param {string} dir @returns {Map<string, string> | null} */
function passedPatch(ctx, dir) {
  const want = sectionValue(ctx, dir, 'handoff', 'code_done_patch_sha256');
  for (const n of listNames(gatesDir(dir), /\.manifest$/).reverse()) {
    const rows = textLines(fileText(ctx, `${gatesDir(dir)}/${n}`) ?? '').filter((l) => l !== '').map((l) => /** @type {[string, string]} */ ([l.slice(0, l.lastIndexOf('|')), l.slice(l.lastIndexOf('|') + 1)]));
    if (sha256(rows.map(([p, h]) => `${p} ${h}\n`).join('')) === want) return new Map(rows);
  }
  return null;
}

/** A497: the hash of the plan-scope file REL in the patch the gates passed: '' when the task had not changed it, null when no record holds that patch. @param {Context} ctx @param {string} dir @param {string} rel */
export function passedHash(ctx, dir, rel) { const m = passedPatch(ctx, dir); return m === null ? null : m.get(rel) ?? ''; }

/** A497: the plan-scope paths that are no longer as the gates passed them, while the handoff is CODE_DONE (lines the knowledge step added at the end of a document do not count, A424). @param {Context} ctx @param {string} dir @returns {string[]} */
export function movedPlanPaths(ctx, dir) {
  const want = sectionValue(ctx, dir, 'handoff', 'code_done_patch_sha256');
  if (sectionValue(ctx, dir, 'handoff', 'state') !== 'CODE_DONE' || !gatesEnforced(ctx, dir) || want === '' || want === taskPatchFingerprint(ctx, dir)) return [];
  const was = passedPatch(ctx, dir);
  const now = new Map(taskOwnedPaths(ctx, dir));
  return was === null ? ['a path of the plan scope'] : sortUnique([...was.keys(), ...now.keys()]).filter((p) => was.get(p) !== now.get(p));
}

// ---- selective repetition -------------------------------------------------------------------------------------------------------

// A456 (issue 488 C-5): the test-path rule is ONE function, testpaths.mjs (the generic globs and the per-ecosystem test_paths of the trusted definition); the copy that
// stood here is gone and the names are re-exported for the readers of this module.
export { TEST_PATH_GLOBS, testCodePath };
export const SECURITY_TEST_WORDS = 'auth|login|logout|passw|credential|secret|token|session|cookie|csrf|xss|cors|permission|privilege|role|acl|rbac|admin|oauth|jwt|saml|sanitiz|escap|inject|validat|crypt|hash|signature|signing|tls|ssl|cert|owner|tenant|forbidden|unauthori|denied|allowlist|whitelist|blocklist|ssrf|traversal|redirect|upload|rate.?limit|csp|header';

/** `plan_path_claim ID PATH`: the kind column of the plan for a path ('' when none). @param {Context} ctx @param {string} dir @param {string} p */
function planPathClaim(ctx, dir, p) {
  const lines = textLines(fileText(ctx, `${dir}/PLAN.md`) ?? '');
  /** @type {string[]} */ const claims = [];
  let inside = false; let cur = '';
  for (const l of lines) {
    if (!inside) { if (l === 'scope:') inside = true; continue; }
    if (l === '---') break;
    if (l.startsWith('  - path: ')) { cur = l.slice('  - path: '.length); continue; }
    if (l.startsWith('    kind: ')) claims.push(`${cur}|${l.slice('    kind: '.length).replace(/["' ]/g, '')}`);
  }
  const hit = claims.find((c) => c.includes(`${p}|`));
  return hit === undefined ? '' : hit.split('|')[1] ?? '';
}

/** The delta of a record's manifest and the current patch manifest: paths whose line occurs once across both. @param {Context} ctx @param {string} dir @param {string} rec @returns {string[] | null} */
function manifestDelta(ctx, dir, rec) {
  const mt = fileText(ctx, `${rec.replace(/\.yaml$/, '')}.manifest`);
  if (mt === null) return null;
  const lines = [...textLines(mt), ...patchManifest(ctx, dir)].filter((l) => l !== '');
  /** @type {Map<string, number>} */ const count = new Map();
  for (const l of lines) count.set(l, (count.get(l) ?? 0) + 1);
  const once = lines.filter((l) => count.get(l) === 1).map((l) => (l.includes('|') ? l.slice(0, l.indexOf('|')) : l));
  return sortUnique(once);
}

/** `git diff-tree -r --name-only A B` -> the set of paths, or null when git fails. @param {Context} ctx @param {string} a @param {string} b */
export function treeDiff(ctx, a, b) {
  const r = git(ctx, ['diff-tree', '-r', '--name-only', a, b]);
  return r.status === 0 ? r.out.split('\n').filter((x) => x !== '') : null;
}

/** `focus_untouched ID RECORD FOCUS MODE NOW` @param {Context} ctx @param {string} dir @param {string} rec @param {string} focus @param {string} mode @param {string} now */
function focusUntouched(ctx, dir, rec, focus, mode, now) {
  if (focus === '-' || focus === '') return false;
  if (gateField(ctx, rec, 'gate') === 'SECRETS') return false;
  if (focus === 'visual') return visualUntouched(ctx, dir, rec, mode, now);
  if (focus === 'performance' && perfTestsOnly(ctx, dir, rec, mode, now) !== null) return true;
  let pats = '';
  for (const n of riskNames(ctx)) {
    if (ctx.config().get(`risk.${n}.check`, '') !== focus) continue;
    if (ctx.config().get(`risk.${n}.content`, '') !== '') return false;
    pats += ` ${riskPaths(ctx, dir, n)}`;
  }
  if (pats.slice(1) === '' && pats.trim() === '') return false;
  const delta = manifestDelta(ctx, dir, rec);
  if (delta === null || delta.length === 0) return false;
  for (const p of delta) if (pathMatches(p, pats)) return false;
  if (mode !== 'reuse') return true;
  const tree = treeDiff(ctx, gateField(ctx, rec, 'fingerprint'), now);
  if (tree === null || tree.length === 0) return false;
  return tree.every((p) => delta.includes(p));
}

/**
 * A437 (issue 449): the paths a measured performance record (a pass) stands over, or null. With no benchmark command in the project (probePerformance finds none) a re-dispatch can only
 * measure what the record measured or end UNSUPPORTED, so the record stands when every path that changed since it (the manifest delta: another content hash, added or removed) is test
 * code (`strictTestPath`) or a run file: every product path is byte-identical to the one measured. Any other changed path, a benchmark command, a content pattern of the focus, a record
 * without a manifest or (reuse mode) a tree change the manifest does not explain runs it again (Core invariant 6). @param {Context} ctx @param {string} dir @param {string} rec
 * @param {string} mode @param {string} now @returns {string[] | null}
 */
function perfTestsOnly(ctx, dir, rec, mode, now) {
  if (gateField(ctx, rec, 'result') !== 'pass') return null;
  const cfg = ctx.config();
  let pats = '';
  for (const n of riskNames(ctx)) {
    if (cfg.get(`risk.${n}.check`, '') !== 'performance') continue;
    if (cfg.get(`risk.${n}.content`, '') !== '') return null;
    pats += ` ${riskPaths(ctx, dir, n)}`;
  }
  const delta = manifestDelta(ctx, dir, rec);
  if (delta === null || delta.length === 0) return null;
  if (!delta.every((p) => p.startsWith('.agents/') || strictTestPath(ctx, p))) return null;
  // a changed path the project names as a performance path (a benchmark or load test under tests/) is measured again, whatever its kind
  if (pats.trim() !== '' && delta.some((p) => pathMatches(p, pats))) return null;
  if (probePerformance(ctx) !== '') return null;
  if (mode === 'reuse') {
    const tree = treeDiff(ctx, gateField(ctx, rec, 'fingerprint'), now);
    if (tree === null || tree.length === 0 || !tree.every((p) => delta.includes(p))) return null;
  }
  return delta.filter((p) => !p.startsWith('.agents/'));
}

/**
 * A437 (issue 449): one line per required gate whose performance focus stands on an earlier measurement over a tests-only change (perfTestsOnly): the record, its fingerprint and the
 * changed test paths. @param {Context} ctx @param {string} dir @param {string} id @param {string} mode @param {string} now @returns {string[]}
 */
export function perfMeasurementCarried(ctx, dir, id, mode, now) {
  /** @type {string[]} */ const out = [];
  const key = mode === 'patch' ? 'patch_sha256' : 'fingerprint';
  for (const g of requiredGates(ctx, dir)) {
    if (!riskGateFocuses(ctx, dir, g).includes('performance')) continue;
    const rec = gateLatestFile(ctx, dir, g, 'performance');
    // the same record gateFocusStatus judges: a record that is no valid gate file is stale there, so it never "stands" here
    if (rec === '' || !validGateFile(ctx, dir, id, rec) || gateField(ctx, rec, key) === now) continue;
    const tests = perfTestsOnly(ctx, dir, rec, mode, now);
    if (tests === null) continue;
    out.push(`${g}:performance: the earlier measurement ${rec.slice(rec.lastIndexOf('/') + 1)} (fingerprint ${gateField(ctx, rec, 'fingerprint').slice(0, 12)}) stands: only tests changed since (${tests.join(' ')}); not measured again`);
  }
  return out;
}

/**
 * A340: the `visual` focus of a QA record stays carried over a fix round only when every changed path is provably not UI; in doubt the gate runs again (Core invariant 6). A path is ignored when it is
 * test code (`strictTestPath`) or a run file. Every other path makes the pass stale when it is under a design-surface path, under a `global.ui_dirs` directory (any file type, a document too), a UI file
 * by the very predicate of the signal (`uiPathHit`), a `visual` signal glob, a UI-driving file (`global.ui_config`) or, a dependency manifest or lock file (decided before the document skip, both modes). Outside those, a document
 * (`md rst adoc txt`; `.mdx` is JSX) passes, and so does any other file when the project maps surfaces (a backend file outside every surface); without surfaces any other file makes it stale. Missing
 * or empty ecosystem UI data makes it stale. @param {Context} ctx @param {string} dir @param {string} rec @param {string} mode @param {string} now
 */
function visualUntouched(ctx, dir, rec, mode, now) {
  const delta = manifestDelta(ctx, dir, rec);
  if (delta === null || delta.length === 0) return false;
  const eco = ecosystemSets(ctx);
  if (!eco.loaded || eco.ui === '' || eco.uiAmbiguous === '' || eco.uiDirs === '' || eco.uiConfig === '') return false;
  const cfg = ctx.config();
  const surf = designSurfacePaths(ctx);
  let sig = '';
  for (const n of riskNames(ctx)) if (cfg.get(`risk.${n}.check`, '') === 'visual') sig += ` ${riskPaths(ctx, dir, n)}`;
  for (const p of delta) {
    if (p.startsWith('.agents/') || strictTestPath(ctx, p)) continue;
    const l = asciiLower(p);
    if ((surf !== '' && pathMatches(l, asciiLower(surf))) || pathMatches(l, eco.uiDirs) || pathMatches(p, sig) || pathMatches(l, sig) || uiPathHit(ctx, p) !== null || pathMatches(l, eco.uiConfig)) return false;
    if (pathMatches(l, asciiLower(eco.dependency))) return false;   // a manifest or lock file (requirements.txt is one) is decided before the document skip
    if (pathMatches(l, '*.md *.rst *.adoc *.txt')) continue;
    if (surf === '') return false;
  }
  if (mode !== 'reuse') return true;
  const tree = treeDiff(ctx, gateField(ctx, rec, 'fingerprint'), now);
  if (tree === null || tree.length === 0) return false;
  return tree.every((p) => delta.includes(p));
}

/** `gate_inputs_unchanged ID RECORD GATE MODE NOW` (A200 item 5). @param {Context} ctx @param {string} dir @param {string} rec @param {string} gate @param {string} mode @param {string} now */
function gateInputsUnchanged(ctx, dir, rec, gate, mode, now) {
  if (mode === 'strict') return false;
  if (!['REVIEW_PLAN', 'REVIEW_RULES', 'REVIEW_DATA', 'SECURITY'].includes(gate)) return false;
  if (gateField(ctx, rec, 'result') !== 'pass') return false;
  const delta = manifestDelta(ctx, dir, rec);
  if (delta === null) return false;
  // A353: the gate keeps its pass when the files IT reads are byte-identical (a set the control plane derives from both manifests), not only when every changed path is a test
  if (!readSetUnchanged(ctx, dir, rec, gate)) return false;
  if (delta.length === 0) return mode === 'patch';   // the patch is byte-identical: nothing changed that a diff could show (the whole-tree modes still need a changed path to explain a different tree)
  const recFp = gateField(ctx, rec, 'fingerprint');
  let cur = now;
  if (mode === 'reuse') {
    const tree = treeDiff(ctx, recFp, cur);
    if (tree === null || tree.length === 0) return false;
    if (!tree.every((p) => delta.includes(p))) return false;
  }
  if (gate !== 'SECURITY') return true;
  if (mode !== 'reuse') cur = gateFingerprint(ctx);
  if (!objectExists(ctx, `${recFp}^{tree}`) || !objectExists(ctx, `${cur}^{tree}`)) return false;
  const words = new RegExp(SECURITY_TEST_WORDS, 'i');
  if (delta.some((p) => words.test(p))) return false;
  const d = git(ctx, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U0', recFp, cur, '--', ...delta]);
  if (d.status !== 0 || d.out === '') return false;
  if (d.out.split('\n').some((l) => /^[+-][^+-]/.test(l) && words.test(l))) return false;
  return true;
}

/** `gate_amend_carry ID GATE MODE NOW` (BEFORE: the seq of the amend REOPEN to carry over, the last one by default) @param {Context} ctx @param {string} dir @param {string} id @param {string} gate @param {string} mode @param {string} now @param {number} [before] */
function gateAmendCarry(ctx, dir, id, gate, mode, now, before = 0) {
  const re = before > 0 ? before : lastReopenSeq(ctx, dir);
  if (!(re > 0)) return '';
  if (!['REVIEW_PLAN', 'REVIEW_RULES', 'REVIEW_DATA', 'SECURITY'].includes(gate)) return '';
  const fc = gateFocus(gate);
  // A434: a gate focus an artifact-only amend named runs again; its old record is never carried over that amend by this rule either
  const ar = amendReopens(ctx, dir).pop();
  if (ar !== undefined && gateField(ctx, ar, 'artifact_only') === 'yes' && amendRedo(ctx, ar).includes(`${gate}:${fc}`)) return '';
  let last = '';
  for (const n of gateNames(ctx, dir)) {
    const f = gf(ctx, dir, n);
    if (gateField(ctx, f, 'gate') === gate && Number(gateField(ctx, f, 'seq')) < re && gateField(ctx, f, 'focus') === fc) last = f;
  }
  if (last === '') return '';
  return validGateFile(ctx, dir, id, last) && gateInputsUnchanged(ctx, dir, last, gate, mode, now) ? last : '';
}

/** The amend REOPEN records (not the terminal reopens), in seq order. @param {Context} ctx @param {string} dir @returns {string[]} */
export function amendReopens(ctx, dir) {
  return gateNames(ctx, dir).filter((n) => n.endsWith('-REOPEN.yaml')).map((n) => gf(ctx, dir, n)).filter((f) => gateField(ctx, f, 'reopened_from') === '');
}

/** The `GATE:FOCUS` entries an artifact-only amend runs again (A434). @param {Context} ctx @param {string} rec */
export function amendRedo(ctx, rec) { return gateField(ctx, rec, 'redo').split(',').filter((x) => x !== ''); }

/**
 * A434 (issue 446 AC-3): after an artifact-only amend (`artifact_only: "yes"` in the REOPEN record: its fix_scope names only run artifacts that are gate artifacts), the gates it does not
 * name keep the record that was current when the run was reopened: the latest record of that gate and focus before the REOPEN, or the one an earlier artifact-only amend carried.
 * Only while the task-owned patch is byte-identical to the one each of those REOPEN records holds (a product change, a test change included, ends every carry, so every gate runs again);
 * never for SECRETS (it runs again after every amend) and never for a gate and focus the amend named. The record found is still judged by `gateFocusStatus` (validity, fingerprint).
 * @param {Context} ctx @param {string} dir @param {string} id @param {string} gate @param {string} focus '-' for the gate's own focus
 */
export function artifactAmendCarry(ctx, dir, id, gate, focus) {
  if (gate === 'SECRETS') return '';
  const reopens = amendReopens(ctx, dir);
  if (reopens.length === 0 || gateField(ctx, reopens[reopens.length - 1], 'artifact_only') !== 'yes') return '';
  const fc = focus === '-' ? gateFocus(gate) : focus;
  const patch = taskPatchFingerprint(ctx, dir);
  for (let k = reopens.length - 1; k >= 0; k--) {
    const r = reopens[k];
    if (gateField(ctx, r, 'artifact_only') !== 'yes' || gateField(ctx, r, 'patch_sha256') !== patch) return '';
    if (amendRedo(ctx, r).includes(`${gate}:${fc}`)) return '';
    const lo = k > 0 ? Number(gateField(ctx, reopens[k - 1], 'seq')) : 0; const hi = Number(gateField(ctx, r, 'seq'));
    let last = '';
    for (const n of gateNames(ctx, dir)) {
      const f = gf(ctx, dir, n); const s = Number(gateField(ctx, f, 'seq'));
      if (gateField(ctx, f, 'gate') === gate && s > lo && s < hi && gateField(ctx, f, 'focus') === fc) last = f;
    }
    if (last !== '') return last;
    // the amend before this one was an ordinary one: the record current then was the one the read-set rule carried over it (A200), judged on the patch as DONE judged it
    if (k > 0 && gateField(ctx, reopens[k - 1], 'artifact_only') !== 'yes') return focus === '-' ? gateAmendCarry(ctx, dir, id, gate, 'patch', patch, lo) : '';
  }
  return '';
}

/**
 * The record that decides a gate focus now, in the order `gateFocusStatus` takes them: the latest one since the last amend, else the one an artifact-only amend carries, else the one
 * the read-set rule carries over an amend (A200, judged on the task-owned patch as DONE judges it) (A434). @param {Context} ctx @param {string} dir @param {string} id @param {string} gate @param {string} focus
 */
export function currentGateRecord(ctx, dir, id, gate, focus) {
  const last = gateLatestFile(ctx, dir, gate, focus);
  if (last !== '') return last;
  const art = artifactAmendCarry(ctx, dir, id, gate, focus);
  if (art !== '' || focus !== '-') return art;
  return gateAmendCarry(ctx, dir, id, gate, 'patch', taskPatchFingerprint(ctx, dir));
}

/** The pattern of the snapshots `submit` made of a run file (`reports/snapshots/<sha12>-<role>-<path with _>`). @param {string} rel run-relative */
export const snapshotsOf = (rel) => new RegExp(`^reports/snapshots/[0-9a-f]{12}-[a-z_]+-${rel.replace(/\//g, '_').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');

/** A run-relative path as the run folder spells it: the `.agents/runs/<ID>/` prefix and a leading `./` dropped, `//` and `/./` folded (`canonRel`). @param {string} p @param {string} id */
export function runRelPath(p, id) {
  let q = p.startsWith(`.agents/runs/${id}/`) ? p.slice(`.agents/runs/${id}/`.length) : p;
  if (q.startsWith('./')) q = q.slice(2);
  return canonRel(q);
}

/**
 * The files the `EVIDENCE:` lines of a result cite, read exactly as `record` reads them when it checks each one (record.mjs: any white space after the colon, `path sha` or
 * `path@sha`, several cites on a line) and normalized by `runRelPath` (review round 2 of A451: the raw token is never compared). @param {string} raw the result text @param {string} id
 * @returns {string[]}
 */
export function evidenceCites(raw, id) {
  /** @type {string[]} */ const out = [];
  for (const line of raw.split('\n')) {
    if (!/^EVIDENCE:/.test(line)) continue;
    for (const el of line.replace(new RegExp(`^EVIDENCE:${WS}*`), '').replace(/ /g, '@').split(/[ \t\n]+/).filter((x) => x !== '')) {
      const at = el.lastIndexOf('@');
      out.push(runRelPath(at < 0 ? el : el.slice(0, at), id));
    }
  }
  return out;
}

/** The identity of a file on its volume (device and file number), null when it cannot be read. @param {string} f */
function fileIdentity(f) { try { const st = statSync(f, { bigint: true }); return st.isFile() ? `${st.dev}:${st.ino}` : null; } catch { return null; } }

/**
 * Whether a path a gate record binds (its artifact, its unsupported evidence, a file its result cites; normalized by `runRelPath`) is the run file REL or a submitted version of it.
 * THE comparison of A451, used by the amend and by the DONE scan (review round 2). A match by spelling (ASCII letter case ignored) or by the snapshot name pattern binds; so does file
 * identity: the bound path and REL, or one of REL's submitted versions, are the same file on disk, however the path is spelled (a volume that folds letter case or other characters, a
 * link). Fail closed: a bound path that names no readable file binds every run file, so its gate runs again. @param {string} dir the run folder @param {string} bound @param {string} rel
 */
export function bindsRunFile(dir, bound, rel) {
  if (bound === '') return false;
  const snap = snapshotsOf(rel);
  // ASCII letters only (the core never maps a whole byte string with the locale's case tables): a difference in any other letter is left to the file identity below
  if (asciiLower(bound) === asciiLower(rel) || snap.test(bound)) return true;
  const idb = fileIdentity(`${dir}/${bound}`);
  if (idb === null) return true;
  let names = []; try { names = readdirSync(`${dir}/reports/snapshots`); } catch { /* none */ }
  return [rel, ...names.map((n) => `reports/snapshots/${n}`).filter((n) => snap.test(n))].some((c) => fileIdentity(`${dir}/${c}`) === idb);
}

/**
 * A451 (issue 487): what the record that decides each required gate focus now binds by hash: its `artifact`, its `unsupported_evidence` and every file an `EVIDENCE:` line of the
 * result file it hashes (`result_file`) cites, each normalized (`runRelPath`, `evidenceCites`). A run file one of them names (`bindingHolds`) is evidence a gate relied on: it changes
 * only when that gate focus runs again (the artifact-only amend, A434).
 * @param {Context} ctx @param {string} dir @param {string} id @returns {Array<{ key: string, rec: string, artifact: string, cited: string[] }>}
 */
export function currentBindings(ctx, dir, id) {
  /** @type {Array<{ key: string, rec: string, artifact: string, cited: string[] }>} */ const out = [];
  if (!gatesEnforced(ctx, dir)) return out;
  for (const g of requiredGates(ctx, dir)) {
    for (const fc of ['-', ...riskGateFocuses(ctx, dir, g)]) {
      const rec = currentGateRecord(ctx, dir, id, g, fc);
      // A467: a record whose result file changed or is missing is not current: it binds nothing and its gate focus runs again (gateFocusStatus judges it stale)
      if (rec === '' || resultFileDisqualifies(ctx, dir, rec)) continue;
      /** @type {string[]} */ const cited = [];
      const ue = gateField(ctx, rec, 'unsupported_evidence').replace(/@[^@]*$/, '');
      if (ue !== '') cited.push(runRelPath(ue, id));
      const rf = gateField(ctx, rec, 'result_file');
      if (rf !== '') cited.push(...evidenceCites(fileText(ctx, `${dir}/${rf}`) ?? '', id));
      out.push({ key: `${g}:${fc === '-' ? gateFocus(g) : fc}`, rec, artifact: gateField(ctx, rec, 'artifact'), cited: [...new Set(cited)] });
    }
  }
  return out;
}

/** Whether a current binding (an entry of `currentBindings`) holds the run file REL: by its artifact or by a file it cites (`bindsRunFile`). @param {string} dir @param {{ artifact: string, cited: string[] }} b @param {string} rel */
export const bindingHolds = (dir, b, rel) => bindsRunFile(dir, b.artifact, rel) || b.cited.some((c) => bindsRunFile(dir, c, rel));

/**
 * A434 (issue 446 AC-4): the status a gate focus had before the last amend, for a run that ended (FAILED, BLOCKED) with that focus missing: the latest record of it before the amend's
 * REOPEN, when that record is still valid for the frozen contract (its artifact and manifest intact). History only: no gate is satisfied by it. '' when there is none.
 * @param {Context} ctx @param {string} dir @param {string} id @param {string} gate @param {string} focus
 */
export function statusBeforeAmend(ctx, dir, id, gate, focus) {
  const reopens = amendReopens(ctx, dir);
  if (reopens.length === 0) return '';
  const r = reopens[reopens.length - 1];
  const re = Number(gateField(ctx, r, 'seq'));
  const fc = focus === '-' ? gateFocus(gate) : focus;
  let last = '';
  for (const n of gateNames(ctx, dir)) {
    const f = gf(ctx, dir, n);
    if (gateField(ctx, f, 'gate') === gate && Number(gateField(ctx, f, 'seq')) < re && gateField(ctx, f, 'focus') === fc) last = f;
  }
  if (last === '' || !validGateFile(ctx, dir, id, last)) return '';
  const res = gateField(ctx, last, 'result');
  const s = res === 'fail' ? (failFullyWaived(ctx, dir, last) ? 'waived' : 'fail') : res;
  const name = r.slice(r.lastIndexOf('/') + 1, r.lastIndexOf('/') + 4);
  return `${s} (before amend ${name})`;
}

/**
 * A419 item 1: an UNSUPPORTED record of a risk focus is carried over a later round like a pass, so `next` does not dispatch the same focus again only to learn that the tool is still
 * missing. Such a record is always a missing tool, parser or file: an INCONCLUSIVE measurement and `risk.unsupported: block` make the record a FAIL (record.mjs), and those are never
 * carried. It stays reported (UNSUPPORTED, unproven, in the completion report). Only the visual and performance focuses are carried (their capability has a probe, the one `record`
 * uses to refuse an UNSUPPORTED); contract, migration and the others always run again. The focus runs again when its capability appears, when `risk.unsupported` is `block` now,
 * when a risk of the focus has a `content` pattern, when a path the round changed matches the focus's paths or is a diff signal of it, when the record has no manifest, or when it
 * holds a blocking or INCONCLUSIVE row (in doubt it runs, Core invariant 6). Never for SECRETS or SECURITY (Core invariant 2).
 * @param {Context} ctx @param {string} dir @param {string} rec @param {string} gate @param {string} focus
 */
function unsupportedCarried(ctx, dir, rec, gate, focus) {
  // review round 1: only a focus whose missing capability the control plane can probe again (visual: a browser, performance: a benchmark setup); every other focus runs again
  const probe = UNSUPPORTED_PROBES[focus];
  if (probe === undefined || gate === 'SECRETS' || gate === 'SECURITY') return false;
  if (gateField(ctx, rec, 'result') !== 'unsupported') return false;
  const cfg = ctx.config();
  if (cfg.get('risk.unsupported', 'report') === 'block') return false;   // re-read at carry time: `block` makes an UNSUPPORTED blocking, never carried
  if (fileLines(ctx, rec).some((l) => /^finding: [^|]*\|blocking\|/.test(l) || /INCONCLUSIVE/.test(l))) return false;
  if (probe(ctx) !== '') return false;
  // the same read-set rule as the pass carry (focusUntouched): a content signal of the focus is never carried; a changed path under the focus's paths runs it again
  let pats = '';
  for (const n of riskNames(ctx)) {
    if (cfg.get(`risk.${n}.check`, '') !== focus) continue;
    if (cfg.get(`risk.${n}.content`, '') !== '') return false;
    pats += ` ${riskPaths(ctx, dir, n)}`;
  }
  const delta = manifestDelta(ctx, dir, rec);
  if (delta === null) return false;
  if (pats.trim() !== '' && delta.some((p) => pathMatches(p, pats))) return false;
  const sig = new Set(riskSignals(ctx, dir).filter((s) => s.source === 'diff' && cfg.get(`risk.${s.name}.check`, '') === focus).map((s) => s.path));
  return !delta.some((p) => sig.has(p));
}

/** A419 review round 1: the focuses whose missing capability has a probe (A102); an UNSUPPORTED of any other focus is not carried. @type {Record<string, (ctx: Context) => string>} */
const UNSUPPORTED_PROBES = { visual: probeVisual, performance: probePerformance };

/** `status_rank` @param {string} s */
export function statusRank(s) { return s === 'pass' || s === 'unsupported' ? 0 : s === 'waived' ? 1 : s === 'pass_low' ? 2 : s === 'missing' ? 3 : s === 'stale' ? 4 : 5; }

/**
 * `gate_focus_status ID GATE FOCUS MODE NOW`: the latest record of that gate and focus ('-' = the gate's own).
 * @param {Context} ctx @param {string} dir @param {string} id @param {string} gate @param {string} focus @param {string} mode0 @param {string} now0
 */
export function gateFocusStatus(ctx, dir, id, gate, focus, mode0, now0, ignoreResultFile = false) {
  let mode = mode0; let now = now0;
  let last = gateLatestFile(ctx, dir, gate, focus);
  if (last === '') {
    // A434: a record an artifact-only amend carries is judged as the CODE_DONE handoff judged it before the amend: on the task-owned patch (the completion report published into the
    // tree since then is no input of a gate); the carry itself holds only while that patch is unchanged
    last = artifactAmendCarry(ctx, dir, id, gate, focus);
    if (last !== '') { mode = 'patch'; now = taskPatchFingerprint(ctx, dir); }
  }
  const key = mode === 'patch' ? 'patch_sha256' : 'fingerprint';
  if (last === '' && focus === '-' && mode !== 'strict') last = gateAmendCarry(ctx, dir, id, gate, mode, now);
  if (last === '') return 'missing';
  if (!validGateFile(ctx, dir, id, last, ignoreResultFile)) return 'stale';
  if (gateField(ctx, last, key) !== now) {
    const carried = mode !== 'strict' && ((gateField(ctx, last, 'result') === 'pass'
      && (focusUntouched(ctx, dir, last, focus, mode, now) || (focus === '-' && gateInputsUnchanged(ctx, dir, last, gate, mode, now))))
      || unsupportedCarried(ctx, dir, last, gate, focus));
    if (!carried) return 'stale';
  }
  switch (gateField(ctx, last, 'result')) {
    case 'pass': return 'pass';
    case 'pass_low': return 'pass_low';
    case 'unsupported': return 'unsupported';
    case 'fail':
      // A467: a fully waived FAIL counts toward passing, so its result file must hold; a blocking FAIL is judged as without the check
      if (failFullyWaived(ctx, dir, last)) return !ignoreResultFile && resultFileProblem(ctx, dir, last) !== '' ? 'stale' : 'waived';
      if (Number(gateField(ctx, last, 'seq')) <= lastReopenSeq(ctx, dir, 'terminal')) return 'stale';
      // A325: an evidence-only repair of exactly this finding, followed by a handoff IMPLEMENTED, makes the gate run again on the same content (the reviewer judges the new evidence; the repair is no pass)
      if (evidenceRepairSupersedes(ctx, dir, last)) return 'stale';
      return 'fail';
    default: return 'stale';
  }
}

/** The fingerprint a mode compares with. @param {Context} ctx @param {string} dir @param {string} mode */
export function nowFor(ctx, dir, mode) { return mode === 'patch' ? taskPatchFingerprint(ctx, dir) : gateFingerprint(ctx); }

/** `gate_status ID GATE [MODE] [NOW]`: the worst status over the gate's own focus and every risk focus it carries. @param {Context} ctx @param {string} dir @param {string} id @param {string} gate @param {string} [mode] @param {string} [now] */
export function gateStatus(ctx, dir, id, gate, mode = 'strict', now = '', ignoreResultFile = false) {
  const n = now !== '' ? now : nowFor(ctx, dir, mode);
  let worst = 'pass';
  for (const fc of ['-', ...riskGateFocuses(ctx, dir, gate)]) {
    const s = gateFocusStatus(ctx, dir, id, gate, fc, mode, n, ignoreResultFile);
    if (statusRank(s) > statusRank(worst)) worst = s;
  }
  return worst;
}

/** `gate_unsupported_focuses`: comma list. @param {Context} ctx @param {string} dir @param {string} id @param {string} gate @param {string} mode @param {string} now */
export function gateUnsupportedFocuses(ctx, dir, id, gate, mode, now) {
  return riskGateFocuses(ctx, dir, gate).filter((f) => gateFocusStatus(ctx, dir, id, gate, f, mode, now) === 'unsupported').join(',');
}

/** `unsupported_label SEVERITY` @param {string} v */
export function unsupportedLabel(v) { return v === 'info' ? 'UNSUPPORTED (unproven, reported)' : 'UNSUPPORTED (blocking: a waiver or a measurement is needed)'; }

/** `gate_satisfied` @param {string} s */
export function gateSatisfied(s) { return s === 'pass' || s === 'waived' || s === 'unsupported'; }

// ---- required gates and dependencies --------------------------------------------------------------------------------------------

/** `required_gates ID [TIER]` @param {Context} ctx @param {string} dir @param {string} [tier] @returns {string[]} */
export function requiredGates(ctx, dir, tier) {
  if (!(pipelineDeclared(ctx, dir) && pipelineClassValid(pipelineClass(ctx, dir)))) return [];
  const t = tier ?? tierEffective(ctx, dir);
  const out = ['SECRETS'];
  if (t === 'small') out.push('REVIEW_SMALL');
  else if (t === 'full') {
    out.push('REVIEW_PLAN', 'REVIEW_RULES', 'REVIEW_TESTS');
    const plan = fileText(ctx, `${dir}/PLAN.md`);
    if ((plan !== null && planSectionPresent(plan, 'Data')) || riskGateFocuses(ctx, dir, 'REVIEW_DATA').length > 0) out.push('REVIEW_DATA');
    out.push('SECURITY');
  }
  if (pipelineNeeds(ctx, dir, 'qa') === 'yes') out.push('QA');
  out.push('VERIFY');
  return out;
}

/** `gate_deps ID GATE`: "GATE:focus" that must be satisfied before GATE runs. @param {Context} ctx @param {string} dir @param {string} gate @returns {string[]} */
export function gateDeps(ctx, dir, gate) {
  if (gate !== 'VERIFY') return [];
  if (!requiredGates(ctx, dir).includes('QA')) return [];
  return riskGateFocuses(ctx, dir, 'QA').includes('visual') ? ['QA:visual'] : [];
}

// ---- fix rounds -----------------------------------------------------------------------------------------------------------------

/**
 * A file of a fingerprint tree (`<tree>:<path>`), read once per invocation (A414: the stable waiver key reads the records of every earlier waiver; a tree id names
 * immutable content, so the cache cannot go stale). @param {Context} ctx @param {string} spec @returns {string | null}
 */
function treeText(ctx, spec) {
  if (!/^[0-9a-f]{7,64}:/.test(spec)) return catFile(ctx, spec);
  return ctx.once(`tree-text:${spec}`, () => catFile(ctx, spec));
}

/** `tree_line FINGERPRINT PATH:LINE`: the text of that line in that tree ('' when unknown). @param {Context} ctx @param {string} fp @param {string} loc */
function treeLine(ctx, fp, loc) {
  const colon = loc.lastIndexOf(':');
  const p = colon < 0 ? loc : loc.slice(0, colon);
  let n = colon < 0 ? loc : loc.slice(colon + 1);
  n = n.replace(/-[^]*$/, '');
  if (!/^[0-9]+$/.test(n) || Number(n) <= 0 || p === loc) return '';
  const text = treeText(ctx, `${fp}:${p}`);
  if (text === null) return '';
  const lines = text.split('\n');
  return lines[Number(n) - 1] ?? '';
}

/** `tree_line_before OLD NEW PATH:LINE`: the line number in OLD of an unchanged line of NEW; null when the diff touches it. @param {Context} ctx @param {string} oldTree @param {string} newTree @param {string} loc */
function treeLineBefore(ctx, oldTree, newTree, loc) {
  const colon = loc.lastIndexOf(':');
  const p = colon < 0 ? loc : loc.slice(0, colon);
  const n0 = (colon < 0 ? loc : loc.slice(colon + 1)).replace(/-[^]*$/, '');
  if (!/^[0-9]+$/.test(n0) || p === loc || !(Number(n0) > 0)) return null;
  if (!objectExists(ctx, `${oldTree}:${p}`)) return null;
  const n = Number(n0);
  const d = git(ctx, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U0', oldTree, newTree, '--', p]);
  let off = 0; let bad = false;
  for (const l of d.out.split('\n')) {
    if (!l.startsWith('@@ ')) continue;
    const h = l.replace(/^@@ -/, '').split(' ');
    const o = h[0] ?? ''; let c = h[1] ?? ''; c = c.replace(/^\+/, '');
    let ob = 1; if (o.includes(',')) ob = Number(o.split(',')[1]);
    let cs = Number(c); let cd = 1; if (c.includes(',')) { const y = c.split(','); cs = Number(y[0]); cd = Number(y[1]); }
    if (cd > 0 && n >= cs && n <= cs + cd - 1) bad = true;
    if ((cd > 0 && cs + cd - 1 < n) || (cd === 0 && cs < n)) off += ob - cd;
  }
  return bad ? null : n + off;
}

/** The locations a record cites with a non-info severity (the awk of gate_carryover_free). @param {Context} ctx @param {string} rec */
function citedLocs(ctx, rec) {
  /** @type {string[]} */ const out = [];
  for (const l of fileLines(ctx, rec)) {
    if (!l.startsWith('finding: ')) continue;
    const f = l.split('|');
    if (f[1] === 'info') continue;
    const loc = (f[2] ?? '').replace(/ /g, '');
    out.push(loc === '' ? '-' : loc);
  }
  return out;
}

/** `gate_prev_record ID RECORD`: the latest earlier record of the same gate and focus on another revision (after the last reopen). @param {Context} ctx @param {string} dir @param {string} rec */
function gatePrevRecord(ctx, dir, rec) {
  const seq = Number(gateField(ctx, rec, 'seq'));
  const g = gateField(ctx, rec, 'gate'); const fc = gateField(ctx, rec, 'focus'); const fp = gateField(ctx, rec, 'fingerprint');
  const ro = lastReopenSeq(ctx, dir, 'any');
  let best = ''; let bs = 0;
  for (const n of gateNames(ctx, dir)) {
    const f = gf(ctx, dir, n);
    if (gateField(ctx, f, 'gate') !== g || gateField(ctx, f, 'focus') !== fc) continue;
    const s = Number(gateField(ctx, f, 'seq'));
    if (!(s < seq && s > ro && s > bs)) continue;
    if (gateField(ctx, f, 'fingerprint') === fp) continue;
    best = f; bs = s;
  }
  return best;
}

/** `gate_carryover_free ID RECORD` (A171): the record only carries over examples of an earlier revision. @param {Context} ctx @param {string} dir @param {string} rec */
function gateCarryoverFree(ctx, dir, rec) {
  if (!gateField(ctx, rec, 'gate').startsWith('REVIEW_')) return false;
  const prev = gatePrevRecord(ctx, dir, rec);
  if (prev === '') return false;
  const fp = gateField(ctx, rec, 'fingerprint'); const pfp = gateField(ctx, prev, 'fingerprint');
  const seq = Number(gateField(ctx, rec, 'seq')); const g = gateField(ctx, rec, 'gate'); const fc = gateField(ctx, rec, 'focus');
  const ro = lastReopenSeq(ctx, dir, 'any');
  /** @type {Set<string>} */ const cited = new Set();
  for (const n of gateNames(ctx, dir)) {
    const f = gf(ctx, dir, n);
    if (gateField(ctx, f, 'gate') !== g || gateField(ctx, f, 'focus') !== fc) continue;
    const s = Number(gateField(ctx, f, 'seq'));
    if (!(s < seq && s > ro)) continue;
    const efp = gateField(ctx, f, 'fingerprint');
    for (const loc of citedLocs(ctx, f)) cited.add(`${loc.replace(/:[^:]*$/, '')}\t${treeLine(ctx, efp, loc)}`);
  }
  let rows = 0;
  for (const loc of citedLocs(ctx, rec)) {
    rows++;
    const txt = treeLine(ctx, fp, loc);
    if (!/[^ \t\n\v\f\r]/.test(txt)) return false;
    const old = treeLineBefore(ctx, pfp, fp, loc);
    if (old === null) return false;
    const base = loc.replace(/:[^:]*$/, '');
    if (treeLine(ctx, pfp, `${base}:${old}`) !== txt) return false;
    if (cited.has(`${base}\t${txt}`)) return false;
  }
  return rows > 0;
}

/**
 * B4 (A353): the failing records a terminal `reopen` voided (their status is `stale` so that every gate can run again) which still describe the CURRENT content: the latest record of a required gate and focus is a valid, unwaived
 * FAIL written before the last reopen, for the very fingerprint now. They are the recorded findings a reopened run opens its fix round from, without a gate being dispatched only to say the content is unchanged.
 * A finding of another content is not listed (fail safe: that gate runs again). @param {Context} ctx @param {string} dir @param {string} id @returns {string[]}
 */
export function reopenedFindings(ctx, dir, id) {
  const term = lastReopenSeq(ctx, dir, 'terminal');
  if (!(term > 0)) return [];
  const fp = gateFingerprint(ctx);
  /** @type {string[]} */ const out = [];
  for (const g of requiredGates(ctx, dir)) {
    for (const fc of ['-', ...riskGateFocuses(ctx, dir, g)]) {
      const f = gateLatestFile(ctx, dir, g, fc);
      if (f === '' || gateField(ctx, f, 'result') !== 'fail' || !(Number(gateField(ctx, f, 'seq')) <= term)) continue;
      if (!validGateFile(ctx, dir, id, f) || gateField(ctx, f, 'fingerprint') !== fp || failFullyWaived(ctx, dir, f)) continue;
      out.push(f);
    }
  }
  return out;
}

/**
 * `max_fix_rounds`: `pipelines.<CLASS>.max_fix_rounds` of the run's class when it has one (A364, issue 338 C4: bounded, 1 to 10) but never above a `review.max_fix_rounds` the project set below the default 2; else `review.max_fix_rounds` (default 2).
 * @param {Context} ctx @param {string} [dir] the run folder (no folder: the global key)
 */
export function maxFixRounds(ctx, dir) {
  if (dir !== undefined) return baseMaxFixRounds(ctx, dir) + extraFixRounds(ctx, dir, lastRowSeq(ctx, dir, 'REOPEN'), Infinity);
  const g = ctx.config().get('review.max_fix_rounds', '');
  return Number(/^[0-9]+$/.test(g) ? g : '2');
}

/** `max_fix_rounds` of the run's class without the rounds the user added (A364). @param {Context} ctx @param {string} dir */
function baseMaxFixRounds(ctx, dir) {
  const g = ctx.config().get('review.max_fix_rounds', '');
  let v = /^[0-9]+$/.test(g) ? g : '2';
  const cls = pipelineClass(ctx, dir);
  const c = pipelineClassValid(cls) ? ctx.config().get(`pipelines.${cls}.max_fix_rounds`, '') : '';
  // the class default replaces the global value, except a global value LOWER than the built-in default 2: a stricter project setting wins (A364)
  if (/^[0-9]+$/.test(c) && Number(c) >= 1 && Number(c) <= 10) v = /^[0-9]+$/.test(g) && Number(g) < 2 && Number(g) < Number(c) ? g : c;
  return Number(v);
}

/**
 * A433 (issue 447 AC-5): the fix rounds of the run per reopen segment, from the sealed ledger: the `handoff:IMPLEMENTING fix_round=N` rows (as `fixRoundsLedger` counts them) between two
 * `REOPEN` rows, each segment with the bound it had (`max_fix_rounds` plus the rounds the user added in it) and the number of the reopen record that opened it ('' for the first).
 * A reopen starts a new budget (`fixRoundsUsed` counts since the last one), so `6 of 3` over two segments is told as `3 of 3, then 3 of 3 after reopen 034`. @param {Context} ctx @param {string} dir
 * @returns {Array<{ used: number, max: number, reopen: string }>}
 */
export function fixRoundsSegments(ctx, dir) {
  const base = baseMaxFixRounds(ctx, dir);
  /** @type {Array<{ used: number, from: number, to: number, reopen: string }>} */ const segs = [{ used: 0, from: 0, to: Infinity, reopen: '' }];
  for (const r of ledgerRows(ctx, dir, /^(handoff:IMPLEMENTING|REOPEN)$/)) {
    const cur = segs[segs.length - 1];
    if (r.event === 'REOPEN') { cur.to = r.seq; segs.push({ used: 0, from: r.seq, to: Infinity, reopen: /^gates\/([0-9]{3})-/.exec(r.detail)?.[1] ?? '?' }); continue; }
    if (r.detail.startsWith('fix_round=')) cur.used++;
  }
  return segs.map((s) => ({ used: s.used, max: base + extraFixRounds(ctx, dir, s.from, s.to), reopen: s.reopen }));
}

/** A433 (issue 447 AC-5): the Facts text of the fix rounds: `N of M`, and for each reopen `, then N of M after reopen NNN`. @param {Context} ctx @param {string} dir */
export function fixRoundsFactsText(ctx, dir) {
  return fixRoundsSegments(ctx, dir).map((s, i) => (i === 0 ? `${s.used} of ${s.max}` : `then ${s.used} of ${s.max} after reopen ${s.reopen}`)).join(', ');
}

/**
 * A423 (issue 426 AC-4): the rounds the user added with "one more fix round" in a followups question in the ledger rows after FROM and before TO (the current segment: since the last reopen):
 * one per question whose LAST answer row is the user's and carries that choice (the sealed row `answer.mjs` writes only for the user's own reply to the control plane's question);
 * a survivors question (A433) counts only when it was asked with the review rounds spent.
 * @param {Context} ctx @param {string} dir @param {number} from @param {number} to
 */
function extraFixRounds(ctx, dir, from, to) {
  // A433: a survivors question asked while review rounds were left (`survivors=1 spent=0`) adds none: its "one more fix round" is the next of those rounds
  const asks = ledgerRows(ctx, dir, 'ask').filter((r) => r.seq > from && r.seq < to && /(^| )followups=[0-9]+( |$)/.test(r.detail)
    && !(/(^| )survivors=1( |$)/.test(r.detail) && !/(^| )spent=1( |$)/.test(r.detail)));
  if (asks.length === 0) return 0;
  const answers = ledgerRows(ctx, dir, /^answer(-amend)?$/);
  let n = 0;
  for (const a of asks) {
    const q = /^questions\/([0-9]{3})\.md@/.exec(a.detail)?.[1];
    const last = q === undefined ? undefined : answers.filter((r) => r.detail.startsWith(`${q}.md `)).pop();
    if (last !== undefined && /(^| )answered_by=user( |$)/.test(last.detail) && /(^| )choice=followups-more-round( |$)/.test(last.detail)) n++;
  }
  return n;
}

/** The sequence number of the last ledger row of an event, or 0. @param {Context} ctx @param {string} dir @param {string | RegExp} event */
function lastRowSeq(ctx, dir, event) { const r = ledgerRows(ctx, dir, event); return r.length === 0 ? 0 : r[r.length - 1].seq; }

/**
 * The `evidence-repair` rows of the run since its last amend (A325): each is one fix round that changed no tree. The ledger is sealed and only the control plane appends to it, so a row is
 * the record that a repair really ran. @param {Context} ctx @param {string} dir
 */
export function evidenceRepairRows(ctx, dir) {
  const since = lastRowSeq(ctx, dir, 'REOPEN');
  return ledgerRows(ctx, dir, 'evidence-repair').filter((r) => r.seq > since);
}

/** The gate record a repair row names: `finding=<record file name>` at the start of its detail. @param {string} detail */
export function repairFinding(detail) { return /^finding=(\S+)(?: |$)/.exec(detail)?.[1] ?? ''; }

/**
 * True when REC (a failing gate record) was the finding of an evidence-only repair that a later `handoff IMPLEMENTED` accepted. @param {Context} ctx @param {string} dir @param {string} rec
 */
function evidenceRepairSupersedes(ctx, dir, rec) {
  const name = rec.slice(rec.lastIndexOf('/') + 1);
  const handoffs = ledgerRows(ctx, dir, 'handoff:IMPLEMENTED');
  if (handoffs.length === 0) return false;
  const lastHandoff = handoffs[handoffs.length - 1].seq;
  return evidenceRepairRows(ctx, dir).some((r) => repairFinding(r.detail) === name && r.seq < lastHandoff);
}

/**
 * True when REC, a failing VERIFY record, was a verifier's own retry (A326): a later VERIFY record passed on the very same content (fingerprint) and no evidence-only repair
 * row lies between the two. Nothing was fixed in between, because a fix changes the content or is a repair row, so the failure is not a fix round. Only VERIFY (the mechanical
 * gate a script re-runs) has this form: a failing review of unchanged content stays a round, so the bound is not loosened for the reviewers.
 * @param {Context} ctx @param {string} dir @param {string} rec
 */
function verifierRetry(ctx, dir, rec) {
  if (gateField(ctx, rec, 'gate') !== 'VERIFY') return false;
  const fp = gateField(ctx, rec, 'fingerprint');
  const repairs = evidenceRepairRows(ctx, dir);
  // the gate records are numbered per folder, the repair rows by the ledger: both are compared by the ledger row the record wrote (`gate:<GATE>:<result>`, detail `gates/<file>@<hash> by <role>`)
  const rows = ledgerRows(ctx, dir, /^gate:VERIFY:(fail|pass)$/);
  /** @param {string} file */
  const at = (file) => rows.find((r) => r.detail.startsWith(`gates/${file.slice(file.lastIndexOf('/') + 1)}@`))?.seq ?? -1;
  const failAt = at(rec);
  if (failAt < 0) return false;
  for (const n of gateNames(ctx, dir)) {
    const g = gf(ctx, dir, n);
    if (gateField(ctx, g, 'gate') !== 'VERIFY' || gateField(ctx, g, 'result') !== 'pass' || gateField(ctx, g, 'fingerprint') !== fp) continue;
    const passAt = at(g);
    if (passAt > failAt && !repairs.some((r) => r.seq > failAt && r.seq < passAt)) return true;
  }
  return false;
}

/**
 * The `handoff:IMPLEMENTED` rows of the run since its last reopen that were a `--re-review` (A353): each one is a fix round (the same tree sent to review again), so a loop of re-reviews meets `max_fix_rounds`.
 * The sealed ledger holds them; a reviewer's new FAIL record name or the same tree fingerprint cannot reset the count. @param {Context} ctx @param {string} dir
 */
export function reReviewRows(ctx, dir) {
  const since = lastRowSeq(ctx, dir, 'REOPEN');
  return ledgerRows(ctx, dir, 'handoff:IMPLEMENTED').filter((r) => r.seq > since && r.detail.startsWith('re-review '));
}

/**
 * C8c (issue 338, R2-16, R3-13): the fix rounds a run really took, read from its ledger alone: one per `handoff:IMPLEMENTING` row whose detail is `fix_round=N` (the lead reopened implementation after a
 * finding). No gate file, no reopen cut-off and no clamp to the budget takes part, so a reopen that starts a new budget does not make the number start again; the Facts block of the completion report states this.
 * @param {Context} ctx @param {string} dir
 */
export function fixRoundsLedger(ctx, dir) {
  return ledgerRows(ctx, dir, 'handoff:IMPLEMENTING').filter((r) => r.detail.startsWith('fix_round=')).length;
}

/**
 * The failing contents since the last reopen, split by what failed on them (A423, issue 430 AC-4): a content on which only SECRETS failed is a SECRETS round, any other a review round. One content per distinct
 * fingerprint that collected an unwaived blocking FAIL under the current contract (a verifier's own retry on the same content excepted, A326). @param {Context} ctx @param {string} dir
 * @returns {{ review: Set<string>, secrets: Set<string> }}
 */
function failingContents(ctx, dir) {
  const reopen = lastReopenSeq(ctx, dir, 'any');
  /** @type {Map<string, boolean>} */ const onlySecrets = new Map();
  for (const n of gateNames(ctx, dir)) {
    const f = gf(ctx, dir, n);
    if (gateField(ctx, f, 'result') !== 'fail') continue;
    if (!(Number(gateField(ctx, f, 'seq')) > reopen)) continue;
    if (!gateBoundToContract(ctx, dir, f)) continue;
    if (failFullyWaived(ctx, dir, f)) continue;
    if (gateCarryoverFree(ctx, dir, f)) continue;
    if (verifierRetry(ctx, dir, f)) continue;
    const fp = gateField(ctx, f, 'fingerprint');
    onlySecrets.set(fp, (onlySecrets.get(fp) ?? true) && gateField(ctx, f, 'gate') === 'SECRETS');
  }
  const review = new Set(); const secrets = new Set();
  for (const [fp, only] of onlySecrets) (only ? secrets : review).add(fp);
  return { review, secrets };
}

/**
 * `fix_rounds_used ID`: the review fix rounds, the ones `max_fix_rounds` bounds: one round per distinct failing content (`failingContents`) on which a gate other than SECRETS failed, plus one per
 * evidence-only repair (A325) and per `--re-review` (A353). A content on which only SECRETS failed is a SECRETS fix round (A423, issue 430 AC-4): it has its own bound (`secretsFixRoundsUsed`).
 * @param {Context} ctx @param {string} dir
 */
export function fixRoundsUsed(ctx, dir) {
  return failingContents(ctx, dir).review.size + evidenceRepairRows(ctx, dir).length + reReviewRows(ctx, dir).length;
}

/** A423 (issue 430 AC-4, AC-6): the SECRETS fix rounds since the last reopen: one per distinct failing content on which only SECRETS failed. @param {Context} ctx @param {string} dir */
export function secretsFixRoundsUsed(ctx, dir) { return failingContents(ctx, dir).secrets.size; }

/**
 * A423 (issue 430 AC-6): the most SECRETS fix rounds before the run stops: `review.max_secrets_fix_rounds`, default 2 (a secret in the tree is usually one constant; a scan that keeps failing after two
 * fixes needs the user, not a third guess). Read like `review.max_fix_rounds`; SECRETS is never waived, so a run past this bound ends FAILED with the SECRETS finding named. @param {Context} ctx
 */
export function maxSecretsFixRounds(ctx) {
  const v = ctx.config().get('review.max_secrets_fix_rounds', '');
  return /^[0-9]+$/.test(v) ? Number(v) : 2;
}

/** A423: the `handoff:IMPLEMENTING` rows whose detail is `secrets_fix_round=N` (a fix round opened by SECRETS alone), as `fixRoundsLedger` counts the review rounds. @param {Context} ctx @param {string} dir */
export function secretsFixRoundsLedger(ctx, dir) {
  return ledgerRows(ctx, dir, 'handoff:IMPLEMENTING').filter((r) => r.detail.startsWith('secrets_fix_round=')).length;
}

/**
 * A423: why the fix rounds of the run are spent, '' when they are not: the review rounds past `max_fix_rounds`, or the SECRETS rounds past `review.max_secrets_fix_rounds` (the SECRETS loop ends at its own
 * bound, naming the open SECRETS finding). @param {Context} ctx @param {string} dir @returns {{ kind: '' | 'review' | 'secrets', text: string }}
 */
export function fixRoundsSpent(ctx, dir) {
  const used = fixRoundsUsed(ctx, dir); const max = maxFixRounds(ctx, dir);
  if (used > max) return { kind: 'review', text: `fix rounds exhausted (${used} failing rounds, max_fix_rounds ${max})` };
  const su = secretsFixRoundsUsed(ctx, dir); const sm = maxSecretsFixRounds(ctx);
  if (su > sm) {
    const last = gateLatestFile(ctx, dir, 'SECRETS', '-');
    const ids = last === '' || gateField(ctx, last, 'result') !== 'fail' ? '' : blockingFindingIds(ctx, last).map((x) => `${x} ${findingLoc(ctx, last, x)}`).join(', ');
    return { kind: 'secrets', text: `SECRETS fix rounds exhausted (${su} SECRETS rounds, review.max_secrets_fix_rounds ${sm})${ids === '' ? '' : `; open SECRETS finding: ${ids}`}` };
  }
  return { kind: '', text: '' };
}

/** The location column of a finding row of a record. @param {Context} ctx @param {string} rec @param {string} fid */
function findingLoc(ctx, rec, fid) { return ((findingRows(ctx, rec).find((r) => r.split('|')[0] === fid) ?? '').split('|')[2] ?? '').replace(/ /g, ''); }

/**
 * The most REVIEW_TESTS rounds before the loop stops (A359, issue 338 C1): the plan's `## Test review budget` `rounds:`, else `test_trust.review_rounds`. The plan is the user's
 * approved text, so the cap is set before the loop starts and nobody types one at hour 6. @param {Context} ctx @param {string} dir
 */
export function testReviewCap(ctx, dir) {
  const r = parseReviewBudget(fileText(ctx, `${dir}/PLAN.md`) ?? '').rounds;
  if (r !== null) return r;
  return testReviewConfigCaps(ctx)[0];
}

/** The config defaults of the test review caps: [rounds, minutes]. @param {Context} ctx @returns {[number, number]} */
export function testReviewConfigCaps(ctx) {
  const n = (/** @type {string} */ k, /** @type {number} */ d) => { const v = ctx.config().get(k, String(d)); return /^[0-9]+$/.test(v) && Number(v) >= 1 ? Number(v) : d; };
  return [n('test_trust.review_rounds', 4), n('test_trust.review_minutes', 120)];
}

/**
 * The caps of the plan's `## Test review budget` that exceed the config defaults, as text ('' when none does) (A359, Core invariant 3): a plan author must not raise the loop's bound on its
 * own, so such a plan freezes only with the user's `scope` approval for that PLAN.md. A lower value needs none. @param {Context} ctx @param {string} plan
 */
export function reviewBudgetAboveDefaults(ctx, plan) {
  const b = parseReviewBudget(plan); const [r, m] = testReviewConfigCaps(ctx);
  const out = [];
  if (b.rounds !== null && b.rounds > r) out.push(`rounds ${b.rounds} (default ${r})`);
  if (b.minutes !== null && b.minutes > m) out.push(`minutes ${b.minutes} (default ${m})`);
  return out.join(', ');
}

/** The REVIEW_TESTS rounds since the last reopen: one per REVIEW_TESTS record (each costs a reviewer dispatch, also on an unchanged tree). @param {Context} ctx @param {string} dir */
export function testReviewRounds(ctx, dir) {
  const reopen = lastReopenSeq(ctx, dir, 'any');
  let used = 0;
  for (const n of gateNames(ctx, dir)) {
    if (!n.endsWith('-REVIEW_TESTS.yaml')) continue;
    if (Number(gateField(ctx, gf(ctx, dir, n), 'seq')) > reopen) used++;
  }
  return used;
}

/**
 * The most minutes of the test review loop (A359, A379): the plan's `## Test review budget` `minutes:`, else `test_trust.review_minutes`, else 120. A missing or invalid value is the
 * default, never "no cap". @param {Context} ctx @param {string} dir
 */
export function testReviewMinutesCap(ctx, dir) {
  const m = parseReviewBudget(fileText(ctx, `${dir}/PLAN.md`) ?? '').minutes;
  if (m !== null) return m;
  return testReviewConfigCaps(ctx)[1];
}

/** The clock of the test review loop from the sealed ledger (A379, `reviewLoopClock`). @param {Context} ctx @param {string} dir @param {number} nowEpoch */
export function testReviewClock(ctx, dir, nowEpoch) {
  /** @type {import('./testreviewbudget.mjs').ClockRow[]} */ const rows = [];
  for (const l of fileLines(ctx, `${dir}/LEDGER.log`)) { const r = parseLedgerLine(l); if (r !== null) rows.push(r); }
  return reviewLoopClock(rows, nowEpoch);
}

/**
 * Which cap closes the test review loop now: 'rounds', 'minutes' or '' (A359, A379). Only while REVIEW_TESTS is required and fails: the gate does NOT pass (a cap never turns a FAIL
 * into a PASS; Core invariants 1 and 6) and a passing gate is never failed by it. What happens next is the user's decision: a larger cap (a plan amendment), a written waiver of the
 * specific residual survivors (never SECURITY or SECRETS), or stopping the run. The round cap is checked first (its question and its ledger key stay as A359 wrote them). The minutes are the control plane's clock since the loop's first
 * recorded test review dispatch; NOW is an argument only so that a test in this process can pass its own clock (the commands pass the real one).
 * @param {Context} ctx @param {string} dir @param {string} id @param {number} [nowEpoch] @returns {'' | 'rounds' | 'minutes'}
 */
export function testReviewCapReason(ctx, dir, id, nowEpoch = now().epoch) {
  if (!requiredGates(ctx, dir).includes('REVIEW_TESTS')) return '';
  if (gateStatus(ctx, dir, id, 'REVIEW_TESTS') !== 'fail') return '';
  if (testReviewRounds(ctx, dir) >= testReviewCap(ctx, dir)) return 'rounds';
  if (reviewMinutesUsed(testReviewClock(ctx, dir, nowEpoch), testReviewMinutesCap(ctx, dir))) return 'minutes';
  return '';
}

// ---- reports the pipeline shows -------------------------------------------------------------------------------------------------

/** `risk_not_rerun ID`: the "GATE:focus reason" of each current record that re-ran nothing. @param {Context} ctx @param {string} dir @returns {string[]} */
export function riskNotRerun(ctx, dir) {
  /** @type {string[]} */ const out = [];
  for (const g of requiredGates(ctx, dir)) {
    for (const fc of ['-', ...riskGateFocuses(ctx, dir, g)]) {
      const f = gateLatestFile(ctx, dir, g, fc);
      if (f === '') continue;
      let v = gateField(ctx, f, 'not_rerun');
      if (v === '') {
        for (const l of fileLines(ctx, f)) { const m = /^finding: [^|]*\|info\|[^|]*\|NOT_RERUN: ([^|]*)\|/.exec(l); if (m) { v = m[1]; break; } }
      }
      if (v !== '') out.push(v);
    }
  }
  return out;
}

/** `risk_unsupported ID`: "GATE:focus|severity|finding|evidence" for each UNSUPPORTED finding of a current focus record. @param {Context} ctx @param {string} dir @returns {string[][]} */
export function riskUnsupported(ctx, dir) {
  /** @type {string[][]} */ const out = [];
  for (const g of requiredGates(ctx, dir)) {
    for (const fc of riskGateFocuses(ctx, dir, g)) {
      const r = gateLatestFile(ctx, dir, g, fc);
      if (r === '') continue;
      const e = gateField(ctx, r, 'unsupported_evidence');
      for (const l of fileLines(ctx, r)) {
        const m = /^finding: [^|]*\|([a-z]*)\|[^|]*\|(UNSUPPORTED [^|]*)\|/.exec(l);
        if (m) out.push([`${g}:${fc}`, m[1], m[2], e]);
      }
    }
  }
  return out;
}

/** `gate_blocking_rows FILE N`: "id loc: text" of the first N blocking rows, 300 bytes each. @param {Context} ctx @param {string} rec @param {number} n */
export function gateBlockingRows(ctx, rec, n) {
  /** @type {string[]} */ const out = [];
  for (const l of fileLines(ctx, rec)) {
    const m = /^finding: ([^|]*)\|blocking\|([^|]*)\|([^|]*)\|/.exec(l);
    if (m) out.push(`${m[1]} ${m[2]}: ${m[3]}`.slice(0, 300));
    if (out.length >= n) break;
  }
  return out;
}

/** `gate_fail_hint ID GATE STATUS` @param {Context} ctx @param {string} dir @param {string} id @param {string} g @param {string} s */
export function gateFailHint(ctx, dir, id, g, s) {
  if (s === 'fail') {
    let rows = '';
    for (const fc of ['-', ...riskGateFocuses(ctx, dir, g)]) {
      const lf = gateLatestFile(ctx, dir, g, fc);
      if (lf === '' || gateField(ctx, lf, 'result') !== 'fail') continue;
      rows += gateBlockingRows(ctx, lf, 2).map((r) => `${r};`).join('');
    }
    return `first blocking finding(s): ${rows === '' ? '(none readable in the record)' : rows} next step: agent.sh next ${id}`;
  }
  if (s === 'stale' || s === 'missing') {
    if (g === 'SECRETS') return `run: agent.sh secret-scan ${id}`;
    // A467: a record that stopped counting because of its result file says so; at CODE_DONE and DONE its way is the amend, and no dispatch is named
    const notes = gateResultFileNotes(ctx, dir, id, g);
    const hs = sectionValue(ctx, dir, 'handoff', 'state');
    if (notes.length > 0 && (hs === 'CODE_DONE' || hs === 'DONE')) return notes.join('. ');
    return `${notes.map((x) => `${x}. `).join('')}run: ${gateRecordWay(id, g, '-')}`;
  }
  return '';
}

/** `verify_required_gates ID strict|patch MESSAGE` @param {Context} ctx @param {string} dir @param {string} id @param {string} mode @param {string} message */
export function verifyRequiredGates(ctx, dir, id, mode, message, ignoreResultFile = false) {
  const now = mode === 'patch' ? '' : gateFingerprint(ctx);
  for (const g of requiredGates(ctx, dir)) {
    const s = gateStatus(ctx, dir, id, g, mode, now, ignoreResultFile);
    if (!gateSatisfied(s)) fail(`${message}: required gate ${g} of ${id} is ${s} for the current content. ${gateFailHint(ctx, dir, id, g, s)} (all gates: 'agent.sh pipeline ${id}')`);
  }
}

// ---- mutation ownership and verify-gates ----------------------------------------------------------------------------------------

const CANON = /** @type {Record<string, string>} */ ({ full_lifecycle: 'lead', implementation_worker: 'implementer', independent_reviewer: 'reviewer', independent_qa: 'qa', independent_verifier: 'verifier' });

/** `verify_mutation_ownership ID [force]` @param {Context} ctx @param {string} dir @param {string} id @param {boolean} [force] */
/** `resolve_topology RUNDIR`: the run's topology, else the configured default; anything else stops the command. @param {Context} ctx @param {string} dir */
export function resolveTopology(ctx, dir) {
  let topo = sectionValue(ctx, dir, 'execution', 'topology');
  if (topo !== 'standalone' && topo !== 'orchestrated') {
    topo = ctx.config().get('default_topology', '');
    if (topo !== 'standalone' && topo !== 'orchestrated') fail('no valid execution topology resolved: set execution.topology in RUN.yaml or default_topology in .agents/config.yaml');
  }
  return topo;
}

export function verifyMutationOwnership(ctx, dir, id, force = false) {
  if (!gatesEnforced(ctx, dir)) return;
  const topo = resolveTopology(ctx, dir);
  if (topo !== 'orchestrated') return;
  const hs = sectionValue(ctx, dir, 'handoff', 'state');
  if (!['IMPLEMENTED', 'CODE_DONE', 'DONE'].includes(hs) && !force) return;
  let prevAfter = sha256('');
  const ev = `${dir}/worker-evidence`;
  let names = [];
  try { names = readdirSync(ev).filter((n) => /^WINDOW-[0-9]+\.yaml$/.test(n)); } catch { /* none */ }
  names.sort((a, b) => Number(a.slice(7, -5)) - Number(b.slice(7, -5)) || (a < b ? -1 : 1));
  for (const w of names) {
    const wf = `${ev}/${w}`;
    const r0 = gateField(ctx, wf, 'role');
    const role = CANON[r0] ?? r0;
    const label = w.replace(/\.yaml$/, '');
    if (role === 'implementer' || role === 'designer') { /* attested */ }
    else if (role === 'user') {
      if (boundNames(ctx, dir, 'worker-evidence', 'tree-accept$', [w]).length === 0) fail(`worker window ${label} claims the user's acceptance but no tree-accept command bound it in the ledger`);
    } else if (r0 === 'lead' && gateField(ctx, wf, 'lessons_promote') !== '') {
      // A424 (issue 429 AC-1): the approved `lessons promote` step of the frozen plan, written by that command and bound by its ledger row
      if (boundNames(ctx, dir, 'worker-evidence', 'lessons-promote$', [w]).length === 0) fail(`worker window ${label} claims an approved lessons promote but no lessons-promote command bound it in the ledger`);
    } else fail(`worker window ${label} was not attested for the implementer or designer`);
    if (gateField(ctx, wf, 'before_sha256') !== prevAfter) fail(`unattributed application/test mutation before ${label}: the tree changed between worker windows outside the implementer`);
    prevAfter = gateField(ctx, wf, 'after_sha256');
  }
  const tree = taskPatchFingerprint(ctx, dir);
  if (tree !== prevAfter) {
    fail(`application/test tree (${tree}) is not the last implementer-attested tree (${prevAfter}): a mutation was made outside the implementer under orchestrated topology; undo it and route the change through the implementer (dispatch.sh), or keep the run: agent.sh tree-inspect '${id}' shows the change and agent.sh tree-accept '${id}' asks the user to accept it (every gate then runs again)`);
  }
}

/**
 * `verify_lifecycle_gates ID`. IGNORE_RESULT_FILE (A467, the amend only): a record is judged without its result-file check, so an amend may reopen a run whose gates stopped counting only
 * because a result file changed or is missing; the amend sends those gates back (`brokenResultRecords`). @param {Context} ctx @param {string} id @param {boolean} [ignoreResultFile]
 */
export function verifyLifecycleGates(ctx, id, ignoreResultFile = false) {
  const dir = runDir(ctx, id);
  if (!gatesEnforced(ctx, dir)) return;
  const hs = sectionValue(ctx, dir, 'handoff', 'state');
  verifySeal(ctx, id, dir);
  verifyMutationOwnership(ctx, dir, id);
  if (hs === 'CODE_DONE' || hs === 'DONE') verifyRequiredGates(ctx, dir, id, 'patch', 'gate evidence missing or stale', ignoreResultFile);
}

// @ts-check
// Stage 4, package 4C: `secret-scan`, `worker-evidence`, `raise-budget` and `waive` (agent.sh 0.0.47 `secret_scan`, `record_worker_evidence`,
// `raise_budget`, `waive`). Messages, the order of the checks and the bytes of the records are those of the shell.
import { lstatSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { now } from './clock.mjs';
import { fail } from './errors.mjs';
import { languageFailText, languageHitOfText } from './language.mjs';
import { latestFindingFile } from './next.mjs';
import { approvalNorm, approvalsDirOf, findApproval } from './approvals.mjs';
import { consumeApproval, mutantNeedFor, mutationBudget, nextNum, planMutantNeed, requireLead, waiveCanon, waiveGroupIds, waiveTarget, requireOpenRun } from './approve.mjs';
import { gateFingerprint, hashFile } from './fingerprint.mjs';
import { standingWaiverKey } from './knownissues.mjs';
import { addStanding } from './standing.mjs';
import { measureBinding, measureRows, measureWhere } from './standingmeasure.mjs';
import { recordSurvivors } from './survivors.mjs';
import { findingWaiverKey, gateFocus, gateOwner, gateStatus, notMutatedFinding, resolveTopology, taskPatchFingerprint } from './gates.mjs';
import { evidenceExemptNotes, manifestFile, migrationExemptNote, migrationFile, taskChangedPaths } from './signals.mjs';
import { gateDefaultArtifact, gatePreconditions, validGateName, writeGate } from './gatewrite.mjs';
import { artifactAllowed, artifactPaths } from './resultutil.mjs';
import { scopeEntryPaths } from './reopen.mjs';
import { verifySeal } from './ledger.mjs';
import { enforceTaskBranch, ledgerIf } from './lifecycle.mjs';
import { fieldFromText, justificationOk, led, need, oneLine, readStdin } from './lifeutil.mjs';
import { isFile } from './paths.mjs';
import { adapterExists, runTaskAdapter } from './adapters/index.mjs';
import * as proc from './proc.mjs';
import { ledgerToken } from './questions.mjs';
import { evidenceTargets, fieldOf, fileLines, fileText, gateField, gatesEnforced, planScope, scopePaths, authorizedPath, sectionValue } from './records.mjs';
import { requireRun, runDir } from './runs.mjs';
import { expandWords, scopeWords } from './shellglob.mjs';
import { evidenceExemptKind, testSidePath } from './testpaths.mjs';
import { runSecretScan } from './secretscan.mjs';
import { evidenceGapNotice, exemptedPath, verifyFreeze } from './commands/verify.mjs';
import { cQuote, git, headSha, trackedSet, untrackedPaths } from './git.mjs';
import { greenCommandRule, greenRecords, measureRequired } from './testmeasure.mjs';
import { evidenceRepairPlan, evidenceRepairRun } from './evidencerepair.mjs';
import { workerEvidenceBound } from './evidencecarry.mjs';
import { notRunRelative } from './pathin.mjs';
import { latin1Buf, fsAt } from './wirebytes.mjs';
import { bytes } from './config.mjs';
import { deviationCover } from './deviations.mjs';
import { followupCover } from './edgecases.mjs';

/** @typedef {import('./context.mjs').Context} Context */

// ---- secret-scan ---------------------------------------------------------------------------------------------------------------------

/**
 * A475 fix round 1: of the changed paths the file system does not find (ABSENT), the ones git still has a file for: untracked (git saw the file), or in the index and not deleted
 * from the working tree. A pure function of its own, so the rule is tested without a file system that loses a name. @param {string[]} absent @param {Set<string>} untracked
 * @param {Set<string>} indexed @param {Set<string>} deleted @returns {string[]}
 */
export function lostPaths(absent, untracked, indexed, deleted) {
  return absent.filter((p) => untracked.has(p) || (indexed.has(p) && !deleted.has(p)));
}

/** The paths of PATHS that are in the index but gone from the working tree (`ls-files --deleted`). @param {Context} ctx @param {string[]} paths */
function deletedSet(ctx, paths) { return new Set(git(ctx, ['--literal-pathspecs', 'ls-files', '--deleted', '-z', '--', ...paths]).out.split('\0').filter((x) => x !== '')); }

/** `secret-scan ID`: SECRETS is a script gate, never a role and never waivable. @param {Context} ctx @param {string[]} args */
export function secretScanCommand(ctx, args) {
  const id = need(args, 0);
  requireRun(ctx, id);
  requireLead(ctx);
  gatePreconditions(ctx, id, 'SECRETS');
  const dir = runDir(ctx, id);
  const changed = taskChangedPaths(ctx, dir);
  // A475 fix round 1: a changed path the file system cannot find is dropped only when git has no file there either (a deletion); one git lists as present that cannot be found
  // is an error (nothing recorded), never a path left out of the scan
  const absent = changed.filter((p) => { try { lstatSync(fsAt(ctx.root, p)); return false; } catch { return true; } });
  const lost = absent.length === 0 ? [] : lostPaths(absent, new Set(untrackedPaths(ctx)), trackedSet(ctx, absent), deletedSet(ctx, absent));
  if (lost.length > 0) fail(`secret scan error: git lists ${lost.map(cQuote).join(' ')} as present but the file cannot be found or read ${bytes('—')} nothing recorded (BLOCKED)`);
  const paths = changed.filter((p) => isFile(fsAt(ctx.root, p)));
  let rc = 0;
  let out = '';
  let err = '';
  if (paths.length > 0) {
    const r = runSecretScan(ctx, paths);
    rc = r.status; out = r.stdout.toString('latin1'); err = r.stderr.toString('latin1');
  }
  /** @type {string[]} */ let rows = [];
  let result = 'pass';
  if (rc === 0) { rows = []; }
  else if (rc === 1) {
    let n = 0;
    for (const line of out.split('\n')) {
      const f = line.split(':');
      if (f.length < 3 || line === '') continue;
      n++;
      rows.push(`SECRETS-${n}|blocking|${f[0]}:${f[1]}|secret pattern ${f[2]}|secret-scan.sh`);
    }
    result = 'fail';
    if (rows.length === 0) rows = ['SECRETS-1|blocking|-|secret scanner reported findings without locations|secret-scan.sh'];
  } else {
    fail(`secret scan error (exit ${rc}): ${err.split('\n').slice(0, 3).join(' ')} ${bytes('—')} nothing recorded (BLOCKED)`);
  }
  writeGate(ctx, { id, gate: 'SECRETS', result, role: 'secret-scan', confidence: 'high', focus: '', artifact: '', findings: rows, resultFile: '', fingerprint: gateFingerprint(ctx) });
  if (result !== 'pass') for (const r of rows) ctx.out(`  ${r}\n`);
  return 0;
}

// ---- worker-evidence -----------------------------------------------------------------------------------------------------------------

/**
 * `green_after_change OLD NEW`. A455: a migration file (`mig`) is neither a test nor the implementation file the cycle must change; its change counts for nothing here. A456 (issue 488
 * C-5): the test side is testpaths.mjs `testSidePath` (`side`), the ONE test-path rule plus the test-data folders; the regular expression that stood here (`LoadTest.Core/` was a test,
 * `App.Tests/` and `spec/models/x_spec.rb` were not) is gone.
 * @param {string} old @param {string} snapshot @param {(p: string) => boolean} mig @param {(p: string) => boolean} side
 */
function greenAfterChange(old, snapshot, mig, side) {
  const oldLines = new Set(old.split(';'));
  let impl = false;
  let changedImpl = false;
  let changed = false;
  for (const e of snapshot.split(';')) {
    if (e === '') continue;
    const p = e.slice(0, e.lastIndexOf('='));
    if (mig(p)) continue;
    const t = side(p);
    if (!t) impl = true;
    if (!oldLines.has(e)) { changed = true; if (!t) changedImpl = true; }
  }
  return impl ? changedImpl : changed;
}

/**
 * A423 (issue 430 AC-1): a GREEN that follows a test-only change. The snapshot holds an implementation file, and every implementation file has the content an earlier GREEN or FIX record of the path
 * already saw: no implementation changed since a GREEN, so this GREEN claims nothing about an implementation without a RED (a test split or a test fix of a fix round). A scope of test files only is
 * not relaxed (there the tests are the implementation). A455: a migration file (`mig`) is no implementation file here either.
 * @param {string} prev the scope_snapshot of that GREEN or FIX record @param {string} snapshot @param {(p: string) => boolean} mig @param {(p: string) => boolean} side the test side (A456)
 */
function implUnchangedSince(prev, snapshot, mig, side) {
  if (prev === '') return false;
  const prevLines = new Set(prev.split(';'));
  let impl = false;
  for (const e of snapshot.split(';')) {
    if (e === '') continue;
    const ep = e.slice(0, e.lastIndexOf('='));
    if (side(ep) || mig(ep)) continue;
    impl = true;
    if (!prevLines.has(e)) return false;
  }
  return impl;
}

/** The highest numbered current PHASE record covering PATH. @param {Context} ctx @param {string} dir @param {string} phase @param {string} p */
function latestEvidence(ctx, dir, phase, p) {
  const evdir = `${dir}/worker-evidence`;
  let best = '';
  let bestN = 0;
  let names = [];
  try { names = readdirSync(evdir).sort(); } catch { names = []; }
  for (const n of names) {
    if (!n.startsWith(`${phase}-`) || !n.endsWith('.yaml')) continue;
    const f = `${evdir}/${n}`;
    const lines = fileLines(ctx, f);
    const target = lines.find((l) => l.startsWith('target:'));
    if (target === undefined || !evidenceTargets(target).includes(p)) continue;
    const field = (/** @type {string} */ key) => fieldOf(lines, key);
    if (field('evidence_sha256') !== sectionValue(ctx, dir, 'freeze', 'evidence_sha256') || !workerEvidenceBound(ctx, dir, f, p, field)) continue;
    const s = n.slice(phase.length + 1, -'.yaml'.length);
    if (!/^[0-9]+$/.test(s)) continue;
    if (Number(s) > bestN) { bestN = Number(s); best = f; }
  }
  return best;
}

/** `next_evidence_seq DIR PHASE` @param {string} evdir @param {string} phase */
function nextEvidenceSeq(evdir, phase) {
  let n = 0;
  let names = [];
  try { names = readdirSync(evdir); } catch { names = []; }
  for (const f of names) {
    if (!f.startsWith(`${phase}-`) || !f.endsWith('.yaml')) continue;
    const s = f.slice(phase.length + 1, -'.yaml'.length);
    if (!/^[0-9]+$/.test(s)) continue;
    if (Number(s) > n) n = Number(s);
  }
  return n + 1;
}

/** `scope_snapshot MAPPINGS` @param {Context} ctx @param {string[]} paths */
function scopeSnapshot(ctx, paths) {
  let out = '';
  for (const p of scopeWords(paths, ctx.cwd)) {   // A475: a scope path with a blank is one path
    let h = 'missing';
    try { if (lstatSync(fsAt(ctx.root, p)).isFile()) h = hashFile(fsAt(ctx.root, p)); } catch { /* missing */ }
    out += `${p}=${h};`;
  }
  return out;
}

/** `worker-evidence ID PHASE RESULT` with the evidence fields on stdin. @param {Context} ctx @param {string[]} args */
export function workerEvidenceCommand(ctx, args) {
  const id = need(args, 0); const phase = need(args, 1); const result = need(args, 2);
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  requireOpenRun(ctx, id);
  const topology = resolveTopology(ctx, dir);
  const expected = topology === 'standalone' ? 'lead' : 'implementer';
  if (ctx.role !== expected) fail(`command requires AGENT_ROLE=${expected} for this run's execution topology (${topology})`);
  if (!['RED', 'GREEN', 'REFACTOR', 'FIX'].includes(phase)) fail(`invalid worker-evidence phase: ${phase}`);
  if (result !== 'pass' && result !== 'fail' && result !== 'rerun') fail(`invalid worker-evidence result: ${result} (want pass|fail)`);
  if (result === 'rerun' && phase !== 'GREEN') fail(`worker-evidence ${phase} rerun: only GREEN can be re-run (the evidence-only repair of a plan test that has no recorded duration, A325)`);
  if (sectionValue(ctx, dir, 'handoff', 'state') !== 'IMPLEMENTING') fail('worker evidence may only be recorded while handoff state is IMPLEMENTING');
  verifyFreeze(ctx, id); // prints `freeze verified: ID`, as the shell did
  enforceTaskBranch(ctx, id);
  verifySeal(ctx, id, dir);
  const stdin = readStdin(ctx);
  if (result === 'rerun') return evidenceRepair(ctx, id, dir, topology, stdin);
  return recordEvidence(ctx, id, dir, topology, phase, result, stdin);
}

/**
 * The evidence-only repair of a fix round (A325): `worker-evidence ID GREEN rerun`. The control plane runs the plan-listed Verification commands itself, reads the per-test durations
 * from their output itself and records them as GREEN evidence; the agent supplies nothing (a stdin form is refused). It is allowed only when the open findings are all
 * `no_recorded_duration` and the task patch is the one that was reviewed (see evidencerepair.mjs), counts as a fix round, and passes no gate: the reviewer judges the evidence again.
 * @param {Context} ctx @param {string} id @param {string} dir @param {string} topology @param {string} stdin
 */
function evidenceRepair(ctx, id, dir, topology, stdin) {
  if (stdin.trim() !== '') fail('worker-evidence GREEN rerun takes no input: the control plane runs the plan-listed commands and measures the durations itself; a form with command, target or test_durations is refused (record GREEN by hand with the normal form if you ran the tests yourself)');
  const plan = evidenceRepairPlan(ctx, id);
  const run = evidenceRepairRun(ctx, id, plan);
  /** @type {string[]} */ const made = [];
  for (const r of run.records) {
    const before = new Set(greenRecords(ctx, id).map((g) => g.file));
    recordEvidence(ctx, id, dir, topology, 'GREEN', 'pass', `command: ${r.command}\ntarget: ${plan.target}\ntest_durations: ${r.durations}\n`, false, false);   // A474: the notice once, below
    made.push(...greenRecords(ctx, id).map((g) => g.file).filter((f) => !before.has(f)).map((f) => f.replace(/\.yaml$/, '')));
  }
  ledgerIf(ctx, id, 'evidence-repair', 'IMPLEMENTING', 'IMPLEMENTING', `finding=${plan.recName} patch=${plan.patch} commands=${run.records.length} records=${made.join(',')} tests=${oneLine(run.names.join(', '))}`);
  ctx.out(`evidence-only repair recorded: ${id} (${run.records.length} GREEN record(s): ${made.join(' ')}); it is a fix round and passes no gate: record IMPLEMENTED, then the REVIEW_TESTS reviewer judges the new durations\n${evidenceGapNotice(ctx, id)}`);
  return 0;
}

/** The worker-evidence record itself, after the checks of the command (a form on stdin, or the control plane's own measurement in the repair). @param {Context} ctx @param {string} id @param {string} dir @param {string} topology @param {string} phase @param {string} result @param {string} stdin */
function recordEvidence(ctx, id, dir, topology, phase, result, stdin, quiet = false, gap = true) {
  const commandText = fieldFromText(stdin, 'command');
  const targetText = fieldFromText(stdin, 'target');
  const expectedFailure = fieldFromText(stdin, 'expected_failure');
  if (fieldFromText(stdin, 'rewrite') !== '') return rewriteEvidence(ctx, id, dir, phase, result, stdin);
  if (commandText === '') fail('worker evidence requires a non-empty command');
  // #265 AC-2 (A273): GREEN may carry the duration of each new test, read from the run's own output: `test_durations: name=ms[; name=ms]`
  const durationsGiven = stdin.split('\n').some((l) => l.startsWith('test_durations:'));
  const durations = fieldFromText(stdin, 'test_durations').trim();
  if (durationsGiven) {
    if (phase !== 'GREEN') fail(`${phase} evidence cannot carry test_durations: only a passing GREEN run has a test duration to report`);
    const okEntry = (/** @type {string} */ e) => { const i = e.lastIndexOf('='); return i > 0 && e.slice(0, i).trim() !== '' && /^\d+(\.\d+)?$/.test(e.slice(i + 1)); };
    if (durations.length > 4096) fail('test_durations is longer than 4096 characters');
    if (!durations.split(';').every((e) => okEntry(e.trim()))) fail('test_durations must be `<test name>=<milliseconds>` entries separated by `;` (a number of 0 or more read from the GREEN run output, never an estimate)');
  }
  if (targetText === '') fail('worker evidence requires a non-empty target (comma-separated scope paths)');
  const sc = planScope(ctx, dir);
  if (!sc.ok) fail('invalid scope mapping');
  // A475: a comma-separated element (A330) that holds a blank and is itself a path of the frozen scope is that one path; any other element is split into words as before
  const targets = evidenceTargets(`target:${targetText}`).flatMap((t) => (/[ \t]/.test(t) && authorizedPath(sc.rows, t) ? [t] : expandWords(t, ctx.cwd)));
  for (const p of targets) if (!authorizedPath(sc.rows, p)) fail(`worker evidence rejected: target outside frozen scope: ${p}`);
  if (phase === 'RED') {
    if (result !== 'fail') fail('RED evidence must record result: fail');
    if (!justificationOk(expectedFailure)) fail('RED evidence requires a specific, non-generic expected_failure (>=20 chars, not a stock phrase)');
  } else if (result !== 'pass') fail(`${phase} evidence must record result: pass`);
  const evdir = `${dir}/worker-evidence`;
  const snapshot = scopeSnapshot(ctx, scopePaths(sc.rows));
  const plan = fileLines(ctx, `${dir}/PLAN.md`);
  const side = (/** @type {string} */ p) => testSidePath(ctx, p);   // A456 (issue 488 C-5): the ONE test-path rule plus the test-data folders
  // A455 (issue 488 B-5): a migration file needs no RED and is not the file a GREEN must have changed (`mig`). A473 (issues 516, 517): test code and a build manifest need no RED of
  // their own either (`kind`); test code stays on the test side of the GREEN-after-change check (`side`), and a manifest still counts there as an implementation file (fix round 1:
  // a manifest-only change after RED is a change of the build, so the check keeps its pre-A473 meaning for it)
  const mig = (/** @type {string} */ p) => migrationFile(ctx, p);
  const kind = (/** @type {string} */ p) => evidenceExemptKind(ctx, p);
  /** @type {import('./signals.mjs').EvidenceExempt} */ const exempt = { migration: [], test: [], manifest: [] };
  for (const p of scopeWords(scopePaths(sc.rows), ctx.cwd)) { const k = exemptedPath(plan, p) === '' ? kind(p) : ''; if (k !== '') exempt[k].push(p); }
  const notes = evidenceExemptNotes(exempt);   // the scope's exempt paths, named in the answer (A455, A473)
  const migNote = migrationExemptNote(exempt.migration);
  if (phase === 'GREEN' || phase === 'REFACTOR') {
    for (const p of targets) {
      if (exemptedPath(plan, p) !== '' || kind(p) !== '') continue;
      const red = latestEvidence(ctx, dir, 'RED', p);
      if (red === '') fail(`${phase} evidence rejected: no RED evidence for ${p} yet; record RED (the failing test, before the fix) first`);
      if (phase === 'GREEN') {
        const old = fieldOf(fileLines(ctx, red), 'scope_snapshot');
        const sinceGreen = (/** @type {string} */ ph) => { const f = latestEvidence(ctx, dir, ph, p); return f !== '' && implUnchangedSince(fieldOf(fileLines(ctx, f), 'scope_snapshot'), snapshot, mig, side); };
        if (old !== '' && !greenAfterChange(old, snapshot, mig, side) && !sinceGreen('GREEN') && !sinceGreen('FIX')) {
          fail(`GREEN evidence rejected: no implementation file changed since the RED record for ${p}; make the fix, then record GREEN. Your own work: record RED before the fix next time. A change that someone else left in the tree before you started: save the file to scratch, put it back to the base content (git show <base>:<path>, or a failing stub for a new file; never delete a file), record RED, restore it, record GREEN, all in one turn (A198)${migNote === '' ? '' : `; a migration file is no implementation file here: ${migNote.trim()}`}`);
        }
      } else if (latestEvidence(ctx, dir, 'GREEN', p) === '' && latestEvidence(ctx, dir, 'FIX', p) === '') fail(`REFACTOR evidence rejected: no GREEN evidence for ${p} yet`);
    }
  }
  // #265 package B (A275): a run started with the measure=1 stamp (sealed in its ledger) must report the duration of the new tests with every GREEN that
  // covers a non-exempt path. A run started before the stamp existed keeps the optional field.
  if (phase === 'GREEN' && !durationsGiven && measureRequired(ctx, id) && targets.some((p) => exemptedPath(plan, p) === '' && !mig(p) && !manifestFile(ctx, p))) {
    fail('GREEN evidence requires `test_durations: <test name>=<milliseconds>[; ...]` (the duration of each new test, read from the GREEN run output, never an estimate): this run was started with the test measurement (#265); a run started before it does not need the line');
  }
  if (phase === 'GREEN' && durationsGiven && durations === '') fail('test_durations is empty: name each new test with its measured milliseconds');
  // A392 (issue 379 AC-7): the rule the IMPLEMENTED handoff applies to every GREEN command (A275, `greenCommandRule`) refuses the record itself, before anything is written, so a GREEN made with a
  // narrow command is not found only at the handoff after the control plane has run the plan's commands. The handoff keeps its check for a record this check never saw (an older version, a file written by hand).
  if (phase === 'GREEN' && result === 'pass') { // a GREEN record is always `pass` (checked above); the rule is the one of GREEN pass records, as the docs say
    const rule = greenCommandRule(ctx, id);
    if (rule.stamped && !rule.allowed(commandText)) fail(`GREEN evidence rejected (rule A392, the GREEN command rule of the IMPLEMENTED handoff, A275): ${rule.refusal(commandText)}; nothing was recorded`);
  }
  try { mkdirSync(evdir, { recursive: true }); } catch { fail(`worker evidence directory could not be created (sandbox denied write?): ${evdir}`); }
  const seq = nextEvidenceSeq(evdir, phase);
  const out = `${evdir}/${phase}-${seq}.yaml`;
  const sv = (/** @type {string} */ k) => sectionValue(ctx, dir, 'freeze', k);
  let t = `task_id: "${id}"\nphase: "${phase}"\nresult: "${result}"\nrole: "${ctx.role}"\ntopology: "${topology}"\n`;
  t += `command: ${commandText}\ntarget: ${targetText}\n`;
  if (durationsGiven) t += `test_durations: ${durations.split(';').map((e) => e.trim()).join('; ')}\n`;
  if (phase === 'RED') t += `expected_failure: ${expectedFailure}\n`;
  t += `scope_snapshot: ${snapshot}\n`;
  const base = headSha(ctx);
  if (base === '') { rmSync(out, { force: true }); fail(`failed to write worker evidence file (sandbox denied write?): ${out}`); }
  t += `base_sha: "${base}"\n`;
  t += `task_sha256: "${sv('task_sha256')}"\nevidence_sha256: "${sv('evidence_sha256')}"\nplan_sha256: "${sv('plan_sha256')}"\n`;
  const codex = ctx.env.CODEX_SESSION_ID;
  if (codex !== undefined && codex !== '') t += `codex_session_id: "${codex}"\n`;
  t += `timestamp: "${now().iso}"\n`;
  evidenceLanguage(ctx, out, t);
  try { writeFileSync(out, latin1Buf(t)); } catch { rmSync(out, { force: true }); fail(`failed to write worker evidence file (sandbox denied write?): ${out}`); }
  let size = 0;
  try { size = statSync(out).size; } catch { /* none */ }
  if (size === 0) { rmSync(out, { force: true }); fail(`worker evidence file was not actually written (empty or missing after redirect): ${out}`); }
  ctx.forget('file:');
  // A474 (issue 518): every record names the changed scope paths that still have no RED (information only: nothing is refused or written by it)
  if (!quiet) ctx.out(`worker evidence recorded: ${id} ${phase}-${seq} (${result})\n${notes}${gap ? evidenceGapNotice(ctx, id) : ''}`);
  return 0;
}

/**
 * A451 (issue 487 AC-5): the free text an agent gives a worker-evidence record (`command`, `target`, `expected_failure`) is checked with the run-artifact language check when the
 * record is written, judged under the path the record gets, as `handoff DONE` judges the file (`verifyRunLanguage`). A refusal names the fields that hold the text and writes nothing.
 * `test_durations` is NOT checked here (review round 1): its test names are read from the runner's output, also by the control plane's own GREEN record, and a project whose test
 * titles are not English must still be able to record GREEN; DONE judges that line as before. @param {Context} ctx @param {string} out the path the record is written to @param {string} text the record
 */
function evidenceLanguage(ctx, out, text) {
  const FIELDS = ['command', 'target', 'expected_failure'];
  const given = FIELDS.map((k) => [k, fieldFromText(text, k)]).filter(([, v]) => v !== '');
  if (languageHitOfText(ctx, out, given.map(([k, v]) => `${k}: ${v}\n`).join('')) === 0) return;
  const fields = given.filter(([k, v]) => languageHitOfText(ctx, out, `${k}: ${v}\n`) !== 0).map(([k]) => k);
  const where = `the worker-evidence form (${fields.length > 0 ? fields.join(', ') : 'its fields taken together'})`;
  fail(`worker evidence rejected: nothing was recorded. The free-text fields command, target and expected_failure are checked with the run-artifact language check when the record is written, as handoff DONE checks the file. ${languageFailText(where, [])}`);
}

/**
 * A451 (issue 487 AC-2): `worker-evidence ID RED fail` with a `rewrite: RED-<n>` line writes the `expected_failure` of an existing RED record again, in English, with no code change.
 * Only under the artifact-only amend that names the record (the user's or the lead's, A434; its REOPEN record lists it under `rewrite:`), and only while the task-owned patch is the one
 * that amend recorded. ONLY `expected_failure` changes (review round 1): it is the one field that is prose; the command, the target and the durations are what the record claims ran,
 * and with the scope snapshot, the base, the contract hashes and the time they stay byte for byte. The new text passes the checks of a new record (the RED reason, the language check).
 * The replaced record is kept whole beside it as `worker-evidence/replaced-<sha256>-<name>.txt` (history: no `.yaml` name, so no reader of the records and no DONE scan takes it), its
 * hash is in the record (`rewrites_sha256`) and in the sealed ledger. @param {Context} ctx @param {string} id @param {string} dir @param {string} phase @param {string} result @param {string} stdin
 */
function rewriteEvidence(ctx, id, dir, phase, result, stdin) {
  const name = fieldFromText(stdin, 'rewrite').trim();
  if (phase !== 'RED') fail(`worker-evidence rewrite refused: only the expected_failure of a RED record is written again; a ${phase} record holds no prose (its command, target and durations are what it proves)`);
  if (!/^RED-[0-9]+$/.test(name)) fail(`worker-evidence rewrite: 'rewrite: ${name}' is not a RED record name (want RED-<n>)`);
  const rel = `worker-evidence/${name}.yaml`;
  const file = `${dir}/${rel}`;
  const f = latestFindingFile(ctx, dir);
  const allowed = f !== '' && gateField(ctx, f, 'result') === 'reopen' && gateField(ctx, f, 'artifact_only') === 'yes' && gateField(ctx, f, 'rewrite').split(',').includes(rel);
  if (!allowed) fail(`worker-evidence rewrite refused: ${rel} is written again only under an artifact-only amend that names it (the lead, with the user's authorization: agent.sh amend ${id} with fix_scope: .agents/runs/${id}/${rel}); a record is never edited otherwise`);
  if (gateField(ctx, f, 'patch_sha256') !== taskPatchFingerprint(ctx, dir)) fail(`worker-evidence rewrite refused: the tree changed since the amend ${f.slice(f.lastIndexOf('/') + 1)}; a record is written again only on the tree its amend recorded (record new evidence for a code change)`);
  if (!isFile(file)) fail(`worker-evidence rewrite refused: ${rel} does not exist`);
  const old = fileText(ctx, file) ?? '';
  const lines = old.split('\n');
  if (fieldOf(lines, 'result') !== result) fail(`worker-evidence rewrite refused: ${name} records result ${fieldOf(lines, 'result')}, not ${result}`);
  for (const k of ['command', 'target']) {
    const v = fieldFromText(stdin, k);
    if (v !== '' && v !== fieldFromText(old, k)) fail(`worker-evidence rewrite refused: the ${k} of a record is not written again (${name} keeps ${k}: ${fieldFromText(old, k)}): it is what the record claims ran; only expected_failure is`);
  }
  if (stdin.split('\n').some((l) => l.startsWith('test_durations:'))) fail('worker-evidence rewrite refused: test_durations is a measurement and is not written again; only expected_failure is');
  const expected = fieldFromText(stdin, 'expected_failure');
  if (expected === '') fail("worker-evidence rewrite needs the text to write again: 'expected_failure: <what failed, in English>'");
  if (!justificationOk(expected)) fail('RED evidence requires a specific, non-generic expected_failure (>=20 chars, not a stock phrase)');
  if (!lines.some((l) => l.startsWith('expected_failure: '))) fail(`worker-evidence rewrite refused: ${name} holds no expected_failure line`);
  const was = hashFile(file);
  const under = `gates/${f.slice(f.lastIndexOf('/') + 1)}`;
  const kept = lines.filter((l) => !l.startsWith('rewrites_sha256: ') && !l.startsWith('rewritten_under: ')).map((l) => (l.startsWith('expected_failure: ') ? `expected_failure: ${expected}` : l));
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop();
  const text = `${kept.join('\n')}\nrewrites_sha256: "${was}"\nrewritten_under: "${under}"\n`;
  evidenceLanguage(ctx, file, text);
  const copy = `worker-evidence/replaced-${was}-${name}.txt`;
  try { writeFileSync(`${dir}/${copy}`, latin1Buf(old)); } catch { fail(`failed to keep the replaced record (sandbox denied write?): ${dir}/${copy}`); }
  if (hashFile(`${dir}/${copy}`) !== was) { rmSync(`${dir}/${copy}`, { force: true }); fail(`failed to keep the replaced record: ${copy} does not hold the bytes of ${rel}; nothing was written again`); }
  try { writeFileSync(file, latin1Buf(text)); } catch { fail(`failed to write worker evidence file (sandbox denied write?): ${file}`); }
  ctx.forget('file:');
  ledgerIf(ctx, id, 'evidence-rewrite', 'IMPLEMENTING', 'IMPLEMENTING', `${rel}@${hashFile(file)} was=${was} kept=${copy} under=${under}`);
  ctx.out(`worker evidence written again: ${id} ${name} (expected_failure only; the replaced record is kept as ${copy} and recorded by hash in the record and the ledger)\n`);
  return 0;
}

/**
 * A358 (B9): the control plane's own GREEN record, made at `handoff IMPLEMENTED` from its own run of a plan-listed command. Same checks and the same file as the agent's record; nothing printed.
 * @param {Context} ctx @param {string} id @param {string} command @param {string} target @param {string} durations `name=ms; name=ms`
 */
export function recordControlGreen(ctx, id, command, target, durations) {
  const dir = runDir(ctx, id);
  recordEvidence(ctx, id, dir, resolveTopology(ctx, dir), 'GREEN', 'pass', `command: ${command}\ntarget: ${target}\ntest_durations: ${durations}\n`, true);
}

// ---- raise-budget --------------------------------------------------------------------------------------------------------------------

/** `raise-budget ID N` @param {Context} ctx @param {string[]} args */
export function raiseBudgetCommand(ctx, args) {
  const id = need(args, 0); const nArg = need(args, 1);
  requireRun(ctx, id); requireLead(ctx); requireOpenRun(ctx, id);
  const dir = runDir(ctx, id);
  if (!/^[0-9]+$/.test(nArg)) fail('usage: agent.sh raise-budget <ID> <N>');
  const n = BigInt(nArg);
  const current = mutationBudget(ctx, id);
  if (!(n > BigInt(current))) fail(`the mutation budget is already ${current}; nothing to raise`);
  const acs = planMutantNeed(fileText(ctx, `${dir}/PLAN.md`) ?? '');
  if (!(n >= BigInt(acs))) fail(`N must cover the ${acs} mutants the plan needs (PLAN ## Tests criteria, ## Test review budget)`);
  const app = findApproval(ctx, id, 'mutation_budget', hashFile(`${dir}/PLAN.md`));
  if (app === null) fail(`raising the mutation budget needs the user's approval: 'agent.sh request-approval ${id} mutation_budget', relay it, then run this again`);
  const target = gateField(ctx, app, 'mutation_target');
  if (target !== '' && n > BigInt(target)) fail(`${n} is above the approved target ${target}`);
  applyRaise(ctx, id, n, app);
  ctx.out(`mutation budget raised to ${n} for ${id} (dispatch the tests reviewer again if more claims need mutation)\n`);
  return 0;
}

/** The raise itself, shared by `raise-budget` and the automatic application: the batch cap, the override file, the consumed approval, the ledger row. @param {Context} ctx @param {string} id @param {bigint} n @param {string} app */
function applyRaise(ctx, id, n, app) {
  const dir = runDir(ctx, id);
  const via = gateField(ctx, app, 'via_batch');
  if (via !== '' && !(n <= BigInt(gateField(ctx, app, 'cap') || '0'))) fail(`the batch approval covers a mutation budget up to ${gateField(ctx, app, 'cap')}; ${n} is above it. Park the task with 'agent.sh ask ${id}'`);
  writeFileSync(`${dir}/mutation_budget`, `${n}\n`);
  ctx.forget('file:');
  consumeApproval(ctx, id, app);
  ledgerIf(ctx, id, 'raise-budget', '-', '-', `test_trust.mutation_budget ${n} for this run, approval ${path.basename(app)}`);
}

/**
 * A359 (issue 338 C1): a mutation budget the user already approved for this exact plan is applied by the control plane, at the freeze and at every `handoff IMPLEMENTED` (each round of the
 * review loop starts there), so the reviewer never blocks on an approval already given. The amount is the approved review target when present, otherwise the plan need (criteria, `## Test review budget`). Inside a batch approval the cap still holds
 * (above it nothing is applied and the lead parks the task). No approval, no change. Returns true when the budget was raised.
 * @param {Context} ctx @param {string} id
 */
export function applyApprovedBudget(ctx, id) {
  const dir = runDir(ctx, id);
  const app = findApproval(ctx, id, 'mutation_budget', hashFile(`${dir}/PLAN.md`));
  if (app === null) return false;
  const n = BigInt(gateField(ctx, app, 'mutation_target') || mutantNeedFor(ctx, id));
  if (!(n > BigInt(mutationBudget(ctx, id)))) return false;
  const via = gateField(ctx, app, 'via_batch');
  if (via !== '' && !(n <= BigInt(gateField(ctx, app, 'cap') || '0'))) return false;
  applyRaise(ctx, id, n, app);
  ctx.out(`mutation budget raised to ${n} for ${id} (the user's approval, applied by the control plane)\n`);
  return true;
}

// ---- waive ---------------------------------------------------------------------------------------------------------------------------

/**
 * A361 (issue 338 C3): the waiver the user's message earned also becomes a standing one for every finding of it that was already there on the unchanged base (its rule, its
 * file and the file's content at the base are the key), so the same pre-existing finding is not asked again in another task, batch or run. Only an approval that came from
 * the user's own message counts (never a batch or delivery cover); SECRETS and SECURITY findings have no key.
 * @param {Context} ctx @param {string} id @param {string} rec @param {string[]} list @param {string} app the approval file @param {string} fid the finding the user's reply named
 */
function carryWaivers(ctx, id, rec, list, app, fid) {
  const src = gateField(ctx, app, 'source');
  if (gateField(ctx, app, 'answered_by') !== 'user' || (src !== 'prompt_capture' && src !== 'tty')) return;
  const msg = gateField(ctx, app, 'capture_id');
  if (msg === '' || gateField(ctx, app, 'standing') !== 'true') return;   // only when the user's reply said `standing`
  const named = approvalNorm(`${fid}\n`);
  for (const f of list) {
    const k = standingWaiverKey(ctx, id, rec, f);
    if (k === null) continue;
    if (addStanding(ctx, { scope: 'waiver', rule: k.rule, surface: k.surface, fp: k.fp, message: msg, origin: `${id} ${path.basename(app)}`, named })) ctx.out(`standing waiver recorded: ${k.rule} on ${k.surface} (kept for this project while that file and finding stay the same; revoke: agent.sh standing revoke ${k.rule})\n`);
  }
  // A380 (C3): a failed MEASURED visual item: one row per check, page or page kind and threshold, with the worst value the user waived (a worse value later is asked again)
  // A380 review: only the rows the user was shown. The request recorded the digest of the rows it listed (for the whole group); the rows rebuilt now from the report
  // must have the same digest, else the report changed between the request and this waiver (a wider glob, another page path) and nothing is kept
  const ms = measureRows(ctx, id, rec, list);
  if (ms.length === 0) return;
  const reqName = gateField(ctx, app, 'request');
  const shown = /^[0-9]+-request-[A-Za-z0-9._-]+\.yaml$/.test(reqName) ? gateField(ctx, `${approvalsDirOf(ctx, id)}/${reqName}`, 'measure_keep') : '';
  if (shown === '' || shown !== measureBinding(measureRows(ctx, id, rec, waiveGroupIds(ctx, rec, fid)))) {
    ctx.out('standing waiver of measured item(s) NOT kept: the visual report (its page kinds, paths or values) is not what the request showed you; the waiver is for this run only (ask again to keep it)\n');
    return;
  }
  for (const k of ms) {
    if (addStanding(ctx, { scope: 'measure', rule: k.rule, surface: k.surface, fp: k.fp, message: msg, origin: `${id} ${path.basename(app)}`, named, value: k.value })) {
      ctx.out(`standing waiver recorded: ${k.rule} ${k.threshold} on ${measureWhere(k.surface)} at a value no worse than ${k.value} (a worse value, another threshold or a page outside it is asked again; revoke: agent.sh standing revoke ${k.rule})\n`);
    }
  }
}

/**
 * A414: the open finding FID and the accepted deviation that covers it, or null (no open blocking finding of that id on the current content, or no cover).
 * @param {Context} ctx @param {string} id @param {string} fid0 @returns {{ fid: string, rec: string, dev: { question: string, answer: string, reason: string } } | null}
 */
function deviationTarget(ctx, id, fid0) {
  const fid = waiveCanon(ctx, id, fid0);
  let rec;
  try { rec = waiveTarget(ctx, id, fid); } catch (e) { if (e instanceof Error && e.name === 'ProoflineError') return null; throw e; }
  const dev = deviationCover(ctx, runDir(ctx, id), rec, fid);
  return dev === null ? null : { fid, rec, dev };
}

/** A423: the open finding FID and the accepted followups question that lists it, or null. @param {Context} ctx @param {string} id @param {string} fid0 */
function followupTarget(ctx, id, fid0) {
  const fid = waiveCanon(ctx, id, fid0);
  let rec;
  try { rec = waiveTarget(ctx, id, fid); } catch (e) { if (e instanceof Error && e.name === 'ProoflineError') return null; throw e; }
  const cover = followupCover(ctx, runDir(ctx, id), rec, fid);
  return cover === null ? null : { fid, rec, cover };
}

/**
 * A414: the waiver of a finding the user accepted as a known deviation. The record names the user's answer as its approval and the question's reason; `deviation` names the
 * question. No approval is consumed (the answer is the user's one decision for every finding of those deviations). @param {Context} ctx @param {string} id @param {string} dir
 * @param {string} rec @param {string} fid @param {{ question: string, answer: string, reason: string }} dev @param {boolean} [followup] A423: a follow-up note of the followups question
 */
function waiveByDeviation(ctx, id, dir, rec, fid, dev, followup = false) {
  const gate = gateField(ctx, rec, 'gate');
  mkdirSync(`${dir}/waivers`, { recursive: true });
  const n = nextNum(`${dir}/waivers`);
  // A423 (issue 426 AC-4): a follow-up note the user accepted in the followups question is the same kind of record, named as such
  const reason = followup ? `Accepted by the user as a follow-up note (${dev.question}): a narrower edge case or a case beyond the plan's sufficiency line, left for a later task` : `Known deviation accepted by the user (${dev.question}): ${dev.reason}`;
  const t = `finding: "${fid}"\ngate: "${gate}"\ngate_record: "${path.basename(rec)}"\ngate_record_sha256: "${hashFile(rec)}"\nfinding_key: "${findingWaiverKey(ctx, rec, fid)}"\nfingerprint: "${gateFingerprint(ctx)}"\nreason: ${oneLine(reason)}\napproval: "${dev.answer}"\n${followup ? `followup_question: "${dev.question}"\n` : `deviation: "${dev.question}"\n`}answered_by: "user"\nfollowup: "${followup ? 'note' : 'none'}"\ntimestamp: "${now().iso}"\n`;
  writeFileSync(`${dir}/waivers/${n}-${fid}.yaml`, latin1Buf(t));
  ctx.forget('file:');
  if (gatesEnforced(ctx, dir)) led(ctx, id, 'waive', '-', '-', `${ledgerToken(dir, `waivers/${n}-${fid}.yaml`)} ${fid} gate=${gate} ${followup ? 'followup' : 'deviation'}=${dev.question} reason=${oneLine(reason)}`);
  ctx.out(followup ? `waiver recorded: ${id} ${fid} (${gate}), a follow-up note the user accepted in ${dev.answer}; no approval was asked\n` : `waiver recorded: ${id} ${fid} (${gate}), a known deviation the user accepted in ${dev.answer}; no approval was asked\n`);
  return 0;
}

/** `waive ID FINDING-ID --reason TEXT [--group]` @param {Context} ctx @param {string[]} args */
export function waiveCommand(ctx, args) {
  const id = need(args, 0); let fid = need(args, 1);
  let reason = '';
  let group = false;
  for (let i = 2; i < args.length;) {
    if (args[i] === '--reason') { reason = args[i + 1] ?? ''; i += 2; } else if (args[i] === '--group') { group = true; i++; } else fail(`unknown waive argument: ${args[i]}`);
  }
  requireRun(ctx, id); requireLead(ctx); requireOpenRun(ctx, id);
  const dir = runDir(ctx, id);
  // A414: the user accepted this finding as a known deviation with one answer (the same gate and stable key, the answer sealed as the user's): the waiver needs no approval of
  // its own and carries the question's reason, so no --reason is needed; an approval that names the finding still wins (it is the more specific decision)
  if (!group) {
    const d = deviationTarget(ctx, id, fid);
    if (d !== null && findApproval(ctx, id, `waive:${d.fid}`, `${path.basename(d.rec)}@${hashFile(d.rec)}#${d.fid}`) === null) return waiveByDeviation(ctx, id, dir, d.rec, d.fid, d.dev);
    // A423 (issue 426 AC-4): exactly a finding the followups question listed, after the user's own "accept as follow-up notes" (never SECRETS or SECURITY: waiveTarget and followupCover refuse them)
    const fu = followupTarget(ctx, id, fid);
    if (fu !== null) return waiveByDeviation(ctx, id, dir, fu.rec, fu.fid, { ...fu.cover, reason: '' }, true);
  }
  if (!justificationOk(reason)) fail('waive requires a specific --reason (>=20 chars)');
  fid = waiveCanon(ctx, id, fid);
  const nowFp = gateFingerprint(ctx);
  const rec = waiveTarget(ctx, id, fid, nowFp);
  const gate = gateField(ctx, rec, 'gate');
  const rsha = hashFile(rec);
  const app = findApproval(ctx, id, `waive:${fid}`, `${path.basename(rec)}@${rsha}#${fid}`);
  if (app === null) fail(`waiving ${fid} needs the user's approval naming it: 'agent.sh request-approval ${id} waive:${fid}', relay, then 'agent.sh approve ${id} waive:${fid}'`);
  const rep = fid;
  const list = group ? waiveGroupIds(ctx, rec, fid) : [fid];
  // A402: the user's acceptance of the criteria a review cap left without a claim mutant never stands next to an open SECRETS or SECURITY finding (Core invariant 2)
  const nm = gate === 'REVIEW_TESTS' ? notMutatedFinding(ctx, rec) : null;
  if (nm !== null && list.includes(nm.id)) {
    // review round 2: the not-mutated row is waived alone, by its own approval: never in a group, never a group through it
    if (list.length !== 1) fail(`the not-mutated row ${nm.id} is accepted alone ('agent.sh waive ${id} ${nm.id}' without --group): a group would let its approval waive another finding, or another approval waive it`);
    const open = ['SECRETS', 'SECURITY'].filter((g) => gateStatus(ctx, dir, id, g) === 'fail');
    if (open.length > 0) fail(`the not-mutated criteria (${nm.id}) cannot be accepted while ${open.join(' and ')} fails: SECRETS and SECURITY are never waived and the acceptance does not cover them; fix them first, then ask again`);
  }
  for (const f of list) {
    mkdirSync(`${dir}/waivers`, { recursive: true });
    const n = nextNum(`${dir}/waivers`);
    const out = `${dir}/waivers/${n}-${f}.yaml`;
    let follow = 'none';
    if (ctx.config().get('review.waiver_followup', 'none') === 'task') {
      const fu = `${dir}/waivers/${n}-${f}.followup.md`;
      const rows = fileLines(ctx, rec).filter((l) => l.startsWith(`finding: ${f}|`)).map((l) => `${l.slice('finding: '.length)}\n`).join('');
      writeFileSync(fu, latin1Buf(`# Follow-up: waived finding ${f} of ${id}\n\n## Goal\n\nResolve the waived finding.\n\n## Context\n\nOrigin: ${id} (waived finding ${f})\n\n${rows}\nWaiver reason: ${reason}\n`));
      const adapter = ctx.config().get('tasks.adapter', 'markdown');
      if (adapterExists(ctx.controlRoot, adapter)) {
        const r = runTaskAdapter(ctx, adapter, ['followup', id, fu]);
        if (r !== null && r.stderr.length > 0) ctx.err(r.stderr.toString('latin1'));
        if (r === null || r.status !== 0) fail(`follow-up task creation failed via ${ctx.agents}/task-integrations/${adapter}.sh`);
        follow = r.stdout.toString('latin1').replace(/\n+$/, '');
      } else follow = 'pending';
    }
    const t = `finding: "${f}"\ngate: "${gate}"\ngate_record: "${path.basename(rec)}"\ngate_record_sha256: "${rsha}"\nfinding_key: "${findingWaiverKey(ctx, rec, f)}"\nfingerprint: "${nowFp}"\nreason: ${oneLine(reason)}\napproval: "${path.basename(app)}"\nanswered_by: "user"\nfollowup: "${follow}"\n${nm !== null && f === nm.id ? `not_mutated: "${nm.text.replace(/["\\]/g, '')}: not mutated, accepted by the user"\n` : ''}timestamp: "${now().iso}"\n`;
    writeFileSync(out, latin1Buf(t));
    ctx.forget('file:');
    if (gatesEnforced(ctx, dir)) led(ctx, id, 'waive', '-', '-', `${ledgerToken(dir, `waivers/${n}-${f}.yaml`)} ${f} gate=${gate} reason=${reason}`);
    if (!group) ctx.out(`waiver recorded: ${id} ${f} (${gate})\n`);
    if (nm !== null && f === nm.id) ctx.out(`REVIEW_TESTS: ${nm.text.replace(/ \((?:time cap(?: and mutation budget)?|mutation budget)\)/, '')}: not mutated, accepted by the user (${path.basename(app)}); the run goes on with the same cap\n`);
  }
  consumeApproval(ctx, id, app);
  carryWaivers(ctx, id, rec, list, app, fid);
  if (group) ctx.out(recordSurvivors(ctx, rec).some((s) => s.id === rep) ? `group waiver recorded: ${id} the ${list.length} surviving mutant(s) of ${path.basename(rec)} (${gate}), one approval: ${list.join(' ')}\n` : `group waiver recorded: ${id} ${rep} and ${list.length} finding(s) of the same rule (${gate}): ${list.join(' ')}\n`);
  return 0;
}

// ---- gate ----------------------------------------------------------------------------------------------------------------------------

/** `gate ID GATE pass|fail [ARTIFACT]` (the compatibility form): the role's report holds exactly one `Verdict:` line and the form on stdin names the summary. @param {Context} ctx @param {string[]} args */
export function gateCommand(ctx, args) {
  const id = need(args, 0); const gate = need(args, 1); const result = need(args, 2);
  let art = args[3] ?? '';
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  if (!validGateName(gate) || gate === 'SECRETS') fail(`invalid gate: ${gate} (SECRETS is recorded by 'agent.sh secret-scan')`);
  if (result !== 'pass' && result !== 'fail') fail(`invalid gate result: ${result} (want pass|fail)`);
  if (ctx.role === 'lead') fail('the lead can never record a gate verdict');
  if (ctx.role !== gateOwner(gate)) fail(`role ${ctx.role} may not record a ${gate} gate`);
  gatePreconditions(ctx, id, gate);
  if (art === '') art = gateDefaultArtifact(gate);
  if (notRunRelative(art)) fail(`artifact path must be run-relative: ${art}`);
  if (!artifactAllowed(ctx.role, 'gate', gateFocus(gate), art)) fail(`artifact ${art} is outside the paths of ${gate}: ${artifactPaths(ctx.role, 'gate', gateFocus(gate))}`);
  const report = fileText(ctx, `${dir}/${art}`);
  if (report === null || report.length === 0) fail(`${gate} gate requires the role's report ${art} in the run directory`);
  const lines = report.split('\n');
  if (lines.filter((l) => l.startsWith('Verdict:')).length !== 1) fail(`${art} must contain exactly one 'Verdict:' line`);
  const verdict = (lines.find((l) => l.startsWith('Verdict:')) ?? '').slice('Verdict:'.length).replace(/^ */, '').replace(/ /g, '');
  if (!((result === 'pass' && verdict === 'PASS') || (result === 'fail' && verdict === 'FAIL'))) fail(`${art} says 'Verdict: ${verdict === '' ? '<missing>' : verdict}' but the gate result is '${result}'`);
  const stdin = readStdin();
  const summary = fieldFromText(stdin, 'summary'); const findings = fieldFromText(stdin, 'findings'); const fscope = fieldFromText(stdin, 'fix_scope');
  if (!justificationOk(summary)) fail(`${gate} gate requires a specific summary (>=20 chars, not a stock phrase)`);
  /** @type {string[]} */ const rows = [];
  if (result === 'fail') {
    if (!justificationOk(findings)) fail('a failing gate requires specific findings (>=20 chars)');
    if (scopeEntryPaths(fscope).length === 0) fail('a failing gate requires fix_scope with at least one path (comma-separated paths the fix may touch)');
    let i = 0;
    // A475 fix round 1 (N5): a comma-separated element that holds a blank and is (before an optional `:line`) a frozen scope path stays one path, as a `target:` element does
    const sc = planScope(ctx, dir);
    const whole = (/** @type {string} */ t) => /[ \t]/.test(t) && sc.ok && authorizedPath(sc.rows, t.replace(/:[0-9]+(-[0-9]+)?$/, ''));
    const words = fscope.split(',').map((t) => t.replace(/^[ \t]+|[ \t]+$/g, '')).filter((t) => t !== '').flatMap((t) => (whole(t) ? [t] : expandWords(t, ctx.cwd)));
    for (const p of words) { i++; rows.push(`${gate}-${i}|blocking|${p}|${oneLine(findings)}|${art}`); }
  }
  writeGate(ctx, { id, gate, result, role: ctx.role, confidence: 'high', focus: gateFocus(gate), artifact: art, findings: rows, resultFile: '', fingerprint: gateFingerprint(ctx) });
  return 0;
}

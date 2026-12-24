// @ts-check
// Stage 4, package 4B: `handoff` (the ladder PLANNED -> IMPLEMENTING -> IMPLEMENTED -> CODE_DONE -> DONE) with everything only it uses: the approvals of
// the first step, the classification and defect-report checks, the fix bound, the scratch-worktree check, the language check of the run folder and the
// effective tier record. Messages, ordering of the checks and the writes are those of agent.sh 0.0.47 (the freeze consumes approvals, so does this).
import { buildRecord } from './buildrecord.mjs';
import { sha256 } from './hash.mjs';
import { now } from './clock.mjs';
import { planVerificationCommands } from './resultutil.mjs';
import { measureRequired, measureRun, realRunner } from './testmeasure.mjs';
import { controlPlaneGreen } from './greenrun.mjs';
import { verifyCommandTimeout } from './timeouts.mjs';
import { tmpdir } from 'node:os';
import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { ProoflineError, fail } from './errors.mjs';
import { findApproval } from './approvals.mjs';
import { consumeApproval, requireOpenRun } from './approve.mjs';
import { dbGuardCheck } from './dbguard.mjs';
import { contractProblem } from './contractdocs.mjs';
import { hashFile, knowledgeBaseNow } from './fingerprint.mjs';
import { approvedMeasureTargets, evidenceRepairCovers, perTestHintText } from './evidencerepair.mjs';
import { planTestsWithoutDurationOf } from './testreview.mjs';
import { ensurePlanningWindow } from './planningattest.mjs';
import { settleSpecialists } from './specialists.mjs';
import { recordSurvivors } from './survivors.mjs';
import { survivorsStopText } from './edgecases.mjs';
import { unchangedFindingsWaived, amendReopens, bindingHolds, currentBindings, resolveTopology, snapshotsOf, fixRoundsSpent, fixRoundsUsed, gateLatestFile, gateStatus, maxFixRounds, secretsFixRoundsUsed, notMutatedFinding, testReviewCap, testReviewCapReason, testReviewClock, testReviewMinutesCap, testReviewRounds, patchManifest, reopenedFindings, requiredGates, taskPatchFingerprint, verifyLifecycleGates, verifyMutationOwnership, verifyRequiredGates } from './gates.mjs';
import { git } from './git.mjs';
import { languageFailText, languageHitOfText, languageOwner, languageScanFiles } from './language.mjs';
import { ledgerAppend, verifySeal } from './ledger.mjs';
import { askQuestion } from './questions.mjs';
import { enforceTaskBranch, ledgerIf, setRunValue } from './lifecycle.mjs';
import { fieldFromText, justificationOk, led, must, readStdin } from './lifeutil.mjs';
import { BUILD_STEP, buildRecordMissing, buildRecordUnmakeable, fixAllowedPaths, fixScopeSiblings, fixScopeUnion, latestFindingFile, scopeEntryPaths } from './next.mjs';
import { amendableRunFile } from './reopen.mjs';
import { planMigrationShape, taskDefectError, taskDefectFixes } from './plancheck.mjs';
import * as proc from './proc.mjs';
import { applyApprovedBudget } from './gatecmd.mjs';
import { fileText, gateField, gatesEnforced, ledgerLines, ledgerRows, sectionKeyPresent, sectionValue, textLines, validTaskId } from './records.mjs';
import { requireRun, runDir } from './runs.mjs';
import { pathMatches } from './scope.mjs';
import { pipelineClass, pipelineClassValid, taskChangedPaths, tierEffective } from './signals.mjs';
import { controlChangeMessage, controlChanges } from './ctlcheck.mjs';
import { testSidePath } from './testpaths.mjs';
import { statusBlockUpdate } from './statusblock.mjs';
import { scanKnowledgeSecrets } from './commands/runcmds.mjs';
import { freshness, implementerUnfinished, verifyKnowledgeScope, verifyScope, verifyWorkerEvidence, workerEvidenceHowTo } from './commands/verify.mjs';
import { EXECUTABLE_CODE_DEFAULT } from './pathkind.mjs';
import { planDestructive } from './records.mjs';
import { asciiLower } from './shellglob.mjs';
import { isScratchWorktreeWin, isUnlinkedFolder, scratchChildName } from './pathin.mjs';
import { taskType } from './taskfile.mjs';
import { metricsRun } from './runend.mjs';
import { verifyCompletionReport } from './complreport.mjs';
import { fsAt } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** `paths_executable`: the paths of a list that match review.executable_code. @param {Context} ctx @param {string[]} paths */
export function pathsExecutable(ctx, paths) {
  const globs = ctx.config().get('review.executable_code', EXECUTABLE_CODE_DEFAULT);
  return paths.filter((p) => p !== '' && pathMatches(p, globs));
}

/** `verify_classification ID` (A31) @param {Context} ctx @param {string} id */
export function verifyClassification(ctx, id) {
  const dir = runDir(ctx, id);
  if (!gatesEnforced(ctx, dir) || !pipelineClassValid(pipelineClass(ctx, dir))) return;
  if (pipelineClass(ctx, dir) !== 'TRIVIAL') return;
  const hits = pathsExecutable(ctx, taskChangedPaths(ctx, dir));
  if (hits.length === 0) return;
  fail(`classification blocked: run ${id} is TRIVIAL but its diff changes executable code:${hits.map((h) => ` ${h}`).join('')}. TRIVIAL covers text and configuration only. Reclassify: write the evidence and QA plan the new class requires, 'agent.sh classify ${id} STANDARD' (or higher), then amend and 'agent.sh refreeze ${id} <AMENDMENT>'.`);
}

/** `task_defect_label TASK.md`: the first type or label word that makes the task a defect task. @param {Context} ctx @param {string} text */
function taskDefectLabel(ctx, text) {
  const words = ctx.config().get('review.defect_words', 'bug defect regression').split(/[ \t\n]+/).filter((w) => w !== '');
  const hit = (/** @type {string} */ s) => {
    const t = ` ${asciiLower(s)} `.replace(/[^a-z]+/g, ' ');
    for (const w of words) if (w !== '' && t.includes(` ${w} `)) return w;
    return '';
  };
  const ws = '[ \\t\\n\\v\\f\\r]';
  const reFmKey = new RegExp(`^${ws}*(type|kind|labels?)${ws}*:`);
  const reKey = new RegExp(`^${ws}*[*_]*(type|kind|labels?)[*_]*${ws}*:`);
  let c = false; let fm = false; let seen = false; let sec = '';
  for (const line of textLines(text)) {
    if (line.includes('<!--')) c = true;
    if (c) { if (line.includes('-->')) c = false; continue; }
    if (!fm && !seen && line === '---') { fm = true; continue; }
    if (fm && line === '---') { fm = false; continue; }
    if (line.startsWith('##')) seen = true;
    if (fm) { if (reFmKey.test(asciiLower(line))) { const x = hit(line); if (x !== '') return x; } continue; }
    if (reKey.test(asciiLower(line))) { const x = hit(line); if (x !== '') return x; }
    if (new RegExp(`^###?${ws}`).test(line)) {
      const h = asciiLower(line).replace(new RegExp(`^#+${ws}+`), '').replace(new RegExp(`${ws}+$`), '');
      sec = h === 'labels' || h === 'type' || h === 'suggested class' ? h : '';
      continue;
    }
    if (sec === 'labels' || sec === 'type' || sec === 'suggested class') { const x = hit(line); if (x !== '') return x; }
  }
  return '';
}

/** `verify_debug_result ID` (A35, A200, A202) @param {Context} ctx @param {string} id */
export function verifyDebugResult(ctx, id) {
  const dir = runDir(ctx, id);
  if (!gatesEnforced(ctx, dir) || !pipelineClassValid(pipelineClass(ctx, dir))) return;
  const task = fileText(ctx, `${dir}/TASK.md`);
  if (task === null) return;
  let hit = taskType(task) === 'bug' ? 'type: bug' : '';
  if (pipelineClass(ctx, dir) === 'TRIVIAL' && hit === '') return;
  if (hit === '') hit = taskDefectLabel(ctx, task);
  if (hit === '' && taskDefectFixes(task).length > 0) hit = 'decision: fix';
  if (hit === '') return;
  let has = false;
  try { has = readdirSync(`${dir}/reports`).some((n) => /^[0-9]{3}-debug\.md$/.test(n)); } catch { /* none */ }
  if (has) return;
  fail(`IMPLEMENTED blocked: the task is typed or labelled as a defect ('${hit}' in its type, labels, suggested class or a decision: fix entry) but there is no debug-proof result: write reports/NNN-debug.md with the debug-proof skill (reproduction, root cause, regression test) (this always works, also after freeze); an UNRELATED pre-existing defect must instead be declared under '## Pre-existing defects' as '- <path:symbol>: <what> -- decision: report' BEFORE freeze: after freeze that needs an amendment and a refreeze (maybe another plan approval), so prefer the debug report`);
}

/** A339: the temp folders a scratch worktree may be a direct child of: T (the POSIX rule, unchanged) and, on win32 only, TEMP, TMP and TMPDIR as the environment gives them @param {Context} ctx @param {string} t */
function tmpRoots(ctx, t) {
  return process.platform === 'win32' ? [t, ctx.env.TEMP, ctx.env.TMP, ctx.env.TMPDIR, tmpdir()] : [t];
}

/**
 * A327: the one scratch worktree the control plane removes itself: the evidence worktree a review role of THIS run makes, named by the role texts `$TMPDIR/verify-<ID>` or `$TMPDIR/verify-<ID>.<focus>` (a dot cannot occur in a task id, so run `LC` never matches the worktree of run `LC-2`),
 * a direct child of the temp folder and detached; since A357 a dirty one is removed too (the trials change it). Anything else (another name, a branch, a lock, a user's worktree) stays a blocker.
 * The removal is `git worktree remove --force` (one force: git still refuses a locked worktree).
 * @param {Context} ctx @param {string} id @param {string} t the temp folder @param {string} p the worktree path as git lists it
 */
function removeRunOwnedScratch(ctx, id, t, p) {
  if (id === '') return false;
  const base = scratchChildName(p, tmpRoots(ctx, t));
  if (base === null) return false;
  if (base !== `verify-${id}` && !base.startsWith(`verify-${id}.`)) return false;
  // the path is the string git registered; it must still be that real folder: not a link (a link swapped in could point at another registered worktree), with a plain `.git` file inside
  try {
    if (!lstatSync(p).isDirectory() || !lstatSync(`${p}/.git`).isFile()) return false;
    if (!isUnlinkedFolder(p)) return false;
  } catch { return false; }
  if (git(ctx, ['-C', p, 'symbolic-ref', '-q', 'HEAD']).status === 0) return false;
  // A357: the mutation trials of a review role leave changes in its evidence worktree (that is what the worktree is for): a dirty one is removed too, with a single --force (git
  // still refuses a LOCKED worktree and a path it does not know); the changes are the trial's, the evidence is in the role's report and results
  return git(ctx, ['worktree', 'remove', '--force', p]).status === 0;
}

/**
 * A327: the evidence worktree of ANOTHER run that is still open (a batch runs tasks side by side: T-2's QA made `$TMPDIR/verify-T-2.qa`, T-3's CODE_DONE must not be blocked by it, and the
 * control plane does not remove it either, it is not this run's). It is skipped only when ALL hold: a direct child of the temp folder and a real folder (no link, not nested), named
 * `verify-<X>` or `verify-<X>.<focus>` with X a valid task id other than this run's, detached, and X has a RUN.yaml (in the main tree, in its run worktree or here) whose state is not
 * terminal (DONE, FAILED, BLOCKED). Every other name, an X without an open run, a branch-attached worktree and a lookalike stay blockers.
 * @param {Context} ctx @param {string} id @param {string} t the temp folder @param {string} p the worktree path as git lists it @param {string} main the main tree
 */
function otherOpenRunEvidence(ctx, id, t, p, main) {
  const name = scratchChildName(p, tmpRoots(ctx, t));
  if (name === null) return false;
  const m = /^verify-([A-Za-z0-9_-]+)(?:\.[A-Za-z0-9_.-]+)?$/.exec(name);
  const other = m?.[1] ?? '';
  if (other === '' || other === id || !validTaskId(other)) return false;
  try {
    if (!lstatSync(p).isDirectory() || !lstatSync(`${p}/.git`).isFile()) return false;
  } catch { return false; }
  if (git(ctx, ['-C', p, 'symbolic-ref', '-q', 'HEAD']).status === 0) return false;
  for (const dir of [`${main}/.agents/runs/${other}`, `${main}/.agents/local/worktrees/${other}/.agents/runs/${other}`, `${ctx.root}/.agents/runs/${other}`]) {
    let has = false;
    try { has = statSync(`${dir}/RUN.yaml`).isFile(); } catch { /* none here */ }
    if (!has) continue;
    const st = sectionValue(ctx, dir, 'execution', 'state');
    if (st !== '' && !['DONE', 'FAILED', 'BLOCKED'].includes(st)) return true;
  }
  return false;
}

/**
 * Issue 370 item 4: remove the evidence worktrees of run ID only (`$TMPDIR/verify-<ID>` and `verify-<ID>.<focus>`, detached, real folders; the rule of `removeRunOwnedScratch`), for the
 * cancel of a batch. Returns the removed paths; a worktree of another run, another name or a branch is never touched. @param {Context} ctx @param {string} id @returns {string[]}
 */
export function removeEvidenceWorktrees(ctx, id) {
  const t = (ctx.env.TMPDIR || '/tmp').replace(/\/$/, '').replace(/^\/private/, '');
  /** @type {string[]} */ const gone = [];
  for (const p of git(ctx, ['worktree', 'list', '--porcelain']).out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9))) {
    if (removeRunOwnedScratch(ctx, id, t, p)) gone.push(p);
  }
  if (gone.length > 0) git(ctx, ['worktree', 'prune']);
  return gone;
}

/** `verify_no_scratch_worktrees` (A327: with the run id it removes this run's own clean, detached `verify-<ID>` evidence worktree itself) @param {Context} ctx @param {string} [id] */
export function verifyNoScratchWorktrees(ctx, id = '') {
  let t = (ctx.env.TMPDIR || '/tmp').replace(/\/$/, '');
  t = t.replace(/^\/private/, '');
  const list = git(ctx, ['worktree', 'list', '--porcelain']).out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
  const main = (list[0] ?? '').replace(/^\/private/, '');
  const rootN = ctx.root.replace(/^\/private/, '');
  let extra = '';
  for (const p of list) {
    const n = p.replace(/^\/private/, '');
    if (n === rootN) continue;
    if (n === main) continue;
    if (n.startsWith(`${main}/.agents/local/worktrees/`)) continue;
    if (n.startsWith(`${t}/`) || n.startsWith('/tmp/') || n.startsWith('/var/folders/') || isScratchWorktreeWin(p, list[0] ?? '', ctx.root, [ctx.env.TEMP, ctx.env.TMP, ctx.env.TMPDIR])) {
      if (removeRunOwnedScratch(ctx, id, t, p)) { ctx.out(`removed the run's own evidence worktree: ${p}\n`); continue; }
      if (otherOpenRunEvidence(ctx, id, t, p, main)) continue;
      extra += ` ${p}`;
    }
  }
  if (extra !== '') fail(`CODE_DONE blocked: scratch git worktrees created during the run are still registered:${extra}. A path '${t}/verify-${id}' or '${t}/verify-${id}.<focus>' is an evidence worktree of this run's review roles and not a question for the user: the lead removes it itself ('git worktree remove --force <path>', also when it holds changes: it is this run\'s own evidence copy) and runs CODE_DONE again. Any other path was not made by this run's roles (another name, another run's, or somebody's own worktree, maybe with work in it): ask the user before removing it`);
}

/** `verify_fix_bound ID` (A123) @param {Context} ctx @param {string} id */
export function verifyFixBound(ctx, id) {
  const dir = runDir(ctx, id);
  if (!gatesEnforced(ctx, dir)) return;
  const f = latestFindingFile(ctx, dir);
  if (f === '') return;
  const patch = taskPatchFingerprint(ctx, dir);
  if (patch === gateField(ctx, f, 'patch_sha256')) {
    // A434 (issue 446 AC-3): an artifact-only amend needs no tree change: only the gates it names run again, and only while the tree stays this one (gates.mjs artifactAmendCarry)
    if (gateField(ctx, f, 'result') === 'reopen' && gateField(ctx, f, 'artifact_only') === 'yes') return;
    const waived = unchangedFindingsWaived(ctx, dir, f, patch);
    if (waived !== '') return `waived_findings=${waived.slice(waived.lastIndexOf('/') + 1)}`;
    // A325: another exception is an evidence-only repair (worker-evidence GREEN rerun) of a finding that only says a plan test has no recorded duration; the sealed ledger holds its row
    if (evidenceRepairCovers(ctx, id, f, patch)) return;
    fail(`no application/test change since the finding in ${f.slice(f.lastIndexOf('/') + 1)}: a fix must change the tree before it can be re-reviewed. Only when every open finding says a plan test has no recorded duration: agent.sh worker-evidence ${id} GREEN rerun (the control plane re-runs the plan-listed commands and records the durations; a fix round, no gate pass)`);
  }
  const scope = fixScopeUnion(ctx, dir, f);
  if (scopeEntryPaths(scope).join('') === '*') return;
  const sib = fixScopeSiblings(ctx, dir, scope);
  const scoped = scopeEntryPaths(scope);
  /** @type {string[]} */ let before = [];
  try { before = textLines(readFileSync(`${f.replace(/\.yaml$/, '')}.manifest`, 'latin1')); } catch { /* the shell's cat fails and the pipeline goes on */ }
  const all = [...before, ...patchManifest(ctx, dir)].filter((l) => l !== '');
  /** @type {Map<string, number>} */ const count = new Map();
  for (const l of all) count.set(l, (count.get(l) ?? 0) + 1);
  const delta = [...new Set([...count].filter(([, n]) => n === 1).map(([l]) => (l.includes('|') ? l.slice(0, l.indexOf('|')) : l)))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const frozen = sectionValue(ctx, dir, 'freeze', 'scope_paths').split(',');
  let bad = '';
  for (const p of delta) {
    if (scoped.includes(p) || sib.includes(p)) continue;
    // A fix needs its regression test (tdd): a test path of the frozen scope is always inside the fix.
    // A456 T11: the test side of the one test-path rule (testpaths.mjs: the test globs, the project's ecosystem layouts and the test-data folders), not a list of its own
    if (frozen.includes(p) && testSidePath(ctx, p)) continue;
    bad += ` ${p}`;
  }
  if (bad !== '') fail(`fix changed paths outside the finding's fix_scope (${f.slice(f.lastIndexOf('/') + 1)}):${bad}\nallowed fix paths (finding paths plus frozen plan scope paths sharing an acceptance criterion with them):\n${fixAllowedPaths(ctx, id, dir).map((p) => `  ${p}`).join('\n')}\na path the plan never scoped needs the user's scope approval: the lead asks (agent.sh ask, D13 block), then amends PLAN.md and runs agent.sh refreeze`);
}

/**
 * A359: the test review loop is bounded by the plan (`## Test review budget` rounds, else test_trust.review_rounds). At the cap the gate stays failed and the run stops with one line;
 * the user's decision is asked once per round count through the question mechanism. A379: the minutes cap (`minutes`, else test_trust.review_minutes) closes the loop the same way,
 * counted by the control plane's clock from the loop's first recorded test review dispatch; asked once per round count and minutes cap.
 * @param {Context} ctx @param {string} id @param {string} dir
 */
function testReviewCapStop(ctx, id, dir) {
  const t = now().epoch;
  const why = testReviewCapReason(ctx, dir, id, t);
  if (why === '') return;
  const used = testReviewRounds(ctx, dir);
  const cap = testReviewCap(ctx, dir); const mcap = testReviewMinutesCap(ctx, dir);
  const mins = Math.floor(testReviewClock(ctx, dir, t).seconds / 60);
  const key = why === 'rounds' ? `rounds=${used}` : `minutes=${mcap} rounds=${used}`;
  const state = why === 'rounds' ? `after ${used} rounds (cap ${cap})` : `after ${mins} minutes of mutant work in the tests reviewer's own dispatches of this loop (cap ${mcap} minutes; ${used} of ${cap} rounds)`;
  // A402: the not-mutated row of the latest REVIEW_TESTS record (criteria a review cap left without a claim mutant) is accepted with ONE waiver of that row
  const last = gateLatestFile(ctx, dir, 'REVIEW_TESTS', '-');
  const nm = notMutatedFinding(ctx, last);
  // A408: the question lists each surviving mutant of the latest tests review by its finding id and one sentence; one approval of the first id covers exactly them
  const sv = recordSurvivors(ctx, last);
  const survivors = sv.length === 0 ? 'naming each mutant (a waiver of those specific mutants' : `listed here, with ONE waiver: approving waive:${sv[0].id} accepts exactly these ${sv.length} surviving mutant(s) and nothing else:${sv.map((x) => ` ${x.id}: ${x.text};`).join('')} (one reply of the user, recorded once with 'agent.sh waive ${id} ${sv[0].id} --group'`;
  const accept = nm === null ? '' : `; (d) accept the criteria left without a claim mutant (${nm.text}) once, by approving the waiver of ${nm.id} (they are recorded as not mutated, accepted by the user; a survivor, a claim killed only by an error, SECURITY and SECRETS are not covered)`;
  if (!ledgerRows(ctx, dir, 'test-review-cap').some((r) => r.detail === key)) {
    askQuestion(ctx, id, `QUESTIONS:\n1. test review cap reached: REVIEW_TESTS still fails ${state}. What now?\n   options: (a) continue with a larger cap (amend PLAN ## Test review budget ${why === 'rounds' ? 'rounds' : 'minutes'}, one scope approval); (b) accept the residual survivors in writing, ${survivors}; SECURITY and SECRETS are never waived); (c) stop the run${accept}\n   recommended: none (the user decides)\n`);
    ledgerAppend(dir, ctx.role, 'test-review-cap', '-', '-', key);
    ctx.forget('file:');
  }
  fail(`test review cap reached (${why === 'rounds' ? `${used} rounds, cap ${cap}` : `${mins} minutes, cap ${mcap} minutes`}): REVIEW_TESTS still fails; the question for the user is recorded ('agent.sh questions ${id}')`);
}

/** A423: the gates that fail on the current content are SECRETS alone (the fix round it opens is a SECRETS round). @param {Context} ctx @param {string} id @param {string} dir */
function secretsOnlyRound(ctx, id, dir) {
  const failing = requiredGates(ctx, dir).filter((g) => gateStatus(ctx, dir, id, g) === 'fail');
  return failing.length > 0 && failing.every((g) => g === 'SECRETS') && reopenedFindings(ctx, dir, id).length === 0;
}

/** `reopen_for_fix ID` @param {Context} ctx @param {string} id */
function reopenForFix(ctx, id) {
  const dir = runDir(ctx, id);
  testReviewCapStop(ctx, id, dir);
  const sv = survivorsStopText(ctx, id, dir);   // A433 (issue 447 AC-4)
  if (sv !== '') fail(sv);
  let any = false;
  for (const g of requiredGates(ctx, dir)) if (gateStatus(ctx, dir, id, g) === 'fail') any = true;
  // B4 (A353): after a terminal reopen the findings recorded before it still count for the unchanged content (no gate is dispatched only to record them again)
  if (!any && reopenedFindings(ctx, dir, id).length === 0) fail('no open gate finding on the current content: nothing to fix, and a run does not return to IMPLEMENTING without one');
  // A423 (issue 430 AC-6): the review rounds and the SECRETS rounds each have their bound
  const spent = fixRoundsSpent(ctx, dir);
  if (spent.kind !== '') fail(`${spent.text}: end the run with 'agent.sh terminate ${id} FAILED'${spent.kind === 'review' ? " (a refreeze with a new budget needs the user's 'budget' approval)" : ' (SECRETS is never waived)'}`);
  setRunValue(ctx, id, 'handoff', 'implemented_patch_sha256', 'PENDING');
  setRunValue(ctx, id, 'handoff', 'code_done_patch_sha256', 'PENDING');
}

/**
 * #265 package B (A275, AC-4, AC-5): at IMPLEMENTED the control plane runs the new and changed tests twice on the same commit (the GREEN commands that are a configured
 * command or an entry of the frozen plan's Verification commands) and compares exit status and duration with the configured tolerance. A stability finding stops the
 * handoff; nothing is retried. Budget findings and a retry configured in the project's own CI are reported, and one ledger row records what was measured.
 * @param {Context} ctx @param {string} id @param {string} patch the task patch fingerprint of the content being handed off
 */
function testMeasureAtImplemented(ctx, id, patch) {
  if (ctx.role !== 'lead' && ctx.role !== 'implementer') return;
  const dir = runDir(ctx, id);
  // A stability block is latched in the sealed ledger for the content it was found on (the task patch hash; the commit is NOT part of it, so an empty commit, an amend or a rebase with the same patch cannot clear it): running IMPLEMENTED again on the same content
  // cannot clear it, only a change of the content does (a rerun that happens to pass is not evidence of a stable test).
  // The token also holds the plan's listed Verification commands (sorted): an amendment that swaps the listed command is a different measurement, so it runs the double run again.
  const token = `patch=${sha256(Buffer.from(`${patch}\n${[...planVerificationCommands(ctx, id)].sort().join('\n')}`, 'utf8'))}`;
  if (ledgerRows(ctx, dir, 'test-measure-block').some((r) => r.detail === token)) {
    fail('IMPLEMENTED blocked: the new tests were found unstable on exactly this content (the ledger records it). A second run on the same tree proves nothing: change the content (fix the test, then commit or edit) and record IMPLEMENTED again');
  }
  // A358 (B9): the control plane runs the plan-listed commands once itself and records the plan-named tests' durations; only a failing listed command refuses here
  const controlGreen = controlPlaneGreen(ctx, id, patch);
  // A325: a plan-named test with no recorded duration would be a blocking REVIEW_TESTS finding after every other gate was spent; refuse it here, before anything is measured or recorded, back to the implementer
  // (only a `- measure:` exception the user approved, A285, excuses a test: the same decision the review uses)
  if (measureRequired(ctx, id)) {
    const excused = approvedMeasureTargets(ctx, id);
    const lacking = planTestsWithoutDurationOf(ctx, id).filter((n) => !excused.includes(n));
    // A343: a name that appears in none of the task's changed files is not a test title: the plan wording is probably wrong, and re-recording GREEN cannot help
    const texts = patchManifest(ctx, runDir(ctx, id)).map((l) => l.slice(0, l.indexOf('|'))).filter((p) => p !== '').map((p) => asciiLower(fileText(ctx, fsAt(ctx.root, p)) ?? ''));
    const absent = lacking.filter((n) => !texts.some((t) => t.includes(n)));
    const wrongWording = absent.length > 0 ? ` NOTE: ${absent.map((n) => `"${n}"`).join(', ')} is not found as text in the files this task changed. If re-recording GREEN with the project test command (or a plan-listed command) still produces no duration for ${absent.length === 1 ? 'this name' : 'these names'}, the plan wording is probably wrong (a ## Tests bullet must start with the quoted test name, as the test file titles it, before the dash; a code span or a sentence is not a name). Remedy, from IMPLEMENTING: write amendments/<NNN>.md, edit PLAN.md so the bullet quotes the real test title, run agent.sh refreeze ${id} <NNN>.md; the new plan hash voids the worker evidence, so record RED and GREEN again, then IMPLEMENTED (only an amendment that just adds existing test files to ## Sibling tests keeps the earlier records, A403). The GREEN rerun applies only after a REVIEW_TESTS failure` : '';
    if (lacking.length > 0) fail(`IMPLEMENTED blocked: the plan names ${lacking.map((n) => `"${n}"`).join(', ')} and no recorded GREEN duration matches. Back to the implementer: re-run the plan-listed Verification command (or the project test command) and re-record GREEN with the duration of EVERY plan-named test read from the real output (agent.sh worker-evidence ${id} GREEN pass), then record IMPLEMENTED again. ${perTestHintText(ctx)}. In a fix round for a REVIEW_TESTS finding of exactly this kind, with the tree unchanged, agent.sh worker-evidence ${id} GREEN rerun does the re-recording (the control plane runs the plan-listed commands and reads the durations itself)${wrongWording}`);
  }
  const m = measureRun(ctx, id, { runner: realRunner(ctx, verifyCommandTimeout(ctx.config())), controlGreen, reuseClean: true });
  for (const c of m.stableKept) ctx.err(`note: not run twice again: \`${c}\` was run twice cleanly earlier in this run and nothing but prose documents changed since (A419)\n`);
  for (const f of m.budgetFindings) ctx.err(`finding: ${f}\n`);
  for (const r of m.retries) ctx.err(`note: the project's own configuration retries a test (reported, proofline never retries): ${r}\n`);
  for (const c of m.supersededBy) ctx.err(`note: superseded: the earlier GREEN command \`${c.command}\` is not plan-listed or pinned, but later GREEN records (${c.by.join(', ')}) with an allowed command give a duration to every test it claimed (A336)\n`);
  for (const c of m.notRun) ctx.err(`note: not run twice: \`${c}\` is neither a configured command nor an entry of the plan's Verification commands (list the command that runs the new tests there to have it double-run)\n`);
  ledgerIf(ctx, id, 'test-measure', '-', '-', `tests=${m.tests.length} double_run=${m.ran.length + m.stableKept.length} not_run=${m.notRun.length} budget_findings=${m.budgetFindings.length} stability_findings=${m.stability.length} blockers=${m.blockers.length} retries=${m.retries.length} greens=${m.greenCount}${m.stableKept.length > 0 ? ` kept_stable=${m.stableKept.length}` : ''}`);
  if (m.clean !== '') ledgerIf(ctx, id, 'test-measure-clean', '-', '-', m.clean);
  if (m.stability.length > 0) {
    ledgerIf(ctx, id, 'test-measure-block', '-', '-', token);
    fail(`IMPLEMENTED blocked: ${m.stability.join('; ')}. The new tests must give the same outcome and about the same duration on every run: find the cause (shared state, order, a real wait, the clock, randomness) and fix the test; there is no retry`);
  }
  // A DURATIONS block comes from the GREEN evidence, not from the content under test: it is not latched, re-recording GREEN with the real durations clears it.
  if (m.durationBlocks.length > 0) fail(`IMPLEMENTED blocked: ${m.durationBlocks.join('; ')}. Re-record the GREEN evidence with the durations read from the real run output (agent.sh worker-evidence ${id} GREEN pass), then record IMPLEMENTED again`);
  if (m.blockers.length > 0) fail(`IMPLEMENTED blocked: ${m.blockers.join('; ')}`);
}

/** `build_record_auto ID` (handoff IMPLEMENTED, lead) @param {Context} ctx @param {string} id */
function buildRecordAuto(ctx, id) {
  if (ctx.role !== 'lead') return;
  const why = buildRecordUnmakeable(ctx);
  if (why !== '') { ctx.err(`MISSING STEP (lead): ${why}. Do: ${BUILD_STEP(id)}\n`); return; }
  if (!buildRecordMissing(ctx)) return;
  const r = buildRecord(ctx, 'run', '', id);
  if (r.status === 0) ctx.err(`build record made for the implemented tree (agent.sh build-record ${id} show)\n`);
  else ctx.err(`MISSING STEP (lead): the build record of this tree could not be made (see agent.sh build-record ${id} run); the handoff is not blocked, but the reviewers and the verifier have no record to read. Fix what it reports (a missing install, secret or env file), then run agent.sh build-record ${id} run\n`);
}

/** `verify_run_language ID` @param {Context} ctx @param {string} id */
export function verifyRunLanguage(ctx, id) {
  const dir = runDir(ctx, id);
  /** @type {string[]} */ const files = [];
  /** @param {string} d @param {boolean} top */
  const walk = (d, top) => {
    let names;
    try { names = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const full = `${d}/${e.name}`;
      if (e.isDirectory()) { if (top && (e.name === 'dispatch' || e.name === 'scratch' || e.name === 'gates')) continue; walk(full, false); continue; }
      if (!e.isFile() && !statOk(full)) continue;
      if (!/\.(md|yaml|json)$/.test(e.name) || e.name.startsWith('dispatch-') || e.name === 'LEDGER.log') continue;
      files.push(full);
    }
  };
  walk(dir, true);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  // A434: the artifact of a record an artifact-only amend replaced is history, like the gate records (never edited, never scanned again); the artifact of a record that decides a gate now is scanned.
  // A451: a copy under reports/snapshots/ is history only while its bytes are the ones its name was made from (`<sha12>-`): an edited copy is scanned again
  // (review round 1) and only while no current gate record binds it in any way: as its artifact, as unsupported evidence or as a file its result cites
  const { current, replaced } = artifactRecords(ctx, dir, id);
  const bindings = currentBindings(ctx, dir, id);
  const boundNow = (/** @type {string} */ rel) => bindings.some((b) => bindingHolds(dir, b, rel));
  const intact = (/** @type {string} */ rel) => { const m = /^reports\/snapshots\/([0-9a-f]{12})-/.exec(rel); return m === null || hashFile(`${dir}/${rel}`).slice(0, 12) === m[1]; };
  const hits = languageScanFiles(ctx, files.filter((f) => { const rel = f.slice(dir.length + 1); return !replaced.has(rel) || current.has(rel) || boundNow(rel) || !intact(rel); }));
  if (hits.length === 0) return;
  // A434 (issue 446 AC-2), A451 (issue 487 AC-3): every hit names the way to DONE for the kind of file it is, with the command; nobody edits a hashed copy in place
  const hitRels = hits.map((h) => h.replace(/:[0-9]+$/, '').slice(`.agents/runs/${id}/`.length));
  const lead = resolveTopology(ctx, dir) === 'standalone';
  const way = hitRels.map((rel) => languageWay(ctx, dir, id, rel, current, bindings, hitRels, lead)).filter((w) => w !== '');
  const owners = hits.filter((h) => !current.has(h.replace(/:[0-9]+$/, '').slice(`.agents/runs/${id}/`.length)));
  const base = languageFailText(hits.join(' '), owners);
  fail(way.length === 0 ? base : `${base}. ${way.join('. ')}`);
}

/**
 * A451 (issue 487 AC-3): the way to DONE for one run file the language check refused, by the kind of file: the hashed artifact of a current gate record (A434), a file such a record
 * binds another way (the report its artifact snapshots, evidence its result cites), a run report, a submitted version of one, a worker-evidence record, any other run file.
 * @param {Context} ctx @param {string} dir @param {string} id @param {string} rel run-relative @param {Map<string, string>} current @param {ReturnType<typeof currentBindings>} bindings
 * @param {string[]} hitRels every refused file @param {boolean} lead whether the lead records the worker evidence itself (standalone)
 */
function languageWay(ctx, dir, id, rel, current, bindings, hitRels, lead) {
  const p = `.agents/runs/${id}/${rel}`;
  const tail = `agent.sh handoff ${id} IMPLEMENTED (no code change); agent.sh secret-scan ${id}`;
  const amend = (/** @type {string} */ reason, /** @type {string} */ instr) => `ask the user to authorize an artifact-only amend, then printf 'reason: ${reason}\\nfix_scope: ${p}\\nfix_instruction: ${instr}\\nauthorized_by: <the user's words>\\n' | agent.sh amend ${id}`;
  const rec = current.get(rel);
  if (rec !== undefined) {
    const g = gateField(ctx, rec, 'gate'); const fc = gateField(ctx, rec, 'focus'); const role = gateField(ctx, rec, 'role');
    return `${p} is the hashed artifact of gates/${rec.slice(rec.lastIndexOf('/') + 1)} (gate ${g}${fc === '' ? '' : ` focus ${fc}`}), written by the ${role} role: it is never edited in place (an edit makes the gate stale and a gate cannot be recorded in CODE_DONE). The way to DONE: ask the user to authorize an artifact-only amend, then printf 'reason: <what is wrong in the report>\\nfix_scope: ${p}\\nfix_instruction: the ${role} role writes the ${g}${fc === '' ? '' : ` ${fc}`} report again in English and submits it\\nauthorized_by: <the user's words>\\n' | agent.sh amend ${id}; agent.sh handoff ${id} IMPLEMENTED (no code change); agent.sh secret-scan ${id}; dispatch the ${role} role for ${g}${fc === '' ? '' : ` --focus ${fc}`}; then CODE_DONE, the completion report and DONE (the other gates keep their records while the tree is unchanged)`;
  }
  const kind = amendableRunFile(rel);
  // (review round 1) a worker-evidence record whose refused text is outside `expected_failure` (the command, the target, a test name of test_durations: what the record proves) is
  // written again by no command: the rewrite takes the expected failure only, and a new record does not remove this one
  if (/^worker-evidence\/(RED|GREEN|REFACTOR|FIX)-[0-9]+\.yaml$/.test(rel)) {
    const rest = (fileText(ctx, `${dir}/${rel}`) ?? '').split('\n').filter((l) => !l.startsWith('expected_failure: ')).join('\n');
    if (kind !== 'evidence' || languageHitOfText(ctx, `${dir}/${rel}`, rest) !== 0) return `${p} is a worker-evidence record that holds the non-English text in what it proves (its command, its target or a test name of test_durations), not only in expected_failure: no command writes those fields again (the rewrite of a record takes the expected failure only, and recording the phase again leaves this record in the run). Put the hit to the user with agent.sh ask ${id}`;
  }
  const bound = bindings.filter((b) => bindingHolds(dir, b, rel));
  const evidenceStep = () => { const n = rel.slice('worker-evidence/'.length, -'.yaml'.length); const ph = n.slice(0, n.indexOf('-'));
    return `the ${lead ? 'lead' : 'implementer role'} writes the expected failure again: printf 'rewrite: ${n}\\nexpected_failure: <what failed, in English>\\n' | agent.sh worker-evidence ${id} ${ph} fail (only expected_failure is written again; the command, the target, the scope snapshot and the hashes stay, and the replaced record is kept beside it by its hash)`; };
  if (bound.length > 0) {
    const gates = bound.map((b) => { const g = gateField(ctx, b.rec, 'gate'); const fc = gateField(ctx, b.rec, 'focus'); return `gates/${b.rec.slice(b.rec.lastIndexOf('/') + 1)} (gate ${g}${fc === '' ? '' : ` focus ${fc}`}, the ${gateField(ctx, b.rec, 'role')} role)`; }).join(', ');
    return `${p} is bound by ${gates} (the report its hashed artifact was made from, or evidence its result cites): it changes only when that gate focus runs again. The way to DONE: ${amend('<what is wrong in the file>', 'the owner role writes the file again in English and the named gate focus runs again')}; ${kind === 'evidence' ? `${evidenceStep()}; ` : ''}${tail}; dispatch the role of each named gate focus again; then CODE_DONE, the completion report and DONE (the other gates keep their records while the tree is unchanged)`;
  }
  const end = 'then CODE_DONE, the completion report and DONE (no gate focus is redone: every gate keeps its record while the tree is unchanged; SECRETS runs again as after every amend)';
  if (kind === 'report') {
    const role = languageOwner(p);
    return `${p} is a run report that no gate record binds. The way to DONE without a code change: ${amend('<what is wrong in the report>', `the ${role} role writes the report again in English and submits it`)}; dispatch the ${role} role, which writes the report again and submits it (agent.sh submit ${id} --result DONE --artifact ${rel} --report <file>; an earlier submitted version under reports/snapshots/ is never edited and becomes history); ${tail}; ${end}`;
  }
  if (kind === 'snapshot') {
    // the report it was made from is refused too: the amend of that report makes this copy history
    if (hitRels.some((r) => r !== rel && amendableRunFile(r) === 'report' && snapshotsOf(r).test(rel))) return '';
    return `${p} is a submitted version of a report that no current gate record binds: it is never edited. The way to DONE without a code change: ${amend('<what is wrong in the submitted version>', 'no file changes: the submitted version stays as it is and becomes history')}; ${tail}; ${end}`;
  }
  if (kind === 'evidence') return `${p} is a worker-evidence record that no gate record binds. The way to DONE without a code change: ${amend('<what is wrong in the record>', `the ${lead ? 'lead' : 'implementer role'} writes the record again in English`)}; ${evidenceStep()}; ${tail}; ${end}`;
  if (rel === 'COMPLETION_REPORT.md') return `${p} is the lead's completion report: no amend is needed. The lead writes it again in English, publishes it again (agent.sh publish-completion-report ${id}) and runs agent.sh handoff ${id} DONE`;
  return `${p} is not a run report, a worker-evidence record or a file a gate record binds, so the artifact-only amend does not take it (agent.sh amend ${id} refuses the path). A file of the frozen plan (PLAN.md, QA_PLAN.md, EVIDENCE.md) changes only through agent.sh amend ${id} with plan_change: yes, an amendment file and agent.sh refreeze ${id} <NNN>.md, after which every gate runs again; any other record has no command that writes it again: put the hit to the user with agent.sh ask ${id}`;
}

/**
 * A434: the artifacts of the gate records that decide each required gate focus now (path -> record), and the artifacts an artifact-only amend named (the records it replaced).
 * @param {Context} ctx @param {string} dir @param {string} id @returns {{ current: Map<string, string>, replaced: Set<string> }}
 */
function artifactRecords(ctx, dir, id) {
  /** @type {Map<string, string>} */ const current = new Map(); /** @type {Set<string>} */ const replaced = new Set();
  if (!gatesEnforced(ctx, dir)) return { current, replaced };
  for (const b of currentBindings(ctx, dir, id)) if (b.artifact !== '') current.set(b.artifact, b.rec);
  for (const r of amendReopens(ctx, dir)) if (gateField(ctx, r, 'artifact_only') === 'yes') for (const a of gateField(ctx, r, 'redo_artifacts').split(',')) if (a !== '') replaced.add(a);
  return { current, replaced };
}

/** @param {string} f */
function statOk(f) { try { return statSync(f).isFile(); } catch { return false; } }

/** `tier_record ID`: the effective tier, recorded when it rose (lead only). @param {Context} ctx @param {string} id */
export function tierRecord(ctx, id) {
  const dir = runDir(ctx, id);
  const t = tierEffective(ctx, dir);
  if (ctx.role === 'lead' && sectionKeyPresent(ctx, dir, 'pipeline', 'tier') && sectionValue(ctx, dir, 'pipeline', 'tier') !== t) {
    const prev = sectionValue(ctx, dir, 'pipeline', 'tier');
    setRunValue(ctx, id, 'pipeline', 'tier', t);
    led(ctx, id, 'tier', prev, t, 'effective tier');
  }
  return t;
}

/** `implement_approvals ID` (K-6): the approval files the first step consumes. @param {Context} ctx @param {string} id */
function implementApprovals(ctx, id) {
  const dir = runDir(ctx, id);
  requireTaskDefects(ctx, id);
  const plan = fileText(ctx, `${dir}/PLAN.md`);
  if (planDestructive(plan) !== 'yes') return [];
  const ph = hashFile(`${dir}/PLAN.md`);
  const a = findApproval(ctx, id, 'destructive', ph);
  if (a === null) fail(`PLAN.md declares a destructive data change: a destructive approval bound to the frozen PLAN.md is required before IMPLEMENT ('agent.sh request-approval ${id} destructive'; relay it, the runtime records the user's reply; a refreeze drops an earlier approval)`);
  const out = [a];
  if (planMigrationShape(ctx, dir) === 'single_step') {
    const b = findApproval(ctx, id, 'single_step', ph);
    if (b === null) fail(`PLAN.md '## Data' declares single_step: yes: a destructive migration without expand/contract steps needs the user's explicit single-step approval bound to the frozen PLAN.md before IMPLEMENT ('agent.sh request-approval ${id} single_step')`);
    out.push(b);
  }
  return out;
}

/** `require_task_defects ID` (A105) @param {Context} ctx @param {string} id */
export function requireTaskDefects(ctx, id) {
  const e = taskDefectError(ctx, runDir(ctx, id));
  if (e !== '') fail(`TASK.md ## Pre-existing defects (A105): ${e}. List each defect the request does not ask for as '- <path:symbol>: <what> -- decision: report' (left unchanged, named in the completion report); 'decision: fix' only when the user asked for it in their own words, and then the user's scope approval ('agent.sh request-approval ${id} scope') is needed. A delegated answer such as 'use your recommended option' never makes a defect fix requested`);
}

/**
 * B4 (A353) `handoff ID IMPLEMENTED --re-review` (the lead; the reason on stdin): the run goes back to IMPLEMENTED on the very tree a gate rejected, so the gate can review it again without a code change (the finding was
 * judged wrong, or only evidence or a non-code input changed). Nothing is skipped: the handoff checks all hold, only the "a fix must change the tree" bound is replaced by this form, which needs a recorded finding on
 * unchanged content, a reason of at least 20 characters, and is allowed once per finding record (a second look at the same finding needs a change). The sealed ledger row of the handoff names the finding and the reason.
 * @param {Context} ctx @param {string} id @param {string} dir @param {string} current @param {string} patch @returns {string} the detail of the ledger row
 */
function reReviewCheck(ctx, id, dir, current, patch) {
  if (!gatesEnforced(ctx, dir)) fail('--re-review needs the lifecycle_gates policy');
  if (current !== 'IMPLEMENTING') fail(`--re-review returns an IMPLEMENTING run to IMPLEMENTED on an unchanged tree (the handoff is ${current}; in IMPLEMENTED a gate can simply be recorded again)`);
  const f = latestFindingFile(ctx, dir);
  if (f === '') fail('--re-review: the run holds no recorded finding to review again');
  const name = f.slice(f.lastIndexOf('/') + 1);
  if (patch !== gateField(ctx, f, 'patch_sha256')) fail(`--re-review: the tree changed since the finding in ${name}; run 'agent.sh handoff ${id} IMPLEMENTED' without --re-review`);
  const reason = fieldFromText(readStdin(), 'reason');
  if (!justificationOk(reason)) fail("--re-review requires a specific 'reason:' on stdin (>=20 chars: why the same tree deserves another review)");
  testReviewCapStop(ctx, id, dir);
  const used = fixRoundsUsed(ctx, dir); const max = maxFixRounds(ctx, dir);
  if (used + 1 > max) fail(`--re-review counts as a fix round and the rounds are used (${used} of max_fix_rounds ${max}): a further review of the same tree needs a change of the tree, or end the run with 'agent.sh terminate ${id} FAILED'`);
  if (ledgerRows(ctx, dir, 'handoff:IMPLEMENTED').some((r) => r.detail.includes(`re-review finding=${name} `))) fail(`--re-review was already used for ${name}: a second review of the same finding needs a change of the tree`);
  return `re-review finding=${name} reason=${reason.replace(/[\n\r]/g, ' ').slice(0, 200)}`;
}

/**
 * A496 (issue 547): work whose last implementer dispatch recorded no DONE is not IMPLEMENTED, even when every scope path has a RED and GREEN (a path may still lack a criterion).
 * A tree that is unchanged since its latest finding was IMPLEMENTED before (waived findings, a re-review, an artifact-only amend), so nothing on it is half done.
 * @param {Context} ctx @param {string} id @param {string} dir @param {string} patch
 */
function refuseUnfinished(ctx, id, dir, patch) {
  const open = implementerUnfinished(ctx, dir);
  if (open.state === '') return;
  const f = latestFindingFile(ctx, dir);
  if (f !== '' && gateField(ctx, f, 'patch_sha256') === patch) return;
  fail(`IMPLEMENTED blocked: the last implementer dispatch recorded no DONE (${open.state === 'stopped' ? 'it stopped without a result' : `${open.state}, ${open.file}`}), so the work is unfinished and no gate may run on it. Keep the change and dispatch the implementer again (agent.sh next ${id}); it continues from the tree and submits DONE`);
}

/** `record_handoff ID PHASE` @param {Context} ctx @param {string} id @param {string} phase @param {boolean} [reReview] */
export function recordHandoff(ctx, id, phase, reReview = false) {
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  enforceTaskBranch(ctx, id); requireOpenRun(ctx, id);
  if (!['IMPLEMENTING', 'IMPLEMENTED', 'CODE_DONE', 'DONE'].includes(phase)) fail('invalid handoff phase');
  if (reReview && phase !== 'IMPLEMENTED') fail('--re-review belongs to handoff IMPLEMENTED only');
  const allowKnowledge = phase === 'DONE';
  must(freshness(ctx, id));
  must(verifyScope(ctx, id, allowKnowledge));
  verifySeal(ctx, id, dir);
  const patch = taskPatchFingerprint(ctx, dir);
  const current = sectionValue(ctx, dir, 'handoff', 'state');
  if (phase !== 'IMPLEMENTING') {
    // A472 (issue 507): a control-plane file of the run worktree whose bytes on disk differ from the main tree's, and that the plan scope does not name, is refused
    const changed = controlChanges(ctx, dir);
    if (changed.length > 0) fail(controlChangeMessage(`${phase} blocked`, changed));
  }
  let detail = '';
  /** @type {string[]} */ let approvals = [];
  const illegal = () => fail(`illegal handoff transition: ${current} -> ${phase}`);
  switch (phase) {
    case 'IMPLEMENTING':
      if (current === 'PLANNED') { if (gatesEnforced(ctx, dir)) approvals = implementApprovals(ctx, id); }
      else if (current === 'IMPLEMENTING') { /* nothing */ } else if (current === 'IMPLEMENTED') {
        if (!gatesEnforced(ctx, dir)) illegal();
        if (ctx.role !== 'lead') fail('only the lead may reopen implementation after a gate finding (diagnosis comes first)');
        reopenForFix(ctx, id);
        // A423 (issue 430 AC-4): a round that only SECRETS opened is a SECRETS fix round, recorded apart, so the review rounds are not spent on it
        detail = secretsOnlyRound(ctx, id, dir) ? `secrets_fix_round=${secretsFixRoundsUsed(ctx, dir)}` : `fix_round=${fixRoundsUsed(ctx, dir)}`;
      } else illegal();
      break;
    case 'IMPLEMENTED':
      if (current !== 'IMPLEMENTING' && current !== 'IMPLEMENTED') illegal();
      if (current === 'IMPLEMENTING') settleSpecialists(ctx, id, 'close');   // B2/B11: a running specialist is named; a window whose close timed out is closed here
      verifyClassification(ctx, id);
      dbGuardCheck(ctx, id);
      verifyDebugResult(ctx, id);
      // A332: the refusal of the handoff names the recording command and the folder (the standalone verify-worker-evidence command keeps its recorded text)
      try { must(verifyWorkerEvidence(ctx, id)); } catch (e) {
        if (e instanceof ProoflineError && e.message.startsWith('worker-evidence verification failed:')) throw new ProoflineError(`${e.message}. To fix: ${workerEvidenceHowTo(id)}`, e.exitCode, e.code);
        throw e;
      }
      if (current === 'IMPLEMENTING') refuseUnfinished(ctx, id, dir, patch);
      testMeasureAtImplemented(ctx, id, patch);
      if (gatesEnforced(ctx, dir)) applyApprovedBudget(ctx, id);   // A359
      ensurePlanningWindow(ctx, dir, id);
      verifyMutationOwnership(ctx, dir, id, true);
      if (reReview) detail = reReviewCheck(ctx, id, dir, current, patch); else detail = verifyFixBound(ctx, id) ?? '';
      buildRecordAuto(ctx, id);
      setRunValue(ctx, id, 'handoff', 'implemented_patch_sha256', patch);
      setRunValue(ctx, id, 'handoff', 'code_done_patch_sha256', 'PENDING');
      break;
    case 'CODE_DONE':
      if (current !== 'IMPLEMENTED' && current !== 'CODE_DONE') illegal();
      if (sectionValue(ctx, dir, 'handoff', 'implemented_patch_sha256') !== patch) fail('CODE_DONE blocked: the application tree changed since IMPLEMENTED');
      verifyClassification(ctx, id);
      dbGuardCheck(ctx, id);
      verifyNoScratchWorktrees(ctx, id);
      if (sectionValue(ctx, dir, 'execution', 'awaiting_input') === 'true') fail(`CODE_DONE blocked: questions are pending ('agent.sh questions ${id}')`);
      if (gatesEnforced(ctx, dir)) {
        verifyMutationOwnership(ctx, dir, id);
        verifyRequiredGates(ctx, dir, id, 'reuse', 'CODE_DONE blocked');
      }
      setRunValue(ctx, id, 'handoff', 'code_done_patch_sha256', patch);
      // A424 (issue 429 AC-3): the knowledge documents of the plan scope as the gates passed them; the knowledge step may add to them without making a gate stale
      if (gatesEnforced(ctx, dir) && current !== 'CODE_DONE') { const kb = knowledgeBaseNow(ctx, dir); const own = new Set(patchManifest(ctx, dir).map((x) => x.slice(0, x.lastIndexOf('|')))); if (kb.length > 0) led(ctx, id, 'knowledge-base', '-', '-', kb.map(([p, n, h]) => `${p}@${n}:${h}${own.has(p) ? ':owned' : ''}`).join(' ')); }
      settleSpecialists(ctx, id, 'clean');   // B2: a window file of a stopped specialist is stale now
      break;
    default: // DONE
      if (current !== 'CODE_DONE' && current !== 'DONE') illegal();
      if (sectionValue(ctx, dir, 'handoff', 'code_done_patch_sha256') !== patch) fail('DONE blocked: CODE_DONE stale or missing');
      dbGuardCheck(ctx, id);
      verifyRunLanguage(ctx, id);
      must(verifyKnowledgeScope(ctx, id));
      { const why = contractProblem(ctx, id, dir); if (why !== '') fail(`DONE blocked: ${why}`); }   // A497
      scanKnowledgeSecrets(ctx, id);
      verifyLifecycleGates(ctx, id);
      if (sectionKeyPresent(ctx, dir, 'completion_report', 'required')) {
        const ks = sectionValue(ctx, dir, 'execution', 'knowledge_state');
        if (ks !== 'KNOWLEDGE_DONE' && ks !== 'not_applicable') fail("DONE blocked: knowledge transaction not recorded complete (see 'agent.sh knowledge-done')");
        verifyCompletionReport(ctx, id);
      }
  }
  setRunValue(ctx, id, 'handoff', 'state', phase);
  for (const a of approvals) consumeApproval(ctx, id, a);
  if (phase === 'CODE_DONE') setRunValue(ctx, id, 'execution', 'state', 'CODE_DONE');
  if (gatesEnforced(ctx, dir)) {
    led(ctx, id, `handoff:${phase}`, current, phase, detail);
    if (phase === 'IMPLEMENTED' || phase === 'CODE_DONE') tierRecord(ctx, id);
  }
  if (phase === 'DONE' && current !== 'DONE') metricsRun(ctx, id, 'done');
  if (phase === 'CODE_DONE') statusBlockUpdate(ctx, id, 'code-done');
  ctx.out(`handoff recorded: ${id} ${phase}${detail !== '' ? ` (${detail})` : ''}\n`);
  return 0;
}

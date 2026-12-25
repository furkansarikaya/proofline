// @ts-check
// `next`: the deterministic next step of a run (agent.sh 6878-7062). The state machine reads the records once (RUN.yaml, the gate records,
// the ledger, the plan), asks the shared library for the gate states and prints the `task=`, `state=`, `handoff=`, `next=`, `reason=`,
// `note=`, `missing_step=`, `finding=` and `fix_path=` lines the lead and the hooks parse. It removes stale dispatch markers like the shell.
import { TRAILER_SETTLED_SHORT } from './committrailer.mjs';
import { worktreeConfigNote } from './configmain.mjs';
import { advisoryDue } from './advisory.mjs';
import { buildRecord } from './buildrecord.mjs';
import { asciiLower } from './shellglob.mjs';
import { existsSync, lstatSync, readdirSync, statSync } from 'node:fs';
import { batchApproval, pendingRequest } from './approvals.mjs';
import { ciProgress } from './deliver.mjs';
import { contractProblem, contractWay, movedContractDocs } from './contractdocs.mjs';
import { knowledgeProblems } from './knowledge.mjs';
import { evidenceGapNotice, implementerUnfinished, unfinishedNotice, workerEvidenceHowTo, workerEvidenceMissing } from './commands/verify.mjs';
import { approvalWaitO, effectiveMutationBudget, restoreApprovalKind, reviewMutantTarget } from './approve.mjs';
import { readMutationSlots } from './testreviewresults.mjs';
import { amendAccepts } from './reopen.mjs';
import { ProoflineError } from './errors.mjs';
import { gateFingerprint, hashFile } from './fingerprint.mjs';
import {
  findingWaived, fixRoundsSpent, fixRoundsUsed, gateBlockingRows, gateDeps, gateFocus, gateFocusStatus, gateLatestFile, gateNames, gateOwner, gateSatisfied, gateStatus, gatesDirOf, maxSecretsFixRounds, reReviewRows, reopenedFindings, secretsFixRoundsUsed,
  perfMeasurementCarried, requiredGates, currentGateRecord, brokenResultRecords, gateRecordWay, gateResultFileNotes, resultFileAmendWay, resultFileNote, reviewBudgetAboveDefaults, riskNotRerun, riskUnsupported, taskPatchFingerprint, movedPlanPaths, unsupportedLabel, gateBoundToContract, validGateFile,
  unchangedFindingsWaived, notMutatedFinding, testReviewCapReason,
} from './gates.mjs';
import { inRanges, readSetDelta, recordCellLines, visualRerunScope } from './rerunscope.mjs';
import { inKnowledgeScope } from './scope.mjs';
import { followupNext, survivorsNext } from './edgecases.mjs';
import { budgetNote, inflightDispatch, inflightParts, removeMarkers, staleMarkers } from './dispatch.mjs';
import { boundNames, listNames } from './ledger.mjs';
import { specialistsOf } from './specialists.mjs';
import { isFile } from './paths.mjs';
import { languageScanFiles } from './language.mjs';
import { afterFrontMatter } from './taskfile.mjs';
import { assumptionBlocked, assumptionShapeErrors, planMigrationShape, scopeTestReadersLine, taskDefectError, taskDefectFixes } from './plancheck.mjs';
import * as proc from './proc.mjs';
import { fileLines, fileText, gateField, gatesEnforced, ledgerRows, planDestructive, planScope, planSectionPresent, sectionKeyPresent, sectionValue, textLines, WS } from './records.mjs';
import { activeRun, knownControlArtifact, requireRun, runDir } from './runs.mjs';
import { dependencyNeed, displayRestoreProbe, restoreAsked, restoreState } from './deprestore.mjs';
import { evidenceExemptNotes, pipelineClass, pipelineClassValid, pipelineNeeds, pipelineValue, riskGateFocuses, riskMissingFlags, runAutonomy, tierEffective } from './signals.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** `[ -e F ]` @param {string} f */
function exists(f) { try { statSync(f); return true; } catch { return false; } }
/** @param {string} s */
function reEsc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
/** `$(...)`: trailing newlines removed. @param {string} s */
function sub(s) { return s.replace(/\n+$/, ''); }

// ---- approvals (the part `next` needs; the writers stay with the shell) ---------------------------------------------------------

/** `kind_slug` @param {string} k */
const kindSlug = (k) => k.replace(/:/g, '-');

/** `safe_state_file FILE` for a file inside the run: a regular single-link file on a symlink-free path. @param {Context} ctx @param {string} f */
function safeStateFile(ctx, f) {
  try { const l = lstatSync(f); if (l.isSymbolicLink() || !l.isFile() || l.nlink !== 1) return false; } catch { return false; }
  let d = f.slice(0, f.lastIndexOf('/'));
  if (d !== ctx.root && !d.startsWith(`${ctx.root}/`)) return false;
  while (d !== ctx.root) {
    if (!d.startsWith(`${ctx.root}/`)) return false;
    try { if (lstatSync(d).isSymbolicLink()) return false; } catch { return false; }
    d = d.slice(0, d.lastIndexOf('/'));
  }
  return true;
}

/** `find_approval ID KIND BOUND`: the newest unconsumed approval with that binding, or ''. @param {Context} ctx @param {string} id @param {string} kind @param {string} bound */
function findApproval(ctx, id, kind, bound) {
  const dir = runDir(ctx, id);
  const ad = `${dir}/approvals`;
  let all = listNames(ad, new RegExp(`^[0-9]{3}-${reEsc(kindSlug(kind))}\\.yaml$`)).sort().reverse();
  if (all.length && gatesEnforced(ctx, dir)) all = boundNames(ctx, dir, 'approvals', 'approval$', all.slice().reverse()).sort().reverse();
  for (const n of all) {
    const f = `${ad}/${n}`;
    if (!safeStateFile(ctx, f)) continue;
    if (gateField(ctx, f, 'consumed') === 'false' && gateField(ctx, f, 'bound') === bound) return f;
  }
  return '';
}

/** `latest_request ID KIND`: the newest request file, or ''. @param {Context} ctx @param {string} id @param {string} kind */
function latestRequest(ctx, id, kind) {
  const ad = `${runDir(ctx, id)}/approvals`;
  const all = listNames(ad, new RegExp(`^[0-9]{3}-request-${reEsc(kindSlug(kind))}\\.yaml$`)).sort();
  return all.length ? `${ad}/${all[all.length - 1]}` : '';
}

// ---- the findings of a failing gate ------------------------------------------------------------------------------------------------

/** `fix_path_control ID PATH` (A127): only the run's own files. @param {Context} ctx @param {string} id @param {string} p */
function fixPathControl(ctx, id, p) {
  if (p.startsWith(`.agents/runs/${id}/`)) return knownControlArtifact(ctx, id, p);
  if (['PLAN.md', 'VERIFY.md', 'TASK.md', 'RUN.yaml', 'LEDGER.log', 'QA_PLAN.md', 'QA_REPORT.md', 'EVIDENCE.md', 'COMPLETION_REPORT.md'].includes(p)) return knownControlArtifact(ctx, id, `.agents/runs/${id}/${p}`);
  return false;
}

/** The blocking rows of a record split like `IFS='|' read -r _ _ path text _`. @param {Context} ctx @param {string} rec @returns {Array<[string, string]>} */
function blockingRows(ctx, rec) {
  /** @type {Array<[string, string]>} */ const out = [];
  for (const l of fileLines(ctx, rec)) {
    if (!/^finding: [^|]*\|blocking\|/.test(l)) continue;
    const f = l.split('|');
    out.push([f[2] ?? '', f[3] ?? '']);
  }
  return out;
}

/** `visual_row_text` @param {string} t */
const visualRowText = (t) => asciiLower(t).includes('reviews/visual-proof/');

/** `finding_plan_rows ID GATE_FILE` @param {Context} ctx @param {string} id @param {string} rec */
function findingPlanRows(ctx, id, rec) {
  let n = 0;
  for (const [path, text] of blockingRows(ctx, rec)) {
    if (text.startsWith('UNSUPPORTED ') || text.startsWith('risk signal ')) continue;
    if (visualRowText(text)) continue;
    if (fixPathControl(ctx, id, path.replace(/:[^]*$/, ''))) n++;
  }
  return n;
}

/** `finding_visual_rows GATE_FILE` @param {Context} ctx @param {string} rec */
function findingVisualRows(ctx, rec) {
  let n = 0;
  for (const [, text] of blockingRows(ctx, rec)) {
    if (text.startsWith('UNSUPPORTED ') || text.startsWith('risk signal ')) continue;
    if (visualRowText(text)) n++;
  }
  return n;
}

/** `grep -Ec RE` over a record's lines. @param {Context} ctx @param {string} rec @param {RegExp} re */
function countRows(ctx, rec, re) { return fileLines(ctx, rec).filter((l) => re.test(l)).length; }

/** `latest_finding_file ID` @param {Context} ctx @param {string} dir */
export function latestFindingFile(ctx, dir) {
  let hit = '';
  for (const n of gateNames(ctx, dir)) {
    const f = `${gatesDirOf(dir)}/${n}`;
    if (!gateBoundToContract(ctx, dir, f)) continue;
    const r = gateField(ctx, f, 'result');
    // B4 (A353): a terminal reopen (reopened_from) is not itself a finding: the fix round of a reopened run follows the findings recorded before it
    if (r === 'reopen' && gateField(ctx, f, 'reopened_from') !== '') continue;
    if (r === 'reopen' || r === 'fail') hit = f;
  }
  return hit;
}

/** `scope_entry_paths LIST`: the paths of a comma list. @param {string} list @returns {string[]} */
export function scopeEntryPaths(list) {
  return list.split(',').map((x) => x.replace(new RegExp(`^${WS}*`), '').replace(new RegExp(`${WS}*$`), '').replace(/:[^]*$/, '')).filter((x) => x !== '');
}

/** `fix_scope_union ID FILE` @param {Context} ctx @param {string} dir @param {string} ff */
export function fixScopeUnion(ctx, dir, ff) {
  let scope = gateField(ctx, ff, 'fix_scope');
  if (gateField(ctx, ff, 'result') === 'fail') {
    const fp = gateField(ctx, ff, 'fingerprint');
    for (const n of gateNames(ctx, dir)) {
      const o = `${gatesDirOf(dir)}/${n}`;
      if (gateField(ctx, o, 'result') === 'fail' && gateField(ctx, o, 'fingerprint') === fp) scope = `${scope},${gateField(ctx, o, 'fix_scope')}`;
    }
  }
  return scope;
}

/** `fix_scope_siblings ID SCOPE`: the plan-scope paths sharing a criterion with a path of the list. @param {Context} ctx @param {string} dir @param {string} scope */
export function fixScopeSiblings(ctx, dir, scope) {
  const ip = new Set(scopeEntryPaths(scope));
  const rows = planScope(ctx, dir).rows.map(([p, c]) => [p.includes('|') ? p.slice(0, p.indexOf('|')) : p, p.includes('|') ? p.slice(p.indexOf('|') + 1).split('|')[0] : c.split('|')[0]]);
  const crit = (/** @type {string} */ s) => s.split(',').map((c) => c.replace(new RegExp(`${WS}`, 'g'), ''));
  /** @type {Set<string>} */ const want = new Set();
  for (const [p, c] of rows) if (ip.has(p)) for (const x of crit(c)) want.add(x);
  return rows.filter(([, c]) => crit(c).some((x) => want.has(x))).map(([p]) => p);
}

/** `fix_allowed_paths ID` (A123) @param {Context} ctx @param {string} id @param {string} dir @returns {string[]} */
export function fixAllowedPaths(ctx, id, dir) {
  const ff = latestFindingFile(ctx, dir);
  if (ff === '') return [];
  const sc = fixScopeUnion(ctx, dir, ff);
  if (scopeEntryPaths(sc).join('') === '*') return ['*'];
  const all = [...new Set([...scopeEntryPaths(sc), ...fixScopeSiblings(ctx, dir, sc)])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return all.filter((p) => !fixPathControl(ctx, id, p));
}

/** `fix_paths_lines ID` @param {Context} ctx @param {string} id @param {string} dir @returns {string} */
function fixPathsLines(ctx, id, dir) {
  const ff = latestFindingFile(ctx, dir);
  if (ff === '' || gateField(ctx, ff, 'result') !== 'fail') return '';
  return fixAllowedPaths(ctx, id, dir).map((p) => `fix_path=${p}\n`).join('');
}

// ---- lines about the gates ------------------------------------------------------------------------------------------------------

/** `gate_report_ids ID GATE [FOCUS]`: the finding ids of a gate's current records (UNSUPPORTED rows excluded), sorted unique. @param {Context} ctx @param {string} dir @param {string} g @param {string} [focus] */
export function gateReportIds(ctx, dir, g, focus) {
  const fl = focus !== undefined && focus !== '' ? [focus] : ['-', ...riskGateFocuses(ctx, dir, g)];
  /** @type {string[]} */ const ids = [];
  for (const fc of fl) {
    const f = gateLatestFile(ctx, dir, g, fc);
    if (f === '') continue;
    for (const l of fileLines(ctx, f)) {
      const m = /^finding: ([^|]*)\|[a-z]*\|[^|]*\|([^|]*)\|/.exec(l);
      if (m && !`${m[1]}|${m[2]}`.includes('|UNSUPPORTED ')) ids.push(m[1]);
    }
  }
  return [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** `friction_count ID KIND`: the friction notes of one kind in the ledger ('' when there is no ledger, like `grep -c` on a missing file). @param {Context} ctx @param {string} dir @param {string} kind */
export function frictionCount(ctx, dir, kind) {
  if (!exists(`${dir}/LEDGER.log`)) return '';
  const noted = ledgerRows(ctx, dir, 'friction-note').filter((r) => r.detail === kind).length;
  // C8e: the workarounds the control plane saw count as proofline_bug next to the notes the lead wrote
  return String(noted + (kind === 'proofline_bug' ? observedWorkarounds(ctx, dir).total : 0));
}

/**
 * C8e (issue 338, R2-27): the workarounds the control plane sees itself, from the ledger of the run: a stray the lead
 * discarded (`discard-untracked`), a mutation budget raised by hand (`raise-budget`) and a worktree removed with `--force` (`forced-removal`). A typed answer (`answered_by=lead`) is not counted: the ledger row of a lead's answer to an assumption is the same, and the report names those "by an assumption". A friction note is what the lead chose to write
 * (and the retros found none); these rows are written by the commands themselves, so a run that needed them cannot show `proofline_bug 0`. Hand edits and SendMessage patches are not seen here.
 * @param {Context} ctx @param {string} dir @returns {{ discards: number, budgetRaises: number, forcedRemovals: number, total: number }}
 */
export function observedWorkarounds(ctx, dir) {
  const discards = ledgerRows(ctx, dir, 'discard-untracked').length;
  const budgetRaises = ledgerRows(ctx, dir, 'raise-budget').length;
  const forcedRemovals = ledgerRows(ctx, dir, 'forced-removal').length;
  return { discards, budgetRaises, forcedRemovals, total: discards + budgetRaises + forcedRemovals };
}

/** `friction_reminder ID` @param {Context} ctx @param {string} id @param {string} dir */
function frictionReminder(ctx, id, dir) {
  return `note=FRICTION (A200): if you got past a proofline limit in this run with a workaround (a script error, a refusal that was wrong for a legitimate step, a gate or hook you had to route around, a hand edit), record it now: agent.sh friction-note ${id} proofline_bug (proofline_bug notes so far: ${frictionCount(ctx, dir, 'proofline_bug')}). The completion report lists the count; a workaround without a note is lost to the friction report.\n`;
}

/** `unsupported_next ID` @param {Context} ctx @param {string} id @param {string} dir */
function unsupportedNext(ctx, id, dir) {
  const all = riskUnsupported(ctx, dir);
  if (!all.length) return '';
  let out = '';
  for (const [k, v, t, e] of all) {
    out += `next=${unsupportedLabel(v)} ${k}: ${t.replace(/^UNSUPPORTED /, '')}${e !== '' ? ` (evidence: ${e})` : ''} -> list it in COMPLETION_REPORT.md '## Unsupported Checks' as '- ${k}: <reason>; not proven: <what>'\n`;
  }
  return `${out}next=surface these unsupported checks to the user in your reply: they were not proven, never passed\n`;
}

/** `not_rerun_next ID` @param {Context} ctx @param {string} id @param {string} dir */
function notRerunNext(ctx, id, dir) {
  let out = '';
  for (const l of riskNotRerun(ctx, dir)) {
    const w = l.replace(/ [^]*$/, '');
    out += `next=NOT_RERUN ${w}: not reproduced proof -> list it in COMPLETION_REPORT.md on its own line: '- ${w}: not reproduced (NOT_RERUN)'\n`;
  }
  for (const g of requiredGates(ctx, dir)) {
    const ids = gateReportIds(ctx, dir, g).join(' ');
    if (ids !== '') out += `next=gate ${g} findings to name in COMPLETION_REPORT.md (on a line that also names ${g}, e.g. '- ${g}: <id> <severity> <what>'): ${ids}\n`;
  }
  return out;
}

/** `batch_member ID`: the task belongs to the approved batch (A200: the lead then goes on by itself after CODE_DONE and DONE). @param {Context} ctx @param {string} id */
export function batchMember(ctx, id) {
  if (batchApproval(ctx) === null) return false;
  return textLines(fileText(ctx, `${ctx.sharedMain()}/.agents/local/batch/order.tsv`) ?? '').some((l) => l.split('\t')[0] === id);
}

/** `batch_continue_note` after `batch_member`. @param {Context} ctx @param {string} id */
function batchContinueNote(ctx, id) {
  if (!batchMember(ctx, id)) return '';
  return `note=BATCH (A200): ${id} belongs to the approved batch. Do NOT stop at this state and do NOT hand the user a "Next step"; write ONE status line ("${id}: <state>, <what runs now>, next: <task>") and go on: finish the knowledge step (never ask where a note goes: agent.sh knowledge-done ${id} with no page records the safe default and a suggestion to the user, A291), the report and DONE, then agent.sh batch-next (its NEXT: deliver covers the delivery with batch-cover, never a question). ${TRAILER_SETTLED_SHORT} During a wait of a minute or more (a CI run, a dispatch) write one status line, then wait.\n`;
}

/** The first open question of a run as `<N>: <its first line>` (backticks dropped, 120 bytes at most), or ''. @param {Context} ctx @param {string} d */
function openQuestionGist(ctx, d) {
  /** @type {string[]} */ let names = [];
  try { names = readdirSync(`${d}/questions`, { encoding: 'latin1' }).filter((n) => /^[0-9]{3}\.md$/.test(n)).sort(); } catch { return ''; }
  for (const n of names) {
    if (existsSync(`${d}/questions/${n.slice(0, -3)}.answer.md`)) continue;
    const first = (afterFrontMatter(fileText(ctx, `${d}/questions/${n}`) ?? '').find((l) => l.trim() !== '') ?? '').replace(/`/g, '').trim().slice(0, 120);
    return `${n.slice(0, 3)}: ${first}`;
  }
  return '';
}

/** `build_record_unmakeable`: the reason, or '' when a build record can be made. @param {Context} ctx */
export function buildRecordUnmakeable(ctx) {
  return configEmptyCmds(ctx) ? 'commands.build and commands.test are empty, so no build record can be made for this tree and the reviewers and the verifier have none to read' : '';
}

/** `[ -z "$(cfg_cmds commands.build)$(cfg_cmds commands.test)" ]` @param {Context} ctx */
function configEmptyCmds(ctx) {
  const cfg = ctx.config();
  return sub(cfg.cmds('commands.build').join('\n')) + sub(cfg.cmds('commands.test').join('\n')) === '';
}

/** `build_record_missing`: the build record script says exit 3 (no finished record for this tree). @param {Context} ctx */
export function buildRecordMissing(ctx) {
  return !configEmptyCmds(ctx) && buildRecord(ctx, 'show').status === 3;
}

export const BUILD_STEP = (/** @type {string} */ id) => `proofline doctor --commands   (finds the commands, proves each by one run and asks the user ONE question; the user's yes writes only the proven ones; then agent.sh build-record ${id} run). If the user declines, say in the completion report that no build or test was recorded`;

// ---- the state machine ------------------------------------------------------------------------------------------------------------

/**
 * `next_step ID`: appends the lines of `next` to `emit`.
 * @param {Context} ctx @param {string} id @param {(text: string) => void} emit
 */
export function nextStep(ctx, id, emit) {
  // A333: a long answer repeats its first step as the last line, so `agent.sh next | tail -N` cannot lose it (the lead once cut a fix round's handoff line).
  // Only an answer of more than TAIL_ECHO_OVER lines gets it: every recorded short answer (tests/core/golden/next-order.txt) stays as it is.
  /** @type {string[]} */ const chunks = [];
  nextStepLines(ctx, id, (t) => { chunks.push(t); emit(t); });
  const text = chunks.join('');
  const lines = text.split('\n').filter((l) => l !== '');
  if (lines.length <= TAIL_ECHO_OVER) return;
  const first = lines.find((l) => l.startsWith('next='));
  if (first !== undefined) emit(`NEXT: ${first.slice(5)}\n`);
}

/** An answer of more lines than this repeats its first `next=` step as a last `NEXT:` line (A333). */
const TAIL_ECHO_OVER = 13;

/** @param {Context} ctx @param {string} id @param {(text: string) => void} emit */
function nextStepLines(ctx, id, emit) {
  requireRun(ctx, id);
  const d = runDir(ctx, id);
  const st = sectionValue(ctx, d, 'execution', 'state');
  const hs = sectionValue(ctx, d, 'handoff', 'state');
  emit(`task=${id}\nstate=${st}\nhandoff=${hs}\n`);
  const o = (/** @type {string} */ m) => emit(`next=${m}\n`);
  const r = (/** @type {string} */ m) => emit(`reason=${m}\n`);
  if (st === 'FAILED' || st === 'BLOCKED') { o(`report the evidence, then: agent.sh cleanup ${id}`); r(`run is terminal (${st})`); return; }
  if (sectionValue(ctx, d, 'execution', 'awaiting_input') === 'true') {
    emit(`waiting for the user: ${id}: ${openQuestionGist(ctx, d) || 'a question is open'}${batchMember(ctx, id) ? ' (the other tasks of the batch go on first: agent.sh batch-next)' : ''}\n`);
    o(`agent.sh questions ${id}`); o(`relay verbatim and ask the user to answer in their next message (the prompt hook records it when it matches an accepted form; a typed agent.sh answer ${id} <N> is recorded as yours)`); r("a question is pending (a specialist's NEEDS_INPUT or the lead's ask)"); return;
  }
  const stale = staleMarkers(ctx, d);
  const fly = inflightDispatch(ctx, d);
  if (fly) {
    const fp = inflightParts(fly);
    o(`wait: dispatch.sh ${id} ${fp.role} in flight (pid ${fp.pid}; others may be too, see dispatch/*.running); do not start other work on this step and do not read its log or result until the command returns; never end your turn while it runs: wait for the pid in a bounded wait loop and repeat it (DISPATCH.md, A227)`);
    r('a dispatch is running (A124)');
    emit(budgetNote(ctx, d));
    removeMarkers(d, stale);
    return;
  }
  // the markers are removed only when the command finishes here (a hand-over to the shell finds them still there)
  if (stale.length) emit(`note=stale dispatch marker removed: ${stale.join(' ')}\n`);
  emit(worktreeConfigNote(ctx));   // A468
  states(ctx, id, d, st, hs, emit, o, r);
  removeMarkers(d, stale);
}

/**
 * The part of `next_step` after the dispatch check.
 * @param {Context} ctx @param {string} id @param {string} d @param {string} st @param {string} hs
 * @param {(t: string) => void} emit @param {(m: string) => void} o @param {(m: string) => void} r
 */
function states(ctx, id, d, st, hs, emit, o, r) {
  const cls = pipelineClass(ctx, d);
  if (!pipelineClassValid(cls)) {
    o(`agent.sh classify ${id} <TRIVIAL|STANDARD|COMPLEX|CRITICAL> [review]`);
    r('run is not classified (TRIVIAL is text and configuration only; a plan that changes code or adds tests is STANDARD or higher)');
    return;
  }
  if (sectionKeyPresent(ctx, d, 'repository', 'task_branch')) {
    const b = sectionValue(ctx, d, 'repository', 'task_branch');
    if (b === '' || b === 'PENDING') { o(`agent.sh branch ${id}`); r('task branch not established'); return; }
  }
  if (sectionValue(ctx, d, 'baseline', 'status') !== 'captured') { o(`agent.sh baseline ${id}`); r('baseline not captured'); return; }
  if (!freezeHashPresent(ctx, d)) { preFreeze(ctx, id, d, cls, emit, o, r); return; }
  switch (hs) {
    case 'PLANNED': planned(ctx, id, d, o, r); break;
    case 'IMPLEMENTING': implementing(ctx, id, d, o, r, emit); break;
    case 'IMPLEMENTED': implemented(ctx, id, d, emit, o, r); break;
    case 'CODE_DONE': codeDone(ctx, id, d, emit, o, r); break;
    case 'DONE': done(ctx, id, d, emit, o, r); break;
    default: break;
  }
}

/** `freeze_hash_present` @param {Context} ctx @param {string} d */
export function freezeHashPresent(ctx, d) {
  let inside = false;
  const re = new RegExp(`^${WS}*(task|evidence|plan|policy)_sha256: "[0-9a-f][0-9a-f]`);
  for (const l of fileLines(ctx, `${d}/RUN.yaml`)) {
    if (l === 'freeze:') { inside = true; continue; }
    if (inside && new RegExp(`^[^ \\t\\n\\v\\f\\r]`).test(l)) return false;
    if (inside && re.test(l)) return true;
  }
  return false;
}

/** The plan step: everything before the freeze. @param {Context} ctx @param {string} id @param {string} d @param {string} cls @param {(t: string) => void} emit @param {(m: string) => void} o @param {(m: string) => void} r */
function preFreeze(ctx, id, d, cls, emit, o, r) {
  const cfg = ctx.config();
  if (pipelineNeeds(ctx, d, 'evidence') === 'yes' && !isFile(`${d}/EVIDENCE.md`)) {
    o(`dispatch.sh ${id} explorer (one per bounded assignment, at most ${pipelineValue(ctx, cls, 'max_explorers')}); then consolidate EVIDENCE.md`); r('EVIDENCE.md missing'); return;
  }
  // A200: the plan step is the time to fix empty verification commands
  if (configEmptyCmds(ctx)) emit('note=commands.build and commands.test are empty: run proofline doctor --commands (it finds them, proves each by one run and asks the user once; the PLAN Verification commands and the build record need them; this run does not wait for it)\n');
  if (!isFile(`${d}/PLAN.md`)) { o('write PLAN.md (plan-contract)'); r('PLAN.md missing'); return; }
  const plan = fileText(ctx, `${d}/PLAN.md`);
  if (pipelineNeeds(ctx, d, 'architect') === 'yes' && !planSectionPresent(plan, 'Architecture')) { o(`dispatch.sh ${id} architect (PLAN.md ## Architecture)`); r(`the ${cls} pipeline needs an Architecture section`); return; }
  // A78: a risk signal of the planned scope (or the diff so far) without its PLAN.md flag: the design role declares it
  const mf = riskMissingFlags(ctx, d)[0];
  if (mf) {
    const [n, , p, fl] = mf;
    o(`dispatch.sh ${id} ${cfg.get(`risk.${n}.design_role`, 'architect')} (declare ${fl} in PLAN.md for risk signal ${n}: ${p}; see agent.sh pipeline ${id})`);
    r(`risk signal ${n} without its plan flag ${fl} (A78): after IMPLEMENT it is a blocking finding`); return;
  }
  if (pipelineNeeds(ctx, d, 'qa') === 'yes' && !isFile(`${d}/QA_PLAN.md`)) { o(`dispatch.sh ${id} qa (QA_PLAN.md)`); r('QA_PLAN.md missing'); return; }
  const ph = hashFile(`${d}/PLAN.md`);
  if (planMigrationShape(ctx, d) === 'missing') { o("fix PLAN.md ## Data: expand/contract steps (data-design), or single_step: yes with the user's approval"); r('destructive plan without expand/contract steps'); return; }
  const ae = assumptionShapeErrors(ctx, d).map((e) => `${e};`).join('');
  if (ae !== '') { o(`fix the '## Assumptions' section of PLAN.md / EVIDENCE.md (none, or the register table): ${ae}`); r('assumption register invalid'); return; }
  if (assumptionBlocked(ctx, d).length) {
    o(`agent.sh verify-assumptions ${id}; verify each unverified high-risk assumption (update the register), or: agent.sh freeze ${id} (records one NEEDS_INPUT question per assumption; relay it, the user answers 'accept <id>' or gives the corrected fact)`);
    r('unverified high-risk assumption blocks the freeze'); return;
  }
  const te = gatesEnforced(ctx, d) ? taskDefectError(ctx, d) : '';
  if (te !== '') { o("fix TASK.md ## Pre-existing defects (task-author): list each defect the request does not ask for as '- <path:symbol>: <what> -- decision: report'; 'decision: fix' only on the user's own words, then a scope approval"); r(`A105: ${te}`); return; }
  // A419: existing tests outside the scope that name a file the plan changes, listed before the plan approval and the freeze (one scope question instead of a BLOCKED round and an amendment)
  emit(scopeTestReadersLine(ctx, d, id));
  // A424 (issue 428 AC-1): the plan and the scope approval the freeze needs are asked in ONE question turn (`request-approval ID plan scope`), both bound to this PLAN.md
  let packages = '';
  let restore = '';
  try {
    const need = dependencyNeed(ctx, id);
    if (need !== null) {
      const { settled, last } = restoreState(ctx, id, need);
      if (!settled) {
        const kind = restoreApprovalKind(ctx, id);
        restore = `restore_set=${need.set} restore_config=${need.config}`;
        const open = [findApproval(ctx, id, kind, ph), pendingRequest(ctx, id, kind)];
        if (last !== null || open.some((f) => f && gateField(ctx, f, 'bound') === ph && restoreAsked(ctx, id, kind, f, ph, restore)) ||
            displayRestoreProbe(ctx, id, need, ph)) packages = kind;
      }
    }
  } catch (e) {
    if (!(e instanceof ProoflineError)) throw e;
    o('fix PLAN.md ## Dependencies (plan-contract)'); r(e.message); return;
  }
  /** @type {string[]} */ const want = [];
  if (runAutonomy(ctx, d) === 'supervised' || packages === 'plan') want.push('plan');
  if (taskDefectFixes(fileText(ctx, `${d}/TASK.md`)).length > 0 || reviewBudgetAboveDefaults(ctx, plan ?? '') !== '' || packages === 'scope') want.push('scope');
  const current = (/** @type {string} */ k, /** @type {string} */ f) => k !== packages || restoreAsked(ctx, id, k, f, ph, restore);
  const missing = want.filter((k) => { const a = findApproval(ctx, id, k, ph); return a === '' || !current(k, a); });
  if (missing.length > 0) {
    const unasked = missing.filter((k) => { const rq = latestRequest(ctx, id, k); return !(rq !== '' && gateField(ctx, rq, 'bound') === ph && current(k, rq)); });
    if (unasked.length === 0) approvalWaitO(ctx, latestRequest(ctx, id, missing[0]), missing[0], id, o);
    else o(`agent.sh request-approval ${id} ${missing.join(' ')} (relay verbatim${missing.length > 1 ? '; one question turn: the user answers both in one message' : ''})`);
    r(`${missing.join(' and ')} approval required before freeze`); return;
  }
  o(`agent.sh freeze ${id}`); r('artifacts ready');
}

/** The line for a missing approval: ask for it, or (a request already stands) leave the wait line to the shell. @param {Context} ctx @param {string} id @param {string} kind @param {string} ph @param {(m: string) => void} o */
function requestApproval(ctx, id, kind, ph, o) {
  const rq = latestRequest(ctx, id, kind);
  if (rq !== '' && gateField(ctx, rq, 'bound') === ph) { approvalWaitO(ctx, rq, kind, id, o); return; }
  o(`agent.sh request-approval ${id} ${kind} (relay verbatim)`);
}

/** @param {Context} ctx @param {string} id @param {string} d @param {(m: string) => void} o @param {(m: string) => void} r */
function planned(ctx, id, d, o, r) {
  const ph = hashFile(`${d}/PLAN.md`);
  let ask = false;
  if (planDestructive(fileText(ctx, `${d}/PLAN.md`)) === 'yes') {
    const kinds = planMigrationShape(ctx, d) === 'single_step' ? ['destructive', 'single_step'] : ['destructive'];
    for (const k of kinds) {
      if (findApproval(ctx, id, k, ph) !== '') continue;
      requestApproval(ctx, id, k, ph, o);
      r(`${k} approval required before IMPLEMENT`); ask = true; break;
    }
  }
  if (!ask) { o(`agent.sh handoff ${id} IMPLEMENTING`); r('plan frozen'); }
}

/** @param {Context} ctx @param {string} id @param {string} d @param {(m: string) => void} o @param {(m: string) => void} r @param {(t: string) => void} emit */
function implementing(ctx, id, d, o, r, emit) {
  // A200: an implementer DONE recorded after the last IMPLEMENTING handoff means the work is delivered
  let done = false;
  for (const r of ledgerRows(ctx, d, /^(handoff:IMPLEMENTING|record:implementer:DONE)$/)) done = r.event === 'record:implementer:DONE';
  const open = implementerUnfinished(ctx, d);   // A496: a dispatch after that DONE that recorded none reopens the work
  if (done && open.state === '') {
    // A332: the DONE row alone is not enough; when the cheap worker-evidence check fails, IMPLEMENTED would be refused, so the implementer goes back (with the recording command)
    /** @type {ReturnType<typeof workerEvidenceMissing> | null} */ let w = null;
    try { w = workerEvidenceMissing(ctx, id); } catch { w = null; }
    if (w && w.enforced) { const n = evidenceExemptNotes(w.exempt); if (n !== '') emit(n); }   // A455, A473: what the worker-evidence check did not ask a test for
    if (w && w.enforced && w.missing !== '') {
      o(`dispatch.sh ${id} implementer`);
      r(`DONE recorded without worker-evidence RED/GREEN for${w.missing}: re-dispatch and tell it to record them with agent.sh worker-evidence (${workerEvidenceHowTo(id)}); do not record IMPLEMENTED yet`);
      return;
    }
    o(`agent.sh handoff ${id} IMPLEMENTED`); r("the implementer's DONE result is recorded: record IMPLEMENTED now, do not wait and do not dispatch it again"); return;
  }
  const f = latestFindingFile(ctx, d);
  if (f !== '' && gatesEnforced(ctx, d) && unchangedFindingsWaived(ctx, d, f, taskPatchFingerprint(ctx, d)) !== '') {
    o(`agent.sh handoff ${id} IMPLEMENTED`);
    r('all open findings are waived on the unchanged tree');
    return;
  }
  // A434: after an artifact-only amend nothing is implemented: IMPLEMENTED on the unchanged tree, then the gates it names run again
  if (f !== '' && gateField(ctx, f, 'result') === 'reopen' && gateField(ctx, f, 'artifact_only') === 'yes' && gateField(ctx, f, 'patch_sha256') === taskPatchFingerprint(ctx, d)) {
    const n = f.slice(f.lastIndexOf('/') + 1, f.lastIndexOf('/') + 4);
    // A451 (issue 487): a run report or a worker-evidence record the amend named is written again by its owner first, while it still holds the refused text
    const pre = `.agents/runs/${id}/`;
    const todo = scopeEntryPaths(gateField(ctx, f, 'fix_scope')).filter((p) => p.startsWith(pre) && !p.startsWith(`${pre}reports/snapshots/`) && /^(reports|worker-evidence)\//.test(p.slice(pre.length)));
    const open = languageScanFiles(ctx, todo.map((p) => `${ctx.root}/${p}`)).map((h) => h.replace(/:[0-9]+$/, ''));
    if (open.length > 0) {
      const lead = sectionValue(ctx, d, 'execution', 'topology') === 'standalone';
      if (!lead) o(`dispatch.sh ${id} implementer`);
      o(`agent.sh handoff ${id} IMPLEMENTED`);
      r(`artifact-only amend ${n}: no code change; first ${lead ? 'the lead' : 'the implementer'} writes ${open.join(', ')} again in English (a report: write it and agent.sh submit ${id} --result DONE --artifact <path> --report <file>; a RED worker-evidence record: agent.sh worker-evidence with a 'rewrite: RED-<n>' line and the new expected_failure), then IMPLEMENTED`);
      return;
    }
    const redo = gateField(ctx, f, 'redo').split(',').filter((x) => x !== '');
    o(`agent.sh handoff ${id} IMPLEMENTED`);
    r(`artifact-only amend ${n}: no code change and no implementer; after IMPLEMENTED, SECRETS${redo.length > 0 ? ` and ${redo.join(' ')}` : ''} run${redo.length > 0 ? '' : 's'} again, the other gates keep their records`);
    return;
  }
  // A474 (issue 518): after the implementer stopped BLOCKED or NEEDS_INPUT in this round, the changed scope paths without RED, for the next dispatch to name
  let stopped = false;
  for (const row of ledgerRows(ctx, d, /^(handoff:IMPLEMENTING|record:implementer:(BLOCKED|NEEDS_INPUT))$/)) stopped = row.event !== 'handoff:IMPLEMENTING';
  if (stopped) emit(evidenceGapNotice(ctx, id));   // never throws a ProoflineError (it gives '' then); any other error is a defect and surfaces
  // A496 (issue 547): the last dispatch recorded no DONE, so IMPLEMENTED is refused and not offered; the next dispatch continues from the tree.
  // An implementer the hooks still know as running (Agent path) has not ended: only the note and the reason of unfinished work are left out
  if (open.state !== '') {
    const running = specialistsOf(ctx, id).some((s) => s.role === 'implementer' && s.running);
    if (!running) emit(unfinishedNotice(ctx, id));
    emit(fixPathsLines(ctx, id, d));
    o(`dispatch.sh ${id} implementer`);
    if (running) r('implementation in progress');
    else if (open.state === 'BLOCKED') r(`the implementer stopped BLOCKED (${open.file}): first clear the blocker it names (an amendment or the user), then dispatch it again on the same tree; its change and records stay`);
    else if (open.state === 'NEEDS_INPUT') r('the implementer asked its questions: dispatch it again with the ANSWERS block on the same tree; its change and records stay');
    else r('the last implementer dispatch recorded no DONE: its work is unfinished. Do not split the plan or write stages; keep the change and dispatch the same step again with the note line above in the assignment');
    return;
  }
  o(`dispatch.sh ${id} implementer`); o(`agent.sh handoff ${id} IMPLEMENTED`); emit(fixPathsLines(ctx, id, d)); r('implementation in progress');
}

/** @param {Context} ctx @param {string} id @param {string} d @param {(t: string) => void} emit @param {(m: string) => void} o @param {(m: string) => void} r */
function implemented(ctx, id, d, emit, o, r) {
  const fp = gateFingerprint(ctx);
  for (const l of perfMeasurementCarried(ctx, d, id, 'reuse', fp)) emit(`note=${l}\n`); // A437 (issue 449)
  let fail = ''; let todo = '';
  const again = reReviewedGates(ctx, d);
  for (const g of requiredGates(ctx, d)) {
    const s = gateStatus(ctx, d, id, g, 'reuse', fp);
    if (s === 'pass' || s === 'waived') continue;
    // A423 (issue 430 AC-3): a gate whose latest record is the finding a `--re-review` handoff sent back is due for its reviewer, not for a fix round
    if (s === 'fail' && again.has(g)) { todo += ` ${g}:re-review`; continue; }
    if (s === 'fail') fail += ` ${g}`; else todo += ` ${g}:${s}`;
  }
  if (fail !== '') { failing(ctx, id, d, fail, emit, o, r); return; }
  if (todo !== '') {
    const rf = reopenedFindings(ctx, d, id);
    if (rf.length > 0) emit(`note=reopened run (A353): the findings recorded before the reopen still describe this content (${rf.map((f) => f.slice(f.lastIndexOf('/') + 1)).join(' ')}); agent.sh handoff ${id} IMPLEMENTING opens the fix round from them without dispatching those gates again\n`);
    gatesTodo(ctx, id, d, todo, fp, emit, o, r); return;
  }
  emit(unsupportedNext(ctx, id, d)); emit(notRerunNext(ctx, id, d)); emit(frictionReminder(ctx, id, d));
  o(`agent.sh handoff ${id} CODE_DONE`); r('every required gate passes');
}

/**
 * A423 (issue 430 AC-3): the gates whose latest record (of the gate and focus) is still the failing record a `handoff IMPLEMENTED --re-review` named since the last reopen: the same tree goes to that
 * gate's reviewer again (GATES-AND-FIXES section 3), so `next` dispatches it instead of opening a fix round on the record the re-review questions. A new record of the gate ends it. @param {Context} ctx @param {string} d
 */
function reReviewedGates(ctx, d) {
  /** @type {Set<string>} */ const out = new Set();
  for (const row of reReviewRows(ctx, d)) {
    const name = /^re-review finding=([0-9]{3}-[A-Z_]+\.yaml) /.exec(row.detail)?.[1];
    if (name === undefined) continue;
    const rec = `${gatesDirOf(d)}/${name}`;
    const g = gateField(ctx, rec, 'gate'); const fc = gateField(ctx, rec, 'focus');
    if (g === '' || gateField(ctx, rec, 'result') !== 'fail') continue;
    const fcKey = riskGateFocuses(ctx, d, g).includes(fc) ? fc : '-';
    if (gateLatestFile(ctx, d, g, fcKey) === rec) out.add(g);
  }
  return out;
}

/** @param {Context} ctx @param {string} dir @param {string[]} gates @param {string} record @param {string} id */
function onlyOpenFinding(ctx, dir, gates, record, id) {
  return gates.every((gate) => ['-', ...riskGateFocuses(ctx, dir, gate)].every((focus) => {
    const file = gateLatestFile(ctx, dir, gate, focus);
    if (file === '' || gateField(ctx, file, 'result') !== 'fail') return true;
    const rows = fileLines(ctx, file).flatMap((line) => {
      const finding = /^finding: ([^|]+)\|blocking\|/.exec(line);
      return finding === null ? [] : [finding[1]];
    });
    return rows.length > 0 && rows.every((row) => (file === record && row === id) || findingWaived(ctx, dir, file, row));
  }));
}

/** @param {Context} ctx @param {string} id @param {string} d @param {string} fail @param {(t: string) => void} emit @param {(m: string) => void} o @param {(m: string) => void} r */
function failing(ctx, id, d, fail, emit, o, r) {
  const failed = fail.trim().split(' ');
  const used = fixRoundsUsed(ctx, d);
  const spent = fixRoundsSpent(ctx, d);
  /** @type {string[]} */ let sv = [];
  // A78: script findings are not fixed by the implementer: a missing flag is a plan amendment, UNSUPPORTED the user's call
  let scr = 0; let oth = 0; let pl = 0; let ac = 0; let cov = 0; let vp = 0;
  for (const g of failed) {
    for (const fc of ['-', ...riskGateFocuses(ctx, d, g)]) {
      const lf = gateLatestFile(ctx, d, g, fc);
      if (lf === '') continue;
      const a = countRows(ctx, lf, /^finding: [^|]*\|blocking\|/);
      const b = countRows(ctx, lf, /^finding: [^|]*\|blocking\|[^|]*\|(UNSUPPORTED |risk signal )/);
      scr += b; oth += a - b;
      pl += findingPlanRows(ctx, id, lf);
      cov += countRows(ctx, lf, /^finding: [^|]*\|blocking\|.*(maps to no scope path|requires tdd_exemption)/);
      vp += findingVisualRows(ctx, lf);
      ac += countRows(ctx, lf, /^finding: [^|]*\|blocking\|[^|]*\|(AC proof cites|re-running `|the recorded output line)/);
      if (asciiLower(gateField(ctx, lf, 'result')) === 'fail' && !(a > 0)) oth++;
      for (const l of fileLines(ctx, lf)) {
        const m = /^finding: ([^|]*)\|blocking\|[^|]*\|UNSUPPORTED /.exec(l);
        if (m && !findingWaived(ctx, d, lf, m[1])) o(`agent.sh request-approval ${id} waive:${m[1]} (blocking UNSUPPORTED ${fc}: an INCONCLUSIVE measurement or risk.unsupported: block, never a PASS; the user decides whether to accept the gap, listed in the completion report)`);
      }
      for (const l of fileLines(ctx, lf)) {
        const m = /^finding: ([^|]*)\|blocking\|[^|]*\|risk signal /.exec(l);
        if (m && !findingWaived(ctx, d, lf, m[1])) o(`amend PLAN.md to declare the flag of ${m[1]} (dispatch the design role), then agent.sh refreeze ${id} <amendment>; or the user waives ${m[1]}`);
      }
    }
  }
  const testsRecord = gateLatestFile(ctx, d, 'REVIEW_TESTS', '-');
  const nm = failed.includes('REVIEW_TESTS') ? notMutatedFinding(ctx, testsRecord) : null;
  if (nm !== null && !findingWaived(ctx, d, testsRecord, nm.id) && onlyOpenFinding(ctx, d, failed, testsRecord, nm.id)) {
    const budget = /criteria not mutated \((?:time cap and )?mutation budget\):/.test(nm.text);
    const time = nm.text.includes('criteria not mutated (time cap');
    const used = budget ? readMutationSlots(d) : null;
    if (testReviewCapReason(ctx, d, id) !== '') {
      o(`agent.sh handoff ${id} IMPLEMENTING (records the tests review cap question)`);
    } else if (budget && used !== null && used < BigInt(effectiveMutationBudget(ctx, id))) {
      o(`dispatch.sh ${id} reviewer --focus tests (the mutation budget was raised)`);
    } else if (reviewMutantTarget(ctx, id) !== null) {
      o(`agent.sh request-approval ${id} mutation_budget (then raise-budget and dispatch the tests reviewer again)`);
    }
    if (time) o(`amend PLAN.md ## Test review budget minutes and refreeze ${id} with scope approval`);
    o(`agent.sh request-approval ${id} waive:${nm.id} (accept the not-mutated criteria once)`);
  } else if (scr > 0 && oth === 0) {
    o('the implementer cannot clear these: only UNSUPPORTED or missing-flag findings fail (waive them, or amend PLAN.md and refreeze)');
    o(`agent.sh terminate ${id} BLOCKED (reason and evidence on stdin), if the user declines the waiver and the plan cannot be amended`);
  } else if (vp > 0 && oth <= vp) {
    // A200: the visual evidence report is missing or does not cover a criterion. The plan is fine; no PLAN.md amendment, no implementer fix round.
    o(`dispatch.sh ${id} qa --focus visual   (measures and writes reviews/visual-proof/report.json; the verifier cites it only after it exists)`);
    o(`then re-dispatch the verifier: dispatch.sh ${id} verifier. Do not amend PLAN.md ## Verification commands for this: the finding is about the visual evidence report, not about a command`);
  } else if (pl > 0 && oth <= pl) {
    // A127: the plan or its verification commands answer these rows, not the implementer
    o(`amend PLAN.md ## Verification commands (lead owns it; write amendments/<NNN>.md and edit PLAN.md), then agent.sh refreeze ${id} <AMENDMENT>; a scope approval is needed only if the amendment adds scope paths`);
    if (cov !== 0) o('a row that says an AC maps to no scope path, or that command proof requires tdd_exemption, is fixed in PLAN.md front matter: add the AC to `criteria:` of the scope entries that implement it, and plan a command that proves it (not only a ## Verification commands line)');
    o(`the new plan hash voids the worker evidence and every gate: dispatch.sh ${id} implementer re-records RED and GREEN against it (a real failing test and a real change; a path with a tdd_exemption needs none), then agent.sh handoff ${id} IMPLEMENTED, then every gate again, VERIFY included`);
    o(`a commands-only amendment on a non-exempt path has no honest RED: complete Verification commands before freeze; if the verifier only failed to cite a planned or configured command, re-dispatch it instead (dispatch.sh ${id} verifier)`);
  } else if ((sv = survivorsNext(ctx, id, d)).length > 0) {
    // A433 (issue 447 AC-4): the second round whose only open findings are surviving mutants on code the fix round did not change goes to the user as ONE question, never a silent round
    for (const l of sv) o(l);
  } else if (spent.kind === '') {
    const secretsOnly = failed.every((g) => g === 'SECRETS');
    o(`agent.sh handoff ${id} IMPLEMENTING (${secretsOnly ? `SECRETS fix round ${secretsFixRoundsUsed(ctx, d)} of ${maxSecretsFixRounds(ctx)}, not counted against max_fix_rounds` : `fix round ${used}`}; findings of:${fail})`); o(`dispatch.sh ${id} implementer (with the findings)`); emit(fixPathsLines(ctx, id, d));
  } else {
    // A423 (issue 426 AC-4, AC-5): after the last allowed review round, findings that are all marked narrower edge cases (or beyond a sufficiency line), none SECRETS, SECURITY or data loss, go to the user as ONE question
    const fu = spent.kind === 'review' ? followupNext(ctx, id, d) : [];
    if (fu.length > 0) for (const l of fu) o(l);
    // a SECRETS loop names its open finding (A423); the review bound keeps the line it always had
    else o(spent.kind === 'secrets' ? `agent.sh terminate ${id} FAILED (reason and evidence on stdin: ${spent.text})` : `agent.sh terminate ${id} FAILED (reason and evidence on stdin)`);
  }
  if (ac !== 0) o('re-dispatch the verifier citing only a configured or planned command with a recorded exit status and one stable output line (A107 rows); a command missing from Verification commands needs the amendment route');
  for (const g of failed) {
    for (const fc of ['-', ...riskGateFocuses(ctx, d, g)]) {
      const lf = gateLatestFile(ctx, d, g, fc);
      if (lf === '' || gateField(ctx, lf, 'result') !== 'fail') continue;
      for (const row of gateBlockingRows(ctx, lf, 3)) emit(`finding=${g} ${row}\n`); // A200: the real finding, whatever the remedy above
    }
  }
  r(`failing gates:${fail}`);
}

/** @param {Context} ctx @param {string} id @param {string} d @param {string} todo @param {string} fp @param {(t: string) => void} emit @param {(m: string) => void} o @param {(m: string) => void} r */
function gatesTodo(ctx, id, d, todo, fp, emit, o, r) {
  // A171: the build record the reviewers and the verifier read comes first; it is a missing step, not a reviewer's lowered confidence
  if (/REVIEW_|VERIFY/.test(todo)) {
    const bu = buildRecordUnmakeable(ctx);
    if (bu !== '') emit(`missing_step=lead, before the review gates: ${bu}. Do: ${BUILD_STEP(id)}\n`);
    if (buildRecordMissing(ctx)) o(`agent.sh build-record ${id} run   (the build record is missing for this tree: make it before the review gates; reviewers and the verifier read it)`);
  }
  for (const x of todo.trim().split(' ')) {
    const g = x.replace(/:[^]*$/, '');
    const um = [];
    for (const dep of gateDeps(ctx, d, g)) {
      const cut = dep.indexOf(':');
      if (!gateSatisfied(gateFocusStatus(ctx, d, id, dep.slice(0, cut), dep.slice(cut + 1), 'reuse', fp))) um.push(dep);
    }
    if (um.length) { emit(`note=${g} waits for ${um.join(' ')} (gate dependency, A171): not offered before it passes\n`); continue; }
    if (g === 'SECRETS') { o(`agent.sh secret-scan ${id}`); continue; }
    for (const fc of ['-', ...riskGateFocuses(ctx, d, g)]) {
      if (gateSatisfied(gateFocusStatus(ctx, d, id, g, fc, 'reuse', fp))) continue;
      // A467 (issue 491): a record that stopped counting because its result file changed or is missing is named, with the way
      const rn = resultFileNote(ctx, d, currentGateRecord(ctx, d, id, g, fc), gateRecordWay(id, g, fc));
      if (rn !== '') emit(`note=${rn}\n`);
      emit(rerunLines(ctx, id, d, g, fc, fp));
      if (fc === '-') o(g.startsWith('REVIEW_') ? `dispatch.sh ${id} reviewer --focus ${gateFocus(g)}` : `dispatch.sh ${id} ${gateOwner(g)}`);
      else {
        // A373: with security.advisory_check on, the control plane asks the advisory service once (the role is network-blocked and reads the record)
        if (g === 'SECURITY' && fc === 'dependencies' && advisoryDue(ctx, id)) o(`agent.sh advisory-check ${id}   (A373: the one counted advisory request of the dependencies focus; the security reviewer reads ADVISORY_CHECK.json)`);
        o(`dispatch.sh ${id} ${gateOwner(g)} --focus ${fc}`);
      }
    }
  }
  r(`gates not passing:${todo}`);
}

/**
 * A413: for a gate (and focus) that runs again after an earlier record, the files of its read-set that changed since that record (the FILES_CHANGED of the assignment: the
 * re-review looks at their changed lines) and, for the QA visual focus, the widths the stylesheet hunks reach and the viewports whose cells may be reused. Nothing for a first run.
 * @param {Context} ctx @param {string} id @param {string} d @param {string} g @param {string} fc @param {string} fp
 */
function rerunLines(ctx, id, d, g, fc, fp) {
  const last = gateLatestFile(ctx, d, g, fc);
  if (last === '') return '';
  const label = fc === '-' ? g : `${g}:${fc}`;
  const delta = readSetDelta(ctx, d, last, g);
  let t = `changed_since=${label} ${delta === null ? 'unknown (the record has no manifest: review everything)' : delta.length === 0 ? 'none' : delta.join(' ')}\n`;
  // A423: a review gate that failed before runs again in a fix round: the mark rule goes into its assignment with the changed_since line
  if (g.startsWith('REVIEW_') && gateField(ctx, last, 'result') === 'fail') t += `mark_rule=${label} a blocking row that only narrows a finding of the previous round on a line this round changed carries "edge_of: <that id>; data_loss: no" in its evidence ("beyond_sufficiency: <name>; data_loss: no" past a plan ## Sufficiency lines entry, on its path); never for a new defect or a case that can lose data; record checks it\n`;
  if (g === 'QA' && fc === 'visual') {
    const sc = visualRerunScope(ctx, last, fp);
    const cells = validGateFile(ctx, d, id, last) ? recordCellLines(ctx, last) : [];
    if ('all' in sc || cells.length === 0) t += `visual_rerun=all (${'all' in sc ? sc.all : 'the earlier record is not valid for the frozen contract or holds no cell digests'}): measure every cell\n`;
    else {
      /** @type {Map<string, number>} */ const vw = new Map();
      for (const l of cells) { const m = /^[^|]*\|[^|]*\|(.*)@([0-9.]+)\|/.exec(l); if (m) vw.set(m[1], Number(m[2])); }
      const keep = [...vw].filter(([, w]) => !inRanges(w, sc.ranges)).map(([n]) => n);
      const widths = sc.ranges.length === 0 ? 'none' : sc.ranges.map(([a, b]) => `${a}-${b === Infinity ? '' : b}`).join(',');
      t += `visual_rerun=widths ${widths} pages all reuse ${keep.length === 0 ? 'none' : keep.join(',')} (measure.mjs --reuse reviews/visual-proof/raw.json --reuse-viewports ${keep.join(',') || '-'}; record refuses any other reuse)\n`;
    }
  }
  return t;
}

/** Whether `amend` would accept the run now (A467): its own checks, a refusal caught. @param {Context} ctx @param {string} id */
function amendWouldAccept(ctx, id) {
  try { amendAccepts(ctx, id); return true; } catch (e) { if (e instanceof ProoflineError) return false; throw e; }
}

/** @param {Context} ctx @param {string} id @param {string} d @param {(t: string) => void} emit @param {(m: string) => void} o @param {(m: string) => void} r */
function codeDone(ctx, id, d, emit, o, r) {
  emit(batchContinueNote(ctx, id));
  // A184 (round 2): a gate of the effective tier that is not satisfied for the task-owned patch cannot be recorded any more
  let miss = '';
  const tp = taskPatchFingerprint(ctx, d);
  const tier = tierEffective(ctx, d);
  for (const g of requiredGates(ctx, d, tier)) if (!gateSatisfied(gateStatus(ctx, d, id, g, 'patch', tp))) miss += ` ${g}`;
  if (miss !== '') {
    // A467 (review): gates that stopped counting only because a result file changed or is missing have one way out, the amend that names those files, named only when the amend
    // accepts the run (its own checks, amendAccepts); otherwise the lines as before
    if (brokenResultRecords(ctx, d, id).length > 0 && amendWouldAccept(ctx, id)) {
      for (const g of miss.trim().split(' ')) for (const l of gateResultFileNotes(ctx, d, id, g)) emit(`note=${l}\n`);
      o(resultFileAmendWay(ctx, d, id));
      r(`these gates do not count at CODE_DONE because a result file changed or is missing since it was recorded:${miss}`);
      return;
    }
    const moved = movedPlanPaths(ctx, d);
    if (moved.some((p) => inKnowledgeScope(ctx, p))) { o(`put back the reviewed text of ${moved.join(', ')}; then agent.sh next ${id}`); r(`${knowledgeProblems(ctx, id).plan}. Gates that do not pass:${miss}`); return; }
    o(`agent.sh amend ${id} (reopens the run only when every required gate passes) or a new task for the extra work; do NOT dispatch reviewers: a gate result cannot be recorded in CODE_DONE`);
    r(`the effective tier is ${tierEffective(ctx, d)} at CODE_DONE and these gates do not pass for the task-owned patch:${miss} (what raised it: agent.sh report-facts ${id})`);
    return;
  }
  const contract = contractProblem(ctx, id, d);
  if (contract !== '') { o(`put back the text of ${movedContractDocs(ctx, d).join(', ')}; then agent.sh next ${id}`); r(contract); return; }
  const ks = sectionValue(ctx, d, 'execution', 'knowledge_state');
  if (ks === 'KNOWLEDGE_DONE' || ks === 'not_applicable') {
    const published = sectionValue(ctx, d, 'completion_report', 'published') === 'true';
    if (!published) emit(frictionReminder(ctx, id, d));
    if (!published) {
      emit(unsupportedNext(ctx, id, d)); emit(notRerunNext(ctx, id, d));
      o(`write COMPLETION_REPORT.md (top: the summary block of the template in the user's language, no Look-at lines, publish copies QA_REPORT.md Human checks; no counts of tests, gates, fix rounds or refreezes in your text unless they equal 'agent.sh report-facts ${id}'; publish appends that Facts block); agent.sh publish-completion-report ${id}`);
      r('completion report not published');
    } else { o(`agent.sh handoff ${id} DONE`); o("your final message to the user: paste the 'Final message line' of the report's Verification claims block unchanged and state no visual, browser, screenshot or UI check of your own (A341)"); r('report published'); }
  } else {
    const { plan, open, later } = knowledgeProblems(ctx, id);
    if (plan !== '') { o(`agent.sh amend ${id}`); r(plan); return; }
    if (open !== '') emit(`note=design-sync drift in knowledge-scope documents (information for the knowledge step, which must fix it before knowledge-done): ${open}\n`);
    if (later.length > 0) emit(`note=design drift in a contract outside the plan scope, which this step may not change (A497); knowledge-done records it as an open follow-up in the completion report: ${later.slice(0, 5).join(';')}. To correct it in this run: ${contractWay(id, '<the document>')}\n`);
    o(`agent.sh knowledge-done ${id} [not_applicable "<reason>"]`); r('knowledge transaction not recorded');
  }
}

/** @param {Context} ctx @param {string} id @param {string} d @param {(t: string) => void} emit @param {(m: string) => void} o @param {(m: string) => void} r */
function done(ctx, id, d, emit, o, r) {
  emit(batchContinueNote(ctx, id));
  // A169: once the merge step ran (a pull request is open) CI decides: merge and clean up, or a CI-fix round; resume continues from here
  if (isFile(`${ctx.root}/.agents/local/deliver/${id}/PR`)) {
    for (const l of ciProgress(ctx, id)) o(l);
    r('the pull request is open (the merge step ran); its CI decides the next step (A169)');
    return;
  }
  if (batchMember(ctx, id)) { o(`agent.sh batch-next (the delivery of ${id} is covered by the batch approval: agent.sh batch-cover ${id} delivery)`); r('run DONE, in the approved batch'); return; }
  o(`agent.sh request-approval ${id} commit (delivery needs the user's approval)`);
  o(`agent.sh cleanup ${id} (after delivery)`);
  o('optional: agent.sh friction show; send it as a GitHub issue only if the user wants it: agent.sh request-approval - report, then agent.sh friction send');
  r('run DONE');
}

/** `next_without_run` @param {Context} ctx @param {(t: string) => void} emit */
export function nextWithoutRun(ctx, emit) {
  const id = activeRun(ctx);
  if (id !== '') { nextStep(ctx, id, emit); return; }
  emit('task=none\nnext=agent.sh start <ID> [--title "<title>"] [--task-file <path>]\nreason=obtain a canonical task from task-author or an adapter import, then start it\n');
}

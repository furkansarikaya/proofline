// @ts-check
// Stage 2, package C2: verify-freeze, verify-scope, verify-knowledge-scope, freshness, verify-handoff, verify-qa-plan,
// verify-worker-evidence and validate. Each keeps arguments, stdout, stderr and exit status of agent.sh 0.0.41. An argument shape whose shell
// text is shell-specific (`${2:?usage}`, a word that the shell would split or expand in a way the core does not copy, an unreadable file
// whose error text is awk's) throws BridgeToShell before anything is written; the entry then runs the shell code.
import { COPIED } from '../ctlcheck.mjs';
import { keysShown, worktreeConfigState } from '../configmain.mjs';
import { statSync } from 'node:fs';
import * as proc from '../proc.mjs';
import { bytes } from '../config.mjs';
import { ProoflineError, fail, unsupported } from '../errors.mjs';
import { baselineFingerprint, hashFile, knowledgeGated, knowledgeGatedPrefix, pathFingerprint } from '../fingerprint.mjs';
import { createHash } from 'node:crypto';
import { cQuote, git, isAncestor, sortUnique, trackedPaths, untrackedPaths, zNames } from '../git.mjs';
import { asAtStart, contractKept, contractWay, boundContract } from '../contractdocs.mjs';
import { passedHash, verifyLifecycleGates, taskPatchFingerprint } from '../gates.mjs';
import { boundNames, listNames } from '../ledger.mjs';
import {
  baseMovedControlOnly, baseMovedLines, baseMovedOffenders, enforceTaskBranch, headOrBridge, ledgerIf, localTaskSource, setRunValue,
  taskSourceBookkeepingOnly, taskSourceContractHash, validateControlArtifacts, verifyTaskSourceStatus,
} from '../lifecycle.mjs';
import { isFile } from '../paths.mjs';
import { WS, authorizedPath, evidenceTargets, fieldOf, fileLines, fileText, gateField, gatesEnforced, ledgerRows, planScope, scopePaths, sectionKeyPresent, sectionValue, textLines } from '../records.mjs';
import { knownControlArtifact, requireRun, runDir } from '../runs.mjs';
import { controlPlaneOnly, pipelineClass, pipelineDeclared, pipelineNeeds, pipelineReview, pipelineClassValid, evidenceExemptNotes, planEntries, riskFreezeOk } from '../signals.mjs';
import { evidenceExemptKind } from '../testpaths.mjs';
import { inKnowledgeScope } from '../scope.mjs';
import { asciiLower, expandWords, pathMatches, scopeWords } from '../shellglob.mjs';
import { taskType } from '../taskfile.mjs';
import { codexSessionsDir } from '../codexsandbox.mjs';
import { carriedEvidence, revisitedEvidence } from '../evidencecarry.mjs';
import { acceptedPlanHashes } from '../siblingscope.mjs';
import { stageProblems } from '../postdelivery.mjs';
import { fsAt } from '../wirebytes.mjs';

/** @typedef {import('../context.mjs').Context} Context */

/** The id argument of a command that needs one (`${2:?usage}`): a missing or empty one is the shell's error text. @param {string[]} args */
function needId(args) {
  const id = args[0];
  if (id === undefined || id === '') throw unsupported('usage');
  return bytes(id);
}

/** A file that must hash (`hash_file` of a missing file is a shell redirect error). @param {string} file */
function hashRequired(file) {
  if (!isFile(file)) throw unsupported('file to hash is not readable');
  return hashFile(file);
}

// ---- verify-freeze -------------------------------------------------------------------------------------------------------------

/** `pipeline_signature ID` @param {Context} ctx @param {string} dir */
export function pipelineSignature(ctx, dir) {
  return pipelineDeclared(ctx, dir) && pipelineClassValid(pipelineClass(ctx, dir)) ? `${pipelineClass(ctx, dir)}:review=${pipelineReview(ctx, dir)}` : '';
}

/** `verify_freeze` without its final line: the checks. @param {Context} ctx @param {string} id */
function checkFreeze(ctx, id) {
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  if (!isFile(`${dir}/RUN.yaml`)) fail('RUN.yaml missing');
  let mode = sectionValue(ctx, dir, 'execution', 'mode');
  if (mode === '' || mode === 'PENDING') mode = ctx.config().get('default_mode', 'deterministic');
  const policy = ctx.controlFile(`.agents/modes/${mode}.yaml`);   // A472: the main tree's in a run worktree
  if (!isFile(policy)) fail('mode policy missing');
  for (const [k, file, req] of /** @type {Array<[string, string, string]>} */ ([
    ['task', 'TASK.md', 'yes'], ['evidence', 'EVIDENCE.md', pipelineNeeds(ctx, dir, 'evidence')], ['plan', 'PLAN.md', 'yes'], ['qa_plan', 'QA_PLAN.md', pipelineNeeds(ctx, dir, 'qa')],
  ])) {
    const stored = sectionValue(ctx, dir, 'freeze', `${k}_sha256`);
    let actual;
    if (req === 'yes') actual = hashRequired(`${dir}/${file}`);
    else {
      actual = 'not_required';
      if (stored === '') continue;
      if (existsAny(`${dir}/${file}`)) fail(`${file} is not part of this run's pipeline; remove it`);
    }
    if (stored === '' || stored !== actual) fail(`freeze mismatch: ${k}`);
  }
  if (gatesEnforced(ctx, dir)) {
    if (sectionValue(ctx, dir, 'freeze', 'pipeline') !== pipelineSignature(ctx, dir)) fail('freeze mismatch: pipeline (the classification changed or was removed after freeze; an amendment and refreeze are required)');
  }
  if (!sectionKeyPresent(ctx, dir, 'freeze', 'risk_sha256')) fail('freeze mismatch: risk (RUN.yaml has no freeze.risk_sha256, so the risk mapping is unbound; record an amendment and refreeze to bind it)');
  if (!riskFreezeOk(ctx, sectionValue(ctx, dir, 'freeze', 'risk_sha256'))) {
    // A468: in a run worktree the block is read from the main tree's config; say which file is read and what can have changed it since the freeze
    const st = worktreeConfigState(ctx);
    if (st.kind !== 'none') {
      const wk = st.keys.filter((k) => /^(risk|performance|security|contract)\./.test(k));
      fail(`freeze mismatch: risk (this run reads the main tree's config ${st.file} (A468), and its risk:, performance:, security: or contract: block is not the one bound at the freeze: it changed since (an edit of that file, a branch switch or a merge in the main tree, proofline upgrade)${wk.length > 0 ? `; the worktree's copy differs in ${keysShown(wk)}` : ''}; restore the block, or record an amendment and refreeze to bind it)`);
    }
  }
  if (!riskFreezeOk(ctx, sectionValue(ctx, dir, 'freeze', 'risk_sha256'))) fail('freeze mismatch: risk (the risk:, performance:, security: or contract: block of .agents/config.yaml changed after freeze; restore it, or record an amendment and refreeze)');
  const stored = sectionValue(ctx, dir, 'freeze', 'policy_sha256');
  const actual = hashRequired(policy);
  if (stored === '' || stored !== actual) {
    // A472: in a run worktree the bound mode policy is the main tree's file; say which file and the way on (the main-tree message is unchanged)
    if (ctx.controlRoot !== ctx.root && stored !== '') fail(`freeze mismatch: policy (this run reads the main tree's mode policy ${policy} (A472), and it is not the file bound at the freeze: it changed since (an edit of that file, a branch switch or a merge in the main tree, proofline upgrade); restore it, or record an amendment and refreeze to bind it)`);
    fail('freeze mismatch: policy');
  }
}

/** `[ -e PATH ]` @param {string} p */
function existsAny(p) { try { statSync(p); return true; } catch { return false; } }

/** @param {Context} ctx @param {string} id @param {boolean} [quiet] */
export function verifyFreeze(ctx, id, quiet = false) {
  ctx.fpMode = 'refresh';
  checkFreeze(ctx, id);
  if (!quiet) ctx.out(`freeze verified: ${id}\n`);
  return 0;
}

// ---- the scope scans -------------------------------------------------------------------------------------------------------------

/** The scope mappings of the run, or the failure `invalid scope mapping`. @param {Context} ctx @param {string} dir */
function mappingsOrFail(ctx, dir) {
  const sc = planScope(ctx, dir);
  if (!sc.ok) fail('invalid scope mapping');
  return sc.rows;
}

/** Knowledge-scope paths are allowed when asked for, and after a reopen. @param {Context} ctx @param {string} dir @param {boolean} allowArg */
export function scopeAllow(ctx, dir, allowArg) {
  return allowArg || listNames(`${dir}/gates`, /-REOPEN\.yaml$/).some((n) => isFile(`${dir}/gates/${n}`));
}

/**
 * The task's changes as `verify_scope` judges them (A235: shared with `diff-digest`, so the two can never disagree): every tracked and untracked path that is no
 * control artifact, no task-file bookkeeping and no knowledge-scope path an allowed step may write, and that differs from the baseline, with its class:
 * `scope` (the plan scope names it), `knowledge`, `control-plane` (.agents/), `installed` (proofline's own files) or `unexpected`. A path that cannot be
 * baselined (a symlink, a nested git directory) fails the whole call, as it always did. `fp` is the path's current fingerprint ('' for a knowledge path).
 * @param {Context} ctx @param {string} id @param {string} dir @param {Array<[string, string]>} maps @param {boolean} allow
 * @returns {Array<{ path: string, type: 'tracked' | 'untracked', cls: 'scope' | 'knowledge' | 'control-plane' | 'installed' | 'unexpected', fp: string }>}
 */
export function classifyChanges(ctx, id, dir, maps, allow) {
  /** @type {Array<{ path: string, type: 'tracked' | 'untracked', cls: 'scope' | 'knowledge' | 'control-plane' | 'installed' | 'unexpected', fp: string }>} */
  const out = [];
  for (const type of /** @type {const} */ (['tracked', 'untracked'])) {
    for (const changed of type === 'tracked' ? trackedPaths(ctx) : untrackedPaths(ctx)) {
      if (changed === '') continue;
      if (knownControlArtifact(ctx, id, changed)) continue;
      if (taskSourceBookkeepingOnly(ctx, id, changed)) continue;
      if (allow && inKnowledgeScope(ctx, changed) && !authorizedPath(maps, changed)) { out.push({ path: changed, type, cls: 'knowledge', fp: '' }); continue; }
      const prior = baselineFingerprint(ctx, type, changed, dir);
      // a path that cannot be baselined (a symlink, a nested git directory, a submodule) fails the whole command, as the shell's pipeline does under set -e
      const current = pathFingerprint(ctx, changed);
      if (prior !== '' && prior === current) continue;
      /** @type {'scope' | 'control-plane' | 'installed' | 'unexpected'} */
      let cls = 'unexpected';
      if (authorizedPath(maps, changed)) cls = 'scope';
      else if (changed.startsWith('.agents/')) cls = 'control-plane';
      else if (controlPlaneOnly(ctx, changed)) cls = 'installed';
      else if (type === 'untracked' && COPIED.includes(changed) && ctx.controlRoot !== ctx.root) cls = 'installed';   // A472 fix round 2: the control plane's own copy in a run worktree
      out.push({ path: changed, type, cls, fp: current });
    }
  }
  return out;
}

/**
 * A416 (issue 410 AC-5, issue 408 AC-6): the folders a specialist's browser tool writes its snapshots into (`.playwright-mcp/page-<time>.yml`). An UNTRACKED path under one is
 * printed as ignored tool output and does not stop the scope check; a tracked path there, and every other untracked path outside the scope, still does. Only this check
 * ignores it: classifyChanges (diff-digest), the archive and a commit see the path as before.
 */
const TOOL_OUTPUT_DIRS = Object.freeze(['.playwright-mcp/']);

/**
 * `verify_scope ID [ALLOW-KNOWLEDGE]`. Returns the exit status.
 * @param {Context} ctx @param {string} id @param {boolean} allowArg
 */
export function verifyScope(ctx, id, allowArg) {
  ctx.fpMode = 'refresh';
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  enforceTaskBranch(ctx, id);
  if (fileText(ctx, `${dir}/PLAN.md`) === null) throw unsupported('PLAN.md is not readable');
  const sc = planScope(ctx, dir);
  if (!sc.ok || sc.rows.length === 0) fail('invalid scope mapping: fix PLAN.md ## Scope entries: each entry needs `path` and `criteria:` (a non-empty flow list such as [AC-1]); run the plan-contract validator (skills/plan-contract/scripts/validate-plan.mjs)');
  const maps = sc.rows;
  const allow = scopeAllow(ctx, dir, allowArg);
  if (sectionValue(ctx, dir, 'baseline', 'status') !== 'captured') fail(`baseline required before scope verification: ${id}`);
  if (!validateControlArtifacts(ctx, id)) return 1;
  const cp = [];
  const installed = [];
  const unexpected = [];
  const toolOutput = [];
  for (const c of classifyChanges(ctx, id, dir, maps, allow)) {
    if (c.cls === 'control-plane') cp.push(c.path);
    else if (c.cls === 'installed') installed.push(c.path);
    else if (c.cls === 'unexpected' && c.type === 'untracked' && TOOL_OUTPUT_DIRS.some((d) => c.path.startsWith(d))) toolOutput.push(c.path);
    else if (c.cls === 'unexpected') unexpected.push(c.path);
  }
  if (cp.length) ctx.out(`control-plane files changed under .agents/ (not task changes, outside the plan scope):\n${cp.map((x) => `  ${x}\n`).join('')}`);
  if (installed.length) ctx.out(`installed proofline files changed (not task changes, outside the plan scope):\n${installed.map((x) => `  ${x}\n`).join('')}`);
  if (toolOutput.length) ctx.out(`ignored tool output (untracked files a browser tool left; ignored by this scope check only, never by archive or commit; do not commit them):\n${toolOutput.map((x) => `  ${x}\n`).join('')}`);
  if (unexpected.length) {
    ctx.err(`unexpected or unmapped task-introduced paths:\n${unexpected.map((x) => `${x}\n`).join('')}`);
    if (unexpected.some((x) => x === 'AGENTS.md' || x === 'CLAUDE.md')) ctx.err('AGENTS.md/CLAUDE.md here holds text besides the proofline block (or is a symlink, or has no markers): that is project rules every agent reads, so it is a product change. Name the file in the plan scope (amendment and refreeze), or move that text out and keep only the proofline block.\n');
    return 1;
  }
  ctx.out(`scope check passed: ${id}\n`);
  return 0;
}

/** `knowledge_owned_paths ID`. @param {Context} ctx @param {string} id @returns {string[]} */
export function knowledgeOwnedPaths(ctx, id) {
  const dir = runDir(ctx, id);
  const maps = mappingsOrFail(ctx, dir);
  /** @type {string[]} */ const out = [];
  for (const type of ['tracked', 'untracked']) {
    for (const changed of type === 'tracked' ? trackedPaths(ctx) : untrackedPaths(ctx)) {
      if (changed === '') continue;
      if (knownControlArtifact(ctx, id, changed)) continue;
      if (!inKnowledgeScope(ctx, changed)) continue;
      if (authorizedPath(maps, changed)) {
        // A424 (issue 429 AC-3): a plan-scope knowledge document the knowledge step only ADDED to (its gated base unchanged at the start) is a page of that step
        const kp = knowledgeGatedPrefix(ctx, dir, changed);
        if (kp !== null && createHash('sha256').update(kp).digest('hex') !== pathFingerprint(ctx, changed)) out.push(changed);
        continue;
      }
      const prior = baselineFingerprint(ctx, type, changed, dir);
      // a path that cannot be baselined (a symlink, a nested git directory, a submodule) fails the whole command, as the shell's pipeline does under set -e
      const current = pathFingerprint(ctx, changed);
      if (prior !== '' && prior === current) continue;
      out.push(changed);
    }
  }
  return out;
}

/** @param {Context} ctx @param {string} id */
export function verifyKnowledgeScope(ctx, id) {
  ctx.fpMode = 'refresh';
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  if (sectionValue(ctx, dir, 'baseline', 'status') !== 'captured') fail(`baseline required before knowledge-scope verification: ${id}`);
  const owned = knowledgeOwnedPaths(ctx, id);
  const ks = sectionValue(ctx, dir, 'execution', 'knowledge_state');
  if (owned.length) {
    if (ks !== 'KNOWLEDGE_DONE') {
      ctx.err(`knowledge-scope changes present but knowledge transaction not recorded complete (knowledge_state=${ks}); run 'agent.sh knowledge-done' first, or these paths are unauthorized:\n${owned.map((x) => `${x}\n`).join('')}`);
      return 1;
    }
  } else if (ks === 'KNOWLEDGE_DONE') {
    fail(bytes("knowledge_state is KNOWLEDGE_DONE but no knowledge-scope changes were found — record 'not_applicable' with a one-sentence reason instead if no writes were needed (the script checks it)"));
  }
  ctx.out(`knowledge scope verified: ${id}\n`);
  return 0;
}

/** A497: where the fix of reviewed text goes. @param {string} id @param {string} docs */
export const planDocWay = (id, docs) => `agent.sh amend ${id} with fix_scope ${docs} (the implementer corrects it and the gates run again)`;

/**
 * A497 (issue 550 AC-1): why the knowledge step may not make a write to REL, '' when it may. A path of the plan scope is part of the patch the gates passed: the step may only add lines
 * after the reviewed text of a recorded document (A424) or put the passed content back. An existing design contract outside the plan scope is not this step's to change either
 * (contractdocs.mjs). NEXT is the file's content after the write, 'append' for a write that only adds at its end, null when it cannot be told.
 * Read by the PreToolUse hook, before the write. @param {Context} ctx @param {string} id @param {string} rel @param {Buffer | 'append' | null} next
 */
export function knowledgeEditRefusal(ctx, id, rel, next) {
  const dir = runDir(ctx, id);
  if (sectionValue(ctx, dir, 'execution', 'state') !== 'CODE_DONE' || !gatesEnforced(ctx, dir)) return '';
  const sc = planScope(ctx, dir);
  if (!sc.ok) return '';
  if (!authorizedPath(sc.rows, rel)) {
    if (!boundContract(ctx, dir, rel) || contractKept(ctx, dir, rel, next)) return '';
    return `${rel} is a design contract that reviewers check the code against and the plan scope does not name it, so a change here would go unreviewed (A497). The knowledge step may only add lines at the end of such a markdown document (Edit or Write that keeps its text, or a shell >>). A correction goes into this run: ${contractWay(id, rel)}`;
  }
  if (Buffer.isBuffer(next)) {   // the content the gates passed may always be put back (a text without a last line end, a file that is no markdown)
    const was = passedHash(ctx, dir, rel);
    if (was !== null && (was === '' ? asAtStart(ctx, dir, rel, next) : was === createHash('sha256').update(next).digest('hex'))) return '';
  }
  if (next !== null && knowledgeGated(ctx, dir, rel, next === 'append' ? undefined : next) !== null) return '';
  return `${rel} is in the plan scope, so its text was reviewed as part of the patch and a change here makes the gates not pass (A497). The knowledge step may only add lines at the end of such a markdown document (Edit or Write that keeps the reviewed text, or a shell >>). A fix of the reviewed text goes into a fix round of this run: ${planDocWay(id, rel)}; or into a follow-up task that the completion report names`;
}

// ---- freshness -------------------------------------------------------------------------------------------------------------------

/** @param {Context} ctx @param {string} id */
export function freshness(ctx, id) {
  ctx.fpMode = 'refresh';
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  verifyFreeze(ctx, id);
  const base = sectionValue(ctx, dir, 'repository', 'base_sha');
  const head = headOrBridge(ctx);
  // every condition that leaves the command to the shell is decided here, before RUN.yaml or the ledger is written: the shell then runs it whole
  if (fileText(ctx, `${dir}/RUN.yaml`) === null) throw unsupported('RUN.yaml is not readable');
  if (sectionValue(ctx, dir, 'task_source', 'type') === 'local_markdown') {
    const tp = fsAt(ctx.root, sectionValue(ctx, dir, 'task_source', 'path'));
    if (isFile(tp) && fileText(ctx, tp) === null) throw unsupported('task source is not readable');
  }
  if (base !== head && !(ctx.ctpBase === base && isAncestor(ctx, base, 'HEAD'))) {
    if (baseMovedControlOnly(ctx, dir, base, false)) {
      const line = `base_sha moved (${base} -> ${head}): the commits between touch control-plane files only; the plan stays fresh`;
      ctx.out(`${line}\n`);
      if (!ledgerRows(ctx, dir, 'base-moved').some((r) => r.detail === line)) ledgerIf(ctx, id, 'base-moved', '-', '-', line);
      setRunValue(ctx, id, 'repository', 'base_sha', head);
    } else if (baseMovedControlOnly(ctx, dir, base, true)) {
      const line = `base_sha is at ${base}, HEAD is ${head}: the commits between touch control-plane files, this run's task file and knowledge documents only; the plan stays fresh`;
      ctx.out(`${line}\n`);
      if (!ledgerRows(ctx, dir, 'base-moved').some((r) => r.detail === line)) ledgerIf(ctx, id, 'base-moved', '-', '-', line);
    } else {
      fail(`stale plan: repository.base_sha changed (${base} -> ${head}); amendment and refreeze required. Changed outside the control plane: ${baseMovedOffenders(ctx, dir, base)}. Amend and refreeze the plan to include them, or revert them; text in AGENTS.md or CLAUDE.md besides the proofline block is project rules every agent reads, so it counts as a product change (A161)${['CODE_DONE', 'DONE'].includes(sectionValue(ctx, dir, 'handoff', 'state')) ? `. If the user committed this task by hand and its pull request is merged: agent.sh deliver-merged ${id} <PR-NUMBER> proves the merge, closes the run and removes its worktree (A409)` : ''}`);
    }
  }
  const type = sectionValue(ctx, dir, 'task_source', 'type');
  const revision = sectionValue(ctx, dir, 'task_source', 'revision');
  if (type === 'local_markdown') {
    const source = localTaskSource(ctx, dir);
    verifyTaskSourceStatus(ctx, id);
    if (revision !== taskSourceContractHash(ctx, id, source)) fail('stale plan: the frozen task contract changed (the Status value and the published completion-report block are bookkeeping and excluded; nothing else may change); amendment and refreeze required');
  } else if (!(type === 'none' && revision === 'not_applicable')) {
    fail('task source revision unavailable or unsupported; amendment or adapter required');
  }
  ctx.out(`planning freshness verified: ${id}\n`);
  return 0;
}

// ---- verify-handoff --------------------------------------------------------------------------------------------------------------

/** @param {Context} ctx @param {string} id @param {boolean} allow @param {boolean} [ignoreResultFile] A467: the amend only (`verifyLifecycleGates`) */
export function verifyHandoff(ctx, id, allow, ignoreResultFile = false) {
  ctx.fpMode = 'refresh';
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  const rc = verifyScope(ctx, id, allow);
  if (rc !== 0) return rc;
  const patch = taskPatchFingerprint(ctx, dir);
  const state = sectionValue(ctx, dir, 'handoff', 'state');
  for (const gate of ['implemented', 'code_done']) {
    const recorded = sectionValue(ctx, dir, 'handoff', `${gate}_patch_sha256`);
    if (recorded === '' || recorded === 'PENDING') continue;
    if (recorded !== patch) fail(`${gate} stale: task-owned patch changed; rerun affected gate`);
  }
  if (state === '') fail('handoff state missing');
  verifyLifecycleGates(ctx, id, ignoreResultFile);
  ctx.out(`handoff integrity verified: ${id}\n`);
  return 0;
}

// ---- verify-qa-plan --------------------------------------------------------------------------------------------------------------

/** `id_keys`: upper case, leading zeros of the number dropped. @param {string} s */
function idKey(s) { return s.replace(/[a-z]/g, (c) => c.toUpperCase()).replace(/-0+([0-9])/g, '-$1'); }
/** @param {string} s */
function upper(s) { return s.replace(/[a-z]/g, (c) => c.toUpperCase()); }
/** `sort -u` @param {string[]} a */
function sortU(a) { return sortUnique(a); }
const reAcQa = /^- QA-[0-9]+ \(AC-/;

/** The acceptance ids a QA scenario line names. @param {string} line */
function qaIds(line) {
  const l = upper(line).replace(/^- QA-[0-9]+ \(/, '').replace(/\)[^]*$/, '');
  return l.split(new RegExp(`,${WS}*`)).map(idKey);
}

/** `qa_removed_terms PLAN` @param {string[]} plan */
function qaRemovedTerms(plan) {
  /** @type {string[]} */ const out = [];
  let inC = false;
  for (const line of plan) {
    if (line.startsWith('## ')) { inC = new RegExp(`^## Contracts${WS}*$`).test(line); continue; }
    if (inC && /(remov|renam|drop|delet|no longer|deprecat)/.test(asciiLower(line))) {
      for (const m of line.matchAll(/`([A-Za-z_][A-Za-z0-9_.-]*)`/g)) out.push(m[1]);
    }
  }
  return sortU(out);
}

/** `, ` list of names as `tr | sed` makes it. @param {string[]} a */
function commaJoin(a) { return a.map((x) => `${x},`).join('').replace(/,$/, '').replace(/,/g, ', '); }

/** @param {Context} ctx @param {string} id */
export function verifyQaPlanBound(ctx, id) {
  const dir = runDir(ctx, id);
  if (pipelineNeeds(ctx, dir, 'qa') !== 'yes') return;
  if (!isFile(`${dir}/QA_PLAN.md`) || !isFile(`${dir}/PLAN.md`)) return;
  const planText = fileText(ctx, `${dir}/PLAN.md`) ?? '';
  const qaLines = fileLines(ctx, `${dir}/QA_PLAN.md`);
  const plan = textLines(planText);
  let cited = '';
  for (const l of qaLines) { const m = new RegExp(`^Plan sha256: ([0-9a-f]{64})${WS}*$`).exec(l); if (m) { cited = m[1]; break; } }
  if (cited === '') fail("QA_PLAN.md must cite the plan it is derived from: a line 'Plan sha256: <64 hex>' (the sha256 of the final PLAN.md; 'node <qa-plan skill>/scripts/validate-qa.mjs hash PLAN.md'). Write the QA plan after PLAN.md is final");
  const planHash = hashRequired(`${dir}/PLAN.md`);
  if (cited !== planHash) fail(`QA_PLAN.md was derived from a different PLAN.md (it cites ${cited.slice(0, 12)}..., PLAN.md is ${planHash.slice(0, 12)}...): re-derive the QA plan from the current plan (dispatch qa) before freeze; a plan or contract change changes the scenarios`);
  /** @type {string[]} */ const pacs0 = [];
  for (const l of plan) {
    if (new RegExp(`^${WS}*criteria:${WS}*\\[`).test(l)) for (const m of upper(l).matchAll(/AC-[0-9]+/g)) pacs0.push(m[0]);
  }
  let inB = false;
  for (const l of plan) {
    if (l.startsWith('## ')) { inB = new RegExp(`^## Behavior${WS}*$`).test(l); continue; }
    if (inB && new RegExp(`^[-*]${WS}+AC-[0-9]+:`).test(upper(l))) pacs0.push(/AC-[0-9]+/.exec(upper(l))?.[0] ?? '');
  }
  const pacs = sortU(pacs0.map(idKey));
  const qacsLines = [];
  const accLines = [];
  let skip = false;
  for (const l of qaLines) {
    if (new RegExp(`^## Adversarial scenarios${WS}*$`).test(l)) { skip = true; continue; }
    if (l.startsWith('## ')) skip = false;
    if (reAcQa.test(upper(l))) { qacsLines.push(...qaIds(l)); if (!skip) accLines.push(...qaIds(l)); }
  }
  const qacs = sortU(qacsLines);
  const acc = sortU(accLines);
  for (const a of pacs) if (!acc.includes(a)) fail(`QA_PLAN.md has no acceptance scenario for ${a}, a criterion of PLAN.md: derive the QA plan from the whole plan`);
  if (pacs.length) {
    // `for a in $qacs` splits on blanks (and expands a glob): a word with a glob character is the shell's
    for (const a of qacs.flatMap((x) => x.split(/[ \t\n]+/)).filter((x) => x !== '')) {
      if (/[*?[]/.test(a)) throw unsupported('glob character in a QA criterion');
      if (!pacs.includes(a)) fail(`QA_PLAN.md has a scenario for ${a}, which PLAN.md does not contain: the QA plan contradicts the plan`);
    }
  }
  for (const t of qaRemovedTerms(plan)) {
    let bad = '';
    for (let i = 0; i < qaLines.length; i++) {
      const lc = asciiLower(qaLines[i]);
      if (new RegExp(`^${WS}+expected:`).test(lc) && qaLines[i].includes(t) && !/(absent|removed|no longer|not |never|without|omitted|missing|undefined|gone|must not|rejected|404|ignored)/.test(lc)) { bad = `${i + 1}: ${qaLines[i]}`; break; }
    }
    if (bad !== '') fail(`QA_PLAN.md expects \`${t}\` (${bad.replace(/\n+$/, '')}), which PLAN.md ## Contracts removes or renames: state that it is absent, or follow the new contract; the QA plan must not contradict the plan`);
  }
  const missing = planEntries(ctx, planText, 'mandatory').filter((n) => {
    let blk = '';
    let inv = false;
    let ok = false;
    const flush = () => { if (inv && blk.includes(n)) ok = true; };
    for (const l of qaLines) {
      if (/^- QA-[0-9]+ \(/.test(upper(l))) { flush(); blk = l; inv = l.includes('[invalid-input]'); continue; }
      if (l.startsWith('## ') || l.startsWith('- ')) { flush(); blk = ''; inv = false; continue; }
      blk = `${blk}\n${l}`;
    }
    flush();
    return !ok;
  });
  if (missing.length) fail(`QA_PLAN.md has no invalid-input scenario for the entry point(s) of PLAN.md ## Contracts: ${commaJoin(missing)}. Add an adversarial scenario '- QA-<n> (AC-<k>) [invalid-input]: ...' that names each entry point in its title, input or expected line, with an input the server must reject (A162)`);
  // A428 (issue 422 AC-5): a scenario is checked after delivery only when every criterion it covers names the delivery pull request as the place it is observed
  const stage = stageProblems(qaLines.join('\n'), fileText(ctx, `${dir}/TASK.md`) ?? '');
  if (stage.length) fail(`QA_PLAN.md marks a scenario post-delivery that cannot be: ${stage.join('; ')}. Remove the 'stage:' line so the scenario runs before delivery, or write the criterion so it names the delivery pull request (A428)`);
}

/** @param {Context} ctx @param {string[]} args */
function verifyQaPlan(ctx, args) {
  ctx.fpMode = 'refresh';
  const id = needId(args);
  requireRun(ctx, id);
  verifyQaPlanBound(ctx, id);
  ctx.out(`QA plan bound to PLAN.md: ${id}\n`);
  return 0;
}

// ---- verify-worker-evidence ------------------------------------------------------------------------------------------------------

/** `exempted_path PLAN PATH`: the reason after the first `|` of the first exemption line that contains `PATH|`. @param {string[]} plan @param {string} p */
export function exemptedPath(plan, p) {
  let inside = false;
  let cur = '';
  for (const l of plan) {
    if (!inside) { if (l === 'scope:') inside = true; continue; }
    if (l === '---') break;
    if (l.startsWith('  - path: ')) { cur = l.slice('  - path: '.length); continue; }
    if (l.startsWith('    tdd_exemption: ')) {
      const row = `${cur}|${l.slice('    tdd_exemption: '.length)}`;
      if (row.includes(`${p}|`)) return row.slice(row.indexOf('|') + 1);
    }
  }
  return '';
}

/** `reject_generic_justification TEXT`: true when the reason is accepted. @param {string} text */
function justificationOk(text) {
  const norm = asciiLower(text).replace(new RegExp(`^${WS}+`), '').replace(new RegExp(`${WS}+$`), '').replace(new RegExp(`${WS}+`, 'g'), ' ');
  if (['', 'tdd not needed', 'test not needed', 'no test needed', 'not needed', 'configuration change', 'n/a', 'na'].includes(norm)) return false;
  return norm.length >= 20;
}

/** `is_doc_path PATH` (A197). @param {Context} ctx @param {string} p @param {string[]} entries */
function isDocPath(ctx, p, entries) {
  if (inKnowledgeScope(ctx, p)) return true;
  for (const e of entries) {
    if (e.endsWith('/')) { if (p.startsWith(e)) return true; } else if (e.startsWith('*.')) { if (p.endsWith(e.slice(1))) return true; } else if (p === e) return true;
  }
  return false;
}

const EXECUTABLE_DEFAULT = '*.go *.py *.pyw *.js *.mjs *.cjs *.jsx *.ts *.mts *.cts *.tsx *.java *.kt *.kts *.scala *.groovy *.rs *.c *.cc *.cpp *.cxx *.h *.hh *.hpp *.cs *.fs *.vb *.rb *.php *.swift *.m *.mm *.dart *.lua *.pl *.pm *.r *.jl *.ex *.exs *.erl *.hs *.ml *.clj *.sh *.bash *.zsh *.fish *.ps1 *.bat *.cmd *.sql *.vue *.svelte *.gradle';

/** The words of `for x in $(...)`: split on blanks, a glob expanded in the working folder. @param {Context} ctx @param {string[]} list */
function shellWords(ctx, list) { return scopeWords(list, ctx.cwd); }

/** @param {Context} ctx @param {string} dir */
function validateTddExemptions(ctx, dir) {
  const rows = mappingsOrFail(ctx, dir);
  const plan = fileLines(ctx, `${dir}/PLAN.md`);
  const paths = shellWords(ctx, scopePaths(rows));
  checkTypeExemptions(ctx, dir, rows);
  for (const p of paths) {
    const reason = exemptedPath(plan, p);
    if (reason === '') continue;
    if (!justificationOk(reason)) fail(`invalid TDD exemption for ${p}: reason is missing or too generic`);
  }
}

/**
 * `check_type_exemptions RUNDIR` (A202): a content or docs task has the test-first exemption by default, but the plan carries its reason for each document path.
 * @param {Context} ctx @param {string} dir @param {Array<[string, string]>} [given]
 */
export function checkTypeExemptions(ctx, dir, given) {
  const rows = given ?? planScope(ctx, dir).rows;
  const plan = fileLines(ctx, `${dir}/PLAN.md`);
  const paths = shellWords(ctx, scopePaths(rows));
  const taskText = fileText(ctx, `${dir}/TASK.md`);
  if (taskText === null) throw unsupported('TASK.md is not readable');
  const ty = taskType(taskText);
  if (ty === 'content' || ty === 'docs') {
    const globs = ctx.config().get('review.executable_code', EXECUTABLE_DEFAULT);
    const docEntries = expandWords(ctx.config().get('verification.doc_paths', 'docs/ *.md *.mdx *.rst *.adoc'), ctx.cwd);
    for (const p of paths) {
      const r = exemptedPath(plan, p);
      if (pathMatches(p, globs)) {
        if (r !== '') fail(`the ${ty} task type exempts document paths only; ${p} holds code and is never exempt from test-first: remove its tdd_exemption and show RED and GREEN (or ask the user to change the task type)`);
      } else if (isDocPath(ctx, p, docEntries) && r === '') {
        fail(`the ${ty} task type exempts document paths from test-first by default, with the reason written in the plan: add 'tdd_exemption: <specific reason, 20+ characters>' to ${p} in PLAN.md scope`);
      }
    }
  }
}

/** `valid_evidence_file ID DIR FILE ROLE`. @param {Context} ctx @param {string} id @param {string} dir @param {string} file @param {string} role @param {string} path @param {boolean} [sessions] false: the Codex session is not looked up (A494) */
function validEvidenceFile(ctx, id, dir, file, role, path, sessions = true) {
  const f = (/** @type {string} */ k) => fieldOf(fileLines(ctx, file), k);
  if (f('task_id') !== id) return false;
  for (const k of ['task_sha256', 'evidence_sha256']) if (f(k) !== sectionValue(ctx, dir, 'freeze', k)) return false;
  // A403: the plan the record was written under is the frozen one, or one an in-class sibling refreeze (sealed sibling-scope rows) led from to it; the added files need records of their own
  if (revisitedEvidence(ctx, dir, file)) return false;
  if (!acceptedPlanHashes(ctx, dir).has(f('plan_sha256')) && !carriedEvidence(ctx, dir, file, path)) return false;
  const r = f('role');
  const canon = { full_lifecycle: 'lead', implementation_worker: 'implementer', independent_reviewer: 'reviewer', independent_qa: 'qa', independent_verifier: 'verifier' }[/** @type {'lead'} */ (r)] ?? r;
  if (canon !== role) return false;
  const session = sessions ? f('codex_session_id') : '';
  if (session !== '') {
    const base = codexSessionsDir(ctx.env);   // A415: CODEX_SESSION_DIR, else the sessions folder of the Codex config the worker read (CODEX_HOME, else ~/.codex)
    if (isDirectory(base)) {
      if (session.includes('\\') || session.includes('\n')) throw unsupported('session id with a backslash');
      const r2 = procRun('grep', ['-RFl', `"${session}"`, base], ctx);
      if (r2 !== 0) return false;
    }
  }
  return true;
}

/** @param {string} p */
function isDirectory(p) { try { return statSync(p).isDirectory(); } catch { return false; } }
/** @param {string} prog @param {string[]} args @param {Context} ctx */
function procRun(prog, args, ctx) { return proc.run(prog, args, { cwd: ctx.cwd, env: ctx.childEnv(), stdio: ['ignore', 'ignore', 'ignore'] }).status; }

/** `evidence_covers_path FILE PATH`: PATH is one of the comma separated targets of the first `target:` line. @param {Context} ctx @param {string} file @param {string} p */
function evidenceCovers(ctx, file, p) {
  for (const l of fileLines(ctx, file)) {
    if (l.startsWith('target:')) return evidenceTargets(l).includes(p);
  }
  return false;
}

/**
 * The commands that record worker evidence, named in every message that says it is missing (A332): the implementer records RED (the new behaviour's test failing) and GREEN (passing)
 * with `agent.sh worker-evidence`; scratch output, a tdd.json and `validate-tdd.mjs` are not worker evidence.
 * @param {string} id @param {string} [paths]
 */
export function workerEvidenceHowTo(id, paths = '') {
  const cmd = `AGENT_ROLE=implementer .agents/scripts/agent.sh worker-evidence ${id}`;
  return `record it with: printf 'command: <the test command>\\ntarget: ${paths !== '' ? paths : '<path>[,<path>...]'}\\nexpected_failure: <what fails, at least 20 characters, not a stock phrase>\\n' | ${cmd} RED fail while the new test fails, BEFORE the fix; then make the change and record GREEN the same way, without the expected_failure line, with ${cmd} GREEN pass (GREEN is refused when no implementation file changed since RED; when the run was started with test measurement it also needs a line test_durations: <test name>=<milliseconds>[; ...] read from the run output). target lists scope paths, comma-separated (spaces after commas are fine; one record may cover several paths). The records are .agents/runs/${id}/worker-evidence/RED-*.yaml and GREEN-*.yaml. Output saved in scratch/ or a tdd.json is not worker evidence, and validate-tdd.mjs is not this check`;
}

/** The run's topology, else (PENDING, the shipped RUN.yaml, or any other value) the configured default; '' when neither is valid. @param {Context} ctx @param {string} dir */
function topologyOf(ctx, dir) {
  for (const t of [sectionValue(ctx, dir, 'execution', 'topology'), ctx.config().get('default_topology', '')]) if (t === 'standalone' || t === 'orchestrated') return t;
  return '';
}

/**
 * The cheap worker-evidence check (A332), shared by verify-worker-evidence (handoff IMPLEMENTED), `next` and the implementer's DONE submit: for every non-exempt scope path, a valid RED
 * and a valid GREEN or FIX record of the expected role. Reads only; no freeze or exemption validation (the handoff does both). `enforced` is false when the policy does not require
 * worker evidence for the run. `exempt` holds the scope paths without a plan exemption that need no record, by kind (testpaths.mjs `evidenceExemptKind`: a migration file, A455;
 * test code and a build manifest, A473); the callers print them (signals.mjs `evidenceExemptNotes`).
 * @param {Context} ctx @param {string} id
 * @returns {{ enforced: boolean, topology: string, expected: string, missing: string, missingPaths: string[], keptPaths: string[], exempt: import('../signals.mjs').EvidenceExempt }}
 */
export function workerEvidenceMissing(ctx, id) {
  const dir = runDir(ctx, id);
  if (!sectionKeyPresent(ctx, dir, 'worker_evidence', 'required')) return { enforced: false, topology: '', expected: '', missing: '', missingPaths: [], keptPaths: [], exempt: { migration: [], test: [], manifest: [] } };
  const topology = topologyOf(ctx, dir);
  if (topology === '') fail('no valid execution topology resolved: set execution.topology in RUN.yaml or default_topology in .agents/config.yaml');
  const expected = topology === 'standalone' ? 'lead' : 'implementer';
  const evdir = `${dir}/worker-evidence`;
  const rows = mappingsOrFail(ctx, dir);
  const plan = fileLines(ctx, `${dir}/PLAN.md`);
  const missingPaths = [];
  const keptPaths = [];
  /** @type {import('../signals.mjs').EvidenceExempt} */ const exempt = { migration: [], test: [], manifest: [] };
  const names = (/** @type {RegExp} */ re) => listNames(evdir, re).map((n) => `${evdir}/${n}`);
  const red = names(/^RED-.*\.yaml$/);
  const green = [...names(/^GREEN-.*\.yaml$/), ...names(/^FIX-.*\.yaml$/)];
  for (const p of shellWords(ctx, scopePaths(rows))) {
    if (exemptedPath(plan, p) !== '') continue;
    // A455 (issue 488 B-5): no test is asked for a migration file, REVIEW_DATA's migration focus proves it; A473 (issues 516, 517): nor for test code, proved through the cycle of
    // the product path it covers, nor for a build manifest, which has no assertion that could fail. The callers name every path left out this way.
    const kind = evidenceExemptKind(ctx, p);
    if (kind !== '') { exempt[kind].push(p); continue; }
    const redOk = red.some((f) => evidenceCovers(ctx, f, p) && validEvidenceFile(ctx, id, dir, f, expected, p));
    const greenOk = green.some((f) => evidenceCovers(ctx, f, p) && validEvidenceFile(ctx, id, dir, f, expected, p));
    (redOk && greenOk ? keptPaths : missingPaths).push(p);
  }
  return { enforced: true, topology, expected, missing: missingPaths.map((path) => ` ${path}`).join(''), missingPaths, keptPaths, exempt };
}

/**
 * A496 (issue 547): how the last implementer dispatch since the last IMPLEMENTED ended, read from the ledger: 'stopped' (it was dispatched and recorded no result), 'BLOCKED' or
 * 'NEEDS_INPUT' (`file` is that result), '' when it recorded DONE or none was dispatched. A `handoff IMPLEMENTING` does not clear it: only a DONE does.
 * The notes of the SubagentStop hook count as a stop: `specialist-stopped` (ended without a result, also when no `decide` was recorded) and `specialist-resumed` (resumed after its
 * result, stopped without a new submit). The note of the lead's TaskStop (`specialist-stopped of=implementer`, A398) says nothing about a result, so it counts only while no DONE
 * stands: a DONE stands until the run goes back from IMPLEMENTED to IMPLEMENTING, where the next dispatch owes its own. '' for a standalone topology, where the lead implements and no implementer result is due.
 * @param {Context} ctx @param {string} dir @returns {{ state: '' | 'stopped' | 'BLOCKED' | 'NEEDS_INPUT', file: string }}
 */
export function implementerUnfinished(ctx, dir) {
  /** @type {{ state: '' | 'stopped' | 'BLOCKED' | 'NEEDS_INPUT', file: string }} */ let last = { state: '', file: '' };
  if (topologyOf(ctx, dir) === 'standalone') return last;
  let done = false; let implemented = false;
  for (const row of ledgerRows(ctx, dir, /^(handoff:IMPLEMENT(ED|ING)|decide|note|record:implementer:(DONE|BLOCKED|NEEDS_INPUT))$/)) {
    if (row.event === 'decide') { if (/^[0-9]+-implementer\.decision( |$)/.test(row.detail)) last = { state: 'stopped', file: '' }; }
    else if (row.event === 'note') {
      if (/^specialist-(resumed|stopped) role[=:]implementer /.test(row.detail) || (last.state === '' && !done && /^specialist-stopped of=implementer /.test(row.detail))) last = { state: 'stopped', file: '' };
    } else if (row.event === 'handoff:IMPLEMENTING') { if (implemented) { done = false; implemented = false; } }
    else if (row.event.endsWith(':BLOCKED')) last = { state: 'BLOCKED', file: row.detail.split(' ')[0] };
    else if (row.event.endsWith(':NEEDS_INPUT')) last = { state: 'NEEDS_INPUT', file: row.detail.split(' ')[0] };
    else { last = { state: '', file: '' }; done = true; implemented = row.event === 'handoff:IMPLEMENTED'; }
  }
  return last;
}

/**
 * A496 (issue 547): the ONE line that tells the next implementer dispatch where to continue: the scope paths that still lack a valid RED and GREEN (`workerEvidenceMissing`, changed or
 * not). '' when the policy asks no worker evidence. Information only, never fails the command. @param {Context} ctx @param {string} id @returns {string}
 */
export function unfinishedNotice(ctx, id) {
  try {
    const w = workerEvidenceMissing(ctx, id);
    if (!w.enforced) return '';
    const rest = 'keep the change and the records in the tree and continue from them';
    if (w.missingPaths.length === 0) return `note: unfinished implementation (A496): every scope path that needs a test has RED and GREEN, but no DONE is recorded; ${rest}\n`;
    const more = w.missingPaths.length > GAP_SHOWN ? ` and ${w.missingPaths.length - GAP_SHOWN} more` : '';
    return `note: unfinished implementation (A496): ${w.keptPaths.length} scope path(s) have RED and GREEN, ${w.missingPaths.length} still need them: ${w.missingPaths.slice(0, GAP_SHOWN).map(cQuote).join(' ')}${more}; ${rest} (all of them: agent.sh verify-worker-evidence ${id})\n`;
  } catch (e) { if (e instanceof ProoflineError) return ''; throw e; }
}

/** At most this many paths are printed in the evidence-gap notice; the rest are counted (`and N more`, the A403 sibling-test warning's bound). */
const GAP_SHOWN = 10;

/**
 * A474 (issue 518): the ONE notice line naming each scope path that differs from the run's base (`git diff BASE` plus the untracked files, the comparison of signals `changedInfo`),
 * has no tdd_exemption, is not exempt by the trusted data (testpaths `evidenceExemptKind`: a migration file, strict test code, a build manifest; A455, A473) and has no valid RED
 * record of the expected role yet, with the recording command and the A198 way for code already written; '' when there is none or the policy asks no worker evidence. Read from the
 * scope, the base and the records only, never from an agent's statement. It refuses nothing and writes nothing: printed with every worker-evidence record, an implementer's BLOCKED or
 * NEEDS_INPUT submit and the lead's `next` after one; DONE and IMPLEMENTED keep their refusal (`workerEvidenceMissing`, A332).
 * @param {Context} ctx @param {string} id @returns {string}
 */
export function evidenceGapNotice(ctx, id) {
  // fix round 1: printed after a record is written or a result is recorded, so it never fails the command; a ProoflineError (an unreadable run, an unsupported input) gives no notice
  try { return gapNotice(ctx, id); } catch (e) { if (e instanceof ProoflineError) return ''; throw e; }
}

/** The NUL-separated names of a git listing (`-z`: a name git would c-quote comes as its bytes, so a non-ASCII scope path is compared as it is). @param {Context} ctx @param {string[]} args */
function gitNames(ctx, args) {
  const r = git(ctx, args);
  return r.status === 0 ? zNames(r.out) : [];   // A475 fix round 1: a name the records cannot carry is refused (the notice's guard turns that into no notice)
}

/** The role that records the run's worker evidence; '' when the policy asks none or no topology is resolved. @param {Context} ctx @param {string} dir */
function evidenceRole(ctx, dir) {
  if (!sectionKeyPresent(ctx, dir, 'worker_evidence', 'required')) return '';
  const topology = topologyOf(ctx, dir);
  return topology === 'standalone' ? 'lead' : topology === 'orchestrated' ? 'implementer' : '';
}

/** The PATHS (scope paths) that need a RED/GREEN cycle of their own and have no valid RED of role EXPECTED. @param {Context} ctx @param {string} id @param {string} expected @param {string[]} paths @param {boolean} [sessions] */
function withoutRed(ctx, id, expected, paths, sessions = true) {
  const dir = runDir(ctx, id);
  const plan = fileLines(ctx, `${dir}/PLAN.md`);
  const evdir = `${dir}/worker-evidence`;
  const red = listNames(evdir, /^RED-.*\.yaml$/).map((n) => `${evdir}/${n}`);
  return [...new Set(paths)].filter((p) => exemptedPath(plan, p) === '' && evidenceExemptKind(ctx, p) === ''
    && !red.some((f) => evidenceCovers(ctx, f, p) && validEvidenceFile(ctx, id, dir, f, expected, p, sessions)));
}

/**
 * A494 (issue 552 AC-4): the notice of the PreToolUse hook for the PATHS the caller is about to write: those that are scope paths, need a RED and have none (the rule of
 * `evidenceGapNotice`, without its comparison with the base: the write is what changes them). `text` is '' when there is none, when the run is not IMPLEMENTING (no evidence can
 * be recorded then) or when the caller's role does not record the evidence. It refuses nothing and writes nothing. It runs at every write, so the Codex session of a RED is not
 * looked up (a search of the whole sessions folder); the DONE check does that.
 * @param {Context} ctx @param {string} id @param {string[]} paths project-relative, as byte strings @returns {{ paths: string[], text: string }}
 */
export function writeWithoutRedNotice(ctx, id, paths) {
  const dir = runDir(ctx, id);
  const role = evidenceRole(ctx, dir);
  const sc = planScope(ctx, dir);
  if (role === '' || role !== ctx.role || !sc.ok || sectionValue(ctx, dir, 'handoff', 'state') !== 'IMPLEMENTING') return { paths: [], text: '' };
  const gap = withoutRed(ctx, id, role, paths.filter((p) => authorizedPath(sc.rows, p)), false);
  if (gap.length === 0) return { paths: [], text: '' };
  const shown = gap.slice(0, GAP_SHOWN);
  const more = gap.length > GAP_SHOWN ? ` and ${gap.length - GAP_SHOWN} more` : '';
  return { paths: gap, text: `proofline note (A494, information only; this write is not refused): this write changes scope paths that have no RED record yet: ${shown.map(cQuote).join(' ')}${more}. The RED comes before any further code in them: the failing test first (test files need no RED; a stub the test needs to run is fine), then ${workerEvidenceHowTo(id, shown.filter((p) => cQuote(p) === p).join(','))}. DONE is refused for a path without RED and GREEN. This is said once per path` };
}

/** `evidenceGapNotice` without its guard. @param {Context} ctx @param {string} id */
function gapNotice(ctx, id) {
  const dir = runDir(ctx, id);
  const expected = evidenceRole(ctx, dir);
  if (expected === '') return '';
  const sc = planScope(ctx, dir);
  if (!sc.ok) return '';
  // the raw comparison with the base: `git diff <base>` and the untracked files (not changedInfo's filtering of baseline or control-plane paths)
  const b = sectionValue(ctx, dir, 'repository', 'base_sha');
  const changed = new Set([
    ...gitNames(ctx, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', b === '' || b === 'PENDING' ? 'HEAD' : b, '--']),
    ...gitNames(ctx, ['ls-files', '--others', '--exclude-standard', '-z']),
  ]);
  const gap = withoutRed(ctx, id, expected, shellWords(ctx, scopePaths(sc.rows)).filter((p) => changed.has(p)));
  if (gap.length === 0) return '';
  const shown = gap.slice(0, GAP_SHOWN);
  const more = gap.length > GAP_SHOWN ? ` and ${gap.length - GAP_SHOWN} more` : '';
  // the recording command names only the shown paths that print as they are: a path cQuote changes is named in the list, not inside the printf text
  const plain = shown.filter((p) => cQuote(p) === p);
  return `note: changed scope paths without a RED record yet (A474, information only; DONE is refused until each has RED and GREEN): ${shown.map(cQuote).join(' ')}${more}; ${workerEvidenceHowTo(id, plain.join(','))}. Code written before its RED: save the file to scratch, put it back to the base content (git show <base>:<path>, or a failing stub for a new file; never delete a file), record RED, restore it, record GREEN, all in one turn (A198)\n`;
}

/** @param {Context} ctx @param {string} id */
export function verifyWorkerEvidence(ctx, id) {
  ctx.fpMode = 'refresh';
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  if (!sectionKeyPresent(ctx, dir, 'worker_evidence', 'required')) { ctx.out(`worker-evidence not policy-enforced for ${id}\n`); return 0; }
  checkFreeze(ctx, id);
  validateTddExemptions(ctx, dir);
  const w = workerEvidenceMissing(ctx, id);
  const note = evidenceExemptNotes(w.exempt);
  if (w.missing !== '') fail(`worker-evidence verification failed: ${id}: missing valid RED+GREEN implementation evidence (topology=${w.topology}, expected role=${w.expected}; or TDD exemption) for:${w.missing}${note === '' ? '' : `; ${note.trim().split('\n').join('; ')}`}`);
  ctx.out(`worker-evidence verified: ${id} (topology=${w.topology})\n${note}`);
  return 0;
}

// ---- validate --------------------------------------------------------------------------------------------------------------------

/** `verify_bindings ID`: every gate record and waiver is bound in the ledger. @param {Context} ctx @param {string} id */
function verifyBindings(ctx, id) {
  const dir = runDir(ctx, id);
  if (!gatesEnforced(ctx, dir)) return;
  let bad = '';
  for (const [sub, ere] of /** @type {Array<[string, string]>} */ ([['gates', '(gate:|REOPEN$)'], ['waivers', 'waive$']])) {
    const all = listNames(`${dir}/${sub}`, /^[0-9]{3}-.*\.yaml$/);
    if (!all.length) continue;
    const ok = boundNames(ctx, dir, sub, ere, all);
    for (const n of all) if (!ok.includes(n)) bad += ` ${sub}/${n}`;
  }
  if (bad !== '') fail(`records not bound in the ledger by the command that writes them (hand-written or edited; every gate evaluation ignores them):${bad}`);
}

/** `validate_captured_baseline DIR` @param {Context} ctx @param {string} dir */
function validateCapturedBaseline(ctx, dir) {
  const sha = sectionValue(ctx, dir, 'repository', 'base_sha');
  if (sha === '' || sha === 'PENDING' || sha.includes('<') || /[^0-9a-f]/.test(sha)) fail('invalid repository.base_sha');
  if (git(ctx, ['rev-parse', '--verify', `${sha}^{commit}`]).status !== 0) fail('repository.base_sha is not a known commit');
  const lines = fileLines(ctx, `${dir}/RUN.yaml`);
  let inside = false;
  let status = false;
  let type = '';
  let bad = false;
  const sections = new Set();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!inside) { if (l === 'baseline:') inside = true; continue; }
    if (new RegExp(`^[^ \\t\\n\\v\\f\\r]`).test(l)) break;
    if (l === '  status: captured') { status = true; continue; }
    const t = /^ {2}(tracked|untracked):$/.exec(l);
    if (t) { type = t[1]; sections.add(type); continue; }
    if (l.startsWith('    - path: ')) {
      const p = l.slice('    - path: '.length);
      const next = lines[i + 1];
      i++;
      if (p === '' || type === '' || next === undefined || !next.startsWith('      sha256: ')) bad = true;
      else {
        const value = next.slice('      sha256: '.length).replace(/"/g, '');
        if (!((value.length === 64 && /^[0-9a-f]+$/.test(value)) || (type === 'tracked' && value === 'missing'))) bad = true;
      }
    }
  }
  if (!status || !sections.has('tracked') || !sections.has('untracked') || bad) fail('invalid captured baseline entries');
}

/** @param {Context} ctx @param {string} id */
function validate(ctx, id) {
  ctx.fpMode = 'refresh';
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  for (const f of ['TASK.md', 'PLAN.md', 'RUN.yaml']) if (!isFile(`${dir}/${f}`)) fail(`missing required artifact: ${f}`);
  verifyBindings(ctx, id);
  if (pipelineNeeds(ctx, dir, 'evidence') === 'yes' && !isFile(`${dir}/EVIDENCE.md`)) fail('missing required artifact: EVIDENCE.md');
  if (pipelineNeeds(ctx, dir, 'qa') === 'yes' && !isFile(`${dir}/QA_PLAN.md`)) fail('missing required artifact: QA_PLAN.md');
  if (sectionKeyPresent(ctx, dir, 'completion_report', 'required') && !isFile(`${dir}/COMPLETION_REPORT.md`)) fail('missing required artifact: COMPLETION_REPORT.md');
  if (!validateControlArtifacts(ctx, id)) return 1;
  if (!planScope(ctx, dir).ok) return 1;
  if (sectionValue(ctx, dir, 'baseline', 'status') !== 'captured') fail(`baseline missing or pending: ${id}`);
  validateCapturedBaseline(ctx, dir);
  freshness(ctx, id);
  let rc = verifyScope(ctx, id, true);
  if (rc !== 0) return rc;
  rc = verifyKnowledgeScope(ctx, id);
  if (rc !== 0) return rc;
  rc = verifyHandoff(ctx, id, true);
  if (rc !== 0) return rc;
  ctx.out(`run validated: ${id}\n`);
  return 0;
}

/** @type {Record<string, (ctx: Context, args: string[]) => number>} */
export const VERIFY_HANDLERS = {
  'verify-freeze': (ctx, args) => verifyFreeze(ctx, needId(args)),
  'verify-scope': (ctx, args) => verifyScope(ctx, needId(args), false),
  'verify-knowledge-scope': (ctx, args) => verifyKnowledgeScope(ctx, needId(args)),
  freshness: (ctx, args) => freshness(ctx, needId(args)),
  'verify-handoff': (ctx, args) => verifyHandoff(ctx, needId(args), false),
  'verify-qa-plan': verifyQaPlan,
  'verify-worker-evidence': (ctx, args) => verifyWorkerEvidence(ctx, needId(args)),
  validate: (ctx, args) => validate(ctx, needId(args)),
};

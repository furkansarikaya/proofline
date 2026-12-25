// @ts-check
// Stage 4, package 4B: `freeze` and `refreeze`, with the checks only they use: the task-source copy and boundary rules (A202), the plan-contract coverage
// check (A129), the pipeline artifact contract with the split question (A171), the scope-existence rule, the mutation budget, the approvals the freeze
// consumes and the hashes it records. Messages and the order of the checks and of the writes are those of agent.sh 0.0.47: the freeze consumes
// approvals, so nothing is consumed before the last check has passed.
import { recordEvidenceBaseline, recordRevisitedEvidence, recordSelectiveEvidence, selectiveEvidence } from './evidencecarry.mjs';
import { countedScope, planRiskProblem } from './plan-lint-rules.mjs';
import { runtimeScope } from './ctlcheck.mjs';
import { appendFileSync, existsSync, lstatSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { SPLIT_PREF_RULE, docPreference, docPreferenceCovers, splitPreferenceBound } from './standing.mjs';
import { fail } from './errors.mjs';
import { approvalsDirOf, approvedBatchTask, findApproval, latestRequest, pendingRequest, seq3 } from './approvals.mjs';
import { batchDownloadSources, bdOf, bid } from './batch.mjs';
import { dependencyNeed, probeWithoutLocks, restoreApprovalNeeded, restoreAsked, restoreBlockReason, restoreState, restoreUnsupported, runRestore, withEarlierAdvisories } from './deprestore.mjs';
import { takeCommandLocks } from './lock.mjs';
import { lintWarning } from './commandsprop.mjs';
import { batchAnswerRow } from './knownissues.mjs';
import { restoreApprovalKind, approvalBound, consumeApproval, mutantNeedFor, mutationBudget, nextNum, planTestAcs, requestApproval, requestApprovals, requireOpenRun, runLanguage, scopeExceptionRows, scopeTriggers } from './approve.mjs';
import { applyApprovedBudget } from './gatecmd.mjs';
import { dbGuardCheck } from './dbguard.mjs';
import { fullFingerprint, gateFingerprint, hashFile } from './fingerprint.mjs';
import { fixRoundsUsed, maxFixRounds, reviewBudgetAboveDefaults } from './gates.mjs';
import { sha256 } from './hash.mjs';
import { verifySeal } from './ledger.mjs';
import { enforceTaskBranch, localTaskSource, localTaskSourceRun, setRunValue, taskSourceContractHash, verifyTaskSourceStatus } from './lifecycle.mjs';
import { languageFailText, languageScanFiles } from './language.mjs';
import { led, quietly } from './lifeutil.mjs';
import { freezeHashPresent } from './next.mjs';
import { isFile, skillFile, skillMissingNote, skillScript, skillsHome } from './paths.mjs';
import { PathKinds, planKindClaims, scopeKindRows } from './pathkind.mjs';
import { planMigrationShape } from './plancheck.mjs';
import * as proc from './proc.mjs';
import { askQuestion, verifyAssumptions } from './questions.mjs';
import { fileLines, fileText, gateField, ledgerRows, gatesEnforced, ledgerLines, planDestructive, planScope, planSectionPresent, scopePaths, siblingTestPaths, sectionKeyPresent, sectionValue, textLines } from './records.mjs';
import { requireRun, runDir } from './runs.mjs';
import { planEntries, pipelineClass, pipelineClassValid, pipelineDeclared, pipelineNeeds, pipelineValue, riskConfigHash, runAutonomy, validationCandidates, planValidationMissing } from './signals.mjs';
import { asciiLower } from './shellglob.mjs';
import { normRelPath, scopeBad, scopeEntries, scopeEntryCovers, sectionLines, taskType } from './taskfile.mjs';
import { taskDefectFixes } from './plancheck.mjs';
import { exceptionLines, exceptionsBaseline, exceptionsHash, exceptionsRow, writeExceptionsBase } from './testreview.mjs';
import { unapprovedExceptions } from './exceptionsapproval.mjs';
import { exemptedPath, checkTypeExemptions, pipelineSignature, verifyQaPlanBound, workerEvidenceMissing } from './commands/verify.mjs';
import { pathsExecutable, requireTaskDefects } from './handoff.mjs';
import { sharedDirOf, sortedNames } from './approvals.mjs';
import { latin1Buf, fsAt } from './wirebytes.mjs';
import { bytes } from './config.mjs';
import { rebindQaPlan, recordQaBind } from './qarebind.mjs';
import { coverText, recordPlanRest, siblingClass, siblingInClass, siblingScan } from './siblingscope.mjs';

/** @typedef {import('./context.mjs').Context} Context */

const WS = '[ \\t\\n\\v\\f\\r]';
const refreezeHint = (/** @type {string} */ id) => `Expected: agent.sh refreeze ${id} <AMENDMENT-FILE-NAME>, where the file exists at .agents/runs/${id}/amendments/<NNN>.md, is new (one amendment, one refreeze) and says what changed and why. Example: write amendments/001.md ("Adds AC-4 to PLAN scope: the footer link"), edit PLAN.md to match, then: agent.sh refreeze ${id} 001.md`;

/** @param {string[]} a `sort` in byte order */
const sorted = (a) => [...a].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));

/** `require_scope_mapping ID` (A101) @param {Context} ctx @param {string} id */
export function requireScopeMapping(ctx, id) {
  const sc = planScope(ctx, runDir(ctx, id));
  if (!(sc.ok && sc.rows.length > 0)) fail("invalid scope mapping: fix PLAN.md ## Scope entries: each entry needs `path` and `criteria:` (a non-empty flow list such as [AC-1]); run the plan-contract validator (skills/plan-contract/scripts/validate-plan.mjs)");
}

/** `require_ac_coverage ID` (A129) @param {Context} ctx @param {string} id */
export function requireAcCoverage(ctx, id) {
  const home = skillsHome(ctx);   // A458: the main tree's copy in a run worktree
  const script = skillFile(home, 'plan-contract', 'validate-plan.mjs');
  const dir = runDir(ctx, id);
  const cls = pipelineClass(ctx, dir);
  if (!isFile(script)) { const n = skillMissingNote(home, 'plan-contract', 'validate-plan.mjs'); ctx.out(`note: AC coverage not checked (the plan-contract skill is not installed)\n${n !== '' ? `${n}\n` : ''}`); return; }
  if (cls === '') { ctx.out('note: AC coverage not checked (the run has no pipeline classification)\n'); return; }
  const r = proc.run(process.execPath, [skillScript(home, 'plan-contract', 'validate-plan.mjs'), `${dir}/PLAN.md`, `${dir}/TASK.md`, '--class', cls, '--repo', ctx.root, '--config', ctx.configFile], { cwd: ctx.cwd, env: ctx.childEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
  const output = textLines(r.stdout.toString('latin1'));
  for (const line of output) if (line.startsWith('warning: Verification command ')) ctx.out(`${line}\n`);
  const hits = output.filter((l) => /: maps to no scope path and no explicit test$|: maps to no criterion$/.test(l));
  if (hits.length === 0) return;
  const joined = hits.map((h) => `${h};`).join('').replace(/;$/, '');
  fail(`plan defect: ${joined} -- add AC-n to \`criteria:\` of the PLAN.md scope entries (front matter) that implement it, or name an explicit test for it in \`## Tests\`; freeze again (A129)`);
}

// ---- the task's own boundaries (A202) -----------------------------------------------------------------------------------------

/** `scope_path_listed PATH ENTRIES [fold]` @param {string} p @param {string[]} entries @param {boolean} fold */
function scopePathListed(p, entries, fold) {
  const low = (/** @type {string} */ s) => (fold ? asciiLower(s) : s);
  for (const e of entries) {
    if (e === '') continue;
    const ne = low(normRelPath(e)); const np = low(normRelPath(p));
    if (ne === '') continue;
    if (scopeEntryCovers(ne, np)) return true;
  }
  return false;
}

/** The trailing blanks of each line dropped, the lines of a section joined, a trailing newline dropped (`$(... | sed 's/[[:space:]]*$//')`). @param {string[]} lines */
function normSection(lines) { return lines.map((l) => l.replace(/\r/g, '').replace(/[ \t\n\v\f\r]*$/, '')).join('\n').replace(/\n+$/, ''); }

/** `require_task_copy_matches_source ID` @param {Context} ctx @param {string} id */
export function requireTaskCopyMatchesSource(ctx, id) {
  const dir = runDir(ctx, id);
  if (!localTaskSourceRun(ctx, id)) return;
  const p = sectionValue(ctx, dir, 'task_source', 'path');
  const abs = fsAt(ctx.root, p);
  if (p === '' || !isFile(abs) || isLink(abs)) return;
  const src = fileText(ctx, abs);
  if (src === null) return;
  if (!(`${(textLines(src)[0] ?? '').replace(/\r/g, '')}`).startsWith(`# Task: ${id} `)) return;
  const run = fileText(ctx, `${dir}/TASK.md`) ?? '';
  const a = taskType(src); const b = taskType(run);
  if (a !== b) fail(`the run's TASK.md says type ${b} but the task file ${p} says ${a}: the type is the user's, an agent cannot change it before the freeze. Restore the run copy from the task file (A202)`);
  for (const h of ['Allowed scope', 'Forbidden scope', 'Existing pattern references']) {
    const x = normSection(sectionLines(src, h)); const y = normSection(sectionLines(run, h));
    if (x !== y) {
      const xs = x.split('\n').map((l) => `- ${l}`).slice(0, 3).map((l) => `${l} `).join('');
      const ys = y.split('\n').map((l) => `+ ${l}`).slice(0, 3).map((l) => `${l} `).join('');
      fail(`the run's TASK.md differs from the task file ${p} in '## ${h}' (- task file, + run copy): ${xs}/ ${ys}. A boundary is the user's; restore the run copy from the task file (A202)`);
    }
  }
}

/** @param {string | Buffer} f */
function isLink(f) { try { return lstatSync(f).isSymbolicLink(); } catch { return false; } }

/** `require_task_boundaries ID` @param {Context} ctx @param {string} id */
export function requireTaskBoundaries(ctx, id) {
  const dir = runDir(ctx, id);
  const t = fileText(ctx, `${dir}/TASK.md`);
  if (t === null) return;
  const sc = planScope(ctx, dir);
  const paths = scopePaths(sc.rows);
  for (const h of ['Forbidden scope', 'Allowed scope', 'Existing pattern references']) {
    const bad = scopeBad(t, h)[0] ?? '';
    if (bad !== '') fail(`the task section '## ${h}' has an entry that is not a path or glob: "${bad}". Write one path, folder or glob per bullet, each in backticks, e.g. - \`src/billing/\` or - \`**/*.sql\`, several per bullet allowed (a sentence is not a boundary and is never guessed at, so the freeze is refused until the user fixes the task) (A202)`);
  }
  const forb = scopeEntries(t, 'Forbidden scope');
  if (forb.length > 0) {
    for (const p of paths) if (scopePathListed(p, forb, true)) fail(`plan scope path ${p} is inside the task's Forbidden scope: the freeze is refused and nothing waives it (an agent cannot lift a boundary the user wrote). Remove the path from the plan, or the user changes the task's Forbidden scope himself (A202)`);
  }
  const allow = scopeEntries(t, 'Allowed scope');
  if (allow.length > 0) {
    let out = '';
    for (const p of paths) if (!scopePathListed(p, allow, false)) out += ` ${p}`;
    if (out !== '') {
      const ba = batchAnswerRow(ctx, id, 'scope');
      if (ba !== null && ba[0] === 'b') ctx.err(`note: plan paths outside the task's Allowed scope:${out}; freezing on the user's batch answer ${ba[2]} (A202)\n`);
      else fail(`plan scope path(s) outside the task's Allowed scope:${out}. Plan inside it, or ask the user: they widen the Allowed scope in the task, or answer the batch pre-flight question about it with the option that allows the paths (A202)`);
    }
  }
  const refs = scopeEntries(t, 'Existing pattern references');
  const plan = fileText(ctx, `${dir}/PLAN.md`) ?? '';
  for (const r of refs) {
    if (r === '' || /[*?[]/.test(r)) continue;
    if (!existsSync(fsAt(ctx.root, r.replace(/\/$/, '')))) fail(`the task's Existing pattern references name ${r}, which does not exist in the repository: the user corrects the reference (A202)`);
    if (!plan.includes(r)) fail(`PLAN.md does not mention the task's Existing pattern reference ${r}: name it where the plan follows that pattern (or says why it cannot), in the architecture, scope or tests text, and freeze again (A202)`);
  }
}

// ---- the pipeline artifact contract and the split question (A171) --------------------------------------------------------------

/** `plan_rollback_present PLAN` @param {string} text */
function planRollbackPresent(text) {
  let inside = false;
  for (const line of textLines(text)) {
    if (line.startsWith('## ')) { inside = new RegExp(`^## Risk${WS}*$`).test(line); continue; }
    if (!inside) continue;
    if (new RegExp(`^rollback:${WS}*[^ \\t\\n\\v\\f\\r]`).test(line.replace(/^[-*][ \t\n\v\f\r]*/, ''))) return true;
  }
  return false;
}

/**
 * `split_token ID COUNT`. A437 (issue 449): the paths of `## Sibling tests` that are in-class siblings (`siblingInClass` of A403: an existing test or fixture data under a top-level test
 * folder) are left out, so an amendment that only adds such tests keeps the split answer the user gave for the plan; any other scope path, a product file with a test-like name listed
 * there included, is part of the token and asks again. @param {Context} ctx @param {string} dir @param {number} n
 */
function splitToken(ctx, dir, n) {
  const pk = new PathKinds(ctx);
  const paths = sorted(scopePaths(planScope(ctx, dir).rows.filter(([p, c]) => c !== 'SIBLING' || !siblingInClass(pk, p))));
  return `${n}@${sha256(paths.length === 0 ? '' : `${paths.join('\n')}\n`).slice(0, 12)}`;
}

/** `split_state ID TOKEN` @param {Context} ctx @param {string} dir @param {string} tok */
function splitState(ctx, dir, tok) {
  let pend = ''; let decl = '';
  const reSplit = new RegExp(`^${WS}*SPLIT: ${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${WS}*$`);
  let names = [];
  try { names = readdirSync(`${dir}/questions`).filter((n) => /^[0-9]{3}\.md$/.test(n)).sort(); } catch { /* none */ }
  for (const n of names) {
    const q = fileText(ctx, `${dir}/questions/${n}`) ?? '';
    if (!textLines(q).some((l) => reSplit.test(l))) continue;
    const af = `${dir}/questions/${n.replace(/\.md$/, '')}.answer.md`;
    if (!existsSync(af)) { pend = `questions/${n}`; continue; }
    const body = fileText(ctx, af) ?? '';
    const rows = textLines(body);
    let i = 1;
    while (i < rows.length && rows[i] !== '---') i++;
    const unq = rows.slice(i + 1).map((l) => l.replace(/^> /, '').replace(/^>$/, '')).join('\n');
    const t = asciiLower(unq.replace(/[ \t\n\v\f\r]+/g, ' ').replace(/^ /, ''));
    const rest = t.slice('proceed without splitting'.length);
    const neg = /(^|[^A-Za-z])(not|never|no|n't|if|unless|but|except|until|yet|wait|maybe|or|actually|instead)([^A-Za-z]|$)/;
    if (gateField(ctx, af, 'answered_by') === 'user' && /^proceed without splitting/.test(t) && !neg.test(` ${rest} `)) return `accepted questions/${n.replace(/\.md$/, '')}.answer.md`;
    decl = `questions/${n.replace(/\.md$/, '')}.answer.md`;
  }
  if (pend !== '') return `pending ${pend}`;
  if (decl !== '') return `declined ${decl}`;
  return 'none';
}

/** `split_check ID CLASS COUNT MAX` @param {Context} ctx @param {string} id @param {string} cls @param {number} n @param {number} max @param {string} detail */
function splitCheck(ctx, id, cls, n, max, detail) {
  const dir = runDir(ctx, id);
  const tok = splitToken(ctx, dir, n);
  const st = splitState(ctx, dir, tok);
  const ba = batchAnswerRow(ctx, id, 'split');
  if (ba !== null && (ba[0] === 'b' || ba[0] === 'c') && /^[0-9]+$/.test(ba[1]) && n <= Number(ba[1])) {
    ctx.err(`note: ${n} code paths exceed the ${cls} limit of ${max}; freezing without splitting on the user's batch answer ${ba[2]} (up to ${ba[1]})\n`);
    led(ctx, id, 'split_override', '-', '-', `scope_paths=${n} max=${max} class=${cls} answer=batch:${ba[2]}`);
    return;
  }
  // A419 item 5: the user's standing split preference (verified against the user's typed answer at every use), up to its bound; never a CRITICAL run
  const sp = splitPreferenceBound(ctx, cls);
  if (n <= sp) {
    ctx.err(`note: ${n} code paths exceed the ${cls} limit of ${max}; freezing without splitting on your standing preference ${SPLIT_PREF_RULE} (up to ${sp}; revoke: "revoke ${SPLIT_PREF_RULE}")\n`);
    led(ctx, id, 'split_override', '-', '-', `scope_paths=${n} max=${max} class=${cls} answer=standing:${SPLIT_PREF_RULE}:${sp}`);
    return;
  }
  if (st.startsWith('accepted')) {
    ctx.err(`note: ${n} scope paths exceed the ${cls} limit of ${max}; freezing without splitting on the user's answer (${st.slice('accepted '.length)})\n`);
    led(ctx, id, 'split_override', '-', '-', `scope_paths=${n} max=${max} class=${cls} answer=${st.slice('accepted '.length)}`);
    return;
  }
  if (st.startsWith('pending')) fail(`this plan has ${n} code paths (content, document, test, fixture and generated paths are not counted); the ${cls} pipeline allows at most ${max}. The split question ${st.slice('pending '.length)} is unanswered (relay it: 'agent.sh questions ${id}'): the user splits the task or answers 'proceed without splitting'${detail}`);
  const parts = Math.floor((n + max - 1) / max);
  const q = runLanguage(ctx, id) === 'tr'
    ? `1. Plan ${n} kapsam yolu içeriyor; ${cls} hattı en fazla ${max} yola izin verir. Görev bölünsün mü? Önerim: her biri en fazla ${max} yol içeren en az ${parts} göreve bölmek (task-author bölme akışı).\n   SPLIT: ${tok}\n   seçenekler: "böl" (task-author görevi böler, bu koşu daralır) | "proceed without splitting" (bölmeden devam; cevabınızla kayda geçer)\n   önerilen: böl\n   neden: büyük kapsam gözden geçirmeyi ve geri almayı zorlaştırır; bölmeden devam yalnızca sizin açık cevabınızla olur\n`
    : `1. The plan has ${n} scope paths; the ${cls} pipeline allows at most ${max}. Split the task? Proposal: split it into at least ${parts} tasks of at most ${max} scope paths each (the task-author split flow).\n   SPLIT: ${tok}\n   options: "split" (task-author splits the task, this run is narrowed) | "proceed without splitting" (the phrase is part of the answer; recorded as the user's override)\n   recommended: split\n   why: a wide scope is hard to review and to roll back; continuing unsplit happens only on your explicit answer\n`;
  if (st === 'none' || st.startsWith('declined')) askQuestion(ctx, id, Buffer.from(q, 'utf8').toString('latin1'));
  fail(`this plan has ${n} code paths (content, document, test, fixture and generated paths are not counted); the ${cls} pipeline allows at most ${max}. Propose the split to the user: at least ${parts} tasks of at most ${max} paths each (task-author split flow). Question recorded (relay it: 'agent.sh questions ${id}'); the user answers 'proceed without splitting' to continue unsplit, which is recorded${detail}`);
}

/** `pipeline_check ID`: required artifacts exist, unrequired ones do not, class plan rules hold. @param {Context} ctx @param {string} id */
export function pipelineCheck(ctx, id) {
  const dir = runDir(ctx, id);
  if (gatesEnforced(ctx, dir)) {
    if (!pipelineDeclared(ctx, dir)) fail('RUN.yaml has no pipeline block (create the run from .agents/templates/RUN.yaml)');
    if (!pipelineClassValid(pipelineClass(ctx, dir))) fail(`run ${id} is not classified: run 'agent.sh classify ${id} <TRIVIAL|STANDARD|COMPLEX|CRITICAL>' first`);
  }
  const cls = pipelineClass(ctx, dir);
  for (const [key, file] of [['evidence', 'EVIDENCE.md'], ['qa', 'QA_PLAN.md']]) {
    if (pipelineNeeds(ctx, dir, key) === 'yes') { if (!isFile(`${dir}/${file}`)) fail(`missing ${file} (required by the ${cls === '' ? 'default' : cls} pipeline)`); } else if (existsSync(`${dir}/${file}`)) fail(`${file} is not part of the ${cls === '' ? 'default' : cls} pipeline; remove it (no artifacts without a consumer)`);
  }
  const plan = fileText(ctx, `${dir}/PLAN.md`);
  if (pipelineNeeds(ctx, dir, 'architect') === 'yes' && !planSectionPresent(plan, 'Architecture')) fail(`the ${cls} pipeline requires an '## Architecture' section in PLAN.md (the Architect's contribution)`);
  if (planDestructive(plan) === 'invalid') fail("PLAN.md '## Data' must start with 'destructive: yes' or 'destructive: no'");
  const bad = planRiskProblem(plan ?? '');
  if (bad !== '') fail(bad);
  let maxText = pipelineValue(ctx, cls, 'max_scope_paths');
  if (maxText === '' && cls !== '') maxText = '15';
  if (maxText !== '') {
    const pk = new PathKinds(ctx);
    // A362: a sibling test (row criteria SIBLING) is a scope path but is not counted against the code-path limit
    const badSib = siblingTestPaths(fileText(ctx, `${dir}/PLAN.md`)).filter((p) => !pk.siblingOk(p));
    if (badSib.length > 0) fail(`PLAN.md '## Sibling tests' lists a path that is not a test or fixture file: ${badSib.join(' ')}. Sibling tests are existing tests and test data only (they are scoped but not counted against max_scope_paths); move product code to the normal scope list`);
    // A364: a test or fixture path is not counted either, unless the plan claims another kind for it (a stricter claim is honoured, as everywhere: the path counts as code)
    // A455: nor a generated path (ecosystems.json `generated_paths`: the files a migration tool writes beside the migration), unless the plan claims a kind other than code for it
    const claims = new Map(planKindClaims(fileText(ctx, `${dir}/PLAN.md`) ?? '').map((l) => [l.slice(0, l.lastIndexOf('|')), l.slice(l.lastIndexOf('|') + 1)]));
    const counted = countedScope(scopePaths(planScope(ctx, dir).rows.filter(([p, c]) => c !== 'SIBLING' || !pk.siblingOk(p))), claims, pk);
    const n = counted.length;
    const detail = counted.map(({ path, rule }) => `\n- ${path}: ${rule}`).join('');
    const max = Number(maxText);
    if (n > max) {
      if (cls === 'TRIVIAL') fail(`the ${cls} pipeline allows at most ${maxText} code paths (content, document, test, fixture and generated paths are not counted); this plan has ${n} ${bytes('—')} reclassify${detail}`);
      splitCheck(ctx, id, cls, n, max, detail);
    }
  }
  if (cls === 'TRIVIAL') {
    const code = pathsExecutable(ctx, planScope(ctx, dir).ok ? scopePaths(planScope(ctx, dir).rows) : []);
    if (code.length > 0) fail(`the TRIVIAL pipeline covers text and configuration only; scope has executable code:${code.map((c) => ` ${c}`).join('')} ${bytes('—')} classify STANDARD ('agent.sh classify ${id} STANDARD', write the evidence and QA plan it requires, then amend and 'agent.sh refreeze ${id} <AMENDMENT>' on a frozen run)`);
  }
}

// ---- scope existence, mutation budget, assumptions ----------------------------------------------------------------------------

/** `scope_new_paths PLAN`: the paths marked `new: true`. @param {string} text */
function scopeNewPaths(text) {
  let inside = false; let p = '';
  /** @type {string[]} */ const out = [];
  for (const l of textLines(text)) {
    if (!inside) { if (l === 'scope:') inside = true; continue; }
    if (l === '---') break;
    if (l.startsWith('  - path: ')) { p = l.slice('  - path: '.length); continue; }
    if (new RegExp(`^    new:${WS}*true${WS}*$`).test(l)) out.push(p);
  }
  return out;
}

/** `verify_scope_existence ID MODE` @param {Context} ctx @param {string} id @param {string} mode */
export function verifyScopeExistence(ctx, id, mode) {
  const dir = runDir(ctx, id);
  const old = mode === 'refreeze' ? sectionValue(ctx, dir, 'freeze', 'scope_paths').split(',') : [];
  const fresh = scopeNewPaths(fileText(ctx, `${dir}/PLAN.md`) ?? '');
  for (const p of scopePaths(planScope(ctx, dir).rows)) {
    if (old.length > 0 && old.includes(p)) continue;
    if (fresh.includes(p)) { if (existsSync(fsAt(ctx.root, p))) fail(`scope path ${p} is marked 'new: true' but already exists`); } else if (!existsSync(fsAt(ctx.root, p))) fail(`scope path ${p} does not exist; mark it 'new: true' when the task creates it`);
  }
}

/** `require_mutation_budget ID` @param {Context} ctx @param {string} id */
function requireMutationBudget(ctx, id) {
  const dir = runDir(ctx, id);
  const n = mutantNeedFor(ctx, id);
  const b = mutationBudget(ctx, id);
  if (!(BigInt(n) > BigInt(b))) return;
  if (applyApprovedBudget(ctx, id)) return;   // A359: the budget the user already approved for this plan is applied here
  const r = latestRequest(ctx, id, 'mutation_budget');
  if (!(r !== null && gateField(ctx, r, 'bound') === approvalBound(ctx, id, 'mutation_budget'))) requestApproval(ctx, id, 'mutation_budget');
  fail(`${n === planTestAcs(fileText(ctx, `${dir}/PLAN.md`) ?? '') ? `PLAN ## Tests names ${n} criteria` : `the plan needs a mutation budget of ${n} (its ## Test review budget)`} but the mutation budget is ${b} (one claim mutant per criterion is the minimum): relay the approval request above once; after the user's approval run 'agent.sh raise-budget ${id} ${n}' and freeze again (or cut criteria from the plan)`);
}

/** `verify_plan_validation ID` (A162) @param {Context} ctx @param {string} id */
function verifyPlanValidation(ctx, id) {
  const f = `${runDir(ctx, id)}/PLAN.md`;
  if (!isFile(f)) return;
  const m = planValidationMissing(ctx, fileText(ctx, f)).join(', ');
  if (m !== '') fail(`PLAN.md ## Contracts declares an entry point that takes external input, but ## Validation has no complete line for: ${m}. Write one line per entry point: '- <entry point>: accepts <what>; limits <limits>; rejected at <where, server side>' (A162)`);
}

// ---- the approvals a freeze consumes -----------------------------------------------------------------------------------------

/** `intent_scope_answers ID D-n` @param {Context} ctx @param {string} dir @param {string} a */
function intentScopeAnswers(ctx, dir, a) {
  let out = '';
  let names = [];
  try { names = readdirSync(`${dir}/questions`).filter((n) => /^[0-9]{3}\.md$/.test(n)).sort(); } catch { /* none */ }
  const re = new RegExp(`^${WS}*USER_ONLY: scope ${a}${WS}*$`);
  for (const n of names) {
    const q = fileText(ctx, `${dir}/questions/${n}`) ?? '';
    if (!textLines(q).some((l) => re.test(l))) continue;
    const af = `${dir}/questions/${n.replace(/\.md$/, '')}.answer.md`;
    if (!isFile(af)) continue;
    if (gateField(ctx, af, 'answered_by') !== 'user') continue;
    const rows = textLines(fileText(ctx, af) ?? '');
    let i = 1;
    while (i < rows.length && rows[i] !== '---') i++;
    out += `${rows.slice(i + 1).map((l) => l.replace(/^> /, '').replace(/^>$/, '')).join('\n')}\n`;
  }
  return out;
}

/** `verify_intent_provenance ID`: the scope decisions of INTENT.md whose user answer is in no captured prompt. @param {Context} ctx @param {string} id @returns {string[]} */
function verifyIntentProvenance(ctx, id) {
  const dir = runDir(ctx, id);
  let f = `${dir}/design/INTENT.md`;
  if (!isFile(f)) f = `${ctx.root}/${ctx.config().get('tasks.dir', '.agents/tasks')}/${id}/design/INTENT.md`;
  const hist = `${sharedDirOf(ctx, 'prompts')}/history`;
  if (!isFile(f)) return [];
  // one entry per history file (a message): the files carry no line end (capture.mjs), so an answer must lie inside ONE message, never across two (A247)
  const messages = sortedNames(hist, /^/).map((n) => (fileText(ctx, `${hist}/${n}`) ?? '').replace(/[ \t\n]+/g, ' '));
  const trim = (/** @type {string} */ s) => s.replace(/^[ \t]+|[ \t]+$/g, '');
  /** @type {Array<[string, string]>} */ const scope = [];
  /** @type {Array<[string, string]>} */ const rounds = [];
  let sec = '';
  for (const line of textLines(fileText(ctx, f) ?? '')) {
    if (line.startsWith('## ')) { sec = line.startsWith('## Decision tree') ? 'tree' : line.startsWith('## Rounds') ? 'rounds' : ''; continue; }
    const fl = line.split('|');
    if (sec === 'tree' && fl.length >= 8) { const dc = trim(fl[6]); if (trim(fl[2]) === 'scope') scope.push([trim(fl[1]), dc]); }
    if (sec === 'rounds' && fl.length >= 5) { const a = trim(fl[2]); const t = trim(fl[3]); if (trim(fl[4]) === 'user' && /^D-[0-9]+$/.test(a)) rounds.push([a, t]); }
  }
  /** @type {string[]} */ const bad = [];
  for (const [a, t] of rounds) {
    const row = scope.find(([i]) => i === a);
    if (!row) continue;
    const dc = `d:${row[1]}`;
    if (/recommend/i.test(t) && !/report|out of scope|unchanged/i.test(dc)) { bad.push(a); continue; }
    if (!existsSyncDir(hist)) continue;
    const n = t.replace(/[ \t\n]+/g, ' ');
    const u = asciiLower(intentScopeAnswers(ctx, dir, a).replace(/[ \t\n]+/g, ' '));
    const l = asciiLower(n);
    if (u.includes(l)) continue;
    if (!messages.some((m) => m.includes(n))) bad.push(a);
  }
  return bad;
}

/** @param {string} d */
function existsSyncDir(d) { try { return readdirSync(d) !== null; } catch { return false; } }

/** Whether PLAN.md `## Test exceptions` differs from what the freeze recorded (a line added, changed or the whole section removed; A276, A284). @param {Context} ctx @param {string} dir */
function exceptionsChanged(ctx, dir) {
  const last = exceptionsBaseline(ctx, dir); // structural read of the ledger row (A284)
  return exceptionsHash(fileText(ctx, `${dir}/PLAN.md`) ?? '') !== last;
}

/** The scope paths of PLAN.md the frozen scope does not have, each with a leading space ('' when none, or before the first freeze). @param {Context} ctx @param {string} dir */
function addedScopePaths(ctx, dir) {
  if (!sectionKeyPresent(ctx, dir, 'freeze', 'scope_paths')) return '';
  const old = sectionValue(ctx, dir, 'freeze', 'scope_paths').split(',');
  let added = '';
  for (const p of scopePaths(planScope(ctx, dir).rows)) if (!old.includes(p)) added += ` ${p}`;
  return added;
}

/**
 * A424 (issue 428): does this freeze (MODE) refuse without the user's scope approval? The same conditions `freezeApprovals` checks one by one below: a `decision: fix` defect, a changed
 * `## Test exceptions` at a refreeze, a test review budget cap above the defaults, scope paths an amendment adds (not when the sibling-test class covers them).
 * @param {Context} ctx @param {string} dir @param {string} mode @param {boolean} inClass
 */
function scopeRequired(ctx, dir, mode, inClass) {
  if (taskDefectFixes(fileText(ctx, `${dir}/TASK.md`) ?? '').length > 0) return true;
  if (mode === 'refreeze' && exceptionsChanged(ctx, dir)) return true;
  if (reviewBudgetAboveDefaults(ctx, fileText(ctx, `${dir}/PLAN.md`) ?? '') !== '') return true;
  return mode === 'refreeze' && !inClass && addedScopePaths(ctx, dir) !== '';
}

/**
 * `freeze_approvals ID MODE`: the approval files to consume, after every condition has held.
 * @param {Context} ctx @param {string} id @param {string} mode @param {boolean} [inClass] A403: the refreeze only adds existing test files to `## Sibling tests` and the user's batch or plan
 * approval covers it (siblingClass): neither the supervised plan approval nor the scope approval for the added paths is asked again
 */
function freezeApprovals(ctx, id, mode, inClass = false) {
  const dir = runDir(ctx, id);
  const plan = hashFile(`${dir}/PLAN.md`);
  requireTaskDefects(ctx, id);
  const exceptionChange = mode === 'refreeze' && exceptionsChanged(ctx, dir);
  /** @type {string[]} */ const out = [];
  const need = dependencyNeed(ctx, id);
  const state = need === null ? null : restoreState(ctx, id, need);
  const download = restoreApprovalNeeded(ctx, id) ? restoreApprovalKind(ctx, id) : '';
  const batchPlan = findApproval(ctx, id, 'plan', plan);
  if (batchPlan !== null && gateField(ctx, batchPlan, 'source') === 'batch' && state?.lastBlock) {
    consumeApproval(ctx, id, batchPlan);
    requestApproval(ctx, id, restoreApprovalKind(ctx, id));
    parkRestore(restoreBlockReason(state.lastBlock));
  }
  if (runAutonomy(ctx, dir) === 'supervised' && !inClass) {
    const a = findApproval(ctx, id, 'plan', plan);
    // A424 (issue 428 AC-1): the scope approval this freeze also needs is named in the same refusal, to be asked in the same question turn as the plan approval
    if (a === null && scopeRequired(ctx, dir, mode, inClass) && findApproval(ctx, id, 'scope', plan) === null) {
      const why = scopeTriggers(ctx, id).map((x) => x[0]).join('; ');
      const rows = exceptionChange ? scopeExceptionRows(ctx, id, fileText(ctx, `${dir}/PLAN.md`) ?? '') : '';
      if (exceptionChange || (mode === 'refreeze' && addedScopePaths(ctx, dir) !== '')) {
        // A403: the refusal writes the requests (once per plan content), so a batch parks on them and the lead relays them; here both, in one question
        const open = ['plan', 'scope'].filter((k) => { const r = latestRequest(ctx, id, k); return !(r !== null && gateField(ctx, r, 'bound') === approvalBound(ctx, id, k)); });
        if (open.length > 0) requestApprovals(ctx, id, open);
      }
      fail(`supervised freeze requires the plan approval and the scope approval for this PLAN.md (${why}): ask both in one question turn: 'agent.sh request-approval ${id} plan scope', relay it; the user answers both in one message ("approve plan, approve scope")${rows === '' ? '' : `\n${rows}`}`);
    }
    if (a === null && download !== 'plan') fail(`supervised freeze requires a plan approval for this PLAN.md: run 'agent.sh request-approval ${id} plan', relay it, then 'agent.sh approve ${id} plan'`);
    if (a !== null) out.push(a);
  }
  if (planDestructive(fileText(ctx, `${dir}/PLAN.md`)) === 'yes') {
    const shape = planMigrationShape(ctx, dir);
    if (shape !== 'expand_contract' && shape !== 'single_step') fail("PLAN.md '## Data' is destructive without expand/contract steps: the step table needs a non-destructive step in phase expand, backfill or switch, and every destructive step in phase contract or deferred (a separate, later migration file after the stop-reading step). Only the user's explicit single-step approval allows one step: add 'single_step: yes' (the approval is requested after the freeze, before IMPLEMENT)");
  }
  if (taskDefectFixes(fileText(ctx, `${dir}/TASK.md`) ?? '').length > 0) {
    const a = findApproval(ctx, id, 'scope', plan);
    if (a === null) fail(`TASK.md lists ${taskDefectFixes(fileText(ctx, `${dir}/TASK.md`) ?? '').length} pre-existing defect(s) with 'decision: fix': fixing them widens the scope and needs the user's scope approval for this PLAN.md ('agent.sh request-approval ${id} scope'), or list them as 'decision: report' and leave them unchanged`);
    out.push(a);
  }
  const bad = verifyIntentProvenance(ctx, id).map((x) => `${x} `).join('');
  if (bad !== '') fail(`INTENT.md records the user's answer to scope decision(s) ${bad}, but those words are in no captured user prompt, or are a blanket 'use your recommended option' for a decision other than report: an answer recorded as the user's must be what the user said, and a blanket answer never decides a fix (A105: record the decision as report, or ask for the user's scope approval)`);
  if (mode === 'refreeze' && fixRoundsUsed(ctx, dir) > maxFixRounds(ctx, dir)) {
    const a = findApproval(ctx, id, 'budget', plan);
    if (a === null) fail(`the fix rounds are exhausted: only 'agent.sh terminate ${id} FAILED', or a refreeze with the user's budget approval for this PLAN.md ('agent.sh request-approval ${id} budget')`);
    out.push(a);
  }
  if (mode === 'refreeze') {
    // #265 package C (A276): the plan's `## Test exceptions` is the only thing that clears a real wait, a test over budget or a test that was not measured. Adding, changing or
    // removing a line after the freeze would let the implementer's side justify its own finding (Core invariant 3), so such a refreeze is REFUSED unless the USER approved it
    // (A284): the user's `scope` approval for this exact PLAN.md (its hash covers every character of the section), recorded from the prompt hook and consumed once, like any other
    // approval of a refreeze. Without it refreeze requests approval for the changed section.
    if (exceptionChange) {
      const a = findApproval(ctx, id, 'scope', plan);
      if (a === null) {
        const rows = scopeExceptionRows(ctx, id, fileText(ctx, `${dir}/PLAN.md`) ?? '');
        const r = latestRequest(ctx, id, 'scope');
        if (!(r !== null && gateField(ctx, r, 'bound') === approvalBound(ctx, id, 'scope'))) requestApproval(ctx, id, 'scope');
        fail(`the amendment changes PLAN.md ## Test exceptions: a scope approval for this PLAN.md is required ('agent.sh request-approval ${id} scope')${rows === '' ? '' : `\n${rows}`}`);
      }
      if (!out.includes(a)) out.push(a);
    }
  }
  // A359 (Core invariant 3): a `## Test review budget` whose rounds or minutes exceed the config defaults would let the plan's own author lift the bound of the tests review loop, so
  // the freeze (the first and every refreeze) takes the user's `scope` approval for this exact PLAN.md. Lower values need none.
  const above = reviewBudgetAboveDefaults(ctx, fileText(ctx, `${dir}/PLAN.md`) ?? '');
  if (above !== '') {
    const a = findApproval(ctx, id, 'scope', plan);
    if (a === null) fail(`PLAN.md ## Test review budget sets a cap above the defaults (${above}): that bound is not the plan author's to raise. The user's scope approval for this PLAN.md is required ('agent.sh request-approval ${id} scope'), or lower the values to the config defaults`);
    if (!out.includes(a)) out.push(a);
  }
  // A285: a plan with `## Test exceptions` takes the user's `scope` approval for this exact PLAN.md when one exists (any freeze, not only a changed section): the ledger row records it, and
  // only then does a line clear a finding. None is not a refusal of the freeze: the lines are unapproved and clear nothing (in a night batch the approved summary may list them instead).
  if (exceptionLines(fileText(ctx, `${dir}/PLAN.md`) ?? '').length > 0) {
    const a = findApproval(ctx, id, 'scope', plan);
    if (a !== null && !out.includes(a)) out.push(a);
  }
  if (mode === 'refreeze' && sectionKeyPresent(ctx, dir, 'freeze', 'scope_paths')) {
    const added = addedScopePaths(ctx, dir);
    if (added !== '' && !inClass) {
      const a = findApproval(ctx, id, 'scope', plan);
      if (a === null) {
        // A403: the refusal also writes the scope approval request (once per plan content), so a batch parks on it and the lead relays it
        const r = latestRequest(ctx, id, 'scope');
        if (!(r !== null && gateField(ctx, r, 'bound') === approvalBound(ctx, id, 'scope'))) requestApproval(ctx, id, 'scope');
        fail(`the amendment adds scope paths (${added} ): a scope approval for this PLAN.md is required ('agent.sh request-approval ${id} scope')`);
      }
      if (!out.includes(a)) out.push(a);
    }
  }
  if (download !== '') {
    const a = findApproval(ctx, id, download, plan);
    if (a !== null && state?.unresolved && !restoreAnswered(ctx, a, state.unresolved)) {
      requestApproval(ctx, id, download);
      fail(`PLAN.md ## Dependencies requires a new ${download} approval after the restore result (${state.unresolved.found}); nothing was downloaded (A499)`);
    }
    if (a === null || !restoreAsked(ctx, id, download, a, plan)) {
      askRestore(ctx, id, download, plan);
      fail(`${a === null ? '' : 'the package set or package-source configuration changed since the request. '}PLAN.md ## Dependencies requires your ${download} approval for these packages and sources; nothing was downloaded (A499)`);
    }
    if (!out.includes(a)) out.push(a);
  }
  return out;
}

/** @param {Context} ctx @param {string} id @param {string} kind @param {string} plan */
function askRestore(ctx, id, kind, plan) {
  const r = pendingRequest(ctx, id, kind);
  if (r === null || gateField(ctx, r, 'bound') !== plan || !restoreAsked(ctx, id, kind, r, plan)) requestApproval(ctx, id, kind);
}

/** @typedef {{ need: import('./deprestore.mjs').Need, approval: string, kind: string, plan: string, mode: 'local' | 'interactive' | 'batch', sources: string[] }} RestoreJob */
const restoreRow = (/** @type {Context} */ ctx, /** @type {string} */ id, /** @type {string} */ detail) => led(ctx, id, 'dependency-restore', '-', '-', detail);

/** @param {Context} ctx @param {string} id @param {string[]} approvals @returns {RestoreJob | null} */
function restoreNeeded(ctx, id, approvals) {
  const need = dependencyNeed(ctx, id);
  if (need === null) return null;
  if (need.unsupported !== '') { ctx.err(`warning: ${restoreUnsupported(ctx, id)}\n`); restoreRow(ctx, id, `status=unsupported eco=${need.eco === '' ? '-' : need.eco}`); return null; }
  const { settled, last } = restoreState(ctx, id, need);
  if (settled) return null;
  const kind = restoreApprovalKind(ctx, id);
  const plan = hashFile(`${runDir(ctx, id)}/PLAN.md`);
  const approval = approvals.find((f) => gateField(ctx, f, 'kind') === kind) ?? '';
  if (!restoreApprovalNeeded(ctx, id)) return { need, approval, kind, plan, mode: 'local', sources: [] };
  const source = gateField(ctx, approval, 'source');
  if (gateField(ctx, approval, 'answered_by') !== 'user' || !['prompt_capture', 'tty', 'batch'].includes(source)) {
    fail(`dependency restore requires your typed ${kind} approval`);
  }
  if (source === 'batch') {
    const sources = batchSources(ctx, id, need, approval);
    if (sources === null) {
      consumeApproval(ctx, id, approval);
      askRestore(ctx, id, kind, plan);
      parkRestore('batch download answer, approved sources or restore history no longer allows this download');
    }
    return { need, approval, kind, plan, mode: 'batch', sources };
  }
  if (last?.status === 'attention' && last.config === need.config && restoreAnswered(ctx, approval, last)) {
    restoreRow(ctx, id, `set=${need.set} status=accepted after=${Number(seq3(approval))} config=${need.config} found=${last.found}`);
    return null;
  }
  return { need, approval, kind, plan, mode: 'interactive', sources: [] };
}

/** @param {Context} ctx @param {string} id @param {import('./deprestore.mjs').Need} need @param {string} approval */
function batchSources(ctx, id, need, approval) {
  return gateField(ctx, approval, 'via_batch') === hashFile(`${bdOf(ctx)}/SUMMARY.md`) ? batchDownloadSources(ctx, id, need) : null;
}

/** Batch status derives the park from the pending request. @param {string} reason @returns {never} */
function parkRestore(reason) {
  return fail(`dependency restore parked: ${reason}. The plan is not frozen (A499)`);
}

/** The approval and its own request must both follow the last result. @param {Context} ctx @param {string} approval @param {{ after: number }} last */
function restoreAnswered(ctx, approval, last) {
  return Number(seq3(approval)) > last.after && Number(seq3(gateField(ctx, approval, 'request'))) > last.after;
}

/** @param {Context} ctx @param {string} id @param {string} word @param {RestoreJob} job */
function restoreUnlocked(ctx, id, word, { need, approval, kind, plan, mode, sources }) {
  ctx.err(`dependencies: ${mode === 'local' ? 'checking cached' : 'restoring approved'} ${need.packages.map((p) => `${p.name}@${p.version}`).join(' ')} (${need.eco}) and the packages they depend on\n`);
  ctx.flush();
  const command = word === '' ? 'freeze' : word;
  const summaryId = mode === 'batch' ? bid(ctx) : '';
  const lock = (/** @type {() => void} */ record = () => {}) => {
    if (ctx.locks) takeCommandLocks(/** @type {import('./lock.mjs').LockSet} */ (ctx.locks), ctx, command, [id]);
    ctx.forget('');
    record();
    requireOpenRun(ctx, id);
    const current = dependencyNeed(ctx, id);
    if (hashFile(`${runDir(ctx, id)}/PLAN.md`) !== plan || current?.set !== need.set || current.config !== need.config ||
        (approval !== '' && findApproval(ctx, id, kind, plan) !== approval)) {
      fail(`PLAN.md, its approval or the package sources changed while the packages were restored: the result does not count and the plan is not frozen. Run agent.sh ${command} again (A499)`);
    }
    if (mode === 'batch' && JSON.stringify(batchSources(ctx, id, need, approval)) !== JSON.stringify(sources)) {
      consumeApproval(ctx, id, approval);
      askRestore(ctx, id, restoreApprovalKind(ctx, id), plan);
      parkRestore('the batch download approval or package sources changed during restore');
    }
  };
  const record = (/** @type {import('./deprestore.mjs').Download[]} */ downloads, /** @type {string} */ outcome, incomplete = false) => {
    for (const { name, version, source } of downloads) {
      led(ctx, id, 'dependency-download', '-', '-', `batch=${summaryId} package=${name} version=${version} source=${source} outcome=${outcome}`);
      appendFileSync(`${bdOf(ctx)}/downloads.tsv`, `${summaryId}\t${id}\t${name}\t${version}\t${source}\t${outcome}\n`);
    }
    if (incomplete) appendFileSync(`${bdOf(ctx)}/downloads.tsv`, `${summaryId}\t${id}\t-\t-\t-\tincomplete\n`);
  };
  ctx.locks?.releaseAll();
  const r = runRestore(ctx, id, need, mode, sources, (downloads) => {
    try { lock(); } catch (e) { record(downloads, 'rejected'); throw e; }
    ctx.locks?.releaseAll();
  });
  lock(() => record(r.downloads ?? [], r.cacheOutcome ?? 'rejected', r.incomplete));
  return recordRestoreResult(ctx, id, { need, approval, kind, plan, mode, sources }, r);
}

/** @param {Context} ctx @param {string} id @param {RestoreJob} job @param {ReturnType<typeof runRestore>} r */
function recordRestoreResult(ctx, id, { need, approval, kind, plan, mode }, r) {
  const { last, unresolved } = restoreState(ctx, id, need);
  const n = Number(nextNum(approvalsDirOf(ctx, id))) - 1;
  const row = (/** @type {string} */ status, found = r.found) => restoreRow(ctx, id, `set=${need.set} status=${status} after=${n} config=${need.config} found=${found}`);
  const askAgain = () => {
    for (let open = findApproval(ctx, id, kind, plan); open !== null; open = findApproval(ctx, id, kind, plan)) {
      consumeApproval(ctx, id, open);
    }
    requestApproval(ctx, id, kind);
  };
  if (r.status === 'ok') { row('ok'); return 'dependencies: restored; no known vulnerability was reported\n'; }
  if (mode === 'local' && r.status === 'unchecked') {
    row('unchecked');
    if (unresolved !== null) {
      askAgain();
      parkRestore(`vulnerabilities could not be checked (${r.found}); ${restoreBlockReason(unresolved)}`);
    }
    return `warning: dependency vulnerabilities could not be checked (${r.found})\n`;
  }
  if (r.status === 'download') {
    row('download');
    askRestore(ctx, id, kind, plan);
    return fail(`dependency download needs your ${kind} approval; nothing was downloaded to the package cache (A499)`);
  }
  const found = withEarlierAdvisories(need, r.found, unresolved?.found);
  if (mode === 'interactive' && r.status === 'failed' && last?.status === 'failed' && last.config === need.config && found === last.found && restoreAnswered(ctx, approval, last)) {
    row('accepted', found);
    return `warning: the dependency restore failed again (${found}); vulnerabilities could not be checked; the user approved going on (A495)\n`;
  }
  row(mode === 'batch' ? 'batchfailed' : r.status, found);
  askAgain();
  const description = r.status === 'failed' ? 'the dependency restore failed' : r.status === 'unchecked' ? 'dependency vulnerabilities could not be checked' : 'the dependency restore reported known vulnerabilities or an incomplete check';
  const reason = `${description}: ${found.replace(/,/g, ', ')}`;
  if (mode === 'batch') parkRestore(reason);
  return fail(`${reason}. The plan is not frozen: relay the ${kind} request above, or change the plan (A499)`);
}

/** The values of the freeze section of RUN.yaml lines (`  key: "value"`). @param {string[]} lines @returns {Map<string, string>} */
function freezeValues(lines) {
  /** @type {Map<string, string>} */ const m = new Map();
  let i = false;
  for (const l of lines) {
    if (l === 'freeze:') { i = true; continue; }
    if (i && /^[^ \t\n\v\f\r#]/.test(l)) break;
    const x = i ? /^ {2}([a-z0-9_]+):[ \t]*"?([^"]*)"?[ \t]*$/.exec(l) : null;
    if (x) m.set(x[1], x[2]);
  }
  return m;
}

// ---- the hashes ---------------------------------------------------------------------------------------------------------------

/** `replace_hashes DIR TARGET`: the RUN.yaml text with the freeze section's hashes replaced. @param {Context} ctx @param {string} id */
function replaceHashes(ctx, id) {
  const dir = runDir(ctx, id);
  let mode = sectionValue(ctx, dir, 'execution', 'mode');
  if (mode === '' || mode === 'PENDING') mode = ctx.config().get('default_mode', 'deterministic');
  const a = hashFile(`${dir}/TASK.md`); const c = hashFile(`${dir}/PLAN.md`); const d = hashFile(ctx.controlFile(`.agents/modes/${mode}.yaml`));
  const b = pipelineNeeds(ctx, dir, 'evidence') === 'yes' ? hashFile(`${dir}/EVIDENCE.md`) : 'not_required';
  const e = pipelineNeeds(ctx, dir, 'qa') === 'yes' ? hashFile(`${dir}/QA_PLAN.md`) : 'not_required';
  const f = pipelineSignature(ctx, dir);
  const s = scopePaths(planScope(ctx, dir).rows).join(',');
  const r = riskConfigHash(ctx);
  const text = fileText(ctx, `${dir}/RUN.yaml`) ?? '';
  let i = false; let rk = false;
  /** @type {string[]} */ const out = [];
  for (const l of textLines(text)) {
    if (l === 'freeze:') { i = true; out.push(l); continue; }
    if (i && /^[^ \t\n\v\f\r#]/.test(l)) { if (!rk) out.push(`  risk_sha256: "${r}"`); rk = true; i = false; }
    if (i && l.startsWith('  task_sha256:')) { out.push(`  task_sha256: "${a}"`); continue; }
    if (i && l.startsWith('  evidence_sha256:')) { out.push(`  evidence_sha256: "${b}"`); continue; }
    if (i && l.startsWith('  plan_sha256:')) { out.push(`  plan_sha256: "${c}"`); continue; }
    if (i && l.startsWith('  qa_plan_sha256:')) { out.push(`  qa_plan_sha256: "${e}"`); continue; }
    if (i && l.startsWith('  policy_sha256:')) { out.push(`  policy_sha256: "${d}"`); continue; }
    if (i && l.startsWith('  pipeline:') && f !== '') { out.push(`  pipeline: "${f}"`); continue; }
    if (i && l.startsWith('  scope_paths:')) { out.push(`  scope_paths: "${s}"`); continue; }
    if (i && l.startsWith('  risk_sha256:')) { out.push(`  risk_sha256: "${r}"`); rk = true; continue; }
    out.push(l);
  }
  if (i && !rk) out.push(`  risk_sha256: "${r}"`);
  return out;
}

/** The freeze block (`sed -n '/^freeze:$/,/^[^ ]/p'`) without the scope_paths line. @param {string[]} lines */
function freezeBlock(lines) {
  const s = lines.indexOf('freeze:');
  if (s < 0) return '';
  /** @type {string[]} */ const out = [lines[s]];
  for (let k = s + 1; k < lines.length; k++) { out.push(lines[k]); if (/^[^ ]/.test(lines[k])) break; }
  return out.filter((l) => !l.includes('scope_paths')).join('\n');
}

/** `set_task_source_revision DIR` @param {Context} ctx @param {string} id */
function setTaskSourceRevision(ctx, id) {
  const dir = runDir(ctx, id);
  const type = sectionValue(ctx, dir, 'task_source', 'type');
  if (type === 'local_markdown') {
    const source = localTaskSource(ctx, dir);
    setRunValue(ctx, id, 'task_source', 'revision', taskSourceContractHash(ctx, id, source));
  } else if (type === 'none') {
    if (sectionValue(ctx, dir, 'task_source', 'revision') !== 'not_applicable') fail('task source none requires revision: not_applicable');
  } else fail(`task source adapter unavailable: ${type === '' ? 'missing' : type}`);
}

/** `refreeze_lifecycle ID AMENDMENT OLDPLAN` (K-6) @param {Context} ctx @param {string} id @param {string} amend @param {string} oldPlan */
function refreezeLifecycle(ctx, id, amend, oldPlan) {
  const dir = runDir(ctx, id);
  const hs = sectionValue(ctx, dir, 'handoff', 'state');
  let to = hs;
  if (hs === 'IMPLEMENTED') {
    setRunValue(ctx, id, 'handoff', 'state', 'IMPLEMENTING');
    setRunValue(ctx, id, 'handoff', 'implemented_patch_sha256', 'PENDING');
    setRunValue(ctx, id, 'handoff', 'code_done_patch_sha256', 'PENDING');
    to = 'IMPLEMENTING';
  }
  if (to === 'IMPLEMENTING') {
    if (planDestructive(fileText(ctx, `${dir}/PLAN.md`)) === 'yes' && oldPlan !== sectionValue(ctx, dir, 'freeze', 'plan_sha256')) {
      setRunValue(ctx, id, 'handoff', 'state', 'PLANNED');
      setRunValue(ctx, id, 'handoff', 'implemented_patch_sha256', 'PENDING');
      setRunValue(ctx, id, 'handoff', 'code_done_patch_sha256', 'PENDING');
      to = 'PLANNED';
    }
  }
  led(ctx, id, 'refreeze', hs, to, `amendment ${amend}`);
}

// ---- the command --------------------------------------------------------------------------------------------------------------

/**
 * `freeze ID [refreeze AMENDMENT]`.
 * @param {Context} ctx @param {string} id @param {string} word `refreeze` for the refreeze command, else '' @param {string} amendment
 * @param {boolean} [rebindQa] `refreeze ... --rebind-qa` (A392): rebind the QA plan's hash line first when nothing the QA plan rests on changed; atomic with the refreeze
 */
export function freezeRun(ctx, id, word, amendment, rebindQa = false) {
  /** @type {FreezeState} */ const st = { rb: null, job: null, restored: '', forced: '' };
  let rc;
  const said = ctx.chunks.length;
  try {
    if (gatesEnforced(ctx, runDir(ctx, id))) probeWithoutLocks(ctx, id, word === '' ? 'freeze' : word, [id]);
    rc = freezeBody(ctx, id, word, amendment, rebindQa, st);
    if (st.job !== null) {
      // A495: nothing is written yet; the packages are restored without the locks, then every check runs again under them
      const { job } = st;
      st.rb?.restore(); st.rb = null; st.job = null;
      ctx.chunks.length = said;
      ctx.out(st.forced);
      ctx.err(restoreUnlocked(ctx, id, word, job));
      st.restored = job.approval;
      rc = freezeBody(ctx, id, word, amendment, rebindQa, st);
      if (st.job !== null) fail(`the packages of PLAN.md changed while the plan was frozen; run agent.sh ${word === '' ? 'freeze' : word} again (A495)`);
    }
  } catch (e) {
    st.rb?.restore(); // A392: a refreeze that fails after the rebind leaves QA_PLAN.md byte for byte as it was, and no qa-rebind row
    throw e;
  }
  st.rb?.commit();
  return rc;
}

/** @typedef {{ rb: ReturnType<typeof rebindQaPlan>, job: RestoreJob | null, restored: string, forced: string }} FreezeState `job`: the body stopped before its first write because packages must be restored; `restored`: the approval spent on that; `forced`: the line only the first pass prints */
/** @param {Context} ctx @param {string} id @param {string} word @param {string} amendment @param {boolean} rebindQa @param {FreezeState} st */
function freezeBody(ctx, id, word, amendment, rebindQa, st) {
  ctx.fpMode = 'refresh';
  requireRun(ctx, id);
  dbGuardCheck(ctx, id);
  const dir = runDir(ctx, id);
  for (const f of ['TASK.md', 'PLAN.md', 'RUN.yaml']) if (!isFile(`${dir}/${f}`)) fail(`missing ${f}`);
  requireOpenRun(ctx, id);
  if (sectionValue(ctx, dir, 'execution', 'state') === 'CODE_DONE') fail(`cannot freeze completed run: ${id}`);
  if (sectionValue(ctx, dir, 'baseline', 'status') !== 'captured') fail(`baseline required before freeze: ${id}`);
  enforceTaskBranch(ctx, id);
  verifySeal(ctx, id, dir);
  verifyTaskSourceStatus(ctx, id);
  requireScopeMapping(ctx, id);
  {
    // A472 fix round 2: in a run worktree no reviewer is started while a file the runtime loads differs from the main tree's, so a plan that names one stops here, before any work
    const rt = runtimeScope(ctx, scopePaths(planScope(ctx, dir).rows));
    if (rt.length > 0) fail(`${word === '' ? 'freeze' : word} refused: this plan's scope names files the runtime loads from the folder it runs in (${rt.slice(0, 5).join(' ')}): in a run worktree no reviewer, QA or verifier is started while such a file differs from the main tree's, because the session would run under the task's own copy (A472). Run this task in the main tree, or take those paths out of its scope`);
  }
  const taskText = fileText(ctx, `${dir}/TASK.md`) ?? '';
  if (taskType(taskText) === 'invalid') fail(`the task type in ${dir}/TASK.md cannot be read (front matter \`type:\` must be one of feature, bug, refactor, content, docs, chore, optionally followed by a # comment); an unreadable type gets no exemption and no lighter path, so the user corrects it (A202)`);
  if (!freezeHashPresent(ctx, dir)) requireTaskCopyMatchesSource(ctx, id);
  requireTaskBoundaries(ctx, id);
  requireAcCoverage(ctx, id);
  const plan = fileText(ctx, `${dir}/PLAN.md`) ?? '';
  // A112: QA's visual focus runs for every non-TRIVIAL plan with a UI part; its same-origin-write allowance is declared in the plan, now
  if (gatesEnforced(ctx, dir) && planSectionPresent(plan, 'UI') && pipelineClass(ctx, dir) !== 'TRIVIAL'
    && !textLines(plan).some((l) => /^[ \t\n\v\f\r]*([-*][ \t\n\v\f\r]*)?`?visual_writes:[ \t]*[^ \t\n\v\f\r]/.test(l))) {
    fail("PLAN.md has a ## UI section and QA's visual focus will run, but no 'visual_writes: <how the data the page writes is thrown away>' line: add it under ## UI (write 'visual_writes: none, <why>' if the page sends no same-origin writes) and freeze again; without it QA ends INCONCLUSIVE and needs a plan amendment (A112)");
  }
  // A destructive data change makes the task CRITICAL (D9/D14), whatever was classified.
  if (gatesEnforced(ctx, dir) && planDestructive(plan) === 'yes' && pipelineClass(ctx, dir) !== 'CRITICAL') {
    const prev = pipelineClass(ctx, dir);
    setRunValue(ctx, id, 'pipeline', 'classification', 'CRITICAL'); setRunValue(ctx, id, 'pipeline', 'review', pipelineValue(ctx, 'CRITICAL', 'review'));
    const hs = sectionValue(ctx, dir, 'handoff', 'state');
    led(ctx, id, 'classify', hs, hs, `CRITICAL (forced: destructive data change; was ${prev})`);
    st.forced = 'classification forced to CRITICAL: PLAN.md declares a destructive data change\n';
    ctx.out(st.forced);
  }
  pipelineCheck(ctx, id);
  let mode = 'freeze';
  if (freezeHashPresent(ctx, dir)) {
    if (!(word === 'refreeze' && amendment !== '')) fail(`existing freeze requires an explicit amendment. ${refreezeHint(id)}`);
    if (amendment.includes('/') || amendment.includes('..')) fail(`invalid amendment name: ${amendment} (a file name inside the run's amendments/ folder, no directory part). ${refreezeHint(id)}`);
    if (!isFile(`${dir}/amendments/${amendment}`)) fail(`amendment ${amendment} not found at ${dir}/amendments/${amendment}. ${refreezeHint(id)}`);
    if (ledgerRows(ctx, dir, 'refreeze').some((r) => r.detail === `amendment ${amendment}`)) fail(`amendment ${amendment} was already used for a refreeze; write a new amendment`);
    mode = 'refreeze';
  }
  verifyScopeExistence(ctx, id, mode);
  // A79: the mandatory `## Assumptions` registers are well-formed and no unverified high-risk assumption stands without the user's `accept` answer
  quietly(ctx, () => verifyAssumptions(ctx, id, true));
  if (gatesEnforced(ctx, dir)) requireMutationBudget(ctx, id);
  if (rebindQa && mode !== 'refreeze') fail('--rebind-qa belongs to a refreeze: a first freeze has no earlier plan to compare with');
  if (rebindQa && !gatesEnforced(ctx, dir)) fail('--rebind-qa refused (A392): this run does not enforce lifecycle gates, so its freeze records no qa-bind row and checks no QA plan binding; run the refreeze without --rebind-qa');
  if (gatesEnforced(ctx, dir)) { verifyPlanValidation(ctx, id); if (rebindQa) st.rb = rebindQaPlan(ctx, id); verifyQaPlanBound(ctx, id); }
  checkTypeExemptions(ctx, dir);
  // A197: a document path in scope without a tdd_exemption has no RED/GREEN to show; freeze does not stop: one line, with the fix.
  const pk = new PathKinds(ctx);
  let nd = '';
  const planLines = textLines(plan);
  for (const p of scopePaths(planScope(ctx, dir).rows)) {
    if (!pk.isDocPath(p)) continue;
    if (exemptedPath(planLines, p) !== '') continue;
    nd += ` ${p}`;
  }
  if (nd !== '') {
    ctx.err(`warning: PLAN.md scope has document path(s) without tdd_exemption:${nd}; the implementer cannot show RED/GREEN for a document, so add 'tdd_exemption: <specific reason, 20+ characters>' to each (or a test that proves it, for example design-sync finding the drift first and then passing clean); a plan fixed later costs an amendment and a refreeze (A197)\n`);
    const ba = batchAnswerRow(ctx, id, 'exempt');
    if (ba !== null) ctx.err(`note: the user answered the batch pre-flight question ${ba[2]} for ${id} with option ${ba[0]} (a or c: document paths take a tdd_exemption with a specific reason; b: each needs a test); the plan follows it (A200)\n`);
    // A416 (issue 408 AC-3): the user's standing preference, in a batch or a single run: the same exemption, still one specific reason per path, never for a file that holds code
    const pref = docPreference(ctx);
    if (ba === null && pref !== null && nd.trim().split(' ').every(docPreferenceCovers)) ctx.err(`note: your standing preference ${pref.rule} applies to these path(s): the plan gives each a tdd_exemption with a specific reason (A416); revoke it with the message "revoke ${pref.rule}"\n`);
  }
  // A366 (issue 338 U9): a task of an approved batch freezes with an empty lint that is not declared none: a warning, never a refusal
  const lintW = lintWarning(ctx);
  if (lintW !== '' && approvedBatchTask(ctx, id).why === '') ctx.err(`warning: ${lintW} (the batch summary named it)\n`);
  const cls = pipelineClass(ctx, dir);
  if ((cls === 'COMPLEX' || cls === 'CRITICAL') && !planRollbackPresent(plan)) ctx.err(`warning: PLAN.md '## Risk' has no rollback note; a ${cls} plan carries 'rollback: <feature flag, how a migration is reversed, the first step if production breaks>' there, a few lines at most (A202)\n`);
  // A202: a `kind:` the script does not agree with is told, and the path is treated as code
  let kd = '';
  for (const row of scopeKindRows(pk, plan).split('\n').filter((x) => x !== '')) {
    const [p, claimed, derived] = row.split('\t');
    if (claimed !== '-' && claimed !== derived && !(claimed === 'doc' && derived === 'content')) kd += ` ${p} (claimed ${claimed}, derived ${derived})`;
  }
  if (kd !== '') ctx.err(`warning: PLAN.md scope kind differs from the script's own:${kd}; the path is treated as code in the scope bound and in the gate re-run (a plan's kind is a claim; correct it or drop it)\n`);
  const info = planEntries(ctx, plan, 'information').map((x) => `${x.slice(0, 60)};`).join('');
  if (info !== '') ctx.err(`note (information only): PLAN.md ## Contracts mentions an entry point without new input (${info.replace(/;$/, '')}); if one takes new or changed external input, state it in the bullet and add a ## Validation line (A162)\n`);
  if (planEntries(ctx, plan, 'mandatory').length === 0) {
    const cands = sorted([...new Set(validationCandidates(ctx, dir).map((x) => x.slice(x.indexOf('|') + 1).split('|')[0]))]).map((x) => `${x} `).join('');
    if (cands !== '') ctx.err(`note (information only): ${cands.replace(/ $/, '')} look like entry-point code, but PLAN.md ## Contracts declares none; if one takes external input, declare it there with a ## Validation line (A162)\n`);
  }
  const langFiles = ['TASK.md', 'PLAN.md', 'EVIDENCE.md', 'QA_PLAN.md'].filter((f) => isFile(`${dir}/${f}`)).map((f) => `${dir}/${f}`);
  const hits = languageScanFiles(ctx, langFiles);
  if (hits.length > 0) fail(languageFailText(hits.join(' ')));
  // A403: plan-stage sibling-test scan: a tracked test that holds a value of `## Changed outputs` but is not under `## Sibling tests` is told (a heuristic: a warning, never a refusal)
  const unlisted = siblingScan(ctx, dir).hits.filter((h) => !h.listed);
  if (unlisted.length > 0) ctx.err(`warning: existing test(s) hold a value of PLAN.md ## Changed outputs but are not listed under ## Sibling tests:${unlisted.slice(0, 10).map((h) => ` ${h.path}:${h.line} (${h.kind}, ${h.value})`).join('')}${unlisted.length > 10 ? ` and ${unlisted.length - 10} more` : ''}; list each file that pins the old output under ## Sibling tests (A403; 'agent.sh pipeline ${id}' lists every hit)\n`);
  // A403: an amendment that only adds existing test files to `## Sibling tests`, covered by the user's batch or plan approval
  const sib = mode === 'refreeze' && gatesEnforced(ctx, dir) && sectionKeyPresent(ctx, dir, 'freeze', 'scope_paths')
    ? siblingClass(ctx, id, freezeValues(textLines(fileText(ctx, `${dir}/RUN.yaml`) ?? '')), freezeValues(replaceHashes(ctx, id)), st.rb !== null)
    : { ok: false, added: /** @type {string[]} */ ([]), cover: '' };
  let approvals = /** @type {string[]} */ ([]);
  if (gatesEnforced(ctx, dir)) approvals = freezeApprovals(ctx, id, mode, sib.ok);
  if (st.restored !== '' && !approvals.includes(st.restored)) approvals.push(st.restored);
  // A284: the scope approval that let a changed `## Test exceptions` through is named in the ledger row that records the new section hash
  const excChanged = mode === 'refreeze' && gatesEnforced(ctx, dir) && exceptionsChanged(ctx, dir);
  const excNow = exceptionLines(fileText(ctx, `${dir}/PLAN.md`) ?? '');
  const scopeApp = (approvals.find((f) => gateField(ctx, f, 'kind') === 'scope') ?? '').split('/').pop() ?? '';
  // A285: the row names the approval for a changed section (A284) and for a section that has none yet (a first freeze, or a refreeze that found the user's approval for a section frozen without one)
  const exceptionsApproval = gatesEnforced(ctx, dir) && scopeApp !== '' && (excChanged || (excNow.length > 0 && (mode !== 'refreeze' || (exceptionsRow(ctx, dir)?.approval ?? '') === ''))) ? scopeApp : '';
  const oldPlan = sectionValue(ctx, dir, 'freeze', 'plan_sha256');
  const next = replaceHashes(ctx, id);
  if (mode === 'refreeze' && gatesEnforced(ctx, dir)) {
    if (freezeBlock(textLines(fileText(ctx, `${dir}/RUN.yaml`) ?? '')) === freezeBlock(next)) fail('refreeze changes nothing: an amendment must change the task, evidence, plan, QA plan or classification');
  }
  if (gatesEnforced(ctx, dir)) { st.job = restoreNeeded(ctx, id, approvals); if (st.job !== null) return 0; }
  const beforeFreeze = freezeValues(textLines(fileText(ctx, `${dir}/RUN.yaml`) ?? ''));
  const afterFreeze = freezeValues(next);
  const sameBindings = [...new Set([...beforeFreeze.keys(), ...afterFreeze.keys()])]
    .every((key) => key === 'plan_sha256' || key === 'qa_plan_sha256' || beforeFreeze.get(key) === afterFreeze.get(key));
  const beforePaths = (beforeFreeze.get('scope_paths') ?? '').split(',').filter(Boolean);
  const afterPaths = new Set((afterFreeze.get('scope_paths') ?? '').split(','));
  const selectiveBindings = beforePaths.every((path) => afterPaths.has(path))
    && [...new Set([...beforeFreeze.keys(), ...afterFreeze.keys()])].every((key) =>
      ['plan_sha256', 'qa_plan_sha256', 'scope_paths', 'task_sha256'].includes(key) || beforeFreeze.get(key) === afterFreeze.get(key));
  const workerContractChanged = ['plan_sha256', 'task_sha256'].some((key) => beforeFreeze.get(key) !== afterFreeze.get(key));
  if (st.rb?.retainEvidence) st.rb.retainEvidence = sameBindings;
  const selective = mode === 'refreeze' && gatesEnforced(ctx, dir) && selectiveBindings && !sib.ok && !st.rb?.retainEvidence
    && workerContractChanged ? selectiveEvidence(ctx, dir, oldPlan) : null;
  const dependencyGateBinding = st.rb?.retainEvidence && st.rb.dependenciesOnly
    ? { tree: fullFingerprint(ctx), gateTree: gateFingerprint(ctx), qa: sectionValue(ctx, dir, 'freeze', 'qa_plan_sha256') }
    : null;
  writeFileSync(`${dir}/RUN.yaml.tmp`, latin1Buf(next.map((l) => `${l}\n`).join('')));
  renameSync(`${dir}/RUN.yaml.tmp`, `${dir}/RUN.yaml`);
  ctx.forget('file:'); ctx.forget('plan-scope:');
  setTaskSourceRevision(ctx, id);
  if (gatesEnforced(ctx, dir)) {
    if (mode === 'refreeze') refreezeLifecycle(ctx, id, amendment, oldPlan);
    else { const hs = sectionValue(ctx, dir, 'handoff', 'state'); led(ctx, id, 'freeze', hs, hs, sectionValue(ctx, dir, 'freeze', 'pipeline')); }
    if (st.rb?.retainEvidence) {
      led(ctx, id, 'qa-evidence-carry', '-', '-', `from=${oldPlan} to=${sectionValue(ctx, dir, 'freeze', 'plan_sha256')} task=${sectionValue(ctx, dir, 'freeze', 'task_sha256')}`);
    }
    if (dependencyGateBinding?.tree && dependencyGateBinding.gateTree) {
      const { tree, gateTree, qa } = dependencyGateBinding;
      const plan = sectionValue(ctx, dir, 'freeze', 'plan_sha256');
      const nextQa = sectionValue(ctx, dir, 'freeze', 'qa_plan_sha256');
      led(ctx, id, 'dependency-gate-carry', '-', '-', `from=${oldPlan} to=${plan} qa=${qa} nextQa=${nextQa} tree=${tree} gateTree=${gateTree}`);
    }
    if (mode === 'refreeze' && (!sameBindings || oldPlan !== afterFreeze.get('plan_sha256'))) {
      recordRevisitedEvidence(ctx, id, dir, afterFreeze.get('plan_sha256') ?? '');
    }
    if (selective !== null) recordSelectiveEvidence(ctx, id, dir, selective);
    else if (mode === 'refreeze' && !sameBindings && !sib.ok) {
      recordSelectiveEvidence(ctx, id, dir, { records: [], helpers: [], reasons: new Map() });
    }
    recordQaBind(ctx, id); // A392: what the QA plan was derived from, for a later `refreeze --rebind-qa`
    recordPlanRest(ctx, id, (ev, detail) => led(ctx, id, ev, '-', '-', detail)); // A403: what a later in-class sibling refreeze compares
    if (sib.ok) {
      led(ctx, id, 'sibling-scope', '-', '-', `amendment=${amendment} from=${oldPlan} to=${sectionValue(ctx, dir, 'freeze', 'plan_sha256')} added=${sib.added.join(',')} approval=${sib.cover}`);
      appendFileSync(`${dir}/amendments/${amendment}`, latin1Buf(`\n## Sibling tests added in scope (A403, written by agent.sh refreeze)\n\n${sib.added.map((p) => `- \`${p}\`: an existing test file added to PLAN.md ## Sibling tests; covered by ${coverText(sib.cover)}, no scope approval asked\n`).join('')}`));
      ctx.forget('file:');
    }
    if (mode !== 'refreeze' || !sameBindings || oldPlan !== afterFreeze.get('plan_sha256')) {
      recordEvidenceBaseline(ctx, id, dir);
    }
    if (mode !== 'refreeze') led(ctx, id, 'test-exceptions', '-', '-', `sha=${exceptionsHash(fileText(ctx, `${dir}/PLAN.md`) ?? '')}${exceptionsApproval !== '' ? ` approval=${exceptionsApproval}` : ''}`);
    else if (exceptionsApproval !== '') led(ctx, id, 'test-exceptions', '-', '-', `sha=${exceptionsHash(fileText(ctx, `${dir}/PLAN.md`) ?? '')} approval=${exceptionsApproval}`);
    if (mode !== 'refreeze' || exceptionsApproval !== '') writeExceptionsBase(dir, fileText(ctx, `${dir}/PLAN.md`) ?? '');
    if (mode === 'refreeze') {
      const evidence = workerEvidenceMissing(ctx, id);
      if (evidence.enforced) {
        ctx.out(`refreeze: ${evidence.keptPaths.length} scope path(s) keep RED/GREEN\n`);
        for (const path of evidence.keptPaths) ctx.out(`  keep: ${path}\n`);
        for (const path of evidence.missingPaths) {
          const reason = selective?.reasons.get(path) ?? (sameBindings || sib.ok ? 'no valid RED/GREEN pair' : 'other freeze bindings changed');
          ctx.out(`  ask again: ${path} (${reason})\n`);
        }
      }
    }
    for (const a of approvals) consumeApproval(ctx, id, a);
    const unapproved = unapprovedExceptions(ctx, dir, id);
    if (unapproved.length > 0) ctx.err(`note: PLAN.md ## Test exceptions has ${unapproved.length} line(s) the user has not approved: they clear NO finding (exception not approved: stays blocking, A285). Interactive run: 'agent.sh request-approval ${id} scope', relay it, and the next freeze records the approval. Night batch: only a line listed in the approved batch summary counts\n`);
  }
  ctx.out(`freeze recorded: ${id}\n`);
  if (sib.ok) ctx.out(`sibling tests added in scope: ${sib.added.join(' ')} (covered by ${coverText(sib.cover)}; no scope approval asked; record RED and GREEN for each, the earlier records of the other files still count, A403)\n`);
  if (mode === 'refreeze' && gatesEnforced(ctx, dir) && planDestructive(fileText(ctx, `${dir}/PLAN.md`)) === 'yes') {
    if (sectionValue(ctx, dir, 'handoff', 'state') === 'PLANNED' && oldPlan !== sectionValue(ctx, dir, 'freeze', 'plan_sha256')) {
      ctx.out(`refreeze: PLAN.md has a new hash; an earlier destructive / single_step approval was bound to the old one and no longer counts. The run is back at PLANNED: the implementer cannot work, and IMPLEMENTED/CODE_DONE are unreachable, until a destructive approval for this PLAN.md exists ('agent.sh request-approval ${id} destructive', then 'agent.sh handoff ${id} IMPLEMENTING')\n`);
    }
  }
  return 0;
}

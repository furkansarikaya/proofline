// @ts-check
// Stage 4, package 4B: `amend` (reopen a CODE_DONE or DONE run) and `reopen` (a FAILED or BLOCKED run, with the user's approval). Messages, record
// formats and the order of the checks and writes are those of agent.sh 0.0.47.
import { mkdirSync, readdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { now } from './clock.mjs';
import { asciiLower } from './shellglob.mjs';
import { fail, ProoflineError } from './errors.mjs';
import { findApproval, kindSlug, pendingRequest, approvalExample, approvalsDirOf } from './approvals.mjs';
import { approvalTarget, mutantNeedFor, mutationBudget, requestApproval, runLanguage, nextNum, consumeApproval, requireLead, requireOpenRun } from './approve.mjs';
import { gateFingerprint, hashFile } from './fingerprint.mjs';
import { bindingHolds, bindsRunFile, brokenResultRecords, currentBindings, resultFileProblem, gatesDir, patchManifest, snapshotsOf, taskPatchFingerprint } from './gates.mjs';
import { verifySeal } from './ledger.mjs';
import { enforceTaskBranch, setRunValue } from './lifecycle.mjs';
import { fieldFromText, justificationOk, led, must, oneLine, quietly, readStdin } from './lifeutil.mjs';
import { raiseBudgetCommand } from './gatecmd.mjs';
import { isFile } from './paths.mjs';
import { authorizedPath, ledgerLines, ledgerRows, fileText, gateField, gatesEnforced, planScope, sectionKeyPresent, sectionValue } from './records.mjs';
import { requireRun, runDir } from './runs.mjs';
import { ledgerToken } from './questions.mjs';
import { freshness, verifyHandoff, verifyScope } from './commands/verify.mjs';
import { latin1Buf, fsAt } from './wirebytes.mjs';
import { bytes } from './config.mjs';
import { trackerSync } from './trackersync.mjs';

/** @typedef {import('./context.mjs').Context} Context */

const GATE_FILE = /^[0-9]{3}-(SECRETS|REVIEW_SMALL|REVIEW_PLAN|REVIEW_RULES|REVIEW_TESTS|REVIEW_DATA|SECURITY|QA|VERIFY|REOPEN)\.yaml$/;

/** `next_gate_seq ID`: one above the largest number of any gate record file. @param {string} dir */
export function nextGateSeq(dir) {
  let n = 0;
  let names = [];
  try { names = readdirSync(gatesDir(dir)).filter((x) => GATE_FILE.test(x)); } catch { /* none */ }
  for (const f of names) { const s = Number(f.slice(0, 3)); if (s > n) n = s; }
  return n + 1;
}

/** `scope_entry_paths LIST` @param {string} list @returns {string[]} */
export function scopeEntryPaths(list) {
  return list.split(',').map((x) => x.replace(/^[ \t\n\v\f\r]*/, '').replace(/[ \t\n\v\f\r]*$/, '').replace(/:[^]*$/, '')).filter((x) => x !== '');
}

const amendHint = (/** @type {string} */ id) => `Expected: agent.sh amend ${id} with a form on stdin, one key per line: reason: <what is wrong, 20+ characters> / fix_scope: <comma-separated paths the fix may touch> / fix_instruction: <what to change, 20+ characters> / authorized_by: <who allowed reopening> / plan_change: yes|no (optional). Example: printf "reason: footer link points to the old URL\\nfix_scope: src/footer.html, src/footer.test.js\\nfix_instruction: point the footer link to /docs and update its test\\nauthorized_by: user said so in the chat\\n" | agent.sh amend ${id}`;

/** The record both reopen forms write: the gate record file, its manifest. @param {Context} ctx @param {string} id @param {string} dir */
function manifestFor(ctx, id, dir) {
  const seq = nextGateSeq(dir);
  const name = `${String(seq).padStart(3, '0')}-REOPEN`;
  const gd = gatesDir(dir);
  mkdirSync(gd, { recursive: true });
  const rows = patchManifest(ctx, dir);
  try { writeFileSync(`${gd}/${name}.manifest`, latin1Buf(rows.map((r) => `${r}\n`).join(''))); } catch { fail('could not write reopen manifest'); }
  return { seq, name, gd };
}

/**
 * The checks `amend` makes of the run before it reads its input (a `fail` on the first that refuses). `next` asks the same to decide whether it names the result-file amend (A467).
 * @param {Context} ctx @param {string} id
 */
export function amendAccepts(ctx, id) {
  const dir = runDir(ctx, id);
  if (!gatesEnforced(ctx, dir)) fail(`amend requires the lifecycle_gates policy: run ${id} has none, so it cannot be reopened; open a new task`);
  requireOpenRun(ctx, id);
  const state = sectionValue(ctx, dir, 'execution', 'state');
  if (state !== 'CODE_DONE') fail(`amend reopens a CODE_DONE/DONE run only (execution.state is '${state}'); before CODE_DONE, findings go through the gates and the fix loop`);
  enforceTaskBranch(ctx, id); verifySeal(ctx, id, dir);
  // A467 (review): a required gate that stopped counting only because its result file changed or is missing does not refuse the amend; the amend sends it back (artifactRedoOf)
  const mode = ctx.fpMode;
  try { quietly(ctx, () => { must(freshness(ctx, id)); must(verifyHandoff(ctx, id, true, true)); }); } finally { ctx.fpMode = mode; }
}

/** A467: the reason the amend's own record gives for the gate focuses it sends back because their result file changed or is missing ('' when none). @param {Context} ctx @param {string} dir @param {string} id */
function lostResults(ctx, dir, id) {
  const b = brokenResultRecords(ctx, dir, id);
  if (b.length === 0) return '';
  return ` (A467: ${b.map((x) => `${x.key} runs again: the result file ${x.file} of gates/${x.rec.slice(x.rec.lastIndexOf('/') + 1)} is ${resultFileProblem(ctx, dir, x.rec)} since it was recorded`).join('; ')})`;
}

/** `amend_run ID` @param {Context} ctx @param {string} id */
export function amendRun(ctx, id, input) {
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  requireLead(ctx);
  amendAccepts(ctx, id);
  const state = sectionValue(ctx, dir, 'execution', 'state');
  const text = input ?? readStdin(ctx);
  const reason = fieldFromText(text, 'reason'); const fscope0 = fieldFromText(text, 'fix_scope'); const finstr = fieldFromText(text, 'fix_instruction');
  const auth = fieldFromText(text, 'authorized_by'); const pchange = fieldFromText(text, 'plan_change');
  if (!justificationOk(reason)) fail(`amend requires a specific reason (>=20 chars). ${amendHint(id)}`);
  if (!justificationOk(finstr)) fail(`amend requires a specific fix_instruction (>=20 chars). ${amendHint(id)}`);
  if (auth.length < 3) fail(`amend requires authorized_by (who authorized reopening a completed run). ${amendHint(id)}`);
  if (fscope0 === '') fail(`amend requires fix_scope (comma-separated paths the fix may touch). ${amendHint(id)}`);
  // A434 (issue 446 AC-3): a fix_scope of run files only is an artifact-only amend: each path must be the hashed artifact (or the report it snapshots) of a gate record that decides its gate now,
  // or (A451, issue 487) a run report, a submitted version of one or a worker-evidence record
  const runPrefix = `.agents/runs/${id}/`;
  const maps = planScope(ctx, dir);
  // A451 (issue 487 AC-4): a run file named run-relative (`reports/004-implementer.md`) is the run file, so the lead never names a product path for a fix that changes none. Only when the
  // path cannot be a product path: the frozen scope does not authorize it, nothing of that name is in the repository, and the run holds the file
  // (review round 1: never with plan_change: yes, where a path outside the scope is the product path the plan will take)
  const asRun = (/** @type {string} */ p) => pchange !== 'yes' && !p.startsWith(runPrefix) && !p.startsWith('.agents/') && !p.includes('..') && !(maps.ok && authorizedPath(maps.rows, p)) && !existsSync(fsAt(ctx.root, p)) && isFile(fsAt(dir, p));
  const named = scopeEntryPaths(fscope0).map((p) => (asRun(p) ? `${runPrefix}${p}` : p));
  const runNamed = named.filter((p) => p.startsWith(runPrefix));
  /** @type {ReturnType<typeof artifactRedoOf> | null} */ let art = null;
  if (runNamed.length > 0) {
    if (runNamed.length !== named.length) fail(`fix_scope mixes run artifacts (${runNamed.join(', ')}) with other paths: an artifact-only amend names run artifacts only (its gates run again on the unchanged tree); a product fix is an amend of its own`);
    art = artifactRedoOf(ctx, id, dir, runNamed.map((p) => p.slice(runPrefix.length)));
  } else if (pchange !== 'yes') {
    if (!maps.ok) fail('invalid scope mapping');
    for (const p of named) if (!authorizedPath(maps.rows, p)) fail(`fix_scope names a path outside the frozen scope: ${p} (add 'plan_change: yes' and follow with an amendment + refreeze if the plan itself must change)`);
  }
  const fscope = named.join(',');
  if (fscope === '') fail('fix_scope has no path (an entry must start with a repo path: path, path:line or path:symbol)');
  const patch = taskPatchFingerprint(ctx, dir);
  const { seq, name, gd } = manifestFor(ctx, id, dir);
  if (isFile(`${dir}/COMPLETION_REPORT.md`)) copyFileSync(`${dir}/COMPLETION_REPORT.md`, `${gd}/${name}.completion-report.md`);
  const prevHs = sectionValue(ctx, dir, 'handoff', 'state');
  const fz = (/** @type {string} */ k) => sectionValue(ctx, dir, 'freeze', k);
  const rec = `task_id: "${id}"\nseq: ${seq}\ngate: "REOPEN"\nresult: "reopen"\nrole: "${ctx.role}"\n`
    + `fingerprint: "${gateFingerprint(ctx)}"\npatch_sha256: "${patch}"\nmanifest_sha256: "${hashFile(`${gd}/${name}.manifest`)}"\n`
    + `task_sha256: "${fz('task_sha256')}"\nevidence_sha256: "${fz('evidence_sha256')}"\nplan_sha256: "${fz('plan_sha256')}"\nqa_plan_sha256: "${fz('qa_plan_sha256')}"\n`
    + `reason: ${oneLine(reason)}${lostResults(ctx, dir, id)}\nauthorized_by: ${oneLine(auth)}\nfix_scope: ${fscope}\nfix_instruction: ${oneLine(finstr)}\nplan_change: ${pchange === '' ? 'no' : pchange}\n`
    + `previous_execution_state: "${state}"\nprevious_handoff_state: "${prevHs}"\nprevious_knowledge_state: "${sectionValue(ctx, dir, 'execution', 'knowledge_state')}"\n`
    + `previous_implemented_patch_sha256: "${sectionValue(ctx, dir, 'handoff', 'implemented_patch_sha256')}"\nprevious_code_done_patch_sha256: "${sectionValue(ctx, dir, 'handoff', 'code_done_patch_sha256')}"\n`
    + `previous_completion_published: "${sectionValue(ctx, dir, 'completion_report', 'published')}"\nprevious_completion_receipt: "${sectionValue(ctx, dir, 'completion_report', 'receipt')}"\n`
    + (art === null ? '' : `artifact_only: "yes"\nredo: ${art.redo.join(',')}\nredo_artifacts: ${art.artifacts.join(',')}\n${art.rewrite.length === 0 ? '' : `rewrite: ${art.rewrite.join(',')}\n`}`)
    + `timestamp: "${now().iso}"\n`;
  try { writeFileSync(`${gd}/${name}.yaml`, latin1Buf(rec)); } catch { fail('could not write reopen record'); }
  setRunValue(ctx, id, 'execution', 'state', 'AMENDING');
  if (sectionKeyPresent(ctx, dir, 'execution', 'knowledge_state')) setRunValue(ctx, id, 'execution', 'knowledge_state', 'not_started');
  if (sectionKeyPresent(ctx, dir, 'execution', 'knowledge_reason')) setRunValue(ctx, id, 'execution', 'knowledge_reason', '');
  setRunValue(ctx, id, 'handoff', 'state', 'IMPLEMENTING');
  setRunValue(ctx, id, 'handoff', 'implemented_patch_sha256', 'PENDING');
  setRunValue(ctx, id, 'handoff', 'code_done_patch_sha256', 'PENDING');
  if (sectionKeyPresent(ctx, dir, 'completion_report', 'published')) { setRunValue(ctx, id, 'completion_report', 'published', 'false'); setRunValue(ctx, id, 'completion_report', 'receipt', 'PENDING'); }
  led(ctx, id, 'REOPEN', prevHs, 'IMPLEMENTING', `${ledgerToken(dir, `gates/${name}.yaml`)} authorized_by=${auth}: ${reason}`);
  trackerSync(ctx, id, 'reopen'); // A390: the task left done, the issue goes back (reopened, in-progress)
  if (art !== null && art.redo.length === 0) ctx.out(`run reopened: ${id} (${name}); handoff IMPLEMENTING, execution AMENDING ${bytes('—')} artifact-only: no code change and no gate focus to redo; the owner role writes the named report again in English and submits it (a RED worker-evidence record: agent.sh worker-evidence with a 'rewrite: RED-<n>' line and the new expected_failure), then agent.sh handoff ${id} IMPLEMENTED and agent.sh secret-scan ${id}; every other gate keeps its record while the tree stays unchanged\n`);
  else if (art !== null) ctx.out(`run reopened: ${id} (${name}); handoff IMPLEMENTING, execution AMENDING ${bytes('—')} artifact-only: no code change; agent.sh handoff ${id} IMPLEMENTED, then SECRETS and the named gate focuses run again (${art.redo.join(' ')}); the other gates keep their records while the tree stays unchanged\n`);
  else ctx.out(`run reopened: ${id} (${name}); handoff IMPLEMENTING, execution AMENDING ${bytes('—')} implement the bounded fix, then every required gate runs again\n`);
  return 0;
}

/** The kind of run file an artifact-only amend takes without a gate record binding it (A451): a run report, a submitted version (snapshot) of one, a RED worker-evidence record; '' for any other. @param {string} rel run-relative */
export function amendableRunFile(rel) {
  if (/^reports\/[0-9]{3}-[A-Za-z0-9_.-]+\.md$/.test(rel)) return 'report';
  if (/^reports\/snapshots\/[0-9a-f]{12}-[a-z_]+-[A-Za-z0-9_.-]+$/.test(rel)) return 'snapshot';
  if (/^worker-evidence\/RED-[0-9]+\.yaml$/.test(rel)) return 'evidence';   // review round 1: only a RED record holds prose (expected_failure)
  return '';
}

/** The spelling the run folder holds for a run-relative path that differs from it only by letter case, '' when the path is spelled as on disk or does not exist. @param {string} dir @param {string} rel */
function onDiskSpelling(dir, rel) {
  let cur = dir; let differs = false; /** @type {string[]} */ const real = [];
  for (const part of rel.split('/')) {
    let names = []; try { names = readdirSync(cur); } catch { return ''; }
    const hit = names.includes(part) ? part : names.find((n) => asciiLower(n) === asciiLower(part));
    // no entry of that spelling (ASCII letter case aside), yet the volume opens the path: it folds another letter, so the spelling differs from the entry it found (fail closed)
    if (hit === undefined) { if (!existsSync(`${cur}/${part}`)) return ''; differs = true; real.push(part); cur = `${cur}/${part}`; continue; }
    if (hit !== part) differs = true;
    real.push(hit); cur = `${cur}/${hit}`;
  }
  return differs ? real.join('/') : '';
}

/**
 * A434, A451: what an artifact-only amend does for the run paths it names (run-relative). `redo`: the gate focuses that run again, every one whose current record binds a named path by
 * hash (its artifact, the report the artifact snapshots, its unsupported evidence or a file its result cites as evidence). `artifacts`: the immutable copies that become history (never
 * edited; scanned at DONE only when a current record binds one): the artifacts of those records and every submitted version of a named report. `rewrite`: the worker-evidence records
 * the owner role may write again. A path no current record binds is taken only when it is a run report, a submitted version of one or a worker-evidence record (issue 487 AC-2); any
 * other is refused. @param {Context} ctx @param {string} id @param {string} dir @param {string[]} rels
 */
function artifactRedoOf(ctx, id, dir, rels) {
  const current = currentBindings(ctx, dir, id);
  // A467 (review): every gate focus whose current record lost its result file runs again; the amend may name that result file
  const broken = brokenResultRecords(ctx, dir, id);
  /** @type {Set<string>} */ const redo = new Set(broken.map((b) => b.key)); /** @type {Set<string>} */ const artifacts = new Set(); /** @type {Set<string>} */ const rewrite = new Set();
  for (const rel of rels) {
    if (rel.includes('..') || rel === '') fail(`fix_scope names an invalid run path: .agents/runs/${id}/${rel}`);
    const spelled = onDiskSpelling(dir, rel);
    if (spelled !== '') fail(`fix_scope names a run path whose spelling differs from the file in the run: .agents/runs/${id}/${rel} (the run holds ${spelled}); name the file as the run holds it`);
    if (broken.some((b) => b.file === rel)) continue;
    const snap = snapshotsOf(rel);
    const same = (/** @type {string} */ p) => bindsRunFile(dir, p, rel);
    const hits = current.filter((c) => bindingHolds(dir, c, rel));
    const kind = isFile(`${dir}/${rel}`) ? amendableRunFile(rel) : '';
    if (hits.length === 0 && kind === '') fail(`fix_scope names a run path that is not the artifact of a current gate record: .agents/runs/${id}/${rel} (an artifact-only amend names the hashed artifact of a gate record, as the DONE refusal prints it, or the report it was snapshotted from; or an existing run report reports/<NNN>-<role>.md, a submitted version of one under reports/snapshots/, or a RED worker-evidence record worker-evidence/RED-<n>.yaml, whose expected_failure is written again. Any other run file is not rewritten by an amend)`);
    for (const h of hits) {
      redo.add(h.key);
      if (same(h.artifact)) artifacts.add(h.artifact);
      for (const c of h.cited) if (same(c) && c.startsWith('reports/snapshots/')) artifacts.add(c);
    }
    if (kind === 'snapshot') artifacts.add(rel);
    if (kind === 'report') { let names = []; try { names = readdirSync(`${dir}/reports/snapshots`); } catch { /* none */ } for (const n of names) if (snap.test(`reports/snapshots/${n}`)) artifacts.add(`reports/snapshots/${n}`); }
    if (kind === 'evidence') rewrite.add(rel);
  }
  return { redo: [...redo].sort(), artifacts: [...artifacts].sort(), rewrite: [...rewrite].sort() };
}

/** `reopen_question ID PLANHASH N STATE PREV` @param {Context} ctx @param {string} id @param {string} ph @param {string} n @param {string} st @param {string} prev */
function reopenQuestion(ctx, id, ph, n, st, prev) {
  requireLead(ctx);
  const ad = approvalsDirOf(ctx, id);
  mkdirSync(ad, { recursive: true });
  for (const k of ['mutation_budget', `reopen:${id}`]) {
    approvalTarget(ctx, id, k);
    const r = pendingRequest(ctx, id, k);
    if (r !== null && gateField(ctx, r, 'bound') === ph && gateField(ctx, r, 'joint') === `reopen:${id}`) continue;
    writeFileSync(`${ad}/${nextNum(ad)}-request-${kindSlug(k)}.yaml`, latin1Buf(`kind: "${k}"\nbound: "${ph}"\nrequested_at: ${now().epoch}\njoint: "reopen:${id}"\n`));
    ctx.forget('file:');
    const dir = runDir(ctx, id);
    if (gatesEnforced(ctx, dir)) { led(ctx, id, 'approval-request', '-', '-', `${k} bound=${ph} joint=reopen:${id}`); }
  }
  const b = mutationBudget(ctx, id);
  if (runLanguage(ctx, id) === 'tr') {
    ctx.out(bytes(`YENİDEN AÇMA ÖZETİ (${id})\n  koşu: ${id}, açılışta dönülecek durum: ${prev}\n  plan: dondurulmuş (sha256 ${ph}), kapsam yeniden denetlendi\n  mutasyon bütçesi: ${b} -> ${n} (PLAN ## Tests ${n} ölçüt adlandırıyor; yalnızca bu koşuda artar)\n  kapılar: değişmemiş girdilerle geçenler kalır, geçmeyenler ve girdisi değişenler yeniden çalışır; düzeltme turu hakkı sıfırlanır\n`));
    ctx.out(bytes(`\nQUESTIONS:\n1. Bütçeyi ${n} değerine çıkarıp ${id} koşusunu yeniden açalım mı?\n`));
    ctx.out(`${bytes('   seçenekler: approve | reject\n   kabul edilen yanıtlar: ')}${approvalExample(`reopen:${id}`)}${bytes(` (tek yanıt iki kararı da kaydeder: bütçe artışı ve yeniden açma; başka sözcük onay sayılmaz)\n   önerilen: yok (karar sizin)\n`)}`);
  } else {
    ctx.out(`REOPEN SUMMARY (${id})\n  run: ${id}, state it returns to: ${prev}\n  plan: frozen (sha256 ${ph}), scope checked again\n  mutation budget: ${b} -> ${n} (PLAN ## Tests names ${n} criteria; raised for this run only)\n  gates: those that passed on unchanged inputs stay, the others run again; the fix-round allowance restarts\n`);
    ctx.out(`\nQUESTIONS:\n1. Raise the budget to ${n} and reopen the run ${id}?\n`);
    ctx.out(`   options: approve | reject\n   accepted answers: ${approvalExample(`reopen:${id}`)} (one reply records both decisions, the budget raise and the reopen; any other word approves nothing)\n   recommended: none (the user decides)\n`);
  }
}

/** `reopen_run ID` @param {Context} ctx @param {string} id */
export function reopenRun(ctx, id) {
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  requireLead(ctx);
  if (!gatesEnforced(ctx, dir)) fail(`reopen requires the lifecycle_gates policy: run ${id} has none; open a new task`);
  const st = sectionValue(ctx, dir, 'execution', 'state');
  if (st !== 'FAILED' && st !== 'BLOCKED') fail(`reopen takes a FAILED or BLOCKED run only (${id} is ${st}); a CODE_DONE run is reopened with 'agent.sh amend'`);
  verifySeal(ctx, id, dir);
  const reason = fieldFromText(readStdin(ctx), 'reason');
  if (!justificationOk(reason)) fail("reopen requires a specific 'reason:' on stdin (>=20 chars: what changed since the run ended)");
  const termRow = ledgerRows(ctx, dir, 'terminate').pop();
  const prev = termRow === undefined ? '' : termRow.from;
  if (prev === '') fail(`reopen: the ledger has no terminate transition for ${id}`);
  // A396: reopen restores a run whose plan was frozen; one that ended before its freeze has no frozen plan to restore (freshness would say only "freeze mismatch: task")
  const frozen = sectionValue(ctx, dir, 'freeze', 'task_sha256');
  if (frozen === '' || frozen === 'PENDING') fail(`reopen: ${id} ended (${st}) before its plan was frozen, so there is no frozen plan to restore; reopen applies to a run that was frozen or finished. For a new run of the same task: agent.sh cleanup ${id}, then agent.sh start ${id} again`);
  enforceTaskBranch(ctx, id);
  // 1. the plan is unchanged and the scope still holds
  const before = ctx.chunks.length;
  must(freshness(ctx, id));
  const printed = ctx.chunks.splice(before).map(([, b]) => b.toString('latin1')).join('');
  for (const l of printed.split('\n')) if (l !== '' && !l.startsWith('planning freshness verified')) ctx.out(`${l}\n`);
  let scopeOk = false;
  try { scopeOk = quietly(ctx, () => verifyScope(ctx, id, true)) === 0; } catch (e) { if (e instanceof ProoflineError) ctx.err(`${e.message}\n`); }
  if (!scopeOk) fail('reopen blocked: files changed outside the frozen scope (listed above); the user resolves them first');
  // 2. the approvals, asked as ONE question (A154)
  const ph = hashFile(`${dir}/PLAN.md`);
  const n = mutantNeedFor(ctx, id);
  const kind = `reopen:${id}`;
  let budget = null; let needB = false;
  if (BigInt(n) > BigInt(mutationBudget(ctx, id))) { needB = true; budget = findApproval(ctx, id, 'mutation_budget', ph); }
  const app = findApproval(ctx, id, kind, ph);
  if (app === null || (needB && budget === null)) {
    if (app === null && needB && budget === null) {
      reopenQuestion(ctx, id, ph, String(n), st, prev);
      fail(`reopen ${id} needs the user's answer to the question above (raise the budget to ${n} and reopen): relay it, wait for the user's reply, then run reopen again (reason on stdin)`);
    }
    if (budget === null && needB) {
      const r = pendingRequest(ctx, id, 'mutation_budget');
      if (!(r !== null && gateField(ctx, r, 'bound') === ph)) requestApproval(ctx, id, 'mutation_budget');
      fail(`reopen ${id}: PLAN ## Tests names ${n} criteria above the mutation budget ${mutationBudget(ctx, id)}. Relay the budget question above, wait for the user's answer, then run reopen again`);
    }
    const r = pendingRequest(ctx, id, kind);
    if (!(r !== null && gateField(ctx, r, 'bound') === ph)) requestApproval(ctx, id, kind);
    fail(`reopen ${id} needs the user's approval: relay the question above, wait for the user's answer, then run reopen again (reason on stdin)`);
  }
  // 4. apply: the record is written like amend's, marked terminal (it restarts the fix rounds only)
  const { seq, name, gd } = manifestFor(ctx, id, dir);
  const hs = sectionValue(ctx, dir, 'handoff', 'state');
  const fz = (/** @type {string} */ k) => sectionValue(ctx, dir, 'freeze', k);
  const base = app.slice(app.lastIndexOf('/') + 1);
  const rec = `task_id: "${id}"\nseq: ${seq}\ngate: "REOPEN"\nresult: "reopen"\nrole: "${ctx.role}"\n`
    + `fingerprint: "${gateFingerprint(ctx)}"\npatch_sha256: "${taskPatchFingerprint(ctx, dir)}"\nmanifest_sha256: "${hashFile(`${gd}/${name}.manifest`)}"\n`
    + `task_sha256: "${fz('task_sha256')}"\nevidence_sha256: "${fz('evidence_sha256')}"\nplan_sha256: "${fz('plan_sha256')}"\nqa_plan_sha256: "${fz('qa_plan_sha256')}"\n`
    + `reason: ${oneLine(reason)}\nauthorized_by: user approval ${base}\nreopened_from: "${st}"\nrestored_execution_state: "${prev}"\nhandoff_state: "${hs}"\n`
    + `previous_knowledge_state: "${sectionValue(ctx, dir, 'execution', 'knowledge_state')}"\ntimestamp: "${now().iso}"\n`;
  try { writeFileSync(`${gd}/${name}.yaml`, latin1Buf(rec)); } catch { fail('could not write reopen record'); }
  consumeApproval(ctx, id, app);
  setRunValue(ctx, id, 'execution', 'state', prev);
  if (sectionKeyPresent(ctx, dir, 'execution', 'knowledge_state')) setRunValue(ctx, id, 'execution', 'knowledge_state', 'not_started');
  if (sectionKeyPresent(ctx, dir, 'execution', 'knowledge_reason')) setRunValue(ctx, id, 'execution', 'knowledge_reason', '');
  led(ctx, id, 'REOPEN', hs, hs, `${ledgerToken(dir, `gates/${name}.yaml`)} reopened from ${st}, authorized_by=user approval ${base}: ${reason}`);
  if (budget !== null) quietly(ctx, () => raiseBudgetCommand(ctx, [id, String(n)]));
  trackerSync(ctx, id, 'reopen'); // A390: a parked run runs again, the issue goes back to in-progress
  ctx.out(`run reopened: ${id} (${name}); execution ${st} -> ${prev}, handoff ${hs}, fix rounds restart at 0; gates that did not pass or whose inputs changed run again (agent.sh next ${id})\n`);
  return 0;
}

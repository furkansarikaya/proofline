// @ts-check
// Stage 4, package 4C: `submit` (agent.sh 0.0.47 `submit_result`): a specialist hands its result over; this builds the result document (header, findings
// table, evidence lines, reasons), checks what it can before recording, snapshots the artifact and calls `record` IN PROCESS (there is no nested
// `sh agent.sh record`). Every refusal is the shell's "submit rejected: ..." text, exit 1.
import { approvedMeasureTargets, perTestHintText } from './evidencerepair.mjs';
import { recoverableTestTitles } from './greenrun.mjs';
import { greenRecords, measureRequired } from './testmeasure.mjs';
import { skillDir, skillFile, skillMissingNote, skillScript, skillsHome } from './paths.mjs';
import { asciiLower } from './shellglob.mjs';
import { FINDING_RULE_IDS, findingRuleId } from './findingrules.mjs';
import { latin1Buf, fsAt } from './wirebytes.mjs';
import { takeCommandLocks } from './lock.mjs';
import { closeSync, constants, copyFileSync, fstatSync, openSync, readSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { forgetFiles, effectiveMutationBudget } from './approve.mjs';
import { ProoflineError, fail } from './errors.mjs';
import { gateFingerprint, hashFile } from './fingerprint.mjs';
import { languageFailText, languageScanFiles } from './language.mjs';
import { justificationOk, oneLine, readStdin } from './lifeutil.mjs';
import { evidenceExemptNotes, pipelineClass, riskFocusRole } from './signals.mjs';
import { recordText } from './record.mjs';
import { authorizedPath, fileText, gateField, gatesEnforced, ledgerRows, planScope, textLines } from './records.mjs';
import { NOT_MUTATED_EVIDENCE, NOT_MUTATED_TEXT, carriedWaiversForRows, gatesDir, taskPatchFingerprint, testReviewClock, testReviewMinutesCap } from './gates.mjs';
import { readMutationSlots, spentMutationSlots } from './testreviewresults.mjs';
import { narrowClaimsDispatched, reviewMinutesUsed } from './testreviewbudget.mjs';
import { listNames } from './ledger.mjs';
import {
  artifactAllowed, artifactPaths, canonRel, evidenceCiteCheck, findingPrefix, gateOf, otherFocusMaxId, isGateRole, normalizeArtifact, plainFile, planVerificationCommands, reproduceRecheck,
  resultKind, riskFocusReport, skillValidator,
} from './resultutil.mjs';
import { gateDefaultArtifact } from './gatewrite.mjs';
import { evidenceGapNotice, workerEvidenceHowTo, workerEvidenceMissing } from './commands/verify.mjs';
import * as proc from './proc.mjs';
import { inside, notRunRelative, posixForm, reportNamesAgent } from './pathin.mjs';
import { requireRun, runDir } from './runs.mjs';
import { inKnowledgeScope } from './scope.mjs';
import { DRIFT_TEXT } from './contractdocs.mjs';
import { now } from './clock.mjs';
import { missingFindings, planTestsWithoutDurationOf } from './testreview.mjs';
import { unapprovedClearings } from './exceptionsapproval.mjs';
import { correctQaScenario } from './qacorrect.mjs';

/** @typedef {import('./context.mjs').Context} Context */

const WSC = '[ \\t\\n\\v\\f\\r]';
const USAGE = 'usage: agent.sh submit <ID> [--result R] --confidence C [--focus F] [--artifact P] [--findings FILE|-|--findings-file PATH] [--report FILE|-|--report-file PATH] [--reason T] [--evidence P[@SHA256]]... [--validator-result PASS|FAIL] [--questions FILE] [--agent TOKEN] | submit <ID> --correct-scenario QA-<n> --report FILE|- --reason T [--agent TOKEN] (role qa, A408)';

/** `[ -f F ]` (links followed) @param {string | Buffer} f */
function isFileFollow(f) { try { return statSync(f).isFile(); } catch { return false; } }

/** The file of a path typed by the caller, relative to the working directory. @param {Context} ctx @param {string} p */
function diskPath(ctx, p) { return path.resolve(ctx.cwd, Buffer.from(p, 'latin1').toString('utf8')); }

/** `default_artifact ROLE RESULT FOCUS` @param {Context} ctx @param {string} role @param {string} res @param {string} focus */
function defaultArtifact(ctx, role, res, focus) {
  if (focus !== '' && riskFocusRole(focus) !== '') return `${riskFocusReport(focus)}REPORT.md`;
  if (role === 'qa' && res === 'DONE') return 'QA_PLAN.md';
  if (['reviewer', 'security_reviewer', 'qa', 'verifier'].includes(role)) {
    const g = gateOf(ctx, role, focus, '');
    return g === '' ? '' : gateDefaultArtifact(g);
  }
  return '';
}

/** `focus_from_artifact PATH` @param {string} p */
function focusFromArtifact(p) {
  const rules = [['reviews/proof-review/plan/', 'plan'], ['reviews/proof-review/rules/', 'rules'], ['reviews/proof-review/small/', 'rules+tests'], ['reviews/test-trust/tests/', 'tests'],
    ['reviews/data-design/', 'data'], ['reviews/proof-review/config/', 'config'], ['reviews/contract-proof/', 'contract'], ['reviews/concurrency-proof/', 'concurrency'],
    ['reviews/performance-proof/', 'performance'], ['reviews/data-migration/', 'migration']];
  for (const [pre, f] of rules) if (p.startsWith(pre)) return f;
  return '';
}

/** `verify_design_sync ID` (A65): '' when fine, else the refusal text. @param {Context} ctx @param {string} id */
function verifyDesignSync(ctx, id) {
  const dir = runDir(ctx, id);
  if (pipelineClass(ctx, dir) === 'TRIVIAL') return '';
  const plan = fileText(ctx, `${dir}/PLAN.md`);
  if (plan === null) return '';
  if (existsSync(`${dir}/design/SYNC.md`)) return '';
  const verify = fileText(ctx, `${dir}/VERIFY.md`);
  if (verify !== null && verify.includes('design-sync: SKIPPED (')) return '';
  let need = false;
  for (const k of ['data_model', 'api', 'architecture']) {
    const p = ctx.config().get(`design_docs.${k}`, '');
    if (p === '' || !isFileFollow(fsAt(ctx.root, p))) continue;
    if (k === 'data_model') {
      let inside = false; let n = 0;
      for (const l of textLines(plan)) {
        if (new RegExp(`^## Data${WSC}*$`).test(l)) { inside = true; continue; }
        if (l.startsWith('## ')) inside = false;
        if (inside && /[^ \t\n\v\f\r]/.test(l)) n++;
      }
      if (n > 1) need = true;
    } else if (k === 'api') {
      let inside = false;
      for (const l of textLines(plan)) {
        if (new RegExp(`^## Contracts${WSC}*$`).test(l)) { inside = true; continue; }
        if (l.startsWith('## ')) inside = false;
        if (inside && /[^ \t\n\v\f\r]/.test(l) && !/^none/.test(asciiLower(l))) { need = true; break; }
      }
    }
  }
  return need ? "the plan changes what a design document describes: write design/SYNC.md (design-sync) or record 'design-sync: SKIPPED (<reason>)' in VERIFY.md" : '';
}

/**
 * A402 (issue 394): the blocking row of the criteria a tests review left without a claim mutant (`scope.diff.not_mutated` of findings.json, reason `time cap` or `budget`), written by the control
 * plane so that the gate shows "N of M criteria not mutated" and the user can accept the list ONCE with a waiver of this one row (Core invariant 3: the waiver is the user's own
 * approval; a survivor or a claim killed only by an error is its own finding and is not covered). The control plane checks the review clock or slot counter for each reason. And the record must carry every failing finding of findings.json as a
 * blocking row of its own (each id of `gate.failing` named in a distinct blocking row of the reviewer): otherwise the one row a waiver of the list clears would be the record's only
 * blocking row, and that waiver would clear a survivor too (fail closed: an unreadable `gate.failing` refuses). `{ row: '' }` when there is no list; `err` on a refusal.
 * @param {Context} ctx @param {string} id @param {string[]} rows the reviewer's own rows (`severity|path|finding|evidence`) @returns {{ row: string, err: string }}
 */
function notMutatedRow(ctx, id, rows) {
  const dir = runDir(ctx, id);
  let doc; try { doc = JSON.parse(readFileSync(`${dir}/reviews/test-trust/tests/findings.json`, 'utf8')); } catch { return { row: '', err: '' }; }
  const list = doc?.scope?.diff?.not_mutated;
  if (!Array.isArray(list) || list.length === 0) return { row: '', err: '' };
  const failing = doc?.gate?.failing;
  if (!Array.isArray(failing) || !failing.every((f) => typeof f === 'string' && /^F[0-9]{3,}$/.test(f))) return { row: '', err: 'scope.diff.not_mutated needs gate.failing as a list of finding ids (F001 ...)' };
  const left = rows.filter((r) => r.startsWith('blocking|'));
  const missing = [];
  for (const f of failing) {
    // matched on the finding column only: the row's finding text starts with the id (`F001: ...`), never an id in the path or the evidence
    const i = left.findIndex((r) => new RegExp(`^${f}(:| )`).test(r.split('|')[2] ?? ''));
    if (i < 0) missing.push(f); else left.splice(i, 1);
  }
  if (missing.length > 0) return { row: '', err: `scope.diff.not_mutated sits next to failing finding(s) ${missing.join(', ')} that the result does not carry: give each id of gate.failing its own blocking row whose finding text starts with that id ("${missing[0]}: ..."), so the user's acceptance of the not-mutated list never clears it` };
  if (!list.every((n) => /^AC-[0-9]+$/.test(n?.ac ?? '') && ['time cap', 'budget'].includes(n?.reason))) return { row: '', err: 'scope.diff.not_mutated needs criterion ids and a reason of time cap or budget' };
  const acs = list.map((n) => n.ac);
  const claims = Array.isArray(doc?.scope?.diff?.claims) ? doc.scope.diff.claims.length : 0;
  const reasons = [];
  if (list.some((n) => n.reason === 'time cap')) {
    if (claims === 0) return { row: '', err: 'scope.diff.not_mutated with the reason time cap: a result with 0 claims is refused' };
    const clock = testReviewClock(ctx, dir, now().epoch); const cap = testReviewMinutesCap(ctx, dir);
    if (!reviewMinutesUsed(clock, cap)) return { row: '', err: `scope.diff.not_mutated lists ${acs.length} criteria with the reason time cap, but the minutes cap is not reached (${Math.floor(clock.seconds / 60)} of ${cap} minutes of mutant work by the control plane's clock, 'agent.sh build-record ${id} mutant-summary'): run their claim mutants` };
    reasons.push('time cap');
  }
  if (list.some((n) => n.reason === 'budget')) {
    const used = readMutationSlots(dir);
    if (used === null) return { row: '', err: 'scope.diff.not_mutated with the reason budget needs a readable mutation slot counter (mutants.count)' };
    const budget = BigInt(effectiveMutationBudget(ctx, id));
    if (used < budget) return { row: '', err: `scope.diff.not_mutated with the reason budget is refused: ${budget - used} mutation slots left` };
    reasons.push('mutation budget');
  }
  return { row: `blocking|reviews/test-trust/tests/findings.json|${NOT_MUTATED_TEXT}${acs.length} of ${acs.length + claims} criteria not mutated (${reasons.join(' and ')}): ${acs.join(' ')}|${NOT_MUTATED_EVIDENCE}`, err: '' };
}

/** Does a verifier PASS need reproduced evidence (A107)? When the verify-proof skill is installed in the main tree (A458: never the run worktree's copy). @param {Context} ctx */
export function verifierReproduces(ctx) { return existsSync(skillDir(skillsHome(ctx), 'verify-proof')); }

/** `verify_tests_findings ID` (A171): '' when fine, else the refusal text; warnings go to stderr. @param {Context} ctx @param {string} id */
function verifyTestsFindings(ctx, id) {
  const home = skillsHome(ctx);   // A458: the main tree's copy in a run worktree
  const s = skillFile(home, 'test-trust', 'validate-findings.mjs');
  const dir = runDir(ctx, id);
  const f = `${dir}/reviews/test-trust/tests/findings.json`;
  // A285: first and whatever the skill is: a finding that quotes a plan exception counts only when the USER approved that exact line (fail closed: a findings.json that cannot be read is refused)
  if (isFileFollow(f)) { const u = unapprovedClearings(ctx, dir, id, f); if (u !== '') return u; }
  if (!isFileFollow(s)) { const n = skillMissingNote(home, 'test-trust', 'validate-findings.mjs'); if (n !== '') ctx.err(`${n}\n`); return ''; }
  if (!isFileFollow(f)) return 'the tests review needs reviews/test-trust/tests/findings.json (test-trust diff mode, scope.diff.claims for every criterion of PLAN ## Tests); the report alone is not enough';
  const a = [skillScript(home, 'test-trust', 'validate-findings.mjs'), f];
  if (isFileFollow(`${dir}/PLAN.md`)) a.push('--plan', `${dir}/PLAN.md`);
  // A407: a review dispatched by this version (its `decide` row in the sealed ledger says claims=narrow) gives every claim files and command, or scope full-suite with a reason;
  // the older fieldless form stays readable only for a run with no such row (an earlier version's dispatch, the Core invariant fixtures)
  const narrow = narrowClaimsDispatched(ledgerRows(ctx, dir, 'decide'));
  if (narrow) a.push('--narrow-claims');
  const r = proc.run(process.execPath, a, { cwd: ctx.root, env: ctx.childEnv(), input: '', stdio: ['pipe', 'pipe', 'pipe'] });
  const out = r.stdout.toString('latin1') + r.stderr.toString('latin1');
  // A407: a skill copy older than the flag answers with its usage line (exit 2): say so, and how to refresh it
  if (r.status === 2 && narrow && out.includes('Usage:')) return `${out.replace(/\n/g, ' ')}the installed test-trust copy is older than the control plane: update it ('proofline upgrade')`;
  if (r.status !== 0) return out.replace(/\n/g, ' ');
  for (const l of out.split('\n')) if (l.startsWith('WARNING:')) ctx.err(`${l}\n`);
  // #265 package C (A276): in a measured run every scan candidate, BUDGET finding and NOT MEASURED fact needs a finding of its own (confirmed, or cleared by the validator's rules)
  let doc; try { doc = JSON.parse(readFileSync(f, 'utf8')); } catch { return ''; }
  const missing = missingFindings(ctx, id, doc);
  return missing.length > 0 ? missing.slice(0, 20).join('; ') : '';
}

/**
 * The earlier gate record whose report has the bytes HASH and belongs to another gate or focus, or to this gate and focus on another tree (A362): '' when none.
 * @param {Context} ctx @param {string} d the run folder @param {string} hash @param {string} gate @param {string} focus
 */
function staleArtifact(ctx, d, hash, gate, focus) {
  const gd = gatesDir(d);
  const now = taskPatchFingerprint(ctx, d);
  for (const n of listNames(gd, /^[0-9]{3}-[A-Z_]+\.yaml$/)) {
    const f = `${gd}/${n}`;
    if (gateField(ctx, f, 'artifact_sha256') !== hash) continue;
    const g = gateField(ctx, f, 'gate'); const fc = gateField(ctx, f, 'focus');
    if (g === gate && fc === focus && gateField(ctx, f, 'patch_sha256') === now) continue;
    return `is byte-identical to the report of the earlier ${g} ${fc === '' ? 'record' : `focus ${fc} record`} (gates/${n}${g === gate && fc === focus ? ', a different tree' : ''})`;
  }
  return '';
}

/** `submit_status TOKEN STATUS ID ROLE RESULT GATE RAW ERROR` @param {Context} ctx @param {string[]} a */
function submitStatus(ctx, a) {
  const [token, status, id, role, result, gate, raw, error] = a;
  if (token === '') return;
  const dir = `${ctx.agents}/local/submissions`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/${token}.status.tmp`, latin1Buf(`status=${status}\ntask=${id}\nrole=${role}\nresult=${result}\ngate=${gate}\nraw=${raw}\nepoch=${now().epoch}\nerror=${oneLine(error)}\n`));
    renameSync(`${dir}/${token}.status.tmp`, `${dir}/${token}.status`);
  } catch { /* best effort, as the shell's `|| return 0` */ }
}

/** The `ae_*` state of `alloc_explorer_report`. @typedef {{ p: string, created: string, owner: string }} Alloc */

/**
 * `submit ID OPTIONS...`
 * @param {Context} ctx @param {string} id @param {string[]} args
 */

/**
 * The `--findings` rows of a result as `submit` reads them (A424, review round 1: one function, so a skill test can check the rows its validator prints against exactly this):
 * each `severity|path:line|finding|evidence` line or markdown table row, and for the reviewer, security reviewer and QA roles a rule id from the shipped list on every blocking row.
 * @param {string} text the findings text @param {string} role @returns {{ rows: string[], error: string }} error '' when the rows are accepted
 */
export function parseFindingRows(text, role) {
  /** @type {string[]} */ const rows = [];
  let bad = '';
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  lines.forEach((raw, i) => {
    const t = (/** @type {string} */ s) => s.replace(new RegExp(`^${WSC}+`), '').replace(new RegExp(`${WSC}+$`), '');
    if (new RegExp(`^${WSC}*(#|$)`).test(raw)) return;
    const line = raw.replace(new RegExp(`^${WSC}*\\|`), '').replace(new RegExp(`\\|${WSC}*$`), '');
    const f = line.split('|');
    const n = f.length;
    if (/^[-:| ]+$/.test(line)) return;
    let k = 0;
    const f1 = asciiLower(t(f[0]));
    if (f1 === 'id' || f1 === 'severity') return;
    if (!/^(blocking|info)$/.test(t(f[0])) && n >= 5) k = 1;
    const sev = t(f[k] ?? ''); const loc = t(f[k + 1] ?? ''); const fnd = t(f[k + 2] ?? '');
    let ev = '';
    for (let j = k + 3; j < n; j++) ev += (ev === '' ? '' : ' / ') + t(f[j]);
    if (/^agent\.sh([ \t\n\v\f\r]|$)/.test(ev)) { if (bad === '') bad = `BAD ${i + 1}: the evidence of a row may not start with agent.sh (reserved for rows the script adds; name the command you ran after scan:)`; return; }
    if (!/^(blocking|info)$/.test(sev) || loc === '' || fnd === '' || ev === '') { if (bad === '') bad = `BAD ${i + 1}: want severity|path:line|finding|evidence with severity blocking or info (an answer-only result: --findings none, or the row info|-|answer|<one line>; report text on stdin goes to --report -, never --findings -)`; return; }
    rows.push(`${sev}|${loc}|${fnd}|${ev}`);
  });
  if (bad !== '') return { rows, error: bad };
  // A424 (issue 421 AC-4): every blocking row of a review, security review or QA result names its rule id from the shipped list (the mechanical part of its waiver key)
  if (role === 'reviewer' || role === 'security_reviewer' || role === 'qa') {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r.startsWith('blocking|')) continue;
      const ru = findingRuleId(r.split('|').slice(3).join('|'));
      if (ru.id === '') return { rows, error: `blocking row ${i + 1} has no rule id from the shipped list: add "; rule: <id>" to its evidence (one of: ${FINDING_RULE_IDS.join(', ')}; .agents/GATES.md "Finding rule ids")${ru.bad !== '' ? `; '${ru.bad}' is not one of them` : ''}: ${r.slice(0, 160)}` };
    }
  }
  return { rows, error: '' };
}

/** A496 (issue 547): what an implementer's BLOCKED may name: the kind that opens `--reason`, then the blocker itself. */
const BLOCKER = /^(out of scope|dependency|plan|environment):(.*)$/is;

export function submitResult(ctx, id, args) {
  if (ctx.role === 'lead') fail('the lead never submits a specialist result');
  requireRun(ctx, id);
  const role = ctx.role;
  const sd = `${ctx.agents}/local/submissions`;
  let res = ''; let conf = ''; let focus = ctx.env.PROOFLINE_FOCUS ?? ''; let art = ''; let findingsSrc = ''; let reason = ''; let questionsSrc = ''; let report = '';
  let reportFile = false; let findingsFile = false; let findingsGiven = false;
  let evidence = ''; let evlist = ''; let vres = ''; let agent = ctx.env.PROOFLINE_AGENT ?? ''; let correct = '';
  const a = [...args];
  while (a.length > 0) {
    if (a.length < 2) fail(USAGE);
    const k = a[0]; const v = a[1];
    switch (k) {
      case '--result': res = v; break;
      case '--confidence': conf = v; break;
      case '--focus': focus = v; break;
      case '--artifact': art = v; break;
      case '--findings':
      case '--findings-file':
        if (findingsGiven) fail('submit: use only one of --findings and --findings-file');
        findingsGiven = true; findingsFile = k === '--findings-file'; findingsSrc = v; break;
      case '--report':
      case '--report-file':
        if (report !== '' || reportFile) fail('submit: use only one of --report and --report-file');
        reportFile = k === '--report-file'; report = v; break;
      case '--reason': reason = v; break;
      case '--evidence': evidence = v; evlist = `${evlist}\n${v}`; break;
      case '--validator-result': vres = v; break;
      case '--questions': questionsSrc = v; break;
      case '--correct-scenario': correct = v; break;
      case '--agent': if ((ctx.env.PROOFLINE_AGENT ?? '') === '' || existsSync(`${sd}/${v}.started`)) agent = v; break;
      default: fail(`submit: unknown option ${k}`);
    }
    a.splice(0, 2);
  }
  if (/[^A-Za-z0-9_.-]/.test(agent)) fail('submit: invalid --agent token');
  if (/@[0-9a-f]/.test(evidence)) evidence = evidence.slice(0, evidence.lastIndexOf('@'));
  const tmp = mkdtempSync(path.join(tmpdir(), 'proofline-submit.'));
  const d = runDir(ctx, id);
  /** @type {Alloc} */ const alloc = { p: '', created: '', owner: '' };
  /** @type {{ rel: string, prior: Buffer | null } | null} */ let wrote = null;
  /** @param {string} msg @returns {never} */
  const submitFail = (msg) => {
    if (alloc.created !== '') { rmSync(`${d}/${alloc.created}`, { force: true }); if (alloc.owner !== '') rmSync(alloc.owner, { force: true }); }
    submitStatus(ctx, [agent, 'rejected', id, role, res, '', '', msg]);
    rmSync(tmp, { recursive: true, force: true });
    throw new ProoflineError(`submit rejected: ${msg}`, 1);
  };
  const findingsNone = !findingsFile && /^(none|NONE|None)$/.test(findingsSrc);
  try {
    return submitBody();
  } finally { rmSync(tmp, { recursive: true, force: true }); }

  /** @param {string} input @param {string} option */
  function checkedInput(input, option) {
    const f = diskPath(ctx, input);
    const root = posixForm(path.resolve(d));
    const source = posixForm(f);
    let rel = inside(root, source);
    // The caller can spell the project root through an OS alias such as /var on macOS.
    // Resolve only that prefix so a link below it is still checked by inspect.
    if (rel === null) {
      const marker = `/.agents/runs/${id}/`;
      const offset = source.indexOf(marker);
      if (offset > 0) {
        try {
          if (realpathSync.native(source.slice(0, offset)) === realpathSync.native(ctx.root)) {
            rel = source.slice(offset + marker.length);
          }
        } catch { /* the prefix cannot identify this project */ }
      }
    }
    if (input === '-' || !rel) submitFail(`${option} needs a file inside the run: ${input}`);
    const limit = 1024 * 1024;
    let fd;
    let bytes;
    try {
      const inspect = () => {
        let current = path.resolve(ctx.root);
        for (const part of ['.agents', 'runs', id, ...rel.split('/')]) {
          current = path.join(current, part);
          const st = lstatSync(current);
          if (st.isSymbolicLink()) throw new Error('linked input');
        }
        const st = lstatSync(f);
        if (!st.isFile() || st.nlink !== 1) throw new Error('invalid input');
        return st;
      };
      const before = inspect();
      fd = openSync(f, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      const st = fstatSync(fd);
      const after = inspect();
      // the path must name the same file before and after the open; the open handle is compared too off Windows (there lstat and fstat can report another dev/ino for one file)
      const sameAs = (/** @type {import('node:fs').Stats} */ a, /** @type {import('node:fs').Stats} */ b) => a.dev === b.dev && a.ino === b.ino;
      if (!st.isFile() || st.nlink !== 1 || !sameAs(before, after) || (process.platform !== 'win32' && !sameAs(before, st))) throw new Error('replaced input');
      if (st.size > limit) bytes = null;
      else {
        const buffer = Buffer.allocUnsafe(limit + 1);
        let size = 0;
        while (size < buffer.length) {
          const count = readSync(fd, buffer, size, buffer.length - size, null);
          if (count === 0) break;
          size += count;
        }
        bytes = size > limit ? null : buffer.subarray(0, size);
      }
    } catch {
      return submitFail(`${option} needs an existing regular file without links: ${input}`);
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    if (bytes === null) submitFail(`${option} accepts files up to 1 MiB: ${input}`);
    return bytes;
  }

  /** @param {string} file */
  function checkReportFindings(file) {
    if ((findingsGiven && !findingsNone) || (res !== 'PASS' && res !== 'FAIL')) return;
    const lines = textLines(readFileSync(file, 'latin1'));
    const cells = (/** @type {string} */ line) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => asciiLower(cell.trim()));
    const dash = /^:?-+:?$/;
    if (lines.some((line, i) => {
      const header = cells(line);
      const separator = cells(lines[i + 1] ?? '');
      const next = lines[i + 2] ?? '';
      const row = cells(next);
      return header.some((cell) => /^(severity|sev\.?|level)$/.test(cell))
        && header.some((cell) => /^(location|path(?::line)?|file(?::line)?|line)$/.test(cell))
        && header.length === separator.length && separator.every((cell) => dash.test(cell))
        && next.includes('|') && row.some((cell) => cell !== '' && !dash.test(cell));
    })) {
      const clean = findingsNone ? '' : ', or use --findings none for a report without findings';
      submitFail(`the report contains findings rows: submit the rows with --findings - or --findings-file <path>${clean}`);
    }
  }

  function submitBody() {
    const reportBytes = reportFile ? checkedInput(report, '--report-file') : null;
    const findingsBytes = findingsFile ? checkedInput(findingsSrc, '--findings-file') : null;
    // A408: the qa role corrects one scenario of the frozen QA plan after a QA FAIL that names it (qacorrect.mjs); no result is recorded, one ledger row is
    if (correct !== '') {
      if (report === '') submitFail('--correct-scenario needs --report <the whole corrected QA_PLAN.md> (or --report - on stdin)');
      if (findingsSrc !== '' || questionsSrc !== '' || res !== '') submitFail('--correct-scenario takes only --report, --reason and --agent');
      let text;
      if (reportBytes !== null) text = reportBytes.toString('latin1');
      else if (report === '-') text = readStdin();
      else { const f = diskPath(ctx, report); if (!isFileFollow(f)) submitFail(`report file not found: ${report}`); text = readFileSync(f, 'latin1'); }
      let r;
      try {
        if (ctx.locks) { takeCommandLocks(/** @type {import('./lock.mjs').LockSet} */ (ctx.locks), ctx, 'record', [id]); forgetFiles(ctx); }
        try { r = correctQaScenario(ctx, id, correct, text, reason); } finally { ctx.locks?.releaseAll(); }
      } catch (e) { if (e instanceof ProoflineError && e.exitCode !== 0) submitFail(e.message.replace(/\n/g, ' ')); throw e; }
      submitStatus(ctx, [agent, 'ok', id, role, 'DONE', '', '', '']);
      ctx.out(`QA scenario corrected: ${id} ${r.scenario} (QA_PLAN.md ${r.from.slice(0, 12)}... -> ${r.to.slice(0, 12)}...; ledger row qa-correct; the other gates keep their records; record the QA gate again)\n`);
      return 0;
    }
    // A104: stdin is one stream
    let nstdin = 0;
    for (const v of [report, findingsSrc, questionsSrc]) if (v === '-') nstdin++;
    if (nstdin > 1) {
      if (report === '-' && findingsSrc === '-' && questionsSrc !== '-') {
        const all = readStdin();
        const lines = all.split('\n');
        if (!lines.includes('=== FINDINGS ===')) submitFail("only one of --report/--findings may read stdin (-); write one of them to a file under the run's scratch or reports dir, or give ONE stdin document: the report, then a line '=== FINDINGS ===', then the finding rows (severity|path:line|finding|evidence; an answer-only result has the row info|-|answer|<one line>, or use --findings none)");
        let into = 'report'; let rep = ''; let fin = '';
        const body = all.endsWith('\n') ? lines.slice(0, -1) : lines;
        for (const l of body) {
          if (l === '=== FINDINGS ===' && into === 'report') { into = 'findings'; continue; }
          if (into === 'report') rep += `${l}\n`; else fin += `${l}\n`;
        }
        writeFileSync(`${tmp}/report.pre`, latin1Buf(rep)); writeFileSync(`${tmp}/findings.pre`, latin1Buf(fin));
        report = `${tmp}/report.pre`; findingsSrc = `${tmp}/findings.pre`;
      } else {
        submitFail("only one of --report/--findings/--questions may read stdin (-); write the others to a file under the run's scratch or reports dir (e.g. printf '%s\\n' 'info|-|answer|<one line>' > <scratch>/rows, then --findings <scratch>/rows --report -)");
      }
    }
    if (findingsNone) findingsSrc = '';
    if (!['high', 'medium', 'low'].includes(conf)) submitFail('--confidence must be high, medium or low');
    const gaterole = isGateRole(role);
    /** @type {string[]} */ let rows = [];
    if (findingsSrc !== '') {
      let text;
      if (findingsBytes !== null) text = findingsBytes.toString('latin1');
      else if (findingsSrc === '-') text = readStdin();
      else {
        const f = diskPath(ctx, findingsSrc);
        if (!isFileFollow(f)) submitFail(`findings file not found: ${findingsSrc}`);
        text = readFileSync(f, 'latin1');
      }
      const parsed = parseFindingRows(text, role);
      if (parsed.error !== '') submitFail(parsed.error);
      rows = parsed.rows;
    }
    // A483: exhausted mutation slots limit measurement without changing the verdict.
    if (role === 'reviewer' && focus === 'tests' && res !== 'NEEDS_INPUT') {
      const budget = Number(effectiveMutationBudget(ctx, id));
      const used = spentMutationSlots(d);
      if (budget > 0 && used >= budget) {
        if (res === 'BLOCKED' && /\bmutation[ _-]+budget\b/i.test(reason)) submitFail('the mutation budget is spent: submit PASS or FAIL with the completed evidence and an info row not measured: budget; list any criteria left without a claim in scope.diff.not_mutated with the reason budget');
        if (res !== 'BLOCKED' && !rows.some((row) => row.startsWith('info|') && row.split('|')[2]?.trim() === 'not measured: budget')) {
          rows.push(`info|reviews/test-trust/tests/mutants.count|not measured: budget|${used} of ${budget} mutation slots used`);
        }
      }
    }
    // A402: the not-mutated list of a tests review is one blocking row of the control plane's (before the result is derived from the rows)
    if (role === 'reviewer' && focus === 'tests' && res !== 'BLOCKED' && res !== 'NEEDS_INPUT') {
      // review round 2: the words `not mutated` are the control plane's row only; a reviewer row with them could share its waiver group (`waive --group`)
      const taken = rows.find((r) => r.startsWith('blocking|') && /not[ \t_-]*mutated/i.test(r.split('|')[2] ?? ''));
      if (taken !== undefined) submitFail(`a blocking row may not say "not mutated" (the control plane writes that one row from scope.diff.not_mutated): ${taken.slice(0, 120)}`);
      const nm = notMutatedRow(ctx, id, rows);
      if (nm.err !== '') submitFail(`findings.json of the tests review is not valid: ${nm.err}`);
      if (nm.row !== '') rows.push(nm.row);
    }
    // A171: design-sync drift in a knowledge-scope document is information before the knowledge step; A497 (issue 550): not in a document of the plan scope, which the implementer
    // changed and the gates bind: the knowledge step cannot correct it, so the drift blocks here and goes to a fix round
    if (role === 'verifier' && rows.length > 0) {
      const sc = planScope(ctx, runDir(ctx, id));
      rows = rows.map((r) => {
        const c = r.split('|');
        const kp = (c[1] ?? '').replace(/:[^]*$/, '');
        if (sc.ok && authorizedPath(sc.rows, kp)) {
          if (r.startsWith('info|') && DRIFT_TEXT.test(c[2] ?? '')) submitFail(`design-sync drift in ${kp} blocks (A497): the document is in the plan scope, so the knowledge step cannot correct it. Submit the row as blocking|${c[1]}|D-<n>: design-sync drift: <claim>|<search>, with design-sync: FAIL and Verdict: FAIL in VERIFY.md; the fix round corrects the document`);
          return r;
        }
        const known = inKnowledgeScope(ctx, kp);
        if (r.startsWith('info|') && !known && /KNOWLEDGE_DRIFT/i.test(c[2] ?? '')) submitFail(`a KNOWLEDGE_DRIFT row names the document that is wrong, as <doc>:<line>; '${c[1]}' is no knowledge-scope document (A497). Put the code location into the last column`);
        // review round 1 of issue 550: an info row without the prefix is the same drift, so knowledge-done sees it
        if (known && (r.startsWith('blocking|') ? r.includes('design-sync drift') : DRIFT_TEXT.test(c[2] ?? '') && !(c[2] ?? '').startsWith('KNOWLEDGE_DRIFT: '))) return `info|${c[1]}|KNOWLEDGE_DRIFT: ${c[2]}|${c.slice(3).join('|')}`;
        return r;
      });
    }
    const countBlocking = () => rows.filter((r) => r.startsWith('blocking|')).length;
    let blocking = countBlocking();
    let derive = gaterole;
    if (role === 'qa' && (res === 'DONE' || res === 'NEEDS_INPUT')) derive = false;
    if (derive) {
      switch (res) {
        case '': res = blocking > 0 ? 'FAIL' : 'PASS'; break;
        case 'PASS': if (blocking !== 0) submitFail(`--result PASS contradicts ${blocking} blocking finding(s); the result of a gate follows from the findings`); break;
        case 'FAIL': break;
        case 'BLOCKED': break;
        case 'UNSUPPORTED':
          if (blocking !== 0) submitFail('--result UNSUPPORTED cannot carry blocking findings (a check that found a defect is FAIL; its UNSUPPORTED rows still block and are listed)');
          if (reason === '') submitFail('--result UNSUPPORTED needs --reason naming the missing tool or skill');
          break;
        default: submitFail(`--result ${res} is not valid for role ${role} (gate roles: PASS FAIL BLOCKED UNSUPPORTED, or omit it)`);
      }
    }
    if (!['PASS', 'FAIL', 'BLOCKED', 'UNSUPPORTED', 'DONE', 'NEEDS_INPUT'].includes(res)) submitFail(`--result is required (DONE, BLOCKED or NEEDS_INPUT for role ${role})`);
    // A496 (issue 547): unfinished work is no blocker. Checked before anything is written, so a refused submit leaves no report and no record behind
    if (role === 'implementer' && res === 'BLOCKED' && !justificationOk(BLOCKER.exec(reason.trim())?.[2] ?? '')) {
      submitFail('BLOCKED names a blocker you cannot clear yourself: start --reason with "out of scope:" (a path or change the frozen scope lacks), "dependency:" (a package or version), "plan:" (a contradiction, a contract change or a missing decision in the frozen plan) or "environment:" (a tool, service or rule that refuses, with its error), then name it in at least 20 characters. Unfinished work is not a blocker: keep the change and its RED and GREEN records in the tree, never remove them, and continue now. If you cannot continue, stop without a submit: nothing is recorded as done and the next dispatch continues from the tree');
    }
    if (role === 'reviewer') {
      if (focus === '' && art !== '') { const n = normalizeArtifact(ctx, id, art); if ('path' in n) focus = focusFromArtifact(n.path); }
      if (!['plan', 'rules', 'tests', 'data', 'rules+tests', 'contract', 'concurrency', 'performance', 'config', 'migration'].includes(focus)) submitFail('reviewer submissions need --focus plan|rules|tests|data|rules+tests|contract|concurrency|performance|config|migration');
    } else if (focus !== '' && riskFocusRole(focus) === role && res !== 'DONE' && res !== 'NEEDS_INPUT') { /* keep */ } else focus = '';
    const gate = gateOf(ctx, role, focus, id);
    if (art === '') art = defaultArtifact(ctx, role, res, focus);
    if (role === 'explorer' && report === '') {
      if (res === 'BLOCKED') { writeFileSync(`${tmp}/blocked.in`, latin1Buf(`# BLOCKED\n\n${reason === '' ? 'no reason given' : reason}\n`)); report = `${tmp}/blocked.in`; }
      else submitFail('an explorer hands its report over with --report <file> (or --report - on stdin), written in your scratch folder; the script assigns the numbered reports/NNN-explorer.md name (no --artifact)');
    }
    if (report !== '') {
      if (art === '' && role !== 'explorer') submitFail('--report needs --artifact: the run-relative path to write');
      if (report === '-') writeFileSync(`${tmp}/report.in`, latin1Buf(readStdin()));
      else {
        const f = diskPath(ctx, report);
        if (reportBytes === null && !isFileFollow(f) && !isFileFollow(report)) submitFail(`report file not found: ${report}`);
        const real = isFileFollow(f) ? f : report;
        if (role === 'explorer' && agent !== '') {
          const ok = reportNamesAgent(reportFile ? f : report, agent, tmp);
          if (!ok) submitFail(`an explorer's report file name carries its own agent token, so a parallel explorer cannot overwrite it: write it to .agents/runs/${id}/scratch/${agent}-report.md (or pass --report - with the text on stdin); refused: ${report}`);
        }
        writeFileSync(`${tmp}/report.in`, reportBytes ?? readFileSync(real));
      }
      if (statSync(`${tmp}/report.in`).size === 0) submitFail('the report is empty (--report - reads stdin; give the report text on stdin, one stdin source per submit, or --report <file>)');
      checkReportFindings(`${tmp}/report.in`);
      if (derive && res === 'FAIL' && blocking === 0) submitFail('--result FAIL needs at least one blocking finding');
      let rp;
      if (role === 'explorer') { allocExplorer(); rp = alloc.p; }
      else {
        rp = art.startsWith(`.agents/runs/${id}/`) ? art.slice(`.agents/runs/${id}/`.length) : art;
        if (rp.startsWith('./')) rp = rp.slice(2);
        if (rp === '' || notRunRelative(rp)) submitFail(`--artifact must be a run-relative path: ${art}`);
        rp = canonRel(rp);
      }
      if (rp === '' || notRunRelative(rp)) submitFail(`--artifact must be a run-relative path: ${art}`);
      const rk = gaterole && res !== 'DONE' && res !== 'NEEDS_INPUT' ? 'gate' : 'task';
      if (!artifactAllowed(role, rk, focus, rp)) submitFail(`artifact ${rp} is outside the paths ${role}${focus !== '' ? ` (FOCUS ${focus})` : ''} reports in: ${artifactPaths(role, rk, focus)}`);
      // A451 (issue 487): what stood at the path before this submission wrote its report there (null: nothing), to put back when the language check refuses the report
      try { wrote = { rel: rp, prior: isFileFollow(`${d}/${rp}`) ? readFileSync(`${d}/${rp}`) : null }; } catch { wrote = null; }
      try { mkdirSync(path.dirname(`${d}/${rp}`), { recursive: true }); copyFileSync(`${tmp}/report.in`, `${d}/${rp}`); } catch { submitFail(`could not write ${rp}`); }
      art = rp;
    }
    if (art === '') submitFail(`--artifact is required: the run-relative path of your report (allowed: ${artifactPaths(role, 'task', focus)})`);
    let norm;
    const nr = normalizeArtifact(ctx, id, art);
    if ('path' in nr) norm = nr.path;
    else if (nr.code === 2 && res === 'BLOCKED') {
      norm = art.startsWith(`.agents/runs/${id}/`) ? art.slice(`.agents/runs/${id}/`.length) : art;
      if (norm.startsWith('./')) norm = norm.slice(2);
      if (norm === '' || notRunRelative(norm)) submitFail(`--artifact must be a run-relative path: ${art}`);
      norm = canonRel(norm);
      mkdirSync(path.dirname(`${d}/${norm}`), { recursive: true });
      writeFileSync(`${d}/${norm}`, latin1Buf(`# BLOCKED\n\n${reason === '' ? 'no reason given' : reason}\n`));
    } else if (nr.code === 1) submitFail(`--artifact must be a path inside the run directory: ${art}`);
    else submitFail(`artifact not found in the run: ${art} (write the report there first; expected location for your role: ${artifactPaths(role, gaterole ? 'gate' : 'task', focus)})`);
    if (report === '') checkReportFindings(`${d}/${norm}`);
    if (derive && res === 'FAIL' && blocking === 0) submitFail('--result FAIL needs at least one blocking finding');
    let questions = '';
    if (questionsSrc !== '') {
      if (questionsSrc === '-') questions = readStdin();
      else { const f = diskPath(ctx, questionsSrc); if (!isFileFollow(f)) submitFail(`questions file not found: ${questionsSrc}`); questions = readFileSync(f, 'latin1'); }
      writeFileSync(`${tmp}/questions.in`, latin1Buf(questions));
    }
    forgetFiles(ctx);
    // A184: an explorer's DONE report is a claims table
    if (role === 'explorer' && res === 'DONE' && isFileFollow(`${d}/${norm}`)
      && !textLines(readFileSync(`${d}/${norm}`, 'latin1')).some((l) => new RegExp(`^\\|${WSC}*id${WSC}*\\|${WSC}*severity${WSC}*\\|${WSC}*path:line`).test(l))) {
      ctx.err(`NOTE: the explorer report ${norm} has no claims table (| id | severity | path:line | finding | evidence |, evidence-map's format). The lead must not turn it into EVIDENCE.md itself: send the SAME explorer (or the same assignment again) back to redo it as that table, one verified path:symbol per row\n`);
    }
    // A332: an implementer's DONE is accepted only with the worker evidence the IMPLEMENTED handoff will ask for (the same cheap check, TDD exemptions honoured identically), so a lead's
    // free-prose prompt that sent RED/GREEN output to scratch/ or a tdd.json is found in the implementer's own turn, with the command to run, not at the lead's handoff.
    if (role === 'implementer' && res === 'DONE') {
      /** @type {ReturnType<typeof workerEvidenceMissing> | null} */ let w = null;
      try { w = workerEvidenceMissing(ctx, id); } catch (e) { if (!(e instanceof ProoflineError)) throw e; }
      if (w && w.enforced && w.expected === 'implementer' && w.missing !== '') {
        const note = evidenceExemptNotes(w.exempt);
        submitFail(`DONE needs worker evidence first: no valid RED+GREEN record for:${w.missing}. ${workerEvidenceHowTo(id, w.missing.trim().split(' ').join(','))}. Then submit DONE again (a TDD exemption in PLAN.md replaces it for an exempt path)${note === '' ? '' : `; ${note.trim().split('\n').join('; ')}`}`);
      }
      if (measureRequired(ctx, id)) {
        const excused = approvedMeasureTargets(ctx, id);
        const missing = planTestsWithoutDurationOf(ctx, id).filter((name) => !excused.includes(name));
        if (missing.length > 0) {
          const canRecover = gatesEnforced(ctx, d) && greenRecords(ctx, id).length > 0;
          const commands = canRecover ? planVerificationCommands(ctx, id) : [];
          const { titled } = recoverableTestTitles(ctx, commands);
          const owed = missing.filter((name) => name.includes('=') || name.includes(';') || !titled(name));
          if (owed.length > 0) submitFail(`DONE needs recorded GREEN durations for ${owed.map((name) => JSON.stringify(name)).join(', ')}. ${perTestHintText(ctx)}. Run the command that executes those tests and record its durations with agent.sh worker-evidence ${id} GREEN pass, using a plan-listed command or the project test command. If the plan names the wrong test or the test cannot be measured, submit NEEDS_INPUT or BLOCKED for a plan amendment or a measurement exception.`);
        }
      }
    }
    if (role === 'verifier' && res !== 'BLOCKED' && res !== 'NEEDS_INPUT') { const m = verifyDesignSync(ctx, id); if (m !== '') submitFail(m); }
    if (role === 'reviewer' && focus === 'tests' && res !== 'BLOCKED' && res !== 'NEEDS_INPUT') { const m = verifyTestsFindings(ctx, id); if (m !== '') submitFail(`findings.json of the tests review is not valid: ${m}`); }
    // A362 (issue 338 C7): an artifact the agent did not write with this submission (no --report) is a file that already stood there. Bytes identical to the report of an earlier record of
    // ANOTHER gate or focus, or of the same gate and focus on a different tree, are a stale file under a shared name: refused.
    if (gaterole && report === '' && (res === 'PASS' || res === 'FAIL' || res === 'UNSUPPORTED') && artifactAllowed(role, 'gate', focus, norm)) {   // an artifact outside the role's paths keeps record's own refusal
      const m = staleArtifact(ctx, d, hashFile(`${d}/${norm}`), gate, focus);
      if (m !== '') submitFail(`stale: ${norm} ${m}; write the report of this ${gate}${focus === '' ? '' : ` focus ${focus}`} review with --report <file> or --report - (stdin), the script writes the file`);
    }
    // A107: the skill's own validator is run here and its result is the one used
    let notRerun = '';
    if (gaterole && (res === 'PASS' || res === 'FAIL')) {
      const vr = skillValidator(ctx, id, role, focus, norm);
      if (vr.rc !== 0) submitFail(vr.text);
      const gl = `${gate !== '' ? gate : role}:${focus === '' ? '-' : focus}`;
      if (/^(PASS|FAIL) /.test(vr.text)) {
        const vs = vr.text.slice(0, 4);
        const vsn = vs.trim();
        const script = vr.text.slice(vr.text.indexOf(' ') + 1);
        if (vres !== '' && vres !== vsn) submitFail(`validator result mismatch: declared ${vres}, recomputed ${vsn} by ${script} (A107; the declared value is never trusted)`);
        if (res === 'PASS' && vsn === 'FAIL') submitFail(`validator result mismatch: declared PASS (no blocking finding), recomputed FAIL by ${script} (A107); report the failing check as a blocking finding`);
      } else if (vr.text.startsWith('UNRUN ')) {
        if (res === 'PASS') submitFail(`no validator run for ${gl}: ${vr.text.slice('UNRUN '.length)} (A107; a PASS of this focus needs the skill validator's own result)`);
      } else if (vr.text.startsWith('NOSKILL ')) {
        rows.push(`info|${norm}|NOT_VALIDATED: ${gl} skill ${vr.text.slice('NOSKILL '.length)} is not installed, so no validator ran; the result follows from the findings|agent.sh submit (A107)`);
      }
    }
    // cited evidence
    /** @type {string[]} */ let cites = [];
    if (res !== 'UNSUPPORTED') cites.push(...evlist.split('\n').filter((x) => x !== ''));
    const artText = readFileSync(`${d}/${norm}`, 'latin1');
    const rowsText = rows.map((r) => `${r}\n`).join('');
    for (const src of [rowsText, artText]) for (const m of src.matchAll(/[A-Za-z0-9_./-]+@[0-9a-f]{64}/g)) cites.push(m[0]);
    for (const src of [rowsText, artText]) for (const m of src.matchAll(/evidence:[A-Za-z0-9_./-]+/g)) cites.push(m[0].slice('evidence:'.length));
    cites = [...new Set(cites.map((c) => { const at = c.indexOf('@'); return `${at < 0 ? c : c.slice(0, at)} ${at < 0 ? '' : c.slice(at + 1)}`; }))].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    /** @type {string[]} */ const evlines = [];
    for (const c of cites) {
      const sp = c.indexOf(' ');
      const cp = c.slice(0, sp); const cs = c.slice(sp + 1);
      if (cp === '') continue;
      const cn = normalizeArtifact(ctx, id, cp);
      if (!('path' in cn)) submitFail(`cited evidence file not found or outside the run: ${cp} (A107)`);
      const ce = evidenceCiteCheck(ctx, id, role, focus, cn.path, cs);
      if ('err' in ce) submitFail(ce.err);
      evlines.push(ce.ok);
    }
    // A107: a PASS is re-derived
    if (gaterole && res === 'PASS') {
      const rq = role === 'verifier' && verifierReproduces(ctx);
      const rr = reproduceRecheck(ctx, id, role, `${d}/${norm}`, evlines, rq);
      if (rr.problems.length > 0) {
        for (const p of rr.problems) rows.push(`blocking|${norm}|${p}|agent.sh submit re-ran the recorded command (A107)`);
        res = 'FAIL'; blocking = countBlocking();
      } else if (rr.n === 0) notRerun = `${gate !== '' ? gate : role}:${focus === '' ? '-' : focus} no reproduced evidence; this gate is not reproduced proof`;
    }
    // A33: run artifacts are English
    writeFileSync(`${tmp}/rows`, latin1Buf(rows.map((r) => `${r}\n`).join('')));
    const langFiles = [`${d}/${norm}`, `${tmp}/rows`];
    if (questionsSrc !== '') langFiles.push(`${tmp}/questions.in`);
    // A434 (issue 446 AC-1): the report is judged as the snapshot it becomes (the hashed artifact DONE scans), so a path exemption of the report (reviews/visual-proof/, A172) cannot
    // let non-English text into a gate's artifact; the same for the UNSUPPORTED evidence that is snapshotted below
    /** @type {Map<string, string>} */ const langAs = new Map();
    if (!norm.startsWith('reports/snapshots/')) langAs.set(`${d}/${norm}`, `${d}/reports/snapshots/${hashFile(`${d}/${norm}`).slice(0, 12)}-${role}-${norm.replace(/\//g, '_')}`);
    if (res === 'UNSUPPORTED' && evidence !== '') {
      const e = normalizeArtifact(ctx, id, evidence);
      if ('path' in e && !e.path.startsWith('reports/snapshots/') && (new RegExp(`^reports/[0-9]{3}-${role}`).test(e.path) || e.path.startsWith(riskFocusReport(focus)))) {
        langFiles.push(`${d}/${e.path}`);
        langAs.set(`${d}/${e.path}`, `${d}/reports/snapshots/${hashFile(`${d}/${e.path}`).slice(0, 12)}-${role}-${e.path.replace(/\//g, '_')}`);
      }
    }
    const hits = languageScanFiles(ctx, langFiles, `${d}/`, langAs);
    if (hits.length > 0) {
      // A451 (issue 487): a report this submission wrote into the run from --report and then refused does not stay there, where no later write-time check sees it and `handoff DONE`
      // refuses it (the agent keeps its own file); an explorer's allocated name is removed by submitFail
      let undone = '';
      if (wrote !== null && wrote.rel !== alloc.created && hits.some((h) => h.replace(/:[0-9]+$/, '').endsWith(`/${wrote?.rel}`))) {
        try { if (wrote.prior === null) rmSync(`${d}/${wrote.rel}`, { force: true }); else writeFileSync(`${d}/${wrote.rel}`, wrote.prior); undone = `. The refused text was not kept in the run: ${wrote.rel} is ${wrote.prior === null ? 'removed' : 'as it was before this submission'}; fix your own file and submit again`; } catch { /* the DONE check still sees it */ }
      }
      submitFail(`${languageFailText(hits.join(' ').split(`${tmp}/rows`).join('your findings'))}${undone}`);
    }
    // A43: the result cites an immutable copy of the artifact
    const kind = gaterole && res !== 'DONE' && res !== 'NEEDS_INPUT' ? 'gate' : 'task';
    if (!artifactAllowed(role, kind, focus, norm)) submitFail(`artifact ${norm} is outside the paths ${role}${focus !== '' ? ` (FOCUS ${focus})` : ''} reports in: ${artifactPaths(role, kind, focus)}`);
    if (role === 'explorer' && !norm.startsWith('reports/snapshots/') && norm !== alloc.p) submitFail(`${norm} was not assigned to this submission (A113): write your report to scratch/<your token>-report.md and pass it with --report <file>; the script assigns the numbered name`);
    if (!norm.startsWith('reports/snapshots/')) {
      const h = hashFile(`${d}/${norm}`);
      const sn = `reports/snapshots/${h.slice(0, 12)}-${role}-${norm.replace(/\//g, '_')}`;
      try { mkdirSync(`${d}/reports/snapshots`, { recursive: true }); copyFileSync(`${d}/${norm}`, `${d}/${sn}`); } catch { submitFail(`could not snapshot ${norm}`); }
      norm = sn;
    }
    // A102: the evidence of an UNSUPPORTED result is snapshotted the same way
    let ev = '';
    if (res === 'UNSUPPORTED' && evidence !== '') {
      const e = normalizeArtifact(ctx, id, evidence);
      if (!('path' in e)) submitFail(`--evidence must be an existing file inside the run directory: ${evidence}`);
      ev = e.path;
      if (!ev.startsWith('reports/snapshots/')) {
        const eh = hashFile(`${d}/${ev}`);
        const es = `reports/snapshots/${eh.slice(0, 12)}-${role}-${ev.replace(/\//g, '_')}`;
        if (new RegExp(`^reports/[0-9]{3}-${role}`).test(ev) || ev.startsWith(riskFocusReport(focus))) {
          try { copyFileSync(`${d}/${ev}`, `${d}/${es}`); } catch { submitFail(`could not snapshot ${ev}`); }
          ev = es;
        }
      }
    }
    forgetFiles(ctx);
    let raw = `ROLE: ${role}\nTASK: ${id}\n`;
    if (focus !== '') raw += `FOCUS: ${focus}\n`;
    raw += `RESULT: ${res}\nCONFIDENCE: ${conf}\nFINGERPRINT: ${gateFingerprint(ctx)}\nARTIFACT: ${norm} ${hashFile(`${d}/${norm}`)}\n\n`;
    raw += '| id | severity | path:line | finding | evidence |\n|---|---|---|---|---|\n';
    const prefix = findingPrefix(role, resultKind(role, res), gate);
    const offset = gate !== '' && prefix === gate ? otherFocusMaxId(ctx, d, gate, focus) : 0;   // A362: ids of another focus of this gate are never reused
    // A433 (issue 447 AC-3): a blocking row the user already waived on an earlier record of the gate (the same finding key, A414) is printed `waived (waivers/NNN)`, never `blocking`
    // again; `record` reads that severity as blocking, so the gate record and every waiver rule are unchanged (findingWaived still decides on the record)
    const carried = kind === 'gate' ? carriedWaiversForRows(ctx, d, gate, focus, gateFingerprint(ctx), rows) : rows.map(() => '');
    rows.forEach((r, i) => { const c = r.split('|'); raw += `| ${prefix}-${i + 1 + offset} | ${carried[i] === '' ? c[0] : `waived (waivers/${carried[i].slice(0, 3)})`} | ${c[1]} | ${c[2]} | ${c[3]} |\n`; });
    if (evlines.length > 0) raw += `\n${evlines.map((l) => `EVIDENCE: ${l}\n`).join('')}`;
    if (notRerun !== '') raw += `\nNOT_RERUN: ${notRerun}\n`;
    if (res === 'BLOCKED') raw += `\nBLOCKED_REASON: ${oneLine(reason === '' ? `see ${norm}` : reason)}\n`;
    if (res === 'UNSUPPORTED') {
      raw += `\nUNSUPPORTED_REASON: ${oneLine(reason)}\n`;
      if (ev !== '') raw += `UNSUPPORTED_EVIDENCE: ${ev} ${hashFile(`${d}/${ev}`)}\n`;
    }
    if (res === 'NEEDS_INPUT') raw += `\nQUESTIONS:\n${questionsSrc !== '' ? questions : `${reason}\n`}`;
    // record, in process; its messages are those the shell child printed (stderr and stdout are not shown, only a refusal and the risk lines)
    const mark = ctx.chunks.length;
    let rec;
    try {
      // the gate number, the gate record and the hash-chain row are one transaction: the command locks are held for record only (the re-run phase above stays unlocked)
      if (ctx.locks) { takeCommandLocks(/** @type {import('./lock.mjs').LockSet} */ (ctx.locks), ctx, 'record', [id]); forgetFiles(ctx); ctx.forget('changed:'); }
      try { rec = recordText(ctx, id, raw, agent); } finally { ctx.locks?.releaseAll(); }
    } catch (e) {
      const errs = ctx.chunks.slice(mark).filter((c) => c[0] === 'err').map((c) => c[1].toString('latin1')).join('');
      ctx.chunks.length = mark;
      if (e instanceof ProoflineError && e.exitCode !== 0) {
        const text = `${errs}${e.message === '' ? '' : `${e.message}\n`}`;
        submitFail(text.replace(/^record rejected: /gm, '').replace(/\n/g, ' '));
      }
      throw e;
    }
    ctx.chunks.length = mark;
    for (const l of rec.risk) ctx.out(`${l}\n`);
    const final = rec.res;
    // A434 (issue 446 AC-5): a task result of a gate role (qa DONE) records no gate verdict, so it carries no gate label
    const glabel = kind === 'gate' ? gate : '';
    submitStatus(ctx, [agent, 'ok', id, role, final, glabel, rec.raw, '']);
    ctx.out(`submitted: ${id} ${role} ${final}${glabel !== '' ? ` gate=${glabel}` : ''} (${rec.raw === '' ? 'no raw' : rec.raw})\n`);
    if (role === 'implementer' && final === 'DONE') rmSync(`${d}/dispatch/RESUME-implementer.md`, { force: true });   // A496: the unfinished step is finished, whichever way it was dispatched
    // A474 (issue 518): an implementer that stops BLOCKED or NEEDS_INPUT learns which changed scope paths still have no RED (information only; DONE keeps its refusal, A332)
    if (role === 'implementer' && (final === 'BLOCKED' || final === 'NEEDS_INPUT')) ctx.out(evidenceGapNotice(ctx, id));   // never throws a ProoflineError (it gives '' then)
    return 0;
  }

  /** `alloc_explorer_report` (A113): the next free reports/NNN-explorer.md, created with an exclusive create. */
  function allocExplorer() {
    alloc.p = ''; alloc.created = ''; alloc.owner = '';
    try { mkdirSync(`${d}/reports/.owners`, { recursive: true }); } catch { submitFail('cannot create reports/.owners in the run'); }
    if (agent !== '') {
      alloc.owner = `${d}/reports/.owners/${agent.replace(/[^A-Za-z0-9._-]/g, '_')}`;
      try {
        const cur = readFileSync(alloc.owner, 'latin1').replace(/\n$/, '');
        if (cur !== '' && isFileFollow(`${d}/${cur}`)) { alloc.p = cur; return; }
      } catch { /* none */ }
    }
    for (let n = 1; ; n++) {
      if (n > 1000) submitFail('could not allocate a report name under reports/ (is it writable?)');
      let max = 0;
      try { for (const f of readdirSync(`${d}/reports`)) if (/^[0-9]{3}/.test(f)) max = Math.max(max, Number(f.slice(0, 3))); } catch { /* none */ }
      const p = `reports/${String(max + 1).padStart(3, '0')}-explorer.md`;
      try { writeFileSync(`${d}/${p}`, '', { flag: 'wx' }); alloc.p = p; break; } catch { /* taken: try the next */ }
    }
    alloc.created = alloc.p;
    if (alloc.owner !== '') writeFileSync(alloc.owner, latin1Buf(`${alloc.p}\n`));
  }
}

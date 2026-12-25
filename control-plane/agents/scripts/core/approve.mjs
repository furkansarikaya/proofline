// @ts-check
// Stage 3: the approval engine of agent.sh 0.0.42 (request_approval, approve, approve_kinds, approve_pending, approval_consume and what
// they need). Invariant 3: an approval is recorded only by `approve`, only from a user message the prompt hook captured (or typed at a
// terminal), only when that message is newer than the request (and, for a waiver, than the failing gate record), only when its words pass the
// grammar of approvals.mjs, and each captured message grants a kind at most once. Nothing here lets a model produce an approval: a refusal
// keeps its text, and an input whose shell behaviour is a shell error text throws BridgeToShell before anything is written.
import { readMutationSlots } from './testreviewresults.mjs';
import { appendFileSync, mkdirSync, readSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { latin1Buf } from './wirebytes.mjs';
import { isatty } from 'node:tty';
import { now, sleepSync } from './clock.mjs';
import { captureField } from './capture.mjs';
import { ProoflineError, fail, unsupported } from './errors.mjs';
import { contentFingerprint } from './fingerprint.mjs';
import {
  approvalExample, approvalFiles, approvalNorm, closedFiles, approvalPendingPairs, approvalPhrases, approvalSay, approvalSentences, approvalWords, approvalsDirOf, captureFieldOf,
  findApproval, kindSlug, kindWords, latestCapture, latestRequest, otherWaitingRuns, pendingRequest, anyRunWaiting, projectRuns, promptsDir, safeStateFile, seq3, sharedDirOf, sortedNames, textHasApproval, validApprovalKind,
  APPROVAL_FILLERS, HEDGE_WORDS, PLAIN_APPROVAL_KINDS, rationaleLineIn, DESIGN_MD_CANDIDATES,
} from './approvals.mjs';
import { answersOpenQuestion } from './answerforms.mjs';
import { recordSurvivors } from './survivors.mjs';
import { blockingFindingIds, carriedWaiver, findingWaived, gateFocusStatus, gateLatestFile, gateNames, notMutatedFinding, requiredGates, reviewBudgetAboveDefaults, taskPatchFingerprint, testReviewConfigCaps } from './gates.mjs';
import { forecastRows, readTail } from './forecast.mjs';
import { gateFingerprint } from './fingerprint.mjs';
import { sha256, sha256File } from './hash.mjs';
import { ledgerIf } from './lifecycle.mjs';
import { justificationOk } from './lifeutil.mjs';
import { findingRuleId } from './findingrules.mjs';
import { lessonBound, lessonText as candidateText } from './lessons.mjs';
import * as proc from './proc.mjs';
import { Context } from './context.mjs';
import { LockSet, takeCommandLocks } from './lock.mjs';
import { createRequire } from 'node:module';
import { isDir, isFile, skillFile, skillScript, skillsHome } from './paths.mjs';
import { mutantNeed, parseReviewBudget, reviewEstimateLine } from './testreviewbudget.mjs';
import { greenRecords } from './testmeasure.mjs';
import path from 'node:path';
import { WS, fileLines, gateField, ledgerRows, planScope, readBytes, scopePaths, sectionValue, textLines, validTaskId } from './records.mjs';
import { taskDefectFixes } from './plancheck.mjs';
import { requireRun, runDir } from './runs.mjs';
import { pipelineClass, pipelineClassValid, riskGateFocuses, runAutonomy } from './signals.mjs';
import { weightProfile } from './weight.mjs';
import { exceptionLines, exceptionsBaseLines, exceptionsBaseline, exceptionsHash, exceptionsRow } from './testreview.mjs';
import { asciiLower } from './shellglob.mjs';
import { addStanding, standingSaid } from './standing.mjs';
import { standingWaiverKey } from './knownissues.mjs';
import { measureBinding, measureRows, measureWhere } from './standingmeasure.mjs';
import { COVERS_MARK, PLAN_SIBLING_COVER, PLAN_SIBLING_COVER_TR } from './siblingscope.mjs';
import { boundNames, listNames } from './ledger.mjs';
import { deviationCover, planDesignGapRows } from './deviations.mjs';
import { followupCover } from './edgecases.mjs';
import { batchDownloadYes } from './batch.mjs';
import { dependencyNeed, probeWithoutLocks, restoreAsk, restoreBinding, restoreUnsupported } from './deprestore.mjs';


const bs = (/** @type {string} */ s) => Buffer.from(s, 'utf8').toString('latin1');
const TAB = '\t';

/** `require_lead` @param {Context} ctx */
export function requireLead(ctx) { if (ctx.role !== 'lead') fail(`command denied for ${ctx.role} (lead only)`); }

/** `require_open_run ID` @param {Context} ctx @param {string} id */
export function requireOpenRun(ctx, id) {
  const st = sectionValue(ctx, runDir(ctx, id), 'execution', 'state');
  if (st === 'FAILED' || st === 'BLOCKED') fail(`run ${id} is ${st} (terminal); it accepts no further lifecycle commands`);
}

/** Everything a writer changed is read again afterwards. @param {Context} ctx */
export function forgetFiles(ctx) { ctx.forget('file:'); ctx.forget('ledger-bound:'); ctx.forget('patch:'); ctx.forget('fp:'); }

/** `next_num DIR`: the next NNN over the files whose name starts with three digits. @param {string} dir */
export function nextNum(dir) {
  let max = 0;
  let names = [];
  try { names = readdirSync(dir).filter((n) => /^[0-9]{3}/.test(n)); } catch { names = []; }
  for (const n of names) { const v = Number(seq3(n) || '0'); if (v > max) max = v; }
  return String(max + 1).padStart(3, '0');
}

// ---- kinds and targets ---------------------------------------------------------------------------------------------------------------

const KINDS_TEXT = 'plan|destructive|single_step|scope|budget|mutation_budget|tree|commit|push|pr|merge|cleanup|report|batch|commands|rename|known-issue|scale|waive:<FINDING-ID>|rule:<LESSON-ID>|reopen:<ID>|rationale:<PATTERN-ID>';

/** `approval_target ID KIND` @param {Context} ctx @param {string} id @param {string} kind */
export function approvalTarget(ctx, id, kind) {
  if (!validApprovalKind(kind)) fail(`invalid approval kind: ${kind} (want ${KINDS_TEXT})`);
  if (id === '-') {
    if (/^(commit|push|pr|merge|cleanup|report|batch|commands|rename|known-issue|scale)$/.test(kind)) return;
    fail(`approval kind ${kind} needs a run`);
  }
  requireRun(ctx, id);
  const st = sectionValue(ctx, runDir(ctx, id), 'execution', 'state');
  if (kind.startsWith('reopen:')) {
    if (kind.slice(7) !== id) fail(`approval kind ${kind} names another run; the kind for ${id} is reopen:${id}`);
    if (st === 'FAILED' || st === 'BLOCKED') return;
    fail(`approval kind ${kind} is for a FAILED or BLOCKED run; ${id} is ${st}`);
  }
  if (kind === 'mutation_budget') return;
  requireOpenRun(ctx, id);
}

// ---- waivers -------------------------------------------------------------------------------------------------------------------------

/** `id_key` @param {string} s */
function idKey(s) { return s.replace(/[a-z]/g, (c) => c.toUpperCase()).replace(/-0+([0-9])/g, '-$1'); }

/**
 * `waive_target ID FINDING-ID [FINGERPRINT]`: the gate record holding that open blocking finding on the current content; SECRETS and SECURITY
 * findings are refused. @param {Context} ctx @param {string} id @param {string} fid @param {string} [nowFp]
 */
export function waiveTarget(ctx, id, fid, nowFp) {
  const dir = runDir(ctx, id);
  const fp = nowFp ?? gateFingerprint(ctx);
  let rec = '';
  for (const g of requiredGates(ctx, dir)) {
    for (const fc of ['-', ...riskGateFocuses(ctx, dir, g)]) {
      if (gateFocusStatus(ctx, dir, id, g, fc, 'strict', fp) !== 'fail') continue;
      const f = gateLatestFile(ctx, dir, g, fc);
      if (blockingFindingIds(ctx, f).includes(fid)) rec = f;
    }
  }
  if (rec === '') fail(`no open blocking finding ${fid} on the current content of ${id}`);
  const gate = gateField(ctx, rec, 'gate');
  if (gate === 'SECRETS' || gate === 'SECURITY') fail(`${gate} findings are never waivable`);
  return rec;
}

/** `waive_canon ID FINDING-ID`: the finding id in the spelling of the gate record. @param {Context} ctx @param {string} id @param {string} fid */
export function waiveCanon(ctx, id, fid) {
  let rec;
  try { rec = waiveTarget(ctx, id, fid); } catch (e) { if (e instanceof ProoflineError) return fid; throw e; }
  return blockingFindingIds(ctx, rec).find((x) => idKey(x) === idKey(fid)) ?? fid;
}

/** `canon_kind ID KIND` @param {Context} ctx @param {string} id @param {string} kind */
export function canonKind(ctx, id, kind) {
  if (!kind.startsWith('waive:') || id === '-') return kind;
  return `waive:${waiveCanon(ctx, id, kind.slice(6))}`;
}

/** `finding_rule_key RECORD FINDING-ID` @param {Context} ctx @param {string} rec @param {string} fid */
function findingRuleKey(ctx, rec, fid) {
  for (const l of fileLines(ctx, rec)) {
    if (!l.startsWith('finding: ')) continue;
    const p = l.slice('finding: '.length).split('|');
    if (p[0] === fid) return asciiLower(p[3] ?? '').replace(/#[0-9a-f]{3,8}/g, '').replace(/[0-9]+/g, '').replace(/[^a-z]+/g, ' ').replace(/^ /, '').replace(/ $/, '');
  }
  return '';
}

/**
 * `waive_group_ids RECORD FINDING-ID`: FINDING-ID first, then the open blocking findings of the same rule. A408: a surviving mutant of a tests review (a `survivor:` line of the record) groups
 * with exactly the other survivors of that record, and nothing else. @param {Context} ctx @param {string} rec @param {string} fid
 */
export function waiveGroupIds(ctx, rec, fid) {
  const sv = recordSurvivors(ctx, rec).map((s) => s.id);
  if (sv.includes(fid)) return [fid, ...sv.filter((x) => x !== fid)];
  const k = findingRuleKey(ctx, rec, fid);
  const out = [fid];
  // A402 (review round 2): the control plane's not-mutated row is never in a group, in either direction
  const nm = notMutatedFinding(ctx, rec)?.id ?? '';
  if (k === '' || fid === nm) return out;
  for (const x of blockingFindingIds(ctx, rec)) if (x !== fid && x !== nm && !sv.includes(x) && findingRuleKey(ctx, rec, x) === k) out.push(x);
  return out;
}

// ---- what an approval is bound to ----------------------------------------------------------------------------------------------------

/** `hash_file FILE` of a file that must exist: a missing file is a shell redirect error. @param {string} file */
function hashFileOrBridge(file) {
  const t = readBytes(file);
  if (t === null) throw unsupported(`cannot open ${file}`);
  return sha256(t);
}

/** `rationale_line ID`: the justification line of the first DESIGN.md candidate that has it. @param {Context} ctx @param {string} id */
export function rationaleLine(ctx, id) { return rationaleSource(ctx, id).line; }

/** The line of `rationale_line` and the project-relative path of the DESIGN.md that holds it (A361: the surface a standing rationale is bound to). @param {Context} ctx @param {string} id @returns {{ line: string, file: string }} */
export function rationaleSource(ctx, id) {
  for (const c of DESIGN_MD_CANDIDATES) {
    const f = `${ctx.root}/${c}`;
    if (!isFile(f)) continue;
    const t = readBytes(f);
    const line = t === null ? '' : rationaleLineIn(id, t);
    if (line !== '') return { line, file: c };
  }
  return { line: '', file: '' };
}

/**
 * `approval_bound ID KIND`: the value an approval of that kind is bound to. `fp` is the content fingerprint approve_kinds computed once for
 * all the kinds of one reply (never read from the environment).
 * @param {Context} ctx @param {string} id @param {string} kind @param {string} [fp]
 */
export function approvalBound(ctx, id, kind, fp = '') {
  if (/^(commit|push|pr|merge|cleanup)$/.test(kind)) return fp !== '' ? fp : ctx.once('fp:full', () => contentFingerprint(ctx, ''));
  switch (kind) {
    case 'report': return hashFileOrBridge(`${sharedDirOf(ctx, 'friction')}/latest.md`);
    case 'batch': return hashFileOrBridge(`${sharedDirOf(ctx, 'batch')}/SUMMARY.md`);
    case 'commands': return hashFileOrBridge(`${sharedDirOf(ctx, 'commands')}/PROPOSAL.tsv`);
    case 'known-issue': return hashFileOrBridge(`${sharedDirOf(ctx, 'known-issues')}/PROPOSAL.tsv`);
    case 'scale': return hashFileOrBridge(`${sharedDirOf(ctx, 'scale')}/PROPOSAL.tsv`);
    case 'rename': return hashFileOrBridge(`${sharedDirOf(ctx, 'rename')}/PROPOSAL.tsv`);
    case 'plan': case 'destructive': case 'single_step': case 'scope': case 'budget': case 'mutation_budget':
      return hashFileOrBridge(`${runDir(ctx, id)}/PLAN.md`);
    case 'tree': return taskPatchFingerprint(ctx, runDir(ctx, id));
    default:
  }
  if (kind.startsWith('reopen:')) return hashFileOrBridge(`${runDir(ctx, id)}/PLAN.md`);
  if (kind.startsWith('rule:')) {
    const h = lessonBound(ctx, kind.slice(5));
    if (h === null) fail(`lessons: no candidate ${kind.slice(5)}`);
    return h;
  }
  if (kind.startsWith('rationale:')) {
    const t = rationaleLine(ctx, kind.slice(10));
    if (t === '') fail(`DESIGN.md has no non-empty '- ${kind.slice(10)}: <reason>' line under '## Pattern justifications': write the reason first, then ask the user`);
    return sha256(t);
  }
  if (kind.startsWith('waive:')) {
    const fid = kind.slice(6);
    const f = waiveTarget(ctx, id, fid);
    return `${f.slice(f.lastIndexOf('/') + 1)}@${sha256File(f)}#${fid}`;
  }
  return '';
}

// ---- the run's language ------------------------------------------------------------------------------------------------------------

const TR_WORDS = ' ve bir icin bu ile mi degil olarak lutfen yap gerekiyor kadar sonra ama cok var yok ben bunu sunu nasil neden evet hayir onay tamam '.split(' ').filter((w) => w !== '');
const TR_LETTERS = /\xc3[\xa7\xb6\xbc]|\xc4[\x9f\xb1]|\xc5\x9f|\xc3[\x87\x96\x9c]|\xc4[\x9e\xb0]|\xc5\x9e/g;

/** `rl_detect`: `tr` or `en` for a text. @param {string} text a byte string */
export function detectLanguage(text) {
  let a = 0; let b = 0;
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  for (const line of lines) {
    let l = asciiLower(line);
    a += (l.match(TR_LETTERS) ?? []).length;
    l = ` ${l} `.replace(/[^a-z]+/g, ' ');
    for (const t of TR_WORDS) {
      for (let k = l.indexOf(` ${t} `); k >= 0; k = l.indexOf(` ${t} `)) { b++; l = l.slice(0, k + 1) + l.slice(k + t.length + 2); }
    }
  }
  return a >= 2 || b >= 2 ? 'tr' : 'en';
}

/** `wc -w` @param {string} s */
function wordCount(s) { return s.split(/[ \t\n\v\f\r]+/).filter((w) => w !== '').length; }

/** `run_language [ID]`: `tr` or `en`, the language the script's own questions are printed in (A99, A103). @param {Context} ctx @param {string} id */
export function runLanguage(ctx, id) {
  const taskFile = id === '-' || id === '' ? '' : `${runDir(ctx, id)}/TASK.md`;
  const text = taskFile === '' ? null : readBytes(taskFile);
  if (text !== null) {
    let v = '';
    for (const l of textLines(text)) { const m = new RegExp(`^[Ll]anguage:${WS}*([A-Za-z]*)`).exec(l); if (m) { v = asciiLower(m[1]); break; } }
    if (v === 'tr' || v === 'turkish' || v === 'turkce') return 'tr';
    if (v === 'en' || v === 'english') return 'en';
    const q = textLines(text).filter((l) => new RegExp(`^${WS}*>`).test(l));
    if (wordCount(q.join('\n')) >= 3) return detectLanguage(`${q.join('\n')}\n`);
  }
  for (const n of sortedNames(`${promptsDir(ctx)}/history`, /\.txt$/)) {
    const t = readBytes(`${promptsDir(ctx)}/history/${n}`);
    if (t === null || wordCount(t) < 6) continue;
    return detectLanguage(t);
  }
  return 'en';
}

// ---- several approvals in one message (A202 item 31) ---------------------------------------------------------------------------------

const HEDGE = HEDGE_WORDS;

/** The trimmed text of awk's `trim`. @param {string} s */
const trimSp = (s) => s.replace(/^ +| +$/g, '');

/**
 * `approval_multi_scan TEXTFILE RUNID SHA`: one line per segment, tab separated (`S ok "T|KIND ..." SEGMENT`, `S no REASON SEGMENT`), then `M yes|no SHA [quiet]`.
 * @param {Context} ctx @param {string} text the message (a byte string) @param {string} runId @param {string} sha
 */
export function approvalMultiScan(ctx, text, runId, sha) {
  let max = ctx.config().get('approval.max_per_message', '8');
  if (!/^[0-9]+$/.test(max) || max === '') max = '8';
  let maxN = Number(max.length > 6 ? '8' : max);
  if (!(maxN >= 1 && maxN <= 16)) maxN = 8;
  // constant size: the first 8 KB and 64 lines only (what is beyond is never read as an approval)
  const head = text.slice(0, 8192).split('\n').slice(0, 64).join('\n').replace(/[\t\r]/g, ' ');
  /** @type {Array<[string, string]>} */ const seg = [];
  let fence = false;
  const hl = head.split('\n');
  if (hl[hl.length - 1] === '' && head.endsWith('\n')) hl.pop();
  for (const line of hl) {
    const t = trimSp(line);
    if (/^(```|~~~)/.test(t)) { if (!fence) { fence = true; seg.push(['Q', t.slice(0, 40)]); } else fence = false; continue; }
    if (fence) continue;
    if (t.startsWith('>')) { seg.push(['Q', t.slice(0, 40)]); continue; }
    for (const part of line.split(/[,;]/)) {   // A350: `;` separates like `,` and a line
      const s = trimSp(part);
      if (s === '') continue;
      seg.push([s.split(/ +/).filter((w) => w !== '').length > 16 ? 'L' : 'T', s.slice(0, 200)]);
    }
  }
  const no = `M${TAB}no${TAB}${sha}\n`;
  if (seg.length < 1) return no;   // A350: ONE segment may name several open kinds ("approve plan and scope"); a lone segment that approves fewer than two is left to the plain path below
  // A410 (issue 402): other runs wait too. Each segment is then judged on its own: one that names another run is for that run; one that names no run approves only a named kind (a
  // finding id, a rule, a rationale, a reopen) that no other run waits for; a plain kind ("approve scope") or a kind open in several runs is refused with the run names to type
  const others = otherWaitingRuns(ctx, runId);
  const multiRun = others.length > 0;
  const runNames = new Map([runId, ...others.map((o) => o.id)].filter((r) => r !== '' && r !== '-').map((r) => [approvalNorm(r), r]));
  const allRuns = [...runNames.values()].sort();
  const realIds = new Set(projectRuns(ctx).map((r) => approvalNorm(r.id)));
  /** @type {string[]} */ const pg = [];
  const pairs = [...new Set(approvalPendingPairs(ctx, runId).map(([t, k]) => `${t} ${k}`))].sort();
  for (const p of pairs) { const [t, k] = [p.slice(0, p.indexOf(' ')), p.slice(p.indexOf(' ') + 1)]; if (k !== '') pg.push(`${t}|${approvalWords(ctx, t, k)}|${k}`); }
  if (pg.length === 0) return no;
  const first = pg[0];
  const ex = approvalSay(ctx, first.slice(0, first.indexOf('|')), first.slice(first.lastIndexOf('|') + 1));
  const pl = approvalPhrases(ctx).split(',').map(approvalNorm);
  const single = !multiRun && pg.length === 1 && text.length <= 8192 && text.split('\n').length <= 64 && seg.length === 2;
  let ignored = 0;
  let i = 0; let nok = 0; let nnop = 0; let over = 0; let out = ''; let acc = ''; let rj = ''; let veto = false;
  const parse = (/** @type {string} */ p) => { const pt = p.slice(0, p.indexOf('|')); const pr = p.slice(p.indexOf('|') + 1); return { pt, pw: pr.slice(0, pr.indexOf('|')), pk: pr.slice(pr.indexOf('|') + 1) }; };
  // the words of every open kind: a segment may name several of them, each by its own word (never a blanket "approve everything")
  const named = [...new Set(pg.map((p) => parse(p).pw))];
  for (const [ty, s] of seg) {
    if (ty === 'Q') { out += `S${TAB}no${TAB}quoted or pasted text is never an approval${TAB}${s}\n`; continue; }
    i++;
    if (i > maxN) { over++; continue; }
    // A410: a segment that names only other runs, or starts with another run's id and a colon ("GH-46: b"), is for that run: not judged here, not a refusal
    const toks = approvalNorm(`${s}\n`).split(' ');
    const segRuns = new Set(toks.filter((t) => runNames.has(t)).map((t) => runNames.get(t)));
    const prefixRun = realIds.has(toks[0] ?? '') && toks[0] !== approvalNorm(runId) && /^[^ ,;:]+[ ]*:/.test(s);
    // (a hedge or a question there still vetoes the whole reply, as a hedge that names no kind does)
    const hedgedSeg = s.includes('?') || toks.some((w) => w !== '' && HEDGE.includes(` ${w} `));
    if (ty === 'T' && ((segRuns.size > 0 && !segRuns.has(runId)) || prefixRun)) { if (hedgedSeg) veto = true; out += `S${TAB}other${TAB}for another run${TAB}${s}\n`; continue; }
    let hit = '';
    /** @type {Map<string, boolean>} */ const cache = new Map();
    if (ty === 'T') {
      for (const p of pg) {
        const { pt, pw, pk } = parse(p);
        const key = `${pt}|${pw}`;
        let r = cache.get(key);
        if (r === undefined) { r = textHasApproval(ctx, `${s}\n`, pw, pt, named); cache.set(key, r); }
        if (r) hit += ` ${pt}|${pk}`;
      }
    }
    if (multiRun && ty === 'T' && segRuns.size === 0) {
      const also = others.filter((o) => o.words.some((k) => textHasApproval(ctx, `${s}\n`, k, '')));
      let keep = ''; let why = '';
      for (const h of hit.split(' ').filter((x) => x !== '')) {
        const pt = h.slice(0, h.indexOf('|')); const pk = h.slice(h.indexOf('|') + 1);
        if (pt === '-' || (/^(waive|rule|reopen|rationale):/.test(pk) && also.length === 0)) { keep += ` ${h}`; continue; }
        const where = [runId, ...also.map((o) => o.id)].sort();
        why = `several runs wait for an approval (${allRuns.join(' ')}): say which run you approve, for example ${where.map((r) => `"${approvalSay(ctx, pt, pk)} ${r}"`).join(' or ')}`;
      }
      hit = keep;
      if (hit === '' && why !== '') { out += `S${TAB}run${TAB}${why}${TAB}${s}\n`; continue; }
      if (hit === '' && also.length > 0) { if (hedgedSeg) veto = true; out += `S${TAB}other${TAB}for another run${TAB}${s}\n`; continue; }
    }
    if (hit !== '') { nok++; acc += hit; out += `S${TAB}ok${TAB}${hit.slice(1)}${TAB}${s}\n`; continue; }
    if (single && ty === 'T' && !hedgedSeg && (approvalNorm(s) === 'accept deviations'
      || PLAIN_APPROVAL_KINDS.some((kind) => textHasApproval(ctx, `${s}\n`, kind, runId)))) {
      ignored++;
      const reason = answersOpenQuestion(ctx, runId, s) ? 'the open question needs its own separate reply' : 'no matching open request';
      out += `S${TAB}ignored${TAB}${reason}${TAB}${s}\n`;
      continue;
    }
    // A350: the answer to a pending user-only question ("böl", "soru 1: a") beside approvals is neither an approval nor a hedge: it is recorded as the user's answer by the hook's own `answer --captured`
    if (ty === 'T' && !s.includes('?') && answersOpenQuestion(ctx, runId, s)) { out += `S${TAB}ans${TAB}answer to a pending question${TAB}${s}\n`; continue; }
    const n = approvalNorm(`${s}\n`);
    const neg = n.split(' ').some((w) => w !== '' && HEDGE.includes(` ${w} `));
    const low = ` ${n} `;
    const has = pl.some((w) => w !== '' && low.includes(` ${w} `));
    if (!has) nnop++;
    if (ty === 'T' && (neg || s.includes('?'))) {
      let nm = '';
      for (const p of pg) {
        const { pt, pw, pk } = parse(p);
        for (const w of kindWords(pw).split(/[ \t\n]+/).filter((x) => x !== '')) if (low.includes(` ${w} `)) { nm += ` ${pt}|${pk}`; break; }
      }
      if (nm === '') veto = true; else rj += `${nm}\n`;
    }
    let why;
    if (ty === 'L') why = 'too long to be one approval';
    else if (s.includes('?')) why = 'a question is not an approval';
    else if (neg) why = 'negated, conditional or hedged';
    else if (has) why = `not one exact approval of an open request (type e.g. "${ex}")`;
    else why = 'no approval phrase in it';
    out += `S${TAB}no${TAB}${why}${TAB}${s}\n`;
  }
  if (over > 0) out += `S${TAB}no${TAB}more than ${maxN} approvals in one message (limit ${maxN})${TAB}${over} extra segment(s)\n`;
  if (!multiRun && seg.length === 1 && new Set(acc.split(/[ \t\n]+/).filter((x) => x !== '')).size < 2) return no;
  let mode = 'no'; let quiet = '';
  for (const a of acc.split(/[ \t\n]+/).filter((x) => x !== '')) if (`\n${rj}`.includes(` ${a}`) || `\n${rj}`.includes(`\n${a}`)) veto = true;
  if (veto) { /* no */ } else if (nok >= 2 || (nok >= 1 && nnop === 0)) mode = 'yes';
  if (mode === 'yes' && ignored > 0) return `${out}M${TAB}yes${TAB}${sha}${TAB}single\n`;
  if (mode === 'yes' && nok <= 1) {
    for (const p of pg) { const { pt, pw } = parse(p); if (textHasApproval(ctx, text, pw, pt)) { quiet = 'quiet'; break; } }
  }
  return `${out}M${TAB}${mode}${TAB}${sha}${TAB}${quiet}\n`;
}

/** `approval_scan_latest [RUNID]`: the scan of the newest user prompt capture (its text checked against its hash), or null. @param {Context} ctx @param {string} runId */
export function approvalScanLatest(ctx, runId) {
  const cap = latestCapture(ctx, true);
  if (cap === null) return null;
  const buf = readBytes(cap);
  const text = buf === null ? null : captureField(buf, 'text');
  if (text === null) return null;
  const h = sha256(text);
  if (h !== (captureField(buf ?? '', 'sha256') ?? '')) return null;
  // issue 448 (AC-4): the approval lines of a message that also holds reason lines are scanned without them
  return approvalMultiScan(ctx, approvalPart(ctx, text, runId, `${captureField(buf ?? '', 'session') ?? 'unknown'}:${captureField(buf ?? '', 'time') ?? ''}:${h}`).text, runId, h);
}

/** `approval_scan_report SCAN NRECORDED`: the user-facing lines of a multi-approval message. @param {string | null} scan @param {number} nrec */
export function approvalScanReport(scan, nrec) {
  if (scan === null) return '';
  const rows = scan.split('\n').map((line) => line.split(TAB));
  const mode = rows.find((fields) => fields[0] === 'M');
  // A410: a segment refused because several runs wait is always named, with the run names to type (also when nothing else in the message approved)
  if (mode?.[1] !== 'yes' || mode[3] === 'quiet') {
    return rows.filter((f) => f[0] === 'S' && f[1] === 'run').slice(0, 10).map((f) => `runs: not recorded: ${(f[3] ?? '').slice(0, 60)}: ${f[2] ?? ''}\n`).join('');
  }
  if (mode[3] === 'single') {
    return nrec === 0 ? '' : rows
      .filter((f) => f[0] === 'S' && f[1] === 'ignored').map((f) => `ignored approval reply segment: ${f[3]} (${f[2]})\n`).join('');
  }
  let t = 0; let k = 0;
  /** @type {string[]} */ const m = [];
  for (const f of rows) {
    if (f[0] !== 'S' || f[1] === 'ans' || f[1] === 'other') continue;
    t++;
    if (f[1] === 'ok') k++; else m.push(`multi: not recorded: ${(f[3] ?? '').slice(0, 60)}: ${f[2] ?? ''}`);
  }
  return `multi: ${k} of ${t} segments read as approvals, ${nrec} approval record(s) written\n${m.slice(0, 10).map((x) => `${x}\n`).join('')}`;
}

// ---- the reasons shown with a question -------------------------------------------------------------------------------------------------

/** @param {Context} ctx @param {string} rule */
function lessonText(ctx, rule) {
  const t = candidateText(ctx, rule);
  if (t === null) { ctx.err(`lessons: no candidate ${rule}\n`); return ''; }
  return t.replace(/\n+$/, '');
}

/**
 * A424 (issue 428 AC-3, AC-4): the triggers of a `scope` approval that hold for the run's current TASK.md and PLAN.md, each as [English, Turkish bytes]; the reason line of a scope
 * question names exactly these (never a trigger that does not hold). @param {Context} ctx @param {string} id @returns {Array<[string, string]>}
 */
export function scopeTriggers(ctx, id) {
  const dir = runDir(ctx, id);
  /** @type {Array<[string, string]>} */ const out = [];
  const fixes = taskDefectFixes(readBytes(`${dir}/TASK.md`) ?? '');
  if (fixes.length > 0) {
    const names = fixes.map(defectSubject).join(', ');
    out.push([`the task's ## Pre-existing defects lists ${fixes.length} defect(s) with decision: fix that widen the scope: ${names}`, `${bs(`görevin ## Pre-existing defects bölümü kapsamı genişleten ${fixes.length} decision: fix kusuru listeliyor: `)}${names}`]);
  }
  const plan = readBytes(`${dir}/PLAN.md`) ?? '';
  const frozen = !['', 'PENDING'].includes(sectionValue(ctx, dir, 'freeze', 'scope_paths'));   // a refreeze: the first freeze recorded the scope
  if (frozen) {
    const old = sectionValue(ctx, dir, 'freeze', 'scope_paths').split(',');
    const added = scopePaths(planScope(ctx, dir).rows).filter((p) => !old.includes(p));
    if (added.length > 0) out.push([`the amendment adds scope paths: ${added.join(' ')}`, `${bs('değişiklik kapsama yol ekliyor: ')}${added.join(' ')}`]);
  }
  if (frozen && exceptionsHash(plan) !== exceptionsBaseline(ctx, dir)) out.push(['the amendment changes PLAN ## Test exceptions', bs('değişiklik PLAN ## Test exceptions bölümünü değiştiriyor')]);
  else if (exceptionLines(plan).length > 0 && (exceptionsRow(ctx, dir)?.approval ?? '') === '') out.push([`PLAN ## Test exceptions has ${exceptionLines(plan).length} line(s) that clear a finding only with your approval`, bs(`PLAN ## Test exceptions bölümündeki ${exceptionLines(plan).length} satır bir bulguyu yalnızca sizin onayınızla geçirir`)]);
  const above = reviewBudgetAboveDefaults(ctx, plan);
  if (above !== '') out.push([`PLAN ## Test review budget sets a cap above the defaults (${above})`, `${bs('PLAN ## Test review budget varsayılanların üstünde sınır koyuyor (')}${above})`]);
  const packages = restoreApprovalKind(ctx, id) === 'scope' ? restoreAsk(ctx, id) : null;
  if (packages !== null) out.push([packages[0], bs(packages[1])]);
  return out;
}

/** The download joins the supervised plan decision or the autonomous scope decision. @param {Context} ctx @param {string} id */
export function restoreApprovalKind(ctx, id) {
  return runAutonomy(ctx, runDir(ctx, id)) === 'supervised' || batchDownloadYes(ctx, id) ? 'plan' : 'scope';
}

/** What a `decision: fix` defect line names: the text before its first ": " (the A105 form `- <path:symbol>: <what> -- decision: fix`), backticks dropped, at most 80 bytes. @param {string} line */
function defectSubject(line) {
  const t = line.replace(/^[ \t]*[-*][ \t]+/, '').replace(/`/g, '');
  const k = t.indexOf(': ');
  return (k > 0 ? t.slice(0, k) : t.replace(/[ \t]+--[ \t]*decision:.*$/i, '')).trim().slice(0, 80);
}

/** `approval_why KIND BOUND [tr]` @param {Context} ctx @param {string} kind @param {string} bound @param {boolean} turkish @param {string} id @param {bigint | null} mutationTarget */
function approvalWhy(ctx, kind, bound, turkish, id, mutationTarget) {
  if (kind === 'scope' && id !== '-' && id !== '') {
    const t = scopeTriggers(ctx, id).map((x) => x[turkish ? 1 : 0]);
    if (t.length > 0) return t.join('; ');
  }
  if (mutationTarget !== null) return turkish
      ? bs('bu koşunun mutasyon bütçesi tükendi: artış, kalan ölçütleri yeniden incelemek için yalnızca bu koşuda geçerlidir')
      : 'this run has used all its mutation slots. The increase gives the reviewer slots for the remaining criteria in this run';
  if (turkish) {
    switch (kind) {
      case 'plan': return bs('denetimli özerklik: plan yalnızca kullanıcı onayından sonra dondurulur');
      case 'destructive': return bs('plan yıkıcı bir veri değişikliği bildiriyor');
      case 'single_step': return bs('yıkıcı değişiklikte expand/contract adımı yok: okuma ile silme arasında durulacak nokta olmadan tek adımda çalışır');
      case 'scope': return bs('bu PLAN.md için kapsam değişikliği onayınızı gerektirir');
      case 'budget': return bs('düzeltme turları bitti: yeniden dondurma yeni bir düzeltme bütçesi başlatır');
      case 'mutation_budget': return bs('test_trust.mutation_budget planın ## Tests ölçütlerinden az: ölçüt başına bir mutant gerekir; bütçe yalnızca bu koşuda artar');
      case 'tree': return bs('çalışma ağacına bu koşunun hiçbir işçi penceresinin kaydetmediği bir değişiklik girdi: onaylarsanız koşu korunur ama bütün kapılar yeni içerik üzerinde yeniden çalışır');
      case 'commit': case 'push': case 'pr': case 'merge': return bs(`içerik ${bound} için teslim açık onay gerektirir`);
      case 'cleanup': return bs('birleştirmeden sonra koşu kanıtı silinir');
      case 'report': return bs('anonim sürtünme raporu GitHub issue olarak yalnızca onayınızla gönderilir');
      case 'known-issue': return bs('bu bulgu, görevin dokunmadığı bir yerde zaten var ve bir takip görevi var: onayınızla bilinen sorun olur ve görevi durdurmaz; yeni bir bulgu ya da dokunulan yer yine engeller; SECRETS ve SECURITY hiçbir zaman listelenmez');
      case 'rename': return bs('sıradaki görev dosyaları yalnızca sizin onayınızla <ID>-<slug>.md adına taşınır; başlamış ya da raporu yayınlanmış görevlere dokunulmaz');
      case 'scale': return bs('bu makine için önerilen timeouts.scale değeri yalnızca sizin onayınızla .agents/config.yaml dosyasına yazılır; bütün süreler birlikte uzar, hiçbir denetim kapanmaz');
      case 'commands': return bs('boş commands.build|test|lint anahtarları için önerilen komutlar yalnızca sizin onayınızla .agents/config.yaml dosyasına yazılır');
      case 'batch': return bs('gece modu: bu tek özet, listelenen görevlerin plan, teslimat ve mutasyon bütçesi onaylarının ve özetin listelediği kardeş test eklemelerinin yerine geçer; başka hiçbir şeyin yerine geçmez');
      default:
    }
    if (kind.startsWith('reopen:')) return bs('başarısız veya engellenmiş koşu yalnızca kullanıcı onayıyla yeniden açılır; plan değişmez, geçmeyen kapılar yeniden çalışır');
    if (kind.startsWith('rule:')) return bs(`kanıttan çıkan ders proje kuralı olur: ${lessonText(ctx, kind.slice(5))}`);
    if (kind.startsWith('rationale:')) return bs('DESIGN.md gerekçesi yalnızca sizin onayınızla bir desen bulgusunu engelleyici olmaktan çıkarır; ajanın yazdığı gerekçe bulguyu geçirmez');
    return bs('bir FAIL bulgusu yalnızca kullanıcının açık talimatıyla feragat edilir');
  }
  switch (kind) {
    case 'plan': return 'supervised autonomy: the plan freezes only after user approval';
    case 'destructive': return 'the plan declares a destructive data change';
    case 'single_step': return 'the destructive change has no expand/contract steps: it would run as one step, with no point to stop between reading and dropping';
    case 'scope': return 'a change of the plan scope needs your approval of this PLAN.md';
    case 'budget': return 'the fix rounds are exhausted: a refreeze would start a fresh fix budget';
    case 'mutation_budget': return 'test_trust.mutation_budget is below the criteria of PLAN ## Tests (one mutant each is the minimum): the budget is raised for this run only, .agents/config.yaml is not edited';
    case 'tree': return 'a change entered the working tree that no worker window of this run recorded (a failover worker, an editor, another process): you inspect it (agent.sh tree-inspect); accepting it keeps the run, but every gate runs again on the new content; declining leaves the run as it is';
    case 'commit': case 'push': case 'pr': case 'merge': return `delivery of content ${bound} needs explicit approval`;
    case 'cleanup': return 'after the merge the run evidence is deleted';
    case 'report': return 'the anonymous friction report (.agents/local/friction/latest.md) is sent as a GitHub issue only with your approval';
    case 'known-issue': return 'this finding already exists where the task does not touch, and a follow-up task owns it: with your approval it becomes a known issue and stops no task; a new finding or a touched place still blocks; SECRETS and SECURITY are never listed';
    case 'rename': return 'queued task files are renamed to <ID>-<slug>.md only with your approval; a started task or one with a published report is never touched';
    case 'scale': return 'the proposed timeouts.scale for this machine is written into .agents/config.yaml only with your approval; every duration grows together, no check is switched off';
    case 'commands': return 'the proposed commands.build|test|lint are written into .agents/config.yaml only with your approval';
    case 'batch': return 'night mode: this one summary stands in for the plan, delivery and mutation budget approvals of the listed tasks and for the sibling-test amendments it lists, and for nothing else';
    default:
  }
  if (kind.startsWith('reopen:')) return 'a FAILED or BLOCKED run is reopened only with your approval: the plan stays frozen, only gates that did not pass or whose inputs changed run again, and the fix-round allowance restarts';
  if (kind.startsWith('rule:')) return `a lesson from run evidence becomes a project rule: ${lessonText(ctx, kind.slice(5))}`;
  if (kind.startsWith('rationale:')) return 'a DESIGN.md pattern rationale downgrades a design finding from blocking to info only with your approval; a rationale an agent wrote does not pass the finding';
  return 'a FAIL finding is waived only on explicit user instruction';
}

// ---- request-approval ---------------------------------------------------------------------------------------------------------------

/** The destructive steps of the plan's `## Data` table. @param {string} plan @param {boolean} tr */
function destructiveSteps(plan, tr) {
  /** @type {string[]} */ const out = [];
  let inside = false;
  for (const line of textLines(plan)) {
    if (line.startsWith('## ')) { inside = new RegExp(`^## Data${WS}*$`).test(line); continue; }
    if (!inside || !line.startsWith('|')) continue;
    const f = line.split('|');
    if (f.length < 7) continue;
    const t = (/** @type {number} */ i) => (f[i - 1] ?? '').replace(new RegExp(`^${WS}+|${WS}+$`, 'g'), '');
    if (asciiLower(t(6)) !== 'yes') continue;
    out.push(tr ? bs(`   yıkıcı adım ${t(2)} (${t(3)}): ${t(4)}, hedef ${t(5)}; geri alma: ${t(8)}`) : `   destructive step ${t(2)} (${t(3)}): ${t(4)} on ${t(5)}; rollback: ${t(8)}`);
  }
  return out.join('\n');
}

/** The `rows:` line of the plan's `## Data` (the data at risk). @param {string} plan @param {boolean} tr */
function dataRows(plan, tr) {
  let inside = false;
  for (const line of textLines(plan)) {
    if (line.startsWith('## ')) { inside = new RegExp(`^## Data${WS}*$`).test(line); continue; }
    if (inside && new RegExp(`^${WS}*rows:${WS}*[^ \\t\\n\\v\\f\\r]`).test(line)) {
      return `${tr ? bs('   risk altındaki veri: ') : '   data at risk: '}${line.replace(new RegExp(`^${WS}*`), '').slice(5)}`;
    }
  }
  return '';
}

/** Rows of a one-record TSV proposal. @param {string} file @param {(f: string[]) => string | null} fmt */
function tsvRows(file, fmt) {
  const t = readBytes(file);
  if (t === null) return '';
  return textLines(t).map((l) => fmt(l.split(TAB))).filter((x) => x !== null).join('\n');
}

/** `plan_test_acs FILE`: the number of distinct AC ids of PLAN `## Tests`. @param {string} plan */
export function planTestAcs(plan) {
  const seen = new Set();
  let inside = false;
  for (const line of textLines(plan)) {
    if (line.startsWith('## ')) { inside = line.startsWith('## Tests'); continue; }
    if (!inside) continue;
    const up = line.replace(/[a-z]/g, (c) => c.toUpperCase());
    const m = /^[ \t]*[-*][ \t]+AC-[0-9]+:/.exec(up);
    if (m) seen.add(m[0].replace(/^[^A]*/, '').replace(/-0+/, '-'));
  }
  return seen.size;
}

/** The mutation budget a plan needs (A359): the criteria floor, or what its `## Test review budget` states or derives. @param {string} plan */
export function planMutantNeed(plan) { return mutantNeed(plan, planTestAcs(plan)); }

/**
 * The mutation budget a run's plan needs (A364): none in the light profile (no mutation budget approval is asked there; the reviewer is told by instruction, nothing is enforced), else what the plan needs (`planMutantNeed`).
 * @param {Context} ctx @param {string} id
 */
export function mutantNeedFor(ctx, id) {
  const dir = runDir(ctx, id);
  if (weightProfile(ctx, dir).light) return 0;
  return planMutantNeed(readBytes(`${dir}/PLAN.md`) ?? '');
}

/** The cap to ask the user for when the latest review has an open, spent-budget row. @param {Context} ctx @param {string} id */
export function reviewMutantTarget(ctx, id) {
  const dir = runDir(ctx, id);
  const record = gateLatestFile(ctx, dir, 'REVIEW_TESTS', '-');
  const finding = notMutatedFinding(ctx, record);
  if (finding === null || findingWaived(ctx, dir, record, finding.id)) return null;
  const remaining = /^([0-9]+) of [0-9]+ criteria not mutated \((?:time cap and )?mutation budget\):/.exec(finding.text);
  if (remaining === null) return null;
  const current = BigInt(effectiveMutationBudget(ctx, id));
  const used = readMutationSlots(dir);
  if (used === null || used < current) return null;
  const target = current + BigInt(remaining[1]);
  const planNeed = BigInt(mutantNeedFor(ctx, id));
  return target > planNeed ? target : planNeed;
}

/** `mutation_budget ID` @param {Context} ctx @param {string} id */
export function mutationBudget(ctx, id) {
  const g = ctx.config().get('test_trust.mutation_budget', '');
  let b = /^[0-9]+$/.test(g) ? g : '20';
  // A364 (issue 338 C4): the class default, when the class has one, applies unless the project set a lower value itself (a stricter project setting wins: a global value below the default 20)
  const cls = pipelineClass(ctx, runDir(ctx, id));
  const cb = pipelineClassValid(cls) ? ctx.config().get(`pipelines.${cls}.mutation_budget`, '') : '';
  if (/^[0-9]+$/.test(cb) && Number(cb) >= 1) b = /^[0-9]+$/.test(g) && Number(g) >= 1 && Number(g) < 20 && Number(g) < Number(cb) ? g : cb;
  let o = (readBytes(`${runDir(ctx, id)}/mutation_budget`) ?? '').replace(/\n+$/, '');
  if (!/^[0-9]+$/.test(o)) o = '0';
  o = o.replace(/^0+/, '');
  if (o === '') o = '0';
  const raised = new RegExp(`^test_trust\\.mutation_budget ${o} for this run, approval `);
  if (!ledgerRows(ctx, runDir(ctx, id), 'raise-budget').some((r) => raised.test(r.detail))) o = '0';
  return BigInt(o) > BigInt(b) ? o : b;
}

const requireSkill = createRequire(import.meta.url);

/** The running counter's cap. Approval checks use mutationBudget before applying the criteria floor. @param {Context} ctx @param {string} id */
export function effectiveMutationBudget(ctx, id) {
  const home = skillsHome(ctx);
  if (!isFile(skillFile(home, 'test-trust', 'gate.mjs'))) return mutationBudget(ctx, id);
  const { effectiveThresholds } = requireSkill(skillScript(home, 'test-trust', 'gate.mjs'));
  return String(effectiveThresholds(ctx.configFile, runDir(ctx, id)).mutation_budget);
}

/**
 * The rows a plan approval shows besides the plan (A364, issue 338 C4; informational, no new approval kind): the forecast of finished runs of the same class and the test review budget
 * (rounds, minutes, mutants) the plan states or the config defaults give, with a note where a value is above the default (that part still needs the user's `scope` or `mutation_budget`
 * approval, as A359 says).
 * @param {Context} ctx @param {string} id @param {string} plan
 */
function planApprovalRows(ctx, id, plan) {
  const dir = runDir(ctx, id);
  const cls = pipelineClass(ctx, dir);
  const hist = readTail(`${ctx.sharedMain()}/.agents/local/metrics/records.jsonl`);
  let out = pipelineClassValid(cls) ? forecastRows(hist, cls) : '';
  const [dr, dm] = testReviewConfigCaps(ctx);
  const dmut = Number(mutationBudget(ctx, id));
  const b = parseReviewBudget(plan);
  const light = weightProfile(ctx, dir).light;
  // A402: the expected minutes of the claim mutants, stated before the tests review starts (no line without `## Tests` criteria or in the light profile)
  const est = light ? '' : reviewEstimateLine(plan, recordedTestDurations(ctx, id), b.minutes ?? dm);
  const estLine = est === '' ? '' : `\n${est}`;
  if (!b.present) return `${out}   test review budget: rounds ${dr}, minutes ${dm}, mutants ${light ? 'none (light profile)' : dmut} (config defaults; the plan states none)${estLine}`;
  const fmt = (/** @type {string} */ name, /** @type {number} */ v, /** @type {number} */ d, /** @type {string} */ over) => (v === d ? `${name} ${v}` : v > d ? `${name} ${v} (default ${d}, needs your ${over} approval)` : `${name} ${v} (default ${d})`);
  const need = light ? 0 : mutantNeed(plan, planTestAcs(plan));
  out += `   test review budget: ${fmt('rounds', b.rounds ?? dr, dr, 'scope')}, ${fmt('minutes', b.minutes ?? dm, dm, 'scope')}, ${need === 0 ? 'mutants none (light profile)' : fmt('mutants', need, dmut, 'mutation_budget')}${estLine}`;
  return out;
}

/**
 * The recorded per-test durations the estimate reads (A402): the `test_durations` of the GREEN records of every run of the project, the run itself last so its own numbers win; lower-case
 * test name -> milliseconds. Advisory input only (the estimate never blocks), so a record of another run counts as it stands. @param {Context} ctx @param {string} id
 */
function recordedTestDurations(ctx, id) {
  /** @type {Map<string, number>} */ const out = new Map();
  const runs = path.dirname(runDir(ctx, id));
  let names = [];
  try { names = readdirSync(runs).filter((n) => validTaskId(n) && n !== id).sort(); } catch { names = []; }
  for (const r of [...names, id]) for (const g of greenRecords(ctx, r)) for (const d of g.durations) out.set(asciiLower(d.name.trim()), d.ms);
  return out;
}

/**
 * A414 (issues 409 AC-1, 410 AC-2): no second approval request for a finding the user already decided: one an earlier waiver of the same gate and stable key carries (a reworded
 * re-run finding), or one the user accepted as a known deviation (the lead runs `agent.sh waive`, no request). A finding without an open record is left to the usual checks.
 * @param {Context} ctx @param {string} id @param {string} fid
 */
function waiveAlreadyDecided(ctx, id, fid) {
  let rec;
  try { rec = waiveTarget(ctx, id, fid); } catch (e) { if (e instanceof ProoflineError) return; throw e; }
  const dir = runDir(ctx, id);
  const carried = carriedWaiver(ctx, dir, rec, fid, boundNames(ctx, dir, 'waivers', 'waive$', listNames(`${dir}/waivers`, /^[0-9]{3}-.*\.yaml$/)));
  if (carried !== '') fail(`${fid} is already waived: the user's earlier waiver waivers/${carried} covers the same finding (same gate, file line and place; the wording or id changed); no new approval is asked`);
  const dev = deviationCover(ctx, dir, rec, fid);
  if (dev !== null) fail(`${fid} rests on a deviation the user accepted in ${dev.answer} (${dev.question}): record it without a new approval: agent.sh waive ${id} ${fid}`);
  const fu = followupCover(ctx, dir, rec, fid);
  if (fu !== null) fail(`${fid} is a follow-up note the user accepted in ${fu.answer} (${fu.question}): record it without a new approval: agent.sh waive ${id} ${fid}`);
}

/** `request_approval ID KIND` @param {Context} ctx @param {string} id0 @param {string} kind0 */
export function requestApproval(ctx, id0, kind0) { return requestApprovals(ctx, id0, [kind0]); }

/**
 * `request_approval ID KIND...`: one question turn for several kinds (A424, issue 428 AC-1): every kind is checked before the first request is written, each gets its own request file
 * (bound as for one kind: a plan and a scope request are both bound to the PLAN.md hash, so a changed plan makes both stale), and the questions end with ONE line naming every open
 * phrase. One kind prints exactly what it printed before. @param {Context} ctx @param {string} id @param {string[]} kinds0
 */
export function requestApprovals(ctx, id, kinds0, unlockProbe = false) {
  requireLead(ctx);
  if (kinds0.length === 0) fail(`invalid approval kind:  (want ${KINDS_TEXT})`);
  for (const k of kinds0) approvalTarget(ctx, id, k);
  const kinds = [...new Set(kinds0.map((k) => canonKind(ctx, id, k)))];
  for (const kind of kinds) if (kind.startsWith('waive:') && id !== '-') waiveAlreadyDecided(ctx, id, kind.slice(6));
  for (const kind of kinds) approvalBound(ctx, id, kind);   // a kind that cannot be bound refuses before the first request is written
  if (id !== '-' && kinds.some((k) => k === 'plan' || k === 'scope')) {
    if (unlockProbe && kinds.includes(restoreApprovalKind(ctx, id))) {
      probeWithoutLocks(ctx, id, 'request-approval', [id, ...kinds]);
      for (const kind of kinds) {
        approvalTarget(ctx, id, kind);
        approvalBound(ctx, id, kind);
      }
    } else dependencyNeed(ctx, id);
  }
  const tr = runLanguage(ctx, id) === 'tr';
  // issue 448 (AC-2): an earlier request a record made unanswerable is closed first, so the list of open requests below never names it
  let out = closeInapplicable(ctx, id);
  let first = '';
  // A410 (issue 402): while other runs wait, the reply must name this run, so every phrase shown here carries the run id
  const waitRuns = id === '-' ? [] : otherWaitingRuns(ctx, id).map((o) => o.id);
  const runSfx = waitRuns.length > 0 ? ` ${id}` : '';
  kinds.forEach((kind, i) => {
    const q = requestOne(ctx, id, kind, i + 1, tr, runSfx);
    out += i === 0 ? q : q.replace(/^QUESTIONS:\n/, '');   // (a closing line of closeInapplicable stands above the first)
    if (i === 0) first = `${kindWords(kind).split(' ')[0]}${runSfx}`;
  });
  // A202 item 31: several open requests are answered by one message, one exact phrase per comma or line
  const says = [...new Set(approvalPendingPairs(ctx, id).map(([t, k]) => `${t} ${k}`))].sort()
    .map((p) => `${approvalSay(ctx, p.slice(0, p.indexOf(' ')), p.slice(p.indexOf(' ') + 1))}${p.startsWith('- ') ? '' : runSfx}`);
  const sy = [...new Set(says)].slice(0, 8).join(',').replace(/,/g, ', ');
  if (sy.includes(',')) out += `   several open requests: one message answers them, one phrase per comma or line: ${sy}\n`;
  if (waitRuns.length > 0) out += `   several runs wait for an approval (${[id, ...waitRuns].sort().join(' ')}): name the run in your reply, for example "approve ${first}"; a reply that names no run approves nothing of a plain kind\n`;
  ctx.out(out);
  return 0;
}

/** One request of `requestApprovals`: its file, its ledger row and its numbered question (with the `QUESTIONS:` header). @param {Context} ctx @param {string} id @param {string} kind @param {number} qn @param {boolean} tr @param {string} runSfx */
function requestOne(ctx, id, kind, qn, tr, runSfx) {
  const ad = approvalsDirOf(ctx, id);
  mkdirSync(ad, { recursive: true });
  const bound = approvalBound(ctx, id, kind);
  // issue 420 (AC-6): a new batch request supersedes an earlier one the user has not answered (an approved one is not open, so a running batch is never touched); the record comes first, so its
  // number is below the new request's and it closes only the earlier one
  const target = kind === 'mutation_budget' ? reviewMutantTarget(ctx, id) : null;
  if (kind === 'batch' || kind === 'mutation_budget') {
    const open = pendingRequest(ctx, id, kind);
    if (open !== null && (kind === 'batch' || gateField(ctx, open, 'mutation_target') !== (target?.toString() ?? ''))) {
      closeRequest(ctx, id, kind, open, { closed: 'superseded', superseded_by: bound.slice(0, 12) });
    }
  }
  // A495: the packages and the package sources the question names; the sealed row is what the freeze compares
  const restore = id !== '-' && (kind === 'plan' || kind === 'scope') && kind === restoreApprovalKind(ctx, id) ? restoreBinding(ctx, id) : '';
  const n = nextNum(ad);
  const { epoch } = now();
  writeFileSync(`${ad}/${n}-request-${kindSlug(kind)}.yaml`, latin1Buf(`kind: "${kind}"\nbound: "${bound}"\nrequested_at: ${epoch}\n${target === null ? '' : `mutation_target: "${target}"\n`}${restore === '' ? '' : `${restore.replace(/(\w+)=(\w+) ?/g, '$1: "$2"\n')}`}`));
  forgetFiles(ctx);
  // A403: a plan request states that its approval also covers an amendment that only adds existing test files to ## Sibling tests; the sealed row carries the mark the refreeze reads
  ledgerIf(ctx, id, 'approval-request', '-', '-', `${kind} bound=${bound}${kind === 'plan' && id !== '-' ? ` ${COVERS_MARK}` : ''}${target === null ? '' : ` request=${n} mutation_target=${target}`}${restore === '' ? '' : ` request=${n} ${restore}`}`);
  const plan = id === '-' ? null : readBytes(`${runDir(ctx, id)}/PLAN.md`);
  let steps = '';
  let rows = '';
  if (kind === 'destructive') { steps = plan === null ? '' : destructiveSteps(plan, tr); rows = plan === null ? '' : dataRows(plan, tr); }
  if (kind === 'commands') rows = tsvRows(`${sharedDirOf(ctx, 'commands')}/PROPOSAL.tsv`, (f) => (f[0].startsWith('#') ? null : `   commands.${f[0]}: ${f[1] ?? ''}`));
  if (kind === 'known-issue') rows = tsvRows(`${sharedDirOf(ctx, 'known-issues')}/PROPOSAL.tsv`, (f) => `   known issue: ${f[0]} ${f[1] ?? ''}: ${f[2] ?? ''} (follow-up task ${f[3] ?? ''})`);
  if (kind === 'scale') rows = tsvRows(`${sharedDirOf(ctx, 'scale')}/PROPOSAL.tsv`, (f) => `   timeouts.${f[0]}: ${f[1] ?? ''}`);
  if (kind === 'rename') rows = tsvRows(`${sharedDirOf(ctx, 'rename')}/PROPOSAL.tsv`, (f) => `   rename: ${f[0]} -> ${f[1] ?? ''}`);
  if (kind.startsWith('rationale:')) rows = `   rationale line of DESIGN.md: ${rationaleLine(ctx, kind.slice(10))}\n   to keep this rationale for this project (not asked again in other tasks, batches or runs while this exact line stays; a changed line is asked again), add the word standing: "approve rationale ${kind.slice(10)} standing"; without it the approval is for this run only; revoke later with "revoke ${kind.slice(10)}"`;
  if (kind.startsWith('waive:') && id !== '-') {
    let wr = '';
    try { wr = waiveTarget(ctx, id, kind.slice(6)); } catch (e) { if (!(e instanceof ProoflineError)) throw e; }
    if (wr !== '') {
      const wg = waiveGroupIds(ctx, wr, kind.slice(6));
      const carry = wg.filter((f) => standingWaiverKey(ctx, id, wr, f) !== null);
      if (carry.length > 0) rows = `   ${carry.length} of ${wg.length > 1 ? 'these' : 'this'} finding(s) already existed on the unchanged base: to keep the waiver for this project (exactly that rule, file and content; not asked again in other tasks, batches or runs; a changed file or finding is asked again), add the word standing: "approve ${kind.slice(6)} standing"; without it the waiver is for this run only; revoke later with "revoke <rule>"`;
      // A380 (C3): a failed measured visual item can be kept per page or per page kind, at the worst value approved
      const ms = measureRows(ctx, id, wr, wg);
      // the rows shown here are bound to the request: `waive` keeps rows only when the rows it rebuilds have this digest (a report rewritten in between keeps nothing)
      if (ms.length > 0) appendFileSync(`${ad}/${n}-request-${kindSlug(kind)}.yaml`, latin1Buf(`measure_keep: "${measureBinding(ms)}"\n`));
      if (ms.length > 0) {
        rows += `${rows === '' ? '' : '\n'}   measured item(s) of the visual report: to keep this waiver for this project, add the word standing: "approve ${kind.slice(6)} standing"; it is then kept only for:`;
        for (const k of ms) rows += `\n     ${k.rule} ${k.threshold} on ${measureWhere(k.surface)} at a value no worse than ${k.value}`;
        rows += '\n   a worse value, another threshold, another check or a page outside those paths is asked again; without the word the waiver is for this run only; revoke later with "revoke <check>"';
      }
      // A402: one waiver of the not-mutated row accepts the whole list, and nothing else
      const nmf = notMutatedFinding(ctx, wr);
      if (nmf !== null && wg.includes(nmf.id)) rows += `${rows === '' ? '' : '\n'}   this one approval accepts the criteria the review left without a claim mutant: ${nmf.text}; they are recorded as not mutated, accepted by the user, and the run goes on with the same cap. It does not cover a surviving mutant, a claim killed only by an error, or any SECRETS or SECURITY finding`;
      // A408: the surviving mutants of a tests review: each one listed, and the one approval covers exactly them
      const sv = recordSurvivors(ctx, wr);
      if (sv.some((x) => x.id === kind.slice(6))) {
        rows += `${rows === '' ? '' : '\n'}   this one approval accepts the ${wg.length} surviving mutant(s) of ${wr.slice(wr.lastIndexOf('/') + 1)} in writing, and nothing else:${sv.map((x) => `\n     ${x.id}: ${x.text}`).join('')}\n   it does not cover another finding of that record, a criterion left without a claim mutant, or any SECRETS or SECURITY finding; the lead records it with: agent.sh waive ${id} ${kind.slice(6)} --group --reason TEXT`;
      } else if (wg.length > 1) rows +=`${rows === '' ? '' : '\n'}   this one decision covers ${wg.length} findings of the same rule in ${wr.slice(wr.lastIndexOf('/') + 1)}: ${wg.slice(0, 3).join(' ')} ... (detail: that gate record and the report); the lead records it with: agent.sh waive ${id} ${kind.slice(6)} --group --reason TEXT`.replace(' ... (detail', '... (detail');
    }
  }
  if (kind === 'scope' && plan !== null) rows = scopeExceptionRows(ctx, id, plan);
  if (kind === 'scope' && plan !== null && rows === '' && exceptionLines(plan).length > 0 && exceptionsRow(ctx, runDir(ctx, id))?.approval === '') rows = unapprovedExceptionRows(plan);
  if (kind === 'plan' && id !== '-' && plan !== null) rows = planApprovalRows(ctx, id, plan);
  if (kind === 'plan' && restore !== '') {
    const ask = restoreAsk(ctx, id);
    if (ask !== null) rows += `${rows === '' ? '' : '\n'}   ${tr ? bs(ask[1]) : ask[0]}`;
  }
  if (kind === 'plan' && id !== '-') { const un = restoreUnsupported(ctx, id); if (un !== '') rows += `${rows === '' ? '' : '\n'}   ${un}`; }
  if (kind === 'plan' && id !== '-') rows = `${rows === '' ? '' : `${rows}\n`}${tr ? bs(PLAN_SIBLING_COVER_TR) : PLAN_SIBLING_COVER}`;
  if (kind === 'mutation_budget') {
    const planNeed = planMutantNeed(plan ?? '');
    rows = `   mutation budget: ${mutationBudget(ctx, id)}, PLAN ## Tests criteria: ${planTestAcs(plan ?? '')}, needed by the plan (criteria, ## Test review budget): ${planNeed}`;
    if (target !== null) rows += `\n   requested cap (plan and remaining claims): ${target}`;
  }
  let out = '';
  if (kind === 'batch') out += `QUESTIONS:\n${qn}. Approve the night batch shown above (batch ${bound.slice(0, 12)})?\n`;
  else if (tr) out += bs(`QUESTIONS:\n${qn}. ${id} için ${kind} onaylansın mı?\n`);
  else out += `QUESTIONS:\n${qn}. Approve ${kind} for ${id}?\n`;
  if (steps !== '') out += `${steps}\n`;
  if (rows !== '') out += `${rows}\n`;
  const first = `${kindWords(kind).split(' ')[0]}${runSfx}`;
  if (tr) {
    out += bs(`   seçenekler: approve | reject (onay için "approve ${first}" yazın, vazgeçmek için "reject")\n   kabul edilen onay sözcükleri: ${bytesBack(approvalPhrases(ctx))} (tür sözcüğüyle birlikte, örn. "approve ${first}"; bunlardan başka yalnızca şu sözcükler: ${APPROVAL_FILLERS}); ya da yanıtın tamamı tek bir tam cümle: ${bytesBack(approvalExample(kind))}; başka herhangi bir sözcük yanıtı belirsiz yapar: onay sayılmaz ve soru yeniden sorulur\n   önerilen: yok (karar kullanıcıya ait)\n   neden: ${bytesBack(approvalWhy(ctx, kind, bound, true, id, target))}\n`);
  } else {
    out += `   options: approve | reject\n   accepted answers: ${approvalPhrases(ctx)} (with the kind word, for example "approve ${first}"; besides those only the words: ${bs(APPROVAL_FILLERS)}); or the whole reply as one full sentence: ${approvalExample(kind)}; any other word makes the reply ambiguous: it is not an approval and the question is asked again\n   recommended: none (the user decides)\n   why: ${approvalWhy(ctx, kind, bound, false, id, target)}\n`;
  }
  // A417 (issue 410 AC-6): the design lines the plan cannot meet inside its scope (the architect's and the designer's DESIGN GAP rows) are asked with the plan, as one deviations question
  if (kind === 'plan' && id !== '-') { const gr = planDesignGapRows(ctx, id); if (gr !== '') out += `${gr}\n`; }
  return out;
}

/**
 * Issue 420: close an open request without approving it: `NNN-closed-<slug>.yaml` names the request, how it was closed and the fields given (quoted YAML strings; `reply` as a quote block).
 * It holds no `answered_by` and no `consumed`, so nothing reads it as an approval. @param {Context} ctx @param {string} id @param {string} kind @param {string} req the request file
 * @param {Record<string, string>} fields @returns {string} the record's name
 */
function closeRequest(ctx, id, kind, req, fields) {
  const ad = approvalsDirOf(ctx, id);
  const name = `${nextNum(ad)}-closed-${kindSlug(kind)}.yaml`;
  let body = `kind: "${kind}"\nrequest: "${req.slice(req.lastIndexOf('/') + 1)}"\nbound: "${gateField(ctx, req, 'bound')}"\n`;
  for (const [k, v] of Object.entries(fields)) if (k !== 'reply') body += `${k}: "${v}"\n`;
  body += `closed_at: ${now().epoch}\n`;
  if (fields.reply !== undefined) { const qb = quoteBlock(fields.reply); body += `reply: |\n${qb}${qb.endsWith('\n') ? '' : '\n'}`; }
  writeFileSync(`${ad}/${name}`, latin1Buf(body));
  forgetFiles(ctx);
  return name;
}

/**
 * Issue 420 (AC-5): the user's reply "reject" to the open batch request closes it, with a record that names the reply; it approves nothing and only the user's captured message can do it (the
 * capture the approvals read, newer than the request, its hash intact). The reply is exactly "reject batch" (alone, or as one segment of a reply split on commas, semicolons and lines), or
 * exactly "reject" while the batch request is the only open request. Returns the line for the lead and approve.log, or ''. @param {Context} ctx @param {string} run the run approve-pending checks
 * @param {boolean} [dry] decide only, write nothing (a non-empty return: it would close; approve-pending then takes the lock and decides again there, issue 448)
 */
export function closeRejectedBatch(ctx, run, dry = false) {
  const req = pendingRequest(ctx, '-', 'batch');
  if (req === null) return '';
  const cap = latestCapture(ctx, true);
  if (cap === null) return '';
  const buf = readBytes(cap) ?? '';
  const text = captureField(buf, 'text');
  const time = captureField(buf, 'time') ?? '';
  if (text === null || !/^[0-9]+$/.test(time) || sha256(text) !== (captureField(buf, 'sha256') ?? '')) return '';
  const at = gateField(ctx, req, 'requested_at');
  if (!(BigInt(time) > BigInt(/^[0-9]+$/.test(at) ? at : '0'))) return '';
  const norm = (/** @type {string} */ s) => asciiLower(s).replace(/[ \t\v\f\r]+/g, ' ').trim().replace(/[.!]+$/, '').trim();
  const segs = text.split(/[,;\n]/).map(norm).filter((s) => s !== '');
  // a bare "reject" is read as the batch's only while nothing else waits: no other request here and no open request of any run of the project (a reply meant for another run's request)
  const only = approvalPendingPairs(ctx, run).every(([t, k]) => t === '-' && k === 'batch') && !anyRunWaiting(ctx);
  if (!(segs.includes('reject batch') || (segs.length === 1 && segs[0] === 'reject' && only))) return '';
  if (dry) return 'would close';
  const session = captureField(buf, 'session') ?? 'unknown';
  const name = closeRequest(ctx, '-', 'batch', req, { closed: 'rejected', closed_by: 'user', source: 'prompt_capture', capture_id: `${session}:${time}:${sha256(text)}`, capture_time: time, reply: text });
  return `closed: ${req.slice(req.lastIndexOf('/') + 1)} (batch ${gateField(ctx, req, 'bound').slice(0, 12)}) rejected by the user's reply (${name}); nothing is approved and no later question asks for it; a new batch is planned with agent.sh batch-plan`;
}

/**
 * Issue 448 (AC-2): the record that makes an open request of the run unanswerable, or null. Only a record closes a request, never the state of the moment (a finding that is not open
 * on the current content while a fix round edits it may come back): (1) RUN.yaml `execution.state` FAILED or BLOCKED for a kind `approve` refuses on a terminal run (all but
 * `reopen:` and `mutation_budget`, approvalTarget); (2) for `waive:<ID>`, a waiver of that finding on the gate record the request is bound to (`waivers/NNN-<ID>.yaml`), or the newest
 * gate record of the same gate and focus that is newer than that record (higher `seq`) and does not hold the finding as blocking. A newer record that holds the finding again (a later
 * fix round reopened it) closes nothing. @param {Context} ctx @param {string} runId @param {string} kind @param {string} req the request file
 * @returns {{ record: string, why: string } | null}
 */
export function requestClosedBy(ctx, runId, kind, req) {
  const dir = runDir(ctx, runId);
  const st = sectionValue(ctx, dir, 'execution', 'state');
  if ((st === 'FAILED' || st === 'BLOCKED') && !kind.startsWith('reopen:') && kind !== 'mutation_budget') return { record: `RUN.yaml execution.state=${st}`, why: `run ${runId} is ${st} (terminal)` };
  if (!kind.startsWith('waive:')) return null;
  const m = /^([0-9]{3}-[A-Za-z0-9_.-]+\.yaml)@[0-9a-f]+#(.+)$/.exec(gateField(ctx, req, 'bound'));
  if (m === null || !isFile(`${dir}/gates/${m[1]}`)) return null;
  const fid = m[2];
  const r1 = `${dir}/gates/${m[1]}`;
  // only a waiver the control plane wrote (ledger-bound, on the same bytes of the record) closes: a hand-written file counts for nothing here either (Core invariant 3)
  const r1sha = sha256File(r1);
  for (const n of boundNames(ctx, dir, 'waivers', 'waive$', listNames(`${dir}/waivers`, /^[0-9]{3}-.*\.yaml$/))) {
    const w = `${dir}/waivers/${n}`;
    if (gateField(ctx, w, 'gate_record') === m[1] && gateField(ctx, w, 'gate_record_sha256') === r1sha && gateField(ctx, w, 'finding') === fid) return { record: `waivers/${n}`, why: `${fid} is already waived` };
  }
  const gate = gateField(ctx, r1, 'gate'); const focus = gateField(ctx, r1, 'focus'); const seq = Number(gateField(ctx, r1, 'seq'));
  if (!/^[0-9]+$/.test(gateField(ctx, r1, 'seq'))) return null;
  let newest = ''; let newestSeq = seq;
  for (const n of gateNames(ctx, dir)) {
    const f = `${dir}/gates/${n}`;
    const s = gateField(ctx, f, 'seq');
    if (gateField(ctx, f, 'gate') !== gate || gateField(ctx, f, 'focus') !== focus || !/^[0-9]+$/.test(s) || Number(s) <= newestSeq) continue;
    newest = n; newestSeq = Number(s);
  }
  if (newest === '' || blockingFindingIds(ctx, `${dir}/gates/${newest}`).includes(fid)) return null;
  return { record: `gates/${newest}`, why: `${fid} is not an open finding of the newer ${gate} record` };
}

/**
 * Issue 448 (AC-2): close every open request of the run that a record made unanswerable (`requestClosedBy`), with a closing record that names that record; it is then neither tried
 * with the user's later messages nor listed by request-approval. Returns one line per closed request. Writes into approvals/: the caller holds the run's locks (request-approval;
 * approve-pending through inChild); `dry` decides only and writes nothing. @param {Context} ctx @param {string} runId @param {boolean} [dry]
 */
export function closeInapplicable(ctx, runId, dry = false) {
  if (runId === '' || runId === '-' || !validTaskId(runId) || !isDir(runDir(ctx, runId))) return '';
  let out = '';
  for (const [t, k] of approvalPendingPairs(ctx, runId)) {
    if (t !== runId) continue;
    const req = pendingRequest(ctx, t, k);
    if (req === null) continue;
    const by = requestClosedBy(ctx, t, k, req);
    if (by === null) continue;
    if (dry) return 'would close';
    const name = closeRequest(ctx, t, k, req, { closed: 'inapplicable', closed_by: 'control-plane', because: by.record, why: by.why });
    out += `closed: ${req.slice(req.lastIndexOf('/') + 1)} (${t} ${k}) no longer applies: ${by.why} (${by.record}); ${name} records it, it is not tried or asked again\n`;
  }
  return out;
}

const EXC_SHOW_LINE = 1000; const EXC_SHOW_LINES = 50;
/**
 * A line shown in a request (A284): every character that is not a plain visible one is written escaped, so no difference between two lines can be invisible: control and format
 * characters, line and paragraph separators and EVERY space-like character except the plain space (U+00A0, U+2003 ...) as \u{..}; when the bytes are not valid UTF-8 each byte
 * from 0x80 up is written \xNN (never the replacement character, which would show two different lines alike). @param {string} line a byte string
 */
export function shown(line) {
  const raw = Buffer.from(line, 'latin1');
  let text; let utf8 = true;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { text = line; utf8 = false; }
  // characters with no visible glyph, and the backslash (written \\ so a literal "\u{a0}" cannot pass for a real U+00A0)
  const NOGLYPH = /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;
  const BAD = utf8 ? /[\\\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu : /[\\\x80-\xff\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;
  const esc = (/** @type {string} */ c) => (c === ' ' ? c : c === '\\' ? '\\\\' : (!utf8 && c.charCodeAt(0) >= 0x80 ? `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}` : `\\u{${c.codePointAt(0)?.toString(16)}}`));
  const sep = /[ \t](?:--|\u2014)[ \t]([^]*)$/.exec(text);
  const hollow = sep !== null && sep[1].replace(NOGLYPH, '') === '';
  // A285: a space at the start or the end of a line is invisible in a listing, so it is written \u{20} (two lines that differ only there must not look alike)
  const out = text.replace(BAD, esc).replace(/^ +| +$/g, (m) => '\\u{20}'.repeat(m.length));
  return bs(out + (hollow ? ' [reason has no visible text]' : ''));
}

/**
 * The rows of a `scope` request about PLAN `## Test exceptions` (A284): what the amendment removes or changes against the frozen baseline, what it adds, and for a removed
 * section an explicit line. A line over the bound is refused (the request would not show it in full); the baseline text is display only (the ledger hash decides).
 * @param {Context} ctx @param {string} id @param {string} plan
 */
export function scopeExceptionRows(ctx, id, plan) {
  const now_ = exceptionLines(plan);
  if (now_.length > EXC_SHOW_LINES || now_.some((x) => x.length > EXC_SHOW_LINE)) fail(`PLAN ## Test exceptions has more than ${EXC_SHOW_LINES} lines or a line longer than ${EXC_SHOW_LINE} characters: the request could not show it in full, so none is made; shorten the section`);
  const base = exceptionsBaseLines(ctx, runDir(ctx, id));
  const list = (/** @type {string[]} */ l) => l.map((x) => `     ${shown(x)}`).join('\n');
  if (base === null) return now_.length === 0 ? '' : `   PLAN ## Test exceptions (the frozen baseline text is not available, so the whole section is shown; a change of it after the freeze needs this approval):\n${list(now_)}`;
  const removed = base.filter((x) => !now_.includes(x)); const added = now_.filter((x) => !base.includes(x));
  if (removed.length === 0 && added.length === 0) return exceptionsHash(plan) === exceptionsBaseline(ctx, runDir(ctx, id)) ? '' : `   PLAN ## Test exceptions changes (order or duplicate count changed; a change of this section after the freeze needs this approval): the whole new section:\n${list(now_)}`;
  if (now_.length === 0) return `   PLAN ## Test exceptions: section removed (was):\n${list(base)}`;
  let out = '   PLAN ## Test exceptions changes (a change of this section after the freeze needs this approval):';
  if (removed.length > 0) out += `\n   removed or changed (frozen baseline):\n${list(removed)}`;
  if (added.length > 0) out += `\n   added or new text:\n${list(added)}`;
  return out;
}

/**
 * The rows of a `scope` request for a plan whose `## Test exceptions` the freeze recorded without the user's approval (A285): the approval also covers these lines (it is bound to the
 * hash of the whole PLAN.md), and only then do they clear a finding. @param {string} plan
 */
function unapprovedExceptionRows(plan) {
  const now_ = exceptionLines(plan);
  if (now_.length > EXC_SHOW_LINES || now_.some((x) => x.length > EXC_SHOW_LINE)) fail(`PLAN ## Test exceptions has more than ${EXC_SHOW_LINES} lines or a line longer than ${EXC_SHOW_LINE} characters: the request could not show it in full, so none is made; shorten the section`);
  return `   PLAN ## Test exceptions (frozen without your approval; they clear no finding until you approve them, and this approval covers exactly these lines):\n${now_.map((x) => `     ${shown(x)}`).join('\n')}`;
}

/** A byte string that is already UTF-8 bytes, taken back to text so that bs() can convert the whole template once. @param {string} s */
function bytesBack(s) { return Buffer.from(s, 'latin1').toString('utf8'); }

// ---- approve -------------------------------------------------------------------------------------------------------------------------

/**
 * @typedef {object} ApproveState
 * @property {string} [multiSha] the capture hash of a prompt that held several approvals
 * @property {string} [multiOk] " TARGET|KIND ..." the segments of it that approve
 * @property {string} [fp] the content fingerprint computed once for a reply with several kinds
 * @property {boolean} tty
 */

/** `quote_block` of `head -n 20`: every line prefixed with `> ` (an empty line `>`). @param {string} text */
function quoteBlock(text) {
  const lines = text.split('\n');
  const endsNl = text.endsWith('\n');
  if (endsNl) lines.pop();
  const first = lines.slice(0, 20);
  const body = first.map((l) => `  ${l === '' ? '>' : `> ${l}`}`).join('\n');
  // `head` and `sed` keep a missing final newline missing (head cutting lines ends the last kept line with one)
  const cut = lines.length > 20;
  return first.length === 0 ? '' : body + (cut || endsNl ? '\n' : '');
}

/**
 * `IFS= read -r line` from the terminal: one line, a blocking read. Node puts descriptor 0 in non-blocking mode as soon as `process.stdin` is
 * touched on a terminal (the entry hands it to the context), so a read can answer EAGAIN while the user is still typing: it waits 25 ms and
 * asks again, never spinning, and gives up (as end of input) after ten minutes. End of input or any other error ends the line.
 */
function readLineFromTty() {
  const buf = Buffer.alloc(1);
  const chunks = [];
  let waited = 0;
  for (;;) {
    let n = 0;
    try { n = readSync(0, buf, 0, 1, null); } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === 'EAGAIN' && waited < 600000) { sleepSync(25); waited += 25; continue; }
      break;
    }
    if (n === 0 || buf[0] === 10) break;
    chunks.push(buf[0]);
  }
  return Buffer.from(chunks).toString('latin1');
}

/**
 * `approve ID KIND`: records ONE approval from the user's newest captured message (or the line typed at a terminal).
 * @param {Context} ctx @param {string} id @param {string} kind0 @param {ApproveState} st
 */
export function approveOne(ctx, id, kind0, st) {
  requireLead(ctx);
  approvalTarget(ctx, id, kind0);
  const kind = canonKind(ctx, id, kind0);
  const req = latestRequest(ctx, id, kind);
  if (req === null) fail(`no approval request for ${kind}: run 'agent.sh request-approval ${id} ${kind}' and relay it to the user first`);
  if (!safeStateFile(ctx, req)) fail(`approval request ${req.slice(req.lastIndexOf('/') + 1)} is not a regular single-link file on a symlink-free path`);
  const reqn = seq3(req, true);
  const slug = kindSlug(kind);
  const ad = approvalsDirOf(ctx, id);
  for (const f of approvalFiles(ctx, id, kind)) {
    if (!(Number(seq3(f) || '0') < Number(seq3(reqn) || '0'))) fail(`request ${req.slice(req.lastIndexOf('/') + 1)} is already approved; request again for a new approval`);
  }
  // issue 420: a request the user rejected, or a newer request superseded, is closed: it is never approved afterwards (a new request is asked)
  for (const f of closedFiles(ctx, id, kind)) {
    if (!(Number(seq3(f) || '0') < Number(seq3(reqn) || '0'))) fail(`request ${req.slice(req.lastIndexOf('/') + 1)} is closed (${gateField(ctx, f, 'closed') || 'closed'}, ${f.slice(f.lastIndexOf('/') + 1)}); request again for a new approval`);
  }
  const bound = approvalBound(ctx, id, kind, st.fp ?? '');
  if (bound !== gateField(ctx, req, 'bound')) fail('the content changed since the approval request; request again');
  const target = kind === 'mutation_budget' ? gateField(ctx, req, 'mutation_target') : '';
  if (kind === 'mutation_budget') {
    const sealed = ledgerRows(ctx, runDir(ctx, id), 'approval-request')
      .filter((row) => row.detail.startsWith('mutation_budget bound=')).at(-1)?.detail ?? '';
    const hasTarget = fileLines(ctx, req).some((line) => line.startsWith('mutation_target:'));
    if ((hasTarget || sealed.includes(' mutation_target=')) &&
        (!/^[0-9]+$/.test(target) || sealed !== `mutation_budget bound=${bound} request=${reqn} mutation_target=${target}`)) {
      fail(`the mutation target differs from the sealed approval request; ask again with 'agent.sh request-approval ${id} mutation_budget'`);
    }
  }
  const dlv = gateField(ctx, req, 'delivery');
  let words = dlv === '' ? kind : 'delivery';
  const jt = gateField(ctx, req, 'joint');
  if (jt !== '') words = jt;
  let text; let src; let session; let time;
  if (st.tty) {
    ctx.err(`Approve ${kind} for ${id}? Type an approval phrase (${approvalPhrases(ctx)}; for example "approve ${kindWords(kind).split(' ')[0]}"): `);
    ctx.flush();
    text = readLineFromTty();
    src = 'tty'; session = 'tty'; time = String(now().epoch);
  } else {
    const cap = latestCapture(ctx);
    if (cap === null) fail('approval refused: no interactive terminal and no user prompt capture in .agents/local/prompts/');
    const buf = readBytes(cap) ?? '';
    time = captureField(buf, 'time') ?? '';
    session = captureField(buf, 'session') ?? 'unknown';
    const t = captureField(buf, 'text');
    if (t === null) fail('approval refused: capture has no text');
    text = t;
    if (sha256(text) !== (captureField(buf, 'sha256') ?? '')) fail('approval refused: capture sha256 does not match its text');
    const requested = gateField(ctx, req, 'requested_at');
    if (BigInt(time) <= BigInt(/^[0-9]+$/.test(requested) ? requested : '0')) {
      fail(`approval refused (stale capture): reply time ${time} must be strictly later than request time ${requested}; the user must type the phrase again after the request`);
    }
    if (kind.startsWith('waive:')) {
      const rec = bound.slice(0, bound.indexOf('@'));
      let ge = gateField(ctx, `${runDir(ctx, id)}/gates/${rec}`, 'epoch');
      if (!/^[0-9]+$/.test(ge)) ge = String(now().epoch);
      if (!(BigInt(time) > BigInt(ge))) fail(`approval refused: the latest user prompt is older than the failing gate record ${rec}`);
    }
    src = 'prompt_capture';
  }
  const csha = sha256(text);
  // A106: single-use is per capture event (session + time + hash), never per text: the same words answer a later request.
  const cid = `${session}:${time}:${csha}`;
  const multi = st.multiSha === csha && ` ${st.multiOk ?? ''} `.includes(` ${id}|${kind} `);
  // A410: while other runs wait, the whole reply approves here only when it names this run; else only the segment scan (approvalMultiScan) decides
  // issue 448 (AC-4): a message with reason lines is judged by its approval lines only (approvalPart), never by a reason; a terminal line is judged as typed
  const judged = src === 'prompt_capture' ? approvalPart(ctx, text, id, cid).text : text;
  const whole = textHasApproval(ctx, judged, words, id) && (id === '-' || otherWaitingRuns(ctx, id).length === 0 || ` ${approvalNorm(`${judged}\n`)} `.includes(` ${approvalNorm(id)} `));
  if (!whole && !multi) {
    fail(`approval refused: the user's words contain no approval phrase for ${words} (an explicit approval phrase from approval.phrases and the kind word '${kindWords(words)}', and no other word; the question stays pending)`);
  }
  if (src === 'prompt_capture') {
    const re = new RegExp(`^capture_id: "${cid}"`);
    for (const f of approvalFiles(ctx, id, kind)) if (fileLines(ctx, f).some((l) => re.test(l))) fail(`approval refused: this user prompt already granted a ${kind} approval (single-use)`);
  }
  const n = nextNum(ad);
  const file = `${ad}/${n}-${slug}.yaml`;
  const { epoch } = now();
  let body = `kind: "${kind}"\nbound: "${bound}"\nsource: "${src}"\nsession: "${session}"\ncapture_sha256: "${csha}"\ncapture_id: "${cid}"\ncapture_time: ${time}\nrequest: "${req.slice(req.lastIndexOf('/') + 1)}"\nanswered_by: "user"\napproved_at: ${epoch}\nconsumed: "false"\n`;
  // A361: the user keeps this approval for the project only by saying so: the word `standing` (kalici) in the segment that names the rationale or the finding of a message that was captured
  const named = approvalNorm(`${kindWords(kind).split(' ').pop() ?? ''}\n`);
  const standing = src === 'prompt_capture' && /^(rationale|waive):/.test(kind) && standingSaid(ctx, text, named);
  if (standing) body += 'standing: "true"\n';
  if (dlv !== '') body += `delivery: "${dlv}"\n`;
  const ref = gateField(ctx, req, 'ref');
  if (ref !== '') body += `ref: "${ref}"\n`;
  if (target !== '') body += `mutation_target: "${target}"\n`;
  // A171: the user's reply, verbatim, as a quote block (the language check exempts it; the first 20 lines)
  body += `reply: |\n${quoteBlock(text)}`;
  if (ctx.cancelled()) fail('approval refused: the prompt hook stopped waiting for this step (its time budget ended)');
  writeFileSync(file, latin1Buf(body));
  forgetFiles(ctx);
  const tok = id === '-' ? '' : `approvals/${n}-${slug}.yaml@${sha256File(file)} `;
  ledgerIf(ctx, id, 'approval', '-', '-', `${tok}${kind} source=${src} answered_by=user bound=${bound}`);
  ctx.out(`approval recorded: ${id} ${kind} (${src})\n`);
  // A361 (issue 338 C3): a rationale the user approved from their own message AND asked to keep (`standing`) is kept for the project, bound to the exact DESIGN.md line (rule, document, sha256 of the line)
  if (standing && kind.startsWith('rationale:') && id !== '-') {
    const rid = kind.slice(10);
    const rs = rationaleSource(ctx, rid);
    if (rs.file !== '' && sha256(rs.line) === bound && addStanding(ctx, { scope: 'rationale', rule: rid, surface: rs.file, fp: bound, message: cid, origin: `${id} ${n}-${slug}.yaml`, named })) {
      ctx.out(`standing rationale recorded: ${rid} on ${rs.file} (kept for this project while that exact line stays; revoke: agent.sh standing revoke ${rid})\n`);
    }
  }
}

/** Is stdin and stdout a terminal (the interactive path of `approve`)? @param {Context} ctx */
export function isTerminal(ctx) { return ctx.io.isProcess === true && isatty(0) && isatty(1); }

/**
 * `approve_kinds ID KIND...`: the user's one reply answers several open requests. A kind that is refused changes nothing and does not stop
 * the next. @param {Context} ctx @param {string} id @param {string[]} kinds
 */
export function approveKinds(ctx, id, kinds) {
  /** @type {ApproveState} */ const st = { tty: isTerminal(ctx) };
  if (!st.tty) {
    const scan = approvalScanLatest(ctx, id);
    if (scan !== null && scan.includes(`M${TAB}yes${TAB}`)) {
      const lines = scan.split('\n').map((l) => l.split(TAB));
      st.multiSha = lines.find((f) => f[0] === 'M')?.[2] ?? '';
      st.multiOk = lines.filter((f) => f[0] === 'S' && f[1] === 'ok').map((f) => `${f[2] ?? ''} `).join('');
    }
  }
  if (kinds.length === 1) { approveOne(ctx, id, kinds[0], st); return 0; }
  requireLead(ctx);
  // everything that can hand the command to the shell code is decided before the first record is written
  for (const k of kinds) {
    if (!validApprovalKind(k) || (id === '-' ? false : !isDir(runDir(ctx, id)))) continue;
    try { approvalBound(ctx, id, canonKind(ctx, id, k), ''); } catch (e) { if (!(e instanceof ProoflineError)) throw e; }
  }
  if (kinds.some((k) => /^(commit|push|pr|merge|cleanup)$/.test(k))) st.fp = ctx.once('fp:full', () => contentFingerprint(ctx, ''));
  let ok = false;
  for (const k of kinds) {
    try { approveOne(ctx, id, k, st); ok = true; } catch (e) {
      if (e instanceof ProoflineError) { ctx.err(`${e.message}\n`); continue; }
      throw e;
    }
  }
  if (!ok) fail(`no approval was recorded: none of the open requests (${kinds.join(' ')}) is answered by the user's latest message`);
  return 0;
}

// ---- consume -------------------------------------------------------------------------------------------------------------------------

/** `consume_approval ID FILE` @param {Context} ctx @param {string} id @param {string} file */
export function consumeApproval(ctx, id, file) {
  const text = readBytes(file) ?? '';
  const lines = text === '' ? [] : text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const out = lines.map((l) => (l.startsWith('consumed:') ? 'consumed: "true"' : l));
  writeFileSync(`${file}.tmp`, latin1Buf(`${out.map((l) => `${l}\n`).join('')}consumed_at: ${now().epoch}\n`));
  renameSync(`${file}.tmp`, file);
  forgetFiles(ctx);
  ledgerIf(ctx, id, 'approval-consumed', '-', '-', `${file.slice(file.lastIndexOf('/') + 1)} ${gateField(ctx, file, 'kind')}`);
}

/** `approval_consume ID KIND [FINGERPRINT [REF...]]` @param {Context} ctx @param {string[]} args */
export function approvalConsume(ctx, args) {
  const [id, kind0, fp = '', ...refs] = args;
  requireLead(ctx);
  approvalTarget(ctx, id, kind0);
  const bound = fp !== '' ? fp : approvalBound(ctx, id, kind0);
  const f = findApproval(ctx, id, kind0, bound);
  if (f === null) fail(`no unconsumed ${kind0} approval bound to ${bound} for ${id}`);
  // A169: an approval that names a ref (a delivery's push, a CI-fix push) covers a push to that ref and to nothing else
  const ref = gateField(ctx, f, 'ref');
  if (ref !== '') {
    if (refs.length === 0) fail(`the ${kind0} approval is for ${ref}; the refs of this push were not given, so it cannot be used`);
    for (const r of refs) if (r !== ref) fail(`the ${kind0} approval is for ${ref}, not for a push to ${r}`);
  }
  consumeApproval(ctx, id, f);
  ctx.out(`approval consumed: ${id} ${kind0} ${f.slice(f.lastIndexOf('/') + 1)}\n`);
  return 0;
}

/**
 * One `agent.sh approve TARGET KIND...` the way approve-pending ran it: its own context and locks, stdin not a terminal, stdout and stderr
 * merged. `busy` (issue 448 AC-1): the locks could not be taken in the lock wait, so nothing was read or written and the step may be tried again.
 * @param {Context} parent @param {string} target @param {string[]} kinds @param {NodeJS.ProcessEnv} [env] the environment of the step (its lock wait) @returns {{ rc: number, output: string, busy: boolean }}
 */
export function approveInChild(parent, target, kinds, env = parent.env) {
  return inChild(parent, 'approve', [target, ...kinds], (child) => approveKinds(child, target, kinds), env);
}

/**
 * One command step with its own context and locks (the way a separate process ran it), stdout and stderr merged. `busy`: the lock wait ended before the locks were taken (the error
 * of `LockSet.acquire`), so the step did nothing and can be tried again. @param {Context} parent @param {string} command the command whose locks are taken @param {string[]} args
 * @param {(child: Context) => number} body @param {NodeJS.ProcessEnv} [env] the environment of the step (default: the parent's) @returns {{ rc: number, output: string, busy: boolean }}
 */
export function inChild(parent, command, args, body, env = parent.env) {
  /** @type {Buffer[]} */ const sink = [];
  const io = { env, cwd: parent.cwd, stdout: { write: (/** @type {Buffer} */ b) => sink.push(b) }, stderr: { write: (/** @type {Buffer} */ b) => sink.push(b) }, scriptPath: parent.scriptPath, isProcess: false, promptCapture: /** @type {{ promptCapture?: unknown }} */ (parent.io).promptCapture, cancel: /** @type {{ cancel?: Int32Array }} */ (parent.io).cancel };
  const child = new Context(io, parent.scriptPath);
  const locks = new LockSet(child);
  let rc = 0; let busy = false; let locked = false;
  try {
    child.fpMode = 'refresh';
    takeCommandLocks(locks, child, command, args);
    locked = true;
    rc = body(child);
    child.flush();
  } catch (e) {
    if (e instanceof ProoflineError) {
      child.flush(); sink.push(Buffer.from(`${e.message}\n`, 'latin1')); rc = e.exitCode;
      busy = !locked && e.message.startsWith('lock timeout after ');
    } else throw e;
  } finally {
    locks.releaseAll();
  }
  return { rc, output: Buffer.concat(sink).toString('latin1'), busy };
}


/**
 * `approval_wait_o REQFILE KIND ID`: the `next` line of a pending approval request. A newer user prompt that is no approval leaves the request
 * pending and the lead asks again (A108); a newer prompt that approves but was not recorded (the hook was cut off) is only reported: the lead asks the user again (A210, #187).
 * @param {Context} ctx @param {string} req @param {string} kind @param {string} id @param {(m: string) => void} o
 */
export function approvalWaitO(ctx, req, kind, id, o) {
  /** The newest capture when it is newer than the request: its text and whether it approves. */
  const newest = () => {
    const cap = latestCapture(ctx, true);
    if (cap === null) return null;
    const buf = readBytes(cap) ?? '';
    const t = captureField(buf, 'time');
    const asked = gateField(ctx, req, 'requested_at');
    if (t === null || !/^[0-9]+$/.test(t) || !/^[0-9]+$/.test(asked) || !(BigInt(t) > BigInt(asked))) return null;
    const tx = captureField(buf, 'text') ?? '';
    return { approves: textHasApproval(ctx, approvalPart(ctx, tx, id, `${captureField(buf, 'session') ?? 'unknown'}:${t}:${sha256(tx)}`).text, kind, id) };
  };
  const n = newest();
  if (n !== null && !n.approves) {
    o(`the user's last reply is not an explicit approval (an answer that is ambiguous or a refusal never approves): relay the question again verbatim with its accepted answers: agent.sh request-approval ${id} ${kind} (relay verbatim), then wait for the reply and: agent.sh next ${id}`);
    return;
  }
  if (n !== null) {
    // the newest capture approves this request but no approval exists: the prompt hook was cut off or could not take the lock. `next` records nothing
    // from a file (A210, #187: only the prompt hook records an approval, from the message it is handling): the lead asks the user again.
    o(`the user's last reply looks like an approval of ${kind} but none is recorded (the prompt hook did not finish it): ask the user to send the approval again (the runtime records it from their reply; the lead never runs approve), then: agent.sh next ${id}`);
    return;
  }
  o(`wait for the user's answer (the runtime records it from their reply; the lead never runs approve), then: agent.sh next ${id}`);
}

// ---- a reasoned waive message (A424, issue 421 AC-1 to AC-3) -------------------------------------------------------------------------

const WAIVE_LINE = /^waive[ \t]+([A-Za-z][A-Za-z0-9_]*-[0-9]+(?:[ \t]*,[ \t]*[A-Za-z][A-Za-z0-9_]*-[0-9]+)*)(?:[ \t]+for[ \t]+([A-Za-z0-9][A-Za-z0-9._-]*))?[ \t]*:[ \t]*(.*?)[ \t\r]*$/i;

/**
 * The parts of a message (A424; issue 448 AC-4): its waive lines and every other line that is not blank and not filler words only (APPROVAL_FILLERS) (`rest`, as written). A waive
 * line starts at column 0 with "waive", one or more finding ids, optionally `for <RUN>`, a colon and the reason (`waive QA-1: <reason>`, `waive QA-4, QA-5 for GH-52: <reason>`); an
 * indented, quoted or fenced line is no waive line. Whether the waive lines count is approvalPart's decision (a pasted report or a sentence around them makes the message no waiver).
 * Null for a message over 8 KB or 64 lines (never read as a waiver). Nothing is judged here. @param {string} text a byte string
 * @returns {{ waives: Array<{ fid: string, reason: string, run: string }>, rest: string[] } | null}
 */
export function splitWaiveMessage(text) {
  /** @type {Array<{ fid: string, reason: string, run: string }>} */ const waives = [];
  /** @type {string[]} */ const rest = [];
  const fillers = new Set(bs(APPROVAL_FILLERS).split(/,[ ]*/));
  const lines = text.split('\n');
  if (text.length > 8192 || lines.length > 64) return null;
  for (const line of lines) {
    if (/^[ \t\r]*$/.test(line)) continue;
    const m = WAIVE_LINE.exec(line);
    if (m) { for (const fid of m[1].split(',').map((x) => x.trim())) waives.push({ fid, reason: m[3], run: m[2] ?? '' }); continue; }
    const words = asciiLower(line).replace(/[.!,;]+/g, ' ').split(/[ \t\r]+/).filter((w) => w !== '');
    if (words.length > 0 && words.every((w) => fillers.has(w))) continue;
    rest.push(line);
  }
  return { waives, rest };
}

/**
 * The open requests of the run a message may approve, and those THIS message already approved there (each target is approved in its own step, so a request the same message answered a
 * moment ago still counts): [target, words, kind]. The no-run scope (`-`: commit, push ...) is not among them: a message with reason lines approves only requests of its run.
 * @param {Context} ctx @param {string} runId a run with a folder @param {string} captureId
 * @returns {Array<[string, string, string]>}
 */
function approvableBy(ctx, runId, captureId) {
  /** @type {Map<string, [string, string, string]>} */ const out = new Map();
  for (const [t, k] of approvalPendingPairs(ctx, runId)) if (t === runId) out.set(`${t} ${k}`, [t, approvalWords(ctx, t, k), k]);
  const ad = approvalsDirOf(ctx, runId);
  for (const n of sortedNames(ad, /^[0-9]{3}-(?!request-|closed-).*\.yaml$/)) {
    const f = `${ad}/${n}`;
    const k = gateField(ctx, f, 'kind');
    if (!validApprovalKind(k) || n !== `${n.slice(0, 3)}-${kindSlug(k)}.yaml` || gateField(ctx, f, 'capture_id') !== captureId || gateField(ctx, f, 'answered_by') !== 'user') continue;
    if (!/^[0-9]{3}-request-/.test(gateField(ctx, f, 'request'))) continue;   // a reasoned waive's own approval answered no request
    out.set(`${runId} ${k}`, [runId, approvalWords(ctx, runId, k), k]);
  }
  return [...out.values()];
}

/**
 * Issue 448 (AC-4): the part of the user's message that the approval grammar judges. A message without a waive line at column 0 is judged whole, as before. A message with one is
 * judged WITHOUT its waive lines (a reason is never read as an approval), and only when it is "approval lines plus reason lines": every other line is plain text (no quote, fence or
 * indent) and each of its segments (split on `,` `;`) is exactly one approval of a request this message may approve (`approvableBy`). Any other text makes the whole message ambiguous: `text` is then '' (no approval) and `waivesOk` false (no reasoned waiver). `waivesOk` is also true for a
 * message of waive lines only (A424). Several waiting runs (A410) keep the combined form out: each run's reply is sent on its own.
 * @param {Context} ctx @param {string} text the message (a byte string) @param {string} runId @param {string} captureId
 * @returns {{ text: string, waivesOk: boolean, mixed: boolean }}
 */
export function approvalPart(ctx, text, runId, captureId) {
  const sp = splitWaiveMessage(text);
  if (sp === null || sp.waives.length === 0) return { text, waivesOk: false, mixed: false };
  if (sp.rest.length === 0) return { text: '', waivesOk: true, mixed: false };
  const none = { text: '', waivesOk: false, mixed: true };
  if (runId === '' || runId === '-' || otherWaitingRuns(ctx, runId).length > 0) return none;
  const cand = approvableBy(ctx, runId, captureId);
  if (cand.length === 0) return none;
  const named = [...new Set(cand.map(([, w]) => w))];
  for (const line of sp.rest) {
    if (/^[ \t>`~]/.test(line)) return none;
    for (const seg of line.split(/[,;]/)) {
      if (seg.trim() === '') continue;
      if (!cand.some(([t, w]) => textHasApproval(ctx, `${seg}\n`, w, t, named))) return none;
    }
  }
  // (a reason line is not judged here: it is removed from the judged text, so whatever words it holds it approves nothing; its own finding is checked by approveReasonedWaive)
  return { text: `${sp.rest.join('\n')}\n`, waivesOk: true, mixed: true };
}

/**
 * The approval of ONE reasoned waiver, from the user's newest captured message (never a terminal line, never text an agent wrote): the finding is an open blocking finding of the run's
 * current gate records (SECRETS and SECURITY refused by waiveTarget), the reason is specific, the message is newer than the failing gate record, and this message has not granted
 * this waiver before. Written like an approval of `approve` (bound to the gate record and the finding, sealed in the ledger) with no request: the message names the finding and says
 * why, so it is the approval (the user's decision of request item 3). Returns the canonical finding id; a refusal throws. @param {Context} ctx @param {string} id @param {string} fid0 @param {string} reason
 */
export function approveReasonedWaive(ctx, id, fid0, reason) {
  requireLead(ctx);
  approvalTarget(ctx, id, `waive:${fid0}`);
  const fid = waiveCanon(ctx, id, fid0);
  const rec = waiveTarget(ctx, id, fid);
  // review round 1: a row the reviewer filed as `rule: security` is asked every round, never waived by a reasoned message
  const row = fileLines(ctx, rec).find((l) => l.startsWith(`finding: ${fid}|`)) ?? '';
  if (findingRuleId(row.split('|').slice(4).join('|')).id === 'security') fail(`${fid} is filed as rule: security: it is asked by name every round ('agent.sh request-approval ${id} waive:${fid}'), never waived by a reasoned message`);
  if (!justificationOk(reason)) fail(`the reason "${reason}" is not specific (at least 20 characters): the finding is asked as usual`);
  const cap = latestCapture(ctx);
  if (cap === null) fail('no user prompt capture');
  const buf = readBytes(cap) ?? '';
  const text = captureField(buf, 'text');
  const time = captureField(buf, 'time') ?? '';
  const session = captureField(buf, 'session') ?? 'unknown';
  if (text === null || sha256(text) !== (captureField(buf, 'sha256') ?? '')) fail('the capture does not match its hash');
  const csha = sha256(text);
  const cid = `${session}:${time}:${csha}`;
  // issue 448 (AC-4): the waive lines count when the message is waive lines only, or approval lines plus waive lines (approvalPart); any other text makes it no waiver
  if (!approvalPart(ctx, text, id, cid).waivesOk || !(splitWaiveMessage(text)?.waives ?? []).some((w) => waiveCanon(ctx, id, w.fid) === fid && w.reason === reason)) fail('the newest user message does not say this waiver');
  let ge = gateField(ctx, rec, 'epoch');
  if (!/^[0-9]+$/.test(ge)) ge = String(now().epoch);
  if (!/^[0-9]+$/.test(time) || !(BigInt(time) > BigInt(ge))) fail(`the message is older than the failing gate record ${path.basename(rec)}`);
  const kind = `waive:${fid}`;
  for (const f of approvalFiles(ctx, id, kind)) if (fileLines(ctx, f).some((l) => l === `capture_id: "${cid}"`)) fail('this message already granted this waiver (single-use)');
  const bound = approvalBound(ctx, id, kind);
  const ad = approvalsDirOf(ctx, id);
  mkdirSync(ad, { recursive: true });
  const n = nextNum(ad);
  const slug = kindSlug(kind);
  const file = `${ad}/${n}-${slug}.yaml`;
  writeFileSync(file, latin1Buf(`kind: "${kind}"\nbound: "${bound}"\nsource: "prompt_capture"\nsession: "${session}"\ncapture_sha256: "${csha}"\ncapture_id: "${cid}"\ncapture_time: ${time}\nrequest: "none: a reasoned waive message"\nanswered_by: "user"\napproved_at: ${now().epoch}\nconsumed: "false"\nreply: |\n${quoteBlock(text)}`));
  forgetFiles(ctx);
  ledgerIf(ctx, id, 'approval', '-', '-', `approvals/${n}-${slug}.yaml@${sha256File(file)} ${kind} source=prompt_capture answered_by=user bound=${bound} reasoned=yes`);
  return fid;
}

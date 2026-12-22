// @ts-check
// Stage 2, package C2: the READ-ONLY part of the approval and batch library of agent.sh (find_approval, safe_state_file, batch_approval,
// the DESIGN.md rationale lines). Nothing here writes an approval: consuming one (`consume_approval`, `approval-consume`) and the batch
// summary writer stay in the shell (stages 3-7); a path that needs them throws BridgeToShell in its command.
import { lstatSync, readdirSync, readdirSync as readDir, statSync } from 'node:fs';
import path from 'node:path';
import { boundNames } from './ledger.mjs';
import { sha256File } from './hash.mjs';
import * as proc from './proc.mjs';
import { isDir as isDirectory, isFile } from './paths.mjs';
import { captureField } from './capture.mjs';
import { now } from './clock.mjs';
import { WS, fileLines, gateField, gatesEnforced, readBytes, textLines } from './records.mjs';
import { runDir } from './runs.mjs';

/** @typedef {import('./context.mjs').Context} Context */

const SHARED_NAMES = ['batch', 'approvals', 'metrics', 'friction', 'prompts', 'standing'];

/** `shared_dir NAME` @param {Context} ctx @param {string} name */
export function sharedDirOf(ctx, name) { return `${ctx.sharedMain()}/.agents/local/${name}`; }

/** `approvals_dir ID`: the shared folder for `-`, else the run's. @param {Context} ctx @param {string} id */
function approvalsDir(ctx, id) { return id === '-' ? sharedDirOf(ctx, 'approvals') : `${runDir(ctx, id)}/approvals`; }

/** `[ -L P ]` @param {string} p */
function isLink(p) { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } }

/**
 * `safe_state_file FILE`: a regular file with one hard link, no symlink on its folder chain below the project root (or, for the shared
 * state of a run worktree, below the main tree's shared folders).
 * @param {Context} ctx @param {string} file
 */
export function safeStateFile(ctx, file) {
  if (isLink(file) || !isFile(file)) return false;
  try { const st = statSync(file); if (!st.isFile() || st.nlink !== 1) return false; } catch { return false; }
  let d = path.dirname(file);
  let base = ctx.root;
  const main = ctx.sharedMain();
  const under = (/** @type {string} */ x, /** @type {string} */ r) => x === r || x.startsWith(`${r}/`);
  if (!under(d, ctx.root) && under(d, main)) {
    base = main;
    let ok = SHARED_NAMES.some((n) => under(d, `${main}/.agents/local/${n}`));
    const wp = `${main}/.agents/local/worktrees/`;
    if (d.startsWith(wp)) {
      const w = d.slice(wp.length).split('/')[0];
      const r = proc.run('git', ['-C', main, 'worktree', 'list', '--porcelain'], { cwd: ctx.cwd, env: ctx.childEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
      if (r.stdout.toString('latin1').split('\n').some((l) => l === `worktree ${wp}${w}`)) ok = true;
    }
    if (!ok) return false;
  }
  while (d !== base) {
    if (!d.startsWith(`${base}/`)) return false;
    if (isLink(d)) return false;
    d = path.dirname(d);
  }
  return true;
}

/**
 * `find_approval ID KIND BOUND [DELIVERY]`: the newest unconsumed approval file bound to BOUND, or null. Inside a ledgered run only the
 * approvals the ledger names count.
 * @param {Context} ctx @param {string} id @param {string} kind @param {string} bound @param {string} [delivery]
 */
export function findApproval(ctx, id, kind, bound, delivery = '') {
  const dir = approvalsDir(ctx, id);
  const re = new RegExp(`^[0-9]{3}-${kind.replace(/:/g, '-')}\\.yaml$`);
  let all;
  try { all = readdirSync(dir).filter((n) => re.test(n)).sort().reverse(); } catch { all = []; }
  if (all.length > 0 && id !== '-' && gatesEnforced(ctx, runDir(ctx, id))) {
    all = boundNames(ctx, runDir(ctx, id), 'approvals', 'approval$', all).sort().reverse();
  }
  for (const n of all) {
    const f = `${dir}/${n}`;
    if (!safeStateFile(ctx, f)) continue;
    if (gateField(ctx, f, 'consumed') === 'false' && gateField(ctx, f, 'bound') === bound && (delivery === '' || gateField(ctx, f, 'delivery') === delivery)) return f;
  }
  return null;
}

/** `hash_file FILE` of a file that exists. @param {string} file */
export function hashOf(file) { return sha256File(file); }

/** `batch_approval`: the batch approval file, valid while SUMMARY.md has the hash it is bound to. @param {Context} ctx @returns {string | null} */
export function batchApproval(ctx) {
  const s = `${sharedDirOf(ctx, 'batch')}/SUMMARY.md`;
  if (!isFile(s)) return null;
  const f = findApproval(ctx, '-', 'batch', hashOf(s));
  if (f === null) return null;
  if (gateField(ctx, f, 'answered_by') !== 'user') return null;
  const src = gateField(ctx, f, 'source');
  return src === 'prompt_capture' || src === 'tty' ? f : null;
}

/**
 * The cross-check of a batch task against the summary the user approved (A303): `why` is '' when the task is listed in the Order table of the CURRENT SUMMARY.md (the bytes the valid
 * `batch` approval is bound to) exactly once and order.tsv, which is not part of the approved bytes, carries the very same row (id, class, depends_on) exactly once; else the reason.
 * Only the control plane writes order.tsv (batch-plan), but a file the approval does not cover is never the only evidence for what the user approved.
 * @param {Context} ctx @param {string} id @returns {{ why: string, cls: string }} `cls` is the class the approved summary shows
 */
export function approvedBatchTask(ctx, id) {
  const bd = sharedDirOf(ctx, 'batch');
  const bad = (/** @type {string} */ why) => ({ why, cls: '' });
  if (batchApproval(ctx) === null) return bad('no valid batch approval for the current summary');
  const ord = textLines(readBytes(`${bd}/order.tsv`) ?? '').map((l) => l.split('\t')).filter((f) => f[0] === id);
  if (ord.length === 0) return bad(`${id} is not in the batch (excluded or never planned)`);
  /** @type {string[][]} */ const tab = [];
  let inside = false;
  for (const l of textLines(readBytes(`${bd}/SUMMARY.md`) ?? '')) {
    if (l.startsWith('## ')) { inside = l.startsWith('## Order'); continue; }
    const m = inside ? /^\| [0-9]+ \| (\S+) \| [^\n]* \| (\S+) \| (\S+) \|\r?$/.exec(l) : null;
    if (m !== null && m[1] === id) tab.push([m[1], m[2], m[3]]);
  }
  if (tab.length === 0) return bad(`${id} is in order.tsv but not in the task table of the batch summary the user approved: order.tsv does not match the approved summary`);
  if (tab.length !== 1 || ord.length !== 1 || ord[0].length !== 3 || ord[0][1] !== tab[0][1] || ord[0][2] !== tab[0][2]) return bad(`the order.tsv row of ${id} differs from the task table of the batch summary the user approved: order.tsv does not match the approved summary`);
  return { why: '', cls: tab[0][1] };
}

// ---- DESIGN.md pattern justifications (A200) ---------------------------------------------------------------------------------

/** `design_md_candidates` */
export const DESIGN_MD_CANDIDATES = ['DESIGN.md', 'docs/design/DESIGN.md', 'docs/DESIGN.md', 'design/DESIGN.md'];

const reHeading = new RegExp(`^${WS}?${WS}?${WS}?#+${WS}`);
const reItem = new RegExp(`^${WS}*[-*+]${WS}+\`?[a-z][a-z0-9-]*\`?${WS}*:`);

/** @param {string} line the heading is the "pattern justifications" one */
function isJustifications(line) {
  const h = line.replace(new RegExp(`^${WS}*#+${WS}*`), '').replace(new RegExp(`${WS}*#*${WS}*$`), '');
  return h.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32)) === 'pattern justifications';
}

/**
 * The lines of the "Pattern justifications" section that are `- id: reason` items.
 * @param {string} text @returns {string[]}
 */
function justificationItems(text) {
  /** @type {string[]} */ const out = [];
  let inside = false;
  for (const line of textLines(text)) {
    if (reHeading.test(line)) { inside = isJustifications(line); continue; }
    if (inside && reItem.test(line)) out.push(line);
  }
  return out;
}

/** The sorted unique pattern ids of a DESIGN.md. @param {string} text */
export function rationaleIds(text) {
  const ids = justificationItems(text).map((l) => l.replace(new RegExp(`^${WS}*[-*+]${WS}+`), '').replace(new RegExp(`${WS}*:[^]*$`), '').replace(/`/g, ''));
  return [...new Set(ids)].sort();
}

/** `rationale_line_in ID FILE`: "ID: reason" of the first non-empty justification of ID. @param {string} id @param {string} text */
export function rationaleLineIn(id, text) {
  for (const l0 of justificationItems(text)) {
    const l = l0.replace(new RegExp(`^${WS}*[-*+]${WS}+`), '');
    const k = l.replace(new RegExp(`${WS}*:[^]*$`), '').replace(/`/g, '');
    const v = l.replace(/^[^:]*:/, '').replace(new RegExp(`^${WS}*`), '').replace(new RegExp(`${WS}+$`), '');
    if (k === id && v !== '') return `${id}: ${v}`;
  }
  return '';
}

// ---- Stage 3: the approval grammar, the prompt captures and the kinds (agent.sh 0.0.42 lines 5428-5830) ------------------------------------
// The grammar is the specification of what the user's words approve (A108, A134, A202 item 31). Text is a byte string (latin1): every
// normalisation is ASCII only and locale independent, exactly as the `LC_ALL=C tr | sed` pipelines were.

export const APPROVAL_PHRASES_DEFAULT = 'approve, approved, yes, ok, okay, go ahead, lgtm, commit it, push it, onay, onaylıyorum, onayliyorum, onaylandı, onaylandi, onayladım, onayladim, evet, tamam, olur';
/** Words of refusal, doubt and delay (the multi-approval scan, approve.mjs, uses the same list): never part of a run name that is accepted without a digit (A350 round 3). */
export const HEDGE_WORDS = ' not no never dont cant wont if unless but maybe wait hold however hayir degil yok ama eger ancak fakat sonra bekle emin cancel undo stop ignore nope nah revoke reject withdraw abort halt disregard cannot isnt shouldnt negative refuse deny denied oppose jk iptal vazgectim hmm ';
export const APPROVAL_FILLERS = 'the, a, an, it, this, please, for, with, to, and, lütfen, lutfen, bu, planı, plani, için, icin';
const FILLERS_BYTES = Buffer.from(APPROVAL_FILLERS, 'utf8').toString('latin1');

/** `approval_phrases`: approval.phrases, else the built-in English and Turkish list (as a byte string). @param {Context} ctx */
export function approvalPhrases(ctx) { return ctx.config().get('approval.phrases', Buffer.from(APPROVAL_PHRASES_DEFAULT, 'utf8').toString('latin1')); }

const bs = (/** @type {string} */ s) => Buffer.from(s, 'utf8').toString('latin1');
const PUNCT = /[!"#$%&()*+,./:;<=>?@[\\\]^`{|}~]/g;

/**
 * `approval_norm`: words separated by single spaces. ASCII case folding, apostrophes (' and U+2019) dropped, ASCII punctuation to a space
 * (hyphen and underscore stay), white space squeezed, one leading and one trailing space removed; every other byte passes unchanged.
 * `approval_norm_lines` is the same function applied to each line of a text.
 * @param {string} s a byte string
 */
export function approvalNorm(s) {
  return s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32)).replace(/'/g, '').split('\xe2\x80\x99').join('')
    .replace(PUNCT, ' ').replace(/[ \t\n\v\f\r]+/g, ' ').replace(/^ /, '').replace(/ $/, '');
}

/** `kind_words KIND` (the words the kind is answered with, before the normalisation). @param {string} kind */
export function kindWords(kind) {
  switch (kind) {
    case 'destructive': return 'destructive migration delete drop';
    case 'single_step': return bs('single step single-step one step tek adım tek adim');
    case 'budget': return 'budget round rounds';
    case 'mutation_budget': return 'mutation budget mutants';
    case 'report': return bs('friction report sürtünme surtunme raporu raporunu');
    case 'pr': return 'pr pull request';
    case 'delivery': return bs('delivery teslimat teslimatı teslimati');
    case 'known-issue': return bs('known issue known issues known-issue bilinen sorun');
    default:
  }
  const low = (/** @type {string} */ x) => x.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
  if (kind.startsWith('rule:')) return `rule ${kind.slice(5)}`;
  if (kind.startsWith('rationale:')) return `rationale ${low(kind.slice(10))}`;
  if (kind.startsWith('reopen:')) return `reopen ${low(kind.slice(7))}`;
  if (kind.startsWith('waive:')) return low(kind.slice(6));
  return kind;
}

/** `kind_slug` @param {string} kind */
export function kindSlug(kind) { return kind.replace(/:/g, '-'); }

export const PLAIN_APPROVAL_KINDS = ['plan', 'destructive', 'single_step', 'scope', 'budget', 'mutation_budget', 'tree', 'commit', 'push',
  'pr', 'merge', 'cleanup', 'report', 'batch', 'commands', 'rename', 'known-issue', 'scale'];

/** `valid_approval_kind` @param {string} k */
export function validApprovalKind(k) {
  if (PLAIN_APPROVAL_KINDS.includes(k)) return true;
  const m = /^(waive|rule|reopen|rationale):([^]*)$/.exec(k);
  return m !== null && /^[A-Za-z0-9_.+-]+$/.test(m[2]);
}

/**
 * `approval_sentences KIND [RUNID]`: the full approval sentences of a kind, English then Turkish (ASCII variants too), one entry each.
 * @param {string} kind @param {string} [runId] @returns {string[]}
 */
export function approvalSentences(kind, runId = '-') {
  let id = kind;
  for (const p of ['waive:', 'rule:', 'reopen:', 'rationale:']) if (id.startsWith(p)) id = id.slice(p.length);
  /** @type {string} */ let en; /** @type {string} */ let tr;
  switch (kind) {
    case 'plan': en = 'the plan'; tr = 'planı|plani'; break;
    case 'destructive': en = 'the destructive step|the destructive change'; tr = 'yıkıcı adımı|yikici adimi|yıkıcı değişikliği|yikici degisikligi'; break;
    case 'single_step': en = 'the single step'; tr = 'tek adımı|tek adimi'; break;
    case 'scope': en = 'the scope'; tr = 'kapsamı|kapsami'; break;
    case 'mutation_budget': en = 'the mutation budget'; tr = 'mutasyon bütçesini|mutasyon butcesini'; break;
    case 'tree': en = 'the tree|the working tree|the change in the tree'; tr = 'çalışma ağacını|calisma agacini|ağacı|agaci'; break;
    case 'budget': en = 'the budget|another round'; tr = 'bütçeyi|butceyi|bir round daha'; break;
    case 'cleanup': en = 'the cleanup'; tr = 'temizliği|temizligi'; break;
    case 'commands': en = 'the commands'; tr = 'komutları|komutlari'; break;
    case 'known-issue': en = 'the known issue|the known issues'; tr = 'bilinen sorunu|bilinen sorunları|bilinen sorunlari'; break;
    case 'rename': en = 'the renames|the rename'; tr = 'yeniden adlandırmayı|yeniden adlandirmayi'; break;
    case 'scale': en = 'the scale|the timeout scale'; tr = 'ölçeği|olcegi'; break;
    case 'report': en = 'the friction report'; tr = 'sürtünme raporunu|surtunme raporunu'; break;
    case 'commit': en = 'the commit'; tr = "commit'i"; break;
    case 'push': en = 'the push'; tr = "push'u"; break;
    case 'pr': en = 'the pull request'; tr = "pull request'i"; break;
    case 'merge': en = 'the merge'; tr = "merge'i"; break;
    case 'delivery': en = 'the delivery'; tr = 'teslimatı|teslimati'; break;
    default:
      if (kind.startsWith('waive:')) { en = `the waiver of ${id}`; tr = `${id} feragatini`; break; }
      if (kind.startsWith('rule:')) { en = `the rule ${id}`; tr = `${id} kuralını`; break; }
      if (kind.startsWith('rationale:')) { en = `the rationale ${id}`; tr = `${id} gerekçesini|${id} gerekcesini`; break; }
      if (kind.startsWith('reopen:')) { en = `the reopen of ${id}`; tr = `${id} yeniden açılışını|${id} yeniden acilisini`; break; }
      return [];
  }
  const run = /^(waive|rule|reopen|rationale):/.test(kind) || runId === '-' ? '' : runId;
  /** @type {string[]} */ const out = [];
  for (const o of en.split('|')) {
    out.push(`i approve ${o}`, `i approved ${o}`);
    if (run !== '') out.push(`i approve ${o} for ${run}`, `i approved ${o} for ${run}`);
  }
  for (const o of tr.split('|')) {
    out.push(bs(`${o} onaylıyorum`), bs(`${o} onayliyorum`), bs(`${o} onayladım`), bs(`${o} onayladim`));
    if (run !== '') out.push(bs(`${run} için ${o} onaylıyorum`), bs(`${run} icin ${o} onayliyorum`), bs(`${run} için ${o} onayladım`), bs(`${run} icin ${o} onayladim`));
  }
  return out;
}

/**
 * Issue 448 (AC-1, review): did the user's message mean a request of this kind? The same two ways textHasApproval accepts one: a word of the kind (`kindWords`, whole word), or one
 * segment of the message (split on `,` `;` and lines) that IS a full approval sentence of the kind (`approvalSentences`; the Turkish ones carry the kind with a suffix, `planı
 * onaylıyorum`, so no kind word is in them). Only decides whether a refusal or a busy lock is told to the user; it never approves. @param {string} text the message (a byte string)
 * @param {string} kind the kind as approvalWords gives it @param {string} [runId]
 */
export function namesRequest(text, kind, runId = '-') {
  const said = ` ${approvalNorm(`${text}\n`)} `;
  if (approvalNorm(`${kindWords(kind)}\n`).split(' ').some((w) => w !== '' && said.includes(` ${w} `))) return true;
  const full = new Set(approvalSentences(kind, runId === '' ? '-' : runId).map(approvalNorm));
  return text.split(/[,;\n]/).some((seg) => { const n = approvalNorm(`${seg}\n`); return n !== '' && full.has(n); });
}

/** `approval_example KIND`: `"English sentence" | "Turkish sentence"`, first letters upper case. @param {string} kind */
export function approvalExample(kind) {
  const cap = (/** @type {string} */ s) => (s === '' ? '' : s[0].replace(/[a-z]/, (c) => c.toUpperCase()) + s.slice(1));
  const all = approvalSentences(kind);
  const tr = all.find((l) => l.endsWith(bs(' onaylıyorum'))) ?? '';
  return `"${cap(all[0] ?? '')}" | "${cap(tr)}"`;
}

/** A regular file that is not a symbolic link. @param {string} f */
function plainFile(f) { try { return lstatSync(f).isFile(); } catch { return false; } }

/**
 * Is this folder a REAL run (A350, round 2)? A folder name proves nothing (an agent can create any folder), so a run is named in a reply only when the control plane's own record
 * is there: `RUN.yaml` is a regular file whose `task:` section carries `  id: <the folder name>` (the line `start` writes, runstart.mjs) and a request that passes the check below is open.
 * @param {Context} ctx @param {string} dir the run folder @param {string} id
 */
function realRun(ctx, dir, id) {
  const f = `${dir}/RUN.yaml`;
  if (!plainFile(f)) return false;
  let inTask = false;
  for (const l of fileLines(ctx, f)) {
    if (/^[A-Za-z_]/.test(l)) inTask = l === 'task:';
    else if (inTask && l === `  id: ${id}`) return true;
  }
  return false;
}

/**
 * Is this request file one `request-approval` wrote: a regular file named `NNN-request-<slug>.yaml` whose `kind` is a valid approval kind with that slug, with a `bound` and a numeric
 * `requested_at` (the three lines `request-approval` writes)? The same shape test as the known-issue approval check (kirules.mjs `approvalOk`).
 * @param {Context} ctx @param {string} dir @param {string} name
 */
function validRequestFile(ctx, dir, name) {
  const m = /^[0-9]{3}-request-(.+)\.yaml$/.exec(name);
  if (!m || !plainFile(`${dir}/${name}`)) return false;
  const kind = gateField(ctx, `${dir}/${name}`, 'kind');
  return validApprovalKind(kind) && kindSlug(kind) === m[1] && gateField(ctx, `${dir}/${name}`, 'bound') !== '' && /^[0-9]+$/.test(gateField(ctx, `${dir}/${name}`, 'requested_at'));
}

/**
 * Does this approvals folder hold a valid request that no approval answers yet (`pendingRequest` rule: the newest request of a kind is open while no approval file of that kind has a number at or above it)?
 * @param {Context} ctx @param {string} dir
 */
function hasValidOpenRequest(ctx, dir) {
  const all = sortedNames(dir, /^[0-9]{3}-.*\.yaml$/);
  /** @type {Map<string, string>} */ const newest = new Map();
  for (const n of all) {
    const m = /^([0-9]{3})-request-(.*)\.yaml$/.exec(n);
    if (m && m[1] > (newest.get(m[2]) ?? '')) newest.set(m[2], m[1]);
  }
  for (const [slug, num] of newest) {
    if (!validRequestFile(ctx, dir, `${num}-request-${slug}.yaml`)) continue;
    if (!all.some((n) => answersRequest(n, slug, num))) return true;
  }
  return false;
}

/**
 * Did THIS message approve here already? A record that `approve` wrote for this capture: regular file `NNN-<slug>.yaml`, kind valid with that slug, answered_by user, source prompt_capture,
 * the capture id of this message and a request that is a valid request file (the shape test of kirules.mjs `approvalOk`).
 * @param {Context} ctx @param {string} dir @param {string} captureId
 */
function approvedByThisMessage(ctx, dir, captureId) {
  for (const n of sortedNames(dir, /^[0-9]{3}-(?!request-).*\.yaml$/)) {
    const f = `${dir}/${n}`;
    if (!plainFile(f)) continue;
    const kind = gateField(ctx, f, 'kind');
    if (!validApprovalKind(kind) || `${n.slice(0, 3)}-${kindSlug(kind)}.yaml` !== n) continue;
    if (gateField(ctx, f, 'answered_by') !== 'user' || gateField(ctx, f, 'source') !== 'prompt_capture' || gateField(ctx, f, 'capture_id') !== captureId) continue;
    if (validRequestFile(ctx, dir, gateField(ctx, f, 'request'))) return true;
  }
  return false;
}

/**
 * The run ids a reply may name besides the kind's own words (A350). A STRUCTURAL rule, no word list (a list of "negation words" is a losing game: the reviewer found twenty more): an
 * id counts only when it contains a digit (so no ordinary English or Turkish word is ever a run name) and it is (a) the run being checked (RUNID) or (b) a REAL run (`realRun`: the control
 * plane's RUN.yaml names it) that has a valid request still open or that this very message has already approved (each run is checked in its own process, so an earlier run of the same reply
 * must still count). Every other word of the reply stays an ordinary word, judged by the phrase, filler and kind lists like before. The words are normalised like the reply.
 * Round 3: run ids are task ids and need no digit (`add-login`), so the run BEING CHECKED is also a name without a digit, when it is a real run with a valid open request and neither the whole id nor any
 * part split on `-` and `_` is an ordinary grammar word (`plain`: phrase, kind, filler or hedge word). Other runs still need a digit.
 * @param {Context} ctx @param {string} runId @param {(w: string) => boolean} [plain] @returns {Set<string>}
 */
export function knownRunWords(ctx, runId, plain = () => true) {
  /** @type {Set<string>} */ const out = new Set();
  if (typeof ctx.root !== 'string' || typeof ctx.sharedMain !== 'function') return out;   // a lexical check without a project (the e2e grammar probe) knows no runs
  if (/^[A-Za-z0-9_-]*[0-9][A-Za-z0-9_-]*$/.test(runId)) out.add(approvalNorm(runId));
  const cap = /** @type {{ promptCapture?: { session: string, time: number, sha256: string } }} */ (ctx.io).promptCapture;
  const captureId = cap ? `${cap.session}:${cap.time}:${cap.sha256}` : '';
  /** @param {string} d */
  const addReal = (d) => {
    for (const n of sortedNames(d, /^[A-Za-z0-9_-]*[0-9][A-Za-z0-9_-]*$/)) {
      const ad = `${d}/${n}/approvals`;
      if (realRun(ctx, `${d}/${n}`, n) && (hasValidOpenRequest(ctx, ad) || (captureId !== '' && approvedByThisMessage(ctx, ad, captureId)))) out.add(approvalNorm(n));
    }
  };
  const checked = approvalNorm(runId);
  const digitless = /^[A-Za-z0-9_-]+$/.test(runId) && !/[0-9]/.test(runId) && !plain(checked) && !checked.split(/[-_]/).some((p) => p !== '' && plain(p));
  /** @param {string} d */
  const addChecked = (d) => {
    const ad = `${d}/${runId}/approvals`;
    if (realRun(ctx, `${d}/${runId}`, runId) && (hasValidOpenRequest(ctx, ad) || (captureId !== '' && approvedByThisMessage(ctx, ad, captureId)))) out.add(checked);
  };
  /** @param {string} d */
  const addAll = (d) => { addReal(d); if (digitless) addChecked(d); };
  addAll(`${ctx.root}/.agents/runs`);
  const main = ctx.sharedMain();
  addAll(`${main}/.agents/runs`);
  const wt = `${main}/.agents/local/worktrees`;
  for (const w of sortedNames(wt, /^[A-Za-z0-9_.-]+$/)) addAll(`${wt}/${w}/.agents/runs`);
  return out;
}

/**
 * The real runs of the project (A410): every run folder of this tree, the main tree and its worktrees whose RUN.yaml is the control plane's (`realRun`), once per id, with the folder
 * that holds it. A folder an agent made without that record is no run. @param {Context} ctx @returns {Array<{ id: string, dir: string }>}
 */
export function projectRuns(ctx) {
  /** @type {Array<{ id: string, dir: string }>} */ const out = [];
  if (typeof ctx.root !== 'string' || typeof ctx.sharedMain !== 'function') return out;
  const main = ctx.sharedMain();
  const roots = [`${ctx.root}/.agents/runs`, `${main}/.agents/runs`];
  for (const w of sortedNames(`${main}/.agents/local/worktrees`, /^[A-Za-z0-9_.-]+$/)) roots.push(`${main}/.agents/local/worktrees/${w}/.agents/runs`);
  for (const r of roots) {
    for (const n of sortedNames(r, /^[A-Za-z0-9_-]+$/)) if (!out.some((x) => x.id === n) && realRun(ctx, `${r}/${n}`, n)) out.push({ id: n, dir: `${r}/${n}` });
  }
  return out;
}

/**
 * The words of the kinds a run waits for in THIS message (A410; the words a reply names them by, `approvalWords`): its valid open requests, and the kinds this very message has
 * already approved there (each run is approved in its own step, so a run approved earlier by the same reply still counts as waiting for it). @param {Context} ctx @param {string} ad the approvals folder
 */
function waitingKinds(ctx, ad) {
  const cap = /** @type {{ promptCapture?: { session: string, time: number, sha256: string } }} */ (ctx.io).promptCapture;
  const captureId = cap ? `${cap.session}:${cap.time}:${cap.sha256}` : '';
  const all = sortedNames(ad, /^[0-9]{3}-.*\.yaml$/);
  /** @type {Map<string, string>} */ const newest = new Map();
  for (const n of all) { const m = /^([0-9]{3})-request-(.*)\.yaml$/.exec(n); if (m && m[1] > (newest.get(m[2]) ?? '')) newest.set(m[2], m[1]); }
  /** @type {Set<string>} */ const out = new Set();
  for (const [slug, num] of newest) {
    const f = `${ad}/${num}-request-${slug}.yaml`;
    if (!validRequestFile(ctx, ad, `${num}-request-${slug}.yaml`)) continue;
    if (all.some((n) => answersRequest(n, slug, num))) continue;
    out.add(gateField(ctx, f, 'joint') || (gateField(ctx, f, 'delivery') !== '' ? 'delivery' : gateField(ctx, f, 'kind')));
  }
  if (captureId !== '') {
    for (const n of sortedNames(ad, /^[0-9]{3}-(?!request-).*\.yaml$/)) {
      const f = `${ad}/${n}`;
      if (!plainFile(f)) continue;
      const kind = gateField(ctx, f, 'kind');
      if (validApprovalKind(kind) && gateField(ctx, f, 'answered_by') === 'user' && gateField(ctx, f, 'capture_id') === captureId && validRequestFile(ctx, ad, gateField(ctx, f, 'request'))) out.add(gateField(ctx, f, 'delivery') !== '' ? 'delivery' : kind);
    }
  }
  return [...out];
}

/**
 * The OTHER runs that wait for an approval (A410, issue 402): the real runs (`projectRuns`) besides RUNID that wait for a kind (`waitingKinds`), with the words of those kinds. Empty for the no-run
 * scope `-` and for a lexical check without a project. With one or more of them a reply must say which run it approves (the multi-run rule of `approvalMultiScan`).
 * @param {Context} ctx @param {string} runId @returns {Array<{ id: string, words: string[] }>}
 */
/** A425 review: does any real run of the project (this tree, the main tree, its worktrees) have a valid open request? @param {Context} ctx */
export function anyRunWaiting(ctx) { return projectRuns(ctx).some((r) => hasValidOpenRequest(ctx, `${r.dir}/approvals`)); }

export function otherWaitingRuns(ctx, runId) {
  if (runId === '' || runId === '-') return [];
  /** @type {Array<{ id: string, words: string[] }>} */ const out = [];
  for (const r of projectRuns(ctx)) {
    if (r.id === runId) continue;
    const words = waitingKinds(ctx, `${r.dir}/approvals`);
    if (words.length > 0) out.push({ id: r.id, words });
  }
  return out;
}

/** How many requests of a named kind (`rationale:`, `rule:`, `reopen:`) are open for the run and the no-run scope; 0 for a lexical check without a project. @param {Context} ctx @param {string} runId @param {string} prefix */
function openOfKind(ctx, runId, prefix) {
  if (typeof ctx.root !== 'string' || typeof ctx.sharedMain !== 'function') return 0;
  // counted ONCE per command: the approvals one reply records answer their requests, and the next kind of the same reply must be judged by the count the reply was given
  return ctx.once(`openkind:${runId}:${prefix}`, () => new Set(approvalPendingPairs(ctx, runId).filter(([, k]) => k.startsWith(prefix)).map(([t, k]) => `${t} ${k}`)).size);
}

/**
 * `text_has_approval TEXTFILE KIND [RUNID]` on the text itself: a positive grammar (A108). After normalisation every word must be a word of an
 * allowlisted phrase, of the kind's own words or a filler; the reply holds a whole phrase and a kind word, and no question mark. Any other word
 * makes it ambiguous. A reply equal to a full approval sentence of the kind approves as it is.
 * A350: (a) a word that is a run id by the structural rule of `knownRunWords` (digit in the id; the run checked, or a real run with a valid open request) may stand in the reply, but only when the reply names the run it is checked for (RUNID): a reply that names
 * other runs and not this one approves nothing here; a RUNID of `-` (no run) allows no run name; RUNID '' (a lexical check) allows any run name. (b) WITHKINDS: the words of other
 * open kinds are allowed beside the kind's own, so one phrase may approve several open kinds ("approve plan and scope"), but each kind must be named: its own word is still required.
 * @param {Context} ctx @param {string} rawText the text as read from the file (a byte string) @param {string} kind @param {string} [runId] @param {string[]} [withKinds]
 */
export function textHasApproval(ctx, rawText, kind, runId = '', withKinds = []) {
  const raw = rawText.replace(/\n+$/, '');
  if (raw.includes('?')) return false;
  const n = approvalNorm(`${raw}\n`);
  if (n === '') return false;
  const low = ` ${n} `;
  const full = approvalSentences(kind, runId === '' ? '-' : runId).map(approvalNorm);
  if (full.includes(n)) return true;
  const pl = approvalPhrases(ctx).split(',').map(approvalNorm);
  const kw = approvalNorm(`${kindWords(kind)}\n`);
  const more = withKinds.map((k) => approvalNorm(`${kindWords(k)}\n`)).join(' ');
  // A361: `standing` (and the Turkish kalici) is an allowed word of a rationale or waive approval: it is the user's explicit decision to keep the approval for the project
  const stand = /^(rationale|waive):/.test(kind) ? ` standing kalici ${approvalNorm(bs('kalıcı\n'))}` : '';
  const ok = ` ${pl.join(' ').replace(/ +$/, '')} ${kw} ${more} ${approvalNorm(`${FILLERS_BYTES}\n`)}${stand} `;
  // `tha_pl` is a command substitution: trailing newlines are gone, so a trailing empty phrase vanishes with them
  const okWords = new Set(ok.split(' ').filter((w) => w !== ''));
  /** @type {Set<string> | null} */ let runs = null;
  /** @type {Set<string>} */ const named = new Set();
  for (const t of n.split(' ')) {
    if (okWords.has(t)) continue;
    if (runId !== '-') { runs ??= knownRunWords(ctx, runId, (w) => okWords.has(w) || HEDGE_WORDS.includes(` ${w} `)); if (runs.has(t)) { named.add(t); continue; } }
    return false;
  }
  if (named.size > 0 && runId !== '' && !named.has(approvalNorm(runId))) return false;
  // A361: beside other open kinds, a kind that has a name (rationale:ID, rule:ID, reopen:ID) must be named itself: "approve rationale a" never approves the open rationale b only because
  // the word `rationale` and b's name are allowed words of the same reply
  // and it is named AFTER the type word (the id-list form "approve rationale a b"): "approve a rationale" does not name the rationale `a`
  // ... and only while MORE THAN ONE request of that kind is open: with exactly one open, the bare kind word approves it as it always did
  if (/^(rationale|rule|reopen):/.test(kind) && !full.includes(n) && openOfKind(ctx, runId, kind.slice(0, kind.indexOf(':') + 1)) > 1) {
    const toks = n.split(' ');
    const ti = toks.indexOf(kw.split(' ')[0]);
    const after = new Set(ti < 0 ? [] : toks.slice(ti + 1));
    if (!kw.split(' ').slice(1).every((w) => w !== '' && after.has(w))) return false;
  }
  let hit = false;
  for (const p of pl) { if (p !== '' && low.includes(` ${p} `)) { hit = true; break; } }
  if (!hit) return false;
  return kw.split(' ').some((w) => w !== '' && low.includes(` ${w} `));
}

// ---- prompt captures -----------------------------------------------------------------------------------------------------------------

/** `shared_dir prompts` @param {Context} ctx */
export function promptsDir(ctx) { return sharedDirOf(ctx, 'prompts'); }

/**
 * `latest_capture`: the capture file with the greatest time, or null. Any unsafe capture file refuses every capture (the message goes to
 * stderr unless `quiet`). Stage 3 hardening (deliberately unlike the shell): a file whose `session` is not its own name, or whose `time` lies in
 * the future, is not a capture the hook wrote and is ignored (a planted file with a far-future time would otherwise be "the newest prompt").
 * When the prompt hook handed this process the capture of the event it is handling (`ctx.io.promptCapture`, set by the hook in its own
 * process, never by a command line, a file or the environment), only that capture is meant: its file, and only when the file still holds exactly
 * that session, time, hash and text.
 * @param {Context} ctx @param {boolean} [quiet] @returns {string | null}
 */
export function latestCapture(ctx, quiet = false) {
  const given = /** @type {{ promptCapture?: { session: string, time: number, sha256: string, text: string } }} */ (ctx.io).promptCapture;
  let best = ''; let bestT = -1n;
  /** @type {string[]} */ let names = [];
  try { names = readDir(promptsDir(ctx)).filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort(); } catch { names = []; }
  if (given) names = names.filter((n) => n === `${given.session}.json`);
  const limit = BigInt(now().epoch) + 5n;
  for (const n of names) {
    const f = `${promptsDir(ctx)}/${n}`;
    if (!safeStateFile(ctx, f)) {
      if (!quiet) ctx.err(`prompt capture ${f.startsWith(`${ctx.root}/`) ? f.slice(ctx.root.length + 1) : f} is not a regular single-link file on a symlink-free path; refusing every capture\n`);
      return null;
    }
    const buf = readBytes(f);
    const v = buf === null ? null : captureField(buf, 'time');
    if (buf === null || v === null || !/^[0-9]+$/.test(v)) continue;
    if (captureField(buf, 'session') !== n.slice(0, -5) || BigInt(v) > limit) continue;
    if (given && (v !== String(given.time) || captureField(buf, 'sha256') !== given.sha256 || captureField(buf, 'text') !== Buffer.from(given.text, 'utf8').toString('latin1'))) continue;
    if (BigInt(v) > bestT) { bestT = BigInt(v); best = f; }
  }
  return best === '' ? null : best;
}

/** `capture_field FILE KEY` @param {string} file @param {string} key @returns {string | null} */
export function captureFieldOf(file, key) { const b = readBytes(file); return b === null ? null : captureField(b, key); }

// ---- request files and the open requests ----------------------------------------------------------------------------------------------

/** `approvals_dir ID` @param {Context} ctx @param {string} id */
export function approvalsDirOf(ctx, id) { return id === '-' ? sharedDirOf(ctx, 'approvals') : `${runDir(ctx, id)}/approvals`; }

/** The names of a folder that match, sorted in byte order. @param {string} dir @param {RegExp} re */
export function sortedNames(dir, re) {
  try { return readDir(dir).filter((n) => re.test(n)).sort(); } catch { return []; }
}

/** `seq3 FILE [raw]`: the first three characters of the file's name. @param {string} file @param {boolean} [raw] */
export function seq3(file, raw = false) {
  const b = file.slice(file.lastIndexOf('/') + 1);
  const s = b.length >= 3 ? b.slice(0, 3) : b;
  return raw ? s : s.replace(/^0+/, '');
}

/** `latest_request ID KIND`: the newest request file, or null. @param {Context} ctx @param {string} id @param {string} kind */
export function latestRequest(ctx, id, kind) {
  const dir = approvalsDirOf(ctx, id);
  // the slug is inserted into an ERE unescaped, as agent.sh does (a `.` or `+` of a kind keeps its regular-expression meaning)
  const re = new RegExp(`^[0-9]{3}-request-${kindSlug(kind)}\\.yaml$`);
  const names = sortedNames(dir, re);
  return names.length === 0 ? null : `${dir}/${names[names.length - 1]}`;
}

/** The approval files of a kind (not requests): `NNN-<slug>.yaml`. @param {Context} ctx @param {string} id @param {string} kind */
export function approvalFiles(ctx, id, kind) {
  const dir = approvalsDirOf(ctx, id);
  const slug = kindSlug(kind);
  return sortedNames(dir, /^[0-9]{3}-/).filter((n) => n === `${n.slice(0, 3)}-${slug}.yaml`).map((n) => `${dir}/${n}`);
}

/**
 * `pending_request ID KIND`: the latest request file, only while no approval of that kind answers it (A155).
 * @param {Context} ctx @param {string} id @param {string} kind @returns {string | null}
 */
export function pendingRequest(ctx, id, kind) {
  const r = latestRequest(ctx, id, kind);
  if (r === null) return null;
  const n = Number(seq3(r) || '0');
  for (const f of approvalFiles(ctx, id, kind)) if (Number(seq3(f) || '0') >= n) return null;
  for (const f of closedFiles(ctx, id, kind)) if (Number(seq3(f) || '0') >= n) return null;
  return r;
}

/**
 * Issue 420 (AC-5, AC-6): the records that close a request WITHOUT an approval, `NNN-closed-<slug>.yaml`: the user rejected it, or a newer request of the kind superseded it. A request is
 * open while no approval and no such record has a number at or above its own. Such a record approves nothing (no `answered_by`, no `consumed`; `findApproval` never reads it).
 * @param {Context} ctx @param {string} id @param {string} kind
 */
export function closedFiles(ctx, id, kind) {
  const dir = approvalsDirOf(ctx, id);
  const slug = kindSlug(kind);
  return sortedNames(dir, /^[0-9]{3}-closed-/).filter((n) => closesSlug(n, slug)).map((n) => `${dir}/${n}`);
}
/** Is NAME an approval record (`NNN-<slug>.yaml`) or a closing record (`NNN-closed-<slug>.yaml`) of SLUG, with the number NUM or above? @param {string} name @param {string} slug @param {string} num */
const answersRequest = (name, slug, num) => { const a = /^([0-9]{3})-(.*)\.yaml$/.exec(name); return a !== null && (a[2] === slug || a[2] === `closed-${slug}`) && a[1] >= num; };
/** @param {string} name @param {string} slug */
const closesSlug = (name, slug) => name === `${name.slice(0, 3)}-closed-${slug}.yaml`;

/**
 * `approval_pending_pairs [RUNID]`: [target, kind] of every open request of the run and of the no-run scope.
 * @param {Context} ctx @param {string} runId @returns {Array<[string, string]>}
 */
export function approvalPendingPairs(ctx, runId) {
  /** @type {Array<[string, string]>} */ const out = [];
  for (const t of [runId, '-']) {
    if (t === '') continue;
    if (t !== '-' && !isDirectory(runDir(ctx, t))) continue;
    const dir = approvalsDirOf(ctx, t);
    for (const n of sortedNames(dir, /^[0-9]{3}-request-.*\.yaml$/)) {
      const f = `${dir}/${n}`;
      if (!isFile(f)) continue;
      const k = gateField(ctx, f, 'kind');
      if (!validApprovalKind(k)) continue;
      if (pendingRequest(ctx, t, k) === null) continue;
      out.push([t, k]);
    }
  }
  return out;
}

/** `approval_words TARGET KIND`: the words the open request is answered with. @param {Context} ctx @param {string} target @param {string} kind */
export function approvalWords(ctx, target, kind) {
  const r = latestRequest(ctx, target, kind);
  if (r === null) return kind;
  let w = kind;
  if (gateField(ctx, r, 'delivery') !== '') w = 'delivery';
  const j = gateField(ctx, r, 'joint');
  if (j !== '') w = j;
  return w;
}

/** `approval_say TARGET KIND`: the exact phrase to type for that open request. @param {Context} ctx @param {string} target @param {string} kind */
export function approvalSay(ctx, target, kind) {
  const w = approvalWords(ctx, target, kind);
  if (/^(rule|reopen|rationale):/.test(w)) return `approve ${kindWords(w)}`;
  return `approve ${kindWords(w).split(' ')[0]}`;
}

/** `tr -s '[:space:]' ' ' | sed 's/^ //; s/ $//'` @param {string} s */
export function approvalNormSpace(s) { return s.replace(/[ \t\n\v\f\r]+/g, ' ').replace(/^ /, '').replace(/ $/, ''); }

/** `quote_block` over a whole text: every line prefixed `> ` (an empty line `>`); a missing final newline stays missing, as sed leaves it. @param {string} text */
export function quoteLines(text) {
  if (text === '') return '';
  const lines = text.split('\n');
  const endsNl = text.endsWith('\n');
  if (endsNl) lines.pop();
  return lines.map((l) => (l === '' ? '>' : `> ${l}`)).join('\n') + (endsNl ? '\n' : '');
}

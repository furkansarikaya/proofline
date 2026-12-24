// @ts-check
// A403 (issue 395): existing tests that pin the planned output, found before the plan freezes and, when one still turns up during the run, added to the frozen scope inside the approval the
// user already gave. Three parts:
// (1) the plan-stage scan: PLAN.md `## Changed outputs` names, in backticks, the strings, addresses and menu labels the change adds, removes or changes; the control plane greps the project's
//     tracked test and fixture files for them and lists each hit as `path:line` with its kind (`pinned-output`, or `not-built` when the line claims an absence). `agent.sh pipeline` prints the
//     list, the freeze warns about a hit file that `## Sibling tests` does not list. A heuristic: it finds candidates, it decides nothing.
// (2) the in-class refreeze: an amendment whose ONLY effect is to add existing test files to `## Sibling tests` (each exists at the run's base commit and passes `siblingInClass`: placed
//     under a top-level test folder, a *.test.* / *.spec.* file or fixture data, never setup or helper code; TASK.md, EVIDENCE.md, the classification, the policy, the risk config and every PLAN.md line outside `## Sibling tests` are unchanged; no
//     scope path leaves) is covered by the text the user approved before the run: the approved batch summary that lists this class (a batch planned after this change), or the user's plan
//     approval of this run whose request listed it. No agent writes an approval (Core invariant 3): the refreeze checks that consent and writes a sealed `sibling-scope` row naming the files.
// (3) the evidence carry-over: RED/GREEN records written under a plan hash that a chain of `sibling-scope` rows leads from to the frozen plan still count; the added files need their own.
import { approvedBatchTask, batchApproval, sharedDirOf } from './approvals.mjs';
import { git } from './git.mjs';
import { sha256 } from './hash.mjs';
import { EXECUTABLE_CODE_DEFAULT, FIXTURE_GLOBS, PathKinds } from './pathkind.mjs';
import { asciiLower, pathMatches } from './shellglob.mjs';
import { WS, fileText, ledgerRows, readBytes, sectionValue, textLines } from './records.mjs';
import { runDir } from './runs.mjs';
import { hashFile } from './fingerprint.mjs';
import { pipelineClass } from './signals.mjs';
import { fsAt } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** The line the batch summary carries under "What the approval covers" (a summary without it, planned before A403, covers no such amendment: its approval is bound to its bytes). */
export const BATCH_SIBLING_COVER = '- sibling tests: an amendment that only adds existing test files to PLAN.md ## Sibling tests (each exists at the run\'s base commit, lies under a top-level tests/, test/, spec/, specs/ or __tests__/ folder and is a test file named *.test.* or *.spec.* or a data file of a fixtures folder, never test setup or helper code; nothing else in the task, the plan, the evidence or the classification changes): the refreeze asks no scope approval, and the run records RED and GREEN for each added file';
/** The same consent in the plan approval request of a single-task run (the request's ledger row carries `covers=sibling-tests`). */
export const PLAN_SIBLING_COVER = '   this approval also covers: a later amendment that only adds existing test files to PLAN.md ## Sibling tests (each exists at the run\'s base commit, lies under a top-level tests/, test/, spec/, specs/ or __tests__/ folder and is a test file named *.test.* or *.spec.* or a data file of a fixtures folder, never test setup or helper code; nothing else changes); the refreeze then asks no scope approval, the run records RED and GREEN for each added file, and every other scope change still asks you';
export const PLAN_SIBLING_COVER_TR = '   bu onay şunu da kapsar: PLAN.md ## Sibling tests bölümüne yalnızca mevcut test dosyaları ekleyen sonraki bir değişiklik (her biri koşunun başlangıç commit\'inde var, en üst düzeydeki tests/, test/, spec/, specs/ veya __tests__/ klasörünün altında ve adı *.test.* ya da *.spec.* olan bir test dosyası veya bir fixtures klasörünün veri dosyası, asla test kurulum ya da yardımcı kodu değil; başka hiçbir şey değişmez); yeniden dondurma kapsam onayı istemez, koşu eklenen her dosya için RED ve GREEN kaydeder ve kapsamdaki diğer her değişiklik yine size sorulur';
export const COVERS_MARK = 'covers=sibling-tests';

const SIB_HEAD = new RegExp(`^## Sibling tests${WS}*$`);

/** @param {string} line */
export function siblingTestLine(line) {
  return !line.trim() || line.trim() === 'none' || /^\s*[-*]\s+`[^`]+`(?:[\s:]|$)/.test(line);
}

/**
 * The digest of PLAN.md without its `## Sibling tests` section(s). Every other line is compared byte for byte (a trailing blank on `---` changes how the scope is read, so no whitespace is
 * normalised, review round 2); only lines that are exactly empty are left out, so the blank line an amendment puts before an appended section does not count. @param {string} plan
 */
export function planRestDigest(plan) {
  /** @type {string[]} */ const keep = [];
  let skip = false;
  for (const l of textLines(plan)) {
    if (l.startsWith('## ')) skip = SIB_HEAD.test(l);
    if (l !== '' && (!skip || (!SIB_HEAD.test(l) && !siblingTestLine(l)))) keep.push(l);
  }
  return sha256(keep.map((l) => `${l}\n`).join(''));
}

/** At every freeze and refreeze of a gated run: the `plan-rest` row, the frozen plan hash and the digest of everything outside `## Sibling tests`, for a later in-class refreeze. @param {Context} ctx @param {string} id @param {(event: string, detail: string) => void} write */
export function recordPlanRest(ctx, id, write) {
  const dir = runDir(ctx, id);
  write('plan-rest', `plan=${hashFile(`${dir}/PLAN.md`)} rest=${planRestDigest(fileText(ctx, `${dir}/PLAN.md`) ?? '')}`);
}

/** The `key=value` words of a ledger detail. @param {string} detail */
function kv(detail) {
  /** @type {Map<string, string>} */ const m = new Map();
  for (const w of detail.split(' ')) { const i = w.indexOf('='); if (i > 0) m.set(w.slice(0, i), w.slice(i + 1)); }
  return m;
}

/**
 * The plan hashes whose worker evidence still counts for the frozen plan (A403, A484): the frozen one and every plan a chain of `sibling-scope` rows leads from to it. An empty set when the run is not frozen.
 * @param {Context} ctx @param {string} dir @param {boolean} [workerEvidence] include A484 evidence-only links @returns {Set<string>}
 */
export function acceptedPlanHashes(ctx, dir, workerEvidence = true) {
  const frozen = sectionValue(ctx, dir, 'freeze', 'plan_sha256');
  if (!/^[0-9a-f]{64}$/.test(frozen)) return new Set();
  const task = sectionValue(ctx, dir, 'freeze', 'task_sha256');
  const rows = ledgerRows(ctx, dir, workerEvidence ? /^(sibling-scope|qa-evidence-carry|evidence-plan-base|refreeze|freeze)$/ : 'sibling-scope')
    .map((r) => ({ event: r.event, seq: r.seq, fields: kv(r.detail) })).reverse();
  let cutoff = Infinity;
  const out = new Set([frozen]);
  let cur = frozen;
  for (;;) {
    const baseline = rows.find((x) => x.seq < cutoff && x.event === 'evidence-plan-base' && x.fields.get('plan') === cur);
    const upper = baseline?.seq ?? cutoff;
    const refreeze = rows.find((x) => x.seq < upper && (x.event === 'refreeze' || x.event === 'freeze'));
    const lower = baseline ? (refreeze?.seq ?? 0) : 0;
    const r = rows.find((x) => x.seq > lower && x.seq < upper
      && (x.event === 'sibling-scope' || x.event === 'qa-evidence-carry') && x.fields.get('to') === cur);
    if (r?.event === 'qa-evidence-carry' && r.fields.get('task') !== task) break;
    const from = r?.fields.get('from') ?? '';
    if (!/^[0-9a-f]{64}$/.test(from) || out.has(from)) break;
    out.add(from);
    cutoff = r?.seq ?? cutoff;
    cur = from;
  }
  return out;
}

/**
 * The approval the user gave before the run that covers an in-class amendment, or '' (A403). Batch: the approved summary of the current batch lists this task (A303 cross-check), shows the cover
 * line and the task is not CRITICAL. Single task: a plan approval the user gave from their own message or terminal (sealed `approval` row) for a plan the frozen one descends from by in-class
 * refreezes only, answering a request whose sealed row carries `covers=sibling-tests`.
 * @param {Context} ctx @param {string} id @returns {string} `batch:<batch id>` or `plan:<approval file>` or ''
 */
export function siblingCover(ctx, id) {
  const dir = runDir(ctx, id);
  if (pipelineClass(ctx, dir) !== 'CRITICAL' && batchApproval(ctx) !== null) {
    const tk = approvedBatchTask(ctx, id);
    const summary = readBytes(`${sharedDirOf(ctx, 'batch')}/SUMMARY.md`) ?? '';
    if (tk.why === '' && tk.cls !== 'CRITICAL' && textLines(summary).includes(BATCH_SIBLING_COVER)) return `batch:${hashFile(`${sharedDirOf(ctx, 'batch')}/SUMMARY.md`).slice(0, 12)}`;
  }
  const plans = acceptedPlanHashes(ctx, dir, false);
  /** @type {Set<string>} */ const covered = new Set();
  let file = '';
  for (const r of ledgerRows(ctx, dir, /^approval(-request)?$/)) {
    const w = r.detail.split(' ');
    const m = kv(r.detail);
    if (r.event === 'approval-request') { if (w[0] === 'plan' && w.includes(COVERS_MARK) && plans.has(m.get('bound') ?? '')) covered.add(m.get('bound') ?? ''); continue; }
    if (w[1] !== 'plan' || m.get('answered_by') !== 'user' || !['prompt_capture', 'tty'].includes(m.get('source') ?? '')) continue;
    if (covered.has(m.get('bound') ?? '')) file = (w[0] ?? '').replace(/@.*$/, '');
  }
  return file === '' ? '' : `plan:${file}`;
}

/**
 * Whether this refreeze is the in-class sibling addition (A403). Call before the freeze rewrites RUN.yaml (the freeze section still holds the previous freeze).
 * @param {Context} ctx @param {string} id @param {Map<string, string>} prev the previous freeze values @param {Map<string, string>} next the values this refreeze would record
 * @param {boolean} rebound the QA plan was rebound by this refreeze (`--rebind-qa`, A392): only its hash line changed
 * @returns {{ ok: boolean, added: string[], cover: string }}
 */
export function siblingClass(ctx, id, prev, next, rebound) {
  const no = { ok: false, added: /** @type {string[]} */ ([]), cover: '' };
  const dir = runDir(ctx, id);
  const old = (prev.get('scope_paths') ?? '').split(',').filter((p) => p !== '');
  const now = (next.get('scope_paths') ?? '').split(',').filter((p) => p !== '');
  const added = now.filter((p) => !old.includes(p));
  if (added.length === 0 || old.some((p) => !now.includes(p))) return no;
  for (const k of ['task_sha256', 'evidence_sha256', 'policy_sha256', 'pipeline', 'risk_sha256']) if ((prev.get(k) ?? '') !== (next.get(k) ?? '')) return no;
  if ((prev.get('qa_plan_sha256') ?? '') !== (next.get('qa_plan_sha256') ?? '') && !rebound) return no;
  const oldPlan = prev.get('plan_sha256') ?? '';
  const restRow = ledgerRows(ctx, dir, 'plan-rest').map((r) => kv(r.detail)).reverse().find((m) => m.get('plan') === oldPlan);
  const plan = fileText(ctx, `${dir}/PLAN.md`) ?? '';
  if (restRow === undefined || restRow.get('rest') !== planRestDigest(plan)) return no;
  const base = sectionValue(ctx, dir, 'repository', 'base_sha');
  if (!/^[0-9a-f]{7,64}$/.test(base)) return no;
  const pk = new PathKinds(ctx);
  // the sibling section is the only source of the added paths: the front matter is in the rest digest, so it did not change
  for (const p of added) {
    if (/[ \t,=]/.test(p)) return no; // a name the ledger row could not carry as one word
    if (!siblingInClass(pk, p)) return no;
    if (git(ctx, ['cat-file', '-e', `${base}:${p}`]).status !== 0) return no;
  }
  const cover = siblingCover(ctx, id);
  if (cover === '') return no;
  return { ok: true, added, cover };
}

/** The top-level folders whose files are tests by placement (A403): a name convention alone (a Test or test_ name, a test folder at any depth) also matches product files. */
const TEST_ROOTS = ['tests', 'test', 'spec', 'specs', '__tests__'];

/** The extensions of plain fixture data (A403, review round 3), compared ASCII lowercase: no file with another or no extension is fixture data for the class. */
// inert data only (review round 4): no extension a common runner loads and runs by itself (a Jest `.snap` is evaluated as JavaScript)
const DATA_EXT = new Set(['json', 'txt', 'md', 'html', 'htm', 'xml', 'yaml', 'yml', 'csv', 'tsv', 'svg', 'png']);

/** A test file by its own name (A403, review round 2): `*.test.*` or `*.spec.*`. Setup and helper code beside the tests (conftest.py, setup.js, global-setup.ts, helpers, __init__.py) is not one. */
const TEST_NAME = /\.(test|spec)\.[^./]+$/; // one extension after it: db.test.helper.js is a helper, not a test (review round 3)

/**
 * A path the in-class amendment may add (A403), strictly narrower than `siblingOk`: under a top-level test folder (`tests/`, `test/`, `spec/`, `specs/`, `__tests__/`), or inside a `__tests__/`
 * folder; and either a test file by its own name (`*.test.*`, `*.spec.*`) or a data file of a fixture folder with a plain-data extension (DATA_EXT; never extensionless, never a file review.executable_code names). Product files with
 * test-like names (app/test/page.tsx, src/components/SpeedTest.tsx, scripts/test_deploy.sh) and test setup or helper code (tests/conftest.py, test/setup.js, tests/e2e/global-setup.ts) are not
 * decided here: they ask for the scope approval (Core invariant 6).
 * @param {PathKinds} pk @param {string} p
 */
export function siblingInClass(pk, p) {
  const parts = p.split('/');
  if (parts.some((x) => x === '' || x === '.' || x === '..')) return false;
  const base = parts[parts.length - 1];
  const placed = (parts.length > 1 && TEST_ROOTS.includes(parts[0])) || parts.slice(0, -1).includes('__tests__');
  if (!placed || !pk.siblingOk(p)) return false;
  const exec = pathMatches(p, pk.cfg.get('review.executable_code', EXECUTABLE_CODE_DEFAULT));
  // a test by name ends in a code extension the project's review.executable_code names (a real test file) or in an inert data extension (`.test.txt`); `a.test.snap` is neither
  if (TEST_NAME.test(base) && !pathMatches(p, FIXTURE_GLOBS)) return pk.testCodePath(p) && (exec || DATA_EXT.has(asciiLower(base.slice(base.lastIndexOf('.') + 1))));
  // review round 3: fixture data by an ALLOWLIST of plain-data extensions (ASCII case folded); an extensionless file (a fake binary on PATH), an unknown or a code extension in any case asks
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || !DATA_EXT.has(asciiLower(base.slice(dot + 1)))) return false;
  return pathMatches(p, FIXTURE_GLOBS) && !exec && pk.testOrFixture(p);
}

/** The words of the cover for a ledger row, an amendment note or a refusal. @param {string} cover */
export function coverText(cover) {
  return cover.startsWith('batch:') ? `the batch approval (approved summary of batch ${cover.slice(6)})` : `the plan approval (${cover.slice(5)})`;
}

/** The `sibling-scope` rows of a run: each in-class refreeze, its added files and the cover. @param {Context} ctx @param {string} dir */
export function siblingScopeRows(ctx, dir) {
  return ledgerRows(ctx, dir, 'sibling-scope').map((r) => {
    const m = kv(r.detail);
    return { amendment: m.get('amendment') ?? '', added: (m.get('added') ?? '').split(',').filter((p) => p !== ''), cover: m.get('approval') ?? '' };
  });
}

// ---- the plan-stage scan -------------------------------------------------------------------------------------------------------------

const NOT_BUILT = /(^|[^A-Za-z])(not|never|false|absent|missing|without|doesNotMatch|notEqual|notStrictEqual|notDeepStrictEqual|notOk|notExists?)([^A-Za-z]|$)|\.not\.|!\s*[A-Za-z_$.]*[Ee]xists/;
const MAX_FILE = 1024 * 1024;
const MAX_HITS = 100;

/** The shortest value the scan matches (A412): four characters keep a short menu label (`Docs`) while three-character fragments (`.md`, `api`) match a line of almost every test file. */
const MIN_VALUE = 4;
/** A value that is only a file extension or a path suffix (`.md`, `*.html`, `.test.mjs`): it pins no output, every file name of that type holds it (A412, GH-47's `.md` matched 10+ lines of one test). */
const SUFFIX_ONLY = /^\*?(\.[A-Za-z0-9]+)+$/;
/** Whether the scan matches a value (A412). @param {string} v */
export function scannedValue(v) { return v.length >= MIN_VALUE && !SUFFIX_ONLY.test(v); }

/** The backticked values of the bullets of `## Changed outputs` that the scan matches (`scannedValue`), in order. @param {string} plan */
export function changedOutputs(plan) {
  /** @type {string[]} */ const out = [];
  let inside = false;
  for (const l of textLines(plan)) {
    if (l.startsWith('## ')) { inside = new RegExp(`^## Changed outputs${WS}*$`).test(l); continue; }
    if (!inside || !new RegExp(`^${WS}*[-*]${WS}`).test(l)) continue;
    for (const m of l.matchAll(/`([^`]+)`/g)) if (scannedValue(m[1]) && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** The forms of a value a test may hold: as written; an address also without its leading slash and, ending in a slash, with `index.html`. @param {string} v */
function forms(v) {
  const out = [v];
  const bare = v.replace(/^\/+/, '');
  if (bare !== v && scannedValue(bare)) out.push(bare);
  if (v.endsWith('/')) for (const x of [...out]) out.push(`${x}index.html`);
  return out;
}

/**
 * The plan-stage sibling-test scan (A403): every line of a tracked test or test-data file (`siblingOk`) that holds a value of `## Changed outputs`. `kind` is `not-built` when the line claims an
 * absence (a negation, an assertion of not matching or not existing), else `pinned-output`. At most 100 hits.
 * @param {Context} ctx @param {string} dir
 * @returns {{ values: string[], hits: Array<{ path: string, line: number, kind: string, value: string, listed: boolean }> }}
 */
export function siblingScan(ctx, dir) {
  const plan = fileText(ctx, `${dir}/PLAN.md`) ?? '';
  const values = changedOutputs(plan);
  /** @type {Array<{ path: string, line: number, kind: string, value: string, listed: boolean }>} */ const hits = [];
  if (values.length === 0) return { values, hits };
  const listed = new Set(siblingListed(plan));
  const pk = new PathKinds(ctx);
  const files = git(ctx, ['ls-files', '-z']).out.split('\0').filter((p) => p !== '' && !p.startsWith('.agents/') && pk.siblingOk(p)).sort();
  for (const p of files) {
    const t = readBytes(fsAt(ctx.root, p));
    if (t === null || t.length > MAX_FILE || t.includes('\0')) continue;
    textLines(t).forEach((l, i) => {
      if (hits.length >= MAX_HITS) return;
      const v = values.find((x) => forms(x).some((f) => l.includes(f)));
      if (v !== undefined) hits.push({ path: p, line: i + 1, kind: NOT_BUILT.test(l) ? 'not-built' : 'pinned-output', value: v, listed: listed.has(p) });
    });
  }
  return { values, hits };
}

/** The paths `## Sibling tests` lists (the parser of the scope, records.mjs). @param {string} plan */
function siblingListed(plan) {
  /** @type {string[]} */ const out = [];
  let inside = false;
  for (const line of textLines(plan)) {
    if (line.startsWith('## ')) { inside = SIB_HEAD.test(line); continue; }
    const m = inside ? new RegExp(`^${WS}*[-*]${WS}+\`([^\`]+)\``).exec(line) : null;
    if (m) out.push(m[1]);
  }
  return out;
}

/** The scan as `agent.sh pipeline` prints it (nothing when the plan has no `## Changed outputs`). @param {Context} ctx @param {string} dir */
export function siblingScanShow(ctx, dir) {
  const s = siblingScan(ctx, dir);
  if (s.values.length === 0) return '';
  if (s.hits.length === 0) return 'sibling.scan=none (no tracked test or test-data file holds a value of PLAN.md ## Changed outputs)\n';
  let out = '';
  for (const h of s.hits) out += `sibling.scan=${h.path}:${h.line} ${h.kind} value=${h.value} listed=${h.listed ? 'yes' : 'no'}\n`;
  const un = [...new Set(s.hits.filter((h) => !h.listed).map((h) => h.path))];
  if (un.length > 0) out += `sibling.unlisted=${un.join(' ')} (an existing test that pins a value the plan changes: list it under PLAN.md ## Sibling tests, A403)\n`;
  return out;
}

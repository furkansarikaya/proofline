// @ts-check
// The mutation results of the tests review (A359, issue 338 C1), kept by the CONTROL PLANE so that a result survives from round to round but is never a file an agent can write.
//   agent.sh build-record <ID> mutant-known <file> <mutant-id>      KNOWN killed|survived <unit> | NEW   (any role; read only)
//   agent.sh build-record <ID> mutant-record <file> <mutant-id> killed|survived [--unit U] [--class base|new] [--diff PATH]   (the reviewer only; A438: PATH is the mutation as a unified diff)
//   agent.sh build-record <ID> mutant-summary                        per unit what ran, and the ADEQUACY line (any role; read only)
//   agent.sh build-record <ID> mutant-list                           A433: every recorded mutant with its file, unit, result and whether it still holds for the code and tests now (any role; read only);
//                                                                    A438: and the path and sha of its recorded diff, or `diff missing`
// A record is a row of the run's SEALED ledger (event `mutant-result`, role as the control plane saw it); a plain file is never read. The KEY of a result is the sha256 of
//   (the product file's bytes, EVERY file the task owns, product and test, as `path|fingerprint` lines): changing the product file or any owned file of the task (a helper the test also runs, weakening or adding the killing test) is
// a new key (conservative: a test that exercises another file of a multi-file unit is covered too), so a recorded kill is never trusted for different code or different tests, and a survivor is re-evaluated once the tests changed. A row counts only with role reviewer.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fail } from './errors.mjs';
import { taskOwnedPaths, testReviewClock, testReviewMinutesCap } from './gates.mjs';
import { now } from './clock.mjs';
import { securityGlobOf, securityGlobs } from './testreview.mjs';
import { sha256, sha256File } from './hash.mjs';
import { led } from './lifeutil.mjs';
import { fileText, gatesEnforced, ledgerRows } from './records.mjs';
import { parseReviewBudget } from './testreviewbudget.mjs';
import { runDir } from './runs.mjs';

/** @typedef {import('./context.mjs').Context} Context */

const INVALID_MUTANT_CHAR = /[^A-Za-z0-9_.:/@#+-]/;

/** @param {string} value @param {string} label @param {number} limit */
function checkMutantField(value, label, limit) {
  if (value.length < 1 || value.length > limit) fail(`mutant: ${label} length must be 1 to ${limit} characters (actual length: ${value.length})`);
  if (INVALID_MUTANT_CHAR.test(value)) fail(`mutant: ${label} has invalid characters (allowed: letters, digits and . _ : / @ # + -)`);
}

/** The key of a result for a source file now: its bytes and the task's test files. @param {Context} ctx @param {string} id @param {string} file repository-relative */
export function mutantKey(ctx, id, file) {
  checkMutantField(file, 'source path', 4096);
  if (path.posix.isAbsolute(file) || path.win32.isAbsolute(file) || /^[A-Za-z]:/.test(file) || file.split('/').includes('..')) fail(`mutant: ${file} must be a path inside the repository`);
  const full = path.join(ctx.root, file);
  let st;
  try { st = lstatSync(full); } catch { fail(`mutant: ${file} does not exist`); }
  if (!st.isFile() || realpathSync(full) !== path.join(realpathSync(ctx.root), file)) fail(`mutant: ${file} is not a regular file reached without links`);
  const dir = runDir(ctx, id);
  const tests = taskOwnedPaths(ctx, dir).map(([p, h]) => `${p}|${h}`).sort().join('\n');
  return sha256(`${sha256File(full)}\n${tests}`).slice(0, 32);
}

/** @typedef {{ key: string, id: string, unit: string, result: string, cls: string, file: string, diff: string, diffSha: string }} MutantRow */

/** @param {Context} ctx @param {string} id @returns {MutantRow[]} */
function results(ctx, id) {
  /** @type {MutantRow[]} */ const out = [];
  for (const r of ledgerRows(ctx, runDir(ctx, id), 'mutant-result')) {
    if (r.role !== 'reviewer') continue;
    // A433: rows written since keep the product file (`file=`), so the implementer can replay the same mutant; an older row has none.
    // A438: a row recorded with --diff keeps the run-relative path of the control plane's copy and its sha256 (`diff=<path>@<sha>`); an older row has none and stays valid
    const m = /^key=([0-9a-f]{32}) id=(\S+) unit=(\S+) result=(killed|survived) class=(base|new)(?: file=(\S+?))?(?: diff=(\S+)@([0-9a-f]{64}))?$/.exec(r.detail);
    if (m) out.push({ key: m[1], id: m[2], unit: m[3], result: m[4], cls: m[5], file: m[6] ?? '', diff: m[7] ?? '', diffSha: m[8] ?? '' });
  }
  return out;
}

/**
 * A439: '' when the recorded copy F is still a regular file with the sealed sha SUM, else the reason. It is lstat-ed first and never read unless it is a regular file of at most
 * MUTANT_DIFF_MAX bytes, so a FIFO, a link or a folder an agent swapped in cannot block or redirect the list. @param {string} f @param {string} sum
 */
function diffState(f, sum) {
  let st = null; try { st = lstatSync(f); } catch { return ' (altered: the file is gone)'; }
  if (!st.isFile()) return ' (altered: not a regular file)';
  if (st.size > MUTANT_DIFF_MAX) return ' (altered: the file no longer matches the sealed sha)';
  return sha256File(f) === sum ? '' : ' (altered: the file no longer matches the sealed sha)';
}

/** A438: the control plane's folder of the recorded mutation diffs, run-relative (inside the tests focus folder, which the run's artifact list already knows and the archive keeps). */
export const MUTANT_DIFFS = 'reviews/test-trust/tests/mutants';
/** A438: the size cap of one mutation diff (a single-point mutant is a few lines; the cap keeps an agent's file from filling the run folder). */
export const MUTANT_DIFF_MAX = 64 * 1024;
/** The mutation copy's folder inside the run (buildrecord.mjs MUTANT_COPY; repeated here so this module does not import the build record). */
const MUTANT_COPY_DIR = 'scratch/mutant-copy';

/**
 * A438: why TEXT is not a plain unified diff that changes only FILE, or '' when it is. The text is DATA: it is parsed line by line, never run. Accepted outside a hunk:
 * `diff --git a/F b/F`, `index <sha>..<sha> [mode]`, `--- a/F`, `+++ b/F` (a tab and a time stamp after the path are allowed) and hunk headers (`-l[,n] +l[,n]` between two pairs of at signs); inside a hunk
 * only context, removed, added and `\ No newline` lines, as many as its header counts. F must be exactly the named file on both sides, so a rename, a creation, a deletion, another
 * file, a mode change, a binary patch and a path with `..` are all refused. @param {string} text @param {string} file
 */
export function mutantDiffProblem(text, file) {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  let oldLeft = 0; let newLeft = 0; let hunks = 0; let hdr = 0;
  /** @param {string} p */
  const touches = (p) => `the diff touches ${p.replace(/^[ab]\//, '')}; a mutation diff may change only ${file} (git paths a/${file} and b/${file})`;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.includes('\r')) return `line ${i + 1} holds a carriage return (a CRLF diff records but git apply refuses it): write the diff with LF line ends`;
    if (oldLeft > 0 || newLeft > 0) {
      const c = l[0];
      if (c === ' ' || l === '') { oldLeft--; newLeft--; } else if (c === '-') oldLeft--; else if (c === '+') newLeft--; else if (c !== '\\') return `line ${i + 1} is no context, removed or added line of a hunk`;
      if (oldLeft < 0 || newLeft < 0) return `line ${i + 1}: a hunk is longer than its header says`;
      continue;
    }
    if (l.startsWith('\\') && hunks > 0 && i > 0 && /^[ +-]/.test(lines[i - 1])) continue;   // `\ No newline at end of file` right after a hunk line
    if (l.startsWith('diff --git ')) { if (l !== `diff --git a/${file} b/${file}`) return touches(l.slice(11).split(' ')[0]); hdr = 0; continue; }
    if (/^index [0-9a-f]{4,64}\.\.[0-9a-f]{4,64}( [0-7]{6})?$/.test(l) && hdr === 0) continue;
    if (l.startsWith('--- ') && (hdr === 0 || (hdr === 2 && hunks > 0))) { const p = l.slice(4).split('\t')[0]; if (p !== `a/${file}`) return touches(p); hdr = 1; continue; }
    if (l.startsWith('+++ ') && hdr === 1) { const p = l.slice(4).split('\t')[0]; if (p !== `b/${file}`) return touches(p); hdr = 2; continue; }
    const h = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(l);
    if (h && hdr === 2) {
      oldLeft = h[1] === undefined ? 1 : Number(h[1]); newLeft = h[2] === undefined ? 1 : Number(h[2]); hunks++;
      // A439: a mutant changes lines that exist: a hunk that removes or keeps no line (a creation, an empty hunk) is no mutation of the named file
      if (oldLeft === 0) return `line ${i + 1}: the hunk removes or keeps no line of ${file} (a creation or an empty hunk is no mutant)`;
      continue;
    }
    return `line ${i + 1} is not a plain unified diff of ${file} (accepted: diff --git, index, --- a/${file}, +++ b/${file} and @@ hunks)`;
  }
  if (oldLeft > 0 || newLeft > 0) return 'the last hunk is shorter than its header says';
  if (hunks === 0) return 'the diff has no hunk';
  return '';
}

/**
 * A448 (issue 475): is the path's stat A the same file as the open descriptor's stat B? On POSIX the inode and device must agree, exactly (A439: a file swapped in between the
 * check and the open is refused). On Windows an lstat and an fstat of one file did not report the same ino/dev on the runner (the cause is
 * not shown; likely libuv reports another volume serial or file id through the path than through the handle), so there the size and the mtime must agree; the caller has compared the real paths already, and the bytes read through the descriptor are what is judged.
 * @param {{ ino: number, dev: number, size: number, mtimeMs: number } | null} a @param {{ ino: number, dev: number, size: number, mtimeMs: number }} b @param {string} platform
 */
export function sameOpenedFile(a, b, platform) {
  if (a === null) return false;
  if (platform === 'win32') return a.size === b.size && a.mtimeMs === b.mtimeMs;
  return a.ino === b.ino && a.dev === b.dev;
}

/**
 * A438: validate the reviewer's mutation diff P (repository-relative or absolute) and copy it into MUTANT_DIFFS. P must be a regular file (not a link) whose real path is inside the
 * run folder and outside MUTANT_DIFFS, at most MUTANT_DIFF_MAX bytes, UTF-8 text without a NUL byte, and a diff of FILE only (`mutantDiffProblem`). The copy's name carries the
 * content's sha (`<unit>-<mutant-id>-<sha12>.diff`), so a re-record with other content is a NEW file and a written copy is never rewritten (a hashed artifact stays immutable);
 * an existing copy of that name with other bytes is refused, never replaced. Returns the ledger value `<run-relative path>@<sha256>`.
 * @param {Context} ctx @param {string} id @param {string} p @param {string} file @param {string} unit @param {string} mid
 */
function recordDiff(ctx, id, p, file, unit, mid) {
  const dir = runDir(ctx, id);
  let realDir; try { realDir = realpathSync(dir); } catch { fail(`mutant-record: the run folder of ${id} does not exist`); }
  const full = path.resolve(ctx.root, p);
  let st; try { st = lstatSync(full); } catch { fail(`mutant-record: --diff ${p} does not exist`); }
  if (!st.isFile()) fail(`mutant-record: --diff ${p} is not a regular file (a link or a folder is refused)`);
  let real; try { real = realpathSync(full); } catch { fail(`mutant-record: --diff ${p} cannot be resolved`); }
  const inRun = real.startsWith(`${realDir}${path.sep}`);
  if (!inRun || real.startsWith(`${realDir}${path.sep}${MUTANT_DIFFS.split('/').join(path.sep)}${path.sep}`)) fail(`mutant-record: --diff ${p} must be inside the run folder .agents/runs/${id}/ (your scratch or evidence folder), not in ${MUTANT_DIFFS}/`);
  if (st.size > MUTANT_DIFF_MAX) fail(`mutant-record: --diff ${p} is larger than ${MUTANT_DIFF_MAX} bytes; a mutation diff is a few lines`);
  // read through a descriptor that does not follow a link, and judge the bytes read, not the earlier stat
  // A439: O_NONBLOCK so a FIFO swapped in after the lstat cannot block the open; O_NOFOLLOW so a link swapped in is not followed; then the descriptor must still be a regular
  // file and the path must still resolve inside the run folder to that same file (a parent folder swapped for a link between the check and the open)
  const fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let buf;
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) fail(`mutant-record: --diff ${p} is not a regular file (a link or a folder is refused)`);
    let again = ''; try { again = realpathSync(full); } catch { again = ''; }
    let ast = null; try { ast = lstatSync(again); } catch { ast = null; }
    if (again !== real || !sameOpenedFile(ast, fst, process.platform)) fail(`mutant-record: --diff ${p} changed while it was read; nothing is recorded`);
    buf = Buffer.alloc(MUTANT_DIFF_MAX + 1);
    let n = 0; let r;
    while (n < buf.length && (r = readSync(fd, buf, n, buf.length - n, null)) > 0) n += r;
    buf = buf.subarray(0, n);
  } finally { closeSync(fd); }
  if (buf.length > MUTANT_DIFF_MAX) fail(`mutant-record: --diff ${p} is larger than ${MUTANT_DIFF_MAX} bytes; a mutation diff is a few lines`);
  let text = '';
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = '\0'; }
  if (text.includes('\0')) fail(`mutant-record: --diff ${p} is not text (a NUL byte or invalid UTF-8)`);
  const why = mutantDiffProblem(text, file);
  if (why !== '') fail(`mutant-record: --diff ${p}: ${why}`);
  const sum = sha256(buf);
  const safe = (/** @type {string} */ s) => s.replace(/[^A-Za-z0-9._-]/g, '_');
  const rel = `${MUTANT_DIFFS}/${safe(unit)}-${safe(mid)}-${sum.slice(0, 12)}.diff`;
  const dest = `${dir}/${rel}`;
  mkdirSync(path.dirname(dest), { recursive: true });
  if (!realpathSync(path.dirname(dest)).startsWith(`${realDir}${path.sep}`)) fail(`mutant-record: ${MUTANT_DIFFS}/ resolves outside the run folder; nothing is copied`);
  let have = null; try { have = lstatSync(dest); } catch { have = null; }
  if (have !== null) {
    if (!have.isFile() || sha256File(dest) !== sum) fail(`mutant-record: ${rel} exists with other content; a recorded diff is never rewritten (remove nothing, tell the lead)`);
  } else writeFileSync(dest, buf, { flag: 'wx' });
  return `${rel}@${sum}`;
}

/**
 * A433 (issue 447 AC-2): the reviewer's recorded mutants as one table, the latest row of each (file, unit, mutant): `<file> <unit> <mutant-id> <killed|survived> <class> <now>`, where NOW is
 * `current` when the product file and every file the task owns are unchanged since the row (the same key, `mutantKey`), `changed` when they changed (the result must be re-run), `-` for a
 * row of an earlier version without its file. The implementer replays the same mutants on its copy (`build-record <ID> mutant-copy`) and checks a fix round before it is submitted.
 * @param {Context} ctx @param {string} id @returns {string[]}
 */
export function mutantListLines(ctx, id) {
  /** @type {Map<string, MutantRow>} */ const latest = new Map();
  for (const r of results(ctx, id)) latest.set(`${r.file} ${r.unit} ${r.id}`, r);
  const rows = [...latest.values()].sort((a, b) => (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  /** @type {Map<string, string>} */ const keyNow = new Map();
  const now0 = (/** @type {string} */ f) => {
    if (f === '') return '';
    if (!keyNow.has(f)) { let k = ''; try { k = mutantKey(ctx, id, f); } catch { k = ''; } keyNow.set(f, k); }
    return keyNow.get(f) ?? '';
  };
  const runRel = path.relative(ctx.root, runDir(ctx, id)).split(path.sep).join('/');
  // A438: the recorded diff, checked against its sealed sha each time (a copy that no longer matches is reported, never trusted)
  const diffCol = (/** @type {MutantRow} */ r) => (r.diff === '' ? 'diff missing' : `diff=${runRel}/${r.diff} sha=${r.diffSha.slice(0, 12)}${diffState(`${runDir(ctx, id)}/${r.diff}`, r.diffSha)}`);
  const lines = rows.map((r) => `${r.file === '' ? '-' : r.file} ${r.unit} ${r.id} ${r.result} ${r.cls} ${r.file === '' ? '-' : now0(r.file) === r.key ? 'current' : 'changed'} ${diffCol(r)}`);
  return [`MUTANTS: ${rows.length} recorded by the tests reviewer (file unit mutant-id result class now diff); now=changed: the product file or a file of the task changed since, run that mutant again; diff=PATH: replay it in the copy (build-record ${id} mutant-copy) with \`git -C ${runRel}/${MUTANT_COPY_DIR} apply ../../<PATH without ${runRel}/>\` and run the covering tests there`, ...lines];
}

/**
 * The lines of the summary. A379: the units with a result on a security-relevant file (its key is in SECURITY) come first, marked `(security-relevant)`; byte order inside each group.
 * @param {Array<{ unit: string, result: string, cls: string, key?: string }>} rows @param {Set<string>} [security] the current keys of the task's security-relevant files
 */
export function summarize(rows, security = new Set()) {
  /** @type {Map<string, { killed: number, survived: number, newClass: number, sec: boolean }>} */ const units = new Map();
  for (const r of rows) {
    const u = units.get(r.unit) ?? { killed: 0, survived: 0, newClass: 0, sec: false };
    if (r.result === 'survived') u.survived++; else u.killed++;
    if (r.cls === 'new') u.newClass++;
    if (r.key !== undefined && security.has(r.key)) u.sec = true;
    units.set(r.unit, u);
  }
  const get = (/** @type {string} */ n) => /** @type {{ killed: number, survived: number, newClass: number, sec: boolean }} */ (units.get(n));
  const sorted = [...units.keys()].sort();
  const names = [...sorted.filter((n) => get(n).sec), ...sorted.filter((n) => !get(n).sec)];
  const lines = names.map((n) => { const u = get(n); return `unit ${n}${u.sec ? ' (security-relevant)' : ''}: ${u.killed + u.survived} run, ${u.killed} killed, ${u.survived} survived${u.newClass ? `, ${u.newClass} of class new` : ''}`; });
  const open = names.filter((n) => get(n).survived > 0);
  const closed = names.filter((n) => get(n).survived === 0);
  const nw = rows.filter((r) => r.cls === 'new' && r.result === 'survived').length;
  lines.push(`ADEQUACY: ${closed.length} unit(s) closed${closed.length ? ` (${closed.join(', ')})` : ''}; ${open.length} with survivors${open.length ? ` (${open.join(', ')})` : ''}; ${nw} survivor(s) found by widening the mutant set, labelled \`new class\`, not new findings`);
  return lines;
}

/**
 * The TIME line of the summary (A379, A402): the minutes of mutant work in the tests reviewer's own dispatches of this loop by the control plane's clock, against the minutes cap.
 * @param {Context} ctx @param {string} dir @param {number} nowEpoch
 */
export function timeLine(ctx, dir, nowEpoch) {
  const c = testReviewClock(ctx, dir, nowEpoch); const cap = testReviewMinutesCap(ctx, dir);
  if (c.start === null) return `TIME: not recorded (no test review dispatch or mutant result is in the ledger since the last reopen or REVIEW_TESTS pass; the minutes cap of ${cap} is not counted and the round cap still holds)`;
  const m = Math.floor(c.seconds / 60);
  return `TIME: ${m} of ${cap} minutes of mutant work in the tests reviewer's own dispatches of this loop (from ledger row ${c.seq}; other roles, waits, repeats, timing runs and diff reading are not counted)${m >= cap ? '; the minutes cap is used: start no more mutants, list the criteria left without a claim mutant in scope.diff.not_mutated (reason time cap), a failing REVIEW_TESTS stops the loop' : ''}`;
}

/** The current keys of the task's security-relevant owned files (A379). @param {Context} ctx @param {string} id */
function securityKeys(ctx, id) {
  const globs = securityGlobs(ctx);
  /** @type {Set<string>} */ const out = new Set();
  for (const [p] of taskOwnedPaths(ctx, runDir(ctx, id))) {
    if (securityGlobOf(p, globs) === '') continue;
    try { out.add(mutantKey(ctx, id, p)); } catch { /* a removed or odd path has no key: nothing to order by */ }
  }
  return out;
}

/** A433: the plan's `per_unit` cap of the tests review, or null when the plan states none. @param {Context} ctx @param {string} dir */
function perUnitCap(ctx, dir) { return parseReviewBudget(fileText(ctx, `${dir}/PLAN.md`) ?? '').perUnit; }

/** `build-record ID mutant-known|mutant-record|mutant-summary|mutant-list ...` @param {Context} ctx @param {string} id @param {string} op @param {string[]} args @returns {number} */
export function mutantCommand(ctx, id, op, args) {
  const dir = runDir(ctx, id);
  if (!gatesEnforced(ctx, dir)) fail(`${op} needs the lifecycle_gates policy (the results are rows of the sealed ledger)`);
  if (op === 'mutant-summary') {
    if (args.length !== 0) fail('usage: agent.sh build-record <ID> mutant-summary');
    // each (unit, mutant) counts once, by its latest row: a mutant re-run after a change of the code or the tests replaces the older result
    /** @type {Map<string, { unit: string, result: string, cls: string, key: string }>} */ const latest = new Map();
    for (const r of results(ctx, id)) latest.set(`${r.unit}/${r.id}`, r);
    for (const l of summarize([...latest.values()], securityKeys(ctx, id))) ctx.out(`${l}\n`);
    const pu = perUnitCap(ctx, dir);
    if (pu !== null) ctx.out(`PER UNIT: at most ${pu} mutants per unit (PLAN ## Test review budget per_unit, A433); a unit at its cap takes no further mutant\n`);
    ctx.out(`${timeLine(ctx, dir, now().epoch)}\n`);
    return 0;
  }
  if (op === 'mutant-list') {
    if (args.length !== 0) fail('usage: agent.sh build-record <ID> mutant-list');
    for (const l of mutantListLines(ctx, id)) ctx.out(`${l}\n`);
    return 0;
  }
  if (op === 'mutant-known') {
    if (args.length !== 2) fail('usage: agent.sh build-record <ID> mutant-known <file> <mutant-id>');
    checkMutantField(args[1], 'mutant id', 100);
    const key = mutantKey(ctx, id, args[0]);
    const have = results(ctx, id).filter((r) => r.key === key && r.id === args[1]).pop();
    ctx.out(have ? `KNOWN ${have.result} ${have.unit}: this product file and these tests already ran this mutant, run nothing and spend no budget\n` : 'NEW\n');
    return 0;
  }
  // mutant-record
  if (ctx.role !== 'reviewer') fail(`mutant-record is the reviewer's (the role of REVIEW_TESTS); this is ${ctx.role}`);
  const pos = []; let unit = '-'; let cls = 'base'; let diff = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--unit') unit = args[++i] ?? ''; else if (args[i] === '--class') cls = args[++i] ?? ''; else if (args[i] === '--diff') diff = args[++i] ?? ''; else pos.push(args[i]);
  }
  if (pos.length !== 3 || !['killed', 'survived'].includes(pos[2]) || !['base', 'new'].includes(cls) || diff === '') fail('usage: agent.sh build-record <ID> mutant-record <file> <mutant-id> killed|survived [--unit U] [--class base|new] [--diff PATH]');
  checkMutantField(pos[1], 'mutant id', 100);
  checkMutantField(unit, 'unit', 100);
  const key = mutantKey(ctx, id, pos[0]);
  // A433 (issue 447 AC-1): the plan's per-unit cap of the whole-unit sweep, counted by the control plane over the distinct mutants recorded for the unit (a re-run of one is no new mutant)
  const pu = perUnitCap(ctx, dir);
  if (pu !== null && unit !== '-') {
    const ids = new Set(results(ctx, id).filter((r) => r.unit === unit).map((r) => r.id));
    if (!ids.has(pos[1]) && ids.size >= pu) fail(`unit ${unit} has used its ${pu} mutants (PLAN ## Test review budget per_unit): run no further mutant of it; list what is left in scope.diff.not_examined with the reason per-unit budget`);
  }
  const d = diff === null ? '' : recordDiff(ctx, id, diff, pos[0], unit, pos[1]);
  led(ctx, id, 'mutant-result', '-', '-', `key=${key} id=${pos[1]} unit=${unit} result=${pos[2]} class=${cls} file=${pos[0]}${d === '' ? '' : ` diff=${d}`}`);
  ctx.out(`recorded ${pos[2]} ${pos[1]} (unit ${unit})${d === '' ? '' : `, diff ${d.split('@')[0]}`}\n`);
  return 0;
}

/** The counter's reserved slots include interrupted attempts. @param {string} dir */
export function spentMutationSlots(dir) {
  return readMutationSlots(dir) ?? 0n;
}

/** @param {string} dir @returns {bigint | null} */
export function readMutationSlots(dir) {
  try {
    const file = path.join(dir, 'reviews/test-trust/tests/mutants.count');
    if (!lstatSync(file).isFile() || realpathSync(file) !== path.join(realpathSync(dir), 'reviews', 'test-trust', 'tests', 'mutants.count')) return null;
    const text = readFileSync(file, 'utf8').trim();
    return /^\d+$/.test(text) ? BigInt(text) : null;
  } catch { return null; }
}

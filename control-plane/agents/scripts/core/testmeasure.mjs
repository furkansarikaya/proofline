// @ts-check
// Test speed and determinism, the measurement (issue 265 package B, A275): the duration per test from the GREEN evidence (AC-3), the budgets by test kind
// (AC-4) and the double run of the new and changed tests (AC-5). Everything here is a function of its inputs: the durations are the numbers the GREEN
// recorder stored (read from the runner's own output, never an estimate), the budgets come from config.yaml and the plan, and the double run takes its
// runner as a parameter (it returns the exit status and the milliseconds), so the tolerance maths is tested with no real test and no real clock.
// Shared rule 3: no ecosystem name is read here. The only ecosystem facts are the `test_retry` rules of ecosystems.json (file glob, line pattern, text).
import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { monoMs } from './clock.mjs';
import { ecosystemRows, trustedDefinitionData } from './ecodata.mjs';
import { createHash } from 'node:crypto';
import { patchManifest, taskPatchFingerprint } from './gates.mjs';
import { git, headSha } from './git.mjs';
import { listNames, verifySeal } from './ledger.mjs';
import * as proc from './proc.mjs';
import { evidenceTargets, fieldOf, fileLines, fileText, ledgerLines, ledgerRows, sectionValue, textLines } from './records.mjs';
import { planVerificationCommands, reproduceAllowed } from './resultutil.mjs';
import { runDir } from './runs.mjs';
import { workerEvidenceBound } from './evidencecarry.mjs';
import { acceptedPlanHashes } from './siblingscope.mjs';
import { asciiLower, pathMatches } from './shellglob.mjs';
import { importedModules, runFiles, testTitles } from './greenrun.mjs';
import { claimedBy, scanRules } from './waitscan.mjs';
import { tmScaleMilli, verifyCommandTimeout } from './timeouts.mjs';
import { projectCommandEnv } from './commandenv.mjs';
import { fsAt } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */
/** @typedef {import('./config.mjs').Config} Config */

export const KINDS = ['unit', 'integration', 'e2e'];

/**
 * The defaults of `test_budgets.<kind>.test_ms|suite_ms` and `test_stability.ratio|floor_ms`, taken from a measurement of this repository's own suites
 * (A275 holds the table). config.yaml carries the same numbers; a test pins the two together. Milliseconds, before timeouts.scale.
 */
export const DEFAULTS = {
  unit: { test_ms: 2000, suite_ms: 30000 },
  integration: { test_ms: 10000, suite_ms: 120000 },
  e2e: { test_ms: 60000, suite_ms: 600000 },
  stability: { ratio: 4, floor_ms: 2000 },
  default_kind: 'unit',
};

// ---- the recorded durations -------------------------------------------------------------------------------------------------------

/** `name=ms; name=ms` (the value of the recorder's `test_durations:` line). @param {string} line @returns {Array<{ name: string, ms: number }>} */
export function parseDurations(line) {
  /** @type {Array<{ name: string, ms: number }>} */ const out = [];
  for (const part of line.split(';')) {
    const e = part.trim();
    const i = e.lastIndexOf('=');
    if (i <= 0) continue;
    const ms = Number(e.slice(i + 1));
    if (Number.isFinite(ms) && ms >= 0) out.push({ name: e.slice(0, i).trim(), ms });
  }
  return out;
}

/**
 * The GREEN records of a run: their command and their durations. Every GREEN record counts (a later one for the same test replaces the earlier one by name).
 * `genuine` is true when the record's header is the one the recorder writes for this run: this task, phase GREEN, result pass and the plan hash the run is frozen on, or one an in-class sibling refreeze led from (A403) (a hand-edited or foreign file is not).
 * @param {Context} ctx @param {string} id @returns {Array<{ file: string, command: string, durations: Array<{ name: string, ms: number }>, genuine: boolean }>}
 */
export function greenRecords(ctx, id) {
  const dir = runDir(ctx, id);
  const evdir = `${dir}/worker-evidence`;
  // the plan hash the run is frozen on, or (A403) one written before an in-class sibling refreeze: a chain of sealed sibling-scope rows leads from its plan to the frozen one
  const plans = acceptedPlanHashes(ctx, dir);
  // numeric order of the recorder's sequence (GREEN-2 before GREEN-10): "the latest record wins" must not follow the text order
  const seq = (/** @type {string} */ n) => Number(/^GREEN-0*([0-9]+)/.exec(n)?.[1] ?? Number.MAX_SAFE_INTEGER);
  return listNames(evdir, /^GREEN-.*\.yaml$/).sort((a, b) => seq(a) - seq(b) || (a < b ? -1 : a > b ? 1 : 0)).map((n) => {
    const lines = fileLines(ctx, `${evdir}/${n}`);
    const field = (/** @type {string} */ key) => fieldOf(lines, key);
    const genuine = field('task_id') === id && field('phase') === 'GREEN' && field('result') === 'pass'
      && field('evidence_sha256') === sectionValue(ctx, dir, 'freeze', 'evidence_sha256')
      && (workerEvidenceBound(ctx, dir, `${evdir}/${n}`, '', field, plans) || evidenceTargets(lines.find((line) => line.startsWith('target:')) ?? '')
        .some((path) => workerEvidenceBound(ctx, dir, `${evdir}/${n}`, path, field, plans)));
    return { file: n, command: fieldOf(lines, 'command'), durations: parseDurations(fieldOf(lines, 'test_durations')), genuine };
  });
}

/**
 * A423 (issue 430 AC-1): the GREEN records without the names of tests that no longer exist (a test-only fix round split a test and removed the old one). A name of a record is gone only when
 * a later GREEN record of the same command does not report it, and every file that command runs (`runFiles`) is read with certainty by the node:test title scanner (`testTitles`, no computed
 * title) and none of them declares it. Any doubt (a
 * command that names no file the scanner can resolve, a glob it cannot expand, a file it cannot read) keeps every name of that record, so a budget finding is never hidden by a name the
 * scanner could not see, and a test in a file outside the scope that the command still runs keeps its duration.
 * @template {{ command: string, durations: Array<{ name: string, ms: number }> }} G @param {Context} ctx @param {G[]} greens @returns {G[]}
 */
const COMPUTED_TITLE = /(?:^|[^\w$])(?:test|it|t\.test)(?:\.only)?[ \t]*\([ \t\n]*(?!(['"])(?:(?!\1)[^\\\n])*\1[ \t\n]*,)/m;
export function withoutRemovedTests(ctx, greens) {
  /** @type {Map<string, Set<string> | null>} */ const byCommand = new Map();
  /** @param {string} command @returns {Set<string> | null} the declared names, null when in doubt */
  const declaredBy = (command) => {
    const files = runFiles(ctx.root, [command]);
    if (files.length === 0) return null;
    /** @type {Set<string>} */ const declared = new Set();
    for (const f of files) {
      const text = fileText(ctx, fsAt(ctx.root, f));
      if (text === null) return null;
      const titles = testTitles(text);
      // a test whose title is not one plain quoted string (a template, a variable) is invisible to the scanner: then nothing is dropped
      if (titles === null || COMPUTED_TITLE.test(text)) return null;
      for (const k of titles.keys()) declared.add(asciiLower(k.trim()));
    }
    return declared;
  };
  return greens.map((g, i) => {
    // only a name that a LATER record of the very same command no longer reports can be gone (the test was there and the command stopped reporting it): a name the scanner merely
    // does not see (a runner that prefixes a describe title, a test-name format the scanner does not read) is never dropped on its own
    const later = greens.slice(i + 1).filter((x) => x.command === g.command);
    if (later.length === 0) return g;
    const reportedLater = new Set(later.flatMap((x) => x.durations.map((d) => asciiLower(d.name.trim()))));
    if (!byCommand.has(g.command)) byCommand.set(g.command, declaredBy(g.command));
    const declared = byCommand.get(g.command);
    if (declared === null || declared === undefined) return g;
    const kept = g.durations.filter((d) => reportedLater.has(asciiLower(d.name.trim())) || declared.has(asciiLower(d.name.trim())));
    return kept.length === g.durations.length ? g : { ...g, durations: kept };
  });
}

/**
 * THE supersession rule (A336), shared by `measureRun` (the IMPLEMENTED handoff) and the REVIEW_TESTS input, so the two cannot disagree. A GREEN command that is not allowed (not plan-listed, not
 * the pinned project test command) is superseded when EVERY test name its records claim has a duration in a LATER record (ledger order: a higher GREEN-<n> than the last record of that command)
 * whose command is allowed and which `canSupersede` accepts. A command with no recorded duration claims nothing to cover and is never superseded; a command recorded again after the covering record is
 * the latest and is not superseded. Names compare case-insensitively and exactly. Returns command -> the covering records (`GREEN-<n>`), in order.
 * @param {Array<{ file: string, command: string, durations: Array<{ name: string, ms: number }> }>} greens in ledger order
 * @param {(command: string) => boolean} isAllowed @param {(g: { file: string, command: string, durations: Array<{ name: string, ms: number }> }) => boolean} [canSupersede]
 * @returns {Map<string, string[]>}
 */
export function supersededGreens(greens, isAllowed, canSupersede = () => true) {
  const key = (/** @type {string} */ n) => asciiLower(n.trim());
  /** @type {Map<string, string[]>} */ const out = new Map();
  for (const c of new Set(greens.map((g) => g.command).filter((x) => x !== ''))) {
    if (isAllowed(c)) continue;
    let last = -1;
    const left = new Set();
    greens.forEach((g, i) => { if (g.command === c) { last = i; for (const d of g.durations) left.add(key(d.name)); } });
    if (left.size === 0) continue;
    /** @type {string[]} */ const by = [];
    greens.forEach((g, i) => {
      if (i <= last || g.command === '' || !isAllowed(g.command) || !canSupersede(g)) return;
      let used = false;
      for (const d of g.durations) if (left.delete(key(d.name))) used = true;
      if (used) by.push(g.file.replace(/\.yaml$/, ''));
    });
    if (left.size === 0) out.set(c, by);
  }
  return out;
}

/**
 * The test names (as the earliest record spelled them) of a not-allowed GREEN command that no later accepted record with an allowed command gives a duration to (A336): what the implementer must record again.
 * @param {Array<{ file: string, command: string, durations: Array<{ name: string, ms: number }> }>} greens @param {string} command @param {(command: string) => boolean} isAllowed @param {(g: { file: string, command: string, durations: Array<{ name: string, ms: number }> }) => boolean} [canSupersede]
 * @returns {string[]}
 */
export function uncoveredTests(greens, command, isAllowed, canSupersede = () => true) {
  const key = (/** @type {string} */ n) => asciiLower(n.trim());
  /** @type {Map<string, string>} */ const left = new Map();
  let last = -1;
  greens.forEach((g, i) => { if (g.command === command) { last = i; for (const d of g.durations) if (!left.has(key(d.name))) left.set(key(d.name), d.name.trim()); } });
  greens.forEach((g, i) => { if (i > last && g.command !== '' && isAllowed(g.command) && canSupersede(g)) for (const d of g.durations) left.delete(key(d.name)); });
  return [...left.values()];
}

/** The GREEN files that an evidence-only repair (A325) recorded: the control plane's own re-run, never a record that can supersede an earlier command. @param {Context} ctx @param {string} id @returns {Set<string>} */
function repairRecordFiles(ctx, id) {
  /** @type {Set<string>} */ const out = new Set();
  for (const r of ledgerRows(ctx, runDir(ctx, id), 'evidence-repair')) for (const n of (/(?:^| )records=(\S*)/.exec(r.detail)?.[1] ?? '').split(',')) if (n !== '') out.add(`${n}.yaml`);
  return out;
}

/** Which GREEN records may supersede an earlier command: genuine headers, and not a repair row's record. @param {Context} ctx @param {string} id @returns {(g: { file: string, genuine?: boolean }) => boolean} */
export function supersederFilter(ctx, id) {
  const repaired = repairRecordFiles(ctx, id);
  return (g) => g.genuine === true && !repaired.has(g.file);
}

// ---- the plan: test kinds and budgets -------------------------------------------------------------------------------------------------

/** The bullet of a `## Tests` line that the plan reads: marker, space, `AC-n:` (the validator reads the same predicate). */
export const reTestBullet = /^\s*[-*]\s+AC-\d+:/i;

/** A separator: a spaced em dash, en dash, `--` or hyphen. The control plane reads PLAN.md as a byte string (latin1, one char per byte), so the dashes also come as their UTF-8 bytes (E2 80 94, E2 80 93); the JS-string form is kept for callers that pass decoded text. */
const reSeparator = /^ (—|–|\u00e2\u0080\u0094|\u00e2\u0080\u0093|--|-) /;

/**
 * Scan a `## Tests` bullet once, left to right (A343): a double quote that opens first reads the quoted name to its closing quote, backticks inside included; a backtick span that opens first is code, quotes inside it are ignored;
 * the first dash separator (em dash, en dash, `--` or a spaced hyphen) outside both ends the names. The bullet is a code-span file, a quoted test name, a dash and what it asserts, then `(test_kind: ...)`; a quoted value in what it asserts is data.
 * An identical copy lives in skills/plan-contract/scripts/validate-plan.mjs (a skill is installable alone); a test compares them.
 * @param {string} line @param {number} from after the bullet marker and the `AC-n:` label @returns {{ names: string[], end: number }} the quoted names before the separator and where the description starts (line end when none)
 */
function scanTestBullet(line, from) {
  const names = [];
  let quoted = false, open = -1;
  for (let i = from; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (open < 0) open = i; else if (i > open + 1) { names.push(line.slice(open + 1, i)); open = -1; } else open = i;
      quoted = open >= 0;
    } else if (c === '`' && !quoted) {
      let n = 1; while (line[i + n] === '`') n++;
      let close = -1;
      for (let j = i + n; j < line.length;) {
        if (line[j] !== '`') { j++; continue; }
        let m = 1; while (line[j + m] === '`') m++;
        if (m === n) { close = j + m; break; }
        j += m;
      }
      if (close >= 0) i = close - 1; else i += n - 1;
    } else if (c === ' ' && !quoted && reSeparator.test(line.slice(i, i + 5))) return { names, end: i };
  }
  return { names, end: line.length };
}

/**
 * `## Tests` bullets with their `test_kind` and the quoted test names, and `## Test budgets` (`default` or numbers) of a PLAN.md.
 * @param {string} plan @returns {{ names: Array<{ name: string, kind: string }>, budgets: Map<string, { test: number, suite: number } | 'default'> }}
 */
export function planKinds(plan) {
  /** @type {Array<{ name: string, kind: string }>} */ const names = [];
  /** @type {Map<string, { test: number, suite: number } | 'default'>} */ const budgets = new Map();
  let sec = '';
  for (const l of textLines(plan)) {
    if (l.startsWith('## ')) { sec = l.slice(3).trim(); continue; }
    if (sec === 'Tests') {
      const k = /\btest_kind:\s*([A-Za-z0-9_-]+)/.exec(l);
      if (!k || !KINDS.includes(k[1]) || !reTestBullet.test(l)) continue;
      const from = reTestBullet.exec(l)?.[0].length ?? 0;
      // names are the quoted strings before the first dash, outside code spans (A343: `whisper("Hello")` in a code span is code, not a test name). A bullet that names none before a dash reads every quoted string (a test is never hidden from
      // measurement by a dash placed first, A316). A bullet with NO dash and no quoted name takes no name at all: its whole text is the assertion, and the contract (validate-plan, A343) refuses it at FREEZE.
      const scan = scanTestBullet(l, from);
      const end = scan.end;
      let found = scan.names.filter((n) => n.trim() !== '');
      if (found.length === 0 && end < l.length) found = [...l.slice(end).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      for (const n of found) names.push({ name: asciiLower(n.trim()), kind: k[1] });
    } else if (sec === 'Test budgets') {
      const m = /^\s*-\s*([A-Za-z0-9_-]+):\s*(.*)$/.exec(l);
      if (!m || !KINDS.includes(m[1])) continue;
      const v = m[2].trim();
      const b = /^test (\d+) ms; suite (\d+) ms$/.exec(v);
      if (b) budgets.set(m[1], { test: Number(b[1]), suite: Number(b[2]) });
      else if (v === 'default') budgets.set(m[1], 'default');
    }
  }
  return { names, budgets };
}

/** The kind of a recorded test: the plan bullet that quotes its name (equal, or one contains the other), else the configured default kind. @param {string} name @param {Array<{ name: string, kind: string }>} names @param {string} fallback */
export function kindOf(name, names, fallback) {
  return planKindOf(name, names) ?? fallback;
}

/** The plan's kind of a recorded test, or null when no `## Tests` bullet quotes it. @param {string} name @param {Array<{ name: string, kind: string }>} names */
export function planKindOf(name, names) {
  const n = asciiLower(name.trim());
  const exact = names.find((x) => x.name === n);
  if (exact) return exact.kind;
  const part = names.find((x) => x.name !== '' && (n.includes(x.name) || x.name.includes(n)));
  return part ? part.kind : null;
}

// ---- A414 (issue 409 AC-5): the kind of a test no plan line names -------------------------------------------------------------------------

/** The key of a test name in a kind record: sha256 of the trimmed, lower-case name. @param {string} name */
export const kindNameKey = (name) => createHash('sha256').update(Buffer.from(asciiLower(name.trim()), 'latin1')).digest('hex');

/**
 * The lead's kind records of a run (`agent.sh build-record <ID> kind <kind> "<test name>"`): sealed `test-kind` rows `kind=<kind> name_sha=<sha256> name=<name>`, the last one per
 * name winning. They change neither the plan nor its approval; the lead writes them, never the implementer whose test it is (`build-record kind` is lead-only).
 * @param {Context} ctx @param {string} id @returns {Map<string, string>} name key -> kind
 */
export function kindRecords(ctx, id) {
  /** @type {Map<string, string>} */ const out = new Map();
  for (const r of ledgerRows(ctx, runDir(ctx, id), 'test-kind')) {
    const m = /^kind=([a-z0-9]+) name_sha=([0-9a-f]{64})( |$)/.exec(r.detail);
    if (m && KINDS.includes(m[1])) out.set(m[2], m[1]);
  }
  return out;
}

/** A file named literally in a command: a relative path inside the project, no `..` segment, no shell character. @param {string} w */
const literalPath = (w) => /^[A-Za-z0-9_./@+-]+$/.test(w) && !w.startsWith('/') && !w.split('/').includes('..');

/**
 * The kind a GREEN command gives its tests from the files it names (A414): `e2e` when the command names at least one test file of the project literally and EVERY file it names
 * imports a browser-test library of its ecosystem (`browser_test.names` of ecosystems.json; the exact module or a subpath of it, read from code tokens, never a word in a string or
 * a comment); '' otherwise (an npm script or another command that names no file infers nothing: the lead's kind record or the default kind applies).
 * @param {Context} ctx @param {string} command
 */
export function commandKind(ctx, command) {
  return ctx.once(`cmd-kind:${command}`, () => {
    const rows = ecosystemRows(ctx) ?? [];
    const rules = scanRules(rows);
    const files = [...new Set(command.split(/[ \t]+/).map((w) => w.replace(/^(['"])(.*)\1$/, '$2')).filter((w) => literalPath(w) && /\.[A-Za-z0-9]+$/.test(w) && isRegular(fsAt(ctx.root, w))))];
    if (files.length === 0) return '';
    for (const f of files) {
      const ecos = claimedBy(f, rules).map((r) => r.id);
      const libs = rows.filter((r) => ecos.includes(r[0]) && r[1] === 'browser_test.names').map((r) => r[2]).filter((x) => x !== '');
      if (libs.length === 0) return '';
      let text; try { const b = readFileSync(fsAt(ctx.root, f)); if (b.length > 2 * 1024 * 1024) return ''; text = b.toString('utf8'); } catch { return ''; }
      const mods = importedModules(text);
      if (mods === null || ![...mods].some((m) => libs.some((l) => m === l || m.startsWith(`${l}/`)))) return '';
    }
    return 'e2e';
  });
}

/** @param {string | Buffer} p */
function isRegular(p) { try { return lstatSync(p).isFile(); } catch { return false; } }

// ---- A414 (issue 409 AC-3, AC-4): a budget the base commit is over too ---------------------------------------------------------------------

/** The margin of AC-3 and AC-4 (the user's decision): a change slower than the base by MORE than 20% AND by at least 200 ms blocks. */
export const BASE_MARGIN = { ratio: 1.2, ms: 200 };

/**
 * The verdict of a test over its budget in the change, given its time on the base commit under the same command: `info` when the base is at or over the budget too and the change
 * is not both more than 20% and at least 200 ms slower than the base; `blocking` otherwise (under budget on the base, a real slow-down, or no base time). Several runs are paired
 * by index and every pair must be `info` (the safe side). @param {number} budget @param {number[]} change @param {number[]} base @returns {'info' | 'blocking'}
 */
export function baseVerdict(budget, change, base) {
  if (change.length === 0 || change.length !== base.length) return 'blocking';
  for (let i = 0; i < change.length; i++) {
    const c = change[i]; const b = base[i];
    if (!(Number.isFinite(c) && Number.isFinite(b)) || !(b >= budget)) return 'blocking';
    // integer microseconds, so 20% is compared exactly (c * 5 > b * 6), not through a binary 1.2
    const cu = Math.round(c * 1000); const bu = Math.round(b * 1000);
    if (cu * 5 > bu * 6 && cu - bu >= BASE_MARGIN.ms * 1000) return 'blocking';
  }
  return 'info';
}

/**
 * The base measurement of a run (`agent.sh build-record <ID> base`): the per-test durations of the configured test command(s) run on `repository.base_sha` in a separate
 * export, kept as `base-measure.tsv` (`<command>\t<lower-case test name>\t<ms>`) and bound by the sealed `base-measure` row (`file=base-measure.tsv@<sha256> base=<sha>`). A name
 * reported twice under one command is ambiguous and dropped. Empty when there is no row or the file does not hash to it. @param {Context} ctx @param {string} id
 * @returns {{ base: string, times: Map<string, number> }} key `<command>\0<lower-case name>`
 */
export function baseDurations(ctx, id) {
  const dir = runDir(ctx, id);
  /** @type {Map<string, number>} */ const times = new Map();
  const row = ledgerRows(ctx, dir, 'base-measure').pop();
  const m = row === undefined ? null : /^file=base-measure\.tsv@([0-9a-f]{64}) base=([0-9a-f]{7,64})( |$)/.exec(row.detail);
  if (m === null) return { base: '', times };
  // a base measured for another base commit than the run's current one is stale: no base time, the finding stays blocking
  if (sectionValue(ctx, dir, 'repository', 'base_sha') !== m[2]) return { base: '', times };
  let raw; try { raw = readFileSync(`${dir}/base-measure.tsv`); } catch { return { base: '', times }; }
  if (createHash('sha256').update(raw).digest('hex') !== m[1]) return { base: '', times };
  /** @type {Set<string>} */ const dup = new Set();
  for (const l of raw.toString('latin1').split('\n')) {
    const p = l.split('\t');
    if (p.length !== 3 || !/^[0-9]+(\.[0-9]+)?$/.test(p[2])) continue;
    const k = `${p[0]}\0${asciiLower(p[1].trim())}`;
    if (times.has(k)) dup.add(k); else times.set(k, Number(p[2]));
  }
  for (const k of dup) times.delete(k);
  return { base: m[2], times };
}

// ---- budgets (AC-4) -----------------------------------------------------------------------------------------------------------------

/** @param {string} v @param {number} def */
function wholeMs(v, def) { return /^[0-9]+$/.test(v) && Number(v) >= 1 ? Number(v) : def; }
/** @param {number} ms @param {Config} cfg timeouts.scale applied, rounded up */
function scaled(ms, cfg) { return Math.ceil((ms * tmScaleMilli(cfg)) / 1000); }

/**
 * The budget of each kind in milliseconds, after timeouts.scale. Precedence: the plan's `## Test budgets` line with numbers, then config.yaml
 * (`test_budgets.<kind>.test_ms|suite_ms`), then the built-in default. A plan line `default` means the configured budget.
 * @param {Config} cfg @param {Map<string, { test: number, suite: number } | 'default'>} planBudgets
 * @returns {Record<string, { test: number, suite: number, source: 'plan' | 'config' }>}
 */
export function budgetTable(cfg, planBudgets) {
  /** @type {Record<string, { test: number, suite: number, source: 'plan' | 'config' }>} */ const out = {};
  for (const k of KINDS) {
    const d = /** @type {{ test_ms: number, suite_ms: number }} */ (/** @type {any} */ (DEFAULTS)[k]);
    const p = planBudgets.get(k);
    if (p && p !== 'default') out[k] = { test: scaled(p.test, cfg), suite: scaled(p.suite, cfg), source: 'plan' };
    else out[k] = { test: scaled(wholeMs(cfg.get(`test_budgets.${k}.test_ms`, ''), d.test_ms), cfg), suite: scaled(wholeMs(cfg.get(`test_budgets.${k}.suite_ms`, ''), d.suite_ms), cfg), source: 'config' };
  }
  return out;
}

/** The kind a test without a plan bullet gets. @param {Config} cfg */
export function defaultKind(cfg) { const v = cfg.get('test_budgets.default_kind', DEFAULTS.default_kind); return KINDS.includes(v) ? v : DEFAULTS.default_kind; }

/** The duration as text: 0.42 ms, 12 ms. @param {number} ms */
export const fmtMs = (ms) => `${Number(ms.toFixed(2))} ms`;

/**
 * The tests with their kind and the budget findings. A test over its test budget is a finding that names the test and its measured duration; the sum of the
 * durations of one kind over its suite budget is a finding of the suite.
 * A414: a test no plan line names takes the kind of the lead's record, else of the files its command names (`commandKind`), else the default kind (`opt.kinds`, `opt.commandKind`);
 * a test over its budget that the base commit runs at or over the budget under the same command, and not slower by the margin, is an `info` line (`BASE-OVER`), not a finding (`opt.base`).
 * @param {Array<{ name: string, ms: number, command?: string }>} durations @param {Array<{ name: string, kind: string }>} names @param {Config} cfg
 * @param {Map<string, { test: number, suite: number } | 'default'>} planBudgets
 * @param {{ walls?: Map<string, number>, parallelCommands?: Set<string>, kinds?: Map<string, string>, commandKind?: (command: string) => string, base?: { base: string, times: Map<string, number> } }} [opt]
 * @returns {{ tests: Array<{ name: string, kind: string, ms: number, kindSource: string }>, findings: string[], info: string[], table: ReturnType<typeof budgetTable> }}
 */
export function budgetCheck(durations, names, cfg, planBudgets, opt = {}) {
  const table = budgetTable(cfg, planBudgets);
  const fb = defaultKind(cfg);
  /** @type {Map<string, { name: string, kind: string, ms: number, kindSource: string, command: string }>} */ const byName = new Map();
  for (const d of durations) {
    const pk = planKindOf(d.name, names);
    const rk = pk === null ? opt.kinds?.get(kindNameKey(d.name)) : undefined;
    const ck = pk === null && rk === undefined && d.command !== undefined && opt.commandKind ? opt.commandKind(d.command) : '';
    const [kind, kindSource] = pk !== null ? [pk, 'plan'] : rk !== undefined ? [rk, 'lead record'] : ck !== '' ? [ck, 'command files'] : [fb, 'default'];
    byName.set(d.name, { name: d.name, kind, ms: d.ms, kindSource, command: d.command ?? '' });
  }
  const tests = [...byName.values()].map((t) => ({ name: t.name, kind: t.kind, ms: t.ms, kindSource: t.kindSource }));
  /** @type {string[]} */ const findings = [];
  /** @type {string[]} */ const info = [];
  /** @type {Record<string, { sum: number, n: number }>} */ const suites = {};
  /** @type {Map<string, Map<string, number>>} */ const parallelSums = new Map();
  for (const t of byName.values()) {
    const b = table[t.kind];
    const suite = suites[t.kind] ??= { sum: 0, n: 0 };
    if (opt.parallelCommands?.has(t.command)) {
      const sums = parallelSums.get(t.kind) ?? new Map();
      sums.set(t.command, (sums.get(t.command) ?? 0) + t.ms);
      parallelSums.set(t.kind, sums);
    } else suite.sum += t.ms;
    suites[t.kind].n++;
    if (!(t.ms > b.test)) continue;
    const bt = t.command === '' ? undefined : opt.base?.times.get(`${t.command}\0${asciiLower(t.name.trim())}`);
    if (bt !== undefined && baseVerdict(b.test, [t.ms], [bt]) === 'info') info.push(`BASE-OVER test "${t.name}" (${t.kind}) took ${fmtMs(t.ms)}, over its ${b.test} ms test budget (${b.source}), and ${fmtMs(bt)} on the base commit ${(opt.base?.base ?? '').slice(0, 12)} under the same command \`${t.command}\`: not slower than the base by more than 20% and 200 ms (info, does not block)`);
    else findings.push(`BUDGET test "${t.name}" (${t.kind}) took ${fmtMs(t.ms)}, over its ${b.test} ms test budget (${b.source})`);
  }
  for (const k of KINDS) {
    const s = suites[k];
    for (const [command, sum] of parallelSums.get(k) ?? []) {
      s.sum += Math.min(sum, opt.walls?.get(command) ?? Infinity);
    }
    if (s && s.sum > table[k].suite) findings.push(`BUDGET suite ${k} took ${fmtMs(s.sum)} for ${s.n} test(s), over its ${table[k].suite} ms suite budget (${table[k].source})`);
  }
  return { tests, findings, info, table };
}

// ---- stability: the double run (AC-5) -----------------------------------------------------------------------------------------------

/** @param {Config} cfg @returns {{ ratio: number, floorMs: number }} */
export function toleranceOf(cfg) {
  const r = cfg.get('test_stability.ratio', '');
  const f = cfg.get('test_stability.floor_ms', '');
  return {
    ratio: /^[0-9]+(\.[0-9]+)?$/.test(r) && Number(r) >= 1 ? Number(r) : DEFAULTS.stability.ratio,
    floorMs: scaled(wholeMs(f, DEFAULTS.stability.floor_ms), cfg),
  };
}

/** Two durations agree when they differ by no more than the absolute floor OR by no more than the ratio. @param {number} a @param {number} b @param {{ ratio: number, floorMs: number }} tol */
export function withinTolerance(a, b, tol) {
  const lo = Math.min(a, b); const hi = Math.max(a, b);
  return hi - lo <= tol.floorMs || hi <= lo * tol.ratio;
}

/**
 * The recorded per-test durations rest on the agent's word, so they are checked against the one thing the control plane measured: the command's wall time. Their sum
 * must fit the serial tolerance (absolute floor and ratio), or the parallel bound when trusted runner data supplies that rule.
 * Too small a sum is not checked: a command's start-up alone makes its wall time larger than its tests, so there is no sound bound (A275, accepted limit).
 * @param {number} sumMs @param {number} wallMs @param {{ ratio: number, floorMs: number }} tol @param {number} [slots] @param {number} [longestMs]
 */
export function durationsExceedWall(sumMs, wallMs, tol, slots = 0, longestMs = 0) {
  if (slots > 0) return longestMs > wallMs + tol.floorMs || sumMs > wallMs * Math.max(slots, tol.ratio) + tol.floorMs;
  return sumMs - wallMs > tol.floorMs && sumMs > wallMs * tol.ratio;
}

/** @param {Context} ctx @param {string} command */
function parallelSlots(ctx, command, cpuCount = availableParallelism) {
  const rows = trustedDefinitionData(ctx)?.ecosystems ?? [];
  return rows.some((/** @type {any} */ e) => {
    const rule = e.test_output?.test_command;
    if (rule?.parallel !== true || typeof rule.command !== 'string' || rule.command === '') return false;
    try {
      return new RegExp(rule.command, 'i').test(command)
        && !(rule.serial_option && new RegExp(rule.serial_option, 'i').test(command));
    } catch { return false; }
  }) ? cpuCount() : 0;
}

/** @param {number[]} values @param {number} wall @param {{ ratio: number, floorMs: number }} tol @param {number} slots */
function commandDurationsExceedWall(values, wall, tol, slots) {
  return durationsExceedWall(values.reduce((sum, ms) => sum + ms, 0), wall, tol, slots,
    values.reduce((longest, ms) => Math.max(longest, ms), 0));
}

/** @typedef {{ status: number, ms: number, timedOut?: boolean }} RunResult */

/**
 * Each command runs twice, one after the other, on the same tree. A different exit status, a run that does not pass (GREEN recorded a pass), a run that hit the
 * time limit, or two durations outside the tolerance is a STABILITY finding; the first command with a finding stops the loop (the run stops). Nothing is retried.
 * @param {string[]} commands @param {(command: string) => RunResult} runner @param {{ ratio: number, floorMs: number }} tol
 * @returns {{ findings: string[], runs: Array<{ command: string, results: RunResult[] }> }}
 */
export function doubleRun(commands, runner, tol) {
  /** @type {string[]} */ const findings = [];
  /** @type {Array<{ command: string, results: RunResult[] }>} */ const runs = [];
  for (const command of commands) {
    const a = runner(command);
    if (a.timedOut === true) { runs.push({ command, results: [a] }); findings.push(`STABILITY \`${command}\` hit the time limit on run 1; the double run must fit the same timeouts (verification.command_timeout_seconds times timeouts.scale)`); break; }
    const b = runner(command);
    runs.push({ command, results: [a, b] });
    if (b.timedOut === true) findings.push(`STABILITY \`${command}\` hit the time limit on run 2 after ${fmtMs(a.ms)} on run 1; the double run must fit the same timeouts`);
    else if (a.status !== b.status) findings.push(`STABILITY \`${command}\` exited ${a.status} on run 1 and ${b.status} on run 2 of the same commit`);
    else if (a.status !== 0) findings.push(`STABILITY \`${command}\` exited ${a.status} on both runs, but its GREEN evidence records a pass`);
    else if (!withinTolerance(a.ms, b.ms, tol)) findings.push(`STABILITY \`${command}\` took ${fmtMs(a.ms)} on run 1 and ${fmtMs(b.ms)} on run 2 of the same commit, outside the tolerance (ratio ${tol.ratio}, floor ${tol.floorMs} ms)`);
    if (findings.length > 0) break;
  }
  return { findings, runs };
}

/** The real runner: the project's command in the project root, output discarded, stopped at `limitSeconds` with SIGKILL and its whole process group killed (a command that ignores TERM cannot outlive the limit or leave children; a timed-out run is exit 124, never a pass). @param {Context} ctx @param {number} limitSeconds @returns {(command: string) => RunResult} */
export function realRunner(ctx, limitSeconds) {
  return (command) => {
    const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'proofline-stability-'));
    const fd = openSync(`${dir}/out`, 'w');
    try {
      const t0 = monoMs();
      const r = proc.runUserCommand(command, { cwd: ctx.root, env: projectCommandEnv(ctx), input: '', stdio: ['pipe', fd, fd], timeoutMs: limitSeconds * 1000, group: true, killSignal: 'SIGKILL' });
      const ms = monoMs() - t0;
      return r.timedOut === true ? { status: 124, ms, timedOut: true } : { status: r.status, ms };
    } finally { closeSync(fd); rmSync(dir, { recursive: true, force: true }); }
  };
}

// ---- a retry in the project's own CI (reported, never used) ---------------------------------------------------------------------------

/**
 * The test_retry rules of ecosystems.json (`global.test_retry`: file glob, line pattern, what it is), as data.
 * @param {Context} ctx @returns {Array<{ file: string, pattern: string, what: string }>}
 */
export function retryRules(ctx) {
  const rows = ecosystemRows(ctx) ?? [];
  /** @type {Map<string, Record<string, string>>} */ const by = new Map();
  for (const [id, p, v] of rows) {
    const m = /^test_retry\.(\d+)\.(file|pattern|what)$/.exec(p);
    if (id !== '*' || !m) continue;
    const o = by.get(m[1]) ?? {}; o[m[2]] = v; by.set(m[1], o);
  }
  return [...by.values()].filter((o) => o.file && o.pattern && o.what).map((o) => ({ file: o.file, pattern: o.pattern, what: o.what }));
}

/**
 * Where the project's own CI or test-runner configuration retries a test: `<file>:<line> <what>`. Reported only. A rule whose pattern is not a regular expression is skipped.
 * @param {Context} ctx @returns {string[]}
 */
export function retriesInProject(ctx) {
  const rules = retryRules(ctx);
  if (rules.length === 0) return [];
  const ls = git(ctx, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (ls.status !== 0) return [];
  const files = ls.out.split('\0').filter((f) => f !== '');
  /** @type {string[]} */ const out = [];
  for (const r of rules) {
    let re;
    try { re = new RegExp(r.pattern); } catch { continue; }
    for (const f of files) {
      if (!pathMatches(f, r.file)) continue;
      let text;
      try { text = readFileSync(fsAt(ctx.root, f), 'utf8'); } catch { continue; }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length && out.length < 20; i++) if (lines[i].length < 2000 && re.test(lines[i])) { out.push(`${f}:${i + 1} ${r.what}`); break; }
    }
  }
  return out;
}

/**
 * The pin of the project's test command(s): the sorted SHA-256 of each `commands.test` entry, comma separated, empty when none is configured. The run start writes it
 * into a `test-cmd-pin` row of the sealed ledger next to the start row (`testcmd=`), so the implementer, who can edit the working tree and even commit a config change after the start, cannot make
 * another command count as the project's test command: only a GREEN command with a pinned hash is accepted, whatever the config says later.
 * @param {string[]} cmds
 */
export function testCmdPin(cmds) { return cmds.filter((c) => c !== '').map(cmdHash).sort().join(','); }
/** @param {string} c */
const cmdHash = (c) => createHash('sha256').update(Buffer.from(c, 'utf8')).digest('hex');

/** The pin recorded on the start row of the run, or null when the run was started without one (then only plan-listed commands count). @param {Context} ctx @param {string} id @returns {string | null} */
export function recordedTestPin(ctx, id) {
  const first = ledgerRows(ctx, runDir(ctx, id), 'test-cmd-pin')[0];
  const m = first === undefined ? null : /^testcmd=([0-9a-f,]*)$/.exec(first.detail);
  return m ? m[1] : null;
}

/** Split a simple shell AND list at top-level operators, preserving the literal segment text. @param {string} command */
function verificationSegments(command) {
  const parts = [];
  let quote = '';
  let start = 0;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === '\\' && quote !== "'") { i++; continue; }
    if (c === quote) { quote = ''; continue; }
    if (quote === '' && (c === "'" || c === '"')) { quote = c; continue; }
    if (quote !== "'" && (c === '`' || (command.startsWith('$(', i) || command.startsWith("$'", i)))) return [];
    if (quote !== '') continue;
    if (command.startsWith('&&', i)) {
      parts.push(command.slice(start, i).trim());
      start = ++i + 1;
    } else if (/[;&|(){}<>#\r\n]/.test(c)) return [];
  }
  parts.push(command.slice(start).trim());
  return quote === '' && parts.length > 1 && parts.every(Boolean) ? parts : [];
}

/** @param {string} command */
function shellWords(command) {
  const words = command.match(/(?:'[^']*'|"(?:[^"\\]|\\.)*"|\\.|[^ \t'"\\])+/g) ?? [];
  return words.map((word) => word.replace(/['"\\]/g, ''));
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_WRAPPERS = new Set(['env', 'sudo', 'doas', 'command', 'timeout', 'xargs', 'exec', 'time', 'nice', 'nohup', '!']);
const SHELL_INTERPRETERS = /^(?:sh|bash|dash|zsh|ksh|fish|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?)$/;

/** @param {string[]} words */
function unwrapInstall(words) {
  const wrapper = words[0]?.split(/[\\/]/).at(-1);
  if (!wrapper || !SHELL_WRAPPERS.has(wrapper)) return words;
  let start = wrapper === 'timeout' && /^\d/.test(words[1] ?? '') ? 2 : 1;
  if (wrapper === 'env') while (ASSIGNMENT.test(words[start] ?? '')) start++;
  return words.slice(start);
}

/** @param {string[]} words @param {string[]} prefix */
function matchesInstall(words, prefix) {
  if (words[0] !== prefix[0]) return false;
  if (prefix.length === 1) return words.slice(1).every((word) => word.startsWith('-'));
  if (prefix.every((word, i) => words[i] === word)) return true;
  let start = 1;
  while (words[start]?.startsWith('-') && words[start] !== '--') {
    start += /^(?:--prefix|-c)$/.test(words[start]) ? 2 : 1;
  }
  return prefix.slice(1).every((word, i) => words[start + i] === word);
}

/**
 * THE rule of the GREEN command (A275, A336, A392), shared by the recorder (`worker-evidence GREEN pass` refuses at record time) and the IMPLEMENTED handoff (`measureRun` blocks a record that still
 * carries such a command: one an older version wrote, or a file written by hand), so the two cannot disagree. In a run that carries the measurement stamp a GREEN command is allowed only when it is the
 * project test command the run started with (its hash is on the sealed `test-cmd-pin` row) or an entry of the frozen plan's `## Verification commands` (including an exact non-install segment after only recognized installs in a simple `&&` list); a configured build or lint command never counts.
 * A run without the stamp accepts what `reproduceAllowed` names; there the handoff only notes another command and the recorder refuses nothing.
 * @param {Context} ctx @param {string} id
 * @returns {{ stamped: boolean, allowed: (command: string) => boolean, refusal: (command: string, tail?: string, lead?: string) => string }}
 */
export function greenCommandRule(ctx, id) {
  const stamped = measureRequired(ctx, id);
  // a measured run is measured on the plan-listed Verification commands OR the project's own configured test command (it runs the real suite, so it runs the new tests); a configured build, lint or other command never runs the new tests, so being configured is not enough for those
  const pin = stamped ? recordedTestPin(ctx, id) : null;
  const pinned = new Set((pin ?? '').split(',').filter((h) => h !== ''));
  const live = ctx.config().cmds('commands.test').filter((c) => c !== '');
  const changed = stamped && pin !== null && testCmdPin(live) !== pin;
  const configuredTests = changed || pin === null ? [] : live; // a run without a pin accepts plan-listed commands only, so it must not be told to use the project test command; a message names the project test command only while it is still the pinned one
  const listed = new Set(stamped ? planVerificationCommands(ctx, id) : []);
  const legacy = new Set(stamped ? [] : reproduceAllowed(ctx, id));
  const segments = greenChainSegments(ctx, listed);
  const allowed = (/** @type {string} */ c) => (stamped ? pinned.has(cmdHash(c)) || listed.has(c) || segments.has(c) : legacy.has(c));
  const refusal = (/** @type {string} */ c, tail = '', lead = '') => {
    const doThis = lead + (configuredTests.length > 0 || (pinned.size > 0 && !changed && pin !== null)
      ? `re-record GREEN with the project test command (${configuredTests.length > 0 ? configuredTests.map((t) => `\`${t}\``).join(' or ') : 'the commands.test the run started with'}) or a command the plan lists under ## Verification commands; no plan amendment is needed for that`
      : "no test command is configured (commands.test) and the plan lists none for this command, so a plan amendment and a refreeze must list the narrow command that runs the new or changed tests in ## Verification commands");
    const note = changed ? ` (commands.test changed since the run started${live.length > 0 ? ` to \`${live.join('` or `')}\`` : ''}; only the command the run started with counts)` : '';
    return `the GREEN command \`${c}\` is neither an entry of the plan's ## Verification commands nor the configured test command (a configured build or lint command does not count: it does not run the new tests)${tail}${note}: ${doThis}`;
  };
  return { stamped, allowed, refusal };
}

// ---- the control plane's own GREEN (A358, issue 338 B9) ---------------------------------------------------------------------------------

/** GREEN commands already admitted as standalone segments of listed chains.
 * @param {Context} ctx @param {Iterable<string>} listed
 */
export function greenChainSegments(ctx, listed) {
  const chains = [...listed].map(verificationSegments).filter((parts) => parts.length > 0);
  const rows = chains.length === 0 ? [] : (ecosystemRows(ctx) ?? []);
  const prefixesFor = (/** @type {string} */ key) => rows.filter(([, field]) => field === key)
    .map(([, , value]) => shellWords(asciiLower(value))).filter((words) => words.length > 0);
  const launcherPrefixes = prefixesFor('install_command_launchers');
  const installPrefixes = prefixesFor('install_command_prefixes');
  const configuredInstall = installPrefixes.length === 0 ? [] : ctx.config().cmds('commands.install')
    .filter(Boolean).map((command) => shellWords(asciiLower(command)));
  const installSegment = (/** @type {string[]} */ words) => {
    const direct = (/** @type {string[]} */ candidate) =>
      configuredInstall.some((prefix) => prefix.length === candidate.length && prefix.every((word, i) => word === candidate[i])) ||
      installPrefixes.some((prefix) => matchesInstall(candidate, prefix));
    if (direct(words)) return true;
    const unwrapped = unwrapInstall(words);
    return direct(unwrapped) || launcherPrefixes.some((prefix) =>
      prefix.every((word, i) => unwrapped[i] === word) &&
      unwrapped.slice(prefix.length).some((_, i) => direct(unwrapped.slice(prefix.length + i))));
  };
  const segments = new Set();
  if (installPrefixes.length > 0) for (const chain of chains) {
    const at = chain.findIndex((part) => !installSegment(shellWords(asciiLower(part))));
    const candidate = at > 0 ? chain[at] : undefined;   // a segment counts only after at least one install step: the first step of a chain is the whole entry's business
    if (!candidate || candidate.includes('&&')) continue;
    const words = unwrapInstall(shellWords(asciiLower(candidate)));
    const executable = words[0]?.split(/[\\/]/).at(-1);
    if (executable && !SHELL_INTERPRETERS.test(executable)) segments.add(candidate);
  }
  return segments;
}

/** The token of one content and one plan: the task patch, the plan-listed Verification commands and the plan-named tests (sorted). A `green-control` row of the sealed ledger carries it. @param {Context} ctx @param {string} id @param {string} patch */
export function controlGreenToken(ctx, id, patch) {
  const names = [...new Set(planKinds(fileText(ctx, `${runDir(ctx, id)}/PLAN.md`) ?? '').names.map((n) => n.name))].sort();
  const commands = [...planVerificationCommands(ctx, id)].sort();
  return createHash('sha256').update(Buffer.from(`${patch}\n${commands.join('\n')}\n${names.join('\n')}`, 'utf8')).digest('hex');
}

/**
 * Did the control plane run the plan-listed commands itself for the CURRENT content and record the durations (a `green-control` row naming this content's token)? Then an agent's own GREEN command
 * that is neither plan-listed nor the pinned test command is not evidence (invariant 4) and is no longer a block: the control plane's own run is.
 * @param {Context} ctx @param {string} id @param {string} [patch] the task patch fingerprint; computed when left out
 */
export function controlGreenFor(ctx, id, patch) {
  const dir = runDir(ctx, id);
  const rows = ledgerRows(ctx, dir, 'green-control');
  if (rows.length === 0) return false;
  const tok = controlGreenToken(ctx, id, patch ?? taskPatchFingerprint(ctx, dir));
  return rows.some((r) => new RegExp(`(^| )token=${tok}( |$)`).test(r.detail));
}

// ---- A419 item 2: the double run of a later handoff ---------------------------------------------------------------------------------------

/** A419 review round 1: a prose document (`.md`, `.rst`, `.adoc`, any case), the only kind of task-owned path whose change does not bring the double run back. */
const PROSE_DOC = /\.(md|rst|adoc)$/i;

/**
 * The inputs of the double run (review round 1): EVERY task-owned path of the patch but prose documents and run files, each as a key (sha256 of `path|hash`, 16 hex): tests, helpers, fixtures,
 * manifests, configuration AND product code (a race added in product code, a Go testdata file or a Rust inline test is a change the double run must see). So a later handoff skips the double run
 * only when nothing but prose documents changed since the clean double run, or nothing at all (a re-handoff on the same content).
 * @param {Context} ctx @param {string} dir @returns {string[]}
 */
export function testInputKeys(ctx, dir) {
  /** @type {string[]} */ const out = [];
  for (const line of patchManifest(ctx, dir)) {
    const p = line.slice(0, line.indexOf('|'));
    if (p === '' || p.startsWith('.agents/') || PROSE_DOC.test(p)) continue;
    out.push(createHash('sha256').update(Buffer.from(line, 'utf8')).digest('hex').slice(0, 16));
  }
  return out.sort();
}

/** The runtime the clean row is bound to: the Node version that runs the control plane (a project tool version is not known to it; its manifests and locks are keys). */
const RUNTIME_TAG = () => `node-${process.versions.node}`;

/**
 * The commands a later handoff does not run twice again, with the longest of the two durations the clean double run measured. Read from the last `test-measure-clean` or `test-measure-block` row of the
 * sealed ledger, only when the ledger chain verifies, that row is a clean row written by the lead or the implementer (the roles whose handoff runs the measurement), it was written on the same Node
 * version, and the set of keys is exactly the current one (no path but a prose document added, removed or changed). A command is kept when that row measured it and its current recorded durations
 * still fit the wall time measured then (the A275 check of made-up numbers; otherwise it runs twice and is judged on that run). Any doubt: everything runs twice.
 * @param {Context} ctx @param {string} id @param {string} dir @param {string[]} keys
 * @param {Array<{ command: string, durations: Array<{ name: string, ms: number }> }>} greens @param {string[]} todo @param {{ ratio: number, floorMs: number }} tol
 * @returns {Map<string, number>}
 */
function cleanReuse(ctx, id, dir, keys, greens, todo, tol, cpuCount = availableParallelism) {
  /** @type {Map<string, number>} */ const out = new Map();
  try { verifySeal(ctx, id, dir); } catch { return out; }
  const last = ledgerRows(ctx, dir, /^test-measure-(clean|block)$/).at(-1);
  if (last === undefined || last.event !== 'test-measure-clean' || !['lead', 'implementer'].includes(last.role)) return out;
  const m = /^files=([0-9a-f,-]*) runs=([0-9a-f:,]*) runtime=(\S+)$/.exec(last.detail);
  if (!m || m[3] !== RUNTIME_TAG()) return out;
  if (m[1] !== (keys.join(',') || '-')) return out;
  /** @type {Map<string, number>} */ const walls = new Map();
  for (const r of m[2].split(',')) { const [h, ms] = r.split(':'); if (h !== undefined && /^[0-9]+$/.test(ms ?? '')) walls.set(h, Number(ms)); }
  for (const c of todo) {
    const wall = walls.get(cmdHash(c));
    if (wall === undefined) continue;
    /** @type {Map<string, number>} */ const latest = new Map();
    for (const g of greens) if (g.command === c) for (const d of g.durations) latest.set(d.name, d.ms);
    if (commandDurationsExceedWall([...latest.values()], wall, tol, parallelSlots(ctx, c, cpuCount))) continue;
    out.set(c, wall);
  }
  return out;
}

// ---- the run: one report ----------------------------------------------------------------------------------------------------------------

/** Does this run carry the measurement stamp (`measure=1` on the start row of its sealed ledger)? A run started before the stamp existed does not. @param {Context} ctx @param {string} id */
export function measureRequired(ctx, id) {
  const first = ledgerRows(ctx, runDir(ctx, id), 'start')[0];
  return first !== undefined && /\bmeasure=1(\s|$)/.test(first.detail);
}

/**
 * The measurement of a run: the durations and budget findings (needs no process), and the double run when `stability` is given.
 * @param {Context} ctx @param {string} id
 * @param {{ runner?: (command: string) => RunResult, controlGreen?: boolean, reuseClean?: boolean, cpuCount?: () => number }} [opt] runner: when given, the allowed GREEN commands run twice through it; controlGreen: the control plane ran the plan-listed commands itself for this content (A358); reuseClean: a command the last clean double run of this run measured and whose test inputs did not change is not run twice again (A419), and `clean` is the ledger detail of a clean result
 */
export function measureRun(ctx, id, opt = {}) {
  const dir = runDir(ctx, id);
  const cfg = ctx.config();
  const plan = fileText(ctx, `${dir}/PLAN.md`) ?? '';
  const pk = planKinds(plan);
  // A423: the durations of a test that no longer exists leave the measurement (the build record, the budget scan, the sums)
  const greens = withoutRemovedTests(ctx, greenRecords(ctx, id));
  const durations = greens.flatMap((g) => g.durations.map((d) => ({ ...d, command: g.command })));
  /** @type {string[]} */ const stability = [];
  /** @type {string[]} */ const durationBlocks = [];
  /** @type {string[]} */ const notRun = [];
  /** @type {string[]} */ const superseded = [];
  /** @type {Array<{ command: string, by: string[] }>} */ const supersededBy = [];
  /** @type {string[]} */ let ran = [];
  /** @type {string[]} */ const blockers = [];
  /** @type {string[]} */ const stableKept = [];
  /** @type {Map<string, number>} */ const runsKept = new Map();
  let clean = '';
  if (opt.runner) {
    const rule = greenCommandRule(ctx, id);
    const stamped = rule.stamped;
    const allowed = { has: rule.allowed };
    const cmds = [...new Set(greens.map((g) => g.command).filter((c) => c !== ''))];
    const todo = cmds.filter((c) => allowed.has(c));
    // a command that is not allowed is SUPERSEDED (noted, never a block) when later GREEN records with an allowed command give a duration to every test it claimed (A336, the one rule `supersededGreens`
    // the REVIEW_TESTS input uses too); otherwise it is a block (stamped run) or a note (legacy run)
    const sup = supersededGreens(greens, (c) => allowed.has(c), supersederFilter(ctx, id));
    for (const c of cmds) {
      if (allowed.has(c)) continue;
      if (sup.has(c)) { superseded.push(c); supersededBy.push({ command: c, by: sup.get(c) ?? [] }); continue; }
      // A358: the control plane ran the plan-listed commands itself and recorded the durations: an agent's own command is a claim, not evidence, and no longer blocks
      if (opt.controlGreen === true) { notRun.push(c); continue; }
      // a run that carries the measurement stamp is measured on a plan-listed command or the configured test command: the implementer's own string never decides
      if (stamped) {
        const uncovered = uncoveredTests(greens, c, (x) => allowed.has(x), supersederFilter(ctx, id));
        const why = uncovered.length > 0
          ? `no later accepted record with an allowed command covers these tests of it: ${uncovered.map((n) => `"${n}"`).join(', ')}; record a GREEN with a plan-listed or project test command that reports durations for these tests. In detail: `
          : '';
        blockers.push(rule.refusal(c, ', so it cannot be run twice', why));
      } else notRun.push(c);
    }
    const tol = toleranceOf(cfg);
    // A419 item 2: on a later handoff of the same run a command whose test inputs did not change since the last clean double run is not run twice again
    const keys = testInputKeys(ctx, dir);
    const reuse = opt.reuseClean === true ? cleanReuse(ctx, id, dir, keys, greens, todo, tol, opt.cpuCount) : new Map();
    for (const c of todo) if (reuse.has(c)) { stableKept.push(c); runsKept.set(c, /** @type {number} */ (reuse.get(c))); }
    const fresh = todo.filter((c) => !reuse.has(c));
    if (fresh.length > 0) {
      const before = headSha(ctx);
      const dr = doubleRun(fresh, opt.runner, tol);
      stability.push(...dr.findings);
      ran = dr.runs.map((r) => r.command);
      for (const r of dr.runs) {
        if (r.results.length < 2 || stability.length > 0) continue;
        // a test recorded again replaces its earlier number (the latest GREEN record of the command wins), so a re-recorded honest duration clears an earlier made-up one
        /** @type {Map<string, number>} */ const latest = new Map();
        for (const g of greens) if (g.command === r.command) for (const d of g.durations) latest.set(d.name, d.ms);
        const sum = [...latest.values()].reduce((a, ms) => a + ms, 0);
        const wall = Math.max(r.results[0].ms, r.results[1].ms);
        const slots = parallelSlots(ctx, r.command, opt.cpuCount);
        if (commandDurationsExceedWall([...latest.values()], wall, tol, slots)) {
          const why = slots > 0
            ? `the longest test and the sum must fit the wall time and the ${Math.max(slots, tol.ratio)}× wall-time sum bound, respectively, plus ${fmtMs(tol.floorMs)} tolerance`
            : 'the recorded numbers are not from a real run';
          durationBlocks.push(`DURATIONS the recorded test durations of \`${r.command}\` add up to ${fmtMs(sum)}, but the whole command took at most ${fmtMs(wall)} when the control plane ran it: ${why}`);
        }
        runsKept.set(r.command, wall);
      }
      const after = headSha(ctx);
      if (before !== after) stability.push('STABILITY the commit changed during the double run; both runs must see the same commit');
    }
    if (opt.reuseClean === true && stability.length === 0 && durationBlocks.length === 0 && blockers.length === 0 && runsKept.size > 0) {
      clean = `files=${keys.join(',') || '-'} runs=${[...runsKept].map(([c, ms]) => `${cmdHash(c)}:${Math.round(ms)}`).sort().join(',')} runtime=${RUNTIME_TAG()}`;
    }
    if (stamped && greens.length > 0 && ran.length === 0 && stableKept.length === 0 && blockers.length === 0) blockers.push('no GREEN command of this run could be run twice: record GREEN with the project test command or a command the plan lists under ## Verification commands');
  }
  const parallelCommands = [...new Set(durations.map((d) => d.command))].filter((c) => parallelSlots(ctx, c, opt.cpuCount) > 0);
  if (!opt.runner && parallelCommands.length > 0) {
    const kept = cleanReuse(ctx, id, dir, testInputKeys(ctx, dir), greens, parallelCommands, toleranceOf(cfg), opt.cpuCount);
    for (const [command, wall] of kept) runsKept.set(command, wall);
  }
  const bc = budgetCheck(durations, pk.names, cfg, pk.budgets, { kinds: kindRecords(ctx, id), commandKind: (c) => commandKind(ctx, c), base: baseDurations(ctx, id), parallelCommands: new Set(parallelCommands), walls: runsKept });
  return { tests: bc.tests, budgetFindings: bc.findings, budgetInfo: bc.info, stability, durationBlocks, blockers, notRun, superseded, supersededBy, greenCount: greens.length, ran, stableKept, clean, retries: opt.runner ? retriesInProject(ctx) : [], table: bc.table, limit: verifyCommandTimeout(cfg) };
}

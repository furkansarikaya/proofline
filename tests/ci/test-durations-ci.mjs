// @ts-check
// Issue 266 package 3a (A277): the CI side of the duration report. One CI step runs the tests of a leg through this file instead of calling `node --test` itself:
//   node tests/ci/test-durations-ci.mjs <leg> -- <the arguments of node --test: files, globs, --test-name-pattern ...>
// It starts `node --test` with TWO reporters: the usual `spec` text on the step's own stderr (so the log is what it was) and the JSON-lines reporter of
// tests/ci/test-durations-reporter.mjs on the child's stdout, which is a PIPE read by this process in memory: no file that a test could delete, replace or
// forge carries the verdict (fix round 1: a test that replaced the scratch events file made the verdict green). A test cannot reach this process's memory and the
// pipe is not inherited by the test processes (their stdio are pipes of the runner); a test that finds the runner's stdout through /proc can only ADD lines, and the
// budget check takes the worst duration per test and file, so an added line can never hide one. DEFENCE IN DEPTH: with enforce on, an empty stream, or a requested
// test file (explicit or glob, when no name pattern is given) that has no event in the stream, fails closed with exit 1. After the run it writes `test-durations-<leg>.json` (every test and every file with the milliseconds
// Node measured, the slowest tests, the budgets that were exceeded, with TEST_DURATIONS_TWICE=true the unstable tests) into $TEST_DURATIONS_DIR (else
// $RUNNER_TEMP/test-durations, else ./test-durations) and appends a short table to the job summary ($GITHUB_STEP_SUMMARY).
// THE VERDICT: a non-zero status of `node --test` is the exit status (a failing test fails the step; the report never changes it). When the tests passed and
// tests/ci/test-budgets.json says `"enforce": true` (package P3b, A277: it does) a test over its per-test budget or a file over its per-suite budget makes the exit
// status 1 and the `OVER BUDGET:` lines name them. The budget file is read BEFORE anything runs and FAILS CLOSED: a missing, unreadable or malformed file (or a budget that
// is not a positive whole number) exits 2 with a message, never a silent green; in enforce mode a leg whose events cannot be read or whose budgets cannot be applied also
// exits 1. There is no retry: the wrapper starts `node --test` once (twice only with TEST_DURATIONS_TWICE=true, a manual measuring run whose unstable report is only
// informational: a failed second run keeps its own status). RUNNER-SPEED CALIBRATION (fix round 2): a degraded runner (one leg ran 4.9 times slower than its twin) must not
// fail an unrelated pull request, so BEFORE node starts and again AFTER node exits (A354: a stall during the run is seen; the slower of the two counts), in this process, the wrapper times a small fixed reference workload (15 `node -e 0` spawns, 40 sha256 rounds over a
// fixed 1 MiB buffer, 300 file create/stat/unlink in a fresh private folder) and `speed_factor = clamp(max(before, after) / calibration.nominal_ms, 1, 5)` multiplies every budget (on top of
// timeouts_scale); the nominal is the median over CI runs (derive-budgets.mjs). A factor never makes a budget stricter than the table. A raw ratio above 5 (a broken runner) fails
// ONLY when a budget is violated, with the message 'runner too slow to judge budgets'. The tests under test run after the first calibration and cannot reach its folder or its clock reads; the second calibration runs in this same process once node and its children have exited, so a process a test of the leg leaves running (a detached busy loop) can raise the factor (bounded by x5; the gate is a regression guard, not a sandbox).
// STALL SAMPLES (A471, issue 511): a runner can also stall for seconds in the MIDDLE of a leg while both calibrations read normal. The files of the leg run one at
// a time (`--test-concurrency=1`; a test's own `concurrency` option inside a file is unchanged), so the runner reports each file's events as they happen; the
// reporter writes a start line when a file starts. node runs from a worker thread of this process that reads the pipe and marks each line with the number of
// samples started and completed. Meanwhile this thread takes a sample every STALL.interval_ms: it times the wait before it (a host freeze makes it wake late) and
// a short pure computation (stallWork: sha256 rounds, no file, no process), each with the busy share of the processors over it (`os.cpus()`). A part is a stall
// when it is STALL.threshold times its baseline (the larger of three paused samples before node and the run's median sample) or more while the busy share over
// it is below STALL.busy_max: the tests' disk and memory load does not slow a computation while a processor is free, and their processor load reads busy. An
// over-budget test or file is INCONCLUSIVE on a pull request or push only when such a sample started after its file's start line and completed before its own
// line; with BUDGET_STRICT=1 its budget is scaled by that local factor (capped at 5 like the runner-speed factor; above the cap it fails as `runner too slow to
// judge budgets`). A sampler that fails, or processor times that cannot be read, excuse nothing; a pipe reader whose heartbeat stops ends the step with exit 1.
// Nothing is retried.
// The tool reads the clock for this and for nothing else; the test milliseconds are Node's.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, realpathSync, rmSync, statSync as stat0, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { cpus } from 'node:os';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import { DEFAULTS, KINDS } from '../../control-plane/agents/scripts/core/testmeasure.mjs';
import { tmScaleMilli } from '../../control-plane/agents/scripts/core/timeouts.mjs';
import { tempDir } from '../lib/tempdir.mjs';
import { analyse, parseEvents, summarize } from './test-durations.mjs';

const here = import.meta.dirname;
const reporter = path.join(here, 'test-durations-reporter.mjs');
const budgetsFile = path.join(here, 'test-budgets.json');
const USAGE = 'usage: test-durations-ci.mjs <leg> -- <node --test arguments>';

/**
 * @typedef {{ kind?: string, test_ms?: number, suite_ms?: number }} DirBudget
 * @typedef {{ enforce?: boolean, calibration?: { nominal_ms?: number }, timeouts_scale?: number | string, default_kind?: string, kinds?: Record<string, { test_ms?: number, suite_ms?: number }>,
 *   dirs?: Record<string, DirBudget>, files?: Record<string, { test_ms?: number, suite_ms?: number }>, legs?: Record<string, { suite_ms?: number }> }} Budgets
 * @typedef {{ file: string, name: string, ms: number, limit: number, stall?: number }} OverTest
 * @typedef {{ file: string, ms: number, limit: number, stall?: number }} OverFile
 * @typedef {{ ms: number, busy: number, wait?: number, wait_busy?: number }} Sample one stall sample: the duration of its workload (ms) and the busy share of the
 *   machine's processors while it ran (0 to 1); how long the wait of STALL.interval_ms before it really took (ms) and the busy share during that wait
 * @typedef {{ samples: Array<Sample | number> | null, baseline: number | null }} StallData the stall samples of one run, in order (a bare number has no busy reading
 *   and counts as busy), and the baseline (ms) they are compared with
 */

/**
 * The stall sampler (A471). A sample times the wait of `interval_ms` before it (a freeze of the host makes it wake late) and `rounds` sha256 rounds of pure
 * computation in this thread (stallWork: no file, no process), each part with the busy share of the processors over it. A part is a STALL when its ratio is
 * `threshold` or more AND the busy share over it is below `busy_max`. Why the tests' own load cannot produce one: their disk, memory or process waiting does not
 * slow a computation while a processor is free (measured: 4 fsync writers 1.0 to 1.6 x, 4 processes touching 500 MB each 0.9 x); their processor load slows it only
 * when every processor is taken, and then the processors read busy (measured on 8 cores: 1 to 4 busy processes 1.0 to 1.2 x at 0.25 to 0.75 busy, 7 to 16 busy
 * processes up to 2.7 x at 0.95 to 1.0). A stall of the host is time the processors do not count as busy. `reader_limit_ms`: a pipe reader that shows no sign
 * of life for that long ends the step (exit 1).
 */
export const STALL = { interval_ms: 2000, pause_ms: 250, threshold: 4, busy_max: 0.5, reader_limit_ms: 60000, rounds: 24 };

/**
 * The stall sample's workload: pure computation in this thread, `rounds` sha256 rounds over a fixed 1 MiB buffer, no file and no process (the tests' own disk
 * or process load cannot slow it while a processor is free; their processor load slows it but shows as busy). @param {number} rounds
 */
export function stallWork(rounds) {
  const buf = Buffer.alloc(1 << 20, 3);
  let digest = '';
  for (let i = 0; i < rounds; i++) digest = createHash('sha256').update(buf).update(digest).digest('hex');
  return digest;
}

/**
 * The samples of one run: until `done(interval)` (waits up to that long and says whether node has exited) is true, `mark(started, completed)` tells the pipe
 * reader how many samples have started (the next one starts with its wait) and how many have completed, then `sample()` takes one. FAILS CLOSED: a sampler that throws or returns a duration that is not a positive finite number gives null (no sample at all,
 * so nothing can be excused); a busy share that is not a number from 0 to 1 is read as 1 (busy: no excuse); the wait for node continues.
 * @param {(ms: number) => boolean} done @param {() => Sample} sample @param {(started: number, completed: number) => void} mark @param {number} [interval]
 * @returns {Sample[] | null}
 */
export function sampleUntil(done, sample, mark, interval = STALL.interval_ms) {
  /** @type {Sample[] | null} */ let out = [];
  for (;;) {
    if (out !== null) { try { mark(out.length + 1, out.length); } catch { out = null; } }   // the next sample starts with its wait; it completes after its workload
    if (done(interval)) return out;
    if (out === null) continue;
    try {
      const x = sample();
      const share = (/** @type {unknown} */ v) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : 1);
      const wait = typeof x?.wait === 'number' && Number.isFinite(x.wait) && x.wait >= 0 ? x.wait : 0;
      if (typeof x?.ms === 'number' && Number.isFinite(x.ms) && x.ms > 0) { out.push({ ms: x.ms, busy: share(x.busy), wait, wait_busy: share(x.wait_busy) }); mark(out.length, out.length); } else out = null;
    } catch { out = null; }
  }
}

/** The busy processor times (user + nice + sys + irq, ms) and the number of processors of an `os.cpus()` reading, or null when it is unusable. @param {unknown} cpus */
export function cpuBusy(cpus) {
  if (!Array.isArray(cpus) || cpus.length === 0) return null;
  let busy = 0;
  for (const c of cpus) {
    const t = c?.times;
    const v = [t?.user, t?.nice ?? 0, t?.sys, t?.irq ?? 0];
    if (!v.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)) return null;
    busy += v.reduce((a, n) => a + n, 0);
  }
  return { busy, n: cpus.length };
}

/**
 * The busy share of the processors during a sample of `ms` milliseconds: the busy time between two readings over ms x processors. Idle, iowait and steal time are
 * not busy, so a stall of the host or the disk leaves the share low; processes of the machine filling the processors push it to 1. An unreadable, zero or
 * inconsistent reading is 1 (fails closed: no excuse). @param {{ busy: number, n: number } | null} a @param {{ busy: number, n: number } | null} b @param {number} ms
 */
export function busyShare(a, b, ms) {
  if (!a || !b || a.n !== b.n || a.n === 0 || !(ms > 0)) return 1;
  const d = b.busy - a.busy;
  if (!Number.isFinite(d) || d <= 0) return 1;
  return Math.min(1, d / (ms * a.n));
}

/**
 * The two parts of a sample, each a ratio with the busy share measured over the same span: the workload against the baseline, and the wait against the interval
 * asked for (a freeze makes the wait wake late). A bare number is a workload without a busy reading (busy). @param {Sample | number} x @param {number} baseline
 * @returns {Array<{ ratio: number, busy: number }>}
 */
const parts = (x, baseline) => (typeof x === 'number' ? [{ ratio: x / baseline, busy: 1 }]
  : [{ ratio: x.ms / baseline, busy: typeof x.busy === 'number' ? x.busy : 1 }, { ratio: typeof x.wait === 'number' ? x.wait / STALL.interval_ms : 0, busy: typeof x.wait_busy === 'number' ? x.wait_busy : 1 }]);

/** The larger part of a sample (its ratio and the busy share of that part), as the JSON reports it. @param {Sample | number} x @param {number} baseline */
export const samplePair = (x, baseline) => parts(x, baseline).reduce((m, p) => (p.ratio > m.ratio ? p : m));

/** The stall ratio of a sample: the largest part that is at least the threshold while the processors were not busy over that part; 0 when none is. @param {Sample | number} x @param {number} baseline */
export const sampleRatio = (x, baseline) => Math.max(0, ...parts(x, baseline).filter((p) => p.ratio >= STALL.threshold && p.busy < STALL.busy_max).map((p) => p.ratio));

/** Whether a sample is a stall. @param {Sample | number} x @param {number} baseline */
const isStall = (x, baseline) => sampleRatio(x, baseline) > 0;

/**
 * The stall ratio in the window of a test or file: the slowest STALL sample (see STALL) among those that lie wholly inside its own file's span: started after
 * the file's start line arrived (`from` samples had started then) and completed before its own line arrived (`seq` samples had completed then); null when there is
 * none, no valid baseline or no mark (nothing is excused then; a file shorter than one interval holds no complete sample). The files of a leg run one at a time,
 * so their lines arrive as they happen. @param {StallData | undefined} st
 * @param {{ seq?: number, from?: number }} x @returns {number | null}
 */
export function stallRatio(st, x) {
  const b = effectiveBaseline(st);
  const { seq, from } = x;
  if (!st || !Array.isArray(st.samples) || b === null || typeof seq !== 'number' || typeof from !== 'number' || from < 0 || seq <= from) return null;
  const w = st.samples.slice(from, seq).filter((y) => isStall(y, b)).map((y) => sampleRatio(y, b));
  return w.length === 0 ? null : Math.max(...w);
}

/**
 * The baseline a run's samples are compared with: the larger of the one timed before node started and the median workload of the run's own samples (a processor
 * that runs this thread slower for the whole run, for example an efficiency core or a lower clock, is not a stall; a stall covering half the run or more raises the
 * median and is then not excused: the conservative side). null without a valid baseline. @param {StallData | undefined} st @returns {number | null}
 */
export function effectiveBaseline(st) {
  const b = st?.baseline;
  if (!st || typeof b !== 'number' || !Number.isFinite(b) || b <= 0) return null;
  const ms = (Array.isArray(st.samples) ? st.samples : []).map((x) => (typeof x === 'number' ? x : x.ms)).filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0).sort((p, q) => p - q);
  return ms.length === 0 ? b : Math.max(b, ms[ms.length >> 1]);
}

/** The ratio of a measured stall in the window, else null. @param {StallData | undefined} st @param {{ seq?: number, from?: number }} x */
const stallOf = (st, x) => stallRatio(st, x);

/**
 * A watch on the pipe reader: `done(ms)` waits up to ms for node's exit (`wait`, true when it came) and is also true when the reader's heartbeat (`beat`) has not
 * moved for `limit` ms of waiting; `stopped()` says which. @param {(ms: number) => boolean} wait @param {() => number} beat @param {number} [limit]
 */
export function watchReader(wait, beat, limit = STALL.reader_limit_ms) {
  let last = beat(); let still = 0; let dead = false;
  return {
    done: (/** @type {number} */ ms) => {
      if (wait(ms)) return true;
      const now = beat();
      if (now !== last) { last = now; still = 0; return false; }
      still += ms;
      if (still >= limit) { dead = true; return true; }
      return false;
    },
    stopped: () => dead,
  };
}

/** `timeouts.scale` of the budgets file read the way the control plane reads it (between 0.5 and 10, else 1), in thousandths. @param {Budgets} b */
export function scaleMilli(b) {
  return tmScaleMilli(/** @type {any} */ ({ get: (/** @type {string} */ k, /** @type {string} */ d = '') => (k === 'timeouts.scale' && b.timeouts_scale !== undefined ? String(b.timeouts_scale) : d) }));
}

/** The largest budget accepted (one hour): a typo or a hostile 1e9 would switch a budget off. */
export const MAX_MS = 3_600_000;
const whole = (/** @type {unknown} */ v) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : undefined);

/**
 * The budget of a test file in milliseconds, after the scale: the most specific `dirs` entry (longest path prefix) decides the kind and may override the numbers;
 * else the default kind; a `files` row for exactly this file overrides the numbers last (tests/ci/derive-budgets.mjs writes them from CI); a number not given is the
 * built-in default of A275. @param {Budgets} b @param {string} file @param {number} [speed] the runner speed factor (1 to 5)
 * @returns {{ kind: string, test: number, suite: number }}
 */
export function budgetOf(b, file, speed = 1) {
  const dirs = Object.keys(b.dirs ?? {}).filter((d) => file === d || file.startsWith(`${d}/`)).sort((x, y) => y.length - x.length);
  const d = dirs.length > 0 ? /** @type {DirBudget} */ (b.dirs?.[dirs[0]]) : {};
  const kind = KINDS.includes(d.kind ?? '') ? /** @type {string} */ (d.kind) : KINDS.includes(b.default_kind ?? '') ? /** @type {string} */ (b.default_kind) : DEFAULTS.default_kind;
  const def = /** @type {{ test_ms: number, suite_ms: number }} */ (/** @type {any} */ (DEFAULTS)[kind]);
  const k = b.kinds?.[kind] ?? {};
  const milli = scaleMilli(b);
  const sc = (/** @type {number} */ ms) => Math.ceil(((ms * milli) / 1000) * speed);
  const f = b.files?.[file] ?? {};
  return { kind, test: sc(whole(f.test_ms) ?? whole(d.test_ms) ?? whole(k.test_ms) ?? def.test_ms), suite: sc(whole(f.suite_ms) ?? whole(d.suite_ms) ?? whole(k.suite_ms) ?? def.suite_ms) };
}

/**
 * The tests and files over their budget (the worst duration over the runs counts); `stall` is the measured stall ratio in the window of that worst sample (A471).
 * @param {Budgets} b @param {number} [speed] the runner speed factor
 * @param {Array<{ events: import('./test-durations.mjs').Event[], stall?: StallData }>} runs
 * @returns {{ tests: OverTest[], files: OverFile[] }}
 */
export function overBudget(b, runs, speed = 1) {
  /** @type {Map<string, OverTest>} */ const t = new Map();
  /** @type {Map<string, { file: string, ms: number, stall?: number }>} */ const f = new Map();
  const st = (/** @type {number | null} */ r) => (r === null ? {} : { stall: Math.round(r * 100) / 100 });
  // a result is excused by a stall only when EVERY over-budget sample of it had one in its window: slow in a run without a stall is a measured regression
  /** @type {Set<string>} */ const clean = new Set();
  for (const r of runs) {
    const s = summarize(r.events);
    for (const x of s.tests) {
      const limit = budgetOf(b, x.file, speed).test;
      const k = `${x.file}\0${x.name}`;
      if (x.ms > limit && stallOf(r.stall, x) === null) clean.add(k);
      if (x.ms > limit && (t.get(k)?.ms ?? -1) < x.ms) t.set(k, { file: x.file, name: x.name, ms: x.ms, limit, ...st(stallOf(r.stall, x)) });
    }
    for (const x of s.files) {
      if (x.ms > budgetOf(b, x.file, speed).suite && stallOf(r.stall, x) === null) clean.add(x.file);
      if ((f.get(x.file)?.ms ?? -1) < x.ms) f.set(x.file, { file: x.file, ms: x.ms, ...st(stallOf(r.stall, x)) });
    }
  }
  const unstall = (/** @type {string} */ k, /** @type {any} */ x) => { if (clean.has(k)) delete x.stall; return x; };
  for (const [k, x] of t) unstall(k, x);
  const files = [...f.values()].map((x) => unstall(x.file, { ...x, limit: budgetOf(b, x.file, speed).suite })).filter((x) => x.ms > x.limit);
  const cmp = (/** @type {string} */ a, /** @type {string} */ c) => (a < c ? -1 : a > c ? 1 : 0);
  return { tests: [...t.values()].sort((x, y) => cmp(x.file, y.file) || cmp(x.name, y.name)), files: files.sort((x, y) => cmp(x.file, y.file)) };
}

/**
 * A471: the over-budget results whose window holds a measured stall. Not strict (pull request, push): they are `unjudged` (INCONCLUSIVE), the rest stays `judged`.
 * Strict: each is judged again against its budget scaled by clamp(max(runner raw, before raw x stall), 1, 5), the same cap as the runner-speed factor; one still over
 * stays `judged`, and `tooSlow` is set when its local factor was above the cap. @param {Budgets} b @param {ReturnType<typeof overBudget>} over
 * @param {{ strict: boolean, beforeRaw: number, runnerRaw: number }} o
 * @returns {{ judged: ReturnType<typeof overBudget>, unjudged: ReturnType<typeof overBudget>, rescaled: Array<{ file: string, name: string | null, ms: number, limit: number, stall: number, factor: number, over: boolean }>, tooSlow: boolean }}
 */
export function splitStalled(b, over, o) {
  /** @type {ReturnType<typeof overBudget>} */ const judged = { tests: [], files: [] };
  /** @type {ReturnType<typeof overBudget>} */ const unjudged = { tests: [], files: [] };
  /** @type {ReturnType<typeof splitStalled>['rescaled']} */ const rescaled = [];
  let tooSlow = false;
  for (const kind of /** @type {const} */ (['tests', 'files'])) {
    for (const x of over[kind]) {
      if (x.stall === undefined) { /** @type {any[]} */ (judged[kind]).push(x); continue; }
      if (!o.strict) { /** @type {any[]} */ (unjudged[kind]).push(x); continue; }
      const local = o.beforeRaw * x.stall;
      const factor = Math.min(5, Math.max(1, o.runnerRaw, local));
      const bud = budgetOf(b, x.file, factor);
      const limit = kind === 'tests' ? bud.test : bud.suite;
      const isOver = x.ms > limit;
      rescaled.push({ file: x.file, name: 'name' in x ? x.name : null, ms: x.ms, limit, stall: x.stall, factor: Math.round(factor * 1000) / 1000, over: isOver });
      if (isOver) { /** @type {any[]} */ (judged[kind]).push({ ...x, limit }); if (local > 5) tooSlow = true; }
    }
  }
  return { judged, unjudged, rescaled, tooSlow };
}

/** Every test and file sample whose window holds a measured stall, in every run (the JSON lists them; derive-budgets.mjs leaves them out of a row's maximum). @param {Array<{ events: import('./test-durations.mjs').Event[], stall?: StallData }>} runs */
export function stalledSamples(runs) {
  /** @type {Array<{ file: string, name: string | null, ms: number, stall: number }>} */ const out = [];
  const r2 = (/** @type {number} */ n) => Math.round(n * 100) / 100;
  for (const r of runs) {
    const s = summarize(r.events);
    for (const x of s.tests) { const v = stallOf(r.stall, x); if (v !== null) out.push({ file: x.file, name: x.name, ms: r2(x.ms), stall: r2(v) }); }
    for (const x of s.files) { const v = stallOf(r.stall, x); if (v !== null) out.push({ file: x.file, name: null, ms: r2(x.ms), stall: r2(v) }); }
  }
  return out;
}

/** The `OVER BUDGET:` lines of a result, the same text as in the summary. @param {ReturnType<typeof overBudget>} over */
export function overLines(over) {
  return [...over.tests.map((x) => `OVER BUDGET: ${clean(x.file)} :: ${clean(x.name)} took ${r1(x.ms)} ms over ${x.limit}`), ...over.files.map((x) => `OVER BUDGET: ${clean(x.file)} (suite) took ${r1(x.ms)} ms over ${x.limit}`)];
}

/** What is wrong with a budgets document, as short sentences (empty when it is usable): a budget that is not a positive whole number would silently fall back to a default. @param {unknown} b @returns {string[]} */
export function budgetProblems(b) {
  /** @type {string[]} */ const out = [];
  const isObj = (/** @type {unknown} */ v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!isObj(b)) return ['the document is not an object'];
  const o = /** @type {Record<string, any>} */ (b);
  if (typeof o.enforce !== 'boolean') out.push('enforce is missing or not true or false');
  if (o.default_kind !== undefined && !KINDS.includes(o.default_kind)) out.push('default_kind is not unit, integration or e2e');
  if (o.timeouts_scale !== undefined && !(typeof o.timeouts_scale === 'number' && o.timeouts_scale >= 0.5 && o.timeouts_scale <= 10)) out.push('timeouts_scale is not a number from 0.5 to 10');
  if (o.calibration !== undefined) {
    const n = isObj(o.calibration) ? /** @type {any} */ (o.calibration).nominal_ms : undefined;
    if (whole(n) === undefined || n > MAX_MS) out.push(`calibration.nominal_ms is not a whole number from 1 to ${MAX_MS}`);
  }
  const nums = (/** @type {string} */ where, /** @type {any} */ v) => {
    if (!isObj(v)) { out.push(`${where} is not an object`); return; }
    for (const k of ['test_ms', 'suite_ms']) if (v[k] !== undefined && (whole(v[k]) === undefined || v[k] > MAX_MS)) out.push(`${where}.${k} is not a whole number from 1 to ${MAX_MS}`);
  };
  for (const [sect, rows] of /** @type {Array<[string, any]>} */ ([['kinds', o.kinds], ['dirs', o.dirs], ['files', o.files]])) {
    if (rows === undefined) continue;
    if (!isObj(rows)) { out.push(`${sect} is not an object`); continue; }
    for (const [k, v] of Object.entries(rows)) {
      nums(`${sect}[${k}]`, v);
      if (sect === 'kinds' && !KINDS.includes(k)) out.push(`kinds[${k}] is not a known kind`);
      if (sect === 'dirs' && isObj(v) && /** @type {any} */ (v).kind !== undefined && !KINDS.includes(/** @type {any} */ (v).kind)) out.push(`dirs[${k}].kind is not a known kind`);
    }
  }
  return out;
}

/** The reference workload: fixed work, no randomness. Takes about a second on a normal runner. @param {{ spawns?: number, rounds?: number, files?: number }} [n] */
export function referenceWorkload(n = {}) {
  for (let i = 0; i < (n.spawns ?? 15); i++) spawnSync(process.execPath, ['-e', '0'], { stdio: 'ignore' });
  const buf = Buffer.alloc(1 << 20, 7);
  let digest = '';
  for (let i = 0; i < (n.rounds ?? 40); i++) digest = createHash('sha256').update(buf).update(digest).digest('hex');
  const dir = tempDir('cal-');
  try {
    for (let i = 0; i < (n.files ?? 300); i++) { const f = path.join(dir, `f${i}`); writeFileSync(f, digest); stat0(f); rmSync(f); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  return digest;
}

/** The speed factor of a measurement: clamp(measured / nominal, 1, 5); `raw` is the unclamped ratio. @param {number} measuredMs @param {number} nominalMs */
export function speedFactor(measuredMs, nominalMs) {
  const raw = Number.isFinite(measuredMs) && measuredMs > 0 && nominalMs > 0 ? measuredMs / nominalMs : 1;
  return { raw, factor: Math.min(5, Math.max(1, raw)) };
}

/** @param {number} n */
const f2 = (n) => (Math.round(n * 100) / 100).toFixed(2);

/** One printable summary cell: control characters, the table bar, backticks (a code fence) and `<` and `[` (html and links) become spaces. @param {string} s */
const clean = (s) => s.replace(/[\u0000-\u001f\u007f-\u009f|`<[]/g, ' ');
const r1 = (/** @type {number} */ n) => (Math.round(n * 10) / 10).toFixed(1);

/**
 * The job-summary text: the 10 slowest tests, the per-file totals (the 15 largest; the JSON has them all), the grand total, the budget lines, the unstable tests.
 * @param {string} leg @param {ReturnType<typeof analyse>} a @param {ReturnType<typeof overBudget>} over @param {boolean} enforce @param {boolean} twice
 * @param {{ ms: number, after?: number, nominal: number, raw: number, factor: number, rows: Array<{ file: string, test: number, suite: number }> } | null} [cal]
 */
export function renderSummary(leg, a, over, enforce, twice, cal) {
  const L = [`### Test durations: ${clean(leg)}`, '', `${a.tests} tests in ${a.files.length} files; grand total ${a.total_max_ms} ms; budgets ${enforce ? 'ENFORCED' : 'report-only'}${twice ? '; run twice' : ''}`, ''];
  if (cal) {
    L.push(`runner speed: calibration ${r1(cal.ms)} ms before and ${cal.after === undefined ? 'n/a' : `${r1(cal.after)} ms after`} the run (the slower counts) against ${cal.nominal} ms nominal; factor ${f2(cal.factor)}${cal.raw !== cal.factor ? ` (raw ${f2(cal.raw)})` : ''}; every budget below is multiplied by it`, '');
    L.push('| effective budgets (slowest files) | test ms | suite ms |', '| --- | ---: | ---: |');
    for (const r of cal.rows) L.push(`| ${clean(r.file)} | ${r.test} | ${r.suite} |`);
    L.push('');
  }
  L.push('| slowest tests | ms | file |', '| --- | ---: | --- |');
  for (const t of a.slowest.slice(0, 10)) L.push(`| ${clean(t.name)} | ${r1(t.max_ms)} | ${clean(t.file)} |`);
  L.push('', '| file (suite total) | tests | ms |', '| --- | ---: | ---: |');
  for (const f of a.files.slice(0, 15)) L.push(`| ${clean(f.file)} | ${f.tests} | ${r1(f.max_ms)} |`);
  if (a.files.length > 15) L.push(`| (${a.files.length - 15} more files in the JSON) | | |`);
  L.push('', `grand total ${a.total_max_ms} ms`);
  const lines = overLines(over);
  if (lines.length > 0) L.push('', '```', ...lines, '```');
  if (a.failed.length > 0) L.push('', `failed tests: ${a.failed.length}`);
  if (twice) {
    L.push('', `UNSTABLE TESTS: ${a.unstable.length}`);
    if (a.unstable.length > 0) L.push('', '```', ...a.unstable.map((u) => `${u.reason}: ${clean(u.file)} :: ${clean(u.name)} [${u.outcome.join(' / ')}] [${u.ms.map((m) => (m === null ? '-' : m)).join(' / ')} ms]`), '```');
  }
  return `${L.join('\n')}\n`;
}

/** @typedef {{ run?: (args: string[]) => { status: number, events: string | null, stamps?: number[] | null, starts?: number[] | null, samples?: Array<Sample | number> | null, baseline?: number | null, error?: string }, writeFile?: (p: string, s: string) => void, append?: (p: string, s: string) => void,
 *   calibrate?: () => number, write?: (s: string) => void, env?: Record<string, string | undefined>, budgets?: Budgets, budgetsFile?: string, stderr?: 'inherit' | 'ignore', cwd?: string }} IO */

/** @param {string[]} argv @param {IO} [io] @returns {number} */
export function main(argv, io = {}) {
  const write = io.write ?? ((/** @type {string} */ s) => process.stdout.write(s));
  const env = io.env ?? process.env;
  const sep = argv.indexOf('--');
  const leg = (sep < 0 ? argv : argv.slice(0, sep))[0] ?? '';
  const testArgs = sep < 0 ? [] : argv.slice(sep + 1);
  if (sep !== 1 || !/^[A-Za-z0-9._ \/*-]+$/.test(leg) || testArgs.length === 0) { write(`${USAGE}\n`); return 2; }
  // A471: the wrapper runs the files one at a time; a concurrency of the arguments would undo it and the stall windows with it
  if (testArgs.some((x) => /^--test-concurrency\b/.test(x))) { write(`${USAGE}\ntest-durations-ci: --test-concurrency is set by the wrapper (one file at a time, A471)\n`); return 2; }
  const writeOut = io.writeFile ?? ((/** @type {string} */ p, /** @type {string} */ s) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, s); });
  /** @type {Budgets} */ let budgets = {};
  try {
    const raw = io.budgets ?? parseStrict(readFileSync(io.budgetsFile ?? budgetsFile, 'utf8'));
    const bad = budgetProblems(raw);
    if (bad.length > 0) { write(`test-durations-ci: the budgets file is invalid, nothing was run (fails closed): ${bad.join('; ')}\n`); return 2; }
    budgets = raw;
  } catch (e) { write(`test-durations-ci: the budgets file is missing, unreadable or not JSON, nothing was run (fails closed): ${/** @type {Error} */ (e).message}\n`); return 2; }
  const enforce = budgets.enforce === true;
  const twice = env.TEST_DURATIONS_TWICE === 'true';
  const dir = env.TEST_DURATIONS_DIR || (env.RUNNER_TEMP ? path.join(env.RUNNER_TEMP, 'test-durations') : 'test-durations');
  // the calibration comes first, in this process, before any test code exists
  const nominal = budgets.calibration?.nominal_ms;
  /** @type {{ ms: number, after?: number, nominal: number, raw: number, factor: number, rows: Array<{ file: string, test: number, suite: number }> } | null} */ let cal = null;
  if (typeof nominal === 'number') {
    const ms = io.calibrate ? io.calibrate() : timedWorkload();
    cal = { ms, nominal, ...speedFactor(ms, nominal), rows: [] };
  }
  const run = io.run ?? ((/** @type {string[]} */ a) => realRun(a, io.stderr ?? 'inherit', cal !== null));   // A471: the stall sampler runs with the calibration
  const cwd = io.cwd ?? process.cwd();
  /** @type {Array<{ status: number, events: import('./test-durations.mjs').Event[], stall: StallData }>} */ const runs = [];
  let unreadable = false;
  for (let i = 0; i < (twice ? 2 : 1); i++) {
    const r = run(testArgs);
    if (r.events === null) unreadable = true;   // the stream could not be read: the status still counts, the verdict cannot be made
    if (typeof r.error === 'string') write(`test-durations-ci: ${r.error}\n`);
    runs.push({ status: r.status, events: markedEvents(r.events ?? '', r.stamps, r.starts), stall: { samples: Array.isArray(r.samples) ? r.samples : null, baseline: typeof r.baseline === 'number' ? r.baseline : null } });
  }
  // A354: a runner can stall DURING the run (a calibration before node starts cannot see it), so the reference workload is timed again after node exits; the slower of the two decides
  if (cal) {
    const after = io.calibrate ? io.calibrate() : timedWorkload();
    cal = { ...cal, after, ...speedFactor(Math.max(cal.ms, after), cal.nominal) };
  }
  const speed = cal?.factor ?? 1;
  const nodeStatus = runs.map((r) => r.status).find((s) => s !== 0) ?? 0;
  /** @type {ReturnType<typeof overBudget> | null} */ let over = null;
  try { over = overBudget(budgets, runs, speed); } catch (e) { write(`test-durations-ci: the budgets could not be applied (${/** @type {Error} */ (e).message})\n`); }
  // C11 (A360): above the cap the budget verdict is INCONCLUSIVE on pull requests and pushes (only budget overruns are excused); BUDGET_STRICT=1 (nightly, manual) judges as before.
  // Every other failure stays: a failing test, an unreadable or empty stream, a file without events, an unreadable calibration (it reads as 1, never above the cap).
  const strict = env.BUDGET_STRICT === '1';
  const closed = over === null || unreadable || runs.some((r) => r.events.length === 0 || uncovered(testArgs, r.events, cwd).length > 0);
  const nOver = over ? over.tests.length + over.files.length : 0;
  const inconclusive = enforce && nodeStatus === 0 && !strict && !closed && nOver > 0 && cal !== null && cal.raw > 5;
  const verdictLine = cal ? `BUDGET INCONCLUSIVE: runner too slow to judge (calibration ${f2(cal.raw)} x nominal, cap 5): ${nOver} over-budget test(s) not judged; the nightly run judges again` : '';
  // A471: an over-budget result with a measured stall in its own window is INCONCLUSIVE on a pull request or push and judged against the stall-scaled budget when strict
  const split = over ? splitStalled(budgets, over, { strict, beforeRaw: cal ? speedFactor(cal.ms, cal.nominal).raw : 1, runnerRaw: cal ? cal.raw : 1 }) : null;
  const judged = split ? split.judged : over;
  const nJudged = judged ? judged.tests.length + judged.files.length : 0;
  const nStall = split ? split.unjudged.tests.length + split.unjudged.files.length : 0;
  const stallInconclusive = enforce && nodeStatus === 0 && !strict && !closed && !inconclusive && nStall > 0 && nJudged === 0;
  const stallText = split ? stallLines(split) : [];
  try {
    const a = analyse(runs, { top: 20, ratio: 4, floorMs: 2000 });
    const o = over ?? { tests: [], files: [] };
    if (cal) cal.rows = a.files.slice(0, 5).map((f) => ({ file: f.file, ...(({ test, suite }) => ({ test, suite }))(budgetOf(budgets, f.file, speed)) }));
    const safe = leg.replace(/[^A-Za-z0-9._-]+/g, '-');
    const { load: _load, ...rest } = a;   // no load average: the report is the same on any machine
    const stall = stallReport(runs, split);
    const json = { leg, node: env.TEST_DURATIONS_NODE ?? process.version, enforce, timeouts_scale: scaleMilli(budgets) / 1000, calibration_ms: cal ? Math.round(cal.ms * 100) / 100 : null, calibration_after_ms: cal?.after === undefined ? null : Math.round(cal.after * 100) / 100, calibration_nominal_ms: nominal ?? null, budget_verdict: !enforce ? 'not-enforced' : inconclusive || stallInconclusive ? 'inconclusive' : 'judged', ...(inconclusive ? { unjudged_over_budget: o } : stallInconclusive && split ? { unjudged_over_budget: split.unjudged } : {}), speed_factor: cal ? Math.round(cal.factor * 1000) / 1000 : 1, twice, node_status: nodeStatus, ...rest,
      tests_detail: summarize(runs[0].events).tests.map(({ seq: _s, ...t }) => t), over_budget: inconclusive ? o : judged ?? o, stall };
    writeOut(path.join(dir, `test-durations-${safe}.json`), `${JSON.stringify(json, null, 2)}\n`);
    const text = renderSummary(leg, a, inconclusive ? o : judged ?? o, enforce, twice, cal) + `\n${stallSummary(stall)}\n` + (stallText.length > 0 ? `\n\`\`\`\n${stallText.map(clean).join('\n')}\n\`\`\`\n` : '') + (inconclusive ? `\n${verdictLine}\n` : '');
    const sum = env.GITHUB_STEP_SUMMARY;
    if (sum) (io.append ?? appendFileSync)(sum, `${text}\n`);
  } catch (e) {   // the report must never change the verdict: a report that cannot be written is a notice, the status stays node's
    write(`test-durations-ci: the report could not be written (${/** @type {Error} */ (e).message}); the exit status is node's\n`);
  }
  if (over) for (const l of overLines(inconclusive ? over : judged ?? over)) write(`${l}\n`);
  for (const l of stallText) write(`${l}\n`);
  if (twice) { try { const u = analyse(runs, { top: 1, ratio: 4, floorMs: 2000 }).unstable.length; write(`UNSTABLE TESTS: ${u}\n`); } catch { /* informational only */ } }
  if (nodeStatus !== 0) return nodeStatus;
  if (!enforce) return 0;
  if (inconclusive) { write(`${verdictLine}\n::warning title=BUDGET INCONCLUSIVE::${verdictLine}\n`); return 0; }
  if (over === null || unreadable) { write('test-durations-ci: budgets are enforced but the measured durations are not available; failing closed\n'); return 1; }
  for (const r of runs) {
    if (r.events.length === 0) { write('test-durations-ci: the event stream is empty (no test was reported); failing closed\n'); return 1; }
    const miss = uncovered(testArgs, r.events, cwd);
    if (miss.length > 0) { write(`test-durations-ci: ${miss.length} requested test file(s) have no event in the stream, so their budgets cannot be checked; failing closed: ${miss.slice(0, 5).join(', ')}${miss.length > 5 ? ', ...' : ''}\n`); return 1; }
  }
  if (stallInconclusive) { for (const l of stallText) write(`::warning title=BUDGET INCONCLUSIVE::${l}\n`); return 0; }
  const J = judged ?? over;
  if (nJudged > 0 && cal && cal.raw > 5) { write(`test-durations-ci: runner too slow to judge budgets (the calibration took ${f2(cal.raw)} times the nominal, the factor is capped at 5) and ${J.tests.length} test(s) and ${J.files.length} file(s) are over even the scaled budgets\n`); return 1; }
  if (split?.tooSlow) { write('test-durations-ci: runner too slow to judge budgets (a stall above 5 times the nominal was measured in the window of an over-budget test, the factor is capped at 5) and it is over even the scaled budget\n'); return 1; }
  if (nJudged > 0) { write(`test-durations-ci: ${J.tests.length} test(s) and ${J.files.length} file(s) are over budget. Fix the slow test; relaxing a budget needs a reason (CONTRIBUTING, tests/ci/test-budgets.json)\n`); return 1; }
  return 0;
}

/** The milliseconds `fn` takes on the real clock: the calibration, a stall sample's workload and the wait before it (A471). @param {() => void} fn @returns {number} */
function timed(fn) {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
}

/** The calibration with the real clock and the real workload (or the smaller workload of a stall sample). @param {{ spawns?: number, rounds?: number, files?: number }} [n] */
const timedWorkload = (n) => timed(() => { referenceWorkload(n); });

/**
 * The events of a run's text with `seq` (from `stamps`: the samples completed when the line arrived) and `from` (from `starts` at the latest file start line: the
 * samples started then), one number per line of the text as the pipe reader marked it; without stamps the events of parseEvents, without starts no `from`.
 * @param {string} text @param {number[] | null | undefined} stamps @param {number[] | null | undefined} [starts]
 */
export function markedEvents(text, stamps, starts) {
  if (!Array.isArray(stamps)) return parseEvents(text);
  /** @type {import('./test-durations.mjs').Event[]} */ const out = [];
  /** @type {number | undefined} */ let from;   // the samples STARTED when the latest file start line arrived: the files run one at a time, so it opens this event's file
  text.split('\n').forEach((line, i) => {
    const at = typeof stamps[i] === 'number' ? stamps[i] : undefined;   // the samples COMPLETED when this line arrived
    if (/^\{"start":/.test(line)) { try { if (typeof JSON.parse(line).start === 'string') from = Array.isArray(starts) && typeof starts[i] === 'number' ? starts[i] : undefined; } catch { /* not a start line */ } return; }
    for (const e of parseEvents(line)) out.push(at === undefined ? e : { ...e, seq: at, ...(from === undefined ? {} : { from }) });
  });
  return out;
}

/** The lines of the stall verdicts: INCONCLUSIVE (not strict) or the strict re-judgement. @param {ReturnType<typeof splitStalled>} sp @returns {string[]} */
export function stallLines(sp) {
  const name = (/** @type {{ file: string, name?: string | null }} */ x) => (typeof x.name === 'string' ? `${clean(x.file)} :: ${clean(x.name)}` : `${clean(x.file)} (suite)`);
  const un = [...sp.unjudged.tests, ...sp.unjudged.files].map((x) => `BUDGET INCONCLUSIVE: runner stall measured (a sample took ${f2(x.stall ?? 0)} x its baseline, stall from ${STALL.threshold}): ${name(x)} took ${r1(x.ms)} ms over ${x.limit}; the nightly run judges again`);
  const re = sp.rescaled.map((x) => `BUDGET STALL: ${name(x)} took ${r1(x.ms)} ms; a stall of ${f2(x.stall)} x was measured in its window; ${x.over ? 'over' : 'within'} the stall-scaled budget ${x.limit} (factor ${f2(x.factor)}, cap 5)`);
  return [...un, ...re];
}

/** The `stall` object of the JSON report. @param {Array<{ events: import('./test-durations.mjs').Event[], stall: StallData }>} runs @param {ReturnType<typeof splitStalled> | null} sp */
export function stallReport(runs, sp) {
  const r2 = (/** @type {number} */ n) => Math.round(n * 100) / 100;
  return {
    interval_ms: STALL.interval_ms, threshold: STALL.threshold, busy_max: STALL.busy_max,
    runs: runs.map((r) => {
      const b = effectiveBaseline(r.stall);
      const ok = Array.isArray(r.stall.samples) && b !== null;
      /** @type {Array<{ ratio: number, busy: number }> | null} */ const pairs = ok && r.stall.samples ? r.stall.samples.map((x) => { const p = samplePair(x, /** @type {number} */ (b)); return { ratio: r2(p.ratio), busy: r2(p.busy) }; }) : null;
      const worst = pairs && pairs.length > 0 ? pairs.reduce((m, x) => (x.ratio > m.ratio ? x : m)) : null;
      return { baseline_ms: typeof r.stall.baseline === 'number' ? r2(r.stall.baseline) : null, effective_baseline_ms: b === null ? null : r2(b), samples: pairs, worst };
    }),
    samples: stalledSamples(runs), rescaled: sp?.rescaled ?? [],
  };
}

/** One summary line about the stall samples. @param {ReturnType<typeof stallReport>} s */
function stallSummary(s) {
  return `stall samples (A471): ${s.runs.map((r) => (r.samples === null ? 'no samples (nothing excused)' : `${r.samples.length} every ${s.interval_ms} ms against a baseline of ${r.effective_baseline_ms ?? 'n/a'} ms (${r.baseline_ms ?? 'n/a'} ms before node, raised to the run's median sample), slowest ${r.worst === null ? 'n/a' : `${f2(r.worst.ratio)} x at a busy share of ${f2(r.worst.busy)}`}`)).join('; ')}; a stall is ${s.threshold} x or more with a busy share below ${s.busy_max}; ${s.samples.length} sample(s) of tests or files in a stall window`;
}

/**
 * The pipe reader, run in a worker thread of this process: it starts node, collects the reporter lines and marks each with the number of stall samples started
 * (shared[1]); it moves a heartbeat (shared[2]) every second and records node's pid (shared[3]); at the end it posts the result and sets shared[0]. CommonJS source
 * for `eval`.
 */
const PIPE_READER = `
const { spawn } = require('node:child_process');
const { workerData: d } = require('node:worker_threads');
const shared = new Int32Array(d.shared);
const lines = []; const stamps = []; const starts = []; let part = ''; let sent = false;
const beat = setInterval(() => { Atomics.add(shared, 2, 1); }, 1000);
const finish = (status, ok) => { if (sent) return; sent = true; clearInterval(beat); if (part) { lines.push(part); stamps.push(Atomics.load(shared, 4)); starts.push(Atomics.load(shared, 1)); part = ''; } d.port.postMessage({ status, events: ok ? lines.join('\\n') : null, stamps: ok ? stamps : null, starts: ok ? starts : null }); Atomics.store(shared, 0, 1); Atomics.notify(shared, 0); };
process.on('uncaughtException', () => finish(1, false));
try {
  const c = spawn(process.execPath, d.argv, { stdio: ['inherit', 'pipe', d.stderr], env: d.env });
  if (typeof c.pid === 'number') Atomics.store(shared, 3, c.pid);
  c.stdout.setEncoding('utf8');
  c.stdout.on('data', (s) => { const done = Atomics.load(shared, 4); const begun = Atomics.load(shared, 1); const ls = (part + s).split('\\n'); part = ls.pop() ?? ''; for (const l of ls) { lines.push(l); stamps.push(done); starts.push(begun); } });
  c.on('error', () => finish(1, false));
  c.on('close', (code) => finish(code ?? 1, true));
} catch { finish(1, false); }
`;

/**
 * The real run: `node --test` with the spec reporter on stderr (the step log) and the JSON-lines reporter on stdout, which is a pipe read here in memory. The
 * child's stdio is [inherit, pipe, stderr]: no other descriptor is passed on.
 * A471: node runs from a worker thread that reads the pipe; with `sample` (a calibration is configured) this thread takes the stall samples meanwhile.
 * @param {string[]} args @param {'inherit' | 'ignore'} stderr @param {boolean} sample
 * @returns {{ status: number, events: string | null, stamps?: number[] | null, starts?: number[] | null, samples?: Sample[] | null, baseline?: number | null, error?: string }}
 */
function realRun(args, stderr, sample) {
  // NODE_TEST_CONTEXT is removed so that a `node --test` started from inside a test run (the pin tests run this very file) is not refused
  const { NODE_TEST_CONTEXT: _c, ...env } = process.env;
  // A471: the files of the leg run one at a time (`--test-concurrency=1` is node's file scheduling; the `concurrency` option of a test or describe inside a file
  // works as before), so the runner reports each file's events as they happen and a stall sample can be placed inside the file it ran in
  const argv = ['--test', '--test-concurrency=1', '--test-reporter=spec', '--test-reporter-destination=stderr', `--test-reporter=${reporter}`, '--test-reporter-destination=stdout', ...args];
  // the baseline of the stall samples, in this process before node starts: the median of three, each after a pause like a sample during the run (a sample right
  // after another runs on a warm processor and reads about half as long); a failure leaves it null and nothing is excused
  const shared = new Int32Array(new SharedArrayBuffer(32));   // [0] node done, [1] samples started, [2] heartbeat, [3] node's pid, [4] samples completed
  /** @type {number | null} */ let baseline = null;
  if (sample) try { const b = [0, 1, 2].map(() => { Atomics.wait(shared, 0, 0, STALL.pause_ms); return timed(() => { stallWork(STALL.rounds); }); }).sort((x, y) => x - y)[1]; baseline = Number.isFinite(b) && b > 0 ? b : null; } catch { baseline = null; }
  const { port1, port2 } = new MessageChannel();
  try {
    new Worker(PIPE_READER, { eval: true, workerData: { argv, env, stderr, shared: shared.buffer, port: port2 }, transferList: [port2] }).unref();
  } catch { port1.close(); return { status: 1, events: null }; }
  // the wait for node is the sampler's timer: it wakes at once when the reader sets shared[0]; a reader whose heartbeat stops for STALL.reader_limit_ms ends the wait
  const watch = watchReader((ms) => Atomics.wait(shared, 0, 0, ms) !== 'timed-out', () => Atomics.load(shared, 2));
  // a sample spans the wait before it and its workload: the wait finds a freeze (it wakes late), the workload a slowdown; the busy share covers both
  /** @type {{ busy: number, n: number } | null} */ let cpu0 = null;
  /** @type {{ busy: number, n: number } | null} */ let cpu1 = null;
  let waited = 0;
  const wait = (/** @type {number} */ ms) => { cpu0 = cpuBusy(safeCpus()); let end = false; waited = timed(() => { end = watch.done(ms); }); cpu1 = cpuBusy(safeCpus()); return end; };
  const one = () => { const ms = timed(() => { stallWork(STALL.rounds); }); return { ms, busy: busyShare(cpu1, cpuBusy(safeCpus()), ms), wait: waited, wait_busy: busyShare(cpu0, cpu1, waited) }; };
  const samples = sample ? sampleUntil(wait, one, (started, completed) => { Atomics.store(shared, 1, started); Atomics.store(shared, 4, completed); }) : null;
  if (!sample) while (!watch.done(STALL.interval_ms)) { /* waiting for node */ }
  if (watch.stopped()) {
    const pid = Atomics.load(shared, 3);
    if (pid > 0) { try { process.kill(pid); } catch { /* already gone */ } }
    port1.close();
    return { status: 1, events: null, error: `the pipe reader of node showed no sign of life for ${STALL.reader_limit_ms} ms; node was stopped and the run is not judged` };
  }
  const m = /** @type {{ status: number, events: string | null, stamps: number[] | null, starts: number[] | null } | undefined} */ (receiveMessageOnPort(port1)?.message);
  port1.close();
  if (!m) return { status: 1, events: null, error: 'the pipe reader of node ended without a result' };
  return { status: m.status, events: m.events, stamps: m.stamps, starts: m.starts, samples, baseline };
}

/** `os.cpus()`, or null when it throws. */
function safeCpus() { try { return cpus(); } catch { return null; } }

/** The real path when there is one (a symlinked temp folder), else the path itself. @param {string} p */
const real = (p) => { try { return realpathSync(p); } catch { return p; } };

/** The test files an argument list asks for: explicit files and glob patterns (`*`, `**`) of arguments that are not options; a directory argument and any run with a name pattern are not listed (node decides there). @param {string[]} args @param {string} cwd @returns {string[]} */
export function requestedFiles(args, cwd) {
  if (args.some((a) => /^--test-(name|skip)-pattern\b|^--test-only\b/.test(a))) return [];
  /** @type {string[]} */ const out = [];
  for (const a of args) {
    if (a.startsWith('-')) continue;
    const norm = (path.isAbsolute(a) ? path.relative(real(cwd), real(a)) : a).split('\\').join('/').replace(/^\.\//, '');   // the reporter names files relative to the folder
    if (!/[*?]/.test(norm)) {
      let isDir = false;
      try { isDir = statSync(path.join(cwd, norm)).isDirectory(); } catch { isDir = false; }
      if (!isDir) out.push(norm);
      continue;
    }
    out.push(...globFiles(norm.split('/'), '', cwd));
  }
  return [...new Set(out)].sort();
}

/** @param {string[]} segs @param {string} base @param {string} cwd @returns {string[]} */
function globFiles(segs, base, cwd) {
  if (segs.length === 0) return [];
  const [head, ...rest] = segs;
  const dir = path.join(cwd, base);
  if (!/[*?]/.test(head)) {
    const next = base ? `${base}/${head}` : head;
    if (rest.length === 0) return existsSync(path.join(cwd, next)) && !statSync(path.join(cwd, next)).isDirectory() ? [next] : [];
    return globFiles(rest, next, cwd);
  }
  /** @type {string[]} */ let names = [];
  try { names = readdirSync(dir).sort(); } catch { return []; }
  /** @type {string[]} */ const out = [];
  if (head === '**') {
    out.push(...globFiles(rest, base, cwd));
    for (const n of names) { const rel = base ? `${base}/${n}` : n; let d = false; try { d = statSync(path.join(cwd, rel)).isDirectory(); } catch { d = false; } if (d && n !== 'node_modules' && !n.startsWith('.')) out.push(...globFiles(segs, rel, cwd)); }
    return out;
  }
  const re = new RegExp(`^${head.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`);
  for (const n of names) {
    if (!re.test(n)) continue;
    const rel = base ? `${base}/${n}` : n;
    if (rest.length === 0) { let d = false; try { d = statSync(path.join(cwd, rel)).isDirectory(); } catch { d = false; } if (!d) out.push(rel); } else out.push(...globFiles(rest, rel, cwd));
  }
  return out;
}

/**
 * The requested files that have no event in a run. A file whose tests are registered by a helper module (tests/core/port-t3-rig.mjs: the stage files only call it) has its
 * events under the helper's name; such a file is covered when the stream holds events of a module that is not a requested file and not itself a `.test.` file.
 * @param {string[]} args @param {import('./test-durations.mjs').Event[]} events @param {string} cwd
 */
export function uncovered(args, events, cwd) {
  const want = requestedFiles(args, cwd);
  const have = new Set(events.map((e) => e.file));
  const helper = [...have].some((f) => f !== '' && !want.includes(f) && !/\.test\.[cm]?[jt]s$/.test(f));
  return want.filter((f) => !have.has(f) && !helper);
}

/**
 * JSON.parse that refuses a duplicate key in any object (a second `enforce` would silently win). @param {string} text
 * @returns {any}
 */
export function parseStrict(text) {
  const v = JSON.parse(text);   // syntax first
  /** @param {string} t */
  const dupes = (t) => {
    let i = 0;
    /** @type {string[]} */ const found = [];
    const ws = () => { while (i < t.length && ' \t\n\r'.includes(t[i])) i++; };
    const str = () => { const st = i; i++; while (t[i] !== '"') { if (t[i] === '\\') i++; i++; } i++; return JSON.parse(t.slice(st, i)); };
    const val = () => {
      ws();
      if (t[i] === '{') {
        i++; const keys = new Set(); ws();
        if (t[i] === '}') { i++; return; }
        for (;;) { ws(); const k = str(); if (keys.has(k)) found.push(k); keys.add(k); ws(); i++; val(); ws(); if (t[i] === ',') { i++; continue; } i++; return; }
      } else if (t[i] === '[') {
        i++; ws();
        if (t[i] === ']') { i++; return; }
        for (;;) { val(); ws(); if (t[i] === ',') { i++; continue; } i++; return; }
      } else if (t[i] === '"') str();
      else while (i < t.length && !',}] \t\n\r'.includes(t[i])) i++;
    };
    val();
    return found;
  };
  const d = dupes(text);
  if (d.length > 0) throw new Error(`duplicate key ${d.map((k) => JSON.stringify(k)).join(', ')}`);
  return v;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));

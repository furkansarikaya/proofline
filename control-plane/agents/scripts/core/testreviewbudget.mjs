// @ts-check
// The plan's `## Test review budget` (A359, issue 338 C1): how far the REVIEW_TESTS loop may go, stated in the PLAN (the user approves the plan) so nobody types a cap at hour 6.
//   - rounds: N     the most REVIEW_TESTS rounds (REVIEW_TESTS records) before the gate stops with `test review cap reached` and asks the user
//   - minutes: N    the most minutes of the test-review loop, counted by the control plane's clock: the mutant work of the tests reviewer's own dispatches (A379, A402, `reviewLoopClock`);
//                   at the cap a failing REVIEW_TESTS stops the loop as the round cap does
//   - mutants: N    the mutation budget the reviewer needs, stated outright
//   - units: N      the number of changed production units; the budget is MUTANTS_PER_UNIT mutants for each
//   - lines: N      the number of changed production lines; the budget is one mutant per MUTANT_LINES lines
//   - per_unit: N   A433 (issue 447 AC-1): the most mutants of the first round's whole-unit sweep in ONE unit (an operator mutant per comparison, literal, regex alternative and boolean branch,
//                   both directions of each limit); the control plane refuses a further mutant of a unit at it (`mutant-record`), and `units` x `per_unit` replaces units x MUTANTS_PER_UNIT
// The mutation budget the plan needs is the largest of: one claim mutant per `## Tests` criterion (the validator floor), `mutants`, units x 4 (x per_unit when given) and lines / 25. A plan field only
// REQUESTS a budget above test_trust.mutation_budget: raising it is still the user's `mutation_budget` approval (Core invariant 3). A leaf module: no I/O.
import { textLines } from './records.mjs';

export const MUTANTS_PER_UNIT = 4;
export const MUTANT_LINES = 25;
export const MAX_FIELD = 100000;

/**
 * @param {string} plan a PLAN.md byte string
 * @returns {{ present: boolean, rounds: number | null, minutes: number | null, mutants: number | null, units: number | null, lines: number | null, perUnit: number | null, errors: string[] }}
 */
export function parseReviewBudget(plan) {
  /** @type {Record<string, number | null>} */ const v = { rounds: null, minutes: null, mutants: null, units: null, lines: null, per_unit: null };
  /** @type {string[]} */ const errors = [];
  let inside = false; let present = false;
  for (const line of textLines(plan)) {
    if (line.startsWith('## ')) { inside = /^## Test review budget[ \t]*$/.test(line); if (inside) present = true; continue; }
    if (!inside) continue;
    const m = /^[ \t]*[-*][ \t]*(rounds|minutes|mutants|units|lines|per_unit):[ \t]*([0-9]+)[ \t]*$/.exec(line);
    if (m) {
      const n = Number(m[2]);
      if (!(n >= 1 && n <= MAX_FIELD)) errors.push(`${m[1]}: ${m[2]} is outside 1..${MAX_FIELD}`); else if (v[m[1]] !== null) errors.push(`${m[1]} is given twice`); else v[m[1]] = n;
    } else if (/^[ \t]*[-*]/.test(line)) errors.push(`unknown line: ${line.trim().slice(0, 60)}`);
  }
  return { present, rounds: v.rounds, minutes: v.minutes, mutants: v.mutants, units: v.units, lines: v.lines, perUnit: v.per_unit, errors };
}

/** A ledger row as `parseLedgerLine` returns it (the fields the clock reads). @typedef {{ seq: number, event: string, role: string, epoch: string, detail: string }} ClockRow */

/** The decision file of a dispatch of the tests reviewer, as the `decide` row names it first in its detail (`<NNN>-reviewer-tests.decision runtime=...`). */
const TESTS_DISPATCH = /^[0-9]{3}-reviewer-tests\.decision( |$)/;

/**
 * A407: the word the control plane writes into the `decide` row of a tests reviewer dispatch made by this version (`<NNN>-reviewer-tests.decision ... claims=narrow signals=...`).
 * A review dispatched with it must give EVERY claim mutant the narrow form (files and command, or scope full-suite with a reason); a run whose sealed ledger has no such row (a run
 * dispatched by an earlier version, a run on the Agent path without `decide`, the Core invariant fixtures, which submit with no dispatch) is read in the older form as before.
 */
export const NARROW_CLAIMS = 'claims=narrow';
const NARROW_DISPATCH = /^[0-9]{3}-reviewer-tests\.decision (?:[^ ]+ )*claims=narrow( |$)/;

/** True when a `decide` row of the run's ledger records a tests reviewer dispatch with the narrow claim form (A407). @param {ClockRow[]} rows the `decide` rows */
export function narrowClaimsDispatched(rows) {
  return rows.some((r) => r.event === 'decide' && NARROW_DISPATCH.test(r.detail));
}

/** The ledger row of a tests reviewer result (`record:reviewer:<RESULT>` with `gate=REVIEW_TESTS`, written by the control plane when the result is recorded): it ends that dispatch. */
const TESTS_RESULT = / gate=REVIEW_TESTS( |$)/;

/**
 * The clock of the test review loop (A379, issue 338 C1; A402, issue 394): the minutes of MUTANT WORK in the tests reviewer's own dispatches, never the wall-clock time of the loop.
 * The loop is the sealed ledger after the last `REOPEN` row or the last REVIEW_TESTS pass (`gate:REVIEW_TESTS:pass`, whichever is later: a passed review ends its loop, and a later
 * failure on a changed tree opens a new one). Inside it every dispatch of the tests reviewer is a window: it opens at the `decide` row of a reviewer dispatch with focus tests (written by
 * the control plane for dispatch.sh and for the Agent path), or at a `mutant-result` row the reviewer wrote outside any window, and it closes at the reviewer's REVIEW_TESTS result row
 * (`record:reviewer:...` with `gate=REVIEW_TESTS`) or at the next tests dispatch. Every window, the one still open too, counts from its start to its LAST `mutant-result` row (0 when it recorded none): the
 * claim mutants come first in a review (test-trust DIFF.md), so the isolated repeats, the timing runs and the diff reading after the last mutant are not counted, and neither is the time
 * between dispatches (the implementer, the other reviewers, security, QA, every wait); a reviewer that records no mutant adds 0 minutes and the round cap still bounds it. Only the control plane's own
 * `epoch=` of those rows is read, never a time an agent supplies. `start` is the earliest window start (null: no row, the minutes are not counted and the round cap alone bounds the loop;
 * the caller says `not recorded`), `seq` its ledger row. A negative span counts as 0 and a row after NOW (a clock that went back) counts to NOW. A leaf function: NOW is the caller's argument.
 * @param {ClockRow[]} rows the run's ledger rows in file order @param {number} nowEpoch the current time in seconds
 * @returns {{ start: number | null, seq: number | null, seconds: number }}
 */
export function reviewLoopClock(rows, nowEpoch) {
  let from = 0;
  rows.forEach((r, i) => { if (r.event === 'REOPEN' || r.event === 'gate:REVIEW_TESTS:pass') from = i + 1; });
  /** @type {number | null} */ let start = null; /** @type {number | null} */ let seq = null;
  /** @type {number | null} */ let open = null; /** @type {number | null} */ let last = null;
  let seconds = 0;
  const close = () => { if (open !== null && last !== null) seconds += Math.max(0, Math.min(last, nowEpoch) - open); open = null; last = null; };
  const mark = (/** @type {number} */ e, /** @type {number} */ s) => { if (start === null || e < start) { start = e; seq = s; } };
  for (const r of rows.slice(from)) {
    const valid = /^[0-9]{1,12}$/.test(r.epoch);
    const e = Number(r.epoch);
    if (r.event === 'decide' && TESTS_DISPATCH.test(r.detail)) {
      close();
      if (valid) { open = e; mark(e, r.seq); }
    } else if (r.event === 'mutant-result' && r.role === 'reviewer') {
      if (!valid) continue;
      if (open === null) open = e;
      last = e; mark(e, r.seq);
    } else if (r.event.startsWith('record:reviewer:') && TESTS_RESULT.test(r.detail)) close();
  }
  close();
  return { start, seq, seconds };
}

/**
 * True when the loop has used its minutes: the start is recorded and at least MINUTES x 60 seconds have passed since it. @param {{ start: number | null, seconds: number }} clock
 * @param {number} minutes the cap (the plan's, else the config's; a missing or invalid value is the default, never no cap)
 */
export function reviewMinutesUsed(clock, minutes) {
  return clock.start !== null && clock.seconds >= minutes * 60;
}

/**
 * The lines of PLAN `## Tests` that name a criterion (A402): `- AC-n: <file> "<test name>" ...`, the file being the first word after the colon (a code span or a bare word) when it
 * looks like a path (it holds a `/` or a `.`), else '' (no mapped file). Criteria keep the spelling of the plan, compared upper case with leading zeros dropped.
 * @param {string} plan @returns {Array<{ ac: string, file: string, name: string }>}
 */
export function planTestMap(plan) {
  /** @type {Array<{ ac: string, file: string, name: string }>} */ const out = [];
  let inside = false;
  for (const line of textLines(plan)) {
    if (line.startsWith('## ')) { inside = /^## Tests[ \t]*$/.test(line); continue; }
    if (!inside) continue;
    const m = /^[ \t]*[-*][ \t]+(AC-[0-9]+):[ \t]*(`[^`]+`|[^ \t`"]+)?[ \t]*(?:"([^"]*)")?/i.exec(line);
    if (m === null) continue;
    const w = (m[2] ?? '').replace(/^`|`$/g, '').trim();
    out.push({ ac: m[1].replace(/[a-z]/g, (c) => c.toUpperCase()).replace(/-0+(?=[0-9])/, '-'), file: w !== '' && !/[ \t]/.test(w) && /[/.]/.test(w) ? w : '', name: (m[3] ?? '').trim() });
  }
  return out;
}

/**
 * The plan-stage estimate of the tests review (A402, issue 394): one line for the plan approval request, '' when the plan has no `## Tests` criteria. Each claim mutant runs the files
 * the plan maps to its criterion once, so the estimate is the sum over the criteria of the recorded durations of their files. A file's recorded duration is the sum of the recorded
 * durations (DURATIONS: lower-case test name -> milliseconds, from the GREEN records) of the tests the plan names in it; a file with none takes the median of the files that have one;
 * no recorded file at all is an unknown estimate, never a guess. A criterion with no mapped file runs the whole test command and is counted as not estimated. Advisory: it never blocks.
 * @param {string} plan @param {Map<string, number>} durations @param {number} cap the minutes cap (the plan's, else the config's)
 */
export function reviewEstimateLine(plan, durations, cap) {
  const map = planTestMap(plan);
  const acs = [...new Set(map.map((r) => r.ac))];
  if (acs.length === 0) return '';
  const files = [...new Set(map.map((r) => r.file).filter((f) => f !== ''))];
  /** @type {Map<string, number>} */ const fileMs = new Map();
  for (const f of files) {
    const named = [...new Set(map.filter((r) => r.file === f && r.name !== '').map((r) => r.name.replace(/[A-Z]/g, (c) => c.toLowerCase())))];
    const ms = named.filter((n) => durations.has(n)).map((n) => /** @type {number} */ (durations.get(n)));
    if (ms.length > 0) fileMs.set(f, ms.reduce((a, b) => a + b, 0));
  }
  const head = `   test review estimate: ${acs.length} criteria in ${files.length} test file${files.length === 1 ? '' : 's'}`;
  if (fileMs.size === 0) return `${head}, no recorded duration for those files yet (estimate unknown; it is advisory); cap ${cap} minutes`;
  const known = [...fileMs.values()].sort((a, b) => a - b);
  const median = known.length % 2 === 1 ? known[(known.length - 1) / 2] : (known[known.length / 2 - 1] + known[known.length / 2]) / 2;
  let total = 0; let unmapped = 0;
  for (const ac of acs) {
    const own = [...new Set(map.filter((r) => r.ac === ac && r.file !== '').map((r) => r.file))];
    if (own.length === 0) { unmapped++; continue; }
    for (const f of own) total += fileMs.get(f) ?? median;
  }
  const minutes = Math.ceil(total / 60000);
  const rest = unmapped > 0 ? ` (${unmapped} criteria with no mapped file run the whole test command and are not estimated)` : '';
  const over = minutes > cap ? `: the estimate is above the cap; raise minutes in the plan's ## Test review budget, or the review stops at the cap and lists the criteria left as not mutated for your acceptance` : '';
  return `${head}, about ${minutes} minutes of claim mutant runs by the recorded durations of those files${rest}; cap ${cap} minutes${over}`;
}

/** The mutation budget a plan needs: the largest of the criteria floor and what its Test review budget states or derives. @param {string} plan @param {number} acs the number of `## Tests` criteria */
export function mutantNeed(plan, acs) {
  const b = parseReviewBudget(plan);
  return Math.max(acs, b.mutants ?? 0, (b.units ?? 0) * (b.perUnit ?? MUTANTS_PER_UNIT), Math.ceil((b.lines ?? 0) / MUTANT_LINES));
}

// @ts-check
// The Codex usage-limit window of a project (A411, issue 402 AC-6). The first Codex dispatch that fails over at reason=limit stores the instant the runtime said the
// limit resets ("try again at 5:36 AM", "try again in 3 hours 5 minutes"); until that instant every dispatch of any role that the policy gives to Codex goes to Claude
// directly, with no Codex attempt and no second failover note. The state is one file shared by every run of the project (.agents/local/codex-limit, in the main
// checkout). A limit lifted early still sends work to Claude until the stored instant, so the window is never open-ended: a reset time that cannot be read gives a
// short window (FALLBACK_S), and a printed one is used only when it lies within MAX_WINDOW_S. Deleting the file ends the window at once. Only Codex's own usage-limit
// line opens a window and names its reset (a 429 or an overload keeps the failover of each dispatch); a stored window is read back only when it is one this module
// could have written (bounded instants, known source, plain names), and the file is written through a fresh temporary file, never through a link.
// The parsing and the check take the time as an argument (the clock is read by the dispatcher only), so tests pass fixed instants.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';
import { asciiLower } from './shellglob.mjs';

/** The window when the log names no reset time that can be read: 30 minutes. */
export const FALLBACK_S = 1800;
/** A printed reset further away than this is not trusted (Codex prints at most a weekly reset). */
export const MAX_WINDOW_S = 8 * 86400;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const UNIT_S = /** @type {Record<string, number>} */ ({ d: 86400, h: 3600, m: 60, s: 1 });

/** Codex's own usage-limit message ("You've hit your usage limit", a quota); a 429 or an overload is not one. */
const RE_USAGE = /usage limit|hit your limit|quota/i;

/** The last usage-limit line of the log's last 60 lines, or null when there is none. @param {string} log @returns {string | null} */
export function usageLimitLine(log) {
  const rows = log.split('\n').slice(-60);
  for (let i = rows.length - 1; i >= 0; i--) if (RE_USAGE.test(/** @type {string} */ (rows[i]))) return /** @type {string} */ (rows[i]);
  return null;
}

/**
 * The reset the runtime named ('' when none): the "try again in|at" of the usage-limit line itself, never of another line of the log (a model's output can print one).
 * @param {string} log
 */
export function resetText(log) {
  const line = usageLimitLine(log);
  if (line === null) return '';
  const m = /try again (?:in|at) [^\n]*/i.exec(line);
  return m ? m[0].slice(0, 160) : '';
}

/** A zone written after the time (UTC, GMT, Z, +03:00, -0500), in minutes east of UTC; null when there is none. @param {string | undefined} z */
function zoneMinutes(z) {
  if (z === undefined || z === '') return null;
  if (/^(utc|gmt|z)$/i.test(z)) return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(z);
  if (!m) return null;
  const v = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -v : v;
}

/**
 * The instant (epoch seconds) a Codex log says its usage limit resets, or null when it names none that can be trusted. A clock time with no date is its next
 * occurrence after NOW; the zone is the one written after the time, else TZ (the system's offset at NOW, minutes east of UTC). A reset that is not after NOW or is
 * more than MAX_WINDOW_S away is null.
 * @param {string} log @param {number} now epoch seconds @param {number} tz minutes east of UTC
 * @returns {number | null}
 */
export function parseResetAt(log, now, tz) {
  const text = resetText(log);
  if (text === '') return null;
  /** @type {number | null} */ let at = null;
  const rel = /^try again in (.*)$/i.exec(text);
  if (rel) {
    let s = 0; let n = 0;
    for (const m of (/** @type {string} */ (rel[1])).matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])/gi)) {
      s += Number(m[1]) * /** @type {number} */ (UNIT_S[asciiLower(/** @type {string} */ (m[2]))[0] ?? 's']); n++;
    }
    if (n > 0) at = now + s;
  } else {
    const m = /^try again at (?:([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4}),? )?(\d{1,2}):(\d{2})(?::\d{2})? ?(?:([AaPp])\.?[Mm]\.?)?(?: ?(UTC|GMT|Z|[+-]\d{2}:?\d{2})(?![0-9A-Za-z]))?/i.exec(text);
    if (!m) return null;
    let h = Number(m[4]); const mi = Number(m[5]);
    const ap = asciiLower(m[6] ?? '');
    if (mi > 59) return null;
    if (ap !== '') { if (h < 1 || h > 12) return null; h = (h % 12) + (ap === 'p' ? 12 : 0); } else if (h > 23) return null;
    const zone = zoneMinutes(m[7]);
    const off = zone ?? tz;
    if (m[1] !== undefined) {
      const mo = MONTHS.indexOf(asciiLower(m[1].slice(0, 3)));
      const day = Number(m[2]); const year = Number(m[3]);
      if (mo < 0) return null;
      const ms = Date.UTC(year, mo, day, h, mi);
      if (new Date(ms).getUTCDate() !== day) return null;
      at = ms / 1000 - off * 60;
    } else {
      const local = now + off * 60;
      const dayStart = local - (((local % 86400) + 86400) % 86400);
      at = dayStart + h * 3600 + mi * 60 - off * 60;
      if (at <= now) at += 86400;
    }
  }
  if (at === null || at <= now || at - now > MAX_WINDOW_S) return null;
  return at;
}

/**
 * The window a Codex limit failover opens: the printed reset, else NOW + FALLBACK_S; null when the log has no usage-limit line (a 429 or an overload opens none).
 * @param {string} log @param {number} now @param {number} tz
 * @returns {{ until: number, source: 'printed' | 'fallback', printed: string } | null}
 */
export function limitWindow(log, now, tz) {
  if (usageLimitLine(log) === null) return null;
  const at = parseResetAt(log, now, tz);
  return at === null ? { until: now + FALLBACK_S, source: 'fallback', printed: resetText(log) } : { until: at, source: 'printed', printed: resetText(log) };
}

/** @typedef {{ until: number, source: 'printed' | 'fallback', set: number, by: string }} LimitState */

const NAME = /^[A-Za-z0-9._-]{1,64}$/;

/** The state file of a project. @param {string} sharedMain the main checkout */
export function limitFile(sharedMain) { return `${sharedMain}/.agents/local/codex-limit`; }

/** @param {number} e */
export const isoOf = (e) => new Date(e * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * The stored window at NOW, or null when there is none or it is not one this module could have written: a regular file (no link) of at most 4 KiB, set no later
 * than NOW, ending at most MAX_WINDOW_S after it was set and after NOW, source printed or fallback, task and role of [A-Za-z0-9._-].
 * @param {string} file @param {number} now @returns {LimitState | null}
 */
export function readLimit(file, now) {
  let t = '';
  let fd = -1;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 4096) return null;
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) { const n = readSync(fd, buf, got, st.size - got, got); if (n <= 0) break; got += n; }
    t = buf.subarray(0, got).toString('latin1');
  } catch { return null; } finally { if (fd >= 0) closeSync(fd); }
  const v = (/** @type {string} */ k) => { const l = t.split('\n').find((x) => x.startsWith(`${k}=`)); return l === undefined ? '' : l.slice(k.length + 1); };
  const digits = (/** @type {string} */ x) => /^[0-9]{1,12}$/.test(x);
  if (!digits(v('until_epoch')) || !digits(v('set_epoch'))) return null;
  const until = Number(v('until_epoch')); const set = Number(v('set_epoch'));
  if (set > now || until - set > MAX_WINDOW_S || until > now + MAX_WINDOW_S) return null;
  const source = v('source');
  if (source !== 'printed' && source !== 'fallback') return null;
  if (!NAME.test(v('set_task')) || !NAME.test(v('set_role'))) return null;
  return { until, source, set, by: `${v('set_task')}/${v('set_role')}` };
}

/** Is the window open at NOW? @param {LimitState | null} state @param {number} now */
export function limitActive(state, now) { return state !== null && now < state.until; }

let tmpSeq = 0;

/**
 * Store the window (replaces an earlier one: the latest limit message is the runtime's latest word). The text goes to a temporary file of a fresh name (pid and a
 * counter) created exclusively and never through a link, then is renamed over the target; a target that is not a regular file (a link, a folder) is refused. Best
 * effort: false leaves the dispatch as before.
 * @param {string} file @param {{ until: number, source: string, printed: string }} w @param {number} now @param {string} task @param {string} role
 */
export function writeLimit(file, w, now, task, role) {
  if (!NAME.test(task) || !NAME.test(role)) return false;
  const clean = (/** @type {string} */ s) => s.replace(/[^ -~]/g, '?');
  const text = `until_epoch=${w.until}\nuntil=${isoOf(w.until)}\nsource=${w.source}\nset_epoch=${now}\nset_task=${task}\nset_role=${role}\nprinted=${clean(w.printed)}\n`;
  let tmp = '';
  let fd = -1;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    try { if (!lstatSync(file).isFile()) return false; } catch (e) { if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') return false; }
    // a name that exists (whatever it is, a planted link included) is skipped, never opened or removed
    for (let i = 0; i < 100 && fd < 0; i++) {
      const name = `${file}.${process.pid}.${++tmpSeq}.tmp`;
      try { fd = openSync(name, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600); tmp = name; } catch (e) {
        if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'EEXIST') return false;
      }
    }
    if (fd < 0) return false;
    writeSync(fd, Buffer.from(text, 'latin1'));
    closeSync(fd); fd = -1;
    renameSync(tmp, file);
    return true;
  } catch {
    if (fd >= 0) closeSync(fd);
    if (tmp !== '') rmSync(tmp, { force: true });   // only the file this call created
    return false;
  }
}

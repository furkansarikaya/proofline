// @ts-check
// The Codex usage-limit window of a project (A411, issue 402 AC-6). The first Codex dispatch that fails over at reason=limit stores the instant the runtime said the
// limit resets ("try again at 5:36 AM", "try again in 3 hours 5 minutes"); until that instant every dispatch of any role that the policy gives to Codex goes to Claude
// directly, with no Codex attempt and no second failover note. The state is one file shared by every run of the project (.agents/local/codex-limit, in the main
// checkout). A limit lifted early still sends work to Claude until the stored instant, so the window is never open-ended: a reset time that cannot be read gives a
// short window (FALLBACK_S), and a printed one is used only when it lies within MAX_WINDOW_S. Deleting the file ends the window at once.
// The parsing and the check take the time as an argument (the clock is read by the dispatcher only), so tests pass fixed instants.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The window when the log names no reset time that can be read: 30 minutes. */
export const FALLBACK_S = 1800;
/** A printed reset further away than this is not trusted (Codex prints at most a weekly reset). */
export const MAX_WINDOW_S = 8 * 86400;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const UNIT_S = /** @type {Record<string, number>} */ ({ d: 86400, h: 3600, m: 60, s: 1 });

/** The line of the log that names the reset ('' when none): the last "try again in|at" of the last 60 lines. @param {string} log */
export function resetText(log) {
  const rows = log.split('\n').slice(-60);
  for (let i = rows.length - 1; i >= 0; i--) {
    const m = /try again (?:in|at) [^\n]*/i.exec(/** @type {string} */ (rows[i]));
    if (m) return m[0].slice(0, 160);
  }
  return '';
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
      s += Number(m[1]) * /** @type {number} */ (UNIT_S[/** @type {string} */ (m[2]).toLowerCase()[0] ?? 's']); n++;
    }
    if (n > 0) at = now + s;
  } else {
    const m = /^try again at (?:([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4}),? )?(\d{1,2}):(\d{2})(?::\d{2})? ?(?:([AaPp])\.?[Mm]\.?)?(?: ?(UTC|GMT|Z|[+-]\d{2}:?\d{2})(?![0-9A-Za-z]))?/i.exec(text);
    if (!m) return null;
    let h = Number(m[4]); const mi = Number(m[5]);
    const ap = (m[6] ?? '').toLowerCase();
    if (mi > 59) return null;
    if (ap !== '') { if (h < 1 || h > 12) return null; h = (h % 12) + (ap === 'p' ? 12 : 0); } else if (h > 23) return null;
    const zone = zoneMinutes(m[7]);
    const off = zone ?? tz;
    if (m[1] !== undefined) {
      const mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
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
 * The window a Codex limit failover opens: the printed reset, else NOW + FALLBACK_S.
 * @param {string} log @param {number} now @param {number} tz
 * @returns {{ until: number, source: 'printed' | 'fallback', printed: string }}
 */
export function limitWindow(log, now, tz) {
  const at = parseResetAt(log, now, tz);
  return at === null ? { until: now + FALLBACK_S, source: 'fallback', printed: resetText(log) } : { until: at, source: 'printed', printed: resetText(log) };
}

/** @typedef {{ until: number, source: string, set: number, by: string }} LimitState */

/** The state file of a project. @param {string} sharedMain the main checkout */
export function limitFile(sharedMain) { return `${sharedMain}/.agents/local/codex-limit`; }

/** @param {number} e */
export const isoOf = (e) => new Date(e * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The stored window, or null when there is none or it cannot be read. @param {string} file @returns {LimitState | null} */
export function readLimit(file) {
  let t = '';
  try { t = readFileSync(file, 'latin1'); } catch { return null; }
  const v = (/** @type {string} */ k) => { const l = t.split('\n').find((x) => x.startsWith(`${k}=`)); return l === undefined ? '' : l.slice(k.length + 1); };
  if (!/^[0-9]+$/.test(v('until_epoch'))) return null;
  return { until: Number(v('until_epoch')), source: v('source'), set: Number(v('set_epoch') || '0'), by: v('set_by') };
}

/** Is the window open at NOW? @param {LimitState | null} state @param {number} now */
export function limitActive(state, now) { return state !== null && now < state.until; }

/**
 * Store the window (replaces an earlier one: the latest limit message is the runtime's latest word). Best effort: a write that fails leaves the dispatch as before.
 * @param {string} file @param {{ until: number, source: string, printed: string }} w @param {number} now @param {string} by "<task>/<role>"
 */
export function writeLimit(file, w, now, by) {
  const clean = (/** @type {string} */ s) => s.replace(/[^ -~]/g, '?');
  const text = `until_epoch=${w.until}\nuntil=${isoOf(w.until)}\nsource=${w.source}\nset_epoch=${now}\nset_by=${clean(by)}\nprinted=${clean(w.printed)}\n`;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, text, 'latin1');
    renameSync(`${file}.tmp`, file);
    return true;
  } catch { return false; }
}

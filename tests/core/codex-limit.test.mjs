// @ts-check
// A411 (issue 402 AC-6): the reset instant of a Codex usage limit, read from the text the runtime printed, and the window it opens. Every instant is fixed here (no clock
// is read): NOW is 2026-12-01 03:00 UTC, which is 06:00 in a +03:00 zone.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { FALLBACK_S, MAX_WINDOW_S, isoOf, limitActive, limitWindow, parseResetAt, readLimit, writeLimit } from '../../control-plane/agents/scripts/core/codexlimit.mjs';
import { tempDir } from '../lib/tempdir.mjs';
import { skipOnWin32 } from '../lib/winpath.mjs';

const utc = (/** @type {number} */ y, /** @type {number} */ mo, /** @type {number} */ d, /** @type {number} */ h, /** @type {number} */ mi) => Date.UTC(y, mo - 1, d, h, mi) / 1000;
const NOW = utc(2026, 12, 1, 3, 0);
const TZ = 180;
const GH47 = "■ You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 5:36 AM.\n";
/** Codex's own usage-limit line ending in TAIL. @param {string} tail */
const lim = (tail) => `ERROR: You've hit your usage limit. Upgrade to Pro or ${tail}\n`;
/** @param {string} log @param {number} [now] @param {number} [tz] */
const at = (log, now = NOW, tz = TZ) => isoOf(/** @type {number} */ (parseResetAt(log, now, tz)));
const linkTest = skipOnWin32(test, 'a symbolic link needs a privilege on Windows');

describe('the reset instant a Codex log prints', () => {
  test('a clock time with no date is its next occurrence in the system zone (GH-47: "try again at 5:36 AM")', () => {
    assert.equal(at(GH47), '2026-12-02T02:36:00Z', '06:00 local is past 05:36: the next 05:36 is tomorrow');
    assert.equal(at(GH47, utc(2026, 12, 1, 1, 0)), '2026-12-01T02:36:00Z', '04:00 local: today at 05:36');
    assert.equal(at(lim('try again at 5:36 PM.')), '2026-12-01T14:36:00Z');
    assert.equal(at(lim('try again at 12:10 AM.'), NOW, 0), '2026-12-02T00:10:00Z');
    assert.equal(at(lim('try again at 17:05')), '2026-12-01T14:05:00Z', 'a 24-hour clock time');
  });
  test('a zone written after the time wins over the system zone; a date is used as printed', () => {
    assert.equal(at(lim('try again at 5:36 AM UTC.')), '2026-12-01T05:36:00Z');
    assert.equal(at(lim('try again at 5:36 AM -05:00.')), '2026-12-01T10:36:00Z');
    assert.equal(at(lim('try again at Dec 3rd, 2026 5:36 AM.')), '2026-12-03T02:36:00Z');
  });
  test('a relative reset is added to now', () => {
    assert.equal(parseResetAt(lim('try again in 4 days 18 hours 5 minutes.'), NOW, TZ), NOW + 4 * 86400 + 18 * 3600 + 5 * 60);
    assert.equal(parseResetAt(lim('try again in 45 minutes'), NOW, TZ), NOW + 2700);
  });
  test('the reset is read only from the usage-limit line itself: a "try again" a model printed into the log is not', () => {
    const log = `${GH47}worker: the API said try again in 7 days\n`;
    assert.equal(at(log), '2026-12-02T02:36:00Z');
    assert.equal(parseResetAt('model output: try again in 7 days\n', NOW, TZ), null);
    assert.equal(limitWindow(`${lim('please wait.')}note: try again in 7 days\n`, NOW, TZ)?.source, 'fallback');
  });
  test('no reset, an impossible one, one in the past or one too far away is not trusted: the window falls back to a short one, never an open-ended one', () => {
    for (const t of ["ERROR: You've hit your usage limit. Try again later.\n", lim('try again at 25:10'), lim('try again at 13:10 PM'), lim('try again at Feb 30th, 2027 5:36 AM'),
      lim('try again at Nov 3rd, 2026 5:36 AM'), lim('try again in 30 days'), lim('try again in 999999999999999999999 days'), lim('try again at Jan 1, 9999 5:00')]) {
      assert.equal(parseResetAt(t, NOW, TZ), null, t);
      assert.equal(limitWindow(t, NOW, TZ)?.until, NOW + FALLBACK_S, t);
      assert.equal(limitWindow(t, NOW, TZ)?.source, 'fallback', t);
    }
    assert.ok(FALLBACK_S <= 3600 && MAX_WINDOW_S <= 8 * 86400);
    assert.deepEqual(limitWindow(GH47, NOW, TZ), { until: utc(2026, 12, 2, 2, 36), source: 'printed', printed: 'try again at 5:36 AM.' });
  });
  test('a 429 or an overload is no usage limit: it opens no window (the failover of each dispatch stays)', () => {
    for (const t of ['API overloaded\n', 'HTTP 429 too many requests\n', 'rate_limit_error\n']) assert.equal(limitWindow(t, NOW, TZ), null, t);
    assert.equal(limitWindow('quota exceeded\n', NOW, TZ)?.source, 'fallback');
  });
});

describe('the stored window', () => {
  /** @returns {string} */
  const fresh = () => { const d = path.join(tempDir('codex-limit-'), '.agents/local'); mkdirSync(d, { recursive: true }); return path.join(d, 'codex-limit'); };
  test('open before the reset, closed at it; a missing file is no window', () => {
    const f = fresh();
    assert.equal(readLimit(f, NOW), null);
    assert.equal(limitActive(readLimit(f, NOW), NOW), false);
    assert.equal(writeLimit(f, /** @type {any} */ (limitWindow(GH47, NOW, TZ)), NOW, 'GH-47', 'reviewer'), true);
    const st = readLimit(f, NOW);
    assert.deepEqual(st, { until: utc(2026, 12, 2, 2, 36), source: 'printed', set: NOW, by: 'GH-47/reviewer' });
    assert.equal(limitActive(st, NOW), true);
    assert.equal(limitActive(readLimit(f, utc(2026, 12, 2, 2, 35)), utc(2026, 12, 2, 2, 35)), true);
    assert.equal(limitActive(readLimit(f, utc(2026, 12, 2, 2, 36)), utc(2026, 12, 2, 2, 36)), false, 'the limit has reset: Codex is tried again');
  });
  test('a planted file this module could not have written is no window: far future, set later than now, an unknown source, a set_by outside [A-Za-z0-9._-]', () => {
    const f = fresh();
    const good = { until_epoch: NOW + 600, set_epoch: NOW, source: 'printed', set_task: 'LC', set_role: 'reviewer' };
    const put = (/** @type {Record<string, string | number>} */ o) => writeFileSync(f, Object.entries({ ...good, ...o }).map(([k, v]) => `${k}=${v}\n`).join(''));
    put({});
    assert.notEqual(readLimit(f, NOW), null, 'the control case is read');
    for (const o of [{ until_epoch: 99999999999 }, { until_epoch: NOW + MAX_WINDOW_S + 1, set_epoch: NOW }, { set_epoch: NOW + 5 }, { until_epoch: NOW + 600, set_epoch: NOW - MAX_WINDOW_S }, { source: 'forever' }, { source: '' },
      { set_task: 'LC detail=forged' }, { set_role: 'reviewer;x' }, { set_task: '' }]) {
      put(o);
      assert.equal(readLimit(f, NOW), null, JSON.stringify(o));
    }
    writeFileSync(f, 'x'.repeat(5000));
    assert.equal(readLimit(f, NOW), null, 'larger than 4 KiB');
    assert.equal(writeLimit(f, { until: NOW + 60, source: 'printed', printed: '' }, NOW, 'LC', 'a/b'), false, 'a name outside the set is not written');
  });
  linkTest('the file is never written or read through a link: a link at the target is refused, a link at an old temporary name is not followed', () => {
    const f = fresh();
    const outside = path.join(tempDir('codex-limit-outside-'), 'victim');
    writeFileSync(outside, 'keep\n');
    // the temporary names this process can use next (pid and a counter) and the fixed name of the first version, all links to a file outside the project
    symlinkSync(outside, `${f}.tmp`);
    for (let i = 1; i <= 40; i++) symlinkSync(outside, `${f}.${process.pid}.${i}.tmp`);
    assert.equal(writeLimit(f, /** @type {any} */ (limitWindow(GH47, NOW, TZ)), NOW, 'LC', 'reviewer'), true);
    assert.equal(readFileSync(outside, 'utf8'), 'keep\n', 'nothing written through a planted temporary link');
    for (let i = 1; i <= 40; i++) assert.ok(existsSync(`${f}.${process.pid}.${i}.tmp`), 'a planted name is skipped, not removed');
    assert.notEqual(readLimit(f, NOW), null);
    const g = fresh();
    symlinkSync(outside, g);
    assert.equal(writeLimit(g, /** @type {any} */ (limitWindow(GH47, NOW, TZ)), NOW, 'LC', 'reviewer'), false, 'a link at the target is refused');
    assert.equal(readFileSync(outside, 'utf8'), 'keep\n');
    writeFileSync(outside, `until_epoch=${NOW + 600}\nset_epoch=${NOW}\nsource=printed\nset_task=LC\nset_role=reviewer\n`);
    assert.equal(readLimit(g, NOW), null, 'a link is not read');
  });
});

// @ts-check
// A411 (issue 402 AC-6): the reset instant of a Codex usage limit, read from the text the runtime printed, and the window it opens. Every instant is fixed here (no clock
// is read): NOW is 2026-12-01 03:00 UTC, which is 06:00 in a +03:00 zone.
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { FALLBACK_S, MAX_WINDOW_S, isoOf, limitActive, limitWindow, parseResetAt, readLimit, writeLimit } from '../../control-plane/agents/scripts/core/codexlimit.mjs';
import { tempDir } from '../lib/tempdir.mjs';

const utc = (/** @type {number} */ y, /** @type {number} */ mo, /** @type {number} */ d, /** @type {number} */ h, /** @type {number} */ mi) => Date.UTC(y, mo - 1, d, h, mi) / 1000;
const NOW = utc(2026, 12, 1, 3, 0);
const TZ = 180;
const GH47 = "■ You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 5:36 AM.\n";

describe('the reset instant a Codex log prints', () => {
  test('a clock time with no date is its next occurrence in the system zone (GH-47: "try again at 5:36 AM")', () => {
    assert.equal(isoOf(/** @type {number} */ (parseResetAt(GH47, NOW, TZ))), '2026-12-02T02:36:00Z', '06:00 local is past 05:36: the next 05:36 is tomorrow');
    assert.equal(isoOf(/** @type {number} */ (parseResetAt(GH47, utc(2026, 12, 1, 1, 0), TZ))), '2026-12-01T02:36:00Z', '04:00 local: today at 05:36');
    assert.equal(isoOf(/** @type {number} */ (parseResetAt('try again at 5:36 PM.\n', NOW, TZ))), '2026-12-01T14:36:00Z');
    assert.equal(isoOf(/** @type {number} */ (parseResetAt('try again at 12:10 AM.\n', NOW, 0))), '2026-12-02T00:10:00Z');
    assert.equal(isoOf(/** @type {number} */ (parseResetAt('try again at 17:05\n', NOW, TZ))), '2026-12-01T14:05:00Z', 'a 24-hour clock time');
  });
  test('a zone written after the time wins over the system zone; a date is used as printed', () => {
    assert.equal(isoOf(/** @type {number} */ (parseResetAt('try again at 5:36 AM UTC.\n', NOW, TZ))), '2026-12-01T05:36:00Z');
    assert.equal(isoOf(/** @type {number} */ (parseResetAt('try again at 5:36 AM -05:00.\n', NOW, TZ))), '2026-12-01T10:36:00Z');
    assert.equal(isoOf(/** @type {number} */ (parseResetAt('or try again at Dec 3rd, 2026 5:36 AM.\n', NOW, TZ))), '2026-12-03T02:36:00Z');
  });
  test('a relative reset is added to now', () => {
    assert.equal(parseResetAt('Upgrade to Pro or try again in 4 days 18 hours 5 minutes.\n', NOW, TZ), NOW + 4 * 86400 + 18 * 3600 + 5 * 60);
    assert.equal(parseResetAt('try again in 45 minutes\n', NOW, TZ), NOW + 2700);
  });
  test('no reset, an impossible one, one in the past or one too far away is not trusted: the window falls back to a short one, never an open-ended one', () => {
    for (const t of ["ERROR: You've hit your usage limit. Try again later.\n", 'try again at 25:10\n', 'try again at 13:10 PM\n', 'try again at Feb 30th, 2027 5:36 AM\n',
      'try again at Nov 3rd, 2026 5:36 AM\n', 'try again in 30 days\n', 'API overloaded\n']) {
      assert.equal(parseResetAt(t, NOW, TZ), null, t);
      assert.deepEqual(limitWindow(t, NOW, TZ).until, NOW + FALLBACK_S, t);
      assert.equal(limitWindow(t, NOW, TZ).source, 'fallback', t);
    }
    assert.ok(FALLBACK_S <= 3600 && MAX_WINDOW_S <= 8 * 86400);
    assert.deepEqual(limitWindow(GH47, NOW, TZ), { until: utc(2026, 12, 2, 2, 36), source: 'printed', printed: 'try again at 5:36 AM.' });
  });
});

describe('the stored window is checked against the time it is given', () => {
  test('open before the reset, closed at it; a missing or unreadable file is no window', () => {
    const f = path.join(tempDir('codex-limit-'), '.agents/local/codex-limit');
    assert.equal(readLimit(f), null);
    assert.equal(limitActive(readLimit(f), NOW), false);
    assert.equal(writeLimit(f, limitWindow(GH47, NOW, TZ), NOW, 'GH-47/reviewer'), true);
    const st = readLimit(f);
    assert.deepEqual(st, { until: utc(2026, 12, 2, 2, 36), source: 'printed', set: NOW, by: 'GH-47/reviewer' });
    assert.equal(limitActive(st, NOW), true);
    assert.equal(limitActive(st, utc(2026, 12, 2, 2, 35)), true);
    assert.equal(limitActive(st, utc(2026, 12, 2, 2, 36)), false, 'the limit has reset: Codex is tried again');
  });
});

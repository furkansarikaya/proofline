// @ts-check
// A414 (issue 410 AC-2, issue 409 AC-1 and AC-2): a waiver is bound to the finding's stable key (gate, focus, file, the content of the finding's line and its place among equal
// lines), never to the reviewer's wording or the finding id, so a reworded re-run finding is not asked again; a known deviation the user accepted with one answer to a question
// the control plane wrote covers the later findings with the same gate and key. The GH-48 rows of proofline-site (gates 009-011, 019-021, 023-025 and question 001) are replayed
// with their own texts on a fixture file whose lines stand for the cited lines. What stays asked: another line, another gate, more findings on a line than were decided, a
// SECRETS or SECURITY finding, an answer the user did not give, a question the control plane did not write or that was edited.
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { A, accepted, approveAsUser, buildState, cached, cleanEnv, codeKey, copyOf, gateStatus, must, rec, refused, say, scaffold, useCoreRun, wclose, wev, wopen } from '../lib/harness.mjs';
import { frozen, implement, rrun } from './risk-s2-lib.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';

import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { carriedWaiversForRows, designLineKey, findingWaiverKey } from '../../control-plane/agents/scripts/core/gates.mjs';

useCoreRun(runCore);
const RUN = '.agents/runs/LC';
// The lines the GH-48 findings cite, one per line of the fixture file (DocsSearch.astro:22/36/37/44 and docs.css:814/842/966 of proofline-site), and the test lines (guards.test.mjs:489,
// search.mjs:392/412). The line numbers in the rows are those of the first round; a fix round inserts one line on top, as in GH-48 (35 -> 36, 43 -> 44).
const IMPL = ['<dialog id="search" class="searchbox">', '<button class="sb-close" aria-label="Esc, close search">Esc</button>', '<pagefind-summary></pagefind-summary>', '<pagefind-results></pagefind-results>',
  '<button id="b-search" data-shortcut="/">', '.docs .bar { display: flex; flex-wrap: wrap }', '.docs .search-btn .word { display: none }', '.searchbox .pf-error { display: none }'];
const TESTS = ['guards write nothing, name the address in every failure and reject bad usage', 'QA-8: the close button has no label-content-name-mismatch and keeps its name', 'QA-9: no horizontal overflow from 320 to 1100 px, and the trigger keeps its box from 820 px'];
const SCAN = 'traced: the component markup; scan: rg -n pagefind impl.txt; instances: single';

/** A CRITICAL run at IMPLEMENTED whose impl.txt holds the eight cited lines and impl_test.txt the three tests; built once per code and copied. */
function implemented() {
  return copyOf(cached(`a414-${codeKey()}`, (work) => {
    const d = scaffold({ cls: 'CRITICAL' });
    buildState(() => {
      let w = wopen(d); appendFileSync(`${d}/impl_test.txt`, 'test: lookup returns the stored value\n'); wev(d, 'RED', 'fail'); wclose(d, w);
      w = wopen(d); appendFileSync(`${d}/impl.txt`, `${IMPL.join('\n')}\n`); appendFileSync(`${d}/impl_test.txt`, `${TESTS.join('\n')}\n`); wev(d, 'GREEN', 'pass'); wclose(d, w);
      must(d, ['handoff', 'LC', 'IMPLEMENTED']);
    });
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  }));
}
/** A fix round that inserts one line on top of impl.txt (every cited line moves down by one, its content stays). @param {string} d */
function shiftDown(d) {
  buildState(() => {
    must(d, ['handoff', 'LC', 'IMPLEMENTING']);
    const w = wopen(d); writeFileSync(`${d}/impl.txt`, `<!-- search panel -->\n${readFileSync(`${d}/impl.txt`, 'utf8')}`); wev(d, 'FIX', 'pass'); wclose(d, w);
    must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  });
}
/** impl.txt:N of the first round, after K inserted lines. @param {number} n @param {number} k */
const at = (n, k) => `impl.txt:${n + k}`;
const requests = (/** @type {string} */ d) => (existsSync(`${d}/${RUN}/approvals`) ? readdirSync(`${d}/${RUN}/approvals`).filter((n) => /-request-waive-/.test(n)).length : 0);
const waivers = (/** @type {string} */ d) => (existsSync(`${d}/${RUN}/waivers`) ? readdirSync(`${d}/${RUN}/waivers`).filter((n) => n.endsWith('.yaml')).sort() : []);
/** The user approves the waiver of each finding by name and the lead records it (the GH-48 path that is unchanged for a new decision). @param {string} d @param {string[]} ids */
function waiveByUser(d, ids) {
  buildState(() => { for (const f of ids) { approveAsUser(d, `waive:${f}`, `approve ${f}`); must(d, ['waive', 'LC', f, '--reason', 'the user accepted this finding for this task by name']); } });
}

// ---- issue 410 AC-2: the 13 waivers of GH-48 replayed against the reworded rows of gates 023, 024 and 025 ----------------------------------------------------------------

/** Round 1 of GH-48 (gates 009, 010, 011): the eight findings the user waived by name at 13:32. @param {number} k */
const ROUND1 = (k) => ({
  REVIEW_PLAN: [`REVIEW_PLAN-1|blocking|${at(3, k)}|C003/C004: frozen UI S3 no-result lines and polite announcement are absent in English and Turkish|traced: unconfigured summary`,
    `REVIEW_PLAN-2|blocking|${at(5, k)}|C003/C004: Esc after the slash shortcut does not return focus to the visible trigger|traced: docs.js clicks the trigger`,
    `REVIEW_PLAN-3|blocking|${at(4, k)}|C003/C004: index failure still announces new error copy, although visible error text is hidden|traced: docs.css hides the error`],
  REVIEW_RULES: [`REVIEW_RULES-1|blocking|${at(3, k)}|R002: The required English and Turkish no-result line is absent; the built-in zero-result announcement is assertive|${SCAN}`,
    `REVIEW_RULES-2|blocking|${at(5, k)}|R007: Escape after a shortcut does not return focus to the visible search button required by DESIGN-docs.md:75.|${SCAN}`,
    `REVIEW_RULES-3|blocking|${at(5, k)}|F001: With focus on the brand, slash then Escape restores the brand instead of the visible search trigger.|${SCAN}`,
    `REVIEW_RULES-4|blocking|${at(8, k)}|F003: An index-load failure still announces "Search failed" assertively to screen reader users|${SCAN}`,
    // a real defect of the round (not waived; the fix round of GH-48 fixed it)
    `REVIEW_RULES-5|blocking|${at(1, k)}|R005: Input focus ring uses -2px rather than the required 3px offset in DESIGN-docs.md:120.|${SCAN}`],
  REVIEW_TESTS: [`REVIEW_TESTS-1|blocking|impl_test.txt:2|F004 over_budget, confirmed: the control plane measured 2377.392 ms over the 2000 ms config budget|evidence/r2-npmtest-base-1.out`],
});
/** Round 4 of GH-48 (gates 019, 020, 021): the eight reworded, five new findings the user waived at 14:55. @param {number} k */
const ROUND4 = (k) => ({
  REVIEW_PLAN: [`REVIEW_PLAN-1|blocking|${at(3, k)}|C003/C004: frozen UI S3 no-result lines (No page matches.) and the polite announcement are absent in English and Turkish (waived by the user)|traced: summary`,
    `REVIEW_PLAN-2|blocking|${at(5, k)}|C003/C004: Esc after the slash shortcut does not return focus to the visible trigger (waived by the user)|traced: docs.js`,
    `REVIEW_PLAN-3|blocking|${at(4, k)}|C003/C004: index failure still announces new error copy in the assertive live region although the visible error text is hidden (waived by the user)|traced: results`,
    `REVIEW_PLAN-5|blocking|${at(2, k)}|C003/C004: the close button accessible name is Esc, close search; frozen PLAN T3 and UI S3 name it Close search|source line`,
    `REVIEW_PLAN-6|blocking|${at(6, k)}|C003: header layout differs from frozen UI S1 and PLAN ## UI S1 (icon, word and key from 820px, one row)|Chromium`],
  REVIEW_RULES: [`REVIEW_RULES-1|blocking|${at(3, k)}|R002: the no-result line "No page matches." is absent and the built-in zero-result announcement is assertive. KNOWN DEVIATION, waived by the user by name|${SCAN}`,
    `REVIEW_RULES-2|blocking|${at(5, k)}|R007: Escape after a shortcut does not return focus to the visible search button (DESIGN-docs.md:75). KNOWN DEVIATION, waived by the user by name|${SCAN}`,
    `REVIEW_RULES-3|blocking|${at(5, k)}|F001: slash then Escape restores the brand instead of the visible search trigger (below 820px the clicked #b-search is display none). KNOWN DEVIATION|${SCAN}`,
    `REVIEW_RULES-4|blocking|${at(8, k)}|F003: an index-load failure still announces "Search failed" assertively although .pf-error and .pf-summary are hidden. KNOWN DEVIATION|${SCAN}`,
    `REVIEW_RULES-7|blocking|${at(7, k)}|N3 (new, reproduced): from 900 to 1099 px the header trigger shows the icon only, and from 820 to 899 px the header becomes two rows|${SCAN}`],
  REVIEW_TESTS: [`REVIEW_TESTS-1|blocking|impl_test.txt:2|F004 over_budget, confirmed (waived by the user by name, kept with the same evidence): the control plane measured 2377.392 ms|evidence/r3`,
    `REVIEW_TESTS-2|blocking|impl_test.txt:3|F008 over_budget, confirmed: "QA-8: the close button has no label-content-name-mismatch and keeps its name" took 2692.391 ms (labelled unit)|evidence/r3`,
    `REVIEW_TESTS-3|blocking|impl_test.txt:4|F009 over_budget, confirmed: "QA-9: no horizontal overflow from 320 to 1100 px" took 2600.684 ms (labelled unit)|evidence/r3`],
});
/** Round 5 of GH-48 (gates 023, 024, 025): the 13 findings again, reworded once more; the user was asked for every one of them a second time. @param {number} k */
const ROUND5 = (k) => ({
  REVIEW_PLAN: [`REVIEW_PLAN-1|blocking|${at(3, k)}|UI S3 no-result line ("No page matches.") announced politely is absent: the summary element is an unconfigured pagefind-summary (waived by the user, same evidence)|s`,
    `REVIEW_PLAN-2|blocking|${at(5, k)}|After the / shortcut (docs.js clicks #b-search, unchanged), Esc does not return focus to the visible trigger, UI S3 Keyboard line says it does (waived by the user, same evidence)|t`,
    `REVIEW_PLAN-3|blocking|${at(4, k)}|On index failure the component still announces "Search failed" in an assertive live region; UI S3 error row says no new copy (waived by the user, same evidence)|c`,
    `REVIEW_PLAN-5|blocking|${at(2, k)}|Close button accessible name is "Esc, close search"; frozen PLAN T3 and UI S3 name it "Close search" (waived by the user, same evidence)|s`,
    `REVIEW_PLAN-6|blocking|${at(6, k)}|Header layout differs from frozen UI S1: two rows at 820 to 899px, icon-only trigger at 900 to 1099px (waived by the user, same evidence)|c`],
  REVIEW_RULES: [`REVIEW_RULES-1|blocking|${at(3, k)}|R002: the no-result line "No page matches." / "Eslesen sayfa yok." is absent (UI S3 asks for a polite one). KNOWN DEVIATION, waived by the user by name|${SCAN}`,
    `REVIEW_RULES-2|blocking|${at(5, k)}|R007: Escape after a shortcut does not return focus to the visible search button (DESIGN-docs.md:75). KNOWN DEVIATION, waived by the user by name|${SCAN}`,
    `REVIEW_RULES-3|blocking|${at(5, k)}|F001: slash then Escape restores the brand instead of the visible search trigger. KNOWN DEVIATION, waived by the user by name|${SCAN}`,
    `REVIEW_RULES-4|blocking|${at(8, k)}|F003: an index-load failure still announces "Search failed" assertively although .pf-error and .pf-summary are hidden (UI S3: no new copy). KNOWN DEVIATION|${SCAN}`,
    `REVIEW_RULES-7|blocking|${at(7, k)}|N3: from 900 to 1099 px the header trigger shows the icon only; DESIGN.md:92 and DESIGN-docs.md:74 say icon, word and key from 820px up. KNOWN DEVIATION|${SCAN}`],
  REVIEW_TESTS: [`REVIEW_TESTS-1|blocking|impl_test.txt:2|F004 over_budget, confirmed (waived by the user by name, kept with the same evidence): the control plane measured 2377.392 ms over the 2000 ms config budget|e`,
    `REVIEW_TESTS-2|blocking|impl_test.txt:3|F008 over_budget, confirmed (waived by the user by name, same evidence): QA-8 is a Chromium test labelled unit by the default-kind rule|e`,
    `REVIEW_TESTS-3|blocking|impl_test.txt:4|F009 over_budget, confirmed (waived by the user by name, same evidence): QA-9 is a Chromium test labelled unit by the default-kind rule|e`],
});
/** Record every gate of a round. @param {string} d @param {Record<string, string[]>} round */
function record(d, round) { buildState(() => { for (const [g, rows] of Object.entries(round)) rec(d, g, 'FAIL', rows); }); }

test('GH-48 replay (issue 410 AC-2): the 13 waivers carry the 5 reworded rows of gates 023-025 that keep a stable code, with no new request; a row without one, another line, gate or code, or one more finding of a code on a line is asked', () => {
  const d = implemented();
  record(d, ROUND1(0));
  waiveByUser(d, ['REVIEW_PLAN-1', 'REVIEW_PLAN-2', 'REVIEW_PLAN-3', 'REVIEW_RULES-1', 'REVIEW_RULES-2', 'REVIEW_RULES-3', 'REVIEW_RULES-4', 'REVIEW_TESTS-1']);
  shiftDown(d);
  record(d, ROUND4(1));
  // the eight earlier decisions carry over the new wording and the new line numbers: asking for one of them again is refused, a new finding is asked as before
  refused(A(d, ['request-approval', 'LC', 'waive:REVIEW_RULES-2']), 'a second request for a reworded, already waived finding', 'is already waived');
  waiveByUser(d, ['REVIEW_PLAN-5', 'REVIEW_PLAN-6', 'REVIEW_RULES-7', 'REVIEW_TESTS-2', 'REVIEW_TESTS-3']);
  assert.equal(waivers(d).length, 13);
  const asked = requests(d);
  record(d, ROUND5(1));
  // 5 of the 13 rows keep a stable code and are carried: the rule codes R002 and R007, and the sequential ids F004, F008 and F009 with their category over_budget.
  // The other 8 are asked as now (text only narrows a match): the five REVIEW_PLAN rows of gate 023 lost their C003/C004 code in the rewording, and F001, F003 (no category
  // after the sequential id) and N3 are a review's own numbers, not rules
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'waived', 'REVIEW_TESTS: the reworded rows of the last round are not covered by the earlier waivers');
  for (const f of ['REVIEW_RULES-1', 'REVIEW_RULES-2']) refused(A(d, ['request-approval', 'LC', `waive:${f}`]), `a third request for ${f}`, 'is already waived');
  assert.equal(requests(d), asked, 'an approval request was created for a finding the user already waived');
  assert.equal(waivers(d).length, 13, 'no waiver was written for the carried rows: the earlier records are the waiver');
  for (const g of ['REVIEW_PLAN', 'REVIEW_RULES']) assert.equal(gateStatus(d, g), 'fail', `${g}: a reworded finding without a stable code was carried`);
  for (const f of ['REVIEW_PLAN-1', 'REVIEW_RULES-3', 'REVIEW_RULES-7']) accepted(A(d, ['request-approval', 'LC', `waive:${f}`]), `${f}: a reworded row with no stable code is asked as now`);

  // AC-2 edges, each on top of the waived round: the same code on ANOTHER line, the same line in ANOTHER gate, a DIFFERENT problem (another code) on a waived line, one more
  // finding of a decided code on a line than were decided there
  const table = [
    ['another line', 'REVIEW_RULES', `REVIEW_RULES-9|blocking|${at(4, 1)}|R002: the no-result line "No page matches." is absent. KNOWN DEVIATION, waived by the user by name|${SCAN}`],
    ['another gate', 'REVIEW_TESTS', `REVIEW_TESTS-9|blocking|${at(7, 1)}|N3: from 900 to 1099 px the header trigger shows the icon only. KNOWN DEVIATION|traced`],
    ['another problem on the same line and gate', 'REVIEW_RULES', `REVIEW_RULES-9|blocking|${at(3, 1)}|R099: the summary element has no visible label|${SCAN}`],
    ['more findings of a code on a line than were decided', 'REVIEW_RULES', `REVIEW_RULES-9|blocking|${at(5, 1)}|R007: a second shortcut finding on the trigger line|${SCAN}`],
  ];
  for (const [what, g, row] of table) {
    const e = copyOf(d);
    const base = ROUND5(1)[/** @type {'REVIEW_TESTS' | 'REVIEW_RULES'} */ (g)];
    buildState(() => rec(e, g, 'FAIL', [...base, row]));
    assert.equal(gateStatus(e, g), 'fail', `${what}: the new row was carried by an earlier waiver`);
    accepted(A(e, ['request-approval', 'LC', `waive:${row.split('|')[0]}`]), `${what}: the new row is asked as now`);
  }
  // A420: the row id is the reviewer's row number (in GH-48 REVIEW_TESTS-2 was F004 over_budget at guards.test.mjs:489, an info row and F008 over_budget at search.mjs:392
  // in three rounds), never an identity: a codeless problem under the SAME id on the SAME waived line replaces the waived row and is asked, not carried
  const e = copyOf(d);
  const swapped = ROUND5(1).REVIEW_TESTS.map((r) => (r.startsWith('REVIEW_TESTS-1|') ? 'REVIEW_TESTS-1|blocking|impl_test.txt:2|the test reads the wall clock instead of an injected clock|e' : r));
  buildState(() => rec(e, 'REVIEW_TESTS', 'FAIL', swapped));
  assert.equal(gateStatus(e, 'REVIEW_TESTS'), 'fail', 'a different problem under the waived row id and line was carried by the id');
  accepted(A(e, ['request-approval', 'LC', 'waive:REVIEW_TESTS-1']), 'the same id with another problem is asked as now');
});

test('a SECURITY finding on a line an earlier review waiver covers is never carried, and SECRETS and SECURITY findings are never waived', () => {
  const d = implemented();
  record(d, { REVIEW_RULES: ROUND1(0).REVIEW_RULES });
  waiveByUser(d, ['REVIEW_RULES-1']);
  buildState(() => rec(d, 'SECURITY', 'FAIL', [`SECURITY-1|blocking|${at(3, 0)}|the summary element renders unescaped query text|traced: query -> innerHTML`]));
  assert.equal(gateStatus(d, 'SECURITY'), 'fail');
  refused(A(d, ['request-approval', 'LC', 'waive:SECURITY-1']), 'a SECURITY waiver', 'never waivable');
});

// ---- issue 409 AC-1 and AC-2: the known deviations the user accepted with one answer ------------------------------------------------------------------------------

/** Round 1 of GH-48 (gates 002 and 003) that the question named: the no-result line and the focus after the shortcut, plus an icon finding that is no deviation. */
const QROUND = {
  REVIEW_PLAN: [`REVIEW_PLAN-1|blocking|${at(3, 0)}|C003: AC-3 partial: frozen UI S3 lacks the planned no-result copy with polite announcement|PLAN.md`,
    `REVIEW_PLAN-2|blocking|${at(5, 0)}|C003: AC-3 partial: shortcut focus return of UI S3 is missing|PLAN.md`],
  REVIEW_RULES: [`REVIEW_RULES-2|blocking|${at(3, 0)}|R002: Empty-result copy differs from DESIGN-docs.md:94 in both languages.|${SCAN}`,
    `REVIEW_RULES-3|blocking|${at(1, 0)}|R003: Compact search SVG is defined outside the icon asset directory required by DESIGN.md:91.|${SCAN}`,
    `REVIEW_RULES-7|blocking|${at(5, 0)}|R007: Shortcut-close focus violates the button-return rule in DESIGN-docs.md:75.|${SCAN}`,
    `REVIEW_RULES-8|blocking|${at(5, 0)}|F001: Search opened by a shortcut returns focus to the prior page element instead of the visible search trigger.|${SCAN}`],
};
const REASON = 'the no-result line and the focus return after the shortcut need a script; AC-2 allows only docs.js and the component script';
const DEVS = 'REVIEW_PLAN-1,REVIEW_PLAN-2,REVIEW_RULES-2,REVIEW_RULES-7,REVIEW_RULES-8';

/** The lead asks the deviations question in session s1 (the control plane writes it). @param {string} d */
const askDevs = (d) => accepted(A(d, ['ask', 'LC', '--deviations', DEVS, '--reason', REASON], { env: { CLAUDE_CODE_SESSION_ID: 's1' } }), 'ask --deviations');
/** The user's answer as the prompt hook records it: in process, from the message it hands over. @param {string} d @param {string} text */
function userAnswers(d, text) {
  const s = say(d, text);
  /** @type {Buffer[]} */ const out = [];
  const io = { env: cleanEnv({}), cwd: d, scriptPath: `${d}/.agents/scripts/proofline-core.mjs`, stdout: { write: (/** @type {Buffer} */ b) => out.push(b) }, stderr: { write: (/** @type {Buffer} */ b) => out.push(b) }, promptCapture: { session: 's1', time: s.time, sha256: s.sha256, text } };
  const status = runCore(['answer', 'LC', '1', '--captured'], /** @type {any} */ (io));
  assert.equal(status, 0, Buffer.concat(out).toString());
}
/** The run with the round-1 findings recorded, built once and copied. */
function asked() {
  return copyOf(cached(`a414-q-${codeKey()}`, (work) => {
    const d = implemented();
    record(d, QROUND);
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  }));
}
/** Round 2 of GH-48 (gates 009 and 010) after a fix round that moved every line down by one. */
const ROUND2 = { REVIEW_PLAN: ROUND1(1).REVIEW_PLAN, REVIEW_RULES: ROUND1(1).REVIEW_RULES };

test('GH-48 question 001 (issue 409 AC-1): one answer accepts the deviations; the reworded findings of the next round are waived with that answer and its reason, no approval is requested', () => {
  const d = asked();
  askDevs(d);
  const q = readFileSync(`${d}/${RUN}/questions/001.md`, 'utf8');
  assert.match(q, /^kind: deviations$/m);
  assert.equal((q.match(/^ {3}DEVIATION: /gm) ?? []).length, 5);
  assert.match(q, /options: "accept deviations" \| "widen the task" \| "stop"/);
  userAnswers(d, 'accept deviations');
  assert.match(readFileSync(`${d}/${RUN}/LEDGER.log`, 'utf8'), /event=answer .*001\.md answered_by=user .*choice=accept-deviations/);
  shiftDown(d);
  record(d, ROUND2);
  const before = requests(d);
  refused(A(d, ['request-approval', 'LC', 'waive:REVIEW_RULES-1']), 'an approval request for a finding of an accepted deviation', 'rests on a deviation the user accepted');
  for (const f of ['REVIEW_PLAN-1', 'REVIEW_PLAN-2', 'REVIEW_RULES-1', 'REVIEW_RULES-2']) {
    const r = accepted(A(d, ['waive', 'LC', f]), `waive ${f} by the accepted deviation`);
    assert.match(r.out, /no approval was asked/);
  }
  const w = readFileSync(`${d}/${RUN}/waivers/${waivers(d).find((n) => n.endsWith('-REVIEW_RULES-2.yaml'))}`, 'utf8');
  assert.match(w, /^approval: "questions\/001\.answer\.md"$/m);
  assert.match(w, /^deviation: "questions\/001\.md"$/m);
  assert.ok(w.includes(REASON), 'the waiver does not carry the question\'s reason');
  assert.equal(requests(d), before, 'an approval request was created for a finding the user accepted with one answer');
  // AC-2: PLAN-3 and RULES-4 (the "Search failed" announcement) rest on no accepted deviation, and RULES-3 (F001: a sequential id, no stable code) cannot be tied
  // to the listed finding after its rewording: each needs its own approval, as now
  for (const f of ['REVIEW_PLAN-3', 'REVIEW_RULES-4', 'REVIEW_RULES-3']) {
    refused(A(d, ['waive', 'LC', f]), `${f} without an approval`, 'waive requires a specific --reason');
    refused(A(d, ['waive', 'LC', f, '--reason', 'the lead says it rests on the same deviation']), `${f} by the lead's word`, "needs the user's approval naming it");
    accepted(A(d, ['request-approval', 'LC', `waive:${f}`]), `${f} is asked as now`);
  }
});

test('issue 409 AC-2: the tie holds only for the user\'s own accepting answer to the control plane\'s unedited question, the same gate and line, and no more findings than listed', () => {
  /** @type {Array<[string, (d: string) => void, string]>} */
  const cases = [
    ['the lead typed the accepting answer', (d) => { askDevs(d); accepted(A(d, ['answer', 'LC', '1'], { input: 'accept deviations\n' }), 'typed answer'); }, 'REVIEW_RULES-1'],
    ['the user chose to widen the task', (d) => { askDevs(d); userAnswers(d, 'widen the task'); }, 'REVIEW_RULES-1'],
    ['the question was edited after it was asked', (d) => { askDevs(d); const f = `${d}/${RUN}/questions/001.md`; writeFileSync(f, readFileSync(f, 'utf8').replace('REVIEW_RULES-2 gate=REVIEW_RULES', 'REVIEW_RULES-2 gate=REVIEW_RULES ')); userAnswers(d, 'accept deviations'); }, 'REVIEW_RULES-1'],
    ['the lead wrote the deviation lines with plain ask', (d) => {
      askDevs(d); const text = readFileSync(`${d}/${RUN}/questions/001.md`, 'utf8');
      rmSync(`${d}/${RUN}/questions/001.md`);
      accepted(A(d, ['ask', 'LC'], { input: text.slice(text.indexOf('---\n') + 4), env: { CLAUDE_CODE_SESSION_ID: 's1' } }), 'plain ask'); userAnswers(d, 'accept deviations');
    }, 'REVIEW_RULES-1'],
    ['a finding on a line no deviation names', (d) => { askDevs(d); userAnswers(d, 'accept deviations'); }, 'REVIEW_RULES-4'],
  ];
  for (const [what, prepare, fid] of cases) {
    const d = asked();
    prepare(d);
    record(d, ROUND1(0));
    refused(A(d, ['waive', 'LC', fid]), what, 'waive requires a specific --reason');
    accepted(A(d, ['request-approval', 'LC', `waive:${fid}`]), `${what}: asked as now`);
  }
  // more findings on the shortcut line than the question listed (two): none of them is covered, it cannot be told which one is new
  const d = asked();
  askDevs(d); userAnswers(d, 'accept deviations');
  record(d, { REVIEW_RULES: [...ROUND1(0).REVIEW_RULES, `REVIEW_RULES-9|blocking|${at(5, 0)}|R007: a second shortcut finding on the trigger line|${SCAN}`] });
  refused(A(d, ['waive', 'LC', 'REVIEW_RULES-2']), 'a third finding on a line the user accepted two of', 'waive requires a specific --reason');
  // SECRETS and SECURITY: the question refuses them; an ask that names one records nothing
  buildState(() => rec(d, 'SECURITY', 'FAIL', [`SECURITY-1|blocking|${at(3, 0)}|the summary renders unescaped query text|traced`]));
  refused(A(d, ['ask', 'LC', '--deviations', 'SECURITY-1', '--reason', REASON], { env: { CLAUDE_CODE_SESSION_ID: 's1' } }), 'a SECURITY finding as a known deviation', 'never waivable');
});

// ---- the key itself: equal lines by trimmed content, and a cited range ------------------------------------------------------------------------------------------

/** A fix round that writes impl.txt as LINES (a gate must have an open finding). @param {string} d @param {string[]} lines */
function rewrite(d, lines) {
  buildState(() => {
    must(d, ['handoff', 'LC', 'IMPLEMENTING']);
    const w = wopen(d); writeFileSync(`${d}/impl.txt`, `${lines.join('\n')}\n`); wev(d, 'FIX', 'pass'); wclose(d, w);
    must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  });
}
const OPEN = 'REVIEW_TESTS-1|blocking|impl_test.txt:2|F004 over_budget, confirmed: 2377.392 ms over the 2000 ms budget|e';

test('the place of a line among equal lines is counted on the trimmed content the key hashes: the same text indented differently at another place is not carried', () => {
  const d = implemented();
  record(d, { REVIEW_TESTS: [OPEN] });
  rewrite(d, ['  return cache.get(key);', 'other();', 'return cache.get(key);']);
  record(d, { REVIEW_RULES: ['REVIEW_RULES-1|blocking|impl.txt:1|R005: the cache is never invalidated on write|' + SCAN], REVIEW_TESTS: [OPEN] });
  waiveByUser(d, ['REVIEW_RULES-1']);
  buildState(() => rec(d, 'REVIEW_RULES', 'FAIL', ['REVIEW_RULES-1|blocking|impl.txt:3|R005: the cache is never invalidated on write (second place)|' + SCAN]));
  assert.equal(gateStatus(d, 'REVIEW_RULES'), 'fail', 'the second, unindented copy took the waiver of the first');
});

test('a cited range is keyed by every line of it: a change inside the range asks again, an unchanged range is carried', () => {
  const d = implemented();
  record(d, { REVIEW_RULES: [`REVIEW_RULES-1|blocking|impl.txt:3-4|R002: the summary and results have no polite no-result line|${SCAN}`], REVIEW_TESTS: [OPEN] });
  waiveByUser(d, ['REVIEW_RULES-1']);
  buildState(() => rec(d, 'REVIEW_RULES', 'FAIL', [`REVIEW_RULES-2|blocking|impl.txt:3-4|R002: no polite no-result line (reworded)|${SCAN}`]));
  assert.equal(gateStatus(d, 'REVIEW_RULES'), 'waived', 'an unchanged range lost its waiver');
  rewrite(d, IMPL.map((l, i) => (i === 3 ? '<pagefind-results show-sub-results></pagefind-results>' : l)));
  buildState(() => rec(d, 'REVIEW_RULES', 'FAIL', [`REVIEW_RULES-2|blocking|impl.txt:3-4|R002: no polite no-result line (reworded)|${SCAN}`]));
  assert.equal(gateStatus(d, 'REVIEW_RULES'), 'fail', 'a range whose second line changed kept the waiver of its first line');
});

test('review round 2 probe: a sequential finding id is no rule code, so a waiver of "F004 over_budget" does not carry to "F004 real_wait" on the same line', () => {
  const d = implemented();
  record(d, { REVIEW_TESTS: ['REVIEW_TESTS-1|blocking|impl_test.txt:2|F004 over_budget, confirmed: 2377.392 ms over the 2000 ms budget|e'] });
  waiveByUser(d, ['REVIEW_TESTS-1']);
  buildState(() => rec(d, 'REVIEW_TESTS', 'FAIL', ['REVIEW_TESTS-1|blocking|impl_test.txt:2|F004 real_wait, confirmed: the test waits 50 ms on a timer|e']));
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail', 'another category under the same sequential id took the waiver');
  buildState(() => rec(d, 'REVIEW_TESTS', 'FAIL', ['REVIEW_TESTS-1|blocking|impl_test.txt:2|F004 over_budget, confirmed (waived by the user): 2377.392 ms|e']));
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'waived', 'the same id and category, reworded, lost the waiver');
});

test('A480: REVIEW_TESTS waiver follows the same test and category through rewording and renumbering', () => {
  const d = implemented();
  const row = (id, line, wording, rule = 'test-slow') =>
    `REVIEW_TESTS-${id}|blocking|impl_test.txt:${line}|${wording}|e${rule ? `; rule: ${rule}` : ''}`;
  record(d, { REVIEW_TESTS: [row(5, 2, 'F005: over_budget: measured above budget')] });
  waiveByUser(d, ['REVIEW_TESTS-5']);
  const asked = requests(d);
  const script = `${d}/.agents/scripts/proofline-core.mjs`;
  const ctx = new Context({ env: cleanEnv(), cwd: d, scriptPath: script, stdout: { write() {} }, stderr: { write() {} } }, script);
  const dir = `${d}/${RUN}`;
  const recordPath = () => `${dir}/gates/${readdirSync(`${dir}/gates`).filter((name) => name.endsWith('-REVIEW_TESTS.yaml')).sort().at(-1)}`;
  const originalKey = findingWaiverKey(ctx, recordPath(), 'REVIEW_TESTS-5');
  assert.ok(originalKey);
  for (const prefix of ['F005 (the earlier REVIEW_TESTS-5, same row, not a new defect):', 'F003:']) {
    record(d, { REVIEW_TESTS: [row(3, 2, `${prefix} over_budget: still exceeds the limit`)] });
    assert.equal(findingWaiverKey(ctx, recordPath(), 'REVIEW_TESTS-3'), originalKey, prefix);
    assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'waived', prefix);
    refused(A(d, ['request-approval', 'LC', 'waive:REVIEW_TESTS-3']), prefix, 'no open blocking finding');
  }
  assert.equal(requests(d), asked);
  for (const negative of [
    row(3, 2, 'F003: real_wait: timer delay'),
    row(3, 3, 'F003: over_budget: a different test'),
    row(3, 2, 'F003: exceeds the limit (over_budget)'),
    row(3, 2, 'F003: over_budget: security finding', 'security'),
  ]) {
    record(d, { REVIEW_TESTS: [negative] });
    assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail', negative);
  }
  assert.equal(findingWaiverKey(ctx, recordPath(), 'REVIEW_TESTS-3'), '', 'security rule has no key');

  const fp = must(d, ['fingerprint', 'LC']).out.trim();
  const rows = [row(3, 2, 'F003: over_budget: the same issue').split('|').slice(1).join('|')];
  assert.ok(carriedWaiversForRows(ctx, dir, 'REVIEW_TESTS', 'tests', fp, rows)[0]);
  assert.deepEqual(carriedWaiversForRows(ctx, dir, 'REVIEW_TESTS', 'rules', fp, rows), ['']);
  for (const gate of ['REVIEW_RULES', 'SECRETS', 'SECURITY']) {
    assert.deepEqual(carriedWaiversForRows(ctx, dir, gate, 'tests', fp, rows), ['']);
  }

  record(d, { REVIEW_TESTS: [row(6, 2, 'F005: a unit mutant survived: lookup returned an empty value (hollow)', 'test-weak')] });
  waiveByUser(d, ['REVIEW_TESTS-6']);
  const survivorKey = findingWaiverKey(ctx, recordPath(), 'REVIEW_TESTS-6');
  assert.ok(survivorKey);
  const repeat = 'F003: a unit mutant survived: the test ignored the returned value (hollow)';
  record(d, { REVIEW_TESTS: [row(7, 2, repeat, 'test-weak')] });
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'waived', 'reworded survivor keeps its waiver');
  record(d, { REVIEW_TESTS: [row(7, 2, repeat, 'test-slow')] });
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail', 'a different rule does not inherit the survivor waiver');

  const keyFor = (wording, rule) => {
    record(d, { REVIEW_TESTS: [row(8, 2, wording, rule)] });
    return findingWaiverKey(ctx, recordPath(), 'REVIEW_TESTS-8');
  };
  const codeKey = keyFor('R002: original wording', 'test-weak');
  assert.ok(codeKey);
  assert.equal(keyFor('R002: revised wording', 'test-weak'), codeKey);
  assert.notEqual(keyFor('C003: revised wording', 'test-weak'), codeKey);

  for (const prefix of ['F005 (x:', 'F005 (a (b)):', 'F005 (a) (b)']) {
    const wording = `${prefix} over_budget`;
    assert.equal(keyFor(wording, 'test-weak'), survivorKey, prefix);
    const wordsKey = keyFor(wording, '');
    assert.ok(wordsKey, prefix);
    assert.notEqual(wordsKey, keyFor(`${wording}: revised wording`, ''), prefix);
  }

  record(d, { REVIEW_TESTS: [row(6, 2, 'over_budget: exceeded the CI limit', 'other')] });
  waiveByUser(d, ['REVIEW_TESTS-6']);
  record(d, { REVIEW_TESTS: [row(7, 2, 'over_budget: over the CI limit', 'other')] });
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail', 'other depends on wording');
});

// ---- issue 410 AC-3: a visual-proof entry waived at the QA gate is carried to the VERIFY gate (A417) -----------------------------------------------------------------

/** A report.json of the visual-proof skill with one cell per viewport; FAILS focus_order items fail on the phone cell. @param {number} fails */
function vpReport(fails) {
  const vps = [{ name: 'phone', width: 375, height: 740 }, { name: 'desktop', width: 1280, height: 800 }];
  const cells = vps.map((v) => ({ screen: 'en', state: 'partial-light', viewport: v.name, screenshot: { path: `screenshots/en-partial-light-${v.name}.png`, sha256: v.name === 'phone' ? 'a'.repeat(64) : 'b'.repeat(64) } }));
  /** @type {object[]} */ const measured = [];
  for (const c of cells) {
    const n = c.viewport === 'phone' ? fails : 0;
    for (let i = 0; i < n; i++) measured.push({ id: `M-${measured.length + 1}`, check: 'focus_order', screen: 'en', state: 'partial-light', viewport: c.viewport, selector: `#search li:nth-of-type(${i + 1}) a`, value: 1, threshold: '== 0', status: 'fail', note: 'not reached by Tab', evidence: c.screenshot, criteria: ['AC-3'] });
    // an entry of another check and criterion that no QA finding named (the QA record lists findings, not every failing item)
    if (c.viewport === 'desktop') measured.push({ id: `M-${measured.length + 1}`, check: 'contrast', screen: 'en', state: 'partial-light', viewport: c.viewport, selector: 'p.sb-note', value: 3.1, threshold: '>= 4.5', status: 'fail', evidence: c.screenshot, criteria: ['AC-4'] });
    if (n === 0) measured.push({ id: `M-${measured.length + 1}`, check: 'focus_order', screen: 'en', state: 'partial-light', viewport: c.viewport, selector: 'body', value: 0, threshold: '== 0', status: 'pass', note: '20 tab stops in document order', evidence: c.screenshot });
  }
  return { schema: 'visual-proof/1', class: 'COMPLEX', result: 'FAIL', viewports: vps, screens: [{ id: 'en', path: 'docs/', states: ['partial-light'] }], cells, measured, not_measured: [] };
}
/** Write the run's report.json. @param {string} d @param {object} r */
const putReport = (d, r) => { mkdirSync(`${d}/${RUN}/reviews/visual-proof`, { recursive: true }); writeFileSync(`${d}/${RUN}/reviews/visual-proof/report.json`, `${JSON.stringify(r)}\n`); };
const QA17 = 'QA-17|blocking|reviews/visual-proof/report.json|M-1 and 69 more focus_order items fail ("not reached by Tab") on the EN long-list cells|scratch/v2-tab2.out';
const VERIFY1 = 'VERIFY-1|blocking|.agents/runs/LC/reviews/visual-proof/report.json:1|AC-3 MISSING: PLAN visual_proof line lists AC-3 but its visual-proof entry is failed, not proven|report.json criteria AC-3 status failed';
/** A COMPLEX UI run at IMPLEMENTED (the QA visual focus is required), built once per code and copied. */
function uiRun() {
  return copyOf(cached(`a417-ui-${codeKey()}`, (work) => {
    const d = rrun('COMPLEX', 'web/index.html', '\n## UI\n\none search dialog\nvisual_writes: DB_PATH=:memory:');
    buildState(() => { frozen(d); implement(d, 'web/index.html', '<main><dialog id="search"></dialog></main>'); });
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  }));
}

test('GH-48 QA-17 and VERIFY-1 (issue 410 AC-3): the visual-proof entry the user waived at QA is not asked again at VERIFY; another report, another file, a second QA finding or SECURITY is asked', () => {
  const d = uiRun();
  putReport(d, vpReport(3));
  buildState(() => rec(d, 'QA', 'FAIL', [QA17], { focus: 'visual' }));
  waiveByUser(d, ['QA-17']);
  const asked = requests(d);
  buildState(() => rec(d, 'VERIFY', 'FAIL', [VERIFY1]));
  assert.equal(gateStatus(d, 'VERIFY'), 'waived', 'VERIFY-1 about the same unchanged report was not carried by the QA waiver');
  refused(A(d, ['request-approval', 'LC', 'waive:VERIFY-1']), 'a second request for the same visual-proof entry', 'no open blocking finding VERIFY-1');
  assert.equal(requests(d), asked, 'an approval request was created for the entry the user already waived');

  /** @type {Array<[string, (e: string) => void, string[]]>} */
  const cases = [
    ['a re-measured report (one more failing item)', (e) => putReport(e, vpReport(4)), [VERIFY1]],
    ['a finding about another file', () => {}, ['VERIFY-1|blocking|web/index.html:1|AC-3 MISSING: the no-result line is not met|grep']],
    ['more findings at the report than QA had', () => {}, [VERIFY1, 'VERIFY-2|blocking|reviews/visual-proof/report.json|AC-4 MISSING: its visual-proof entry is failed|report.json']],
    ['another criterion and check of the same report', () => {}, ['VERIFY-1|blocking|reviews/visual-proof/report.json:1|AC-4 MISSING: its visual-proof entry is failed (contrast)|report.json']],
    ['a finding that names no entry of the report', () => {}, ['VERIFY-1|blocking|reviews/visual-proof/report.json:1|the visual-proof entry is failed|report.json']],
  ];
  for (const [what, prepare, rows] of cases) {
    const e = copyOf(d);
    prepare(e);
    buildState(() => rec(e, 'VERIFY', 'FAIL', rows));
    assert.equal(gateStatus(e, 'VERIFY'), 'fail', `${what}: carried by the QA waiver`);
    accepted(A(e, ['request-approval', 'LC', `waive:${rows[0].split('|')[0]}`]), `${what}: asked as now`);
  }
  // SECURITY is never carried (Core invariant 2), whatever it names
  buildState(() => rec(d, 'SECURITY', 'FAIL', ['SECURITY-1|blocking|.agents/runs/LC/reviews/visual-proof/report.json:1|the report embeds a token|traced']));
  assert.equal(gateStatus(d, 'SECURITY'), 'fail');
});

// ---- issue 410 AC-6: the design lines the plan cannot meet are asked with the plan approval (A417) ----------------------------------------------------------------

// The GH-48 rows in the result format of results/003-architect.result.md and 004-designer.result.md, with the DESIGN GAP text the roles now write. The design document of the
// fixture holds the two GH-48 design lines (DESIGN-docs.md:94 the no-result line, :75 the focus return after the / shortcut) at lines 2 and 3. A DESIGN GAP row located at a
// product file (impl.txt:3) is listed for the user but keys nothing: a finding there is asked as now (review: only a design line may tie a later finding).
const DOC = 'docs/design/DESIGN-docs.md';
const DOC_LINES = ['# Search', 'No page matches.', 'Esc returns the focus to the visible trigger after the / shortcut.', 'The panel is a native modal dialog.'];
const HEAD = (/** @type {string} */ role) => `ROLE: ${role}\nTASK: LC\nRESULT: DONE\nCONFIDENCE: medium\n\n| id | severity | path:line | finding | evidence |\n|---|---|---|---|---|\n`;
const ARCH = `${HEAD('architect')}| architect-4 | info | vercel.json:1 | style-src branch only: how the host merges two rules is unverified | E-7 |
| architect-5 | info | ${DOC}:3 | DESIGN GAP: Esc returns the focus to the visible trigger after the / shortcut; reason: docs.js is out of scope | TASK Out of scope (docs.js is TASK-053) |
| architect-6 | info | impl.txt:3 | DESIGN GAP: the summary element announces politely; reason: needs a script | product code, not a design line |\n`;
const DESIGNER = `${HEAD('designer')}| designer-3 | info | ${DOC}:2 | DESIGN GAP: a polite no-result line "No page matches."; reason: needs a script | AC-2 allows two scripts only |
| designer-4 | info | design/UI.md:S2 | DESIGN GAP: the shortcut opens the panel below 820px; reason: needs a script | DESIGN.md rule 8 |
| designer-5 | blocking | ${DOC}:2 | DESIGN GAP: not an info row; reason: never listed | - |\n`;
/** A CRITICAL run at IMPLEMENTED whose scope holds the design document (written in the implementation window) next to impl.txt, built once per code and copied. */
function designRun(planted = false) {
  return copyOf(cached(`a417-doc-${codeKey()}-${planted}`, (work) => {
    const d = scaffold({ cls: 'CRITICAL', scopeNamed: DOC });
    buildState(() => {
      let w = wopen(d); appendFileSync(`${d}/impl_test.txt`, 'test: lookup returns the stored value\n'); wev(d, 'RED', 'fail'); wclose(d, w);
      w = wopen(d); appendFileSync(`${d}/impl.txt`, `${IMPL.join('\n')}\n`); writeFileSync(`${d}/${DOC}`, `${DOC_LINES.map((line, i) => planted && i === 1 ? 'PLANTED_SECRET=abc' : line).join('\n')}\n`); wev(d, 'GREEN', 'pass'); wclose(d, w);
      must(d, ['handoff', 'LC', 'IMPLEMENTED']);
    });
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  }));
}
/** The run with the two results written (they stand in the results folder as the record step writes them). */
function gapRun(planted = false) {
  const d = designRun(planted);
  mkdirSync(`${d}/${RUN}/results`, { recursive: true });
  writeFileSync(`${d}/${RUN}/results/091-architect.result.md`, ARCH);
  writeFileSync(`${d}/${RUN}/results/092-designer.result.md`, DESIGNER);
  return d;
}
const planRequest = (/** @type {string} */ d) => accepted(A(d, ['request-approval', 'LC', 'plan'], { env: { CLAUDE_CODE_SESSION_ID: 's1' } }), 'request-approval plan');

test('GH-48 plan approval (issue 410 AC-6): the design lines the plan cannot meet are listed as numbered lines with accept, widen or stop; the user\'s accepting answer covers later findings at those lines', () => {
  const d = gapRun();
  const out = planRequest(d).out;
  assert.match(out, /^1\. Approve plan for LC\?$/m, 'the plan approval itself is unchanged');
  assert.match(out, /^2\. Design lines the plan cannot meet inside its scope \(question 001: answer it apart from the plan approval, with one of its options\):$/m);
  assert.match(out, /^ {3}1\. docs\/design\/DESIGN-docs\.md:3: Esc returns the focus to the visible trigger after the \/ shortcut \(reason: docs\.js is out of scope\) \[architect-5, results\/091-architect\.result\.md\]$/m);
  assert.match(out, /^ {3}2\. impl\.txt:3: the summary element announces politely \(reason: needs a script\) \[architect-6, /m);
  assert.match(out, /^ {3}3\. docs\/design\/DESIGN-docs\.md:2: a polite no-result line "No page matches\." \(reason: needs a script\) \[designer-3, results\/092-designer\.result\.md\]$/m);
  assert.match(out, /^ {3}4\. design\/UI\.md:S2: the shortcut opens the panel below 820px \(reason: needs a script\)/m);
  assert.doesNotMatch(out, /architect-4|designer-5/, 'a row without DESIGN GAP or not info is not listed');
  assert.match(out, /^ {3}options: "accept deviations" \| "widen the task" \| "stop"$/m);
  const q = readFileSync(`${d}/${RUN}/questions/001.md`, 'utf8');
  assert.match(q, /^kind: deviations$/m);
  assert.equal((q.match(/^ {3}DEVIATION: [a-z]+-[0-9] kind=design source=results\/09[12]-(architect|designer)\.result\.md key=[0-9a-f]{40} at=docs\/design\/DESIGN-docs\.md:[23] /gm) ?? []).length, 2);
  assert.match(q, /^ {3}NOTE: architect-6 source=results\/091-architect\.result\.md at=impl\.txt:3 \| not a line of a design document \(a product file, a run file or a section name\): listed for the user's decision only; a later finding there is asked as now$/m);
  assert.match(q, /^ {3}NOTE: designer-4 .* not a line of a design document/m);
  assert.match(readFileSync(`${d}/${RUN}/LEDGER.log`, 'utf8'), /event=ask .*questions\/001\.md@[0-9a-f]{64} deviations=2/);
  planRequest(d);
  assert.ok(!existsSync(`${d}/${RUN}/questions/002.md`), 'the same design lines were asked a second time');
  userAnswers(d, 'accept deviations');
  // round 1 of GH-48: findings that cite the design lines; REVIEW_PLAN-3 (another design line) and REVIEW_RULES-2 (the product line of the NOTE) are asked as now
  record(d, { REVIEW_PLAN: [`REVIEW_PLAN-1|blocking|${DOC}:2|C003: frozen UI S3 no-result line and polite announcement are absent|traced`, `REVIEW_PLAN-2|blocking|${DOC}:3|C003: Esc after the slash shortcut does not return focus to the visible trigger|traced`,
    `REVIEW_PLAN-3|blocking|${DOC}:4|C003: the panel is not a native modal dialog|traced`], REVIEW_RULES: [`REVIEW_RULES-1|blocking|${DOC}:2|R002: the no-result line is absent|${SCAN}`, `REVIEW_RULES-2|blocking|${at(3, 0)}|R002: the summary announces assertively|${SCAN}`] });
  const before = requests(d);
  refused(A(d, ['request-approval', 'LC', 'waive:REVIEW_PLAN-1']), 'a request for a finding at an accepted design line', 'rests on a deviation the user accepted');
  for (const f of ['REVIEW_PLAN-1', 'REVIEW_PLAN-2', 'REVIEW_RULES-1']) assert.match(accepted(A(d, ['waive', 'LC', f]), `waive ${f}`).out, /no approval was asked/);
  const w = readFileSync(`${d}/${RUN}/waivers/${waivers(d).find((n) => n.endsWith('-REVIEW_PLAN-2.yaml'))}`, 'utf8');
  assert.match(w, /^approval: "questions\/001\.answer\.md"$/m);
  assert.match(w, /^deviation: "questions\/001\.md"$/m);
  assert.match(w, /docs\.js is out of scope/);
  assert.equal(requests(d), before);
  for (const f of ['REVIEW_PLAN-3', 'REVIEW_RULES-2']) {
    refused(A(d, ['waive', 'LC', f]), `${f}: a finding at a line no keyed design gap names`, 'waive requires a specific --reason');
    accepted(A(d, ['request-approval', 'LC', `waive:${f}`]), `${f} is asked as now`);
  }
});

test('issue 410 AC-6: "widen the task", a lead-typed answer and a SECURITY finding at an accepted design line are not covered; no gap rows leave the plan request as it was', () => {
  /** @type {Array<[string, (d: string) => void]>} */
  const cases = [
    ['the user chose to widen the task', (d) => userAnswers(d, 'widen the task')],
    ['the lead typed the accepting answer', (d) => { accepted(A(d, ['answer', 'LC', '1'], { input: 'accept deviations\n' }), 'typed answer'); }],
  ];
  for (const [what, answer] of cases) {
    const d = gapRun();
    planRequest(d);
    answer(d);
    record(d, { REVIEW_PLAN: [`REVIEW_PLAN-1|blocking|${DOC}:2|C003: the no-result line is absent|traced`] });
    refused(A(d, ['waive', 'LC', 'REVIEW_PLAN-1']), what, 'waive requires a specific --reason');
  }
  const d = gapRun();
  planRequest(d); userAnswers(d, 'accept deviations');
  buildState(() => rec(d, 'SECURITY', 'FAIL', [`SECURITY-1|blocking|${DOC}:2|the summary renders unescaped query text|traced`]));
  refused(A(d, ['waive', 'LC', 'SECURITY-1']), 'a SECURITY finding at an accepted design line', 'waive requires a specific --reason');
  refused(A(d, ['request-approval', 'LC', 'waive:SECURITY-1']), 'a SECURITY waiver', 'never waivable');
  const plain = implemented();
  const out = planRequest(plain).out;
  assert.doesNotMatch(out, /Design lines|DESIGN GAP/);
  assert.ok(!existsSync(`${plain}/${RUN}/questions`), 'a plan request without gap rows wrote a question');
});

test('A424 review round 2: a row filed as rule: security is never covered by an accepted design line and never asked as a deviation', () => {
  const d = gapRun();
  planRequest(d); userAnswers(d, 'accept deviations');
  record(d, { REVIEW_PLAN: [`REVIEW_PLAN-1|blocking|${DOC}:2|the no-result line renders unescaped query text|traced; rule: security`, `REVIEW_PLAN-2|blocking|${DOC}:3|C003: Esc does not return focus|traced; rule: design-mismatch`] });
  refused(A(d, ['waive', 'LC', 'REVIEW_PLAN-1']), 'a rule: security row at an accepted design line', 'waive requires a specific --reason');
  assert.match(accepted(A(d, ['waive', 'LC', 'REVIEW_PLAN-2']), 'the design-mismatch row at the accepted line').out, /no approval was asked/);
  refused(A(d, ['ask', 'LC', '--deviations', 'REVIEW_PLAN-1', '--reason', REASON], { env: { CLAUDE_CODE_SESSION_ID: 's1' } }), 'a rule: security row asked as a deviation', 'is filed as rule: security: it is never a known deviation');
});

test('A484: a design deviation requires the captured acceptance and the accepted line content', () => {
  for (const changed of [false, true]) {
    const d = gapRun();
    planRequest(d);
    const finding = { REVIEW_PLAN: [`REVIEW_PLAN-1|blocking|${DOC}:2|C003: the no-result line is absent|traced`] };
    if (changed) userAnswers(d, 'accept deviations');
    record(d, finding);
    if (changed) {
      const lines = DOC_LINES.map((line, i) => i === 1 ? 'The updated design uses a different empty-state message.' : line);
      buildState(() => {
        must(d, ['handoff', 'LC', 'IMPLEMENTING']);
        const w = wopen(d);
        writeFileSync(`${d}/${DOC}`, `${lines.join('\n')}\n`);
        wev(d, 'FIX', 'pass', { target: DOC });
        wclose(d, w);
        must(d, ['handoff', 'LC', 'IMPLEMENTED']);
      });
      record(d, finding);
    }
    refused(A(d, ['waive', 'LC', 'REVIEW_PLAN-1', '--reason', REASON]), 'no matching accepted design deviation', "needs the user's approval");
  }
  const d = gapRun(true);
  planRequest(d);
  userAnswers(d, 'accept deviations');
  const scan = accepted(A(d, ['secret-scan', 'LC']), 'scan the accepted design line');
  assert.ok(scan.out.includes(`SECRETS-1|blocking|${DOC}:2|`));
  refused(A(d, ['request-approval', 'LC', 'waive:SECRETS-1']), 'an accepted design line cannot cover SECRETS', 'never waivable');
});

test('A484: a design path with spaces has its own line key', () => {
  const line = 'Return focus to the visible trigger.';
  const spaced = designLineKey('docs/design/Focus order.md:1', line);
  assert.match(spaced, /^[0-9a-f]{40}$/);
  assert.equal(spaced, designLineKey(' docs/design/Focus order.md:1 ', line));
  assert.notEqual(spaced, designLineKey('docs/design/Focusorder.md:1', line));
});

test('A484: an open deviations question needs a reply separate from plan approval', (t) => {
  const d = gapRun();
  // The real hook uses the current second. Timestamp both fixture records earlier without waiting.
  const date = t.mock.method(Date, 'now', () => 1_000_000);
  try {
    assert.match(buildState(() => planRequest(d)).out, /question 001: answer it apart from the plan approval/);
  } finally {
    date.mock.restore();
  }
  const answer = `${d}/${RUN}/questions/001.answer.md`;
  const hook = fileURLToPath(new URL('../../adapters/claude/hooks/proofline-hook.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [hook, 'prompt', 'claude'], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt: 'approve plan, accept deviations' }),
    env: cleanEnv({ CLAUDE_PROJECT_DIR: d, PROOFLINE_HOOK_APPROVE_BUDGET: '120' }), encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /approval recorded: LC plan/);
  assert.match(result.stdout, /ignored approval reply segment: accept deviations \(the open question needs its own separate reply\)/);
  assert.ok(!existsSync(answer));
  userAnswers(d, 'accept deviations');
  assert.ok(existsSync(answer));
});

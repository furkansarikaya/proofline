// @ts-check
// A414 (issue 410 AC-2, issue 409 AC-1 and AC-2): a waiver is bound to the finding's stable key (gate, focus, file, the content of the finding's line and its place among equal
// lines), never to the reviewer's wording or the finding id, so a reworded re-run finding is not asked again; a known deviation the user accepted with one answer to a question
// the control plane wrote covers the later findings with the same gate and key. The GH-48 rows of proofline-site (gates 009-011, 019-021, 023-025 and question 001) are replayed
// with their own texts on a fixture file whose lines stand for the cited lines. What stays asked: another line, another gate, more findings on a line than were decided, a
// SECRETS or SECURITY finding, an answer the user did not give, a question the control plane did not write or that was edited.
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { A, accepted, approveAsUser, buildState, cached, cleanEnv, codeKey, copyOf, gateStatus, must, rec, refused, say, scaffold, useCoreRun, wclose, wev, wopen } from '../lib/harness.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';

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

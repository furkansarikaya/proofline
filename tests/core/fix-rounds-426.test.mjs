// @ts-check
// A423 (issue 426 AC-1 to AC-5): a reviewer marks a finding as a narrower edge case of the previous round's finding (checked against that round's ids and the fix round's diff) or as beyond a
// sufficiency line of the frozen plan; after the last allowed review round, findings that are all so marked (none SECRETS, SECURITY or data loss) go to the user as ONE question, and only the
// user's own "accept as follow-up notes" waives exactly them. The GH-49 rows of sync-pr.mjs and sync.mjs (gates 003/004, 007/008, 011/012) are replayed on the harness run's impl.txt.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { A, accepted, cleanEnv, copyOf, gateOwner, must, pipe, project, rec, refused, resultFor, say, useCoreRun, wclose, wev, wopen } from '../lib/harness.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { ledgerAppend } from '../../control-plane/agents/scripts/core/lock.mjs';

useCoreRun(runCore);
const RUN = '.agents/runs/LC';
const SUFFICIENCY = '## Sufficiency lines\n\n- sync-repair: impl.txt: a red PATCH that fails after a force-push is repaired once on the next run; a second failure stops with sync-red\n';
const FULL = { cls: 'CRITICAL', planExtra: SUFFICIENCY };
before(() => { project(FULL); project({ cls: 'CRITICAL' }); });

/** impl.txt of round K: line 3 is failureLines (sync-pr.mjs), line 5 the repair of a red PR (sync.mjs); the other lines never change. @param {number} k */
const impl = (k) => ['impl: sync', 'impl: tags', `impl: failureLines keeps the failing path (round ${k})`, 'impl: labels', `impl: repair of a red PR after a failed PATCH (round ${k})`, 'impl: publish', 'impl: summary', 'impl: done'].join('\n') + '\n';
/** One implementer window that rewrites impl.txt, with the evidence of PHASE. @param {string} d @param {string} phase @param {string} res @param {string} text */
function write(d, phase, res, text) { const w = wopen(d); writeFileSync(`${d}/impl.txt`, text); wev(d, phase, res); wclose(d, w); }
/** @param {string} d */
const next = (d) => A(d, ['next', 'LC']).out;
/** @param {string} d @param {string} g */
const latest = (d, g) => readFileSync(`${d}/${RUN}/gates/${readdirSync(`${d}/${RUN}/gates`).filter((n) => n.endsWith(`-${g}.yaml`)).sort().pop()}`, 'utf8');
/** @param {string} d @param {string} g */
const latestName = (d, g) => readdirSync(`${d}/${RUN}/gates`).filter((n) => n.endsWith(`-${g}.yaml`)).sort().pop() ?? '';
/** A result recorded by the gate's owner, the result returned (refused or not). @param {string} d @param {string} g @param {string[]} rows */
const record = (d, g, rows) => A(d, ['record', 'LC', '--file', resultFor(d, g, 'FAIL', rows)], { role: gateOwner(g) });
const SCAN = 'scan: grep -n PATCH impl.txt; instances: single';

/** GH-49 wave rows. @param {number} w the wave (1 = gates 003/004) @param {string} [mark] the marks of waves 2 and later */
function wave(w, mark = '') {
  const m = (/** @type {string} */ id) => (w === 1 ? '' : `; edge_of: ${id}; data_loss: no${mark}`);
  return {
    REVIEW_PLAN: [`REVIEW_PLAN-${w}|blocking|impl.txt:3|${['a red log with a guard failure followed by 21 npm error lines yields ready issue text without the failing path', 'an npm-only red log yields ready issue text without its failing path or sentence', 'an npm-only red log with an early failing path and 21 trailing generic npm lines yields ready issue text without the failing path'][Math.min(w, 3) - 1]}|traced: failureLines${m(`REVIEW_PLAN-${w - 1}`)}`],
    REVIEW_RULES: [`REVIEW_RULES-${w}|blocking|impl.txt:5|${['failed PR PATCH after force-push makes rerun skip the stale PR', 'a same-target open pull request with a stale title leads to due=true and a force-push', 'a red PATCH failure is repaired without sync-red or the failing build details'][Math.min(w, 3) - 1]}|traced: repair path; ${SCAN}${m(`REVIEW_RULES-${w - 1}`)}`],
  };
}
/** Record a wave. @param {string} d @param {{ [g: string]: string[] }} rows */
function recordWave(d, rows) { for (const [g, r] of Object.entries(rows)) rec(d, g, 'FAIL', r); }

/** The run at IMPLEMENTED with every gate passed on round 0, then wave 1 recorded (gates 003/004 of GH-49). @param {object} [o] */
function wave1(o = FULL) {
  const d = project(o);
  const w = wopen(d); writeFileSync(`${d}/impl_test.txt`, 'test: sync keeps the failing path\n'); wev(d, 'RED', 'fail'); wclose(d, w);
  write(d, 'GREEN', 'pass', impl(0));
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  must(d, ['secret-scan', 'LC']);
  recordWave(d, wave(1));
  return d;
}
/** One fix round: reopen, rewrite lines 3 and 5, IMPLEMENTED. @param {string} d @param {number} k */
function fixRound(d, k) { must(d, ['handoff', 'LC', 'IMPLEMENTING']); write(d, 'FIX', 'pass', impl(k)); must(d, ['handoff', 'LC', 'IMPLEMENTED']); }

/** The user's reply to question N as the prompt hook records it. @param {string} d @param {string} text @param {string} n */
function userAnswers(d, text, n) {
  const s = say(d, text);
  /** @type {Buffer[]} */ const out = [];
  const io = { env: cleanEnv({}), cwd: d, scriptPath: `${d}/.agents/scripts/proofline-core.mjs`, stdout: { write: (/** @type {Buffer} */ b) => out.push(b) }, stderr: { write: (/** @type {Buffer} */ b) => out.push(b) }, promptCapture: { session: 's1', time: s.time, sha256: s.sha256, text } };
  const status = runCore(['answer', 'LC', n, '--captured'], /** @type {any} */ (io));
  assert.equal(status, 0, Buffer.concat(out).toString());
}

/** @type {string} */ let lastWaveRun = '';
/**
 * The run with every review round spent: review.max_fix_rounds is set to 1 (a lower global value is kept for the class), so wave 1, one fix round, then the last wave, marked as a narrower edge
 * case unless LAST says otherwise. The run before the last wave is built once and copied. Returns the run and the bound. @param {(w: number) => { [g: string]: string[] }} [last]
 */
function exhausted(last) {
  if (lastWaveRun === '') {
    const d = project(FULL);
    writeFileSync(`${d}/.agents/config.yaml`, readFileSync(`${d}/.agents/config.yaml`, 'utf8').replace(/^ {2}max_fix_rounds: 2$/m, '  max_fix_rounds: 1'));
    const w = wopen(d); writeFileSync(`${d}/impl_test.txt`, 'test: sync keeps the failing path\n'); wev(d, 'RED', 'fail'); wclose(d, w);
    write(d, 'GREEN', 'pass', impl(0));
    must(d, ['handoff', 'LC', 'IMPLEMENTED']);
    must(d, ['secret-scan', 'LC']);
    recordWave(d, wave(1));
    assert.equal(pipe(d, 'max_fix_rounds'), '1', 'the project bound of one review round');
    fixRound(d, 1);
    lastWaveRun = d;
  }
  const d = copyOf(lastWaveRun);
  recordWave(d, last ? last(2) : wave(2));
  return { d, max: 1 };
}
const askFollowups = (/** @type {string} */ d) => A(d, ['ask', 'LC', '--followups'], { env: { CLAUDE_CODE_SESSION_ID: 's1' } });

// ---- AC-1, AC-2: the mark and its mechanical check ----------------------------------------------------------------------------------------------------

test('AC-1: a wave-2 finding marked edge_of the wave-1 finding, on a line the fix round changed, is kept with the earlier id in the gate record', () => {
  const d = wave1();
  const w1 = latestName(d, 'REVIEW_RULES');
  fixRound(d, 1);
  const nx = next(d);
  assert.match(nx, /^mark_rule=REVIEW_RULES a blocking row that only narrows a finding of the previous round .*"edge_of: <that id>; data_loss: no"/m, nx);
  assert.doesNotMatch(nx, /^mark_rule=(SECRETS|SECURITY)/m, 'SECRETS and SECURITY get no mark rule');
  accepted(record(d, 'REVIEW_RULES', wave(2).REVIEW_RULES), 'a checked mark');
  const g = latest(d, 'REVIEW_RULES');
  assert.match(g, /^finding: REVIEW_RULES-2\|blocking\|impl\.txt:5\|.*edge_of: REVIEW_RULES-1; data_loss: no$/m);
  assert.ok(g.includes(`\nedge_case: REVIEW_RULES-2 of=REVIEW_RULES-1 record=${w1} path=impl.txt data_loss=no\n`), g);
});

test('AC-2: a mark that names no finding of the previous round, a location outside the fix round\'s diff, a SECRETS or SECURITY row, or a malformed mark is refused, naming the row', () => {
  const d = wave1();
  fixRound(d, 1);
  const row = (/** @type {string} */ loc, /** @type {string} */ ev) => [`REVIEW_RULES-2|blocking|${loc}|a same-target open pull request with a stale title leads to due=true|traced: repair path; ${SCAN}; ${ev}`];
  refused(record(d, 'REVIEW_RULES', row('impl.txt:5', 'edge_of: REVIEW_RULES-9; data_loss: no')), 'a finding the previous round does not hold', 'finding REVIEW_RULES-2: edge_of REVIEW_RULES-9 names no blocking finding of the previous round');
  refused(record(d, 'REVIEW_RULES', row('impl.txt:6', 'edge_of: REVIEW_RULES-1; data_loss: no')), 'a line the fix round did not change', 'finding REVIEW_RULES-2: edge_of REVIEW_RULES-1: its location impl.txt:6 lies outside the diff of the fix round');
  refused(record(d, 'REVIEW_RULES', row('impl_test.txt:1', 'edge_of: REVIEW_RULES-1; data_loss: no')), 'a file the fix round did not change', 'lies outside the diff of the fix round');
  // the location is the reviewer's text: a git pathspec form (a glob, the top folder, pathspec magic) is no file of the tree and matches nothing
  for (const loc of ['*:5', '.:5', ':(glob)**:5']) refused(record(d, 'REVIEW_RULES', row(loc, 'edge_of: REVIEW_RULES-1; data_loss: no')), `the pathspec form ${loc}`, 'lies outside the diff of the fix round');
  refused(record(d, 'REVIEW_RULES', row('impl.txt:5', 'edge_of: REVIEW_RULES 1')), 'a malformed mark', "finding REVIEW_RULES-2: malformed mark 'edge_of: REVIEW_RULES 1'");
  refused(record(d, 'SECURITY', ['SECURITY-1|blocking|impl.txt:5|a PATCH body echoes the token|traced: the request body; edge_of: REVIEW_RULES-1; data_loss: no']), 'a marked SECURITY row', 'finding SECURITY-1: a SECURITY finding is never marked');
  refused(record(d, 'REVIEW_RULES', row('impl.txt:5', 'beyond_sufficiency: sync-red; data_loss: no')), 'a sufficiency line the plan does not hold', 'beyond_sufficiency sync-red names no line');
  // a first round has no earlier round to narrow
  const e = project(FULL);
  const w = wopen(e); writeFileSync(`${e}/impl_test.txt`, 'test: x\n'); wev(e, 'RED', 'fail'); wclose(e, w);
  write(e, 'GREEN', 'pass', impl(0)); must(e, ['handoff', 'LC', 'IMPLEMENTED']);
  refused(record(e, 'REVIEW_RULES', row('impl.txt:5', 'edge_of: REVIEW_RULES-1; data_loss: no')), 'a mark in the first round', 'the run has no earlier failing round');
});

test('AC-3: a finding outside the plan\'s sufficiency line is recorded as beyond it, only on that line\'s path; a plan without the section froze as now', () => {
  const d = wave1();
  fixRound(d, 1);
  accepted(record(d, 'REVIEW_RULES', ['REVIEW_RULES-2|blocking|impl.txt:7|a failed sync-red label assignment leaves a red PR unlabelled|traced: label call; scan: grep -n label impl.txt; instances: single; beyond_sufficiency: sync-repair; data_loss: no']), 'beyond the line');
  assert.match(latest(d, 'REVIEW_RULES'), /^beyond_sufficiency: REVIEW_RULES-2 line=sync-repair path=impl\.txt data_loss=no$/m);
  refused(record(d, 'REVIEW_RULES', ['REVIEW_RULES-2|blocking|impl_test.txt:1|the test leaves the label call unchecked|traced: test; scan: grep -n label impl_test.txt; instances: single; beyond_sufficiency: sync-repair']), 'another path', 'is not on the path of that line (impl.txt)');
  const plain = project({ cls: 'CRITICAL' });
  assert.match(readFileSync(`${plain}/${RUN}/RUN.yaml`, 'utf8'), /plan_sha256: "[0-9a-f]{64}"/, 'the plan without a sufficiency line is frozen');
});

// ---- AC-4: the one question ------------------------------------------------------------------------------------------------------------------------------

test('AC-4: the last round spent and every open finding a marked narrower edge case: ONE question instead of terminate FAILED; the user\'s "accept as follow-up notes" waives exactly them; the report lists the chain and the notes', () => {
  const { d, max } = exhausted();
  assert.ok(Number(pipe(d, 'fix_round')) > max, 'the review rounds are spent');
  const nx = next(d);
  assert.match(nx, /^next=agent\.sh ask LC --followups /m, nx);
  assert.doesNotMatch(nx, /terminate LC FAILED/);
  refused(A(d, ['terminate', 'LC', 'BLOCKED'], { input: 'reason: x\nevidence: y\n' }), 'thin terminate', 'reason');
  accepted(askFollowups(d), 'ask --followups');
  const q = readFileSync(`${d}/${RUN}/questions/001.md`, 'utf8');
  assert.match(q, /^kind: followups$/m);
  assert.equal((q.match(/^ {3}FOLLOWUP: /gm) ?? []).length, 2);
  assert.match(q, /FOLLOWUP: REVIEW_RULES-\d+ gate=REVIEW_RULES record=\d{3}-REVIEW_RULES\.yaml at=impl\.txt:5 \| narrower edge case of REVIEW_RULES-\d+/);
  assert.match(q, /options: "accept as follow-up notes" \| "one more fix round" \| "stop"/);
  refused(askFollowups(d), 'a second question for the same findings', 'already asked');
  userAnswers(d, 'accept as follow-up notes', '1');
  assert.match(readFileSync(`${d}/${RUN}/LEDGER.log`, 'utf8'), /event=answer .*001\.md answered_by=user .*choice=followups-accept/);
  const lines = next(d).split('\n').filter((l) => l.startsWith('next=agent.sh waive LC '));
  assert.equal(lines.length, 2, next(d));
  refused(A(d, ['request-approval', 'LC', `waive:REVIEW_RULES-${max + 1}`]), 'an approval request for an accepted follow-up', 'is a follow-up note the user accepted');
  for (const g of ['REVIEW_PLAN', 'REVIEW_RULES']) {
    const r = accepted(A(d, ['waive', 'LC', `${g}-${max + 1}`]), `waive ${g}`);
    assert.match(r.out, /a follow-up note the user accepted in questions\/001\.answer\.md; no approval was asked/);
    assert.equal(pipe(d, `gate.${g}`), 'waived');
  }
  const w = readdirSync(`${d}/${RUN}/waivers`).filter((n) => n.endsWith('.yaml'));
  assert.equal(w.length, 2, 'exactly the listed findings are waived');
  assert.match(readFileSync(`${d}/${RUN}/waivers/${w[0]}`, 'utf8'), /^approval: "questions\/001\.answer\.md"\nfollowup_question: "questions\/001\.md"\nanswered_by: "user"\nfollowup: "note"$/m);
  const facts = A(d, ['report-facts', 'LC']).out;
  const chain = Array.from({ length: max + 1 }, (_, i) => `REVIEW_RULES-${i + 1} \\(gates/\\d{3}\\)`).join(' -> ');
  assert.match(facts, new RegExp(`^- Narrower edge cases on impl\\.txt: ${chain}$`, 'm'), facts);
  assert.match(facts, new RegExp(`^- Follow-up note \\(accepted by the user in questions/001\\.answer\\.md, not fixed in this run\\): REVIEW_RULES-${max + 1} \\(REVIEW_RULES\\) impl\\.txt:5: a same-target open pull request with a stale title`, 'm'), facts);
});

test('AC-4: "one more fix round" allows one more round; "stop" ends the run as now; the lead\'s typed answer or an edited question decides nothing', () => {
  const { d, max } = exhausted();
  accepted(askFollowups(d), 'ask --followups');
  userAnswers(d, 'one more fix round', '1');
  assert.equal(pipe(d, 'max_fix_rounds'), String(max + 1));
  assert.match(next(d), /handoff LC IMPLEMENTING \(fix round/);
  fixRound(d, max + 1);
  // stop
  const s = exhausted().d;
  accepted(askFollowups(s), 'ask --followups');
  userAnswers(s, 'stop', '1');
  assert.match(next(s), /terminate LC FAILED/);
  // the lead types the accepting answer: no choice is sealed, nothing is waived
  const t = exhausted().d;
  accepted(askFollowups(t), 'ask --followups');
  accepted(A(t, ['answer', 'LC', '1'], { input: 'accept as follow-up notes\n' }), 'typed answer');
  assert.match(next(t), /has no answer of the user/);
  refused(A(t, ['waive', 'LC', `REVIEW_RULES-${max + 1}`]), 'a waiver on the lead\'s word', 'waive requires a specific --reason');
  // the question file edited after it was asked (a SECURITY line added): its acceptance is void
  const u = exhausted().d;
  accepted(askFollowups(u), 'ask --followups');
  const f = `${u}/${RUN}/questions/001.md`;
  writeFileSync(f, readFileSync(f, 'utf8').replace('   options:', '   FOLLOWUP: SECURITY-1 gate=SECURITY record=099-SECURITY.yaml at=impl.txt:5 | x\n   options:'));
  userAnswers(u, 'accept as follow-up notes', '1');
  refused(A(u, ['waive', 'LC', `REVIEW_RULES-${max + 1}`]), 'a waiver from an edited question', 'waive requires a specific --reason');
});

// ---- AC-5: the run ends as now ---------------------------------------------------------------------------------------------------------------------------

test('AC-5: an unmarked finding, a data-loss finding or a failing SECURITY gate ends the run at max_fix_rounds as now, without the question', () => {
  /** @type {Array<[string, (w: number) => { [g: string]: string[] }, string]>} */
  const cases = [
    ['an unmarked finding', (w) => ({ ...wave(w), REVIEW_PLAN: [`REVIEW_PLAN-${w}|blocking|impl.txt:3|a new defect in the tag walk|traced: tags`] }), 'is not marked'],
    ['a data-loss finding', (w) => ({ ...wave(w), REVIEW_RULES: [wave(w).REVIEW_RULES[0].replace('data_loss: no', 'data_loss: yes')] }), 'data-loss category'],
    ['a mark that does not state data_loss: no', (w) => ({ ...wave(w), REVIEW_RULES: [wave(w).REVIEW_RULES[0].replace('; data_loss: no', '')] }), 'data-loss category'],
    ['a SECURITY finding', (w) => ({ ...wave(w), SECURITY: ['SECURITY-1|blocking|impl.txt:5|the repaired PR body echoes the token|traced: PATCH body'] }), 'SECURITY fails'],
  ];
  for (const [what, last, why] of cases) {
    const { d } = exhausted(last);
    const nx = next(d);
    assert.match(nx, /terminate LC FAILED \(reason and evidence on stdin\)/, `${what}: ${nx}`);
    assert.doesNotMatch(nx, /--followups/, what);
    refused(askFollowups(d), what, why);
  }
});

// ---- AC-6: the failover is named in the completion report and counted by the friction report -----------------------------------------------------------

test('AC-6: the ledger note of a provider-refusal failover is a runtime failover in the friction report and a line of the Facts block', () => {
  const d = wave1();
  ledgerAppend(`${d}/${RUN}`, 'lead', 'note', 'IMPLEMENTED', 'IMPLEMENTED', 'failover from=codex to=claude reason=provider_refusal worker=security_reviewer failed_duration_s=12 failed_tokens_in=unavailable failed_tokens_out=unavailable failed_tokens_unavailable=codex_log_reports_no_token_count failed_tokens_total=null failed_turns=null');
  assert.match(A(d, ['report-facts', 'LC']).out, /^- Runtime failover \(automatic, no question\): security_reviewer from codex to claude, reason provider_refusal \(the provider refused the content as a possible cybersecurity risk; the same prompt and gate rules ran on the other runtime\)$/m);
  accepted(A(d, ['friction', 'report', 'LC']), 'friction report');
  assert.match(readFileSync(`${d}/.agents/local/friction/LC.md`, 'utf8'), /^- runtime failovers: 1 \(of them by timeout: 0\)$/m);
});

// ---- review round 1 of A423: branches of a chain, a SECRETS-only round between two review rounds -------------------------------------------------------

test('AC-1: two findings of round 2 that narrow one finding of round 1 (the GH-49 wave-2 shape) are two chains of the Facts block, none overwritten', () => {
  const d = wave1();
  fixRound(d, 1);
  accepted(record(d, 'REVIEW_RULES', [wave(2).REVIEW_RULES[0], `REVIEW_RULES-3|blocking|impl.txt:3|a red PATCH failure loses the failing path|traced: failureLines; ${SCAN}; edge_of: REVIEW_RULES-1; data_loss: no`]), 'two marks naming one finding');
  const facts = A(d, ['report-facts', 'LC']).out;
  assert.match(facts, /^- Narrower edge cases on impl\.txt: REVIEW_RULES-1 \(gates\/\d{3}\) -> REVIEW_RULES-2 \(gates\/\d{3}\)$/m, facts);
  assert.match(facts, /^- Narrower edge cases on impl\.txt: REVIEW_RULES-1 \(gates\/\d{3}\) -> REVIEW_RULES-3 \(gates\/\d{3}\)$/m, facts);
});

test('AC-2: a SECRETS-only failing content between two review rounds is no review round: edge_of names the finding of the review round before it', () => {
  const d = wave1();
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  write(d, 'FIX', 'pass', `${impl(1)}PLANTED_SECRET=abc\n`);
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  must(d, ['secret-scan', 'LC']);
  assert.equal(pipe(d, 'gate.SECRETS'), 'fail');
  fixRound(d, 2);
  must(d, ['secret-scan', 'LC']);
  accepted(record(d, 'REVIEW_RULES', wave(2).REVIEW_RULES), 'edge_of the review round before the SECRETS round');
  assert.match(latest(d, 'REVIEW_RULES'), /^edge_case: REVIEW_RULES-2 of=REVIEW_RULES-1 /m);
});

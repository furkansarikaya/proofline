// @ts-check
// A424 (issue 421): the user's captured "waive <ID>: <reason>" message is the approval of that waiver (no request, no second reply); only the hook-captured message counts, never text
// the lead pipes; SECRETS and SECURITY are never waived. Every blocking row of a reviewer, security reviewer or QA result carries a rule id from the shipped list, and a reworded finding
// with the same gate, file, cited line content and rule id keeps the user's waiver. The fixtures are the messages of GH-50, GH-52 and GH-60 and the GH-72 QA-1 pair (gates/002-QA.yaml
// and gates/005-QA.yaml of proofline-site, docs/adr/0008-ci-checks-budgets-and-workflow-permissions.md:65), with the cited ADR line standing as a line of impl.txt.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { A, AS, accepted, buildState, cached, codeKey, copyOf, gateStatus, must, rec, refused, say, scaffold, tmp, useCoreRun, wclose, wev, wopen } from '../lib/harness.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { parseFindingRows } from '../../control-plane/agents/scripts/core/submit.mjs';
import { findingRuleId } from '../../control-plane/agents/scripts/core/findingrules.mjs';

useCoreRun(runCore);
const RUN = '.agents/runs/LC';
// impl.txt:1 stands for docs/adr/0008-ci-checks-budgets-and-workflow-permissions.md:65 (the line QA-1 of GH-72 cites); impl.txt:2 for the cache restore step GH-50's QA-1 cites
const IMPL = ['Required checks: ci, secret-scan and docs must pass before a merge to main.', 'The delivery job restores the npm cache from the base branch.', 'The base revision has the same two warnings.'];
const GH50 = 'waive QA-1: cache restore log can only be read on a re-run of the delivery PR; checked after delivery';
const GH72 = 'waive QA-1: the lines state GitHub facts about required checks, not that a ruleset exists; marking them would break AC-3';
const EV = 'ran: rg -n "required check" docs/adr';

/** A CRITICAL run at IMPLEMENTED whose impl.txt holds the cited lines; built once per code and copied. */
function implemented() {
  return copyOf(cached(`a424-421-${codeKey()}`, (work) => {
    const d = scaffold({ cls: 'CRITICAL' });
    buildState(() => {
      let w = wopen(d); appendFileSync(`${d}/impl_test.txt`, 'test: the checks are listed\n'); wev(d, 'RED', 'fail'); wclose(d, w);
      w = wopen(d); appendFileSync(`${d}/impl.txt`, `${IMPL.join('\n')}\n`); wev(d, 'GREEN', 'pass'); wclose(d, w);
      must(d, ['handoff', 'LC', 'IMPLEMENTED']);
    });
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  }));
}
/** A fix round that inserts one line on top of impl.txt (the cited lines move down by one, their content stays). @param {string} d */
function shiftDown(d) {
  buildState(() => {
    must(d, ['handoff', 'LC', 'IMPLEMENTING']);
    const w = wopen(d); writeFileSync(`${d}/impl.txt`, `# CI\n${readFileSync(`${d}/impl.txt`, 'utf8')}`); wev(d, 'FIX', 'pass'); wclose(d, w);
    must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  });
}
const names = (/** @type {string} */ d, /** @type {string} */ sub, /** @type {RegExp} */ re) => (existsSync(`${d}/${RUN}/${sub}`) ? readdirSync(`${d}/${RUN}/${sub}`).filter((n) => re.test(n)).sort() : []);
const waivers = (/** @type {string} */ d) => names(d, 'waivers', /\.yaml$/);
const requests = (/** @type {string} */ d) => names(d, 'approvals', /-request-waive-/);
const events = (/** @type {string} */ d) => readFileSync(`${d}/${RUN}/LEDGER.log`, 'utf8').split('\n').map((l) => (/ event=([^ ]+)/.exec(l) ?? ['', ''])[1]).filter((e) => e !== '');
/** The hook's approval step after the user's message. @param {string} d @param {string} text */
const userSays = (d, text) => { say(d, text); return must(d, ['approve-pending', 'LC']).out; };

test('421 AC-1: the GH-50 message "waive QA-1: <reason>" is the approval: one waiver, its approval is that message, no request, no second reply; GH-52 waives several ids with one message', () => {
  const d = implemented();
  rec(d, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:2|the cache restore step is not proven by a log of this run|${EV}; rule: criterion-missing`]);
  const out = userSays(d, GH50);
  assert.match(out, /^approved: LC waive:QA-1: the user's reasoned waiver, recorded: waiver recorded: LC QA-1 \(QA\)$/m, out);
  assert.deepEqual(waivers(d), ['001-QA-1.yaml']);
  assert.deepEqual(requests(d), [], 'an approval request was created for a reasoned waiver');
  const w = readFileSync(`${d}/${RUN}/waivers/001-QA-1.yaml`, 'utf8');
  assert.match(w, /^reason: cache restore log can only be read on a re-run of the delivery PR; checked after delivery$/m, w);
  const app = (/^approval: "([^"]+)"$/m.exec(w) ?? ['', ''])[1];
  const a = readFileSync(`${d}/${RUN}/approvals/${app}`, 'utf8');
  for (const re of [/^kind: "waive:QA-1"$/m, /^source: "prompt_capture"$/m, /^answered_by: "user"$/m, /^consumed: "true"$/m, /^request: "none: a reasoned waive message"$/m]) assert.match(a, re, a);
  assert.ok(a.includes(GH50), 'the approval does not quote the message');
  assert.equal(gateStatus(d, 'QA'), 'waived');
  const ev = events(d);
  assert.deepEqual(ev.slice(-3), ['approval', 'waive', 'approval-consumed'], ev.join(' '));
  assert.ok(!ev.includes('approval-request'), 'an approval request was made');
  // the completion report must list it: with a waiver on record, '## Waivers' is a required heading (complreport.mjs requiredHeadings)
  // GH-52: one message waives several findings of one gate
  const e = implemented();
  rec(e, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:3|the first warning is pre-existing|${EV}; rule: other`, `QA-2|blocking|impl.txt:3|the second warning is pre-existing|${EV}; rule: other`]);
  const o2 = userSays(e, 'waive QA-1, QA-2: pre-existing on the base revision, the same two warnings show on main');
  assert.equal((o2.match(/^approved: LC waive:QA-[12]: /gm) ?? []).length, 2, o2);
  assert.deepEqual(waivers(e), ['001-QA-1.yaml', '002-QA-2.yaml']);
  assert.deepEqual(requests(e), []);
  assert.equal(gateStatus(e, 'QA'), 'waived');
});

test('421 AC-1 (the real prompt hook): with no request open, the hook runs the approval step for a waive line, and not for another message', () => {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const hook = (/** @type {string} */ d, /** @type {string} */ prompt) => {
    const ev = JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt });
    const r = spawnSync('node', [path.join(repo, 'adapters/claude/hooks/proofline-hook.mjs'), 'prompt', 'claude'], { input: ev, encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C', CLAUDE_PROJECT_DIR: d, PROOFLINE_NO_TTY: '1', PROOFLINE_HOOK_APPROVE_BUDGET: '120', PROOFLINE_HOOK_LOCK_WAIT: '60', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
    return r.stdout + r.stderr;
  };
  const d = implemented();
  writeFileSync(`${d}/.agents/local/ACTIVE_RUN`, 'LC\n');
  rec(d, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:2|the cache restore step is not proven by a log of this run|${EV}; rule: criterion-missing`]);
  const log = () => (existsSync(`${d}/.agents/local/approve.log`) ? readFileSync(`${d}/.agents/local/approve.log`, 'utf8') : '');
  const quiet = hook(d, 'please go on');
  assert.ok(!/approval|waive/.test(quiet) && log() === '', `the step ran for a message without a waive line: ${quiet}`);
  // the step runs and answers for the finding (recorded, or, when the message falls in the record's own second of the wall clock, "older than the failing gate record":
  // the test never waits for the clock, so either answer proves the step ran; the in-process tests above prove what it records)
  const out = hook(d, GH50);
  assert.match(out, /proofline: approval (recorded: LC waive:QA-1: the user's reasoned waiver|NOT recorded: LC waive:QA-1: the message is older than the failing gate record)/, out);
  assert.match(log().replace(/^\S+ /gm, ''), /^(approved: LC waive:QA-1: the user's reasoned waiver|not recorded: LC waive:QA-1: the message is older than the failing gate record)/m);
  assert.deepEqual(requests(d), [], 'the hook created an approval request');
});

test('421 AC-2, AC-3 (approval boundary table): no waiver without the user\'s own reasoned message naming an open, waivable finding of the run', () => {
  const base = implemented();
  rec(base, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:2|the cache restore step is not proven by a log of this run|${EV}; rule: criterion-missing`]);
  rec(base, 'SECURITY', 'FAIL', [`SECURITY-1|blocking|impl.txt:2|the cache key takes the branch name from the pull request title|traced: title -> key; rule: security`]);
  /** @type {Array<[string, (d: string) => string, string]>} what, the step, the text the output holds */
  const rows = [
    ['no reason (the GH-60 form without the colon)', (d) => userSays(d, 'waive QA-1'), ''],
    ['a reason that is not specific', (d) => userSays(d, 'waive QA-1: fine'), 'not recorded: LC waive:QA-1: the reason "fine" is not specific'],
    ['a finding id the run does not have', (d) => userSays(d, 'waive QA-9: pre-existing on the base revision, the same warning shows on main'), 'not recorded: LC waive:QA-9'],
    ['a SECURITY finding', (d) => userSays(d, 'waive SECURITY-1: the branch names are ours, nobody outside can open a pull request'), 'not recorded: LC waive:SECURITY-1'],
    ['a SECRETS finding', (d) => userSays(d, 'waive SECRETS-1: the key in the fixture is a dummy test value from the vendor docs'), 'not recorded: LC waive:SECRETS-1'],
    ['a quoted line', (d) => userSays(d, `> ${GH50}`), ''],
    ['a line inside a fence', (d) => userSays(d, `\`\`\`\n${GH50}\n\`\`\``), ''],
    // review round 1 (the security review's r1-paste cases): the message must hold nothing but waive lines at column 0
    ['a pasted report with the line in it', (d) => userSays(d, `What does this part of your report mean? I copied it below:\n\nQA result for LC\n  QA-1 blocking impl.txt:2\n  If you agree, reply with:\n  ${GH50}\n\nI do not want to waive anything yet.`), ''],
    ['a ``` fence "closed" by ~~~', (d) => userSays(d, `log:\n\`\`\`\n~~~\n${GH50}\n\`\`\``), ''],
    ['a 4-space indented code block', (d) => userSays(d, `the tool printed:\n\n    ${GH50}\n`), ''],
    ['the line between negated sentences', (d) => userSays(d, `don't do this:\n${GH50}\nI am NOT approving it`), ''],
    ['the line after a sentence', (d) => userSays(d, `ok then\n${GH50}`), ''],
    ['the line indented by one space', (d) => userSays(d, ` ${GH50}`), ''],
    ['a line for another run', (d) => userSays(d, 'waive QA-1 for GH-50: cache restore log can only be read on a re-run of the delivery PR'), ''],
    ['a message older than the failing gate record', (d) => { say(d, GH50); rec(d, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:2|the cache restore step is still not proven|${EV}; rule: criterion-missing`]); return must(d, ['approve-pending', 'LC']).out; }, 'is older than the failing gate record'],
    ['the lead\'s own text (AC-3): waive without the user\'s approval', (d) => A(d, ['waive', 'LC', 'QA-1', '--reason', 'cache restore log can only be read on a re-run of the delivery PR']).text, "waiving QA-1 needs the user's approval naming it"],
    ['the lead runs the step on a message that does not say it', (d) => { say(d, 'please go on with the delivery'); return must(d, ['approve-pending', 'LC']).out; }, ''],
  ];
  for (const [what, step, holds] of rows) {
    const d = copyOf(base);
    const out = step(d);
    if (holds !== '') assert.ok(out.includes(holds), `${what}: ${out}`);
    assert.ok(!/^approved: LC waive:/m.test(out), `${what}: approved: ${out}`);
    assert.deepEqual(waivers(d), [], `${what}: a waiver was written`);
    assert.equal(gateStatus(d, 'QA'), 'fail', `${what}: QA no longer fails`);
    assert.equal(gateStatus(d, 'SECURITY'), 'fail', `${what}: SECURITY no longer fails`);
  }
  // AC-2: the finding without a reason is asked as now
  const d = copyOf(base);
  userSays(d, 'waive QA-1');
  accepted(A(d, ['request-approval', 'LC', 'waive:QA-1']), 'the approval question as now');
  refused(A(d, ['request-approval', 'LC', 'waive:SECURITY-1']), 'SECURITY refused as now', 'never waivable');
  // the same message grants once: a later record of the same finding is not waived by it again
  const s = copyOf(base);
  userSays(s, GH50);
  assert.deepEqual(waivers(s), ['001-QA-1.yaml']);
  shiftDown(s);
  rec(s, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:3|the cache restore step is still not proven by a log of this run|${EV}; rule: wrong-result`]);
  const again = must(s, ['approve-pending', 'LC']).out;
  assert.ok(!/^approved: /m.test(again), again);
  assert.equal(gateStatus(s, 'QA'), 'fail', 'one message waived a later finding');
});

test('421 AC-4: a blocking row of a reviewer, security reviewer or QA result without a rule id from the shipped list is refused at submit, naming the row', () => {
  const d = implemented();
  const rows = (/** @type {string} */ t) => { const f = path.join(tmp('r'), 'rows'); writeFileSync(f, t); return f; };
  const two = `info|impl.txt:1|a note|seen\nblocking|impl.txt:1|ADR 0008 still mentions a required check without an ADR 0013 link|${EV}\n`;
  for (const [role, extra] of /** @type {Array<[string, string[]]>} */ ([['reviewer', ['--focus', 'rules']], ['security_reviewer', []], ['qa', []]])) {
    refused(AS(d, role, ['submit', 'LC', '--confidence', 'high', ...extra, '--findings', rows(two)]), `${role}: a blocking row without a rule id`,
      'blocking row 2 has no rule id from the shipped list: add "; rule: <id>" to its evidence');
    refused(AS(d, role, ['submit', 'LC', '--confidence', 'high', ...extra, '--findings', rows(`blocking|impl.txt:1|ADR 0008 still mentions a required check|${EV}; rule: stale-adr\n`)]), `${role}: an id outside the list`,
      "'rule: stale-adr' is not one of them");
  }
  // the verifier's rows (design-sync, plan checks) are the control plane's own checks: no rule id is asked
  const v = AS(d, 'verifier', ['submit', 'LC', '--confidence', 'high', '--findings', rows(`blocking|impl.txt:1|plan claim C1 not found|${EV}\n`)]);
  assert.ok(!v.text.includes('has no rule id'), v.text);
});

test('421 AC-5: the GH-72 QA-1 pair: a reworded finding on the same line with the same rule id keeps the waiver; another rule id or a SECURITY row is asked', () => {
  const d = implemented();
  // round 1 (gates/002-QA.yaml): waived with the user's reasoned message
  rec(d, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:1|ADR 0008 lines 64 and 65 and ADR 0003 lines 27 and 43 still mention a required check without an ADR 0013 link|${EV}; rule: docs-mismatch`,
    `QA-2|blocking|impl.txt:3|a real defect of the round, fixed in the fix round|${EV}; rule: wrong-result`]);
  userSays(d, GH72);
  assert.deepEqual(waivers(d), ['001-QA-1.yaml']);
  shiftDown(d);
  const asked = requests(d).length;
  // round 2 (gates/005-QA.yaml): reworded, one more ADR line named, the cited line moved down by one; the same rule id
  rec(d, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:2|QA-12 (waived by the user, earlier QA-1): ADR 0008 lines 64 and 65 and ADR 0003 lines 27, 43 and 44 still mention a required check without an ADR 0013 link|${EV}; rule: docs-mismatch`]);
  assert.equal(gateStatus(d, 'QA'), 'waived', 'the reworded finding with the same rule id was not carried');
  refused(A(d, ['request-approval', 'LC', 'waive:QA-1']), 'a second question for the same decision', 'no open blocking finding QA-1 on the current content');
  assert.equal(requests(d).length, asked, 'an approval request was created');
  assert.deepEqual(waivers(d), ['001-QA-1.yaml'], 'the earlier waiver record is the waiver');
  // the same line and words with another rule id: a different problem, asked as now
  const e = copyOf(d);
  rec(e, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:2|QA-12 (waived by the user, earlier QA-1): ADR 0008 lines 64 and 65 and ADR 0003 lines 27, 43 and 44 still mention a required check without an ADR 0013 link|${EV}; rule: wrong-result`]);
  assert.equal(gateStatus(e, 'QA'), 'fail', 'another rule id was carried');
  accepted(A(e, ['request-approval', 'LC', 'waive:QA-1']), 'another rule id is asked as now');
  // a SECURITY row on the waived line is never carried
  rec(d, 'SECURITY', 'FAIL', [`SECURITY-1|blocking|impl.txt:2|ADR 0008 lines 64 and 65 still mention a required check without an ADR 0013 link|${EV}; rule: docs-mismatch`]);
  assert.equal(gateStatus(d, 'SECURITY'), 'fail', 'a SECURITY row was carried');
});

test('421 review round 1: a row filed as rule: security is never carried and never waived by a reasoned message; one waive line never waives in two runs', () => {
  const d = implemented();
  rec(d, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:2|the debug endpoint is reachable without auth in staging|ran: curl; rule: security`, `QA-2|blocking|impl.txt:3|a real defect of the round|${EV}; rule: wrong-result`]);
  const out = userSays(d, 'waive QA-1: staging only, the debug endpoint is behind the VPN there and removed before release');
  assert.match(out, /^not recorded: LC waive:QA-1: QA-1 is filed as rule: security/m, out);
  assert.deepEqual(waivers(d), []);
  // asked by name, it is waived for this round only
  const e = copyOf(d);
  accepted(A(e, ['request-approval', 'LC', 'waive:QA-1']), 'the normal question');
  say(e, 'approve qa-1'); must(e, ['approve-pending', 'LC']);
  must(e, ['waive', 'LC', 'QA-1', '--reason', 'staging only, the debug endpoint is behind the VPN there']);
  shiftDown(e);
  rec(e, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:3|the request path is concatenated into a shell command: command injection from the URL|ran: curl 'x;id'; rule: security`]);
  assert.equal(gateStatus(e, 'QA'), 'fail', 'a rule: security row was carried');
  // another open run: a line that names no run waives nothing; the line that names this run does
  const m = copyOf(d);
  rec(m, 'QA', 'FAIL', [`QA-1|blocking|impl.txt:2|the cache restore step is not proven by a log of this run|${EV}`]);
  cpSync(`${m}/${RUN}`, `${m}/.agents/runs/LD`, { recursive: true });
  writeFileSync(`${m}/.agents/runs/LD/RUN.yaml`, readFileSync(`${m}/.agents/runs/LD/RUN.yaml`, 'utf8').replace(/LC/g, 'LD'));
  const o1 = userSays(m, GH50);
  assert.match(o1, /^not recorded: LC waive:QA-1: other runs are open \(LD\): name the run/m, o1);
  assert.deepEqual(waivers(m), []);
  const o2 = userSays(m, 'waive QA-1 for LC: cache restore log can only be read on a re-run of the delivery PR');
  assert.match(o2, /^approved: LC waive:QA-1: /m, o2);
  assert.deepEqual(waivers(m), ['001-QA-1.yaml']);
});

test('421 review round 1: the rule id narrows the A414 code, never replaces it: F004 over_budget and F004 real_wait (both test-slow) are two decisions', () => {
  const d = implemented();
  rec(d, 'REVIEW_TESTS', 'FAIL', [`REVIEW_TESTS-1|blocking|impl.txt:2|F004 over_budget, confirmed: 2377 ms over the 2000 ms budget|${EV.replace('criterion-missing', 'test-slow')}`,
    `REVIEW_TESTS-2|blocking|impl.txt:3|a real defect of the round|${EV}`]);
  userSays(d, 'waive REVIEW_TESTS-1: the base revision is over the budget too, the split is the next task');
  assert.deepEqual(waivers(d), ['001-REVIEW_TESTS-1.yaml']);
  shiftDown(d);
  const e = copyOf(d);
  rec(d, 'REVIEW_TESTS', 'FAIL', [`REVIEW_TESTS-1|blocking|impl.txt:3|F004 over_budget, confirmed: 2401 ms, reworded|${EV.replace('criterion-missing', 'test-slow')}`]);
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'waived', 'the same rule and code on the line was not carried');
  rec(e, 'REVIEW_TESTS', 'FAIL', [`REVIEW_TESTS-1|blocking|impl.txt:3|F004 real_wait: the test sleeps 2 s|${EV.replace('criterion-missing', 'test-slow')}`]);
  assert.equal(gateStatus(e, 'REVIEW_TESTS'), 'fail', 'another code under the same rule id was carried');
});

test('421 review round 1: the rule id is a `;` segment of the evidence, beside the A423 marks; a path with "/rule: x" in it is none', () => {
  assert.equal(parseFindingRows('blocking|impl.txt:2|narrower case|traced: x; edge_of: QA-1; data_loss: no; rule: wrong-result\n', 'qa').error, '');
  assert.equal(findingRuleId('traced: x; edge_of: QA-1; data_loss: no; rule: wrong-result').id, 'wrong-result');
  assert.equal(findingRuleId('ran: cat docs/rule: other/a.md').id, '');
  assert.match(parseFindingRows('blocking|impl.txt:2|a finding|ran: cat docs/rule: other/a.md\n', 'reviewer').error, /^blocking row 1 has no rule id .*\.agents\/GATES\.md "Finding rule ids"/);
});

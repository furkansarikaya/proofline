// @ts-check
// A424 (issue 428 AC-1 to AC-5): the scope approval a `decision: fix` defect needs is asked in the same question turn as the plan approval (the freeze and a refreeze after a plan
// amendment), one user message answers both, and the scope question's reason names exactly the triggers that hold. The four `decision: fix` defects of GH-53's TASK.md (proofline-site,
// TASK.md:33-38, as the issue quotes them) are the fixture. Real agent.sh; the user's reply goes through the hook-side `approve-pending`.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, accepted, copyOf, must, refused, say, scaffold, useCoreRun } from '../lib/harness.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';

useCoreRun(runCore);

const RUN = '.agents/runs/LC';
// GH-53 TASK.md ### Pre-existing defects: four defects, each with decision: fix (the A105 form `- <path:symbol>: <what> -- decision: fix`)
const DEFECTS = ['', '### Pre-existing defects', '',
  '- scripts/check-workflows.mjs:43: the action pin is 40 zeros -- decision: fix',
  '- .github/workflows/ci.yml:timeout-minutes: the 5 minute limit is overrun -- decision: fix',
  '- tests/header-footer.test.mjs, tests/home.test.mjs: child processes run without a timeout -- decision: fix',
  '- docs/design/DESIGN.md: two design documents are outdated -- decision: fix'].join('\n');
const PATHS = ['scripts/check-workflows.mjs:43', '.github/workflows/ci.yml:timeout-minutes', 'tests/header-footer.test.mjs, tests/home.test.mjs', 'docs/design/DESIGN.md'];

const ledger = (/** @type {string} */ d) => readFileSync(path.join(d, RUN, 'LEDGER.log'), 'utf8').split('\n').filter((l) => l !== '');
const events = (/** @type {string[]} */ rows) => rows.map((l) => (/ event=([^ ]+)/.exec(l) ?? ['', ''])[1]);
const nextOf = (/** @type {string} */ d) => A(d, ['next', 'LC']).out;
/** The `why:` line of the numbered question KIND in a request output. @param {string} out @param {string} kind */
const whyOf = (out, kind) => {
  const q = out.slice(out.indexOf(`Approve ${kind} for LC?`));
  return (/^ {3}why: (.*)$/m.exec(q) ?? ['', ''])[1];
};

test('428 AC-1, AC-3: next asks the plan and the scope approval in ONE turn; the questions end with one line naming both phrases; the scope reason names the 4 defects by path', () => {
  const d = scaffold({ cls: 'STANDARD', autonomy: 'supervised', taskExtra: DEFECTS });
  const n = nextOf(d);
  assert.match(n, /^next=agent\.sh request-approval LC plan scope \(relay verbatim; one question turn/m, `next does not ask both approvals together: ${n}`);
  assert.match(n, /^reason=plan and scope approval required before freeze$/m);
  const out = must(d, ['request-approval', 'LC', 'plan', 'scope']).out;
  assert.match(out, /^QUESTIONS:\n1\. Approve plan for LC\?\n/);
  assert.equal(out.split('QUESTIONS:').length, 2, 'one QUESTIONS block');
  assert.match(out, /^2\. Approve scope for LC\?$/m);
  const last = out.replace(/\n+$/, '').split('\n').pop() ?? '';
  assert.equal(last, '   several open requests: one message answers them, one phrase per comma or line: approve plan, approve scope', `the questions do not end with the combined phrase line: ${out}`);
  const why = whyOf(out, 'scope');
  assert.ok(why.startsWith("the task's ## Pre-existing defects lists 4 defect(s) with decision: fix that widen the scope: "), `scope reason: ${why}`);
  for (const p of PATHS) assert.ok(why.includes(p), `the scope reason does not name ${p}: ${why}`);
  assert.ok(!/nobody asked/.test(out), out);
  // both requests stand, bound to the same PLAN.md: next now waits for the one reply
  assert.match(nextOf(d), /^next=wait for the user's answer/m);
  // the Turkish run: the same reason in Turkish, never "kimsenin istemediği"
  const t = scaffold({ cls: 'STANDARD', autonomy: 'supervised', taskExtra: `${DEFECTS}\n\nLanguage: tr` });
  const tout = must(t, ['request-approval', 'LC', 'plan', 'scope']).out;
  assert.ok(tout.includes('kapsamı genişleten 4 decision: fix kusuru listeliyor: scripts/check-workflows.mjs:43'), tout);
  assert.ok(!tout.includes('kimsenin istemedi'), tout);
});

test('428 AC-2: one message "approve plan, approve scope" records both; no approval-request between that message and the freeze; a plan change between the requests and the reply makes both stale', () => {
  const d = scaffold({ cls: 'STANDARD', autonomy: 'supervised', taskExtra: DEFECTS });
  must(d, ['request-approval', 'LC', 'plan', 'scope']);
  // the safe side: a plan change after the requests leaves both unanswerable
  const e = copyOf(d);
  appendFileSync(path.join(e, RUN, 'PLAN.md'), 'changed after the question\n');
  say(e, 'approve plan, approve scope');
  must(e, ['approve-pending', 'LC']);
  for (const k of ['plan', 'scope']) refused(A(e, ['approval-consume', 'LC', k]), `${k} recorded against a changed plan`, `no unconsumed ${k} approval`);
  say(d, 'approve plan, approve scope');
  const at = ledger(d).length;
  must(d, ['approve-pending', 'LC']);
  const rows = ledger(d).slice(at);
  assert.equal(events(rows).filter((x) => x === 'approval').length, 2, `both approvals recorded from the one message: ${rows.join('\n')}`);
  assert.match(nextOf(d), /^next=agent\.sh freeze LC$/m);
  accepted(A(d, ['freeze', 'LC'], { bind: true }), 'freeze with both approvals');
  const after = events(ledger(d).slice(at));
  assert.ok(after.includes('freeze'), after.join(' '));
  assert.ok(!after.slice(0, after.indexOf('freeze')).includes('approval-request'), `an approval was asked between the message and the freeze: ${after.join(' ')}`);
});

test('428 AC-1, AC-2 (refreeze): after a plan amendment the refusal names both approvals; one request turn, one reply, then the refreeze with no further request', () => {
  const d = scaffold({ cls: 'STANDARD', autonomy: 'supervised', taskExtra: DEFECTS });
  must(d, ['request-approval', 'LC', 'plan', 'scope']); say(d, 'approve plan, approve scope'); must(d, ['approve-pending', 'LC']);
  accepted(A(d, ['freeze', 'LC'], { bind: true }), 'freeze');
  mkdirSync(path.join(d, RUN, 'amendments'), { recursive: true });
  writeFileSync(path.join(d, RUN, 'amendments', '001-pipe-free-ac4-commands.md'), '# Amendment 001: pipe-free AC-4 commands\n\nThe AC-4 commands run without a pipe.\n');
  appendFileSync(path.join(d, RUN, 'PLAN.md'), '\nThe AC-4 commands run without a pipe.\n');
  const r = A(d, ['refreeze', 'LC', '001-pipe-free-ac4-commands.md'], { bind: true });
  refused(r, 'refreeze without the approvals', "supervised freeze requires the plan approval and the scope approval for this PLAN.md (the task's ## Pre-existing defects lists 4 defect(s)");
  assert.ok(r.text.includes("'agent.sh request-approval LC plan scope'"), r.text);
  must(d, ['request-approval', 'LC', 'plan', 'scope']);
  say(d, 'approve plan, approve scope');
  const at = ledger(d).length;
  must(d, ['approve-pending', 'LC']);
  accepted(A(d, ['refreeze', 'LC', '001-pipe-free-ac4-commands.md'], { bind: true }), 'refreeze with both approvals');
  const after = events(ledger(d).slice(at));
  assert.equal(after.filter((x) => x === 'approval').length, 2, after.join(' '));
  assert.ok(after.includes('refreeze') && !after.slice(0, after.indexOf('refreeze')).includes('approval-request'), after.join(' '));
});

test('428 AC-4, AC-5: a scope request for another trigger names only that trigger; with no trigger the plan approval is asked alone and the freeze needs no scope approval', () => {
  // a test review budget cap above the defaults is the only trigger
  const b = scaffold({ cls: 'STANDARD', autonomy: 'supervised', planExtra: '\n## Test review budget\n\n- rounds: 9\n' });
  assert.match(nextOf(b), /^next=agent\.sh request-approval LC plan scope /m);
  const why = whyOf(must(b, ['request-approval', 'LC', 'plan', 'scope']).out, 'scope');
  assert.equal(why, 'PLAN ## Test review budget sets a cap above the defaults (rounds 9 (default 4))');
  // no trigger: the plan approval alone, and the freeze takes no scope approval
  const p = scaffold({ cls: 'STANDARD', autonomy: 'supervised' });
  const n = nextOf(p);
  assert.match(n, /^next=agent\.sh request-approval LC plan \(relay verbatim\)$/m, n);
  const out = must(p, ['request-approval', 'LC', 'plan']).out;
  assert.ok(!out.includes('Approve scope'), out);
  say(p, 'approve plan'); must(p, ['approve-pending', 'LC']);
  accepted(A(p, ['freeze', 'LC'], { bind: true }), 'freeze without a scope trigger');
  // an amendment that only adds a scope path: the reason names that trigger and nothing else
  const s = copyOf(p);
  mkdirSync(path.join(s, RUN, 'amendments'), { recursive: true });
  writeFileSync(path.join(s, RUN, 'amendments', '001.md'), '# Amendment 001: one more path\n');
  writeFileSync(path.join(s, RUN, 'PLAN.md'), readFileSync(path.join(s, RUN, 'PLAN.md'), 'utf8').replace('  - path: impl_test.txt', '  - path: extra.txt\n    criteria: [AC-1]\n  - path: impl_test.txt'));
  writeFileSync(path.join(s, 'extra.txt'), '');
  const sw = whyOf(must(s, ['request-approval', 'LC', 'scope']).out, 'scope');
  assert.equal(sw, 'the amendment adds scope paths: extra.txt');
});

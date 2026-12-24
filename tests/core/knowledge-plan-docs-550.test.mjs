// @ts-check
// A497 (issue 550): a design document in the plan scope is part of the reviewed patch. Its drift blocks VERIFY and goes to a fix round; the knowledge step never corrects it, and
// `next`, `knowledge-done` and the lead's instructions name the same way out. The GH-7 shape: three "planned" lines of docs/design/DATA_MODEL.md, found by hand.
import assert from 'node:assert/strict';
import { appendFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, AS, accepted, commitAll, copyOf, expectState, must, passAll, rec, refused, say, useCoreRun, wclose, wev, wopen, writeReport } from '../lib/harness.mjs';
import { DOC, OTHER, PAGE, REVIEWED, RUN, planDocRun, put, read } from '../lib/plandoc-run.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { installSkill, installWikiLint } from './gates-s3-lib.mjs';

useCoreRun(runCore);
const DRIFT = 'D-1: design-sync drift: user_account is marked planned but the migration creates it';
const AMEND = `reason: DATA_MODEL.md still calls the built table planned\nauthorized_by: the user\nfix_scope: ${DOC}\nfix_instruction: remove the planned marker from the user_account heading\n`;
const gates = (/** @type {string} */ d) => must(d, ['report-facts', 'LC']).out.split('\n').filter((l) => /Gate [A-Z_]+:/.test(l)).join('\n');
/** The knowledge page every KNOWLEDGE_DONE needs. @param {string} d */
const page = (d) => { installWikiLint(d); put(d, '.agents/KNOWLEDGE.md', '# Knowledge\n'); put(d, 'docs/wiki/concepts/users.md', '---\ntitle: users\nstatus: current\nsource: .agents/KNOWLEDGE.md\n---\n\n# Users\n'); };
/** IMPLEMENTED, every gate passed and VERIFY recorded with ROW, as a record of an earlier version holds it. @param {string} d @param {string} res @param {string} row */
const verified = (d, res, row) => { passAll(d); rec(d, 'VERIFY', res, [row]); };
/** @param {string} d the implementer corrects the document in a fix round */
function corrected(d) {
  const w = wopen(d); put(d, DOC, REVIEWED.replace(' (planned)', '')); wev(d, 'GREEN', 'pass'); wclose(d, w);
  must(d, ['handoff', 'LC', 'IMPLEMENTED']); passAll(d); must(d, ['handoff', 'LC', 'CODE_DONE']);
}

test('550 AC-2: drift in a plan-scope document is a blocking VERIFY finding, never information for the knowledge step; the fix round corrects the document', () => {
  const d = planDocRun();
  passAll(d);
  put(d, `${RUN}/VERIFY.md`, '# Verification: LC\n\n## Design sync\n\ndesign-sync: FAIL\n\nVerdict: FAIL\n');
  const submit = (/** @type {string} */ row, /** @type {string} */ agent) => { put(d, `${RUN}/scratch/rows`, `${row}\n`); return AS(d, 'verifier', ['submit', 'LC', '--confidence', 'high', '--findings', `${RUN}/scratch/rows`, '--agent', agent]); };
  for (const [i, text] of [`KNOWLEDGE_DRIFT: ${DRIFT}`, DRIFT].entries()) refused(submit(`info|${DOC}:3|${text}|grep`, `v${i}`), 'an info drift row on a plan-scope document', 'is in the plan scope');
  const out = accepted(submit(`blocking|${DOC}:3|${DRIFT}|grep`, 'v3'), 'the blocking row');
  assert.match(out.text, /submitted: LC verifier FAIL/);
  assert.doesNotMatch(gates(d), /KNOWLEDGE_DRIFT/);
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE with the drift open', 'VERIFY');
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  corrected(d);
  page(d);
  accepted(A(d, ['knowledge-done', 'LC']), 'knowledge-done after the fix round');
});

test('550 AC-2: a drift row an earlier version recorded as information on a plan-scope document stops knowledge-done, and next and knowledge-done name the same amend', () => {
  const d = planDocRun();
  verified(d, 'PASS', `VERIFY-1|info|${DOC}:3|KNOWLEDGE_DRIFT: ${DRIFT}|grep`);
  must(d, ['handoff', 'LC', 'CODE_DONE']);
  page(d);
  const way = `agent.sh amend LC with fix_scope ${DOC}`;
  refused(A(d, ['knowledge-done', 'LC']), 'knowledge-done with recorded drift it cannot correct', way);
  expectState(d, 'execution', 'knowledge_state', 'not_started');
  const nx = A(d, ['next', 'LC']);
  assert.ok(nx.out.includes(way) && !nx.out.includes('agent.sh knowledge-done LC'), nx.out);
  accepted(A(d, ['amend', 'LC'], { input: AMEND }), 'the named amend');
  corrected(d);
  accepted(A(d, ['knowledge-done', 'LC']), 'knowledge-done after the amend');
});

test('550 AC-2: drift found by hand in a knowledge document outside the plan scope, a name with blanks included, stops knowledge-done until the step changes that document', () => {
  const d = planDocRun();
  verified(d, 'PASS', `VERIFY-1|info|${PAGE}:3|KNOWLEDGE_DRIFT: D-1: design-sync drift: the version column is bigint|grep`);
  must(d, ['handoff', 'LC', 'CODE_DONE']);
  page(d);
  const before = gates(d);
  assert.match(A(d, ['next', 'LC']).out, /note=design-sync drift in knowledge-scope documents[^\n]*user notes\.md:3/);
  refused(A(d, ['knowledge-done', 'LC']), 'knowledge-done with the drift still there', 'is still there');
  put(d, PAGE, '# Notes\n\nThe version column is `bigint`.\n');
  accepted(A(d, ['knowledge-done', 'LC']), 'knowledge-done after the correction');
  assert.equal(gates(d), before);
  assert.doesNotMatch(must(d, ['report-facts', 'LC']).out, /Open follow-up/);
});

test('550 F1: an existing design contract outside the plan scope keeps its text after CODE_DONE; next, knowledge-done and DONE refuse a change, added lines and a new document pass', () => {
  const d = planDocRun();
  passAll(d); must(d, ['handoff', 'LC', 'CODE_DONE']); page(d);
  const was = read(d, OTHER);
  const told = [`the text of ${OTHER} was changed after CODE_DONE`, 'plan_change: yes'];
  const no = (/** @type {string[]} */ args, /** @type {string} */ what) => { const r = A(d, args); for (const t of told) refused(r, what, t); };
  for (const text of [was.replace('integer', 'bigint'), '# Conventions\n', null]) {
    if (text === null) rmSync(path.join(d, OTHER)); else put(d, OTHER, text);
    no(['knowledge-done', 'LC'], 'knowledge-done on a changed contract');
    expectState(d, 'execution', 'knowledge_state', 'not_started');
    assert.ok(A(d, ['next', 'LC']).out.includes(`put back the text of ${OTHER}`));
  }
  put(d, OTHER, `${was}\n## Note (LC)\n\nSee the wiki.\n`); put(d, 'docs/design/NEW.md', '# New\n');
  accepted(A(d, ['knowledge-done', 'LC', 'KNOWLEDGE_DONE', 'the new design page covers another topic than the users page']), 'knowledge-done with added lines and a new document');
  writeReport(d); must(d, ['publish-completion-report', 'LC', 'markdown']);
  put(d, OTHER, was.replace('integer', 'bigint'));
  no(['handoff', 'LC', 'DONE'], 'DONE on a changed contract');
  assert.ok(A(d, ['next', 'LC']).out.includes(`put back the text of ${OTHER}`));
  put(d, OTHER, was.replace(/\n/g, '\r\n'));
  accepted(A(d, ['handoff', 'LC', 'DONE']), 'DONE with the text back, checked out with CRLF');
});

test('550 F1: a contract that was already changed or untracked when the run started keeps that text', () => {
  const draft = 'docs/design/DRAFT.md';
  const d = planDocRun(undefined, (p) => { put(p, OTHER, '# Conventions\n\nMine.\n'); put(p, draft, '# Draft\n'); });
  passAll(d); must(d, ['handoff', 'LC', 'CODE_DONE']); page(d);
  for (const [f, t] of [[OTHER, '# Conventions\n\nMine.\n'], [draft, '# Draft\n']]) {
    put(d, f, t.replace('# ', '# My ')); refused(A(d, ['knowledge-done', 'LC']), `a changed ${f}`, `the text of ${f} was changed`);
    put(d, f, `${t}More.\n`);
  }
  accepted(A(d, ['knowledge-done', 'LC', 'KNOWLEDGE_DONE', 'the draft page is older than this run and covers another topic']), 'knowledge-done with lines added to both');
});

test('550 F1: drift in an unchanged contract outside the plan scope does not stop knowledge-done; the script records it as an open follow-up in the report facts', () => {
  const arch = 'docs/design/ARCHITECTURE.md';
  const d = planDocRun(undefined, (p) => { put(p, arch, '# Architecture\n\nThe table of `src/gone.js` users.\n'); commitAll(p, 'architecture'); });
  installSkill(d, 'design-sync');
  put(d, `${RUN}/design/SYNC.md`, `# Design sync: LC\n\nVerdict: PASS\n\n## Drift\n\n- ${arch}:3 -> path src/gone.js: no such file\n\n## Unverifiable\n\nNone.\n`);
  verified(d, 'PASS', `VERIFY-1|info|${OTHER}:3|KNOWLEDGE_DRIFT: D-1: design-sync drift: the version column is bigint|grep`);
  must(d, ['handoff', 'LC', 'CODE_DONE']);
  const e = copyOf(d);
  page(d);
  assert.match(A(d, ['next', 'LC']).out, /note=design drift in a contract outside the plan scope[^\n]*CONVENTIONS\.md:3/);
  assert.doesNotMatch(must(d, ['report-facts', 'LC']).out, /Open follow-up/);
  accepted(A(d, ['knowledge-done', 'LC']), 'knowledge-done with drift it may not correct');
  accepted(A(d, ['knowledge-done', 'LC']), 'knowledge-done again');
  const facts = must(d, ['report-facts', 'LC']).out.split('\n').filter((l) => l.startsWith('- Open follow-up'));
  assert.equal(facts.length, 2, facts.join('\n'));
  assert.match(facts.join('\n'), /ARCHITECTURE\.md:3 -> path src\/gone\.js[^]*CONVENTIONS\.md:3 KNOWLEDGE_DRIFT: D-1/);
  writeReport(d, '- VERIFY: VERIFY-1 info drift left as a follow-up'); must(d, ['publish-completion-report', 'LC', 'markdown']);
  assert.match(read(d, `${RUN}/COMPLETION_REPORT.md`), /Open follow-up[^\n]*CONVENTIONS\.md:3/);
  accepted(A(d, ['handoff', 'LC', 'DONE']), 'DONE');
  accepted(A(d, ['delivery-check', 'LC']), 'delivery-check with the recorded follow-up');
  // an unattended batch writes no page and asks nothing: the run goes on and the follow-up is recorded all the same
  put(e, '.agents/local/batch/SUMMARY.md', '# Night batch\n\nnonce: t-550\n\n## Order\n\n| # | task | title | class | depends_on |\n|---|------|-------|-------|------------|\n| 1 | LC | title | STANDARD | - |\n');
  put(e, '.agents/local/batch/order.tsv', 'LC\tSTANDARD\t-\n');
  must(e, ['request-approval', '-', 'batch']); say(e, 'approve batch'); must(e, ['approve', '-', 'batch']);
  accepted(A(e, ['knowledge-done', 'LC']), 'knowledge-done in an approved batch');
  expectState(e, 'execution', 'knowledge_state', 'not_applicable');
  assert.match(must(e, ['report-facts', 'LC']).out, /Open follow-up[^\n]*CONVENTIONS\.md:3/);
});

test('550 F2, F4: a drift row without the prefix is information for the knowledge step; one that names no knowledge document is refused, and an old record of it stops nothing', () => {
  const d = planDocRun();
  passAll(d);
  put(d, `${RUN}/VERIFY.md`, '# Verification: LC\n\n## Design sync\n\ndesign-sync: PASS (knowledge-scope drift: 1 handed to the knowledge step)\n\nVerdict: PASS\n');
  const submit = (/** @type {string} */ row, /** @type {string} */ agent) => { put(d, `${RUN}/scratch/rows`, `${row}\n`); return AS(d, 'verifier', ['submit', 'LC', '--confidence', 'high', '--findings', `${RUN}/scratch/rows`, '--agent', agent]); };
  refused(submit('info|src/a.js:1|KNOWLEDGE_DRIFT: D-1: design-sync drift: x is bigint|grep', 'v1'), 'a drift row at a code location', 'is no knowledge-scope document');
  accepted(submit(`info|${PAGE}:3|D-1: design-sync drift: the version column is bigint|grep`, 'v2'), 'a drift row without the prefix');
  const e = copyOf(d);
  must(d, ['handoff', 'LC', 'CODE_DONE']); page(d);
  refused(A(d, ['knowledge-done', 'LC']), 'knowledge-done with that drift', `${PAGE}:3 KNOWLEDGE_DRIFT: D-1`);
  rec(e, 'VERIFY', 'PASS', ['VERIFY-1|info|src/a.js:1|KNOWLEDGE_DRIFT: D-1: design-sync drift: x is bigint|grep']);
  must(e, ['handoff', 'LC', 'CODE_DONE']); page(e);
  accepted(A(e, ['knowledge-done', 'LC']), 'knowledge-done with an old row at a code location');
});

test('550 F3: knowledge-done refuses while any plan-scope path is not as the gates passed it, and names it', () => {
  const yaml = 'docs/product/flags.yaml';
  const d = planDocRun({ [DOC]: REVIEWED, [yaml]: 'flags: off\n' });
  passAll(d); must(d, ['handoff', 'LC', 'CODE_DONE']); page(d);
  put(d, yaml, 'flags: on\n');
  assert.ok(A(d, ['next', 'LC']).out.includes(`put back the reviewed text of ${yaml}`));
  refused(A(d, ['knowledge-done', 'LC']), 'knowledge-done on a changed YAML file', `the reviewed text of ${yaml} was changed`);
  put(d, yaml, 'flags: off\n');
  const impl = read(d, 'impl.txt'); put(d, 'impl.txt', `${impl}more\n`);
  refused(A(d, ['knowledge-done', 'LC']), 'knowledge-done on a changed code file', 'the reviewed text of impl.txt was changed');
  put(d, 'impl.txt', impl);
  accepted(A(d, ['knowledge-done', 'LC']), 'knowledge-done with everything back');
});

test('550 AC-2: drift the user waived stays in the run: knowledge-done passes; a claim design-sync shows that no waiver covers still stops it', () => {
  const d = planDocRun();
  installSkill(d, 'design-sync');
  put(d, `${RUN}/design/SYNC.md`, `# Design sync: LC\n\nVerdict: FAIL\n\n## Drift\n\n- ${DOC}:5 -> path src/missing.js: no such file\n\n## Unverifiable\n\nNone.\n`);
  const e = copyOf(d);
  verified(d, 'FAIL', `VERIFY-1|blocking|${DOC}:5|D-1: design-sync drift: path src/missing.js not found|design-sync exit=1`);
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE before the waiver', 'VERIFY');
  must(d, ['request-approval', 'LC', 'waive:VERIFY-1']); say(d, 'approve VERIFY-1'); must(d, ['approve-pending', 'LC']);
  accepted(A(d, ['waive', 'LC', 'VERIFY-1', '--reason', 'the file is delivered by the next task of this epic']), 'waive');
  must(d, ['handoff', 'LC', 'CODE_DONE']);
  page(d);
  accepted(A(d, ['knowledge-done', 'LC']), 'knowledge-done with waived drift');
  // the same tree, VERIFY passed without the row: nobody accepted the drift
  passAll(e); must(e, ['handoff', 'LC', 'CODE_DONE']); page(e);
  refused(A(e, ['knowledge-done', 'LC']), 'knowledge-done with drift nobody accepted', 'agent.sh amend LC with fix_scope');
});

test('550 AC-1: a reviewed text changed after CODE_DONE stops next and knowledge-done with the way back; lines added at the end stay', () => {
  const d = planDocRun();
  passAll(d); must(d, ['handoff', 'LC', 'CODE_DONE']); page(d);
  const before = gates(d);
  put(d, DOC, REVIEWED.replace(' (planned)', ''));
  assert.match(gates(d), /stale/, 'a changed contract document keeps no gate');
  const nx = A(d, ['next', 'LC']).out;
  assert.ok(nx.includes(`put back the reviewed text of ${DOC}`), nx);
  refused(A(d, ['knowledge-done', 'LC']), 'knowledge-done on changed reviewed text', 'was changed after CODE_DONE');
  put(d, DOC, REVIEWED); appendFileSync(path.join(d, DOC), '\n## Note (LC)\n\nThe table is built.\n');
  assert.equal(gates(d), before);
  accepted(A(d, ['knowledge-done', 'LC']), 'knowledge-done after the text is back');
  writeReport(d); must(d, ['publish-completion-report', 'LC', 'markdown']);
  accepted(A(d, ['handoff', 'LC', 'DONE']), 'DONE');
});

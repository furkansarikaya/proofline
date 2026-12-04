// @ts-check
// Issue 420: the batch pre-flight questions are asked in writing only (AC-1, AC-2) and a batch approval request is closed when the user rejects it (AC-5) or a new plan replaces it (AC-6).
// Fixtures from proofline-site (proofline 0.0.240): batch a68d1e3b9eb1 planned GH-62 and GH-51; the user typed "Q1 c, Q2 c", which recorded the standing preference tdd-exempt-docs (Q1) and
// option c of Q2. The task texts are not in the issue: each task here names the document paths that raise an `exempt` question (assumption: Q2 was the exempt question of GH-51, so its c
// finds the preference already in force). approvals/020-request-batch.yaml got the reply "reject" and stayed open; 021 was replaced by a new plan and stayed open too.
import assert from 'node:assert/strict';
import { cpSync } from 'node:fs';
import { tempDir } from '../lib/tempdir.mjs';
import { test } from 'node:test';
import { approvalPendingPairs } from '../../control-plane/agents/scripts/core/approvals.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { cleanEnv } from '../hook/harness.mjs';
import { A, AB, batchApprove, binstall, bnew, fakes, gOk, lines, put, readIf, readdirSync, say, summaryOf } from './batch-lib.mjs';

const body = (/** @type {string} */ ctx) => `## Goal\n\nIt works.\n\n## Context\n\n${ctx}\n\n## Acceptance criteria\n\n- AC-1: the page lists three rows\n\n## Out of scope\n\n- Other.\n\n## Constraints\n\n- POSIX sh.\n\n## Risks\n\n- None.\n\n## Suggested class\n\nSTANDARD\n`;
const task = (/** @type {string} */ dir, /** @type {string} */ id, /** @type {string} */ ctx) => put(`${dir}/.agents/tasks/${id}.md`, `# Task: ${id} — page\n\n${body(ctx)}`);
const lint = (/** @type {string} */ dir) => lines(`${dir}/.agents/local/batch/lint.tsv`).map((l) => l.split('\t'));
// a fixed epoch far after any summary (no clock read): the history name is <epoch>-<8 hex>.txt
const hist = (/** @type {string} */ dir, /** @type {number} */ k, /** @type {string} */ text) => put(`${dir}/.agents/local/prompts/history/${4000000000 + k}-${(0xabc00000 + k).toString(16)}.txt`, text);
const ad = (/** @type {string} */ dir) => `${dir}/.agents/local/approvals`;
const names = (/** @type {string} */ dir, /** @type {RegExp} */ re) => { try { return readdirSync(ad(dir)).filter((n) => re.test(n)).sort(); } catch { return []; } };
/** The open requests the approval questions list (approvalPendingPairs, the source of "several open requests: ..."), in process. @param {string} dir */
function pending(dir) {
  const ctx = new Context({ env: cleanEnv({}), cwd: dir, stdout: { write: () => true }, stderr: { write: () => true }, scriptPath: `${dir}/.agents/scripts/agent.sh` }, `${dir}/.agents/scripts/agent.sh`);
  return [...new Set(approvalPendingPairs(ctx, '-').map(([t, k]) => `${t} ${k}`))];
}
/** A run of the project (not the batch) that waits for the user's scope approval. @param {string} dir */
const otherRun = (dir) => { put(`${dir}/.agents/runs/GH-77/RUN.yaml`, 'task:\n  id: GH-77\nexecution:\n  state: PLANNED\n'); put(`${dir}/.agents/runs/GH-77/approvals/001-request-scope.yaml`, 'kind: "scope"\nbound: "x"\nrequested_at: 1000\n'); };
const batchLog = (/** @type {string} */ dir) => readIf(`${dir}/.agents/local/approve.log`).split('\n').filter((l) => / kinds=batch /.test(l));
/** Two tasks of one batch. @param {string} [a] @param {string} [b] */
function planned(a = 'GH-62', b = 'GH-51') {
  const F = fakes(); const dir = bnew();
  task(dir, 'GH-62', 'Writes `docs/guide.md` and `docs/adr/0002-x.md`.');
  task(dir, 'GH-51', 'Writes `docs/limits.md`.');
  task(dir, 'GH-70', 'Writes `docs/other.md`.');
  gOk(dir, ['add', '-A']); binstall(dir, { remote: false });
  const r = AB(F, dir, ['batch-plan', a, b]);
  assert.equal(r.status, 0, r.text);
  return { F, dir, out: r.out };
}

test('AC-1, AC-2: batch-plan prints the questions as numbered text with lettered options, no ask= block and no "typed answer only"; "Q1 c, Q2 c" records as before', () => {
  const { F, dir, out } = planned();
  assert.doesNotMatch(out, /^(ask=|ask-codex=|ask-use:)/m, 'an option-tool block is printed');
  assert.doesNotMatch(out, /AskUserQuestion|request_user_input|option UI/);
  assert.doesNotMatch(`${out}\n${summaryOf(dir)}\n${readIf(`${dir}/.agents/local/batch/lint.tsv`)}`, /typed answer only/);
  const q = lint(dir);
  assert.deepEqual(q.map((r) => `${r[0]} ${r[2]}`), ['Q1 exempt', 'Q2 exempt'], summaryOf(dir));
  // the summary shows each question numbered, with its options lettered a) b) c)
  for (const r of q) assert.match(summaryOf(dir), new RegExp(`${r[0]} \\[${r[1]}, exempt\\][^\\n]*\\n(?:    [^\\n]*\\n)*?    a\\) [^\\n]*\\n    b\\) [^\\n]*\\n    c\\) as a, and keep it as my standing preference[^\\n]*undone with: revoke tdd-exempt-docs\\n`));
  batchApprove(dir);
  hist(dir, 1, 'Q1 c, Q2 c');
  const r = AB(F, dir, ['batch-answer']);
  assert.equal(r.status, 0, r.text);
  assert.match(r.out, /^batch: Q1: your standing preference tdd-exempt-docs is recorded/m);
  const b = readIf(`${dir}/.agents/local/batch/answers.tsv`).split('\n')[0].split('\t')[0];
  assert.match(b, /^[0-9a-f]{12}$/);
  assert.equal(readIf(`${dir}/.agents/local/batch/answers.tsv`), `${q.map((x) => `${b}\t${x[1]}\t${x[0]}\texempt\tc\t-\t4000000001-abc00001.txt\n`).join('')}`, 'the rows are the ones batch/answers.tsv holds today');
  assert.match(readIf(`${dir}/.agents/local/standing/STANDING.tsv`), /^preference\ttdd-exempt-docs\tproject\t[0-9a-f]{64}\t4000000001-abc00001\.txt#[0-9a-f]{64}\t[^\t]+\tuser\tbatch:[0-9a-f]{12}:Q1\tq1\n$/);
});

test('AC-5: the user\'s "reject" closes the open batch request with a record naming the reply; it is no longer listed or tried, and it is never approved afterwards', () => {
  const { dir } = planned();
  const [req] = names(dir, /^[0-9]{3}-request-batch\.yaml$/);
  assert.ok(req);
  assert.deepEqual(pending(dir), ['- batch']);
  // before the fix: a reply that approves nothing writes `kinds=batch rc=1` and the request stays listed (the 11 lines of proofline-site's approve.log)
  say(dir, 'please continue');
  A(dir, ['approve-pending']);
  assert.equal(batchLog(dir).filter((l) => / rc=1 /.test(l)).length, 1);
  say(dir, 'reject');
  const r = A(dir, ['approve-pending']);
  assert.equal(r.status, 0, r.text);
  assert.match(r.out, new RegExp(`^closed: ${req} \\(batch [0-9a-f]{12}\\) rejected by the user's reply`, 'm'));
  const [rec] = names(dir, /^[0-9]{3}-closed-batch\.yaml$/);
  assert.ok(rec, 'no closing record');
  const text = readIf(`${ad(dir)}/${rec}`);
  assert.match(text, new RegExp(`^request: "${req}"$`, 'm'));
  assert.match(text, /^closed: "rejected"$/m);
  assert.match(text, /^closed_by: "user"$/m);
  assert.match(text, /^capture_id: "s1:[0-9]+:[0-9a-f]{64}"$/m);
  assert.match(text, /^reply: \|\n {2}> reject\n/m);
  assert.doesNotMatch(text, /^(answered_by|consumed|source: "batch")/m, 'a closing record carries no approval field');
  assert.deepEqual(pending(dir), [], 'the next approval question still lists the batch');
  const before = batchLog(dir).length;
  for (const m of ['hello', 'approve batch', 'continue please']) { say(dir, m); A(dir, ['approve-pending']); }
  assert.equal(batchLog(dir).length, before, 'a later message still tried the rejected request');
  assert.ok(!batchLog(dir).some((l, i) => i >= before - 1 && / rc=1 /.test(l)), 'kinds=batch rc=1 after the rejection');
  assert.match(batchLog(dir)[before - 1], / kinds=batch rc=0 output: closed: /);
  // the lead cannot approve the closed request either, even with the user's "approve batch"
  say(dir, 'approve batch');
  const ap = A(dir, ['approve', '-', 'batch']);
  assert.notEqual(ap.status, 0);
  assert.match(ap.text, /is closed \(rejected, [0-9]{3}-closed-batch\.yaml\); request again/);
  assert.equal(names(dir, /^[0-9]{3}-batch\.yaml$/).length, 0, 'an approval was recorded');
  assert.match(AB(fakes(), dir, ['batch-next']).out, /NOT approved/);
});

test('AC-5 boundary: only the user\'s own, newer, intact reply that says exactly "reject" for the batch closes it; nothing else does', () => {
  /** @type {Array<[string, (dir: string) => void, boolean]>} name, the reply, closes */
  const table = [
    ['"reject" alone', (d) => { say(d, 'reject'); }, true],
    ['"Reject." with case and a full stop', (d) => { say(d, 'Reject.'); }, true],
    ['"reject batch"', (d) => { say(d, 'reject batch'); }, true],
    ['"reject batch" as one segment beside other words', (d) => { say(d, 'approve commands, reject batch'); }, true],
    ['"reject" while another request is open (ambiguous)', (d) => { put(`${d}/.agents/local/commands/PROPOSAL.tsv`, 'test\tnpm test\n'); A(d, ['request-approval', '-', 'commands']); say(d, 'reject'); }, false],
    // review of A425: a bare "reject" may be meant for another run's open request, so then only "reject batch" closes the batch
    ['"reject" while another run of the project has an open request', (d) => { otherRun(d); say(d, 'reject'); }, false],
    ['"reject batch" while another run of the project has an open request', (d) => { otherRun(d); say(d, 'reject batch'); }, true],
    ['a question', (d) => { say(d, 'reject?'); }, false],
    ['a hedge', (d) => { say(d, 'maybe reject'); }, false],
    ['a negation', (d) => { say(d, 'do not reject batch'); }, false],
    ['another word', (d) => { say(d, 'reject it'); }, false],
    ['a reply older than the request', (d) => { say(d, 'reject', { time: 1000 }); }, false],
    ['a capture whose text was changed after the hook stored it', (d) => {
      const r = say(d, 'continue');
      put(r.capture, readIf(r.capture).replace('"text":"continue"', '"text":"reject"'));
    }, false],
    ['the lead\'s own text (no capture of the user)', () => {}, false],
  ];
  const tpl = planned().dir;   // one plan; each row works on its own copy (in a folder removed at exit)
  const rows = tempDir('bqw-');
  let k = 0;
  for (const [name, reply, closes] of table) {
    const dir = `${rows}/row${++k}`;
    cpSync(tpl, dir, { recursive: true });
    reply(dir);
    A(dir, ['approve-pending']);
    assert.equal(names(dir, /^[0-9]{3}-closed-batch\.yaml$/).length, closes ? 1 : 0, name);
    assert.equal(pending(dir).includes('- batch'), !closes, name);
    assert.equal(names(dir, /^[0-9]{3}-batch\.yaml$/).length, 0, `${name}: a rejection approved`);
  }
  // the lead typing at a terminal is no capture: `approve-pending` with no capture of the user closes nothing (the table's last row); a planted history copy is no capture either
  const dir = `${rows}/planted`;
  cpSync(tpl, dir, { recursive: true });
  hist(dir, 9, 'reject');
  A(dir, ['approve-pending']);
  assert.deepEqual(pending(dir), ['- batch']);
});

test('AC-6: a new batch request supersedes an unanswered earlier one (closed with the new batch id); an approved request is never closed', () => {
  const { F, dir } = planned();
  const [first] = names(dir, /^[0-9]{3}-request-batch\.yaml$/);
  const r = AB(F, dir, ['batch-plan', '--replace', 'GH-70']);
  assert.equal(r.status, 0, r.text);
  const id = /^batch id: ([0-9a-f]{12})$/m.exec(r.out)?.[1];
  assert.ok(id);
  const [rec] = names(dir, /^[0-9]{3}-closed-batch\.yaml$/);
  assert.ok(rec, 'the earlier request was not closed');
  const text = readIf(`${ad(dir)}/${rec}`);
  assert.match(text, new RegExp(`^request: "${first}"$`, 'm'));
  assert.match(text, /^closed: "superseded"$/m);
  assert.match(text, new RegExp(`^superseded_by: "${id}"$`, 'm'));
  const reqs = names(dir, /^[0-9]{3}-request-batch\.yaml$/);
  assert.equal(reqs.length, 2);
  assert.ok(rec < reqs[1] && rec > reqs[0], 'the record must sit between the two requests');
  assert.deepEqual(pending(dir), ['- batch'], 'only the new request is open');
  assert.match(readIf(`${ad(dir)}/${reqs[1]}`), new RegExp(`^bound: "${id}`, 'm'));
  // the new request is approved by "approve batch" as before
  batchApprove(dir);
  assert.equal(names(dir, /^[0-9]{3}-batch\.yaml$/).length, 1);
  // an approved request is not open: a new plan closes nothing of it
  const again = AB(F, dir, ['batch-plan', '--replace', 'GH-62']);
  assert.equal(again.status, 0, again.text);
  assert.equal(names(dir, /^[0-9]{3}-closed-batch\.yaml$/).length, 1, 'the approved request was closed');
});

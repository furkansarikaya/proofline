// @ts-check
// Issue 402 finding 5 and AC-5 (A410): a combined reply of the user is recorded segment by segment while several runs wait, a segment that matches no request is named with the
// reason and the run names to type, the question and `next-user` name the run when several wait, an answer the user types is recorded as the user's (also in the first line of a
// long message, and for a run of a worktree named with its id), and the friction report counts answers and fix rounds from the ledger.
// Shapes of the records of proofline-site: GH-46 waited for two waivers of REVIEW_TESTS, GH-47 for a scope approval; one message "approve review_tests-1, approve review_tests-2,
// approve scope" recorded 2 of 3, "approve scope GH-47, GH-46: b" recorded none, and every answer was `answered_by: lead`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { A, AB, bnew, binstall, fakes, mktask, path, put, real, repo, wtp } from './batch-lib.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { approvalMultiScan } from '../../control-plane/agents/scripts/core/approve.mjs';
import { findAnswer } from '../../control-plane/agents/scripts/core/answerforms.mjs';
import { recordsAge } from '../enforcement/enforcement-a-lib.mjs';

const PLAN_X = '---\nscope:\n  - path: x.txt\n    criteria: [AC-1]\n---\n# Plan\n';
const DESIGN = '# Design\n\n## Pattern justifications\n\n- p-1: the first reason\n- p-2: the second reason\n';

/** The prompt hook of the main tree, as the runtime runs it. @param {string} main @param {string} prompt */
function hook(main, prompt) {
  const ev = JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: main, prompt });
  const r = spawnSync('node', [path.join(repo, 'adapters/claude/hooks/proofline-hook.mjs'), 'prompt', 'claude'], {
    input: ev, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C', CLAUDE_PROJECT_DIR: main, PROOFLINE_NO_TTY: '1', PROOFLINE_HOOK_APPROVE_BUDGET: '120', PROOFLINE_HOOK_LOCK_WAIT: '60',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'f', GIT_AUTHOR_EMAIL: 'f@example.invalid', GIT_COMMITTER_NAME: 'f', GIT_COMMITTER_EMAIL: 'f@example.invalid' },
  });
  return r.stdout + r.stderr;
}
const older = (/** @type {string[]} */ ...dirs) => { for (const d of dirs) recordsAge(d, 2); };
/** @param {string} w @param {string} r @param {string} slug */
const approved = (w, r, slug) => { try { return readdirSync(`${w}/.agents/runs/${r}/approvals`).some((n) => n === `${n.slice(0, 3)}-${slug}.yaml` && /^[0-9]{3}-/.test(n)); } catch { return false; } };

/** Runs in worktrees, each with the requests given (`rationale:p-1` needs the DESIGN.md line, written in that worktree). @param {Record<string, string[]>} runs */
function waiting(runs) {
  const F = fakes(); const dir = bnew();
  for (const id of Object.keys(runs)) mktask(dir, id, 'COMPLEX');
  binstall(dir, { remote: false });
  /** @type {Record<string, string>} */ const wt = {};
  for (const [r, kinds] of Object.entries(runs)) {
    const w = AB(F, dir, ['worktree-add', r]).out.trim();
    assert.equal(A(w, ['start', r, '--task-file', `.agents/tasks/${r}.md`]).status, 0, `start ${r}`);
    put(`${w}/.agents/runs/${r}/PLAN.md`, PLAN_X);
    put(`${w}/DESIGN.md`, DESIGN);
    for (const k of kinds) { const q = A(w, ['request-approval', r, k]); assert.equal(q.status, 0, `${r} ${k}: ${q.out}${q.err}`); }
    wt[r] = wtp(dir, r);
  }
  return { dir, main: real(dir), wt };
}

test('GH-46/GH-47 shape: one reply with three segments for two runs records all three', () => {
  const { main, wt } = waiting({ 'W-46': ['rationale:p-1', 'rationale:p-2'], 'W-47': ['scope'] });
  older(...Object.values(wt), main);
  const out = hook(main, 'approve rationale p-1, approve rationale p-2, approve scope W-47');
  assert.ok(approved(wt['W-46'], 'W-46', 'rationale-p-1') && approved(wt['W-46'], 'W-46', 'rationale-p-2'), `the two segments without a run name were not recorded for W-46: ${out}`);
  assert.ok(approved(wt['W-47'], 'W-47', 'scope'), `approve scope W-47 was not recorded: ${out}`);
  assert.doesNotMatch(out, /not recorded/, 'a recorded segment was reported as not recorded');
});

test('a segment for another run beside an approval: "approve scope W-47, W-46: b" records the scope of W-47', () => {
  const { main, wt } = waiting({ 'W-46': ['rationale:p-1'], 'W-47': ['scope'] });
  older(...Object.values(wt), main);
  const out = hook(main, 'approve scope W-47, W-46: b');
  assert.ok(approved(wt['W-47'], 'W-47', 'scope'), `nothing was recorded: ${out}`);
  assert.ok(!approved(wt['W-46'], 'W-46', 'rationale-p-1'), 'the answer segment approved the rationale of W-46');
});

test('ambiguity is refused, not guessed: a plain kind with several runs waiting is named with the run names to type, and the rest of the reply still records', () => {
  const { main, wt } = waiting({ 'W-46': ['scope', 'rationale:p-1'], 'W-47': ['scope'] });
  older(...Object.values(wt), main);
  let out = hook(main, 'approve scope');
  assert.ok(!approved(wt['W-46'], 'W-46', 'scope') && !approved(wt['W-47'], 'W-47', 'scope'), `a plain approve scope approved a run: ${out}`);
  assert.match(out, /say which run you approve, for example \\"approve scope W-46\\" or \\"approve scope W-47\\"/, out);
  older(...Object.values(wt), main);
  out = hook(main, 'approve scope; approve rationale p-1');
  assert.ok(approved(wt['W-46'], 'W-46', 'rationale-p-1'), `the unambiguous segment was not recorded: ${out}`);
  assert.ok(!approved(wt['W-46'], 'W-46', 'scope') && !approved(wt['W-47'], 'W-47', 'scope'), 'the ambiguous segment approved');
  assert.match(out, /approve scope: several runs wait/, `the refused segment is not named with its reason: ${out}`);
});

test('the question names the run when another run waits, and not when it waits alone', () => {
  const { wt } = waiting({ 'W-46': ['scope'], 'W-47': [] });
  const q = A(wt['W-47'], ['request-approval', 'W-47', 'scope']);
  assert.match(q.out, /for example "approve scope W-47"/, q.out);
  assert.match(q.out, /several runs wait for an approval \(W-46 W-47\)/, q.out);
  const { wt: one } = waiting({ 'W-50': [] });
  const r = A(one['W-50'], ['request-approval', 'W-50', 'scope']);
  assert.match(r.out, /for example "approve scope"/);
  assert.doesNotMatch(r.out, /several runs wait/);
});

// ---- the approval-matching boundary, in process: each row is a reply and the kinds it may approve in run R while the other run waits ---------------------------------------------
const CAPTURE = { session: 's1', time: 1700000001, sha256: 'ab'.repeat(32) };
/** Two real runs written as the control plane writes them; R waits for scope and waive:REVIEW_TESTS-1, O for scope and waive:QA-1 (or what is given). */
function scanProject(oKinds = ['scope', 'waive:QA-1'], forged = false) {
  const d = real(bnew());
  const ctx = new Context({ env: { ...process.env }, cwd: d, stdout: { write() {} }, stderr: { write() {} }, promptCapture: CAPTURE }, `${d}/.agents/scripts/agent.sh`);
  /** @param {string} id @param {string[]} kinds */
  const run = (id, kinds, record = true) => {
    const ad = `${d}/.agents/runs/${id}/approvals`;
    mkdirSync(ad, { recursive: true });
    if (record) writeFileSync(`${d}/.agents/runs/${id}/RUN.yaml`, `task:\n  id: ${id}\nexecution:\n  state: IMPLEMENTING\n`);
    kinds.forEach((k, i) => writeFileSync(`${ad}/00${i + 1}-request-${k.replace(/:/g, '-')}.yaml`, `kind: "${k}"\nbound: "x"\nrequested_at: 1000\n`));
  };
  run('R-1', ['scope', 'waive:REVIEW_TESTS-1']);
  run('O-2', oKinds, !forged);
  /** The S rows of a reply: status per segment. @param {string} msg */
  const scan = (msg) => approvalMultiScan(ctx, Buffer.from(msg, 'utf8').toString('latin1'), 'R-1', 'h').split('\n').filter((l) => l.startsWith('S\t')).map((l) => { const f = l.split('\t'); return `${f[1]}${f[1] === 'ok' ? `:${f[2]}` : ''}`; });
  return { scan, run };
}

test('the segment boundary: a named run, a unique named kind and a plain kind are told apart; a forged run folder names nothing', () => {
  const { scan, run } = scanProject();
  /** @type {Array<[string, string[]]>} */
  const rows = [
    ['approve scope R-1, approve review_tests-1', ['ok:R-1|scope', 'ok:R-1|waive:REVIEW_TESTS-1']],
    ['approve review_tests-1, approve scope', ['ok:R-1|waive:REVIEW_TESTS-1', 'run']],          // a plain kind never records unnamed while another run waits
    ['approve scope O-2, approve review_tests-1', ['other', 'ok:R-1|waive:REVIEW_TESTS-1']],    // the segment for O-2 is not judged here
    ['approve qa-1, approve review_tests-1', ['other', 'ok:R-1|waive:REVIEW_TESTS-1']],         // QA-1 waits only in O-2
    ['O-2: b, approve review_tests-1', ['other', 'ok:R-1|waive:REVIEW_TESTS-1']],               // an answer for another run
    ['approve scope R-1 O-2, approve review_tests-1', ['ok:R-1|scope', 'ok:R-1|waive:REVIEW_TESTS-1']],
    ['approve scope X-9, approve review_tests-1', ['no', 'ok:R-1|waive:REVIEW_TESTS-1']],       // not a run: an unknown word
    ['approve review_tests-1, approve scope R-1?', ['ok:R-1|waive:REVIEW_TESTS-1', 'no']],
  ];
  for (const [msg, want] of rows) assert.deepEqual(scan(msg), want, msg);
  // the same finding id open in the other run too: the unnamed segment is ambiguous and refused; named with the run it records
  const two = scanProject(['waive:REVIEW_TESTS-1']);
  assert.deepEqual(two.scan('approve review_tests-1, approve scope R-1'), ['run', 'ok:R-1|scope']);
  assert.deepEqual(two.scan('approve review_tests-1 R-1, approve scope R-1'), ['ok:R-1|waive:REVIEW_TESTS-1', 'ok:R-1|scope']);
  // a folder without the control plane's RUN.yaml is no other run: the plain kind records as with one run waiting
  const solo = scanProject(['scope'], true);
  assert.deepEqual(solo.scan('approve review_tests-1, approve scope'), ['ok:R-1|waive:REVIEW_TESTS-1', 'ok:R-1|scope']);
  solo.run('Z-3', []);
  assert.deepEqual(solo.scan('approve review_tests-1, approve scope'), ['ok:R-1|waive:REVIEW_TESTS-1', 'ok:R-1|scope'], 'a run with no open request made the reply ambiguous');
});

test('GH-44/GH-45 shape: the friction report counts the user\'s answers and the fix_round handoffs of the ledger, not the run record', () => {
  const d = real(bnew());
  const led = ['seq=1 event=start role=lead from=- to=PLANNED detail=-', 'seq=2 event=handoff:IMPLEMENTING role=lead from=PLANNED to=IMPLEMENTING detail=-'];
  for (let i = 1; i <= 3; i++) led.push(`seq=${2 * i + 1} event=handoff:IMPLEMENTING role=lead from=IMPLEMENTED to=IMPLEMENTING detail=fix_round=${i}`, `seq=${2 * i + 2} event=answer role=lead from=- to=- detail=00${i}.md answered_by=user source=1-x.txt`);
  put(`${d}/.agents/runs/GH-44/LEDGER.log`, `${led.join('\n')}\n`);
  put(`${d}/.agents/runs/GH-45/LEDGER.log`, 'seq=1 event=start role=lead from=- to=PLANNED detail=-\n');
  const rec = (/** @type {string} */ id, /** @type {number} */ fr) => `{"schema":"proofline.metrics/1","kind":"run","time":"2000-01-01T00:00:00Z","task":"${id}","role":"lead","focus":null,"gate":null,"runtime":"claude","model":null,"duration_s":10,"tokens_in":null,"tokens_out":null,"tokens_total":null,"turns":null,"retries":null,"delegations":1,"fix_rounds":${fr},"result":"done"}`;
  put(`${d}/.agents/local/metrics/records.jsonl`, `${rec('GH-44', 0)}\n${rec('GH-45', 1)}\n`);
  assert.equal(A(d, ['friction', 'report', 'GH-44']).status, 0);
  const r44 = readFileSync(`${d}/.agents/local/friction/GH-44.md`, 'utf8');
  assert.match(r44, /answered by the user: 3, by an assumption: 0/);
  assert.match(r44, /- fix rounds used: 3\n/);
  assert.equal(A(d, ['friction', 'report', 'GH-45']).status, 0);
  assert.match(readFileSync(`${d}/.agents/local/friction/GH-45.md`, 'utf8'), /- fix rounds used: 0\n/);
});

// ---- answers typed by the user are the user's (all 8 answers of the four tasks were answered_by: lead) -----------------------------------------------------------------------
const CAPQ = '1. test review cap reached: REVIEW_TESTS still fails after 4 minutes. What now?\n   options: (a) continue with a larger cap (amend PLAN ## Test review budget minutes, one scope approval); (b) accept the residual survivors in writing, naming each mutant; (c) stop the run\n   recommended: none (the user decides)\n';
const LEADQ = '1. The copy button text conflicts with AC-12. Which text?\n   options: a) "Copy" | b) "Copy link"\n   recommended: Copy\n';
/** The lead asks in the session `s1` (asked long enough ago for the next message to be newer). @param {string} w @param {string} run @param {string} q */
function ask(w, run, q) {
  const r = A(w, ['ask', run], { input: q, env: { CLAUDE_CODE_SESSION_ID: 's1' } });
  assert.equal(r.status, 0, r.text);
  const dir = `${w}/.agents/runs/${run}/questions`;
  for (const n of readdirSync(dir)) writeFileSync(`${dir}/${n}`, readFileSync(`${dir}/${n}`, 'utf8').replace(/^asked_at: \d+$/m, 'asked_at: 1000'));
}
/** @param {string} w @param {string} run */
const answerOf = (w, run, n = '001') => { try { return readFileSync(`${w}/.agents/runs/${run}/questions/${n}.answer.md`, 'utf8'); } catch { return ''; } };

test('GH-44 shape: the answer to the lead\'s question and to the control plane\'s cap question, typed by the user, is answered_by user', () => {
  const { main, wt } = waiting({ 'W-44': [] });
  ask(wt['W-44'], 'W-44', LEADQ);
  older(main);
  let out = hook(main, 'b');
  assert.match(answerOf(wt['W-44'], 'W-44'), /^answered_by: user$/m, `the user's typed answer was not recorded as the user's: ${out}`);
  assert.match(answerOf(wt['W-44'], 'W-44'), /^answer: Copy link$/m);
  ask(wt['W-44'], 'W-44', CAPQ);
  older(main);
  out = hook(main, 'a');
  assert.match(answerOf(wt['W-44'], 'W-44', '002'), /^answered_by: user$/m, `the cap question's answer was not recorded: ${out}`);
  assert.match(answerOf(wt['W-44'], 'W-44', '002'), /^answer: continue with a larger cap/m);
  assert.match(readFileSync(`${wt['W-44']}/.agents/runs/W-44/LEDGER.log`, 'utf8'), /event=answer .*002\.md answered_by=user/);
});

/** One run asks LEADQ, the user sends MSG; the answer record ('' when none). @param {string} msg */
const firstLine = (msg) => { const { main, wt } = waiting({ 'W-44': [] }); ask(wt['W-44'], 'W-44', LEADQ); older(main); hook(main, msg); return answerOf(wt['W-44'], 'W-44'); };

test('the answer in the first line or first sentence of a long message is recorded', () => {
  assert.match(firstLine('b\nand please also check the footer, it looks grey to me'), /^answer: Copy link$/m);
  assert.match(firstLine('Copy link. The header text was discussed as well; keep the rest of the page as it is for now, please.'), /^answer: Copy link$/m);
});

// the security review of A410: the rest of a message whose first line or sentence is an answer must not retract or hedge it (Core invariant 3: the user's decision, never a guess)
const GOQ = '1. Go on?\n   options: a) "continue" | b) "stop"\n';
test('findAnswer table: a hedged, questioning or retracting rest, a lone letter or another option in the rest, and a bare letter as a first sentence record nothing', () => {
  const d = real(bnew());
  mkdirSync(`${d}/.agents/runs/R-1`, { recursive: true });
  writeFileSync(`${d}/.agents/runs/R-1/RUN.yaml`, 'task:\n  id: R-1\n');
  const ctx = new Context({ env: { ...process.env }, cwd: d, stdout: { write() {} }, stderr: { write() {} } }, `${d}/.agents/scripts/agent.sh`);
  const b = (/** @type {string} */ s) => Buffer.from(s, 'utf8').toString('latin1');
  /** @param {string} q @param {string} msg */
  const find = (q, msg) => { const r = findAnswer(ctx, 'R-1', b(msg), b(q).split('\n'), 1); return r === null ? null : Buffer.from(r.answer, 'latin1').toString('utf8'); };
  for (const [q, msg] of [
    [GOQ, 'continue\nno wait, do not continue yet'],
    [GOQ, 'b\nactually never mind, let me think'],
    [GOQ, 'continue\nbut only if the security review passes'],
    [GOQ, 'A\nwait, I am not sure; explain the tradeoffs first please'],
    [GOQ, 'B. Smith said the build is broken and I have not decided anything yet, so hold everything for today.'],
    [LEADQ, 'Copy link\nactually no, just Copy'],
    [LEADQ, 'Copy link\njust Copy'],
    [GOQ, 'b. wait, what does option a cost?'],
    [GOQ, 'b\na'],
    [GOQ, 'continue\nthen a) later'],
  ]) assert.equal(find(q, msg), null, msg);
  // the positives
  assert.equal(find(GOQ, 'b'), 'stop');
  assert.equal(find(GOQ, 'b\nthe deadline moved to next week'), 'stop');
  assert.equal(find(GOQ, 'b)\nthe deadline moved to next week'), 'stop');
  assert.equal(find(GOQ, 'R-1: b'), 'stop');
  assert.equal(find(GOQ, 'continue\nthe tests are green on my machine and the page looks right'), 'continue');
  assert.equal(find(GOQ, 'continue. The tests are green on my machine and the page looks right to me, thanks.'), 'continue');
});

test('a first line that is no answer, a rest that names the other option, or a question records nothing', () => {
  const one = firstLine;
  assert.equal(one('I am not sure yet\nb'), '', 'an answer after a first line of chat was recorded');
  assert.equal(one('Copy\nor maybe Copy link'), '', 'a rest that names the other option was recorded');
  assert.equal(one('Copy? or Copy link'), '', 'a question was recorded as an answer');
});

test('several runs ask: "approve scope W-47, W-46: b" records the scope of W-47 and the answer of W-46; an answer that names no run records nothing', () => {
  const { main, wt } = waiting({ 'W-46': [], 'W-47': ['scope'] });
  ask(wt['W-46'], 'W-46', LEADQ);
  older(...Object.values(wt), main);
  const out = hook(main, 'approve scope W-47, W-46: b');
  assert.ok(approved(wt['W-47'], 'W-47', 'scope'), `the scope of W-47 was not recorded: ${out}`);
  assert.match(answerOf(wt['W-46'], 'W-46'), /^answered_by: user$/m, `the answer for W-46 was not recorded: ${out}`);
  assert.match(answerOf(wt['W-46'], 'W-46'), /^answer: Copy link$/m);
  // two runs ask: the plain answer is ambiguous and recorded for neither; named, it is recorded for that run only
  const two = waiting({ 'W-46': [], 'W-47': [] });
  ask(two.wt['W-46'], 'W-46', LEADQ); ask(two.wt['W-47'], 'W-47', LEADQ);
  older(two.main);
  hook(two.main, 'b');
  assert.equal(answerOf(two.wt['W-46'], 'W-46') + answerOf(two.wt['W-47'], 'W-47'), '', 'a plain answer was recorded while two runs ask');
  older(two.main);
  hook(two.main, 'W-47: a');
  assert.match(answerOf(two.wt['W-47'], 'W-47'), /^answer: Copy$/m);
  assert.equal(answerOf(two.wt['W-46'], 'W-46'), '', 'the answer named W-47 and answered W-46');
});

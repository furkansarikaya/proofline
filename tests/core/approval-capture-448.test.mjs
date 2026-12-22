// @ts-check
// Issue 448: the approval capture of the prompt hook. AC-1: a busy lock is tried again within the hook's budget and, when it stays busy, the user is told in one line to send the
// approval again (never silent). AC-2: a request that a record made unanswerable (the run is terminal, the finding waived, or a newer record of its gate no longer holds it) is closed
// once, naming that record, and is never tried or listed again; a request a later fix round needs again is not closed. AC-3: the exact text of one option of an open question is the
// user's answer (answered_by=user) for a question asked in this session (a question without an asking session stays the lead's); anything ambiguous records nothing and says so. AC-4: approval lines plus "waive <ID>: <reason>"
// lines record each approval and each reason once, as if sent separately; any other text makes the whole message ambiguous, and a reason is never read as an approval.
// The approval boundary: every way to forge or double-record an approval through these paths is a row of a table here.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { A, accepted, buildState, cached, cleanEnv, codeKey, copyOf, gateStatus, must, rec, refused, say, scaffold, useCoreRun, wclose, wev, wopen } from '../lib/harness.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { exactOption, optionTexts } from '../../control-plane/agents/scripts/core/answerforms.mjs';
import { approvalScanReport } from '../../control-plane/agents/scripts/core/approve.mjs';
import { namesRequest } from '../../control-plane/agents/scripts/core/approvals.mjs';
import { A as BA, AB, bnew, binstall, fakes, mktask, real, wtp } from './batch-lib.mjs';

useCoreRun(runCore);
const RUN = '.agents/runs/LC';
const repo = fileURLToPath(new URL('../..', import.meta.url));
const EV = 'ran: rg -n "required check" docs/adr';
const R1 = 'pre-existing on the base revision, the same warning shows on main';
const R2 = 'the fixture is generated, the rule does not apply to generated files';
const R3 = 'covered by the follow-up task that splits the module next sprint';

/** A CRITICAL run at IMPLEMENTED with three lines in impl.txt; built once per code and copied. */
function implemented() {
  return copyOf(cached(`a448-${codeKey()}`, (work) => {
    const d = scaffold({ cls: 'CRITICAL' });
    buildState(() => {
      let w = wopen(d); appendFileSync(`${d}/impl_test.txt`, 'test: the checks are listed\n'); wev(d, 'RED', 'fail'); wclose(d, w);
      w = wopen(d); appendFileSync(`${d}/impl.txt`, 'line one\nline two\nline three\n'); wev(d, 'GREEN', 'pass'); wclose(d, w);
      must(d, ['handoff', 'LC', 'IMPLEMENTED']);
    });
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  }));
}
/** A fix round that changes impl.txt (a new gate record is needed). @param {string} d */
function fixRound(d) {
  buildState(() => {
    must(d, ['handoff', 'LC', 'IMPLEMENTING']);
    const w = wopen(d); writeFileSync(`${d}/impl.txt`, `# round\n${readFileSync(`${d}/impl.txt`, 'utf8')}`); wev(d, 'FIX', 'pass'); wclose(d, w);
    must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  });
}
const qa = (/** @type {string} */ id, /** @type {number} */ line) => `${id}|blocking|impl.txt:${line}|the step ${id} is not proven by a log of this run|${EV}; rule: other`;
const names = (/** @type {string} */ d, /** @type {string} */ sub, /** @type {RegExp} */ re) => (existsSync(`${d}/${RUN}/${sub}`) ? readdirSync(`${d}/${RUN}/${sub}`).filter((n) => re.test(n)).sort() : []);
const waivers = (/** @type {string} */ d) => names(d, 'waivers', /\.yaml$/);
/** The approval records (not requests, not closings) of the run. @param {string} d */
const approvals = (/** @type {string} */ d) => names(d, 'approvals', /^[0-9]{3}-(?!request-|closed-).*\.yaml$/);
const file = (/** @type {string} */ d, /** @type {string} */ rel) => readFileSync(`${d}/${RUN}/${rel}`, 'utf8');
const log = (/** @type {string} */ d) => (existsSync(`${d}/.agents/local/approve.log`) ? readFileSync(`${d}/.agents/local/approve.log`, 'utf8') : '');
/** The hook's approval step on the user's message (a fresh capture). @param {string} d @param {string} text */
const userSays = (d, text) => { say(d, text); return must(d, ['approve-pending', 'LC']).out; };

/**
 * The approval step the way the prompt hook runs it: in this process, with the hook's time budget handed over (io.budgetMs) and the lock wait in the environment.
 * @param {string} d @param {number} budgetMs @param {string} lockWait
 */
function hookStep(d, budgetMs, lockWait) {
  /** @type {Buffer[]} */ const out = [];
  const before = process.cwd();
  try {
    process.chdir(d);
    const io = { env: cleanEnv({ PROOFLINE_LOCK_TIMEOUT: lockWait }), cwd: d, scriptPath: `${d}/.agents/scripts/agent.sh`, stdout: { write: (/** @type {Buffer} */ b) => out.push(b) }, stderr: { write: (/** @type {Buffer} */ b) => out.push(b) }, budgetMs };
    runCore(['approve-pending', 'LC'], /** @type {any} */ (io));
  } finally { process.chdir(before); }
  return Buffer.concat(out).toString('utf8');
}
/**
 * Another command holds a lock of the tree D (default the shared lock): a process that lives SECS seconds (an orphan, so its end is seen by kill -0 while this process sleeps).
 * A448 (issue 475 AC-2): the holder is a Node process started by a short-lived Node parent, so its pid is the one `process.kill(pid, 0)` of the lock check sees on every platform
 * (an MSYS shell's `$!` is no Windows pid: the lock looked dead and was taken, A267). The parent writes the pid to a file and has no pipe the holder could keep open (spawnSync
 * would wait for a detached grandchild that inherited it on Windows).
 * @param {string} d @param {number} secs @param {string} [name]
 */
function holdLock(d, secs, name = 'shared.lock') {
  const dir = `${d}/.agents/local/locks/${name}`;
  mkdirSync(dir, { recursive: true });
  const park = `setTimeout(() => {}, ${Math.round(secs * 1000)})`;
  const starter = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(park)}], { detached: true, stdio: 'ignore' }); c.unref(); require('node:fs').writeFileSync(process.argv[1], c.pid + '\\n');`;
  const r = spawnSync(process.execPath, ['-e', starter, `${dir}/pid`], { stdio: 'ignore' });
  assert.equal(r.status, 0, 'the lock holder was started');
  const pid = Number(readFileSync(`${dir}/pid`, 'utf8').trim());
  assert.doesNotThrow(() => process.kill(pid, 0), 'premise: the holder is alive');
  return pid;
}
const stop = (/** @type {number} */ pid) => { try { process.kill(pid); } catch { /* ended */ } };

/** The real prompt hook on a user prompt. @param {string} d @param {string} prompt @param {Record<string, string>} [env] @param {number} [timeout] ms before the hook is killed */
function hook(d, prompt, env = {}, timeout = undefined) {
  const ev = JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: d, prompt });
  const r = spawnSync('node', [path.join(repo, 'adapters/claude/hooks/proofline-hook.mjs'), 'prompt', 'claude'], { input: ev, encoding: 'utf8', timeout,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C', CLAUDE_PROJECT_DIR: d, PROOFLINE_NO_TTY: '1', PROOFLINE_HOOK_APPROVE_BUDGET: '120', PROOFLINE_HOOK_LOCK_WAIT: '60', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...env } });
  return r.stdout + r.stderr;
}

test('448 AC-1: a busy lock is tried again within the budget; still busy, the user is told in one line to send it again; a message that does not name the request says nothing', () => {
  const base = implemented();
  rec(base, 'QA', 'FAIL', [qa('QA-1', 2)]);
  accepted(A(base, ['request-approval', 'LC', 'waive:QA-1']), 'the request');
  // busy for the whole budget: up to three attempts of 1 s fit in 3 s, then the one line; nothing is written. The count depends on the runner's speed (a slow
  // Windows runner fits one, A450); the retry itself is proven by the freed-lock case below, which needs a second attempt
  const d = copyOf(base);
  say(d, 'approve qa-1');
  const pid = holdLock(d, 30);
  let out;
  try { out = hookStep(d, 3000, '2'); } finally { stop(pid); }
  const said = /^resend: LC waive:QA-1: the project was busy \(lock timeout after 1s, tried ([1-3]) times?\): your approval was not recorded, send it again$/m.exec(out);
  assert.ok(said !== null && (said[1] === '1') === / tried 1 time\)/.test(said[0]), out);
  assert.doesNotMatch(out, /^not recorded: /m, out);
  assert.deepEqual(approvals(d), []);
  // the log notes the count of a retried step only (`(tried K times) `, K > 1); a single attempt logs the bare refusal, as a command line does (issue 515: the log never says
  // "tried 1 time", so the log's form follows the count the resend line gave)
  const n = Number(said[1]);
  assert.match(log(d), new RegExp(` target=LC kinds=waive:QA-1 rc=[0-9]+ output: ${n > 1 ? `\\(tried ${n} times\\) ` : ''}lock timeout after 1s: `), log(d));
  // freed during the retry: the holder ends after 1.5 s, the second attempt takes the lock and the approval is recorded once
  const e = copyOf(base);
  say(e, 'approve qa-1');
  const p2 = holdLock(e, 1.5);
  try { out = hookStep(e, 8000, '2'); } finally { stop(p2); }
  assert.match(out, /^approved: LC waive:QA-1: approval recorded: LC waive:QA-1 \(prompt_capture\)$/m, out);
  assert.equal(approvals(e).length, 1);
  assert.match(log(e), / target=LC kinds=waive:QA-1 rc=0 output: \(tried [2-9] times\) approval recorded/);
  // busy while the user writes about something else: no line (the message approves nothing), and no retry is promised
  const f = copyOf(base);
  say(f, 'please open these issues on github');
  const p3 = holdLock(f, 30);
  try { out = hookStep(f, 3000, '2'); } finally { stop(p3); }
  assert.doesNotMatch(out, /^(resend|not recorded|approved): /m, out);
  // without a budget (a command line) one attempt, as before
  const g = copyOf(base);
  say(g, 'approve qa-1');
  const p4 = holdLock(g, 30);
  try { out = hookStep(g, /** @type {any} */ (undefined), '1'); } finally { stop(p4); }
  assert.match(out, /^resend: LC waive:QA-1: the project was busy \(lock timeout after 1s, tried 1 time\)/m, out);
  assert.match(log(g), / target=LC kinds=waive:QA-1 rc=[0-9]+ output: lock timeout after 1s: /, log(g));
});

test('448 AC-1 (the real prompt hook): the busy lock ends in one line that says the approval was not recorded and asks for it again', () => {
  const d = implemented();
  writeFileSync(`${d}/.agents/local/ACTIVE_RUN`, 'LC\n');
  rec(d, 'QA', 'FAIL', [qa('QA-1', 2)]);
  accepted(A(d, ['request-approval', 'LC', 'waive:QA-1']), 'the request');
  const pid = holdLock(d, 30);
  let out;
  try { out = hook(d, 'approve qa-1', { PROOFLINE_HOOK_APPROVE_BUDGET: '5', PROOFLINE_HOOK_LOCK_WAIT: '2' }); } finally { stop(pid); }
  const msg = (/"systemMessage":"([^"]*)"/.exec(out) ?? ['', ''])[1];
  assert.match(msg, /^proofline: approval NOT recorded: LC waive:QA-1: the project was busy \(lock timeout after 1s, tried (1 time|[2-3] times)\): your approval was not recorded, send it again \(log: \.agents\/local\/approve\.log\)\.$/, out);
  assert.deepEqual(approvals(d), []);
});

test('448 AC-1 (review): a busy lock is said for every kind the message meant, also by a full approval sentence whose kind word carries a suffix (Turkish)', () => {
  // the decision itself: a kind word, or one segment that is a full approval sentence of the kind; never a message about something else
  /** @type {Array<[string, string]>} */ const tr = [
    ['plan', 'planı onaylıyorum'], ['scope', 'Kapsamı onaylıyorum.'], ['destructive', 'yıkıcı adımı onaylıyorum'], ['single_step', 'tek adımı onaylıyorum'],
    ['mutation_budget', 'mutasyon bütçesini onaylıyorum'], ['tree', 'ağacı onaylıyorum'], ['tree', 'calisma agacini onayladim'], ['budget', 'bütçeyi onaylıyorum'],
    ['cleanup', 'temizliği onaylıyorum'], ['commands', 'komutları onaylıyorum'], ['plan', 'LC için planı onaylıyorum'], ['delivery', 'teslimatı onaylıyorum'],
  ];
  const b = (/** @type {string} */ s) => Buffer.from(s, 'utf8').toString('latin1');
  for (const [k, msg] of tr) assert.ok(namesRequest(b(msg), k, 'LC'), `${k}: ${msg}`);
  for (const [k, msg] of [['plan', 'I approve the plan'], ['scope', 'approve scope'], ['tree', 'thanks, approve the tree']]) assert.ok(namesRequest(b(msg), k, 'LC'), `${k}: ${msg}`);
  for (const [k, msg] of [['plan', 'please open these issues'], ['plan', 'planı'], ['scope', 'kapsamı onaylıyorum ama sonra'], ['tree', 'onaylıyorum']]) assert.ok(!namesRequest(b(msg), k, 'LC'), `${k}: ${msg}`);
  // end to end: each kind requested alone, the lock held, the user's Turkish sentence: one resend line, nothing recorded
  const base = implemented();
  mkdirSync(`${base}/.agents/local/commands`, { recursive: true });
  writeFileSync(`${base}/.agents/local/commands/PROPOSAL.tsv`, 'test\tnode --test\n');
  const kinds = ['plan', 'scope', 'destructive', 'single_step', 'mutation_budget', 'tree', 'budget', 'cleanup', 'commands'];
  for (const [k, msg] of kinds.map((x) => /** @type {[string, string]} */ (tr.find(([y]) => y === x)))) {
    const d = copyOf(base);
    const target = k === 'cleanup' || k === 'commands' ? '-' : 'LC';
    accepted(A(d, ['request-approval', target, k]), `${k} request`);
    say(d, msg);
    const pid = holdLock(d, 30);
    let out;
    try { out = hookStep(d, 1500, '2'); } finally { stop(pid); }
    assert.match(out, new RegExp(`^resend: (LC)? ${k}: the project was busy \\(lock timeout after 1s, tried 1 time\\): your approval was not recorded, send it again$`, 'm'), `${k}: ${out}`);
  }
});

test('448 AC-2 (review): a request is closed only under the lock, and a busy lock closes nothing without waiting; a request asked anew for a reopened finding stays open', () => {
  const base = implemented();
  rec(base, 'QA', 'FAIL', [qa('QA-1', 2)]);
  accepted(A(base, ['request-approval', 'LC', 'waive:QA-1']), 'the request');
  rec(base, 'QA', 'FAIL', [qa('QA-2', 3)]);
  // another command holds the lock: the hook writes no closing record (it decides nothing on reads the holder may be changing); nothing is said
  const d = copyOf(base);
  say(d, 'go on');
  const pid = holdLock(d, 30);
  let out;
  try { out = hookStep(d, 3000, '2'); } finally { stop(pid); }
  assert.doesNotMatch(out, /^closed: /m, out);
  assert.deepEqual(names(d, 'approvals', /-closed-/), []);
  // the closing does not wait for the lock: the approval attempts keep the whole budget (5.5 s, 2 s per attempt: two attempts; a closing that waited would leave one)
  const t = copyOf(d);
  accepted(A(t, ['request-approval', 'LC', 'tree']), 'the tree request');   // (under its lock this closes the stale request itself)
  rec(t, 'QA', 'FAIL', [qa('QA-1', 2)]);
  accepted(A(t, ['request-approval', 'LC', 'waive:QA-1']), 'a request to close');
  rec(t, 'QA', 'FAIL', [qa('QA-2', 3)]);
  say(t, 'approve tree');
  const p2 = holdLock(t, 30);
  try { out = hookStep(t, 5500, '4'); } finally { stop(p2); }
  assert.match(out, /^resend: LC tree[^\n]*: the project was busy \(lock timeout after 2s, tried 2 times\)/m, out);
  // the lock is free again: the next message closes it, once
  assert.match(userSays(d, 'go on'), /^closed: 001-request-waive-QA-1\.yaml /m);
  assert.deepEqual(names(d, 'approvals', /-closed-/), ['002-closed-waive-QA-1.yaml']);
  // a later round holds the finding again and the lead asks anew (its request-approval writes under its lock): the hook's step, reading after it, closes nothing, and the
  // fresh request is the one the user's approval answers
  const e = copyOf(base);
  rec(e, 'QA', 'FAIL', [qa('QA-1', 2)]);
  accepted(A(e, ['request-approval', 'LC', 'waive:QA-1']), 'the new request');
  assert.doesNotMatch(userSays(e, 'go on'), /^closed: /m);
  assert.deepEqual(names(e, 'approvals', /-closed-/), []);
  userSays(e, 'approve qa-1');
  assert.equal(approvals(e).length, 1, 'the fresh request was not open');
});

test('448 AC-2: a request whose finding a newer record no longer holds is closed once, naming that record; never tried or listed again; a later round that reopens the id is asked anew', () => {
  const d = implemented();
  rec(d, 'QA', 'FAIL', [qa('QA-1', 2), qa('QA-2', 3)]);
  accepted(A(d, ['request-approval', 'LC', 'waive:QA-1']), 'the request of QA-1');
  fixRound(d);
  // the fix round: QA-1 is fixed, QA-2 stays (the newer record holds QA-2 only)
  rec(d, 'QA', 'FAIL', [qa('QA-2', 4)]);
  const newer = names(d, 'gates', /-QA\.yaml$/).at(-1);
  const out = userSays(d, 'please open these issues on github');
  assert.match(out, new RegExp(`^closed: 001-request-waive-QA-1\\.yaml \\(LC waive:QA-1\\) no longer applies: QA-1 is not an open finding of the newer QA record \\(gates/${newer}\\); [0-9]{3}-closed-waive-QA-1\\.yaml records it`, 'm'), out);
  assert.doesNotMatch(out, /^not recorded: /m, out);
  const closing = names(d, 'approvals', /-closed-waive-QA-1\.yaml$/);
  assert.equal(closing.length, 1);
  const c = file(d, `approvals/${closing[0]}`);
  for (const re of [/^closed: "inapplicable"$/m, /^closed_by: "control-plane"$/m, new RegExp(`^because: "gates/${newer}"$`, 'm'), /^request: "001-request-waive-QA-1\.yaml"$/m]) assert.match(c, re, c);
  assert.doesNotMatch(c, /answered_by|consumed/, 'a closing record reads as an approval');
  // the next messages: no line at all for it, no retry in the log
  const before = log(d);
  for (const m of ['go on', 'approve qa-1']) assert.doesNotMatch(userSays(d, m), /QA-1/, m);
  assert.doesNotMatch(log(d).slice(before.length), /waive:QA-1/);
  // a later request-approval lists the open requests without it
  const q = accepted(A(d, ['request-approval', 'LC', 'waive:QA-2']), 'the request of QA-2').out;
  assert.doesNotMatch(q, /qa-1/i, q);
  assert.deepEqual(approvals(d), [], 'an approval was written');
  // a later round reopens QA-1 with the same id: it is asked anew, and that new request is open (the earlier closing does not close it)
  fixRound(d);
  rec(d, 'QA', 'FAIL', [qa('QA-1', 3), qa('QA-2', 4)]);
  accepted(A(d, ['request-approval', 'LC', 'waive:QA-1']), 'QA-1 asked again');
  assert.doesNotMatch(userSays(d, 'go on'), /^closed: /m);
  const ok = userSays(d, 'approve qa-1');
  assert.match(ok, /^approved: LC [^\n]*approval recorded: LC waive:QA-1 \(prompt_capture\)/m, ok);
});

test('448 AC-2 boundary: a newer record that still holds the finding, a request on a run that is not terminal, and a reopen request on a terminal run and a hand-written waiver never close; a terminal run closes', () => {
  // a fix round whose new record holds QA-1 again (the same id): the request stays open (it is answered or asked anew, never closed)
  const d = implemented();
  rec(d, 'QA', 'FAIL', [qa('QA-1', 2)]);
  accepted(A(d, ['request-approval', 'LC', 'waive:QA-1']), 'the request');
  fixRound(d);
  rec(d, 'QA', 'FAIL', [qa('QA-1', 3)]);
  assert.doesNotMatch(userSays(d, 'go on'), /^closed: /m);
  assert.deepEqual(names(d, 'approvals', /-closed-/), []);
  // the content moved on but no new record exists yet (a fix round in progress): not closed
  const m = implemented();
  rec(m, 'QA', 'FAIL', [qa('QA-1', 2)]);
  accepted(A(m, ['request-approval', 'LC', 'waive:QA-1']), 'the request');
  buildState(() => { must(m, ['handoff', 'LC', 'IMPLEMENTING']); const w = wopen(m); writeFileSync(`${m}/impl.txt`, 'changed\n'); wev(m, 'FIX', 'pass'); wclose(m, w); });
  assert.doesNotMatch(userSays(m, 'go on'), /^closed: /m);
  assert.deepEqual(names(m, 'approvals', /-closed-/), []);
  // the user's reasoned message answers the open request with its own approval: the request is not open afterwards, nothing to close or retry
  const w = implemented();
  rec(w, 'QA', 'FAIL', [qa('QA-1', 2)]);
  accepted(A(w, ['request-approval', 'LC', 'waive:QA-1']), 'the request');
  userSays(w, `waive QA-1: ${R1}`);
  assert.deepEqual(waivers(w), ['001-QA-1.yaml']);
  assert.doesNotMatch(userSays(w, 'go on'), /QA-1/);
  // a waiver file written by hand (not ledger-bound) closes nothing: an agent cannot stop the user's request any more than it can make one (Core invariant 3)
  const v = implemented();
  rec(v, 'QA', 'FAIL', [qa('QA-1', 2)]);
  accepted(A(v, ['request-approval', 'LC', 'waive:QA-1']), 'the request');
  const bound = (/^bound: "([^@]+)@/m.exec(file(v, 'approvals/001-request-waive-QA-1.yaml')) ?? ['', ''])[1];
  mkdirSync(`${v}/${RUN}/waivers`, { recursive: true });
  writeFileSync(`${v}/${RUN}/waivers/001-QA-1.yaml`, `finding: "QA-1"\ngate: "QA"\ngate_record: "${bound}"\nreason: accepted as a deviation\nanswered_by: "user"\n`);
  assert.doesNotMatch(userSays(v, 'go on'), /^closed: /m, 'a hand-written waiver closed the request');
  assert.deepEqual(names(v, 'approvals', /-closed-/), []);
  assert.deepEqual(approvals(v), []);
  // ... and the user's own approval still records against that open request
  userSays(v, 'approve qa-1');
  assert.deepEqual(approvals(v).length, 1, 'the user\'s approval was refused after a planted waiver');
  // a terminal run: its waiver request is closed naming RUN.yaml, its reopen request stays open
  const t = implemented();
  rec(t, 'QA', 'FAIL', [qa('QA-1', 2)]);
  accepted(A(t, ['request-approval', 'LC', 'waive:QA-1']), 'the request');
  must(t, ['terminate', 'LC', 'BLOCKED'], { input: 'reason: the verification toolchain is unavailable in this environment\nevidence: go test exited 127 because the go binary is missing\n' });
  const t2 = copyOf(t);
  const o = userSays(t, 'go on');
  assert.match(o, /^closed: 001-request-waive-QA-1\.yaml \(LC waive:QA-1\) no longer applies: run LC is BLOCKED \(terminal\) \(RUN\.yaml execution\.state=BLOCKED\)/m, o);
  accepted(A(t, ['request-approval', 'LC', 'reopen:LC']), 'the reopen request');
  assert.doesNotMatch(userSays(t, 'go on'), /^closed: /m, 'closed twice, or the reopen request closed');
  // the next request-approval closes it as well (before it lists the open requests), with the same line
  const q = accepted(A(t2, ['request-approval', 'LC', 'reopen:LC']), 'the reopen request').out;
  assert.match(q, /^closed: 001-request-waive-QA-1\.yaml \(LC waive:QA-1\) no longer applies: run LC is BLOCKED/m, q);
  assert.deepEqual(names(t, 'approvals', /-closed-reopen/), []);
  assert.deepEqual(names(t2, 'approvals', /-closed-reopen/), []);
});

/** A run with QA-1, QA-2 and QA-3 open and one request for each (one question turn). */
function threeAsked() {
  const d = implemented();
  rec(d, 'QA', 'FAIL', [qa('QA-1', 1), qa('QA-2', 2), qa('QA-3', 3)]);
  rec(d, 'SECURITY', 'FAIL', ['SECURITY-1|blocking|impl.txt:2|the cache key takes the branch name from the pull request title|traced: title -> key; rule: security']);
  accepted(A(d, ['request-approval', 'LC', 'waive:QA-1', 'waive:QA-2', 'waive:QA-3']), 'the three requests');
  return d;
}
const COMBINED = `approve qa-1, approve qa-2, approve qa-3\nwaive QA-1: ${R1}\nwaive QA-2: ${R2}\nwaive QA-3: ${R3}`;

test('448 AC-4: three approvals on one line and three reason lines: each approval and each reason is recorded once, as if sent separately; the same message again records nothing', () => {
  const d = threeAsked();
  const out = userSays(d, COMBINED);
  for (const id of ['QA-1', 'QA-2', 'QA-3']) assert.match(out, new RegExp(`^approved: LC waive:${id}: the user's reasoned waiver, recorded: waiver recorded: LC ${id} \\(QA\\)$`, 'm'), out);
  assert.deepEqual(waivers(d), ['001-QA-1.yaml', '002-QA-2.yaml', '003-QA-3.yaml']);
  // one approval per finding: the approval line's, each answering its request, consumed by its waiver; no second approval of a reasoned message
  const ap = approvals(d);
  assert.equal(ap.length, 3, ap.join(' '));
  for (const a of ap) {
    const t = file(d, `approvals/${a}`);
    assert.match(t, /^request: "[0-9]{3}-request-waive-QA-[123]\.yaml"$/m, t);
    assert.match(t, /^consumed: "true"$/m, t);
  }
  for (const [n, r] of [['001-QA-1', R1], ['002-QA-2', R2], ['003-QA-3', R3]]) assert.match(file(d, `waivers/${n}.yaml`), new RegExp(`^reason: ${r}$`, 'm'));
  assert.equal(gateStatus(d, 'QA'), 'waived');
  // replay of the same message: nothing new
  const again = must(d, ['approve-pending', 'LC']).out;
  assert.doesNotMatch(again, /^approved: /m, again);
  assert.equal(approvals(d).length, 3);
  assert.equal(waivers(d).length, 3);
  // the same approvals and reasons sent separately give the same records
  const s = threeAsked();
  userSays(s, 'approve qa-1, approve qa-2, approve qa-3');
  assert.equal(approvals(s).length, 3);
  for (const [id, r] of [['QA-1', R1], ['QA-2', R2], ['QA-3', R3]]) must(s, ['waive', 'LC', id, '--reason', r]);
  assert.deepEqual(waivers(s), waivers(d));
  // a reason line for a finding without a request beside an approval line: the approval answers its request, the reason line is its own approval (each once)
  const m = threeAsked();
  rec(m, 'QA', 'FAIL', [qa('QA-1', 1), qa('QA-2', 2), qa('QA-3', 3), qa('QA-4', 3)]);
  accepted(A(m, ['request-approval', 'LC', 'waive:QA-1']), 'the request of QA-1 on the new record');
  const o = userSays(m, `approve qa-1\nwaive QA-4: ${R1}`);
  assert.match(o, /^approved: LC [^\n]*approval recorded: LC waive:QA-1 \(prompt_capture\)/m, o);
  assert.match(o, /^approved: LC waive:QA-4: the user's reasoned waiver/m, o);
  assert.deepEqual(waivers(m), ['001-QA-4.yaml']);
  assert.match(file(m, `approvals/${approvals(m).find((x) => x.endsWith('QA-4.yaml'))}`), /^request: "none: a reasoned waive message"$/m);
});

test('448 AC-4 (approval boundary table): any other text, a quote, a hedge or an unknown id makes the whole message record nothing; a reason never approves anything', () => {
  const base = threeAsked();
  /** @type {Array<[string, string]>} */ const rows = [
    ['a sentence between the lines', `approve qa-1\nthanks, the reasons are below\nwaive QA-1: ${R1}`],
    ['a sentence after the reason lines', `approve qa-1\nwaive QA-1: ${R1}\nI am NOT approving the others`],
    ['a quoted approval line', `> approve qa-1\nwaive QA-1: ${R1}`],
    ['an indented approval line', `  approve qa-1\nwaive QA-1: ${R1}`],
    ['an approval inside a fence', `\`\`\`\napprove qa-1\n\`\`\`\nwaive QA-1: ${R1}`],
    ['a hedged approval line', `approve qa-1 but not yet\nwaive QA-1: ${R1}`],
    ['a question', `approve qa-1?\nwaive QA-1: ${R1}`],
    ['an approval of an unknown id', `approve qa-9\nwaive QA-1: ${R1}`],
    ['an approval phrase without a kind', `ok\nwaive QA-1: ${R1}`],
    ['a pasted report around the lines', `What does this mean? I copied it:\napprove qa-1\nwaive QA-1: ${R1}`],
  ];
  for (const [what, msg] of rows) {
    const d = copyOf(base);
    const out = userSays(d, msg);
    assert.doesNotMatch(out, /^approved: /m, `${what}: ${out}`);
    assert.deepEqual(approvals(d), [], `${what}: an approval was written`);
    assert.deepEqual(waivers(d), [], `${what}: a waiver was written`);
    assert.equal(gateStatus(d, 'QA'), 'fail', `${what}: QA no longer fails`);
  }
  // the ambiguity is said in one line (the user knows nothing was recorded)
  const d = copyOf(base);
  assert.match(userSays(d, `approve qa-1\nthanks\nwaive QA-1: ${R1}`), /^not recorded: LC waive:QA-1: the message holds other text beside the waive lines/m);
  // a reason that names or approves other open requests (or holds kind words: plan, waive) is that waiver's reason only: the approval line's request and that waiver are
  // recorded, nothing else (review: the reason is removed from the judged text, so a rule on its words added no safety and refused natural reasons)
  for (const [what, msg] of [['names another request', `approve qa-1\nwaive QA-1: same cause as qa-2, ${R1}`], ['approves another request', `approve qa-1\nwaive QA-1: ${R1}, approve qa-2, approve qa-3`],
    ['holds kind words', `approve qa-1\nwaive QA-1: the plan says to waive it, ${R1}`]]) {
    const r = copyOf(base);
    const o = userSays(r, msg);
    assert.match(o, /^approved: LC waive:QA-1: the user's reasoned waiver/m, `${what}: ${o}`);
    assert.deepEqual(waivers(r), ['001-QA-1.yaml'], what);
    assert.deepEqual(approvals(r).map((a) => a.replace(/^[0-9]{3}-/, '')), ['waive-QA-1.yaml'], `${what}: a reason approved another request`);
  }
  // a reason line is never an approval of another kind: approval phrases inside a waive-only message approve nothing (before issue 448 two of them did)
  const e = copyOf(base);
  const o = userSays(e, `waive QA-1: ${R1}, approve qa-2, approve qa-3`);
  assert.match(o, /^approved: LC waive:QA-1: the user's reasoned waiver/m, o);
  assert.deepEqual(waivers(e), ['001-QA-1.yaml']);
  assert.deepEqual(approvals(e).filter((a) => !a.endsWith('-waive-QA-1.yaml')), [], 'a reason line approved another request');
});

test('448 AC-4 (approval boundary table): per line as if sent separately: an unknown id, a short or missing reason, SECRETS and SECURITY, the lead\'s own text and an old message', () => {
  const base = threeAsked();
  // an unknown finding in a reason line: the approval line still records, the line says why the waiver is not
  const u = copyOf(base);
  const o1 = userSays(u, `approve qa-1\nwaive QA-9: ${R1}`);
  assert.match(o1, /^approved: LC [^\n]*approval recorded: LC waive:QA-1 \(prompt_capture\)/m, o1);
  assert.match(o1, /^not recorded: LC waive:QA-9: /m, o1);
  assert.deepEqual(waivers(u), []);
  // a short reason: the approval records (as "approve qa-1" alone would), no waiver with a short reason
  const s = copyOf(base);
  const o2 = userSays(s, 'approve qa-1\nwaive QA-1: fine');
  assert.match(o2, /^approved: LC [^\n]*approval recorded: LC waive:QA-1 \(prompt_capture\)/m, o2);
  assert.match(o2, /^not recorded: LC waive:QA-1: waive requires a specific --reason/m, o2);
  assert.deepEqual(waivers(s), []);
  assert.equal(approvals(s).length, 1, 'more than one approval');
  // no reason at all (no colon): the line is no waive line, so the message is ambiguous
  const n = copyOf(base);
  userSays(n, 'approve qa-1\nwaive QA-1');
  assert.deepEqual(approvals(n), []);
  // SECURITY and SECRETS are never waived by a reason line, and never approved by the line above it
  const g = copyOf(base);
  const o3 = userSays(g, `approve qa-1\nwaive SECURITY-1: ${R1}\nwaive SECRETS-1: ${R2}`);
  assert.match(o3, /^not recorded: LC waive:SECURITY-1: /m, o3);
  assert.match(o3, /^not recorded: LC waive:SECRETS-1: /m, o3);
  assert.deepEqual(waivers(g), []);
  assert.equal(gateStatus(g, 'SECURITY'), 'fail');
  // the lead's own text: the waiver needs the user's approval, a typed reason is no approval
  const l = copyOf(base);
  refused(A(l, ['waive', 'LC', 'QA-1', '--reason', R1]), 'the lead waives without the user', "waiving QA-1 needs the user's approval naming it");
  // the lead runs the step on a message that does not hold the lines: nothing
  assert.doesNotMatch(userSays(l, 'please go on with the delivery'), /^approved: /m);
  assert.deepEqual(approvals(l), []);
  // an old message replayed after a new record of the finding: older than the failing record, nothing (the approval was for the earlier record)
  const r = copyOf(base);
  say(r, COMBINED);
  rec(r, 'QA', 'FAIL', [qa('QA-1', 1), qa('QA-2', 2), qa('QA-3', 3)]);
  const o4 = must(r, ['approve-pending', 'LC']).out;
  assert.doesNotMatch(o4, /^approved: LC waive:/m, o4);
  assert.deepEqual(waivers(r), []);
});

/**
 * A question file: the lead relayed it with `ask` in the session s1 (asked_session), or, with SESSION '', as a specialist's NEEDS_INPUT writes it (no asking session: the user's
 * answer is never recorded from a message, A171, #187). @param {string} d @param {string} n @param {string} body @param {string} [session]
 */
function plantQuestion(d, n, body, session = 's1') {
  mkdirSync(`${d}/${RUN}/questions`, { recursive: true });
  writeFileSync(`${d}/${RUN}/questions/${n}.md`, `from: reviewer\nfocus: rules\ngrill: no\nresult: results/001-reviewer.result.md\nasked_at: 1000\n${session !== '' ? `asked_session: ${session}\n` : ''}---\n${body}`);
}
const SIZEQ = '1. Review size: 41 files, 2300 lines counted. How should the review go on?\n   options: (a) continue in risk order; (b) narrow the scope to the changed module\n   recommended: (a)\n';
/** The same question with lettered option lines: the A410 forms do not read it, so only the exact text of an option answers it (exactAnswer). */
const LETQ = '1. Review size: 41 files, 2300 lines counted. How should the review go on?\n   a) continue in risk order\n   b) narrow the scope to the changed module\n';

/** `answer N --captured` the way the prompt hook runs it, with the message it handles. @param {string} d @param {string} n @param {string} text */
function hookAnswer(d, n, text) {
  const cap = say(d, text);
  /** @type {Buffer[]} */ const out = [];
  const before = process.cwd();
  let status;
  try {
    process.chdir(d);
    const io = { env: cleanEnv({}), cwd: d, scriptPath: `${d}/.agents/scripts/agent.sh`, stdout: { write: (/** @type {Buffer} */ b) => out.push(b) }, stderr: { write: (/** @type {Buffer} */ b) => out.push(b) }, promptCapture: { session: 's1', time: cap.time, sha256: cap.sha256, text } };
    status = runCore(['answer', 'LC', n, '--captured'], /** @type {any} */ (io));
  } finally { process.chdir(before); }
  return { status, text: Buffer.concat(out).toString('utf8') };
}

test('448 AC-3: the exact text of one option of the open question asked in this session is the user\'s answer (answered_by=user); the real hook records it', () => {
  assert.deepEqual(optionTexts(SIZEQ.split('\n')), ['continue in risk order', 'narrow the scope to the changed module']);
  assert.deepEqual(optionTexts('1. Go on?\n   options: "continue in risk order" (recommended) | "stop"\n'.split('\n')), ['continue in risk order', 'stop']);
  assert.deepEqual(optionTexts('1. Go on?\n   a) continue in risk order (recommended)\n   b) narrow the scope\n'.split('\n')), ['continue in risk order', 'narrow the scope']);
  assert.equal(exactOption('Continue in risk order.', SIZEQ.split('\n')), 'continue in risk order');
  const d = implemented();
  plantQuestion(d, '001', SIZEQ);
  const r = hookAnswer(d, '1', 'continue in risk order');
  assert.equal(r.status, 0, r.text);
  assert.match(file(d, 'questions/001.answer.md'), /^answered_by: user$/m);
  // the real prompt hook (the lead relayed the question in this session, the T-1 case)
  const h = implemented();
  writeFileSync(`${h}/.agents/local/ACTIVE_RUN`, 'LC\n');
  plantQuestion(h, '001', SIZEQ);
  const ho = hook(h, 'Continue in risk order');
  assert.ok(existsSync(`${h}/${RUN}/questions/001.answer.md`), ho);
  assert.match(file(h, 'questions/001.answer.md'), /^answered_by: user$/m);
  assert.match(file(h, 'questions/001.answer.md'), /^> Continue in risk order$/m);
  // the lead's ask with lettered option lines, asked in this session: recorded too
  const k = implemented();
  writeFileSync(`${k}/.agents/local/ACTIVE_RUN`, 'LC\n');
  accepted(A(k, ['ask', 'LC'], { input: '1. Review size is over the limit. How to go on?\n   a) continue in risk order\n   b) narrow the scope\n', env: { CLAUDE_CODE_SESSION_ID: 's1' } }), 'ask');
  // (the hook stamps the message with this second: the question is made a few seconds older so the test never waits for the clock)
  writeFileSync(`${k}/${RUN}/questions/001.md`, file(k, 'questions/001.md').replace(/^asked_at: [0-9]+$/m, `asked_at: 1000`));
  const ko = hook(k, 'continue in risk order');
  assert.ok(existsSync(`${k}/${RUN}/questions/001.answer.md`), ko);
  assert.match(file(k, 'questions/001.answer.md'), /^answered_by: user$/m);
});

test('448 AC-1 for answers (review): an answer that meets a busy lock is said in one line, and a held lock costs one lock wait for the message, not one per question', () => {
  const h = implemented();
  writeFileSync(`${h}/.agents/local/ACTIVE_RUN`, 'LC\n');
  plantQuestion(h, '001', SIZEQ);
  plantQuestion(h, '002', '1. Which log format?\n   options: (a) json lines; (b) plain text\n');
  plantQuestion(h, '003', '1. Which branch?\n   options: (a) main; (b) the release branch\n');
  const pid = holdLock(h, 60);
  let out;
  // a lock wait of 4 s: one wait fits in the 9 s the hook is given here, three (one per question) do not (the hook would be killed and print nothing)
  try { out = hook(h, 'continue in risk order', { PROOFLINE_HOOK_LOCK_WAIT: '4' }, 9000); } finally { stop(pid); }
  const msg = (/"systemMessage":"([^"]*)"/.exec(out) ?? ['', ''])[1];
  assert.match(msg, /proofline: answer NOT recorded: the project was busy \(lock timeout after 4s\): if this message answers a question of LC, send it again\./, out);
  assert.equal((msg.match(/answer NOT recorded/g) ?? []).length, 1, msg);
  assert.deepEqual(names(h, 'questions', /\.answer\.md$/), []);
  // a chat message of several lines gets no line (an answer is one line), and still only one wait
  const pid2 = holdLock(h, 60);
  try { out = hook(h, 'thanks\nI will read the report later', { PROOFLINE_HOOK_LOCK_WAIT: '4' }, 9000); } finally { stop(pid2); }
  assert.doesNotMatch(out, /answer NOT recorded/, out);
});

test('448 AC-1 for answers (review 2): a busy lock of one worktree stops only that worktree\'s answers; the free worktree\'s answer is recorded, and the line names the busy run', () => {
  const F = fakes(); const dir = bnew();
  for (const id of ['W-1', 'W-2']) mktask(dir, id, 'COMPLEX');
  binstall(dir, { remote: false });
  /** @type {Record<string, string>} */ const wt = {};
  for (const r of ['W-1', 'W-2']) {
    AB(F, dir, ['worktree-add', r]);
    wt[r] = wtp(dir, r);
    assert.equal(BA(wt[r], ['start', r, '--task-file', `.agents/tasks/${r}.md`]).status, 0, `start ${r}`);
  }
  const ask = (/** @type {string} */ w, /** @type {string} */ r, /** @type {string} */ q) => {
    const a = BA(w, ['ask', r], { input: q, env: { CLAUDE_CODE_SESSION_ID: 's1' } });
    assert.equal(a.status, 0, a.text);
    const qd = `${w}/.agents/runs/${r}/questions`;
    for (const n of readdirSync(qd)) writeFileSync(`${qd}/${n}`, readFileSync(`${qd}/${n}`, 'utf8').replace(/^asked_at: \d+$/m, 'asked_at: 1000'));
  };
  ask(wt['W-1'], 'W-1', '1. Which log format?\n   options: a) "json lines" | b) "plain text"\n');
  ask(wt['W-2'], 'W-2', '1. Which branch?\n   options: a) "main" | b) "the release branch"\n');
  const main = real(dir);
  // W-1's own tree lock is held (W-1 comes first): its answer times out; W-2 needs other locks and is still tried
  const pid = holdLock(wt['W-1'], 60, 'tree.lock');
  let out;
  try { out = hook(main, 'W-2: the release branch', { PROOFLINE_HOOK_LOCK_WAIT: '2' }); } finally { stop(pid); }
  const ans = `${wt['W-2']}/.agents/runs/W-2/questions/001.answer.md`;
  assert.ok(existsSync(ans), `the free worktree's answer was not tried: ${out}`);
  assert.match(readFileSync(ans, 'utf8'), /^answered_by: user$/m);
  assert.match(out, /proofline: answer NOT recorded: the project was busy \(lock timeout after 2s\): if this message answers a question of W-1, send it again\./, out);
  assert.ok(!existsSync(`${wt['W-1']}/.agents/runs/W-1/questions/001.answer.md`));
});

test('448 AC-3 (boundary table): anything but the exact option text, an ambiguous match, a replay, the lead\'s own text and a question that needs its session record nothing as the user\'s', () => {
  const a410 = implemented();
  plantQuestion(a410, '001', SIZEQ);
  const base = implemented();
  plantQuestion(base, '001', LETQ);
  // (an options line is an A410 closed question: its own forms answer it too, a bare letter among them; the lettered lines only by the exact text)
  for (const msg of ['a', '(a)']) {
    const d = copyOf(a410);
    assert.equal(hookAnswer(d, '1', msg).status, 0, `${msg}: the A410 letter form`);
    assert.match(file(d, 'questions/001.answer.md'), /^answer: continue in risk order$/m);
  }
  /** @type {string[]} */ const rows = [
    'continue in risk order please', 'continue in risk order?', "don't continue in risk order", 'continue', 'a', '(a)', 'risk order',
    '> continue in risk order', 'continue in risk order\nnarrow the scope to the changed module', 'yes', 'continue in risk order, but not now',
    'continue in risk order or narrow the scope to the changed module', 'GH-9: continue in risk order', 'question 2: continue in risk order',
  ];
  for (const [b, msg] of [...rows.map((m) => /** @type {[string, string]} */ ([base, m])), ...rows.filter((m) => !['a', '(a)'].includes(m)).map((m) => /** @type {[string, string]} */ ([a410, m]))]) {
    const d = copyOf(b);
    const r = hookAnswer(d, '1', msg);
    assert.notEqual(r.status, 0, `${msg}: recorded: ${r.text}`);
    assert.ok(!existsSync(`${d}/${RUN}/questions/001.answer.md`), `${msg}: an answer was written`);
  }
  // two open questions share the option: nothing is recorded and the refusal says how to name the one meant; naming it records that one only
  const two = copyOf(base);
  plantQuestion(two, '002', LETQ.replace('41 files', '12 files'));
  const amb = hookAnswer(two, '1', 'continue in risk order');
  assert.notEqual(amb.status, 0);
  assert.match(amb.text, /the answer is ambiguous: "continue in risk order" is also an option of question 2 of LC, so nothing is recorded for question 1; answer with "LC: question 1: continue in risk order"/, amb.text);
  assert.ok(!existsSync(`${two}/${RUN}/questions/001.answer.md`));
  const named = hookAnswer(two, '2', 'question 2: continue in risk order');
  assert.equal(named.status, 0, named.text);
  assert.ok(!existsSync(`${two}/${RUN}/questions/001.answer.md`));
  // the real hook says the ambiguity in one line
  const h = copyOf(two);
  rmSync(`${h}/${RUN}/questions/002.answer.md`, { force: true });
  writeFileSync(`${h}/.agents/local/ACTIVE_RUN`, 'LC\n');
  const out = hook(h, 'continue in risk order');
  assert.match(out, /proofline: nothing was recorded: \\"continue in risk order\\" is also an option of question [12] of LC/, out);
  assert.deepEqual(names(h, 'questions', /\.answer\.md$/), []);
  // the same message twice: the second is refused (one message answers once)
  const rp = copyOf(base);
  plantQuestion(rp, '002', '1. And the docs?\n   a) continue in risk order\n   b) skip them\n');
  assert.equal(hookAnswer(rp, '2', 'question 2: continue in risk order').status, 0);
  /** replay: the hook hands over the same capture again */
  const again = hookAnswer(rp, '2', 'question 2: continue in risk order');
  assert.notEqual(again.status, 0, again.text);
  // the lead's typed text is the lead's answer, never the user's
  const l = copyOf(base);
  accepted(A(l, ['answer', 'LC', '1'], { input: 'continue in risk order\n' }), 'the lead types');
  assert.match(file(l, 'questions/001.answer.md'), /^answered_by: lead$/m);
  // a question without an asking session (a specialist's NEEDS_INPUT the lead did not relay with ask) records nothing from a message, the exact option neither (A171, #187);
  // the real hook records nothing either: the lead records it as the lead's
  const ns = implemented();
  plantQuestion(ns, '001', SIZEQ, '');
  const nr = hookAnswer(ns, '1', 'continue in risk order');
  assert.notEqual(nr.status, 0); assert.match(nr.text, /has no asking session on record/);
  writeFileSync(`${ns}/.agents/local/ACTIVE_RUN`, 'LC\n');
  hook(ns, 'continue in risk order');
  assert.ok(!existsSync(`${ns}/${RUN}/questions/001.answer.md`), 'a question without an asking session was answered from a message');
  // a question asked in another session records nothing from this one
  const os = implemented();
  plantQuestion(os, '001', SIZEQ, 's2');
  const or = hookAnswer(os, '1', 'continue in risk order');
  assert.notEqual(or.status, 0); assert.match(or.text, /another session than the one that asked/);
  // an assumption question without an asking session still records nothing from a message
  const s = copyOf(base);
  plantQuestion(s, '002', '1. High-risk assumption AS-1 is unverified\n   ASSUMPTION: AS-1@abc123def456\n   options: "accept AS-1" | the corrected fact\n', '');
  const as = hookAnswer(s, '2', 'accept AS-1');
  assert.notEqual(as.status, 0); assert.match(as.text, /no asking session on record/);
});

test('A484: the single open plan request takes its exact phrase and reports the extra phrase', () => {
  const d = scaffold({ cls: 'STANDARD' });
  must(d, ['request-approval', 'LC', 'plan']);
  const out = userSays(d, 'approve plan, accept deviations');
  assert.match(out, /approved: LC plan/);
  assert.match(out, /ignored approval reply segment: accept deviations \(no matching open request\)/);
  assert.equal(approvals(d).length, 1);
});

test('A484: a re-request refuses an older capture and names both timestamps', () => {
  const d = scaffold({ cls: 'STANDARD' });
  must(d, ['request-approval', 'LC', 'plan']);
  say(d, 'approve plan', { time: 1 });
  must(d, ['request-approval', 'LC', 'plan']);
  refused(A(d, ['approve', 'LC', 'plan']), 'older approval reply',
    /reply time 1 must be strictly later than request time [0-9]+; the user must type the phrase again after the request/);
  assert.deepEqual(approvals(d), []);
});

test('A484: a segment named single does not select the single-request report', () => {
  const scan = 'S\tok\tplan|plan\tapprove plan\nS\tno\tno approval phrase in it\tsingle\nM\tyes\thash\t\n';
  assert.match(approvalScanReport(scan, 1), /multi: 1 of 2 segments read as approvals/);
  assert.match(approvalScanReport(scan, 1), /multi: not recorded: single: no approval phrase in it/);
});

// @ts-check
// A496 (issue 547): an implementer that ends with unfinished work is neither BLOCKED nor IMPLEMENTED. `submit` refuses a BLOCKED that names no blocker and leaves nothing behind;
// `next` offers only the same dispatch and lists the scope paths that still lack RED and GREEN; `handoff IMPLEMENTED` and every gate stay refused until a DONE is recorded, also when
// each path has its evidence. The reasons are those of the real runs. The real control plane, orchestrated topology; nothing is mocked. The resume note of dispatch.sh is in dispatch.test.mjs.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, AS, accepted, gfail, must, pipe, scaffold, solo } from '../lib/harness.mjs';
import { worker2 } from './gates-s4-lib.mjs';

const RUN = '.agents/runs/LC';
const NOTE = /^note: unfinished implementation \(A496\): .*$/m;
const SCOPE = 'out of scope: compose.yaml is required by ADR 0005 but absent from the frozen scope';

/** @param {string} d @param {string} res @param {string[]} [more] */
const submit = (d, res, more = []) => AS(d, 'implementer', ['submit', 'LC', '--result', res, '--confidence', 'high', '--artifact', 'reports/001-implementer.md', ...more]);
/** @param {string} d */
const report = (d) => { mkdirSync(path.join(d, RUN, 'reports'), { recursive: true }); writeFileSync(path.join(d, RUN, 'reports/001-implementer.md'), '# implementation\n\nthe change is in impl.txt\n'); };
/** The dispatch of the implementer, as the Agent path records it. @param {string} d */
const dispatched = (d) => accepted(A(d, ['decide', 'LC', 'implementer', '--runtime', 'claude', '--agent-path']), 'decide');
/** @param {string} d */
const evidence = (d) => { worker2(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value'); worker2(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value'); };
/** @param {string} d */
const ledger = (d) => readFileSync(path.join(d, RUN, 'LEDGER.log'), 'utf8');
/** @param {{ out: string }} r */
const steps = (r) => r.out.split('\n').filter((l) => l.startsWith('next='));

for (const [name, reason] of [
  ['the issue', 'Full frozen implementation remains unfinished; no scope or dependency blocker was found.'],
  ['another real run', 'Implementation incomplete within this dispatch: role and user APIs, grant loading and required test evidence remain.'],
  ['a kind without a blocker', 'environment: unfinished'],
  ['no reason', ''],
]) {
  test(`AC-1: a BLOCKED that names no blocker is refused and records nothing (${name})`, () => {
    const d = scaffold({});
    const before = ledger(d);
    const r = submit(d, 'BLOCKED', reason === '' ? [] : ['--reason', reason]);
    assert.notEqual(r.status, 0, 'accepted');
    const text = `${r.out}${r.err}`;
    assert.match(text, /submit rejected: BLOCKED names a blocker you cannot clear yourself: .*"out of scope:".*"dependency:".*"plan:".*"environment:"/);
    assert.match(text, /Unfinished work is not a blocker: keep the change and its RED and GREEN records in the tree, never remove them, and continue now/);
    assert.equal(ledger(d), before, 'the ledger is unchanged');
    assert.equal(existsSync(path.join(d, RUN, 'reports/001-implementer.md')), false, 'no BLOCKED report was written');
  });
}

test('AC-1: each kind of blocker is accepted, in any case; another role is not asked for a kind', () => {
  const d = scaffold({});
  report(d);
  for (const reason of [SCOPE, 'Dependency: JWT Bearer 11.0.1 is absent from the local caches', 'plan: the saved migration must stay unchanged but fails the build', 'environment: docker is not installed on this machine']) {
    accepted(submit(d, 'BLOCKED', ['--reason', reason]), reason);
  }
  accepted(AS(d, 'explorer', ['submit', 'LC', '--result', 'BLOCKED', '--reason', 'no entry point', '--confidence', 'high', '--agent', 'agX']), 'explorer');
});

test('AC-2: after a dispatch that ended without a result, next lists the paths without evidence and offers only the dispatch', () => {
  const d = scaffold({});
  dispatched(d);
  appendFileSync(path.join(d, 'impl.txt'), 'half of the change\n');
  submit(d, 'BLOCKED', ['--reason', 'the remaining domain, persistence and endpoints require another assignment']);
  const n = A(d, ['next', 'LC']);
  assert.deepEqual(steps(n), ['next=dispatch.sh LC implementer'], n.out);
  assert.match(NOTE.exec(n.out)?.[0] ?? '', /0 scope path\(s\) have RED and GREEN, 1 still need them: impl\.txt; keep the change and the records in the tree/, n.out);
  assert.match(n.out, /^reason=.*Do not split the plan or write stages/m);
  assert.match(readFileSync(path.join(d, 'impl.txt'), 'utf8'), /half of the change/);
});

test('an implementer the hooks still know as running is not called unfinished: next asks for no second dispatch of its own', () => {
  const d = scaffold({});
  dispatched(d);
  const sub = path.join(d, '.agents/local/submissions');
  mkdirSync(sub, { recursive: true });
  writeFileSync(path.join(sub, 'a1.run'), 'LC implementer\n');
  writeFileSync(path.join(sub, 'a1.started'), 'x\n1\n');
  const running = A(d, ['next', 'LC']);
  assert.match(running.out, /^reason=implementation in progress$/m, running.out);
  assert.doesNotMatch(running.out, NOTE);
  assert.deepEqual(steps(running), ['next=dispatch.sh LC implementer'], 'IMPLEMENTED would be refused, so it is not offered');
  rmSync(path.join(sub, 'a1.started'));
  assert.match(A(d, ['next', 'LC']).out, NOTE, 'once it has stopped the note is there');
});

test('hard rule: unfinished work without evidence is not IMPLEMENTED and no gate runs on it', () => {
  const d = scaffold({});
  dispatched(d);
  appendFileSync(path.join(d, 'impl.txt'), 'half of the change\n');
  const h = A(d, ['handoff', 'LC', 'IMPLEMENTED']);
  assert.notEqual(h.status, 0, 'IMPLEMENTED was accepted');
  assert.match(`${h.out}${h.err}`, /missing valid RED\+GREEN/);
  assert.notEqual(A(d, ['secret-scan', 'LC']).status, 0, 'SECRETS ran on unfinished code');
  const gates = path.join(d, RUN, 'gates');
  assert.deepEqual(existsSync(gates) ? readdirSync(gates).filter((f) => f.endsWith('.yaml')) : [], [], 'no gate record');
});

test('hard rule: with evidence for every path but no DONE, IMPLEMENTED stays refused, a repeated handoff IMPLEMENTING does not clear it, and DONE does', () => {
  const d = scaffold({});
  dispatched(d);
  evidence(d);
  /** @param {string} label @param {RegExp} how */
  const refusedHandoff = (label, how) => {
    const h = A(d, ['handoff', 'LC', 'IMPLEMENTED']);
    assert.notEqual(h.status, 0, `${label}: IMPLEMENTED was accepted`);
    assert.match(`${h.out}${h.err}`, how, label);
  };
  refusedHandoff('no result', /IMPLEMENTED blocked: the last implementer dispatch recorded no DONE \(it stopped without a result\)/);
  const n = A(d, ['next', 'LC']);
  assert.deepEqual(steps(n), ['next=dispatch.sh LC implementer'], n.out);
  assert.match(n.out, /every scope path that needs a test has RED and GREEN, but no DONE is recorded/);
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'IMPLEMENTING again');
  refusedHandoff('after IMPLEMENTING', /recorded no DONE/);
  report(d);
  accepted(submit(d, 'BLOCKED', ['--reason', SCOPE]), 'BLOCKED');
  refusedHandoff('BLOCKED', /recorded no DONE \(BLOCKED, results\/\d{3}-implementer\.result\.md\)/);
  assert.match(A(d, ['next', 'LC']).out, /^reason=the implementer stopped BLOCKED \(results\/\d{3}-implementer\.result\.md\): first clear the blocker it names/m);
  dispatched(d);
  mkdirSync(path.join(d, RUN, 'dispatch'), { recursive: true });
  const resume = path.join(d, RUN, 'dispatch/RESUME-implementer.md');
  writeFileSync(resume, 'unfinished_at: x\n');
  accepted(submit(d, 'DONE'), 'DONE');
  assert.equal(existsSync(resume), false, 'the resume note of the finished step is spent');
  assert.deepEqual(steps(A(d, ['next', 'LC'])), ['next=agent.sh handoff LC IMPLEMENTED']);
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
});

for (const [name, note] of [
  ['resumed after its DONE and stopped without a new submit', 'specialist-resumed role=implementer agent=a1 duration_s=60: stopped without a new submit'],
  ['stopped without a result, no decide recorded', 'specialist-stopped role=implementer agent=a1: ended without a recorded result'],
]) {
  test(`hard rule: the hook's note reopens the work (${name}); a note of another role does not`, () => {
    const d = scaffold({});
    evidence(d); report(d);
    if (note.startsWith('specialist-resumed')) accepted(submit(d, 'DONE'), 'DONE');
    must(d, ['ledger-note', 'LC', note.replace('role=implementer', 'role=explorer')]);
    assert.ok(steps(A(d, ['next', 'LC'])).includes('next=agent.sh handoff LC IMPLEMENTED'), 'the explorer note counted');
    must(d, ['ledger-note', 'LC', note]);
    worker2(d, 'FIX', 'pass', 'impl.txt', 'impl: half of more work');
    assert.deepEqual(steps(A(d, ['next', 'LC'])), ['next=dispatch.sh LC implementer']);
    const h = A(d, ['handoff', 'LC', 'IMPLEMENTED']);
    assert.notEqual(h.status, 0, 'IMPLEMENTED was accepted');
    assert.match(`${h.out}${h.err}`, /recorded no DONE \(it stopped without a result\)/);
    accepted(submit(d, 'DONE'), 'the new DONE');
    accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
  });
}

const TASKSTOP = 'specialist-stopped of=implementer agent=a1: TaskStop; its markers are removed (A398), its result is whatever it submitted';
/** @param {string} d @param {string} label */
const refusedStopped = (d, label) => {
  assert.deepEqual(steps(A(d, ['next', 'LC'])), ['next=dispatch.sh LC implementer'], label);
  const h = A(d, ['handoff', 'LC', 'IMPLEMENTED']);
  assert.notEqual(h.status, 0, `${label}: IMPLEMENTED was accepted`);
  assert.match(`${h.out}${h.err}`, /recorded no DONE \(it stopped without a result\)/, label);
};

test('hard rule: a TaskStop of an implementer without a DONE is a stop, with no decide recorded; the TaskStop of another role is not', () => {
  const d = scaffold({});
  evidence(d); report(d);
  must(d, ['ledger-note', 'LC', TASKSTOP.replace('of=implementer', 'of=qa')]);
  assert.ok(steps(A(d, ['next', 'LC'])).includes('next=agent.sh handoff LC IMPLEMENTED'), 'the qa note counted');
  must(d, ['ledger-note', 'LC', TASKSTOP]);
  refusedStopped(d, 'TaskStop, no DONE');
  accepted(submit(d, 'DONE'), 'DONE');
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
});

test('a TaskStop after the submitted DONE does not reopen finished work, before or after IMPLEMENTED; in the fix round, where the earlier DONE is spent, it does', () => {
  const d = scaffold({});
  dispatched(d);
  evidence(d); report(d);
  accepted(submit(d, 'DONE'), 'DONE');
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  must(d, ['ledger-note', 'LC', TASKSTOP]);
  assert.ok(steps(A(d, ['next', 'LC'])).includes('next=agent.sh handoff LC IMPLEMENTED'), 'the TaskStop reopened the DONE');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  must(d, ['ledger-note', 'LC', TASKSTOP]);
  gfail(d, pipe(d, 'gates').split(' ').find((g) => g.startsWith('REVIEW')) ?? '', 'impl.txt');
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  worker2(d, 'FIX', 'pass', 'impl.txt', 'impl: half of the fix');
  assert.ok(steps(A(d, ['next', 'LC'])).includes('next=agent.sh handoff LC IMPLEMENTED'), 'the late TaskStop reopened the work');
  must(d, ['ledger-note', 'LC', TASKSTOP]);
  refusedStopped(d, 'TaskStop in the fix round');
});

test('a re-review of the unchanged tree passes although a dispatch of the fix round recorded no DONE; a changed tree does not', () => {
  const d = scaffold({});
  evidence(d);
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  gfail(d, pipe(d, 'gates').split(' ').find((g) => g.startsWith('REVIEW')) ?? '', 'impl.txt');
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  dispatched(d);
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED', '--re-review'], { input: 'reason: the finding was judged wrong after a second careful reading\n' }), 're-review');
  gfail(d, pipe(d, 'gates').split(' ').find((g) => g.startsWith('REVIEW')) ?? '', 'impl.txt');
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  must(d, ['decide', 'LC', 'implementer', '--redecide', '--runtime', 'claude']);
  worker2(d, 'FIX', 'pass', 'impl.txt', 'impl: half of the fix');
  const h = A(d, ['handoff', 'LC', 'IMPLEMENTED']);
  assert.notEqual(h.status, 0, 'a half fix was IMPLEMENTED');
  assert.match(`${h.out}${h.err}`, /recorded no DONE/);
});

for (const topology of ['standalone', 'PENDING']) {
  test(`a standalone run, where the lead implements, owes no implementer DONE (RUN.yaml topology ${topology}${topology === 'PENDING' ? ', default_topology standalone' : ''})`, () => {
    const d = scaffold({ topology });
    if (topology === 'PENDING') {
      const c = path.join(d, '.agents/config.yaml');
      const text = readFileSync(c, 'utf8');
      assert.match(text, /^default_topology:/m);
      writeFileSync(c, text.replace(/^default_topology:.*/m, 'default_topology: standalone'));
    }
    dispatched(d);
    solo(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
    solo(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
    accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
  });
}

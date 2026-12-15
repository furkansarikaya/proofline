// @ts-check
// A474 (issue 518): a changed scope path with no RED record is named while the work goes on, not only at the implementer's DONE. Every worker-evidence record and an implementer's
// BLOCKED or NEEDS_INPUT submit print ONE notice line naming each scope path that differs from the run's base, has no tdd_exemption, is not exempt by the trusted data (migration file,
// strict test code, build manifest, A455 and A473) and has no valid RED record yet; the lead's `next` shows it after such a submit. The notice never refuses and writes nothing; the
// DONE refusal is unchanged (tests/core/submit-worker-evidence.test.mjs). The real control plane, orchestrated topology; nothing is mocked.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, AS, accepted, commitAll, must, scaffold } from '../lib/harness.mjs';

const RUN = '.agents/runs/LC';
const NOTICE = 'note: changed scope paths without a RED record yet';
const MIGRATION = 'migrations/20260101000000_add_menu.mjs';
const STRICT_TEST = 'src/menu.test.mjs';
const MANIFEST = 'package.json';
const EXEMPTED = 'notes.txt';

/** @param {string} d @param {string} f @param {string} t */
const wr = (d, f, t) => { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), t); };
/** @param {string} d @param {string} f */
const touch = (d, f) => appendFileSync(path.join(d, f), 'changed\n');

/**
 * A frozen orchestrated run at IMPLEMENTING whose scope is impl.txt, impl_test.txt, extra.txt and, with `exempt`, one path of each exempt kind (all present at the base).
 * `more` adds scope paths present at the base, `absent` scope paths the base does not have (`new: true`).
 * @param {boolean} [exempt] @param {string[]} [more] @param {string[]} [absent] @returns {string} the project
 */
function run(exempt = false, more = [], absent = []) {
  const d = scaffold({ fresh: true });
  const extra = [...(exempt ? [MIGRATION, STRICT_TEST, MANIFEST, EXEMPTED] : []), ...more];
  wr(d, 'extra.txt', '');
  for (const f of extra) wr(d, f, f === MANIFEST ? '{ "name": "menu", "version": "1.0.0" }\n' : '');
  const scope = ['impl.txt', 'impl_test.txt', 'extra.txt', ...extra, ...absent].flatMap((p) => [`  - path: ${p}`, ...(absent.includes(p) ? ['    new: true'] : []), '    criteria: [AC-1]',
    ...(p === EXEMPTED ? ['    tdd_exemption: release notes text without executable behaviour to test'] : [])]);
  wr(d, `${RUN}/PLAN.md`, `${['---', 'scope:', ...scope, '---', '# Plan', '', '## Assumptions', 'none', '', '## Architecture', 'one storage map; no new module'].join('\n')}\n`);
  commitAll(d, 'the project at the run base');
  must(d, ['classify', 'LC', 'COMPLEX']);
  must(d, ['baseline', 'LC']);
  appendFileSync(path.join(d, RUN, 'EVIDENCE.md'), 'discovered\n');
  appendFileSync(path.join(d, RUN, 'PLAN.md'), 'planned\n');
  must(d, ['freeze', 'LC'], { bind: true });
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  return d;
}

/** A worker-evidence record of the implementer. @param {string} d @param {string} phase @param {string} target */
function ev(d, phase, target) {
  const extra = phase === 'RED' ? 'expected_failure: lookup returns undefined instead of the stored value\n' : phase === 'GREEN' ? 'test_durations: lookup returns the stored value=1\n' : '';
  return A(d, ['worker-evidence', 'LC', phase, phase === 'RED' ? 'fail' : 'pass'], { role: 'implementer', input: `command: go test ./...\ntarget: ${target}\n${extra}` });
}

/** An implementer submit with a report. @param {string} d @param {string} res */
function sub(d, res) {
  wr(d, `${RUN}/reports/001-impl.md`, '# implementation\n\nthe change is in impl.txt\n');
  wr(d, `${RUN}/scratch/q.txt`, '1. Which storage does lookup use?\n   options: memory | file\n   recommended: memory\n   why: the plan names no storage\n');
  const why = res === 'BLOCKED' ? ['--reason', 'the plan names a service that the project does not have'] : res === 'NEEDS_INPUT' ? ['--questions', `${RUN}/scratch/q.txt`] : [];
  return AS(d, 'implementer', ['submit', 'LC', '--result', res, '--confidence', 'high', '--artifact', 'reports/001-impl.md', ...why]);
}

/** The notice line of an output ('' when none). @param {string} text */
const noticeOf = (text) => text.split('\n').find((l) => l.startsWith(NOTICE)) ?? '';
/** The paths a notice line names. @param {string} n */
const named = (n) => (n === '' ? [] : n.slice(n.indexOf('): ') + 3).split('; ')[0].split(' '));

test('518 AC-1, AC-5: the GREEN of one path succeeds and names the other changed scope path without RED; the unchanged path is not named', () => {
  const d = run();
  touch(d, 'impl_test.txt');
  accepted(ev(d, 'RED', 'impl.txt,impl_test.txt'), 'RED of impl.txt');
  touch(d, 'impl.txt');
  touch(d, 'extra.txt');
  const g = accepted(ev(d, 'GREEN', 'impl.txt,impl_test.txt'), 'GREEN of impl.txt');
  const n = noticeOf(g.out);
  assert.deepEqual(named(n), ['extra.txt'], `the GREEN answer names extra.txt alone (impl.txt has its RED, impl_test.txt is test code): ${g.out}`);
  assert.match(n, /agent\.sh worker-evidence LC RED fail/, 'the notice carries the recording command');
  assert.match(n, /target: extra\.txt\\n/, 'the recording command names the missing path');
  assert.match(n, /git show <base>:<path>, or a failing stub for a new file; never delete a file\), record RED, restore it, record GREEN, all in one turn \(A198\)/, 'the A198 way for code already written');
  assert.equal(g.out.split('\n').filter((l) => l.startsWith(NOTICE)).length, 1, 'one notice line');
});

test('518 AC-1: a path that has not changed since the base is never named, and with nothing changed there is no notice', () => {
  const d = run();
  const r = accepted(ev(d, 'RED', 'impl.txt'), 'RED with nothing changed');
  assert.equal(noticeOf(r.out), '', r.out);
});

test('518 AC-2, AC-3: a BLOCKED submit of the implementer names the path, records the BLOCKED result, and the lead\'s next shows the notice', () => {
  const d = run();
  touch(d, 'impl_test.txt');
  accepted(ev(d, 'RED', 'impl.txt'), 'RED of impl.txt');
  touch(d, 'impl.txt');
  touch(d, 'extra.txt');
  const b = accepted(sub(d, 'BLOCKED'), 'BLOCKED');
  assert.match(b.out, /submitted: LC implementer BLOCKED/, 'the BLOCKED result is recorded as before');
  assert.deepEqual(named(noticeOf(b.out)), ['extra.txt'], `the BLOCKED submit names extra.txt: ${b.out}`);
  const n = A(d, ['next', 'LC']);
  assert.match(n.out, /^next=dispatch\.sh LC implementer$/m, n.out);
  assert.deepEqual(named(noticeOf(n.out)), ['extra.txt'], `next shows the notice: ${n.out}`);
});

test('518 AC-3: the notice writes no record and refuses nothing; DONE is still refused for the path', () => {
  const d = run();
  touch(d, 'impl_test.txt');
  accepted(ev(d, 'RED', 'impl.txt'), 'RED');
  touch(d, 'impl.txt');
  touch(d, 'extra.txt');
  accepted(ev(d, 'GREEN', 'impl.txt'), 'GREEN');
  assert.deepEqual(readdirSync(path.join(d, RUN, 'worker-evidence')).filter((f) => f.endsWith('.yaml')).sort(), ['GREEN-1.yaml', 'RED-1.yaml'], 'no record was added by the notice');
  const r = sub(d, 'DONE');
  assert.notEqual(r.status, 0, 'DONE accepted with extra.txt missing');
  assert.match(`${r.out}${r.err}`, /DONE needs worker evidence first: no valid RED\+GREEN record for: extra\.txt\. /);
});

test('518 AC-1: after a valid RED for the second path the notice is gone', () => {
  const d = run();
  touch(d, 'impl_test.txt');
  accepted(ev(d, 'RED', 'impl.txt'), 'RED of impl.txt');
  touch(d, 'extra.txt');
  assert.deepEqual(named(noticeOf(accepted(ev(d, 'RED', 'impl_test.txt'), 'RED of the test file').out)), ['extra.txt'], 'named while it has no RED');
  const r = accepted(ev(d, 'RED', 'extra.txt'), 'RED of extra.txt');
  assert.equal(noticeOf(r.out), '', `no notice once extra.txt has its RED: ${r.out}`);
  touch(d, 'impl.txt');
  const g = accepted(ev(d, 'GREEN', 'impl.txt,extra.txt'), 'GREEN');
  assert.equal(noticeOf(g.out), '', g.out);
});

test('518 AC-1: a migration file, strict test code, a manifest and a tdd_exemption path that changed are not named; the product path is', () => {
  const d = run(true);
  for (const f of [MIGRATION, STRICT_TEST, MANIFEST, EXEMPTED, 'impl_test.txt']) touch(d, f);
  touch(d, 'extra.txt');
  const r = accepted(ev(d, 'RED', 'impl.txt'), 'RED');
  assert.deepEqual(named(noticeOf(r.out)), ['extra.txt'], `extra.txt alone is named: ${r.out}`);
});

test('518 AC-2: a NEEDS_INPUT submit of the implementer prints the same notice', () => {
  const d = run();
  touch(d, 'extra.txt');
  const q = accepted(sub(d, 'NEEDS_INPUT'), 'NEEDS_INPUT');
  assert.match(q.out, /submitted: LC implementer NEEDS_INPUT/);
  assert.deepEqual(named(noticeOf(q.out)), ['extra.txt'], q.out);
});

test('518: the printed list is bounded: the first 10 paths, the rest counted; the recording command names the shown ones', () => {
  const many = Array.from({ length: 13 }, (_, i) => `src/part${String(i).padStart(2, '0')}.txt`);
  const d = run(false, many);
  for (const f of many) touch(d, f);
  touch(d, 'extra.txt');
  const n = noticeOf(accepted(ev(d, 'RED', 'impl.txt'), 'RED').out);
  const shown = ['extra.txt', ...many].sort().slice(0, 10);
  assert.ok(n.includes(`): ${shown.join(' ')} and 4 more; `), n);
  assert.ok(n.includes(`target: ${shown.join(',')}\\n`), n);
});

const POSIX = process.platform !== 'win32';   // the non-ASCII file names below are POSIX file names (A457: such names are not made on Windows)

test('518 fix round 1: an untracked file git would c-quote elsewhere in the tree does not fail the record: RED exits 0 and writes exactly one record', { skip: !POSIX }, () => {
  const d = run();
  wr(d, 'notes/çizim.txt', 'a sketch the user keeps\n');
  touch(d, 'extra.txt');
  const r = accepted(ev(d, 'RED', 'impl.txt'), 'RED with a non-ASCII untracked file in the tree');
  assert.deepEqual(readdirSync(path.join(d, RUN, 'worker-evidence')).filter((f) => f.endsWith('.yaml')), ['RED-1.yaml'], r.out);
  assert.deepEqual(named(noticeOf(r.out)), ['extra.txt'], r.out);
});

// The freeze checks that a scope path the base has exists, and does not find a non-ASCII one (the plan is read as bytes); the path is therefore a new one, committed on the task branch:
// a tracked change against the base, the half of the comparison `git diff -z` answers.
test('518 fix round 1: a non-ASCII scope path committed since the base is named, and the recording command names it', { skip: !POSIX }, () => {
  const d = run(false, [], ['menü.txt']);
  wr(d, 'menü.txt', 'menu\n');
  commitAll(d, 'the menu file');
  const r = accepted(ev(d, 'RED', 'impl.txt'), 'RED');
  const n = noticeOf(r.out);
  assert.deepEqual(named(n), ['menü.txt'], r.out);
  assert.ok(n.includes('target: menü.txt\\n'), n);
});

test('518 fix round 1: a new scope file the base does not have (untracked) is named', () => {
  const d = run(false, [], ['src/new.txt']);
  wr(d, 'src/new.txt', 'new\n');
  assert.deepEqual(named(noticeOf(accepted(ev(d, 'RED', 'impl.txt'), 'RED').out)), ['src/new.txt']);
});

test('518 fix round 1: a RED of another role or of another plan does not count, the path stays named; the same copy left valid counts', () => {
  const d = run();
  touch(d, 'extra.txt');
  accepted(ev(d, 'RED', 'impl.txt'), 'RED of impl.txt');
  const evdir = path.join(d, RUN, 'worker-evidence');
  const red = readFileSync(path.join(evdir, 'RED-1.yaml'), 'utf8').replace(/^target: .*$/m, 'target: extra.txt');
  const probe = () => named(noticeOf(accepted(ev(d, 'REFACTOR', 'impl_test.txt'), 'REFACTOR of the test file').out));
  writeFileSync(path.join(evdir, 'RED-2.yaml'), red.replace(/^role: .*$/m, 'role: "reviewer"'));
  assert.deepEqual(probe(), ['extra.txt'], 'a RED of another role counted');
  writeFileSync(path.join(evdir, 'RED-2.yaml'), red.replace(/^plan_sha256: .*$/m, `plan_sha256: "${'0'.repeat(64)}"`));
  assert.deepEqual(probe(), ['extra.txt'], 'a RED of another plan counted');
  writeFileSync(path.join(evdir, 'RED-2.yaml'), red);
  assert.deepEqual(probe(), [], 'the valid copy did not count (the probe is not sensitive)');
});

test('518 fix round 1: next shows no notice without a BLOCKED or NEEDS_INPUT row after the last handoff IMPLEMENTING', () => {
  const d = run();
  touch(d, 'impl_test.txt');
  accepted(ev(d, 'RED', 'impl.txt'), 'RED');
  touch(d, 'impl.txt');
  touch(d, 'extra.txt');
  assert.deepEqual(named(noticeOf(accepted(ev(d, 'GREEN', 'impl.txt'), 'GREEN').out)), ['extra.txt'], 'the gap exists');
  const n = A(d, ['next', 'LC']);
  assert.match(n.out, /^next=dispatch\.sh LC implementer$/m, n.out);
  assert.equal(noticeOf(n.out), '', n.out);
});

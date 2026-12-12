// @ts-check
// A467 (issue 491): a gate record stops counting when the result file it was recorded from is missing or no longer holds the bytes it recorded (`result_file`, `result_sha256`).
// AC-1: reproduce (a result file edited to drop its EVIDENCE cite kept the gate passed and bound nothing). AC-2: the one check (`resultFileProblem` in `validGateFile`): bytes, a link,
// a path outside results/, an unreadable file; the message names the record, the file and the way. AC-3: an honest run through every gate to DONE, and the artifact-only amend, keep
// working. AC-4: a record without `result_file` is judged as before. AC-5: one command reads each result file once. The attack on the real control plane is in
// tests/invariants-node/rules-1-2.test.mjs (inv1c).
import assert from 'node:assert/strict';
import fs, { appendFileSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { A, accepted, buildState, cached, codeKey, copyOf, finishDone, gfail, gpass, must, pipe, project, refused, resultFor, sha256, tmp, toCodeDone, useCoreRun, worker } from '../lib/harness.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { currentBindings, gateStatus, resultFileProblem, validGateFile } from '../../control-plane/agents/scripts/core/gates.mjs';

useCoreRun(runCore);
const RUN = '.agents/runs/LC';
const RED = 'worker-evidence/RED-1.yaml';

/** @param {string} t @param {string} k */
const field = (t, k) => (new RegExp(`^${k}: "?([^"\\n]*)"?$`, 'm').exec(t) ?? [])[1] ?? '';
/** The latest record of a gate (its file name). @param {string} d @param {string} g */
const recOf = (d, g) => readdirSync(path.join(d, RUN, 'gates')).filter((n) => n.endsWith(`-${g}.yaml`)).sort().pop() ?? '';
/** The result file a gate's latest record names (run-relative). @param {string} d @param {string} g */
const resultOf = (d, g) => field(readFileSync(path.join(d, RUN, 'gates', recOf(d, g)), 'utf8'), 'result_file');
/** A context of the project, as one command has it. @param {string} d */
const ctxOf = (d) => new Context({ env: { ...process.env, AGENT_ROLE: 'lead' }, cwd: d, stdout: { write() { return true; } }, stderr: { write() { return true; } } }, `${d}/.agents/scripts/agent.sh`);

/** An orchestrated COMPLEX run at IMPLEMENTED with every gate passed; the QA result cites the RED record as evidence. Built once per code and copied. */
function implemented() {
  return copyOf(cached(`a467-491-${codeKey()}`, (work) => {
    const d = project({ layout: 'no' });
    buildState(() => {
      worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
      worker(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
      must(d, ['handoff', 'LC', 'IMPLEMENTED']);
      for (const g of pipe(d, 'gates').split(/\s+/).filter(Boolean)) {
        if (g === 'VERIFY' || g === 'QA') continue;
        if (g === 'SECRETS') must(d, ['secret-scan', 'LC']); else gpass(d, g);
      }
      const f = resultFor(d, 'QA', 'PASS');
      appendFileSync(f, `\nEVIDENCE: ${RED} ${sha256(readFileSync(path.join(d, RUN, RED)))}\n`);
      must(d, ['record', 'LC', '--file', f], { role: 'qa' });
      gpass(d, 'VERIFY');
    });
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  }));
}

/** The refusal names the record, the file, what happened and the way. @param {string} text @param {string} rec @param {string} file */
function namesTheWay(text, rec, file) {
  assert.ok(text.includes(`gates/${rec}`), `the record is not named: ${text}`);
  assert.ok(text.includes(file), `the result file is not named: ${text}`);
  assert.match(text, /changed or missing since it was recorded/, `the cause is not said: ${text}`);
  assert.match(text, /record the gate again/, `the way is not said: ${text}`);
  assert.doesNotMatch(text, /\n {4}at /, `a stack trace was printed: ${text}`);
}

test('AC-1, AC-2: a result file edited to drop its EVIDENCE cite no longer counts: the gate is stale, binds nothing, and next and CODE_DONE name the record, the file and the way', () => {
  const d = implemented();
  assert.equal(pipe(d, 'gate.QA'), 'pass', 'the fixture QA record does not pass');
  const rec = recOf(d, 'QA'); const rf = resultOf(d, 'QA');
  assert.ok(ctxBindings(d).some((b) => b.key === 'QA:' && b.cited.includes(RED)), 'the QA record does not bind the RED record it cites');
  const p = path.join(d, RUN, rf);
  writeFileSync(p, readFileSync(p, 'utf8').split('\n').filter((l) => !l.startsWith('EVIDENCE:')).join('\n'));
  assert.equal(pipe(d, 'gate.QA'), 'stale', 'an edited result file still counts');
  assert.ok(!ctxBindings(d).some((b) => b.key === 'QA:'), 'the record whose result file changed is still a current binding');
  const n = A(d, ['next', 'LC']);
  namesTheWay(n.text, rec, rf);
  assert.match(n.text, /dispatch\.sh LC qa/, `next does not dispatch QA again: ${n.text}`);
  const r = A(d, ['handoff', 'LC', 'CODE_DONE']);
  refused(r, 'CODE_DONE over an edited result file', 'required gate QA of LC is stale');
  namesTheWay(r.text, rec, rf);
  // the way works: QA recorded again from a new result file, and CODE_DONE goes through
  gpass(d, 'QA'); gpass(d, 'VERIFY');
  assert.equal(pipe(d, 'gate.QA'), 'pass', 'QA recorded again does not pass');
  must(d, ['handoff', 'LC', 'CODE_DONE']);
});

/** @param {string} d */
function ctxBindings(d) { return currentBindings(ctxOf(d), path.join(d, RUN), 'LC'); }

test('AC-2: deleted, a link to a file of the same bytes, swapped with another gate\'s result file: each record stops counting', (t) => {
  const d0 = implemented();
  const rf = resultOf(d0, 'QA'); const other = resultOf(d0, 'VERIFY');
  /** @type {Array<[string, (d: string) => void]>} */
  const moves = [
    ['deleted', (d) => unlinkSync(path.join(d, RUN, rf))],
    ['swapped', (d) => { const a = path.join(d, RUN, rf); const b = path.join(d, RUN, other); const t0 = readFileSync(a); writeFileSync(a, readFileSync(b)); writeFileSync(b, t0); }],
  ];
  // a link whose target holds exactly the recorded bytes: only a check that does not follow the link refuses it
  const linkProbe = path.join(tmp('lnk'), 'probe');
  let links = true;
  try { writeFileSync(`${linkProbe}.t`, 'x'); symlinkSync(`${linkProbe}.t`, linkProbe); } catch { links = false; }
  if (links) moves.push(['a link', (d) => { const a = path.join(d, RUN, rf); const keep = path.join(tmp('keep'), 'kept.result.md'); cpSync(a, keep); unlinkSync(a); symlinkSync(keep, a); }]);
  else t.diagnostic('symbolic links cannot be created here (Windows without the privilege): the link case is skipped');
  for (const [what, move] of moves) {
    const d = copyOf(d0);
    move(d);
    assert.equal(pipe(d, 'gate.QA'), 'stale', `${what}: the QA record still counts`);
    if (what === 'swapped') assert.equal(pipe(d, 'gate.VERIFY'), 'stale', `${what}: the VERIFY record still counts`);
    const r = A(d, ['handoff', 'LC', 'CODE_DONE']);
    // a link anywhere in the run folder is also refused at CODE_DONE as an unexpected run artifact (A119), which that handoff checks first
    if (what === 'a link') { refused(r, 'CODE_DONE with a linked result file', 'unexpected run artifact'); continue; }
    refused(r, `CODE_DONE with a result file ${what}`, 'is stale');
    namesTheWay(r.text, recOf(d, 'QA'), rf);
  }
});

test('AC-2: the check itself: a path outside results/, a link to a folder, a record without a hash, a read error fail closed; the recorded bytes, any bytes, hold', () => {
  const d = tmp('rf'); const dir = path.join(d, 'run');
  mkdirSync(path.join(dir, 'results'), { recursive: true }); mkdirSync(path.join(dir, 'gates'));
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));   // every byte value, CR and LF included: the hash is of the bytes, never of decoded text
  writeFileSync(path.join(dir, 'results/001-qa.result.md'), bytes);
  writeFileSync(path.join(dir, 'VERIFY.md'), bytes);
  const h = sha256(bytes);
  /** @param {string} name @param {string} body */
  const rec = (name, body) => { const f = path.join(dir, 'gates', name); writeFileSync(f, `task_id: "LC"\ngate: "QA"\n${body}`); return f.split(path.sep).join('/'); };
  const run = dir.split(path.sep).join('/');
  const ctx = ctxOf(d);
  assert.equal(resultFileProblem(ctx, run, rec('a.yaml', `result_file: "results/001-qa.result.md"\nresult_sha256: "${h}"\n`)), '', 'the recorded bytes do not hold');
  assert.equal(resultFileProblem(ctx, run, rec('b.yaml', 'artifact: "QA_REPORT.md"\n')), '', 'a record with no result file (SECRETS, gate) is not judged as before');
  assert.notEqual(resultFileProblem(ctx, run, rec('c.yaml', 'result_file: "results/001-qa.result.md"\n')), '', 'a result file with no hash counts');
  assert.notEqual(resultFileProblem(ctx, run, rec('d.yaml', `result_file: "results/../VERIFY.md"\nresult_sha256: "${h}"\n`)), '', 'a path leaving results/ counts');
  assert.notEqual(resultFileProblem(ctx, run, rec('e.yaml', `result_file: "VERIFY.md"\nresult_sha256: "${h}"\n`)), '', 'a path outside results/ counts');
  assert.notEqual(resultFileProblem(ctx, run, rec('f.yaml', `result_file: "results/002-qa.result.md"\nresult_sha256: "${h}"\n`)), '', 'a missing file counts');
  mkdirSync(path.join(dir, 'results/003-qa.result.md'));
  assert.notEqual(resultFileProblem(ctx, run, rec('g.yaml', `result_file: "results/003-qa.result.md"\nresult_sha256: "${h}"\n`)), '', 'a folder (a read error) counts');
  assert.notEqual(resultFileProblem(ctx, run, rec('h.yaml', `result_file: "results/001-qa.result.md"\nresult_sha256: "${sha256('other')}"\n`)), '', 'other bytes count');
  // a results/ folder that is a link to another folder: its files are not the run's
  const d2 = tmp('rf'); const dir2 = path.join(d2, 'run'); mkdirSync(path.join(dir2, 'gates'), { recursive: true });
  try { symlinkSync(path.join(dir, 'results'), path.join(dir2, 'results'), 'dir'); } catch { return; }   // no links here (Windows without the privilege): the rest was checked
  const f2 = path.join(dir2, 'gates', 'a.yaml'); writeFileSync(f2, `task_id: "LC"\ngate: "QA"\nresult_file: "results/001-qa.result.md"\nresult_sha256: "${h}"\n`);
  assert.notEqual(resultFileProblem(ctx, dir2.split(path.sep).join('/'), f2.split(path.sep).join('/')), '', 'a result file reached through a linked results/ folder counts');
});

test('AC-3: an honest run goes through every gate to DONE; the artifact-only amend records the redone gate from a new result file', () => {
  const d = project({ layout: 'no' });
  buildState(() => { toCodeDone(d); });
  for (const g of pipe(d, 'gates').split(/\s+/).filter(Boolean)) assert.equal(pipe(d, `gate.${g}`), 'pass', `${g} does not pass on an honest run`);
  const before = readdirSync(path.join(d, RUN, 'results')).sort();
  const qa = resultOf(d, 'QA'); const qaBytes = readFileSync(path.join(d, RUN, qa));
  // the artifact-only amend of the QA report: QA runs again from a NEW result file; the old one is never written again
  buildState(() => { finishDone(d); });
  must(d, ['amend', 'LC'], { input: 'reason: the QA report must be written again in English\nfix_scope: .agents/runs/LC/QA_REPORT.md\nfix_instruction: the qa role writes the QA report again and submits it\nauthorized_by: the user said: rewrite the QA report only\n' });
  must(d, ['handoff', 'LC', 'IMPLEMENTED']); must(d, ['secret-scan', 'LC']);
  gpass(d, 'QA');
  assert.ok(readFileSync(path.join(d, RUN, qa)).equals(qaBytes), 'the old QA result file was written again');
  assert.notEqual(resultOf(d, 'QA'), qa, 'the redone QA record names the old result file');
  const after = readdirSync(path.join(d, RUN, 'results')).sort();
  assert.deepEqual(after.slice(0, before.length), before, 'a result file was removed or renamed');
  for (const g of pipe(d, 'gates').split(/\s+/).filter(Boolean)) assert.equal(pipe(d, `gate.${g}`), 'pass', `${g} does not pass after the amend`);
  must(d, ['handoff', 'LC', 'CODE_DONE']);
});

test('AC-5: one command reads each result file once, however many readers judge its record', () => {
  const d = implemented();
  /** @type {Map<string, number>} */ const reads = new Map();
  const count = (/** @type {unknown} */ p) => { const s = String(p).split(path.sep).join('/'); if (s.includes(`${RUN}/results/`) && s.endsWith('.result.md')) reads.set(s, (reads.get(s) ?? 0) + 1); };
  const rf = fs.readFileSync; const of = fs.openSync;
  let inner = false;   // readFileSync may open the file through fs.openSync itself: that is the same read
  fs.readFileSync = /** @type {typeof fs.readFileSync} */ ((/** @type {any} */ p, /** @type {any} */ o) => { count(p); inner = true; try { return rf(p, o); } finally { inner = false; } });
  fs.openSync = /** @type {typeof fs.openSync} */ ((/** @type {any} */ p, /** @type {any} */ f, /** @type {any} */ m) => { if (!inner) count(p); return of(p, f, m); });
  syncBuiltinESMExports();
  try {
    const ctx = ctxOf(d); const dir = path.join(d, RUN).split(path.sep).join('/');
    for (const g of ['SECRETS', 'REVIEW_PLAN', 'REVIEW_RULES', 'REVIEW_TESTS', 'SECURITY', 'QA', 'VERIFY']) gateStatus(ctx, dir, 'LC', g, 'reuse');
    currentBindings(ctx, dir, 'LC');
    validGateFile(ctx, dir, 'LC', `${dir}/gates/${recOf(d, 'QA')}`);
  } finally { fs.readFileSync = rf; fs.openSync = of; syncBuiltinESMExports(); }
  assert.ok(reads.size > 0, 'no result file was read: the check did not run');
  for (const [f, n] of reads) assert.equal(n, 1, `${f} was read ${n} times in one command`);
});

/** A run at CODE_DONE whose completion report is published (from `implemented`). @param {string} d */
function publish(d) {
  must(d, ['knowledge-done', 'LC', 'not_applicable', 'nothing durable changed in this synthetic test run']);
  writeFileSync(path.join(d, RUN, 'COMPLETION_REPORT.md'), ['# Completion Report: LC', '', '## Implementation Summary', 'impl.txt and impl_test.txt changed under the lifecycle gates.', '', '## TDD Evidence', 'RED then GREEN recorded by the expected implementation owner.', '',
    '## Verification', 'All gates passed on the final tree.', '', '## Assumptions', 'none', '', '## Review Result', 'Approved on the final tree.', '', '## QA Result', 'Every frozen QA scenario passed on the final tree.', '',
    '## Execution', 'Not applicable in fixtures.', '', '## Known Limitations / Follow-up', 'None.', '', '## Amendments', 'None.', '', '## Reopen History', 'Reopened once to record a gate again from a new result file.', ''].join('\n'));
  must(d, ['publish-completion-report', 'LC', 'markdown']);
}
/** The amend `next` names at CODE_DONE, filled in with the user's words. @param {string} text */
function amendOf(text) {
  const m = /printf '(.*?)' \| agent\.sh amend LC/.exec(text);
  assert.ok(m, `no amend command named: ${text}`);
  return m[1].replace(/\\n/g, '\n').replace("<the user's words>", 'the user said: record the QA gate again');
}

test('A467 review: a result file that changes after CODE_DONE has one way out: next names the amend, the gate is recorded again from a new result file, and DONE is reached', () => {
  const d = implemented();
  must(d, ['handoff', 'LC', 'CODE_DONE']);
  const rf = resultOf(d, 'QA');
  appendFileSync(path.join(d, RUN, rf), 'x\n');
  const n = A(d, ['next', 'LC']);
  assert.match(n.text, /agent\.sh amend LC/, `next names no amend: ${n.text}`);
  assert.doesNotMatch(n.text, /do NOT dispatch|record the gate again: dispatch\.sh/, `next names a way that cannot work at CODE_DONE: ${n.text}`);
  assert.ok(n.text.includes(`fix_scope: ${RUN}/${rf}`), `the amend does not name the result file: ${n.text}`);
  const done = A(d, ['handoff', 'LC', 'DONE']);
  refused(done, 'DONE over a changed result file', 'required gate QA of LC is stale');
  assert.match(done.text, /agent\.sh amend LC/, `the DONE refusal names no amend: ${done.text}`);
  accepted(A(d, ['amend', 'LC'], { input: amendOf(n.text) }), 'the amend the refusal names');
  const reopen = readdirSync(path.join(d, RUN, 'gates')).filter((x) => x.endsWith('-REOPEN.yaml')).sort().pop() ?? '';
  assert.equal(field(readFileSync(path.join(d, RUN, 'gates', reopen), 'utf8'), 'redo'), 'QA:', 'the amend does not send QA back');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']); must(d, ['secret-scan', 'LC']);
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE before QA is recorded again', 'required gate QA of LC is missing');
  gpass(d, 'QA');
  assert.notEqual(resultOf(d, 'QA'), rf, 'QA was not recorded from a new result file');
  accepted(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE with QA recorded again');
  publish(d);
  accepted(A(d, ['handoff', 'LC', 'DONE']), 'DONE');
});

test('A467 review: the exit skips no gate and loosens no other refusal: a deleted result file is not a skipped gate; a gate stale for its content still refuses the amend', () => {
  const d0 = implemented();
  must(d0, ['handoff', 'LC', 'CODE_DONE']);
  const rf = resultOf(d0, 'QA');
  // delete the result file, amend, and try to hand off without recording QA again
  const d = copyOf(d0);
  unlinkSync(path.join(d, RUN, rf));
  accepted(A(d, ['amend', 'LC'], { input: amendOf(A(d, ['next', 'LC']).text) }), 'the amend of a deleted result file');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']); must(d, ['secret-scan', 'LC']);
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE with QA never recorded again', 'required gate QA of LC is missing');
  // the QA report (the record's artifact) edited: the gate is stale for its content, and the amend refuses as before, with or without a changed result file
  const amend = `reason: the result file of a gate record changed or is missing since it was recorded\nfix_scope: ${RUN}/${rf}\nfix_instruction: no file changes: the named gates are recorded again from new result files\nauthorized_by: the user said: record the QA gate again\n`;
  for (const alsoResult of [false, true]) {
    const x = copyOf(d0);
    appendFileSync(path.join(x, RUN, 'QA_REPORT.md'), 'edited after the gate\n');
    if (alsoResult) appendFileSync(path.join(x, RUN, rf), 'x\n');
    refused(A(x, ['amend', 'LC'], { input: amend }), `the amend over a QA report edited after the gate${alsoResult ? ' and a changed result file' : ''}`, 'required gate QA of LC is stale');
  }
});

test('A467 review: the gates page says a record binds its result file', () => {
  assert.match(readFileSync(path.join(import.meta.dirname, '../../docs/concepts/gates.md'), 'utf8'), /binds the result file it was recorded from/);
});

test('A467 verification: a FAIL whose result file is deleted or edited stays a FAIL: the fix round, never a fresh review; the older pass is not used; the fix round records the gate again', () => {
  const d0 = implemented();
  const pass = recOf(d0, 'REVIEW_SMALL');
  gfail(d0, 'REVIEW_SMALL', 'impl.txt');
  const rf = resultOf(d0, 'REVIEW_SMALL');
  assert.notEqual(recOf(d0, 'REVIEW_SMALL'), pass, 'the FAIL was not recorded after the pass');
  for (const how of ['deleted', 'edited']) {
    const d = copyOf(d0);
    if (how === 'deleted') unlinkSync(path.join(d, RUN, rf)); else appendFileSync(path.join(d, RUN, rf), 'x\n');
    assert.equal(pipe(d, 'gate.REVIEW_SMALL'), 'fail', `${how}: the FAIL stopped being a FAIL (and the older pass is never the one judged)`);
    const n = A(d, ['next', 'LC']);
    assert.match(n.text, /agent\.sh handoff LC IMPLEMENTING \(fix round 1; findings of: REVIEW_SMALL\)/, `${how}: next does not open the fix round: ${n.text}`);
    assert.doesNotMatch(n.text, /dispatch\.sh LC reviewer/, `${how}: next offers a fresh review: ${n.text}`);
    refused(A(d, ['handoff', 'LC', 'CODE_DONE']), `${how}: CODE_DONE over the FAIL`, 'required gate REVIEW_SMALL of LC is fail');
    if (how === 'edited') continue;
    must(d, ['handoff', 'LC', 'IMPLEMENTING']);
    worker(d, 'FIX', 'pass', 'impl.txt', 'impl: the empty key returns the default');
    must(d, ['handoff', 'LC', 'IMPLEMENTED']);
    gpass(d, 'REVIEW_SMALL');
    assert.equal(pipe(d, 'gate.REVIEW_SMALL'), 'pass', 'the fix round does not record REVIEW_SMALL again');
  }
});

test('A467 verification: next names the result-file amend only when amend accepts the run; a REOPEN record says why each gate runs again', () => {
  const d0 = implemented();
  must(d0, ['handoff', 'LC', 'CODE_DONE']);
  const rf = resultOf(d0, 'QA'); const qa = recOf(d0, 'QA');
  // PLAN.md edited as well: amend refuses the run, so next prints what it printed before A467
  const x = copyOf(d0);
  appendFileSync(path.join(x, RUN, 'PLAN.md'), '\nextra\n');
  unlinkSync(path.join(x, RUN, rf));
  const n = A(x, ['next', 'LC']);
  assert.ok(!n.text.includes(`fix_scope: ${RUN}/${rf}`), `next names an amend that amend refuses: ${n.text}`);
  const am = A(x, ['amend', 'LC'], { input: `reason: the result file of a gate record changed or is missing\nfix_scope: ${RUN}/${rf}\nfix_instruction: no file changes: the named gates are recorded again\nauthorized_by: the user said: record QA again\n` });
  refused(am, 'the amend over an edited PLAN.md');
  // a fix_scope that does not name the result file: the REOPEN record names the record and the file that send QA back
  const d = copyOf(d0);
  unlinkSync(path.join(d, RUN, rf));
  accepted(A(d, ['amend', 'LC'], { input: `reason: the lookup test misses the empty-key case of AC-1\nfix_scope: impl_test.txt\nfix_instruction: add the empty-key case to the lookup test\nauthorized_by: the user\n` }), 'an ordinary amend');
  const reopen = readdirSync(path.join(d, RUN, 'gates')).filter((y) => y.endsWith('-REOPEN.yaml')).sort().pop() ?? '';
  const reason = field(readFileSync(path.join(d, RUN, 'gates', reopen), 'utf8'), 'reason');
  assert.ok(reason.includes(`the result file ${rf} of gates/${qa} is missing`), `the REOPEN record does not say why QA runs again: ${reason}`);
});

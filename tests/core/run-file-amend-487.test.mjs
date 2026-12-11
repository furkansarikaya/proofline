// @ts-check
// A451 (issue 487): a run file the language check refuses at `handoff DONE` has a way out without a code change, whether or not a gate record binds it, and the refusal names that way.
// The fixture stands for the observed run: every gate passed, then DONE refused `reports/004-implementer.md` for test-runner output in the user's language. That file was the copy a
// `submit --report` wrote into the run before its checks; no result and no snapshot of it existed, and a worker-evidence record is checked nowhere before DONE either.
// AC-1: reproduce (submit and the DONE scan refuse the report; the refused copy does not stay in the run). AC-2: the artifact-only amend takes a run report, a submitted version of one
// and a worker-evidence record that no gate record binds; no gate focus is redone. AC-3: every DONE refusal names the way for its kind of file. AC-4: a run file named run-relative is
// the run file. AC-5: worker-evidence checks its free text when it is written. The `attack:` tests attempt the moves the code-free path must not allow.
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, AS, accepted, buildState, cached, codeKey, copyOf, gpass, must, passAll, pipe, project, refused, resultFor, sha256, tmp, useCoreRun, wclose, wev, wopen, worker, writeReport } from '../lib/harness.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { bindsRunFile, evidenceCites } from '../../control-plane/agents/scripts/core/gates.mjs';

useCoreRun(runCore);
const RUN = '.agents/runs/LC';
const KD = 'nothing durable changed in this synthetic test run';
// the observed text: the summary lines a test runner prints in the user's language, pasted into a fence of the report
const RUNNER = ['```', 'Test Çalıştırması Başarılı.', 'Toplam test sayısı: 12', '     Geçti: 12', '```'];
const BAD_REPORT = ['# Implementer report: fix round 1', '', 'The lookup test passes. Runner output:', '', ...RUNNER, ''].join('\n');
const GOOD_REPORT = '# Implementer report: fix round 1\n\nThe lookup test passes: the runner reports 12 passed tests and no failure.\n';
const BAD_REASON = 'beklenen değer dönmüyor çünkü arama henüz yazılmadı';
const REPORT = 'reports/004-implementer.md';
const TEST_NAME = 'arama değeri dönüyor çünkü kayıt var';
const AMEND = (/** @type {string} */ scope) => `reason: the language check refused handoff DONE on a run file\nfix_scope: ${scope}\nfix_instruction: the owner role writes the file again in English and changes no product file\nauthorized_by: the user said: rewrite the report only\n`;

/** @param {string} d @param {string} rel @param {string} text */
function wr(d, rel, text) { mkdirSync(path.dirname(path.join(d, RUN, rel)), { recursive: true }); writeFileSync(path.join(d, RUN, rel), text); }
/** @param {string} d @param {string} rel */
const rd = (d, rel) => readFileSync(path.join(d, RUN, rel), 'utf8');
/** @param {string} t @param {string} k */
const field = (t, k) => (new RegExp(`^${k}: "?([^"\\n]*)"?$`, 'm').exec(t) ?? [])[1] ?? '';
/** The gate record files of the run (REOPEN included). @param {string} d */
const gateFiles = (d) => readdirSync(path.join(d, RUN, 'gates')).filter((n) => n.endsWith('.yaml')).sort();
/** The latest REOPEN record. @param {string} d */
const reopen = (d) => rd(d, `gates/${gateFiles(d).filter((n) => n.endsWith('-REOPEN.yaml')).pop()}`);
/** The implementer hands a report over with --report (the script writes it to the run path). @param {string} d @param {string} text @param {string} [rel] */
function submitReport(d, text, rel = REPORT) {
  const f = path.join(tmp('rep'), 'report.md');
  writeFileSync(f, text);
  return AS(d, 'implementer', ['submit', 'LC', '--result', 'DONE', '--confidence', 'high', '--findings', 'none', '--artifact', rel, '--report', f]);
}

/** Knowledge done and the completion report published (after an amend it has the reopen sections). @param {string} d @param {boolean} amended */
function publish(d, amended) {
  must(d, ['knowledge-done', 'LC', 'not_applicable', KD]);
  writeReport(d, ...(amended ? ['', '## Amendments', 'None.', '', '## Reopen History', 'Reopened once to write a run file again in English.'] : []));
  must(d, ['publish-completion-report', 'LC', 'markdown']);
}

/** An orchestrated COMPLEX run at CODE_DONE with its completion report published and every run file in English; built once per code and copied. */
function published() {
  return copyOf(cached(`a451-487-${codeKey()}`, (work) => {
    const d = project({ layout: 'no' });
    buildState(() => {
      worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
      worker(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
      must(d, ['handoff', 'LC', 'IMPLEMENTED']); passAll(d); must(d, ['handoff', 'LC', 'CODE_DONE']);
      publish(d, false);
    });
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  }));
}

/** From an accepted artifact-only amend with nothing left to write again: IMPLEMENTED on the unchanged tree, SECRETS, CODE_DONE, the report, DONE. @param {string} d */
function toDone(d) {
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED on the unchanged tree');
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE without the SECRETS rerun', 'required gate SECRETS of LC is missing');
  must(d, ['secret-scan', 'LC']);
  accepted(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE with no gate focus redone'); publish(d, true);
  accepted(A(d, ['handoff', 'LC', 'DONE']), 'DONE');
}

test('AC-1: submit refuses an implementer report with fenced non-English runner output and does not leave the refused copy in the run; the DONE scan refuses such a file', () => {
  const d = project({ layout: 'no' });
  worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
  const r = submitReport(d, BAD_REPORT);
  refused(r, 'a report with fenced non-English runner output was submitted', 'holds non-English text');
  assert.ok(r.text.includes(`${RUN}/${REPORT}`), `the refusal does not name the report: ${r.text}`);
  assert.ok(!existsSync(path.join(d, RUN, REPORT)), 'the refused report stays in the run, where only handoff DONE scans it');
  assert.ok(r.text.includes(`${REPORT} is removed`), `the refusal does not say the copy is gone: ${r.text}`);
  // a report that stood there before is put back, not removed
  accepted(submitReport(d, GOOD_REPORT), 'an English report');
  refused(submitReport(d, BAD_REPORT), 'the second, non-English version was submitted', 'holds non-English text');
  assert.equal(rd(d, REPORT), GOOD_REPORT, 'the earlier report was not put back');
  // the DONE scan on a run folder that holds such a file (an interrupted submission, or a version before this check)
  const p = published();
  wr(p, REPORT, BAD_REPORT);
  refused(A(p, ['handoff', 'LC', 'DONE']), 'DONE accepted a non-English run report', `${RUN}/${REPORT}:`);
});

test('AC-5: worker-evidence checks command, target and expected_failure when the record is written and names the field', () => {
  const d = project({ layout: 'no' });
  const w = wopen(d); appendFileSync(path.join(d, 'impl_test.txt'), 'test: lookup returns the stored value\n');
  const form = (/** @type {string} */ cmd, /** @type {string} */ ef) => `command: ${cmd}\ntarget: impl.txt,impl_test.txt\nexpected_failure: ${ef}\n`;
  const r = AS(d, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: form('go test ./...', BAD_REASON) });
  refused(r, 'a RED record with a non-English expected_failure was written', 'worker evidence rejected: nothing was recorded');
  assert.ok(r.text.includes('the worker-evidence form (expected_failure)'), `the field is not named: ${r.text}`);
  assert.ok(r.text.includes('checked with the run-artifact language check when the record is written'), `the refusal does not say what is checked: ${r.text}`);
  const c = AS(d, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: form('go test ./... -run AramaDeğeriDönüyorÇünkü', 'TestImpl fails: lookup is not implemented in impl.txt yet') });
  refused(c, 'a RED record with a non-English command was written', 'the worker-evidence form (command)');
  assert.ok(!existsSync(path.join(d, RUN, 'worker-evidence')) || readdirSync(path.join(d, RUN, 'worker-evidence')).every((n) => !n.startsWith('RED-')), 'a refused record was written');
  wev(d, 'RED', 'fail'); wclose(d, w);
  assert.ok(existsSync(path.join(d, RUN, 'worker-evidence/RED-1.yaml')), 'an English record is refused');
});

test('review: a test name that is not English in test_durations is recorded as before (GREEN is not refused); handoff DONE refuses that record and sends the lead to the user', () => {
  // the write: unchanged from before A451 (a project whose test titles are not English can record GREEN)
  const d = project({ layout: 'no' });
  worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  const w = wopen(d); appendFileSync(path.join(d, 'impl.txt'), 'impl: lookup returns the stored value\n');
  accepted(AS(d, 'implementer', ['worker-evidence', 'LC', 'GREEN', 'pass'], { input: `command: go test ./...\ntarget: impl.txt,impl_test.txt\ntest_durations: ${TEST_NAME}=1\n` }), 'GREEN with a test name that is not English');
  wclose(d, w);
  assert.ok(rd(d, 'worker-evidence/GREEN-1.yaml').includes(`test_durations: ${TEST_NAME}=1`), 'the duration line was not recorded');
  // the DONE scan: where such a record was refused before, and is now; no command writes a duration again, so the refusal names the user
  const p = published();
  wr(p, 'worker-evidence/GREEN-1.yaml', rd(p, 'worker-evidence/GREEN-1.yaml').replace(/^test_durations: .*$/m, `test_durations: ${TEST_NAME}=1`));
  const r = A(p, ['handoff', 'LC', 'DONE']);
  refused(r, 'DONE accepted a record with a test name that is not English', `${RUN}/worker-evidence/GREEN-1.yaml:`);
  assert.ok(r.text.includes('no command writes those fields again') && r.text.includes('agent.sh ask LC'), `the refusal does not send the lead to the user: ${r.text}`);
  assert.ok(!r.text.includes('rewrite: GREEN-1') && !r.text.includes(`fix_scope: ${RUN}/worker-evidence/GREEN-1.yaml`), `the refusal offers a rewrite that would be refused: ${r.text}`);
  refused(A(p, ['amend', 'LC'], { input: AMEND(`${RUN}/worker-evidence/GREEN-1.yaml`) }), 'the amend took a GREEN record', 'not the artifact of a current gate record');
  // a RED record whose refused text is its command: the rewrite cannot change it, so the refusal does not print it
  const c = published();
  wr(c, 'worker-evidence/RED-1.yaml', rd(c, 'worker-evidence/RED-1.yaml').replace(/^command: .*$/m, 'command: go test ./... -run AramaDeğeriDönüyorÇünkü'));
  const rc = A(c, ['handoff', 'LC', 'DONE']);
  refused(rc, 'DONE accepted a record with a command that is not English', `${RUN}/worker-evidence/RED-1.yaml:`);
  assert.ok(rc.text.includes('agent.sh ask LC') && !rc.text.includes('rewrite: RED-1'), `the refusal offers a rewrite for a command: ${rc.text}`);
});

test('AC-2, AC-3: DONE names the way for a run report no gate binds; the amend redoes no gate, the implementer submits the report again and IMPLEMENTED needs no tree change', () => {
  const d = published();
  wr(d, REPORT, BAD_REPORT);
  // a version submitted before the check existed: its copy is never edited
  const old = `reports/snapshots/${sha256(BAD_REPORT).slice(0, 12)}-implementer-${REPORT.replace(/\//g, '_')}`;
  wr(d, old, BAD_REPORT);
  const r = A(d, ['handoff', 'LC', 'DONE']);
  refused(r, 'DONE accepted a non-English run report', 'holds non-English text');
  assert.ok(r.text.includes(`${RUN}/${REPORT} is a run report that no gate record binds`), `the kind of file is not named: ${r.text}`);
  assert.ok(r.text.includes(`fix_scope: ${RUN}/${REPORT}\\n`) && r.text.includes('| agent.sh amend LC'), `no amend offered: ${r.text}`);
  assert.ok(r.text.includes(`agent.sh submit LC --result DONE --artifact ${REPORT} --report <file>`) && r.text.includes('agent.sh handoff LC IMPLEMENTED (no code change); agent.sh secret-scan LC'), `the commands are not named: ${r.text}`);
  assert.ok(!r.text.includes(`fix_scope: ${RUN}/${old}`), `the submitted version gets an amend of its own beside its report: ${r.text}`);
  const before = gateFiles(d);
  accepted(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${REPORT}`) }), 'the amend of a run report');
  const ro = reopen(d);
  assert.equal(field(ro, 'artifact_only'), 'yes'); assert.equal(field(ro, 'redo'), ''); assert.equal(field(ro, 'redo_artifacts'), old);
  for (const g of pipe(d, 'gates').split(' ').filter((g) => g !== 'SECRETS')) assert.equal(pipe(d, `gate.${g}`), 'pass', `${g} lost its record`);
  assert.equal(pipe(d, 'gate.SECRETS'), 'missing', 'SECRETS is carried over an amend');
  const n1 = A(d, ['next', 'LC']).out;
  assert.ok(n1.includes('next=dispatch.sh LC implementer') && n1.includes(`${RUN}/${REPORT}`), `next does not send the implementer to the report: ${n1}`);
  accepted(submitReport(d, GOOD_REPORT), 'the report, written again');
  const n2 = A(d, ['next', 'LC']).out;
  assert.ok(n2.includes('next=agent.sh handoff LC IMPLEMENTED') && !n2.includes('dispatch.sh LC implementer'), `next still sends the implementer: ${n2}`);
  toDone(d);
  assert.deepEqual(gateFiles(d).filter((n) => !before.includes(n)).map((n) => n.slice(4)), ['REOPEN.yaml', 'SECRETS.yaml'], 'a gate other than SECRETS was recorded again');
  assert.equal(rd(d, old), BAD_REPORT, 'the submitted version was edited');
});

test('AC-3: a submitted version alone, the completion report and any other run file each get their own way', () => {
  const d = published();
  const old = `reports/snapshots/${sha256(BAD_REPORT).slice(0, 12)}-implementer-${REPORT.replace(/\//g, '_')}`;
  wr(d, old, BAD_REPORT); wr(d, REPORT, GOOD_REPORT);
  wr(d, 'design/NOTES.md', `# Notes\n\n${BAD_REASON}\n`);
  const done = rd(d, 'COMPLETION_REPORT.md');
  wr(d, 'COMPLETION_REPORT.md', `${done}\n${BAD_REASON}\n`);
  const r = A(d, ['handoff', 'LC', 'DONE']);
  refused(r, 'DONE accepted three non-English run files', 'holds non-English text');
  assert.ok(r.text.includes(`${RUN}/${old} is a submitted version of a report that no current gate record binds: it is never edited`) && r.text.includes(`fix_scope: ${RUN}/${old}\\n`), `no way for the submitted version: ${r.text}`);
  assert.ok(r.text.includes(`${RUN}/COMPLETION_REPORT.md is the lead's completion report: no amend is needed`) && r.text.includes('agent.sh publish-completion-report LC'), `no way for the completion report: ${r.text}`);
  assert.ok(r.text.includes(`${RUN}/design/NOTES.md is not a run report, a worker-evidence record or a file a gate record binds`) && r.text.includes('agent.sh refreeze LC <NNN>.md') && r.text.includes('agent.sh ask LC'), `no way for another run file: ${r.text}`);
  // the completion report: written again and published again, no amend
  rmSync(path.join(d, RUN, 'design/NOTES.md')); wr(d, 'COMPLETION_REPORT.md', done);
  must(d, ['publish-completion-report', 'LC', 'markdown']);
  refused(A(d, ['handoff', 'LC', 'DONE']), 'DONE accepted the non-English submitted version', `${RUN}/${old}:`);
  // the submitted version: the amend makes it history, nothing is written again
  accepted(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${old}`) }), 'the amend of a submitted version');
  assert.equal(field(reopen(d), 'redo'), ''); assert.equal(field(reopen(d), 'redo_artifacts'), old);
  assert.ok(A(d, ['next', 'LC']).out.includes('next=agent.sh handoff LC IMPLEMENTED'), 'next does not offer IMPLEMENTED');
  toDone(d);
});

test('attack: a submitted version an amend made history is scanned again once its bytes are no longer the ones its name was made from', () => {
  const d = published();
  const old = `reports/snapshots/${sha256(BAD_REPORT).slice(0, 12)}-implementer-${REPORT.replace(/\//g, '_')}`;
  wr(d, old, BAD_REPORT); wr(d, REPORT, GOOD_REPORT);
  accepted(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${old}`) }), 'the amend of a submitted version');
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED'); must(d, ['secret-scan', 'LC']);
  accepted(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE'); publish(d, true);
  wr(d, old, `${BAD_REPORT}\nBaşka bir satır daha eklendi.\n`);
  refused(A(d, ['handoff', 'LC', 'DONE']), 'an edited history copy escaped the language check', `${RUN}/${old}:`);
});

test('AC-2, AC-3: a worker-evidence record no gate binds is written again by its owner under the amend that names it, and only its free text changes', () => {
  const d = published();
  const rel = 'worker-evidence/RED-1.yaml';
  const good = rd(d, rel);
  // a record written before the write-time check existed
  wr(d, rel, good.replace(/^expected_failure: .*$/m, `expected_failure: ${BAD_REASON}`));
  const bad = rd(d, rel);
  const r = A(d, ['handoff', 'LC', 'DONE']);
  refused(r, 'DONE accepted a non-English worker-evidence record', 'holds non-English text');
  assert.ok(r.text.includes(`${RUN}/${rel} is a worker-evidence record that no gate record binds`) && r.text.includes(`fix_scope: ${RUN}/${rel}\\n`), `the kind of file is not named: ${r.text}`);
  assert.ok(r.text.includes("printf 'rewrite: RED-1\\nexpected_failure: <what failed, in English>\\n' | agent.sh worker-evidence LC RED fail"), `the rewrite command is not named: ${r.text}`);
  const RW = (/** @type {string} */ extra) => `rewrite: RED-1\n${extra}`;
  const EF = 'expected_failure: TestImpl fails: lookup is not implemented in impl.txt yet\n';
  refused(AS(d, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: RW(EF) }), 'a record was written again in CODE_DONE', 'may only be recorded while handoff state is IMPLEMENTING');
  accepted(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${rel}`) }), 'the amend of a worker-evidence record');
  assert.equal(field(reopen(d), 'redo'), ''); assert.equal(field(reopen(d), 'rewrite'), rel);
  assert.ok(A(d, ['next', 'LC']).out.includes('next=dispatch.sh LC implementer'), 'next does not send the implementer to the record');
  // the forbidden moves on the rewrite itself
  refused(AS(d, 'implementer', ['worker-evidence', 'LC', 'GREEN', 'pass'], { input: 'rewrite: GREEN-1\ncommand: go test ./... -count=1\n' }), 'a GREEN record was written again', 'only the expected_failure of a RED record is written again');
  refused(AS(d, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: `rewrite: RED-2\n${EF}` }), 'a record the amend did not name was written again', 'only under an artifact-only amend that names it');
  refused(AS(d, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: RW(`target: impl.txt\n${EF}`) }), 'the target of a record was changed', 'the target of a record is not written again');
  refused(AS(d, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: RW(`command: go test ./... -count=1\n${EF}`) }), 'the command of a record was changed', 'the command of a record is not written again');
  refused(AS(d, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: RW('command: go test ./...\n') }), 'a rewrite with no expected failure was taken', "needs the text to write again: 'expected_failure:");
  refused(AS(d, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: RW(`expected_failure: ${BAD_REASON} ve daha fazlası\n`) }), 'the new text is non-English again', 'worker evidence rejected: nothing was recorded');
  refused(AS(d, 'reviewer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: RW(EF) }), 'another role wrote the record again', 'command denied for reviewer: worker-evidence');
  assert.equal(rd(d, rel), bad, 'a refused rewrite changed the record');
  accepted(AS(d, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: RW(EF) }), 'the record, written again');
  const now = rd(d, rel);
  const machine = (/** @type {string} */ t) => t.split('\n').filter((l) => !/^(expected_failure|rewrites_sha256|rewritten_under): /.test(l)).join('\n');
  assert.equal(machine(now), machine(bad), 'more than the free text changed');
  assert.equal(field(now, 'expected_failure'), 'TestImpl fails: lookup is not implemented in impl.txt yet');
  assert.equal(field(now, 'rewrites_sha256'), sha256(bad), 'the replaced bytes are not recorded');
  const kept = `worker-evidence/replaced-${sha256(bad)}-RED-1.txt`;
  assert.equal(rd(d, kept), bad, 'the replaced record is not kept whole');
  assert.match(rd(d, 'LEDGER.log'), new RegExp(`event=evidence-rewrite role=implementer .*detail=${rel}@${sha256(now)} was=${sha256(bad)} kept=${kept} under=gates/[0-9]{3}-REOPEN\\.yaml`), 'the ledger does not hold the rewrite');
  assert.ok(A(d, ['next', 'LC']).out.includes('next=agent.sh handoff LC IMPLEMENTED'), 'next does not offer IMPLEMENTED');
  toDone(d);
});

test('attack: a record is written again in no other state: not without an amend, not under an ordinary amend, not once the tree changed', () => {
  const p = project({ layout: 'no' });
  worker(p, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  const RW = 'rewrite: RED-1\nexpected_failure: TestImpl fails for another reason than the one recorded\n';
  refused(AS(p, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: RW }), 'a record was written again with no amend', 'only under an artifact-only amend that names it');
  const d = published();
  const o = copyOf(d);
  accepted(A(o, ['amend', 'LC'], { input: 'reason: the lookup returns the wrong value for an empty key\nfix_scope: impl.txt\nfix_instruction: return the documented default for an empty key\nauthorized_by: the user\n' }), 'an ordinary amend');
  refused(AS(o, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: RW }), 'a record was written again under an ordinary amend', 'only under an artifact-only amend that names it');
  // IMPLEMENTED on the unchanged tree is accepted in no state but the artifact-only amend
  refused(A(o, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED on the unchanged tree after an ordinary amend', 'no application/test change since the finding');
  accepted(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/worker-evidence/RED-1.yaml`) }), 'the amend of a worker-evidence record');
  const w = wopen(d); appendFileSync(path.join(d, 'impl_test.txt'), 'test: one more case\n');
  refused(AS(d, 'implementer', ['worker-evidence', 'LC', 'RED', 'fail'], { input: RW }), 'a record was written again on a changed tree', 'the tree changed since the amend');
  wclose(d, w);
});

test('attack: a run file a current gate record binds by hash takes the gate path: its gate focus runs again', () => {
  const d0 = published();
  // rebuild the last steps so that QA cites the report and the RED record as evidence (hashed in the result file the QA record binds)
  const d = copyOf(d0);
  wr(d, REPORT, GOOD_REPORT);
  must(d, ['amend', 'LC'], { input: 'reason: the lookup test misses the empty-key case of AC-1\nfix_scope: impl_test.txt\nfix_instruction: add the empty-key case to the lookup test\nauthorized_by: the user\n' });
  worker(d, 'GREEN', 'pass', 'impl_test.txt', 'test: the empty key returns the default');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  for (const g of pipe(d, 'gates').split(/\s+/).filter(Boolean)) {
    if (g === 'VERIFY' || g === 'QA') continue;
    if (g === 'SECRETS') must(d, ['secret-scan', 'LC']); else gpass(d, g);
  }
  const f = resultFor(d, 'QA', 'PASS');
  appendFileSync(f, `\nEVIDENCE: ${REPORT} ${sha256(GOOD_REPORT)}\nEVIDENCE: worker-evidence/RED-1.yaml ${sha256(readFileSync(path.join(d, RUN, 'worker-evidence/RED-1.yaml')))}\n`);
  must(d, ['record', 'LC', '--file', f], { role: 'qa' });
  gpass(d, 'VERIFY');
  must(d, ['handoff', 'LC', 'CODE_DONE']); publish(d, true);
  for (const rel of [REPORT, 'worker-evidence/RED-1.yaml']) {
    const x = copyOf(d);
    accepted(A(x, ['amend', 'LC'], { input: AMEND(`${RUN}/${rel}`) }), `the amend of ${rel}`);
    assert.equal(field(reopen(x), 'redo'), 'QA:', `${rel}: the gate that cites the file is not redone`);
    accepted(A(x, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
    assert.equal(pipe(x, 'gate.QA'), 'missing', `${rel}: QA kept the record that cites the file`);
    must(x, ['secret-scan', 'LC']);
    refused(A(x, ['handoff', 'LC', 'CODE_DONE']), `${rel}: CODE_DONE without the QA rerun`, 'required gate QA of LC is missing');
  }
  // and the DONE refusal says so
  wr(d, REPORT, BAD_REPORT);
  const r = A(d, ['handoff', 'LC', 'DONE']);
  refused(r, 'DONE accepted a non-English cited report', 'holds non-English text');
  assert.match(r.text, new RegExp(`${RUN}/${REPORT} is bound by gates/[0-9]{3}-QA\\.yaml \\(gate QA, the qa role\\)`), `the binding record is not named: ${r.text}`);
});

test('attack: the code-free amend takes no other run file and lets no tree change through', () => {
  const d = published();
  wr(d, REPORT, BAD_REPORT);
  for (const rel of ['PLAN.md', 'TASK.md', 'RUN.yaml', 'LEDGER.log', 'worker-evidence/WINDOW-1.yaml', 'worker-evidence/GREEN-1.yaml', 'reports/999-implementer.md', 'reports/../PLAN.md', `results/${readdirSync(path.join(d, RUN, 'results'))[0]}`, `gates/${gateFiles(d)[0]}`]) {
    const r = A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${rel}`) });
    assert.notEqual(r.status, 0, `the amend took ${rel}`);
    assert.match(r.text, /not the artifact of a current gate record|invalid run path/, `${rel}: ${r.text}`);
  }
  // a run path spelled in another letter case than the file the run holds is refused for its spelling, whether or not the volume would open the file under that name
  for (const rel of ['reports/004-Implementer.md', 'Reports/004-implementer.md', 'worker-evidence/red-1.yaml']) refused(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${rel}`) }), `the amend took ${rel}`, `whose spelling differs from the file in the run: ${RUN}/${rel}`);
  // the same for a letter outside ASCII: refused for its spelling where the volume folds it, as no such run file where it does not
  wr(d, 'reports/005-impl\u00e9menter.md', GOOD_REPORT);
  const na = A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/reports/005-impl\u00c9menter.md`) });
  assert.notEqual(na.status, 0, 'the amend took a path whose non-ASCII letter case differs from the file in the run');
  assert.match(na.text, /whose spelling differs from the file in the run|not the artifact of a current gate record/, na.text);
  refused(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${REPORT},impl.txt`) }), 'a mixed fix_scope was accepted', 'mixes run artifacts');
  accepted(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${REPORT}`) }), 'the amend of a run report');
  const p = copyOf(d);
  let w = wopen(p); appendFileSync(path.join(p, 'impl.txt'), 'impl: one more line\n'); wev(p, 'GREEN', 'pass'); wclose(p, w);
  refused(A(p, ['handoff', 'LC', 'IMPLEMENTED']), 'a product change passed a report amend', "outside the finding's fix_scope");
  w = wopen(d); appendFileSync(path.join(d, 'impl_test.txt'), 'test: one more case\n'); wev(d, 'GREEN', 'pass'); wclose(d, w);
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED with a test change');
  for (const g of pipe(d, 'gates').split(' ')) assert.equal(pipe(d, `gate.${g}`), 'missing', `${g} was carried over a changed tree`);
});

test('AC-4: a fix_scope that names a run file run-relative is the artifact-only amend; a product path stays an ordinary amend', () => {
  const d = published();
  wr(d, REPORT, BAD_REPORT);
  const o = copyOf(d);
  accepted(A(d, ['amend', 'LC'], { input: AMEND(REPORT) }), 'the amend of a run report named run-relative');
  const ro = reopen(d);
  assert.equal(field(ro, 'artifact_only'), 'yes'); assert.equal(field(ro, 'fix_scope'), `${RUN}/${REPORT}`);
  accepted(submitReport(d, GOOD_REPORT), 'the report, written again');
  toDone(d);
  // a path of the frozen scope is the product file
  accepted(A(o, ['amend', 'LC'], { input: AMEND('impl.txt') }), 'an ordinary amend');
  assert.equal(field(reopen(o), 'artifact_only'), ''); assert.equal(field(reopen(o), 'fix_scope'), 'impl.txt');
  refused(A(o, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED on the unchanged tree after an ordinary amend', 'no application/test change since the finding');
  // review round 1: with plan_change: yes a path outside the scope is the product path the plan will take, never the run file of that name
  const pc = copyOf(published()); wr(pc, REPORT, BAD_REPORT);
  accepted(A(pc, ['amend', 'LC'], { input: `${AMEND(REPORT)}plan_change: yes\n` }), 'an amend with plan_change: yes');
  assert.equal(field(reopen(pc), 'artifact_only'), ''); assert.equal(field(reopen(pc), 'fix_scope'), REPORT);
  // and a run-relative name beside a product path is still a mixed scope
  const m = copyOf(published()); wr(m, REPORT, BAD_REPORT);
  refused(A(m, ['amend', 'LC'], { input: AMEND(`${REPORT},impl.txt`) }), 'a mixed fix_scope was accepted', 'mixes run artifacts');
});

test('attack: a submitted version an amend made history is scanned again as soon as a current gate record cites it', () => {
  const d = published();
  const old = `reports/snapshots/${sha256(BAD_REPORT).slice(0, 12)}-implementer-${REPORT.replace(/\//g, '_')}`;
  wr(d, old, BAD_REPORT); wr(d, REPORT, GOOD_REPORT);
  accepted(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${old}`) }), 'the amend of a submitted version');
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED'); must(d, ['secret-scan', 'LC']);
  // QA runs again and its result cites the old copy as evidence: the copy is evidence of a current gate again
  const f = resultFor(d, 'QA', 'PASS');
  appendFileSync(f, `\nEVIDENCE: ${old.replace('reports/', 'reports//')}@${sha256(BAD_REPORT)}\n`);
  must(d, ['record', 'LC', '--file', f], { role: 'qa' });
  gpass(d, 'VERIFY');
  accepted(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE'); publish(d, true);
  const r = A(d, ['handoff', 'LC', 'DONE']);
  refused(r, 'a history copy a current gate cites escaped the language check', `${RUN}/${old}:`);
  assert.match(r.text, new RegExp(`${RUN}/${old} is bound by gates/[0-9]{3}-QA\\.yaml`), `the citing record is not named: ${r.text}`);
});

/** A run reopened by an ordinary amend and implemented again, every gate but QA and VERIFY recorded: a QA result is the next record. Built once per code and copied. */
function beforeQa() {
  return copyOf(cached(`a451-487-qa-${codeKey()}`, (work) => {
    const d = published();
    buildState(() => {
      wr(d, REPORT, GOOD_REPORT);
      must(d, ['amend', 'LC'], { input: 'reason: the lookup test misses the empty-key case of AC-1\nfix_scope: impl_test.txt\nfix_instruction: add the empty-key case to the lookup test\nauthorized_by: the user\n' });
      worker(d, 'GREEN', 'pass', 'impl_test.txt', 'test: the empty key returns the default');
      must(d, ['handoff', 'LC', 'IMPLEMENTED']);
      for (const g of pipe(d, 'gates').split(/\s+/).filter(Boolean)) {
        if (g === 'VERIFY' || g === 'QA') continue;
        if (g === 'SECRETS') must(d, ['secret-scan', 'LC']); else gpass(d, g);
      }
    });
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  }));
}

const RED = 'worker-evidence/RED-1.yaml';
// every spelling `record` accepts for a cited file (resultutil.mjs evidenceCiteCheck, record.mjs): [what, the cite line for a sha256, the file it cites, the refusal of `record` that is also right ('' when record must accept the spelling)]
const SPELLINGS = /** @type {Array<[string, (sha: string) => string, string, string]>} */ ([
  ['the plain path', (h) => `EVIDENCE: ${RED} ${h}`, RED, ''],
  ['a doubled slash', (h) => `EVIDENCE: worker-evidence//RED-1.yaml ${h}`, RED, ''],
  ['a /./ segment', (h) => `EVIDENCE: worker-evidence/./RED-1.yaml ${h}`, RED, ''],
  ['a leading ./', (h) => `EVIDENCE: ./${RED} ${h}`, RED, 'is outside the folders qa reports in'],   // record refuses it for a file under worker-evidence/ today
  ['the run prefix', (h) => `EVIDENCE: ${RUN}/${RED} ${h}`, RED, ''],
  ['path@sha', (h) => `EVIDENCE: ${RED}@${h}`, RED, ''],
  ['two spaces after the colon', (h) => `EVIDENCE:  ${RED} ${h}`, RED, ''],
  ['a tab after the colon', (h) => `EVIDENCE:\t${RED} ${h}`, RED, ''],
  ['another letter case', (h) => `EVIDENCE: worker-evidence/red-1.yaml ${h}`, RED, 'cited evidence file not found in the run'],   // a volume that keeps letter case holds no such file
  ['a letter the volume folds (U+017F)', (h) => `EVIDENCE: report\u017f/004-implementer.md ${h}`, REPORT, 'cited evidence file not found in the run'],
]);

test('attack: however a gate result spells the file it cites, the amend of that file redoes the gate (every spelling record accepts)', () => {
  const base = beforeQa();
  for (const [what, line, target, mayRefuse] of SPELLINGS) {
    const d = copyOf(base);
    const f = resultFor(d, 'QA', 'PASS');
    appendFileSync(f, `\n${line(sha256(readFileSync(path.join(d, RUN, target))))}\n`);
    const cite = A(d, ['record', 'LC', '--file', f], { role: 'qa' });
    if (cite.status !== 0) {
      // then the citation itself is refused and nothing binds the file under that spelling
      assert.notEqual(mayRefuse, '', `${what}: record refused a spelling it is known to accept: ${cite.text}`);
      refused(cite, `${what}: the citation was refused for another reason`, mayRefuse);
      continue;
    }
    gpass(d, 'VERIFY'); must(d, ['handoff', 'LC', 'CODE_DONE']);
    accepted(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${target}`) }), `${what}: the amend of ${target}`);
    assert.equal(field(reopen(d), 'redo'), 'QA:', `${what}: the gate that cites the file is not redone`);
    assert.equal(field(reopen(d), 'artifact_only'), 'yes');
  }
});

test('review: the comparison of a bound path with a run file, on any volume: the cites are read as record reads them, and spelling, letter case, a submitted version and file identity bind', () => {
  const h = 'a'.repeat(64);
  for (const [what, line, target] of SPELLINGS.slice(0, 8)) assert.deepEqual(evidenceCites(`RESULT: PASS\n${line(h)}\n`, 'LC'), [target], what);
  assert.deepEqual(evidenceCites(`EVIDENCE: a.md ${h}\tb//c.md@${h}\nUNSUPPORTED_EVIDENCE: d.md ${h}\nNOTE EVIDENCE: e.md\n`, 'LC'), ['a.md', 'b/c.md'], 'several cites on a line; other lines are no cite');
  const dir = tmp('bind');
  const w = (/** @type {string} */ rel) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), `${rel}\n`); };
  const snap = 'reports/snapshots/0123456789ab-implementer-reports_004-implementer.md';
  for (const rel of [RED, 'worker-evidence/GREEN-1.yaml', REPORT, snap, 'reports/005-implementer.md']) w(rel);
  const d = dir.split(path.sep).join('/');
  assert.equal(bindsRunFile(d, RED, RED), true);
  assert.equal(bindsRunFile(d, 'worker-evidence/red-1.yaml', RED), true, 'another letter case binds, whether or not the volume folds it');
  assert.equal(bindsRunFile(d, snap, REPORT), true, 'a submitted version binds its report');
  assert.equal(bindsRunFile(d, snap.toUpperCase().replace('REPORTS/SNAPSHOTS', 'reports/snapshots'), REPORT), true, 'a submitted version in another letter case binds its report');
  // a letter-case pair outside ASCII is not compared by spelling: a volume that folds it gives one file (identity binds), any other holds no file under the cited name (fail closed)
  w('worker-evidence/R\u00c9D-9.yaml');
  assert.equal(bindsRunFile(d, 'worker-evidence/r\u00e9d-9.yaml', 'worker-evidence/R\u00c9D-9.yaml'), true, 'a non-ASCII letter-case pair is silently missed');
  assert.equal(bindsRunFile(d, 'worker-evidence/GREEN-1.yaml', RED), false, 'another record does not bind');
  assert.equal(bindsRunFile(d, 'reports/005-implementer.md', REPORT), false, 'another report does not bind');
  assert.equal(bindsRunFile(d, snap, 'reports/005-implementer.md'), false, 'the submitted version of another report does not bind');
  assert.equal(bindsRunFile(d, '', RED), false, 'a record without an artifact binds nothing');
  assert.equal(bindsRunFile(d, 'worker-evidence/GONE-1.yaml', RED), true, 'a bound path that names no file binds every run file (fail closed)');
  // file identity: a second name of the same file binds it, and binds the report whose submitted version it is
  linkSync(path.join(dir, RED), path.join(dir, 'worker-evidence/alias.yaml'));
  linkSync(path.join(dir, snap), path.join(dir, 'reports/alias.md'));
  assert.equal(bindsRunFile(d, 'worker-evidence/alias.yaml', RED), true, 'the same file under another name does not bind');
  assert.equal(bindsRunFile(d, 'reports/alias.md', REPORT), true, 'another name of a submitted version does not bind its report');
});

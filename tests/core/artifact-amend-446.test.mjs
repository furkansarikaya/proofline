// @ts-check
// A434 (issue 446): an artifact-only defect at DONE has a way out. The fixture stands for proofline-site T-1 (0.0.253): every gate passed, then `handoff DONE` refused on unquoted
// non-English section labels in a QA report snapshot (`reports/snapshots/b0f10ae10d8d-qa-reviews_visual-proof_REPORT.md:24`), named the implementer as its owner, and no path led to DONE.
// AC-1: submit judges a report as the snapshot it becomes. AC-2: the DONE refusal names the role from the gate record and the artifact-only amend. AC-3: that amend is accepted, IMPLEMENTED
// needs no tree change, only the named gate focus (and SECRETS) runs again, and only while the tree is the one the gates passed; a changed tree ends the carry. AC-4: a run that ends after an
// amend shows the records before it. AC-5: a task result of a gate role carries no gate label.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, AS, accepted, buildState, cached, codeKey, copyOf, gpass, must, pipe, project, refused, sha256, solo, tmp, useCoreRun, writeReport } from '../lib/harness.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { focusSt, frozen, implement, rrun } from './risk-s1-lib.mjs';
import { languageFailText } from '../../control-plane/agents/scripts/core/language.mjs';

useCoreRun(runCore);
const RUN = '.agents/runs/LC';
// the T-1 line: the uppercase section labels of the share cards, written unquoted
const LABELS = 'Share card sections: ÖZELLİKLER, GÜNCELLEMELER and İPUÇLARI are shown in upper case.';
const KD = 'nothing durable changed in this synthetic test run';
const AMEND = (/** @type {string} */ scope) => `reason: the QA report snapshot holds unquoted non-English section labels\nfix_scope: ${scope}\nfix_instruction: the qa role writes the QA report again in English and submits it\nauthorized_by: the user said: redo only the QA report\n`;

/**
 * Record a gate (default QA) with a snapshot artifact holding LABELS (the state T-1 reached through the visual-proof path exemption). @param {string} d
 * @param {{ role?: string, focus?: string, report?: string }} [o] @returns {string} the run-relative snapshot
 */
function withLabels(d, o = {}) {
  const role = o.role ?? 'qa'; const report = o.report ?? 'QA_REPORT.md';
  const text = `# ${role} report\n\nVerdict: PASS\n\n${LABELS}\n`;
  const sn = `reports/snapshots/${sha256(text).slice(0, 12)}-${role}-${report.replace(/\//g, '_')}`;
  mkdirSync(path.join(d, RUN, 'reports/snapshots'), { recursive: true });
  writeFileSync(path.join(d, RUN, sn), text);
  const fp = must(d, ['fingerprint', 'LC']).out.replace(/\n+$/, '');
  const f = path.join(tmp('r'), 'result.md');
  writeFileSync(f, `ROLE: ${role}\nTASK: LC\n${o.focus ? `FOCUS: ${o.focus}\n` : ''}RESULT: PASS\nCONFIDENCE: high\nFINGERPRINT: ${fp}\nARTIFACT: ${sn} ${sha256(text)}\n\n| id | severity | path:line | finding | evidence |\n|---|---|---|---|---|\n`);
  must(d, ['record', 'LC', '--file', f], { role });
  return sn;
}
const qaWithLabels = (/** @type {string} */ d) => withLabels(d);

/** Knowledge done, the completion report published (after an amend it has the reopen sections). @param {string} d @param {boolean} amended */
function publish(d, amended) {
  must(d, ['knowledge-done', 'LC', 'not_applicable', KD]);
  writeReport(d, ...(amended ? ['', '## Amendments', 'None.', '', '## Reopen History', 'Reopened once to redo the QA report.'] : []));
  must(d, ['publish-completion-report', 'LC', 'markdown']);
}

/** A COMPLEX standalone run at CODE_DONE, report published, whose QA artifact is the T-1 snapshot; built once per code and copied. */
function published() {
  return copyOf(cached(`a434-446-${codeKey()}`, (work) => {
    const d = project({ topology: 'standalone', layout: 'no' });
    buildState(() => {
      solo(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
      solo(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
      must(d, ['handoff', 'LC', 'IMPLEMENTED']);
      for (const g of pipe(d, 'gates').split(/\s+/).filter(Boolean)) {
        if (g === 'SECRETS') must(d, ['secret-scan', 'LC']);
        else if (g === 'QA') qaWithLabels(d);
        else if (g !== 'VERIFY') gpass(d, g);
      }
      gpass(d, 'VERIFY');
      must(d, ['handoff', 'LC', 'CODE_DONE']);
      publish(d, false);
    });
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  }));
}

/** The run-relative snapshot that is the QA artifact of the fixture. @param {string} d */
const labelSnapshot = (d) => `reports/snapshots/${readdirSync(path.join(d, RUN, 'reports/snapshots')).find((n) => n.endsWith('-qa-QA_REPORT.md'))}`;
/** The gate records (not REOPEN) of a gate. @param {string} d @param {string} g */
const records = (d, g) => readdirSync(path.join(d, RUN, 'gates')).filter((n) => n.endsWith(`-${g}.yaml`)).map((n) => readFileSync(path.join(d, RUN, 'gates', n), 'utf8'));
/** @param {string} t @param {string} k */
const field = (t, k) => (new RegExp(`^${k}: "?([^"\\n]*)"?$`, 'm').exec(t) ?? [])[1] ?? '';

test('AC-1: a QA visual report with unquoted non-English text is refused at submit, as the snapshot DONE would scan', () => {
  const d = rrun('COMPLEX', 'web/index.html', ['', '## UI', '', 'one status badge', 'visual_writes: DB_PATH=:memory:'].join('\n'));
  frozen(d); implement(d, 'web/index.html', '<main></main>');
  mkdirSync(path.join(d, RUN, 'reviews/visual-proof'), { recursive: true });
  writeFileSync(path.join(d, RUN, 'reviews/visual-proof/REPORT.md'), `# visual\n\nNo headless browser in the project.\n\n${LABELS}\n`);
  writeFileSync(path.join(d, RUN, 'reviews/visual-proof/validator.txt'), 'RESULT: UNSUPPORTED\nSUMMARY: no browser tooling\n');
  const r = AS(d, 'qa', ['submit', 'LC', '--focus', 'visual', '--result', 'UNSUPPORTED', '--reason', 'visual-proof skill not installed; no headless browser in the project', '--confidence', 'high', '--artifact', 'reviews/visual-proof/REPORT.md', '--evidence', 'reviews/visual-proof/validator.txt']);
  refused(r, 'a visual report with unquoted non-English labels was recorded', 'holds non-English text');
  assert.match(r.text, /the qa role must rewrite \.agents\/runs\/LC\/reviews\/visual-proof\/REPORT\.md/, `the refusal does not send the qa role to its report: ${r.text}`);
  assert.ok(!existsSync(path.join(d, RUN, 'gates')) || readdirSync(path.join(d, RUN, 'gates')).every((n) => !n.endsWith('-QA.yaml')), 'a QA record was written');
});

test('AC-2, AC-3: DONE names the qa role and the artifact-only amend; the amend needs no code change, reruns QA and SECRETS only and ends in DONE', () => {
  const d = published();
  const sn = labelSnapshot(d);
  const before = readFileSync(path.join(d, RUN, sn));
  const r = A(d, ['handoff', 'LC', 'DONE']);
  refused(r, 'DONE accepted a non-English gate artifact', 'holds non-English text');
  assert.match(r.text, /is the hashed artifact of gates\/[0-9]{3}-QA\.yaml \(gate QA\), written by the qa role: it is never edited in place/, `the role is not named from the record: ${r.text}`);
  assert.ok(!r.text.includes('implementer role must rewrite'), `the implementer is sent to a QA file: ${r.text}`);
  assert.ok(r.text.includes(`fix_scope: ${RUN}/${sn}`) && r.text.includes('| agent.sh amend LC'), `no artifact-only amend offered: ${r.text}`);
  accepted(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${sn}`) }), 'artifact-only amend');
  const reopen = readFileSync(path.join(d, RUN, 'gates', readdirSync(path.join(d, RUN, 'gates')).filter((n) => n.endsWith('-REOPEN.yaml')).pop() ?? ''), 'utf8');
  assert.equal(field(reopen, 'artifact_only'), 'yes'); assert.equal(field(reopen, 'redo'), 'QA:');
  const kept = pipe(d, 'gates').split(' ').filter((g) => g !== 'SECRETS' && g !== 'QA');
  assert.deepEqual(kept, ['REVIEW_SMALL', 'VERIFY'], 'the fixture tier changed');
  for (const g of kept) assert.equal(pipe(d, `gate.${g}`), 'pass', `${g} lost its record`);
  assert.equal(pipe(d, 'gate.QA'), 'missing'); assert.equal(pipe(d, 'gate.SECRETS'), 'missing', 'SECRETS is carried over an amend');
  assert.ok(A(d, ['next', 'LC']).out.includes('next=agent.sh handoff LC IMPLEMENTED'), 'next does not offer IMPLEMENTED');
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED after an artifact-only amend');
  // the proof: the tree at the new IMPLEMENTED is the one every carried gate record judged (no product change got past them)
  const impl = readFileSync(path.join(d, RUN, 'RUN.yaml'), 'utf8').match(/implemented_patch_sha256: "?([0-9a-f]+)/)?.[1];
  for (const g of kept) assert.equal(field(records(d, g).pop() ?? '', 'patch_sha256'), impl, `${g} was judged on another tree`);
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE without the SECRETS rerun', 'required gate SECRETS of LC is missing');
  must(d, ['secret-scan', 'LC']);
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE without the QA rerun', 'required gate QA of LC is missing');
  gpass(d, 'QA');
  accepted(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE'); publish(d, true);
  accepted(A(d, ['handoff', 'LC', 'DONE']), 'DONE after the QA rerun');
  assert.deepEqual(readFileSync(path.join(d, RUN, sn)), before, 'the hashed artifact was edited');
});

test('AC-3: an artifact-only amend lets no tree change through: a product change is refused, a test change ends every carry', () => {
  const d = published();
  const sn = labelSnapshot(d);
  refused(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/PLAN.md`) }), 'a run file that is no gate artifact was accepted', 'not the artifact of a current gate record');
  refused(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${sn},impl.txt`) }), 'a mixed fix_scope was accepted', 'mixes run artifacts');
  accepted(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/${sn}`) }), 'artifact-only amend');
  const p = copyOf(d);
  solo(p, 'GREEN', 'pass', 'impl.txt', 'impl: one more line');
  refused(A(p, ['handoff', 'LC', 'IMPLEMENTED']), 'a product change passed an artifact-only amend', "outside the finding's fix_scope");
  solo(d, 'GREEN', 'pass', 'impl_test.txt', 'test: one more case');
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED with a test change');
  for (const g of ['REVIEW_SMALL', 'VERIFY', 'QA', 'SECRETS']) assert.equal(pipe(d, `gate.${g}`), 'missing', `${g} was carried over a changed tree`);
});

test('AC-4: a run terminated after an amend shows the records before it in summary and report-facts', () => {
  const d = published();
  accepted(A(d, ['amend', 'LC'], { input: 'reason: the share card renders the old title on small screens\nfix_scope: impl.txt\nfix_instruction: render the new title and cover it with a test\nauthorized_by: the user\n' }), 'amend');
  const n = readdirSync(path.join(d, RUN, 'gates')).filter((x) => x.endsWith('-REOPEN.yaml')).pop()?.slice(0, 3);
  assert.equal(pipe(d, 'gate.REVIEW_SMALL'), 'missing');
  must(d, ['terminate', 'LC', 'BLOCKED'], { input: 'reason: the user delivers the change by hand instead\nevidence: amend 0NN reopened the run and the user chose manual delivery\n' });
  const s = A(d, ['summary', 'LC']).out;
  for (const g of ['SECRETS', 'REVIEW_SMALL', 'QA', 'VERIFY']) assert.ok(s.split('\n').includes(`${g}: pass (before amend ${n})`), `summary hides ${g}: ${s}`);
  const f = A(d, ['report-facts', 'LC']).out;
  assert.ok(f.includes(`- Gate REVIEW_SMALL: pass (before amend ${n})`), `report-facts hides REVIEW_SMALL: ${f}`);
});

test('AC-5: after a refused gate submit, a qa DONE records no gate verdict and prints no gate label', () => {
  const d = published();
  writeFileSync(path.join(d, RUN, 'QA_REPORT.md'), '# QA report\n\nVerdict: PASS\n');
  refused(AS(d, 'qa', ['submit', 'LC', '--confidence', 'high', '--findings', 'none', '--artifact', 'QA_REPORT.md', '--agent', 'qa8']), 'a gate result was recorded in CODE_DONE', 'QA gate may only be recorded while handoff state is IMPLEMENTED');
  const r = accepted(AS(d, 'qa', ['submit', 'LC', '--result', 'DONE', '--confidence', 'high', '--findings', 'none', '--agent', 'qa9']), 'qa DONE');
  assert.match(r.out, /submitted: LC qa DONE \(/, `no submit line: ${r.out}`);
  assert.ok(!r.out.includes('gate=QA'), `a task result prints a gate label: ${r.out}`);
  assert.match(readFileSync(path.join(d, '.agents/local/submissions/qa9.status'), 'utf8'), /^gate=$/m, 'the status file carries a gate label');
  assert.equal(records(d, 'QA').length, 1, 'a QA gate record was added');
});

/** The gate records of each focus a gate carries now, as `pipeline` prints them. @param {string} d */
const focusesOf = (d) => [...A(d, ['pipeline', 'LC']).out.matchAll(/^focus\.([A-Z_]*)\.([a-z]*)=.*$/gm)].map((m) => [m[1], m[2]]);

/**
 * A full-tier run (a code path and its test, a config risk focus on REVIEW_RULES) whose REVIEW_RULES artifact is a snapshot holding LABELS, at CODE_DONE, then an ordinary amend of
 * the test file and IMPLEMENTED on the changed test: REVIEW_RULES's own focus is carried by the A200 read-set rule (gateAmendCarry), its config focus is missing. Built once and copied.
 */
function amendedFull() {
  return copyOf(cached(`a434-446-full-${codeKey()}`, (work) => {
    const d = rrun('COMPLEX', 'src/lookup.js src/lookup.test.js .env.example');
    buildState(() => {
      frozen(d); mkdirSync(path.join(d, 'src'), { recursive: true });
      solo(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value', 'impl.txt,impl_test.txt,src/lookup.js,src/lookup.test.js,.env.example');
      writeFileSync(path.join(d, 'src/lookup.js'), 'export const lookup = (m, k) => m.get(k);\n');
      writeFileSync(path.join(d, 'src/lookup.test.js'), 'import { lookup } from "./lookup.js";\n');
      writeFileSync(path.join(d, '.env.example'), 'KEY=\n');
      solo(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value', 'impl.txt,impl_test.txt,src/lookup.js,src/lookup.test.js,.env.example');
      must(d, ['handoff', 'LC', 'IMPLEMENTED']);
      const gates = pipe(d, 'gates').split(/\s+/).filter(Boolean);
      assert.ok(gates.includes('REVIEW_RULES'), `not the full tier: ${gates.join(' ')}`);
      for (const g of gates) {
        if (g === 'SECRETS') must(d, ['secret-scan', 'LC']);
        else if (g === 'REVIEW_RULES') withLabels(d, { role: 'reviewer', focus: 'rules', report: 'reviews/proof-review/rules/REPORT.md' });
        else if (g !== 'VERIFY') gpass(d, g);
      }
      for (const [g, f] of focusesOf(d)) gpass(d, g, { focus: f });
      gpass(d, 'VERIFY');
      must(d, ['handoff', 'LC', 'CODE_DONE']);
      must(d, ['amend', 'LC'], { input: 'reason: the lookup test misses the empty-key case of AC-1\nfix_scope: src/lookup.test.js\nfix_instruction: add the empty-key case to the lookup test\nauthorized_by: the user\n' });
      solo(d, 'GREEN', 'pass', 'src/lookup.test.js', '// the empty key returns undefined', 'impl.txt,impl_test.txt,src/lookup.js,src/lookup.test.js,.env.example');
      must(d, ['handoff', 'LC', 'IMPLEMENTED']);
    });
    cpSync(d, work, { recursive: true });
    rmSync(d, { recursive: true, force: true });
  }));
}

test('review: a record carried over an ordinary amend by the read-set rule is still the current artifact: DONE names the reviewer and the artifact-only amend ends in DONE', () => {
  const d = amendedFull();
  const sn = readdirSync(path.join(d, RUN, 'reports/snapshots')).find((n) => n.endsWith('-reviewer-reviews_proof-review_rules_REPORT.md'));
  for (const g of pipe(d, 'gates').split(/\s+/).filter(Boolean)) {
    if (g === 'REVIEW_RULES' || g === 'VERIFY' || pipe(d, `gate.${g}`) === 'pass') continue;
    if (g === 'SECRETS') must(d, ['secret-scan', 'LC']);
    else gpass(d, g);
  }
  for (const [g, f] of focusesOf(d)) if (focusSt(d, g, f) !== 'pass') gpass(d, g, { focus: f });
  assert.equal(pipe(d, 'gate.REVIEW_RULES'), 'pass', 'the fixture no longer carries REVIEW_RULES over the amend');
  gpass(d, 'VERIFY');
  must(d, ['handoff', 'LC', 'CODE_DONE']); publish(d, true);
  const r = A(d, ['handoff', 'LC', 'DONE']);
  refused(r, 'DONE accepted a non-English carried artifact', 'holds non-English text');
  assert.match(r.text, /gate REVIEW_RULES focus rules\), written by the reviewer role: it is never edited in place/, `the carried record is not named: ${r.text}`);
  assert.ok(!/must rewrite \S*reports\/snapshots\//.test(r.text), `a role is sent to edit a snapshot: ${r.text}`);
  accepted(A(d, ['amend', 'LC'], { input: AMEND(`${RUN}/reports/snapshots/${sn}`) }), 'artifact-only amend of a carried record');
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
  assert.equal(pipe(d, 'gate.REVIEW_RULES'), 'missing', 'the named record is carried again');
  must(d, ['secret-scan', 'LC']); gpass(d, 'REVIEW_RULES');
  accepted(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE'); publish(d, true);
  accepted(A(d, ['handoff', 'LC', 'DONE']), 'DONE after the reviewer rerun');
});

test('review: a gate whose own focus passes but a risk focus is missing after an amend is not shown as a pass before the amend', () => {
  const d = amendedFull();
  assert.equal(focusSt(d, 'REVIEW_RULES', 'config'), 'missing');
  must(d, ['terminate', 'LC', 'BLOCKED'], { input: 'reason: the user delivers the change by hand instead\nevidence: the amend reopened the run and the user chose manual delivery\n' });
  const s = A(d, ['summary', 'LC']).out.split('\n');
  assert.ok(s.includes('REVIEW_RULES: missing'), `the missing config focus is hidden: ${s.filter((l) => l.startsWith('REVIEW_RULES')).join(' ')}`);
});

test('review: a snapshot that is no current gate artifact is never sent to a role for editing', () => {
  assert.ok(!/must rewrite/.test(languageFailText('.agents/runs/LC/reports/snapshots/b0f10ae10d8d-qa-reviews_visual-proof_REPORT.md:24')), 'a snapshot is sent for a rewrite');
});

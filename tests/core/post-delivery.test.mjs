// @ts-check
// A428 (issue 422 AC-3 to AC-5): a QA_PLAN.md scenario observed only on the delivery pull request (GH-50 QA-9: the cache restore read in the log of a re-run of the
// delivery pull request's CI) is marked `stage: post-delivery` at freeze time; the freeze refuses the mark unless its criterion names the delivery pull request; a QA scenario
// correction never adds it; the completion report lists it as pending delivery; `proofline merge` refuses while it has no pass record (the lead's ledger note with the CI run
// id and the log line), refuses on a fail record, and on GitHub checks the run's head and its log. Real runs through the control plane; gh is a fake on the child's PATH (A401).
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { test } from 'node:test';
import { A, AS, accepted, gpass, must, project, rec, refused, newRepo, toCodeDone, writeReport, worker } from '../lib/harness.mjs';
import { Z } from './risk-s1-lib.mjs';
import { joinPath, nodeFake, run, toolRoot } from './run6-lib.mjs';
import { scripts } from './legacy-lib.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { DELIVERY_RECORD, deliveryRecordText, postDeliveryRecords, postDeliveryState, stageProblems, stagedScenarios } from '../../control-plane/agents/scripts/core/postdelivery.mjs';
import { validatePlan } from '../../skills/qa-plan/scripts/validate-qa.mjs';

const RUN = '.agents/runs/LC';
const QA9 = '- QA-2 (AC-1): the cache is restored on the second run\n  input: a re-run of the delivery pull request\'s CI (the ci / verify workflow)\n  expected: both cache steps log `Cache restored from key`\n  execution: auto\n  run: gh run view <id> --log\n  stage: post-delivery';
const NAMES_PR = '  read in the log of a second run of the workflow (a re-run of the delivery pull request)';

/** A STANDARD run before its freeze with the post-delivery scenario; `task` continues AC-1. @param {string} [task] @param {string} [qa] */
const unfrozen = (task = NAMES_PR, qa = QA9) => project({ cls: 'STANDARD', autonomy: 'manual', qaExtra: qa, ...(task !== '' ? { taskExtra: task } : {}) });

test('A428 AC-3/AC-5: the freeze takes a post-delivery mark whose criterion names the delivery pull request, and refuses one whose criterion does not, or another stage', () => {
  accepted(Z(unfrozen(), ['freeze', 'LC']), 'freeze with a criterion that names the delivery pull request');
  refused(Z(unfrozen(''), ['freeze', 'LC']), 'a criterion that does not name the delivery pull request', 'QA-2: marked post-delivery, but AC-1 does not name the delivery pull request');
  refused(Z(unfrozen(NAMES_PR, QA9.replace('stage: post-delivery', 'stage: later')), ['freeze', 'LC']), 'another stage', "'stage: later' is not a stage");
});

test('A428 fix round 1: the mark needs the scenario\'s own input: or run: line to name the delivery pull request\'s CI, a quoted expected log text, and no adversarial category', () => {
  const task = `- AC-1: the login form rejects an empty password (also after the delivery pull request is merged)\n`;
  const sc = (/** @type {string} */ head, /** @type {string} */ body) => `## Acceptance scenarios\n\n${head}\n${body}\n`;
  const ok = '  input: a re-run of the delivery pull request\'s CI\n  expected: the log holds `Cache restored`\n  execution: auto\n  run: gh run view <id> --log\n  stage: post-delivery';
  assert.deepEqual(stageProblems(sc('- QA-3 (AC-1): restore', ok), task), []);
  assert.match(stageProblems(sc('- QA-3 (AC-1): empty password', '  input: x\n  expected: `y`\n  run: z\n  stage: post-delivery'), task).join(), /neither its input: nor its run: line names the delivery pull request's CI/, 'the pd-repro F3 criterion that merely mentions the delivery pull request');
  assert.match(stageProblems(sc('- QA-3 (AC-1): restore', ok.replace('`Cache restored`', 'a restore')), task).join(), /quotes no log text/);
  assert.match(stageProblems(`## Adversarial scenarios\n\n- QA-4 (AC-1) [invalid-input]: restore\n${ok}\n`, task).join(), /an adversarial scenario \(\[invalid-input\]\) runs before delivery/);
});

test('A428 fix round 1: the control plane and validate-qa.mjs read the stage line by one rule: a blank or comment line before it, no space after the colon', () => {
  const task = `# Task\n\n## Acceptance criteria\n\n- AC-1: the second run restores the cache\n${NAMES_PR}\n`;
  const body = '  input: a re-run of the delivery pull request\'s CI\n  expected: the log holds `Cache restored`\n  execution: auto\n  run: gh run view <id> --log';
  const plan = (/** @type {string} */ stage) => `# QA plan: LC\n\n## Acceptance scenarios\n\n- QA-1 (AC-1): restore\n${body}\n${stage}\n\n## Adversarial scenarios\n\nNone applicable: none\n\n## Regression surface\n\n- none\n`;
  for (const [what, stage] of [['a blank line before it', '\n  stage: post-delivery'], ['a comment line before it', '<!-- note -->\n  stage: post-delivery'], ['no space after the colon', '  stage:post-delivery'], ['a prose line before it', 'a note\n  stage: post-delivery']]) {
    const t = plan(stage);
    const v = validatePlan(t, task);
    assert.deepEqual(stagedScenarios(t).map((x) => x.id), v.postDelivery, `${what}: the two readers differ`);
    assert.deepEqual(v.postDelivery, ['QA-1'], what);
  }
});

test('A428 AC-5: a scenario is never marked post-delivery after the freeze: the QA scenario correction refuses the mark and the plan stays as frozen', () => {
  const qa13 = '- QA-13 (AC-1): the cache is restored\n  input: a second run\n  expected: a restore line\n  execution: auto\n  run: node --test impl_test.txt';
  const d = project({ topology: 'orchestrated', cls: 'STANDARD', qaExtra: qa13, taskExtra: NAMES_PR });
  worker(d, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker(d, 'GREEN', 'pass', 'impl.txt', 'impl: lookup returns the stored value');
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  rec(d, 'QA', 'FAIL', ['QA-1|blocking|impl.txt:1|QA-13 not run: the restore needs a re-run of the delivery pull request|ran: nothing']);
  const frozen = readFileSync(path.join(d, RUN, 'QA_PLAN.md'), 'utf8');
  mkdirSync(path.join(d, RUN, 'scratch'), { recursive: true });
  writeFileSync(path.join(d, RUN, 'scratch/QA_PLAN.md'), frozen.replace('  run: node --test impl_test.txt', '  run: node --test impl_test.txt\n  stage: post-delivery'));
  refused(AS(d, 'qa', ['submit', 'LC', '--correct-scenario', 'QA-13', '--report', `${RUN}/scratch/QA_PLAN.md`, '--reason', 'the restore can only be read on a re-run of the delivery pull request', '--agent', 'qc1']),
    'a post-delivery mark after the freeze', 'keeps its stage: line; a scenario is marked post-delivery only when the QA plan is frozen');
  assert.equal(readFileSync(path.join(d, RUN, 'QA_PLAN.md'), 'utf8'), frozen);
});

// The control plane does not check that a QA scenario ran (limits A428.4): the gate passes here because QA records PASS; what A428 adds is the report line.
test('A428 AC-3: the completion report must list the post-delivery scenario as pending delivery', () => {
  const d = project({ topology: 'orchestrated', cls: 'STANDARD', qaExtra: QA9, taskExtra: NAMES_PR });
  toCodeDone(d);
  must(d, ['knowledge-done', 'LC', 'not_applicable', 'nothing durable changed in this synthetic test run']);
  writeReport(d);
  refused(A(d, ['publish-completion-report', 'LC', 'markdown']), 'a report that does not list QA-2', "does not list the post-delivery scenario(s) QA-2 as pending delivery");
  writeReport(d, '- QA-2: pending-delivery; proofline merge checks it on the delivery pull request (CI run id and log line)');
  accepted(A(d, ['publish-completion-report', 'LC', 'markdown']), 'the report that lists QA-2 as pending delivery');
  // the record the merge reads is the lead's ledger note, as ledger-note writes it
  must(d, ['ledger-note', 'LC', `post-delivery QA-2 pass run=47300000002: ${LINE}`]);
  const ctx = new Context({ env: { ...process.env }, cwd: d, stdout: { write() {} }, stderr: { write() {} } }, `${d}/.agents/scripts/agent.sh`);
  assert.deepEqual([...postDeliveryRecords(ctx, path.join(d, RUN))], [['QA-2', { result: 'pass', run: '47300000002', line: LINE }]]);
  assert.deepEqual(postDeliveryState(ctx, path.join(d, RUN)), { open: [], passed: [{ id: 'QA-2', run: '47300000002', line: LINE, expect: ['Cache restored from key'] }] });
  // what the deliver merge step keeps for proofline merge
  assert.deepEqual(JSON.parse(String(deliveryRecordText(ctx, path.join(d, RUN)))).scenarios, [{ id: 'QA-2', expect: ['Cache restored from key'] }]);
});

// ---- the merge ------------------------------------------------------------------------------------------------------------------------------------------
const core = `${scripts}/proofline-core.mjs`;
const SHA = 'a'.repeat(40);
const LINE = 'Cache restored from key: npm-Linux-9f2c';
const PLAN = `# QA plan\n\n- QA-1 (AC-1): the workflow caches\n  input: a run\n  expected: a save line\n  execution: auto\n  run: gh run view\n${QA9.replace('QA-2', 'QA-9')}\n`;
/** The fake gh: the pull request, checks green, `run view` from runs.json (head and log per run id). @param {string} st */
const ghSource = (st) => `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const st = ${JSON.stringify(st)}; const a = process.argv.slice(2); const all = a.join(' ');
appendFileSync(st + '/gh.calls', all + '\\n');
const out = (s) => { process.stdout.write(s); process.exit(0); };
if (a[0] === '--version') out('gh version 2\\n');
if (all.startsWith('pr view') && all.includes('statusCheckRollup')) out(JSON.stringify({ number: 50, state: 'OPEN', isDraft: false, headRefOid: ${JSON.stringify(SHA)}, baseRefName: 'main', headRefName: 'task/GH-50', statusCheckRollup: [{ __typename: 'CheckRun', name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS' }] }));
if (all.startsWith('pr view')) out(JSON.stringify({ headRefOid: ${JSON.stringify(SHA)} }));
if (all.startsWith('pr checks')) { process.stderr.write("no required checks reported on the 'main' branch\\n"); process.exit(1); }
if (all.startsWith('pr merge')) { appendFileSync(st + '/merge.log', all + '\\n'); process.exit(0); }
if (a[0] === 'run' && a[1] === 'view') {
  const runs = existsSync(st + '/runs.json') ? JSON.parse(readFileSync(st + '/runs.json', 'utf8')) : {};
  const r = runs[a[2]]; if (!r) { process.stderr.write('run not found\\n'); process.exit(1); }
  if (a.includes('--log')) out(r.log); out(JSON.stringify({ headSha: r.head }));
}
process.exit(1);
`;
/** A ledger row in the grammar of ledgerAppend. @param {number} seq @param {string} event @param {string} detail */
const row = (seq, event, detail) => `seq=${seq} prev=x event=${event} role=lead from=DONE to=DONE digest=d ts=2026-12-04T10:00:00Z epoch=1 detail=${detail}`;

/**
 * A delivered run GH-50 (PR record 50) whose frozen QA plan has QA-9 post-delivery; NOTES are its ledger notes. With `record` the delivery folder holds the
 * POST_DELIVERY file the deliver pr step writes; `noPr`: the merge step never ran (no PR record), `branch`: the pr step's BRANCH file, `taskBranch`: the run's
 * repository.task_branch. @param {string[]} notes @param {{ record?: boolean, noPr?: boolean, branch?: string, taskBranch?: string }} [o]
 */
function delivered(notes, o = {}) {
  const dir = realpathSync.native(newRepo());
  const r = path.join(dir, '.agents/runs/GH-50');
  mkdirSync(r, { recursive: true });
  writeFileSync(path.join(r, 'TASK.md'), `# Task: GH-50\n\n## Acceptance criteria\n\n- AC-1: the second run restores the cache\n${NAMES_PR}\n`);
  writeFileSync(path.join(r, 'QA_PLAN.md'), PLAN);
  writeFileSync(path.join(r, 'RUN.yaml'), `${o.taskBranch ? `repository:\n  task_branch: ${o.taskBranch}\n` : ''}freeze:\n  qa_plan_sha256: "${createHash('sha256').update(PLAN).digest('hex')}"\nhandoff:\n  state: DONE\n`);
  writeFileSync(path.join(r, 'LEDGER.log'), `${notes.map((n, i) => row(300 + i, 'note', n)).join('\n')}\n`);
  mkdirSync(path.join(dir, '.agents/local/deliver/GH-50'), { recursive: true });
  if (!o.noPr) writeFileSync(path.join(dir, '.agents/local/deliver/GH-50/PR'), '50\n');
  if (o.branch) writeFileSync(path.join(dir, '.agents/local/deliver/GH-50/BRANCH'), `${o.branch}\n`);
  if (o.record) {
    const ctx = new Context({ env: { ...process.env }, cwd: dir, stdout: { write() {} }, stderr: { write() {} } }, `${dir}/.agents/scripts/agent.sh`);
    writeFileSync(path.join(dir, '.agents/local/deliver/GH-50', DELIVERY_RECORD), String(deliveryRecordText(ctx, r)));
  }
  const st = path.join(toolRoot, `pd-${path.basename(dir)}`);
  const bin = path.join(st, 'bin');
  mkdirSync(bin, { recursive: true });
  if (process.platform === 'win32') nodeFake(bin, 'gh', ghSource(st));
  else { writeFileSync(path.join(st, 'gh.mjs'), ghSource(st)); writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(st, 'gh.mjs')}" "$@"\n`); chmodSync(path.join(bin, 'gh'), 0o755); }
  return {
    dir, run: r,
    runs: (/** @type {Record<string, { head: string, log: string }>} */ x) => writeFileSync(path.join(st, 'runs.json'), JSON.stringify(x)),
    merge: () => run(dir, process.execPath, [core, 'cli', 'merge', '50'], { PATH: joinPath(bin, process.env.PATH), PROOFLINE_PLATFORM: 'github' }),
    /** The same merge on GitLab: a glab that answers only --version (the refusal comes before any other call). */
    mergeGlab: () => {
      if (process.platform === 'win32') nodeFake(bin, 'glab', "if (process.argv[2] === '--version') { console.log('glab 1.40'); process.exit(0); } process.exit(1);");
      else { writeFileSync(path.join(bin, 'glab'), '#!/bin/sh\n[ "$1" = --version ] && { echo "glab 1.40"; exit 0; }\nexit 1\n'); chmodSync(path.join(bin, 'glab'), 0o755); }
      return run(dir, process.execPath, [core, 'cli', 'merge', '50'], { PATH: joinPath(bin, process.env.PATH), PROOFLINE_PLATFORM: 'gitlab' });
    },
    merged: () => existsSync(path.join(st, 'merge.log')),
    done: () => { rmSync(dir, { recursive: true, force: true }); rmSync(st, { recursive: true, force: true }); },
  };
}
const LOG = `verify\tRestore cache\t2026-12-04T09:58:01Z ${LINE}\nverify\tRestore pw\t2026-12-04T09:58:02Z Cache restored from key: pw-Linux\nverify\tRestore old\t2026-12-04T09:58:03Z Cache not found for input keys: npm-Linux\nverify\tRestore old\t2026-12-04T09:58:04Z Warning: Cache restored from key npm-Linux was not used\n`;

test('A428 AC-4: the GH-50 replay: the merge is refused naming QA-9 until its pass record; a fail record refuses too; the pass record is checked against the run\'s head and log', () => {
  /** @type {Array<[string, string[], Record<string, { head: string, log: string }>, RegExp | null]>} */
  const cases = [
    ['no record', [], {}, /REFUSED: GH-50 has post-delivery scenario\(s\) of its QA plan without a pass record: QA-9 is pending delivery and has no record/],
    ['a fail record', [`post-delivery QA-9 fail run=47300000001: ${LINE}`], {}, /QA-9 failed after delivery \(run 47300000001/],
    ['a pass record followed by a fail record', [`post-delivery QA-9 pass run=47300000001: ${LINE}`, `post-delivery QA-9 fail run=47300000002: no restore`], {}, /QA-9 failed after delivery/],
    ['a note without the run id', [`post-delivery QA-9 pass: ${LINE}`], {}, /QA-9 is pending delivery and has no record/],
    ['a pass record whose run is on another head', [`post-delivery QA-9 pass run=47300000001: ${LINE}`], { 47300000001: { head: 'b'.repeat(40), log: LOG } }, /CI run 47300000001 ran on b{40}, not on the head a{40} of pull request 50/],
    ['a pass record whose line is not in the log', [`post-delivery QA-9 pass run=47300000001: Cache restored from key: other`], { 47300000001: { head: SHA, log: LOG } }, /the log of CI run 47300000001 has no line that is the recorded line/],
    ['a pass record whose line is only a part of a log line (pd-repro F2)', [`post-delivery QA-9 pass run=47300000001: Cache restored from key`], { 47300000001: { head: SHA, log: LOG } }, /has no line that is the recorded line "Cache restored from key"/],
    ['a pass record whose whole log line lacks the expected text', [`post-delivery QA-9 pass run=47300000001: Cache not found for input keys: npm-Linux`], { 47300000001: { head: SHA, log: LOG } }, /is not and does not start with a text its expected: line quotes \(`Cache restored from key`\)/],
    ['a whole log line that only mentions the expected text (pd-repro F2b)', [`post-delivery QA-9 pass run=47300000001: Warning: Cache restored from key npm-Linux was not used`], { 47300000001: { head: SHA, log: LOG } }, /is not and does not start with a text its expected: line quotes/],
    ['a pass record on the failed run itself', [`post-delivery QA-9 fail run=47300000002: no restore`, `post-delivery QA-9 pass run=47300000002: ${LINE}`], { 47300000002: { head: SHA, log: LOG } }, /names run 47300000002, not a run later than the failed run 47300000002/],
    ['a pass record on an earlier run than the failed one', [`post-delivery QA-9 fail run=47300000002: no restore`, `post-delivery QA-9 pass run=47300000001: ${LINE}`], { 47300000001: { head: SHA, log: LOG } }, /not a run later than the failed run 47300000002/],
    ['a pass record whose run cannot be read', [`post-delivery QA-9 pass run=47300000009: ${LINE}`], {}, /CI run 47300000009 cannot be read/],
    ['a pass record after a fail record', [`post-delivery QA-9 fail run=47300000001: no restore`, `post-delivery QA-9 pass run=47300000002: ${LINE}`], { 47300000002: { head: SHA, log: LOG } }, null],
    ['the pass record of GH-50', [`post-delivery QA-9 pass run=47300000002: ${LINE}`], { 47300000002: { head: SHA, log: LOG } }, null],
  ];
  for (const [what, notes, runs, why] of cases) {
    const t = delivered(notes);
    try {
      t.runs(runs);
      const r = t.merge();
      if (why === null) {
        assert.equal(r.status, 0, `${what}: ${r.text}`);
        assert.ok(t.merged(), what);
        assert.match(r.out, /post-delivery scenario QA-9 passed in CI run 4730000000\d of the head/, what);
      } else {
        assert.equal(r.status, 1, `${what}: ${r.text}`);
        assert.match(r.err, why, what);
        assert.ok(!t.merged(), `${what}: merged`);
      }
    } finally { t.done(); }
  }
});

test('A428 fix round 1: a run folder or QA plan removed before the merge refuses it (pd-repro F1, F1b), with and without the delivery\'s record', () => {
  /** @type {Array<[string, boolean, (t: ReturnType<typeof delivered>) => void, RegExp]>} */
  const cases = [
    ['the run folder removed, no record', false, (t) => rmSync(t.run, { recursive: true, force: true }), /the run folder .* cannot be read/],
    ['the run folder removed, the record kept', true, (t) => rmSync(t.run, { recursive: true, force: true }), /the frozen QA plan of the delivery \(QA_PLAN\.md\) is gone/],
    ['QA_PLAN.md removed, no record', false, (t) => rmSync(path.join(t.run, 'QA_PLAN.md')), /QA_PLAN\.md is not the frozen QA plan/],
    ['QA_PLAN.md removed, the record kept', true, (t) => rmSync(path.join(t.run, 'QA_PLAN.md')), /the frozen QA plan of the delivery \(QA_PLAN\.md\) is gone/],
    ['QA_PLAN.md changed and rebound, the record kept', true, (t) => { writeFileSync(path.join(t.run, 'QA_PLAN.md'), PLAN.replace('  stage: post-delivery\n', '')); writeFileSync(path.join(t.run, 'RUN.yaml'), `freeze:\n  qa_plan_sha256: "${createHash('sha256').update(readFileSync(path.join(t.run, 'QA_PLAN.md'))).digest('hex')}"\n`); }, /the post-delivery record .* does not name the frozen QA plan's hash/],   // round 2: the record is checked against the rebound freeze hash
  ];
  for (const [what, record, change, why] of cases) {
    const t = delivered([`post-delivery QA-9 pass run=47300000002: ${LINE}`], { record });   // a valid pass note: only the removal refuses
    try {
      t.runs({ 47300000002: { head: SHA, log: LOG } });
      change(t);
      const r = t.merge();
      assert.equal(r.status, 1, `${what}: ${r.text}`);
      assert.match(r.err, why, what);
      assert.ok(!t.merged(), `${what}: merged`);
    } finally { t.done(); }
  }
  // the record with its pass note merges as before
  const t = delivered([`post-delivery QA-9 pass run=47300000002: ${LINE}`], { record: true });
  try { t.runs({ 47300000002: { head: SHA, log: LOG } }); const r = t.merge(); assert.equal(r.status, 0, r.text); assert.ok(t.merged()); } finally { t.done(); }
});

test('A428 AC-4: a QA plan changed after the freeze refuses the merge; a delivery without a post-delivery scenario merges as before', () => {
  const t = delivered([]);
  try {
    writeFileSync(path.join(t.run, 'QA_PLAN.md'), PLAN.replace('  stage: post-delivery\n', ''));
    const r = t.merge();
    assert.equal(r.status, 1, r.text);
    assert.match(r.err, /QA_PLAN\.md is not the frozen QA plan/);
    writeFileSync(path.join(t.run, 'RUN.yaml'), `freeze:\n  qa_plan_sha256: "${createHash('sha256').update(readFileSync(path.join(t.run, 'QA_PLAN.md'))).digest('hex')}"\n`);
    const ok = t.merge();
    assert.equal(ok.status, 0, ok.text);
    assert.ok(t.merged());
  } finally { t.done(); }
});

test('A428 round 2: a merge without the deliver merge step (no PR record) finds the delivery by its branch and checks it (pd-repro F4); an edited record is refused (F5)', () => {
  /** @type {Array<[string, string[], Parameters<typeof delivered>[1], RegExp | null]>} */
  const cases = [
    ['the pr step\'s BRANCH file, no record', [], { noPr: true, branch: 'task/GH-50', record: true }, /pull request 50 \(branch task\/GH-50\) has no PR record of a delivery, and GH-50: QA-9 is pending delivery and has no record/],
    ['the run\'s task_branch, no record', [], { noPr: true, taskBranch: 'task/GH-50' }, /\(branch task\/GH-50\) has no PR record of a delivery, and GH-50: QA-9 is pending delivery/],
    ['the pr step\'s BRANCH file and a pass record', [`post-delivery QA-9 pass run=47300000002: ${LINE}`], { noPr: true, branch: 'task/GH-50', record: true }, null],
    ['another branch merges as before', [], { noPr: true, branch: 'task/GH-51', record: true }, null],
  ];
  for (const [what, notes, o, why] of cases) {
    const t = delivered(notes, o);
    try {
      t.runs({ 47300000002: { head: SHA, log: LOG } });
      const r = t.merge();
      if (why === null) { assert.equal(r.status, 0, `${what}: ${r.text}`); assert.ok(t.merged(), what); }
      else { assert.equal(r.status, 1, `${what}: ${r.text}`); assert.match(r.err, why, what); assert.ok(!t.merged(), `${what}: merged`); }
    } finally { t.done(); }
  }
  for (const [what, body, why] of /** @type {Array<[string, string, RegExp]>} */ ([
    ['emptied (F5)', JSON.stringify({ qa_plan_sha256: '', scenarios: [] }), /does not name the frozen QA plan's hash/],
    ['scenarios removed, hash kept', JSON.stringify({ qa_plan_sha256: createHash('sha256').update(PLAN).digest('hex'), scenarios: [] }), /does not hold the post-delivery scenarios of the frozen QA plan/],
  ])) {
    const t = delivered([], { record: true });
    try {
      writeFileSync(path.join(t.dir, '.agents/local/deliver/GH-50', DELIVERY_RECORD), body);
      const r = t.merge();
      assert.equal(r.status, 1, `${what}: ${r.text}`); assert.match(r.err, why, what); assert.ok(!t.merged(), what);
    } finally { t.done(); }
  }
});

test('A428 round 3: on GitLab a merge without a PR record is refused while any delivery with a BRANCH file has an open post-delivery scenario (limits A428.2)', () => {
  const t = delivered([], { noPr: true, branch: 'task/GH-50', record: true });
  try {
    const r = t.mergeGlab();
    assert.equal(r.status, 1, r.text);
    assert.match(r.err, /pull request 50 has no PR record of a delivery, and GH-50: QA-9 is pending delivery .*proofline cannot tell which delivery it is/);
  } finally { t.done(); }
});

// @ts-check
// batch-cover (A157, A200, A225): the batch approval stands in for the plan, delivery and mutation-budget approvals of the tasks it lists, and for nothing else.
// The scenarios of the former batch-test.sh that prove the limits (kinds, role, task outside the batch, CRITICAL after the start), the cap of the mutation budget
// and the delivery cover (one approval per pending step, the same delivery hash, accepted by deliver-step). Criteria: invariants 3 and 6 (approvals come from the
// user's message; in doubt the safe side wins).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, renameSync, rmdirSync } from 'node:fs';
import { test } from 'node:test';
import { A, AB, say, appendFileSync, batchApprove, coverProject, fakes, gOk, read, readIf, sh, verbs, path, has, writeFileSync, mktask } from './batch-lib.mjs';
import { buildState, finishDone, installGithooks, scaffold, toCodeDone, useCoreRun } from '../lib/harness.mjs';
import { run } from '../../control-plane/agents/scripts/proofline-core.mjs';

useCoreRun(run);

/** @param {{ status: number|null, text: string }} r @param {string} what @param {string} [msg] */
function refused(r, what, msg) {
  assert.notEqual(r.status, 0, `${what}: the command succeeded\n${r.text}`);
  if (msg !== undefined) assert.ok(r.text.includes(msg), `${what}: rejected for another reason: ${r.text.trim().split('\n').pop()}`);
}
const count = (/** @type {string} */ d) => { try { return readdirSync(d).length; } catch { return 0; } };
/** A scaffolded run LC, a planned and approved batch of LC. @param {string} [flags] @param {string} [topo] */
function coverSetup(flags = '', topo = undefined) {
  const F = fakes();
  const dir = topo === undefined ? coverProject(flags) : coverProject(flags, topo);
  const p = AB(F, dir, ['batch-plan', 'all']);
  assert.equal(p.status, 0, `batch-plan failed: ${p.text}`);
  batchApprove(dir);
  return { F, dir };
}
const mbPlan = (/** @type {string} */ dir, /** @type {number} */ n) => {
  let t = '\n## Tests\n\n'; for (let i = 1; i <= n; i++) t += `- AC-${i}: criterion\n`;
  appendFileSync(`${dir}/.agents/runs/LC/PLAN.md`, t);
};

test('batch-cover covers only plan, delivery and mutation_budget; it is lead-only, bound to the batch, and the covered plan approval lets freeze pass (sc_cover_limits)', () => {
  const { F, dir } = coverSetup();
  const ad = `${dir}/.agents/runs/LC/approvals`;
  A(dir, ['request-approval', 'LC', 'plan']);
  const n0 = count(ad);
  for (const k of ['waive:F-1', 'scope', 'reopen:LC', 'budget', 'rule:L-1', 'destructive', 'single_step', 'report', 'commit', 'push', 'merge', 'cleanup', 'batch']) {
    refused(AB(F, dir, ['batch-cover', 'LC', k]), `batch-cover ${k}`, 'not covered by the batch approval');
  }
  assert.equal(count(ad), n0, 'a refused batch-cover wrote an approval file');
  refused(AB(F, dir, ['batch-cover', 'NOPE', 'plan']), 'batch-cover for a task outside the batch');
  refused(AB(F, dir, ['batch-cover', 'LC', 'plan'], { role: 'reviewer' }), 'batch-cover without a lead');
  refused(AB(F, dir, ['batch-plan', 'all'], { role: 'reviewer' }), 'reviewer batch-plan', 'command denied');
  refused(AB(F, dir, ['batch-cover', 'LC', 'plan'], { role: 'implementer' }), 'implementer batch-cover', 'command denied');
  refused(AB(F, dir, ['batch-cover', 'LC'], {}), 'batch-cover without a kind', 'usage: agent.sh batch-cover');
  // waiver and scope still need their own approval: the request exists, the batch does not answer it
  A(dir, ['request-approval', 'LC', 'scope']);
  refused(AB(F, dir, ['batch-cover', 'LC', 'scope']), 'batch-cover scope');
  assert.equal(readdirSync(ad).filter((x) => /^[0-9]{3}-scope\.yaml$/.test(x)).length, 0, 'scope got an approval from the batch');
  // plan: recorded as the user's approval; freeze accepts it
  refused(verbs(dir, 'A freeze LC'), 'freeze before any approval');
  const c = AB(F, dir, ['batch-cover', 'LC', 'plan']);
  assert.equal(c.status, 0, `batch-cover plan refused: ${c.text}`);
  assert.match(c.out, /batch approval recorded: LC plan/);
  const pf = readdirSync(ad).filter((x) => /^[0-9]{3}-plan\.yaml$/.test(x)).sort().pop() ?? '';
  const body = read(`${ad}/${pf}`);
  assert.ok(/^via_batch:/m.test(body) && /^source:\s*"?batch"?/m.test(body) && /^consumed:\s*"?false"?/m.test(body) && /^answered_by:\s*"?user"?/m.test(body), `covered plan approval: ${body}`);
  assert.equal(verbs(dir, 'A freeze LC >/dev/null').status, 0, 'freeze did not accept the covered plan approval');
  refused(AB(F, dir, ['batch-cover', 'LC', 'plan']), 'second cover of a consumed plan request');
});

test('the mutation budget: a need above the cap is refused at cover, raise-budget above the cap is refused for a batch approval, within the cap it works (sc_mutation_cap)', () => {
  let { F, dir } = coverSetup();
  let ad = `${dir}/.agents/runs/LC/approvals`;
  mbPlan(dir, 45); A(dir, ['request-approval', 'LC', 'mutation_budget']);
  refused(AB(F, dir, ['batch-cover', 'LC', 'mutation_budget']), 'batch-cover mutation_budget over the cap (45 > 40)', 'above the batch cap 40');
  assert.equal(readdirSync(ad).filter((x) => /-mutation_budget\.yaml$/.test(x) && !/request/.test(x)).length, 0, 'an over-cap mutation budget was covered');
  refused(A(dir, ['raise-budget', 'LC', '45']), 'raise-budget without an approval');
  // under the cap: covered, the approval stores the cap, and raise-budget stops at the cap
  ({ F, dir } = coverSetup());
  ad = `${dir}/.agents/runs/LC/approvals`;
  mbPlan(dir, 35); A(dir, ['request-approval', 'LC', 'mutation_budget']);
  const c = AB(F, dir, ['batch-cover', 'LC', 'mutation_budget']);
  assert.equal(c.status, 0, `a mutation budget of 35 criteria (cap 40) was refused: ${c.text}`);
  const mf = readdirSync(ad).filter((x) => /^[0-9]{3}-mutation_budget\.yaml$/.test(x)).sort().pop() ?? '';
  const body = read(`${ad}/${mf}`);
  assert.ok(/^via_batch:/m.test(body) && /^cap:\s*"?40"?/m.test(body), `covered budget approval lacks via_batch or cap 40: ${body}`);
  refused(A(dir, ['raise-budget', 'LC', '41']), 'raise-budget above the cap with a batch approval (41 > 40)');
  assert.equal(readIf(`${dir}/.agents/runs/LC/mutation_budget`), '', 'the mutation budget was raised above the cap');
  assert.equal(A(dir, ['raise-budget', 'LC', '35']).status, 0, 'raise-budget to 35 (<= cap) with the covered approval was refused');
  assert.equal(read(`${dir}/.agents/runs/LC/mutation_budget`).trim(), '35');
});

test('a task classified CRITICAL after the batch started is not covered (sc_late_critical)', () => {
  const { F, dir } = coverSetup();
  A(dir, ['request-approval', 'LC', 'plan']);
  const run = `${dir}/.agents/runs/LC/RUN.yaml`;
  appendFileSync(run, ''); // keep the file; the class is rewritten in place
  sh(dir, 'sed', ['-i.bak', 's/^  classification: .*/  classification: CRITICAL/', run]);
  const n0 = count(`${dir}/.agents/runs/LC/approvals`);
  refused(AB(F, dir, ['batch-cover', 'LC', 'plan']), 'batch-cover for a run classified CRITICAL after the batch started', 'CRITICAL');
  assert.equal(count(`${dir}/.agents/runs/LC/approvals`), n0, 'an approval was written for a CRITICAL run');
});

test('batch-cover delivery: one approval per pending delivery step, the same delivery hash, accepted by deliver-step (sc_cover_delivery)', () => {
  const { F, dir } = coverSetup('SC_BRANCH=1', 'orchestrated');
  const r = verbs(dir, 'to_code_done orchestrated');
  assert.equal(r.status, 0, r.text);
  gOk(dir, ['remote', 'add', 'origin', 'https://github.com/acme/app.git']);
  const hd = installGithooks(dir);
  gOk(dir, ['config', 'core.hooksPath', hd]);
  assert.equal(verbs(dir, 'finish_done').status, 0);
  const dp = AB(F, dir, ['deliver-plan', 'LC']);
  assert.equal(dp.status, 0, `deliver-plan refused: ${dp.text}`);
  refused(AB(F, dir, ['deliver-step', 'LC', 'commit']), 'a step before any approval', 'no unconsumed commit approval');
  const c = AB(F, dir, ['batch-cover', 'LC', 'delivery']);
  assert.equal(c.status, 0, `batch-cover delivery refused: ${c.text}`);
  for (const k of ['commit', 'push', 'pr', 'merge', 'cleanup']) {
    const f = readdirSync(`${dir}/.agents/runs/LC/approvals`).filter((x) => new RegExp(`^[0-9]{3}-${k}\\.yaml$`).test(x)).sort().pop();
    assert.ok(f, `no ${k} approval from the delivery cover`);
    const b = read(`${dir}/.agents/runs/LC/approvals/${f}`);
    assert.ok(/^delivery:/m.test(b) && /^via_batch:/m.test(b), `${k} approval lacks delivery: or via_batch: ${b}`);
  }
  const step = AB(F, dir, ['deliver-step', 'LC', 'commit']);
  assert.equal(step.status, 0, step.text);
  assert.doesNotMatch(step.out, /^folder:/m);
  void has;
});

/** Move the scaffolded run into a real task worktree. @param {string} dir */
function moveRun(dir) {
  const w = A(dir, ['worktree-add', 'LC']);
  assert.equal(w.status, 0, w.text);
  const wt = path.join(dir, '.agents/local/worktrees/LC');
  mkdirSync(`${wt}/.agents/runs`, { recursive: true });
  renameSync(`${dir}/.agents/runs/LC`, `${wt}/.agents/runs/LC`);
  return wt;
}

for (const inWorktree of [false, true]) {
  const where = inWorktree ? 'worktree cwd' : 'main cwd';

  test(`main launcher covers a worktree plan from ${where}`, () => {
    const { dir } = coverSetup();
    const wt = moveRun(dir);
    const run = `${wt}/.agents/runs/LC`;
    assert.equal(A(wt, ['request-approval', 'LC', 'plan']).status, 0);
    const c = mainCover(dir, inWorktree ? wt : dir, 'plan');
    assert.equal(c.status, 0, c.text);
    const approval = readdirSync(`${run}/approvals`).find((name) => /^\d+-plan\.yaml$/.test(name));
    assert.ok(approval);
    assert.match(read(`${run}/approvals/${approval}`), /^via_batch:/m);
    assert.equal(count(`${dir}/.agents/runs`), 0);
    assert.equal(has(`${wt}/.agents/local/batch`), false);
  });
}

test('main launcher covers worktree delivery from worktree cwd', () => {
  const { dir } = coverSetup();
  const wt = moveRun(dir);
  const delivery = `${wt}/.agents/local/deliver/LC`;
  const summary = 'Delivery fixture for LC\n';
  mkdirSync(delivery, { recursive: true });
  writeFileSync(`${delivery}/SUMMARY.md`, summary);
  const request = A(wt, ['request-approval', 'LC', 'commit']);
  assert.equal(request.status, 0, request.text);
  const ad = `${wt}/.agents/runs/LC/approvals`;
  const pending = readdirSync(ad).find((name) => /^\d+-request-commit\.yaml$/.test(name));
  assert.ok(pending);
  const hash = createHash('sha256').update(summary).digest('hex');
  appendFileSync(`${ad}/${pending}`, `delivery: "${hash}"\n`);
  const c = mainCover(dir, wt, 'delivery');
  assert.equal(c.status, 0, c.text);
  const approval = readdirSync(ad).find((name) => /^\d+-commit\.yaml$/.test(name));
  assert.ok(approval);
  assert.ok(read(`${ad}/${approval}`).includes(`delivery: "${hash}"`));
  assert.match(read(`${ad}/${approval}`), /^via_batch:/m);
  assert.equal(count(`${dir}/.agents/runs`), 0);
  assert.equal(has(`${wt}/.agents/local/batch`), false);
});

test('main launcher covers and prints the worktree delivery commit from main cwd', () => {
  const { F, dir } = coverSetup();
  renameSync(`${dir}/.agents/runs/LC`, `${dir}/.agents/local/original-run`);
  const added = A(dir, ['worktree-add', 'LC']);
  assert.equal(added.status, 0, added.text);
  const wt = path.join(dir, '.agents/local/worktrees/LC');
  buildState(() => {
    scaffold({ dir: wt, branch: true });
    toCodeDone(wt);
    finishDone(wt);
  });
  gOk(dir, ['remote', 'add', 'origin', 'https://github.com/acme/app.git']);
  gOk(dir, ['config', 'core.hooksPath', installGithooks(dir)]);
  const next = AB(F, dir, ['batch-next']);
  assert.match(next.out, /^NEXT: deliver LC .* in \.agents\/local\/worktrees\/LC/m);
  const plan = AB(F, dir, ['deliver-plan', 'LC']);
  assert.equal(plan.status, 0, plan.text);
  assert.match(AB(F, dir, ['batch-next']).out, /^NEXT: cover LC delivery .* in \.agents\/local\/worktrees\/LC/m);
  const covered = mainCover(dir, dir, 'delivery');
  assert.equal(covered.status, 0, covered.text);
  writeFileSync(`${dir}/lead-staged.txt`, 'lead staging\n');
  gOk(dir, ['add', 'lead-staged.txt']);
  writeFileSync(`${dir}/lead-unstaged.txt`, 'lead work\n');
  const mainHead = gOk(dir, ['rev-parse', 'HEAD']);
  const mainIndex = gOk(dir, ['ls-files', '--stage']);
  const step = AB(F, dir, ['deliver-step', 'LC', 'commit']);
  assert.equal(step.status, 0, step.text);
  const [folder] = step.out.split('\n');
  const named = /^folder: (".*") \(the worktree of LC:/.exec(folder)?.[1];
  assert.ok(named, step.out);
  const cwd = JSON.parse(named);
  assert.equal(gOk(cwd, ['rev-parse', '--show-toplevel']), gOk(wt, ['rev-parse', '--show-toplevel']));
  const commands = step.out.split('\n').filter((line) => line.startsWith('run: ')).map((line) => line.slice(5));
  assert.ok(commands.includes('git add -f -A --pathspec-from-file=.agents/local/deliver/LC/COMMIT_PATHS --pathspec-file-nul'), step.out);
  assert.ok(!commands.includes('git add -A'), 'the commit step stages everything');
  assert.ok(commands.includes('git commit -F .agents/local/deliver/LC/COMMIT_MSG'));
  for (const command of commands) {
    const result = sh(cwd, 'sh', ['-c', command]);
    assert.equal(result.status, 0, result.text);
  }
  assert.equal(gOk(wt, ['log', '-1', '--format=%B']).trimEnd(), read(`${wt}/.agents/local/deliver/LC/COMMIT_MSG`).trimEnd());
  assert.equal(gOk(dir, ['ls-files', '--stage']), mainIndex);
  assert.equal(gOk(dir, ['rev-parse', 'HEAD']), mainHead);
});

/** @param {string} dir @param {string} cwd @param {string} kind @param {string} [role] @param {string} [timeout] */
function mainCover(dir, cwd, kind, role = 'lead', timeout = '120') {
  const launcher = path.relative(cwd, path.join(dir, '.agents/scripts/agent.sh')).split(path.sep).join('/');
  return sh(cwd, 'sh', [launcher, 'batch-cover', 'LC', kind], { AGENT_ROLE: role, PROOFLINE_LOCK_TIMEOUT: timeout });
}

test('main launcher preserves worktree cover refusals from either cwd', () => {
  const { F, dir } = coverSetup();
  const wt = moveRun(dir);
  const run = `${wt}/.agents/runs/LC`;
  const summary = `${dir}/.agents/local/batch/SUMMARY.md`;
  const originalSummary = read(summary);
  const yaml = read(`${run}/RUN.yaml`);
  const plan = read(`${run}/PLAN.md`);
  assert.equal(A(wt, ['request-approval', 'LC', 'plan']).status, 0);
  const before = readdirSync(`${run}/approvals`).sort();

  /** @param {string} message @param {string} [role] */
  function refuseFromBoth(message, role) {
    for (const cwd of [dir, wt]) refused(mainCover(dir, cwd, 'plan', role), message, message);
  }

  refuseFromBoth('command denied', 'reviewer');
  writeFileSync(summary, `${originalSummary}\nEdited after approval.\n`);
  refuseFromBoth('no valid batch approval');
  writeFileSync(summary, originalSummary);
  writeFileSync(`${run}/RUN.yaml`, yaml.replace(/^  classification: .*$/m, '  classification: CRITICAL'));
  refuseFromBoth('classified CRITICAL');
  writeFileSync(`${run}/RUN.yaml`, yaml);
  appendFileSync(`${run}/PLAN.md`, '\nEdited after request.\n');
  refuseFromBoth('the content changed');
  writeFileSync(`${run}/PLAN.md`, plan);

  mktask(dir, 'X2', 'STANDARD');
  const replacement = AB(F, dir, ['batch-plan', '--replace', 'X2']);
  assert.equal(replacement.status, 0, replacement.text);
  refuseFromBoth('no valid batch approval');
  batchApprove(dir);
  refuseFromBoth('LC is not in the batch');
  assert.deepEqual(readdirSync(`${run}/approvals`).sort(), before);
  assert.equal(count(`${dir}/.agents/runs`), 0);
});

test('main and worktree launchers contend for the same cover locks', () => {
  const { dir } = coverSetup();
  const wt = moveRun(dir);
  assert.equal(A(wt, ['request-approval', 'LC', 'plan']).status, 0);
  for (const lock of [
    `${wt}/.agents/local/locks/tree.lock`,
    `${dir}/.agents/local/locks/shared.lock`,
    `${wt}/.agents/runs/LC/.lock`,
  ]) {
    mkdirSync(lock);
    try {
      refused(mainCover(dir, dir, 'plan', 'lead', '0'), 'main launcher with held lock', lock.split('/').pop());
      const direct = A(wt, ['batch-cover', 'LC', 'plan'], { env: { PROOFLINE_LOCK_TIMEOUT: '0' } });
      refused(direct, 'worktree launcher with held lock', lock.split('/').pop());
    } finally {
      rmdirSync(lock);
    }
  }
  const direct = A(wt, ['batch-cover', 'LC', 'plan']);
  assert.equal(direct.status, 0, direct.text);
});

test('other task selectors work from main with a live batch worktree', () => {
  const { F, dir } = coverSetup();
  const wt = moveRun(dir);
  const bd = `${dir}/.agents/local/batch`;
  const plan = AB(F, dir, ['batch-plan', 'LC']);
  assert.equal(plan.status, 0, plan.text);
  assert.match(plan.out, /continuing it/);
  const park = AB(F, dir, ['batch-park', 'LC', 'Waiting for input']);
  assert.equal(park.status, 0, park.text);
  assert.equal(park.err, '');
  assert.match(read(`${bd}/state.tsv`), /^LC\tparked\tWaiting for input/m);

  say(dir, 'all recommended');

  const answer = AB(F, dir, ['batch-answer']);
  assert.equal(answer.status, 0, answer.text);
  const answers = AB(F, dir, ['batch-answers', 'LC']);
  assert.equal(answers.status, 0, answers.text);

  writeFileSync(`${bd}/merged.tsv`, 'LC\t1\n');
  const ci = AB(F, dir, ['batch-ci', 'LC']);
  assert.equal(ci.status, 0, ci.text);
  assert.match(read(`${bd}/ci.tsv`), /^LC\tnone\t/m);
  assert.equal(has(`${wt}/.agents/local/batch`), false);
});

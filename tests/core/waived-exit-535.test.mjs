// @ts-check
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { A, accepted, gfail, gpass, pipe, rec, refused, wclose, wev, wopen } from '../lib/harness.mjs';
import { approveAsUser, copyOf, implemented, must, say, stage, template, worker } from './legacy-lib.mjs';

const run = '.agents/runs/LC';
const handoff = ['handoff', 'LC', 'IMPLEMENTED'];
const next = (/** @type {string} */ d) => must(d, ['next', 'LC']).out;
const reason = 'The user accepted this finding for the current task';
const noChange = 'no application/test change since the finding in';
const row = (/** @type {number} */ n) => `REVIEW_RULES-${n}|blocking|impl.txt:1|lookup misses case ${n}|traced: lookup; scan: grep -n lookup impl.txt; instances: single`;
const implementedTemplate = (cls = 'CRITICAL') => stage(template(`scaffold orchestrated no ${cls}`), 'implemented', implemented);
const base = (cls = 'CRITICAL') => copyOf(implementedTemplate(cls));

/** @param {string} d @param {string} id */
function waive(d, id) {
  approveAsUser(d, `waive:${id}`, `approve ${id}`);
  must(d, ['waive', 'LC', id, '--reason', reason]);
}

/** @param {string} d */
function openRound(d) {
  rec(d, 'REVIEW_RULES', 'FAIL', [row(1), row(2)]);
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
}

/** @param {string} d */
function closeWaived(d, gate = 'REVIEW_RULES') {
  const count = pipe(d, 'fix_round');
  const out = must(d, handoff).out;
  const detail = new RegExp(`waived_findings=[0-9]+-${gate}\\.yaml`);
  assert.match(out, detail);
  assert.match(readFileSync(join(d, run, 'LEDGER.log'), 'utf8').split(/\r?\n/).findLast((l) => l.includes('event=handoff:IMPLEMENTED')) ?? '', detail);
  assert.equal(pipe(d, 'fix_round'), count);
  assert.equal(pipe(d, `gate.${gate}`), 'waived');
}

/** @param {string} d */
function passRemaining(d) {
  for (const gate of pipe(d, 'gates').trim().split(/\s+/)) {
    if (gate === 'REVIEW_RULES' || gate === 'VERIFY') continue;
    if (gate === 'SECRETS') must(d, ['secret-scan', 'LC']);
    else gpass(d, gate);
  }
  gpass(d, 'VERIFY');
  must(d, ['handoff', 'LC', 'CODE_DONE']);
}

const cappedTemplate = () => stage(implementedTemplate(), 'before last fix round', (d) => {
  const max = Number(pipe(d, 'max_fix_rounds'));
  for (let i = 1; i < max; i++) {
    gfail(d, 'REVIEW_RULES', 'impl.txt');
    must(d, ['handoff', 'LC', 'IMPLEMENTING']);
    worker(d, 'FIX', 'pass', 'impl.txt', `impl: attempt ${i}`);
    must(d, handoff);
  }
});

const secretTemplate = () => stage(template('scaffold orchestrated no CRITICAL'), 'implemented-with-secret', (dir) => {
  worker(dir, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker(dir, 'GREEN', 'pass', 'impl.txt', 'PLANTED_SECRET=ghs_TESTTOKEN0123456789');
  must(dir, handoff);
  must(dir, ['secret-scan', 'LC']);
});

before(() => {
  cappedTemplate();
  implementedTemplate('STANDARD');
  secretTemplate();
});

test('a/i: at the round cap, next offers the waived exit and remaining gates can reach CODE_DONE', () => {
  const d = copyOf(cappedTemplate());
  const max = Number(pipe(d, 'max_fix_rounds'));
  openRound(d);
  assert.equal(pipe(d, 'fix_round'), String(max));
  waive(d, 'REVIEW_RULES-1');
  waive(d, 'REVIEW_RULES-2');
  assert.equal(pipe(d, 'fix_round'), String(max - 1));
  const n = next(d);
  assert.match(n, /next=agent\.sh handoff LC IMPLEMENTED/);
  assert.match(n, /all open findings are waived/);
  assert.doesNotMatch(n, /dispatch\.sh LC implementer/);
  closeWaived(d);
  const remaining = next(d);
  assert.match(remaining, /agent\.sh secret-scan LC/);
  assert.doesNotMatch(remaining, /dispatch\.sh LC [^\r\n]*REVIEW_RULES/);
  passRemaining(d);
});

test('b: a round whose edits were restored byte for byte can end', () => {
  const d = base();
  openRound(d);
  const file = join(d, 'impl.txt');
  const original = readFileSync(file);
  worker(d, 'FIX', 'pass', 'impl.txt', 'impl: an abandoned fix');
  assert.notDeepEqual(readFileSync(file), original);
  assert.doesNotMatch(next(d), /all open findings are waived/);
  const w = wopen(d);
  writeFileSync(file, original);
  wev(d, 'GREEN', 'pass');
  wclose(d, w);
  waive(d, 'REVIEW_RULES-1');
  waive(d, 'REVIEW_RULES-2');
  closeWaived(d);
});

test('c: a partial waiver leaves the refusal and round count intact', () => {
  const d = base();
  openRound(d);
  waive(d, 'REVIEW_RULES-1');
  refused(A(d, handoff), 'one finding remains', noChange);
  assert.equal(pipe(d, 'fix_round'), '1');
});

for (const gate of ['REVIEW_PLAN', 'SECRETS', 'SECURITY']) {
  test(`d/e: an older unwaived ${gate} failure on this tree blocks the exit`, () => {
    const d = gate === 'SECRETS' ? copyOf(secretTemplate()) : base();
    if (gate === 'SECRETS') assert.equal(pipe(d, 'gate.SECRETS'), 'fail');
    else gfail(d, gate, 'impl.txt');
    openRound(d);
    waive(d, 'REVIEW_RULES-1');
    waive(d, 'REVIEW_RULES-2');
    refused(A(d, handoff), `${gate} still fails`, noChange);
    if (gate !== 'REVIEW_PLAN') refused(A(d, ['waive', 'LC', `${gate}-1`, '--reason', reason]), 'security waiver', 'never waivable');
  });
}

test('f: a code amend still needs a tree change', () => {
  const d = base();
  openRound(d);
  waive(d, 'REVIEW_RULES-1');
  waive(d, 'REVIEW_RULES-2');
  closeWaived(d);
  passRemaining(d);
  must(d, ['amend', 'LC'], { input: 'reason: the user asked for another lookup behavior\nfix_scope: impl.txt\nfix_instruction: return a default value on empty input\nauthorized_by: the user\n' });
  refused(A(d, handoff), 'unchanged code amend', noChange);
});

for (const scenario of ['all waived', 'partially waived', 'an older SECURITY failure']) {
  test(`g: terminal reopen with ${scenario}`, () => {
    const d = base();
    if (scenario === 'an older SECURITY failure') gfail(d, 'SECURITY', 'impl.txt');
    openRound(d);
    waive(d, 'REVIEW_RULES-1');
    if (scenario !== 'partially waived') waive(d, 'REVIEW_RULES-2');
    const input = 'reason: the lookup fix was abandoned within this round\nevidence: the recorded REVIEW_RULES findings\n';
    must(d, ['terminate', 'LC', 'BLOCKED'], { input });
    approveAsUser(d, 'reopen:LC', 'I approve the reopen of LC');
    assert.match(must(d, ['reopen', 'LC'], { input }).out, /handoff IMPLEMENTING/);
    const n = next(d);
    if (scenario === 'all waived') {
      assert.match(n, /next=agent\.sh handoff LC IMPLEMENTED/);
      assert.match(n, /all open findings are waived/);
      assert.doesNotMatch(n, /dispatch\.sh LC implementer/);
      closeWaived(d);
    } else {
      assert.doesNotMatch(n, /all open findings are waived/);
      refused(A(d, handoff), 'an open finding survived reopen', noChange);
    }
  });
}

test('h: a finding accepted for an approved batch can close the round', () => {
  const d = base('STANDARD');
  const place = '.gitignore:1';
  const finding = 'the old ignore rule is too broad';
  rec(d, 'QA', 'FAIL', [`QA-1|blocking|${place}|${finding}|traced: an existing ignore rule`]);
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  const batch = join(d, '.agents/local/batch');
  const history = join(d, '.agents/local/prompts/history');
  mkdirSync(batch, { recursive: true });
  const summary = `# Batch\n\n## Expected known issues and rationales (accept for this batch)\n\n- accept K QA ${place}: ${finding}\n`;
  writeFileSync(join(batch, 'SUMMARY.md'), summary);
  writeFileSync(join(batch, 'order.tsv'), 'LC\tSTANDARD\t-\n');
  accepted(A(d, ['request-approval', '-', 'batch']), 'request batch approval');
  say(d, 'approve batch');
  must(d, ['approve', '-', 'batch']);
  writeFileSync(join(history, '1-aaaa1111.txt'), 'Q1 b\n');
  const key = createHash('sha256').update(summary).digest('hex').slice(0, 12);
  writeFileSync(join(batch, 'answers.tsv'), `${key}\tbatch\tQ1\taccept\tb\t-\t1-aaaa1111.txt\n`);
  closeWaived(d, 'QA');
});

for (const scenario of ['waived', 'unwaived']) {
  test(`T1: superseded VERIFY failure with REVIEW_RULES ${scenario}`, () => {
    const d = base();
    rec(d, 'REVIEW_RULES', 'FAIL', [row(1), row(2)]);
    gfail(d, 'VERIFY', 'impl.txt');
    gpass(d, 'VERIFY');
    must(d, ['handoff', 'LC', 'IMPLEMENTING']);
    if (scenario !== 'unwaived') {
      waive(d, 'REVIEW_RULES-1');
      waive(d, 'REVIEW_RULES-2');
    }
    if (scenario === 'waived') {
      const record = readdirSync(join(d, run, 'gates')).find((name) => name.endsWith('-REVIEW_RULES.yaml'));
      closeWaived(d);
      const ledger = readFileSync(join(d, run, 'LEDGER.log'), 'utf8');
      assert.ok(ledger.split(/\r?\n/).findLast((line) => line.includes('event=handoff:IMPLEMENTED'))?.includes(`waived_findings=${record}`));
    } else {
      refused(A(d, handoff), scenario, new RegExp(`${noChange} [0-9]+-VERIFY\\.yaml`));
    }
  });
}

test('T1: a superseded failure alone cannot open a fix round', () => {
  const d = base();
  gfail(d, 'VERIFY', 'impl.txt');
  gpass(d, 'VERIFY');
  refused(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'no remaining failure', 'no open gate finding on the current content');
});

test('T1: a latest SECURITY failure blocks after REVIEW_RULES was waived', () => {
  const d = base();
  openRound(d);
  waive(d, 'REVIEW_RULES-1');
  waive(d, 'REVIEW_RULES-2');
  closeWaived(d);
  gfail(d, 'SECURITY', 'impl.txt');
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  refused(A(d, handoff), 'latest SECURITY failure', new RegExp(`${noChange} [0-9]+-SECURITY\\.yaml`));
});

test('T3: next dispatches for a partial waiver and for a changed tree', () => {
  const d = base();
  openRound(d);
  waive(d, 'REVIEW_RULES-1');
  assert.match(next(d), /dispatch\.sh LC implementer/);
  waive(d, 'REVIEW_RULES-2');
  writeFileSync(join(d, 'impl.txt'), 'impl: different lookup behavior\n');
  const n = next(d);
  assert.match(n, /dispatch\.sh LC implementer/);
  assert.doesNotMatch(n, /all open findings are waived/);
});

test('T5: a passing REVIEW_PLAN supersedes its earlier failure', () => {
  const d = base();
  gfail(d, 'REVIEW_PLAN', 'impl.txt');
  gpass(d, 'REVIEW_PLAN');
  openRound(d);
  waive(d, 'REVIEW_RULES-1');
  waive(d, 'REVIEW_RULES-2');
  closeWaived(d);
});

test('A496 (issue 547): waived findings close the round on the unchanged tree although its implementer dispatch recorded no DONE', () => {
  const d = base();
  openRound(d);
  must(d, ['decide', 'LC', 'implementer', '--runtime', 'claude', '--agent-path']);
  refused(A(d, handoff), 'an unwaived round was closed', noChange);
  waive(d, 'REVIEW_RULES-1'); waive(d, 'REVIEW_RULES-2');
  closeWaived(d);
});

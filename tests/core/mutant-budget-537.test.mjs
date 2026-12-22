// @ts-check
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { effectiveThresholds } from '../../skills/test-trust/scripts/gate.mjs';
import { A, AS, approveAsUser, copyOf, gateStatus, must, refused, say, wclose, wopen } from '../lib/harness.mjs';
import { accepted, PLAN, reopened, rerun, RUN as TEST_COMMAND, warm } from './evidence-repair-lib.mjs';

before(() => warm([[]]));

const repo = path.join(import.meta.dirname, '../..');
const RUN = '.agents/runs/LC';
const LEDGER = (/** @type {string} */ d) => path.join(d, RUN, 'LEDGER.log');
/** Move the rows that match back by SECONDS and re-chain the ledger, as a run that started that much earlier would have written it. @param {string} d @param {RegExp} which @param {number} seconds */
function backdate(d, which, seconds) {
  const lines = readFileSync(LEDGER(d), 'latin1').replace(/\n+$/, '').split('\n');
  let prev = 'genesis';
  const out = lines.map((l) => {
    let x = which.test(l) ? l.replace(/ epoch=([0-9]+) /, (_, e) => ` epoch=${Number(e) - seconds} `) : l;
    x = x.replace(/^(seq=[0-9]+) prev=\S+ /, `$1 prev=${prev} `);
    prev = createHash('sha256').update(Buffer.from(x, 'latin1')).digest('hex');
    return x;
  });
  writeFileSync(LEDGER(d), Buffer.from(`${out.join('\n')}\n`, 'latin1'));
}
const DISPATCH_ROW = /event=decide .*detail=[0-9]{3}-reviewer-tests\.decision /;

/** A claim mutant run on the file the plan maps to its criterion (PLAN of evidence-repair-lib: AC-1 and AC-2 on impl_test.txt). @param {string} ac @param {string} name @param {Record<string, unknown>} [over] */
const claim = (ac, name, over = {}) => ({ ac, test: name, mutant: 'lookup returns undefined for a stored key without throwing', outcome: 'killed', failure: 'assertion', killed_by: [`impl_test.txt: ${name}`], files: ['impl_test.txt'], command: 'node --test impl_test.txt', ...over });
/** The tests review after the run spends its mutation slots. @param {string} d @param {{ claims?: unknown[], findings?: unknown[], failing?: string[], pass?: boolean, list?: {ac: string, reason: string}[] }} [o] */
function review(d, o = {}) {
  if (!existsSync(path.join(d, '.agents/skills/test-trust'))) { mkdirSync(path.join(d, '.agents/skills'), { recursive: true }); cpSync(path.join(repo, 'skills/test-trust'), path.join(d, '.agents/skills/test-trust'), { recursive: true }); appendFileSync(path.join(d, '.git/info/exclude'), '.agents/skills/\n'); }
  const t = path.join(d, RUN, 'reviews/test-trust/tests');
  mkdirSync(t, { recursive: true });
  writeFileSync(path.join(t, 'REPORT.md'), 'tests review: review of the available claim mutant evidence\n');
  const doc = { mode: 'diff', fingerprint: 'a'.repeat(40), evidence_pruned: true, gate: { result: o.pass ? 'PASS' : 'FAIL', failing: o.failing ?? [] },
    scope: { slug: 'diff', paths: ['.'], commit: 'abc1234', diff: { base: 'abc1234', thresholds: { repeat: 5, mutation_budget: 20, slow_ratio: 3 }, changed_units: ['impl.txt:lookup'], tests: ['slow one', 'fast one'], mutants_run: o.claims?.length ?? 1, not_examined: [],
      claims: o.claims ?? [claim('AC-1', 'slow one')], not_mutated: o.list ?? [{ ac: 'AC-2', reason: 'budget' }] } },
    findings: o.findings ?? [] };
  writeFileSync(path.join(t, 'findings.json'), `${JSON.stringify(doc, null, 1)}\n`);
}
let n = 0;
/** @param {string} d @param {string[]} [rows] the reviewer's own finding rows @param {string[]} [result] */
function submit(d, rows = [], result = []) {
  const extra = [];
  if (rows.length > 0) { mkdirSync(path.join(d, RUN, 'scratch'), { recursive: true }); writeFileSync(path.join(d, RUN, 'scratch/rows'), `${rows.join('\n')}\n`); extra.push('--findings', `${RUN}/scratch/rows`); }
  return AS(d, 'reviewer', ['submit', 'LC', '--focus', 'tests', '--confidence', 'high', '--agent', `tc${++n}`, ...extra, ...result]);
}
/** The run with a recorded tests reviewer dispatch and one recorded mutant result. */
function dispatched(changedTests = false, plan = PLAN) {
  const d = reopened([], '', '', plan);
  if (changedTests) {
    must(d, ['build-record', 'LC', 'mutant-record', 'impl.txt', 'old-claim', 'killed'], { role: 'reviewer' });
    const window = wopen(d);
    appendFileSync(path.join(d, 'impl_test.txt'), 'test: lookup also returns a stored empty value\n');
    must(d, ['worker-evidence', 'LC', 'GREEN', 'pass'], { role: 'implementer', input: `command: ${TEST_COMMAND}\ntarget: impl.txt,impl_test.txt\ntest_durations: slow one=5.5; fast one=0.75\n` });
    wclose(d, window);
  } else {
    accepted(rerun(d), 'durations re-recorded');
  }
  accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED');
  if (changedTests) must(d, ['secret-scan', 'LC']);
  accepted(A(d, ['decide', 'LC', 'reviewer', '--focus', 'tests', '--agent-path']), 'the tests reviewer dispatch');
  if (!changedTests) must(d, ['build-record', 'LC', 'mutant-record', 'impl.txt', 'c1', 'killed', '--unit', 'impl.txt:lookup'], { role: 'reviewer' });
  return d;
}
const record = (/** @type {string} */ d) => { const g = path.join(d, RUN, 'gates'); const last = readdirSync(g).filter((x) => /-REVIEW_TESTS\.yaml$/.test(x)).sort().pop(); return readFileSync(path.join(g, String(last)), 'utf8'); };
const nmId = (/** @type {string} */ d) => /^finding: (REVIEW_TESTS-[0-9]+)\|blocking\|[^|]*\|NOT MUTATED: /m.exec(record(d))?.[1] ?? '';
const REASON = 'the user accepts the criteria left without a claim mutant';


const reviewDir = (/** @type {string} */ d) => path.join(d, RUN, 'reviews/test-trust/tests');
const counter = (/** @type {string} */ d) => path.join(reviewDir(d), 'mutants.count');
const cap = (/** @type {string} */ d) => effectiveThresholds(path.join(d, '.agents/config.yaml'), path.join(d, RUN)).mutation_budget;
const noClaims = ['AC-1', 'AC-2'].map((ac) => ({ ac, reason: 'budget' }));

test('A487: long source paths survive the ledger and the copied diff', () => {
  const d = dispatched();
  const diff = `${RUN}/scratch/long.diff`;
  mkdirSync(path.join(d, RUN, 'scratch'), { recursive: true });
  const recordMutant = (/** @type {string} */ file, mid = 'long', unit = 'Reporting.Lookup', /** @type {string[]} */ extra = []) =>
    AS(d, 'reviewer', ['build-record', 'LC', 'mutant-record', file, mid, 'killed', '--unit', unit, ...extra]);
  // Stay below the traditional Windows absolute path limit, including the harness root.
  const longest = process.platform === 'win32' ? Math.min(250, 245 - d.length) : 250;
  for (const [i, length] of [Math.min(150, longest - 10), longest].entries()) {
    const dir = 'src/Modules/Reporting/Infrastructure/Persistence/Migrations/ReportingContext';
    const file = `${dir}/${'Reporting'.repeat(30).slice(0, length - dir.length - 4)}.cs`;
    mkdirSync(path.dirname(path.join(d, file)), { recursive: true });
    writeFileSync(path.join(d, file), 'return true;\n');
    const patch = `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-return true;\n+return false;\n`;
    writeFileSync(path.join(d, diff), patch);
    const mid = `long-${i}`;
    accepted(recordMutant(file, mid, 'Reporting.Lookup', ['--diff', diff]), 'record long source path');
    const listed = must(d, ['build-record', 'LC', 'mutant-list']).out;
    const row = listed.split('\n').find((line) => line.includes(file));
    assert.ok(row, listed);
    const copied = /diff=(\S+) sha=/.exec(row)?.[1];
    assert.ok(copied);
    assert.equal(readFileSync(path.join(d, copied), 'utf8'), patch);
    assert.match(must(d, ['build-record', 'LC', 'mutant-known', file, mid]).out, /^KNOWN killed Reporting.Lookup/);
    assert.match(must(d, ['build-record', 'LC', 'mutant-summary']).out, /Reporting.Lookup/);
  }
  refused(recordMutant('a/'.repeat(2048) + 'b'), 'path length', '4096 characters (actual length: 4097)');
  refused(recordMutant('impl.txt', 'i'.repeat(101)), 'mutant id length', '100 characters (actual length: 101)');
  refused(recordMutant('impl.txt', 'long', 'u'.repeat(101)), 'unit length', '100 characters (actual length: 101)');
  refused(recordMutant('src/../impl.txt'), 'traversal', 'inside the repository');
  // Git Bash's MSYS rewrites /outside under its install path, which can contain spaces.
  if (process.platform !== 'win32') {
    refused(recordMutant('/outside/impl.txt'), 'absolute POSIX path', 'inside the repository');
  }
  refused(recordMutant('C:/outside/impl.txt'), 'absolute Windows path', 'inside the repository');
  refused(recordMutant('space here.cs'), 'space', 'invalid characters');
  refused(recordMutant('missing.cs'), 'missing source', 'does not exist');
  symlinkSync(path.join(d, 'src'), path.join(d, 'linked'), 'junction');
  refused(recordMutant('linked/Modules/Reporting/Infrastructure/Persistence/Migrations/ReportingContext/missing.cs'), 'missing linked source', 'does not exist');
  const linked = readdirSync(path.join(d, 'src/Modules/Reporting/Infrastructure/Persistence/Migrations/ReportingContext'))[0];
  refused(recordMutant(`linked/Modules/Reporting/Infrastructure/Persistence/Migrations/ReportingContext/${linked}`), 'linked source', 'without links');
});

test('A487: a spent re-review records zero claims, offers a real raise or one waiver, and keeps the gate closed until then', () => {
  const d = dispatched(true);
  assert.equal(must(d, ['build-record', 'LC', 'mutant-known', 'impl.txt', 'old-claim']).out.trim(), 'NEW');
  review(d, { claims: [], list: noClaims });
  refused(submit(d), 'missing budget counter', 'readable mutation slot counter');
  const linked = path.join(d, RUN, 'linked-test-results');
  renameSync(reviewDir(d), linked);
  symlinkSync(linked, reviewDir(d), 'junction');
  writeFileSync(counter(d), `${cap(d)}\n`);
  refused(submit(d), 'linked budget counter folder', 'readable mutation slot counter');
  unlinkSync(reviewDir(d));
  renameSync(linked, reviewDir(d));
  writeFileSync(counter(d), 'unreadable\n');
  refused(submit(d), 'invalid budget counter', 'readable mutation slot counter');
  const budget = cap(d);
  writeFileSync(counter(d), `${budget - 2}\n`);
  refused(submit(d), 'slots remain', '2 mutation slots left');
  writeFileSync(counter(d), `${budget}\n`);
  refused(submit(d, [], ['--result', 'BLOCKED', '--reason', 'mutation budget spent']), 'spent budget is a finding', 'scope.diff.not_mutated with the reason budget');
  refused(submit(d, [], ['--result', 'PASS']), 'a list cannot pass', 'PASS contradicts');
  accepted(submit(d), 'zero claims on a spent budget');
  assert.match(record(d), /NOT MUTATED: 2 of 2 criteria not mutated \(mutation budget\): AC-1 AC-2/);
  assert.match(record(d), /not measured: budget/);
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail');
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'not-mutated gate blocks CODE_DONE');
  const id = nmId(d);
  const next = must(d, ['next', 'LC']).out;
  assert.match(next, /request-approval LC mutation_budget/);
  assert.ok(next.includes(`request-approval LC waive:${id}`), next);
  assert.doesNotMatch(next, /handoff LC IMPLEMENTING|dispatch.sh LC implementer/);

  refused(A(d, ['raise-budget', 'LC', String(budget + 2)]), 'raise needs user approval', "needs the user's approval");
  assert.equal(cap(d), budget);
  const request = must(d, ['request-approval', 'LC', 'mutation_budget']).out;
  assert.ok(request.includes(`requested cap (plan and remaining claims): ${budget + 2}`), request);
  say(d, 'approve mutation');
  must(d, ['approve', 'LC', 'mutation_budget']);
  must(d, ['raise-budget', 'LC', String(budget + 2)]);
  assert.equal(cap(d), budget + 2);
  assert.match(must(d, ['next', 'LC']).out, /dispatch.sh LC reviewer --focus tests/);
  const dispatch = must(d, ['decide', 'LC', 'reviewer', '--focus', 'tests', '--agent-path']);
  assert.ok(dispatch.out.includes(`test_trust.mutation_budget=${budget + 2}`), dispatch.text);
  approveAsUser(d, `waive:${id}`, `approve ${id}`);
  accepted(A(d, ['waive', 'LC', id, '--reason', REASON]), 'waive the list alone');
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'waived');
  writeFileSync(path.join(d, '.agents/scripts/secret-scan.sh'), '#!/bin/sh\necho impl.txt:1:planted-secret\nexit 1\n', { mode: 0o755 });
  const scan = A(d, ['secret-scan', 'LC']);
  assert.equal(gateStatus(d, 'SECRETS'), 'fail', scan.text);
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail');
});

test('A487 B1: a waived review does not raise the plan need', () => {
  const d = dispatched();
  review(d);
  writeFileSync(counter(d), `${cap(d)}\n`);
  accepted(submit(d), 'spent review');
  const id = nmId(d);
  approveAsUser(d, `waive:${id}`, `approve ${id}`);
  accepted(A(d, ['waive', 'LC', id, '--reason', REASON]), 'waive review');
  assert.doesNotMatch(must(d, ['request-approval', 'LC', 'mutation_budget']).out, /requested cap/);
  const terminal = copyOf(d);
  must(terminal, ['terminate', 'LC', 'BLOCKED'], { input: 'reason: the user paused the work for a later review\nevidence: the accepted review finding is recorded\n' });
  const reopen = { input: 'reason: the user has authorized the work to resume\n' };
  refused(A(terminal, ['reopen', 'LC'], reopen), 'reopen asks only for reopen approval', "reopen LC needs the user's approval");
  approveAsUser(terminal, 'reopen:LC', 'approve reopen LC');
  must(terminal, ['reopen', 'LC'], reopen);

  mkdirSync(path.join(d, RUN, 'amendments'), { recursive: true });
  writeFileSync(path.join(d, RUN, 'amendments/001.md'), '# Clarify the existing plan notes\n');
  appendFileSync(path.join(d, RUN, 'PLAN.md'), '\nThe existing implementation scope remains sufficient.\n');
  must(d, ['refreeze', 'LC', '001.md'], { bind: true });
});

test('A487 B2: the reviewer counter cannot increase the approved cap', () => {
  const d = dispatched();
  const budget = cap(d);
  review(d);
  writeFileSync(counter(d), `${budget}\n`);
  must(d, ['request-approval', 'LC', 'mutation_budget']);
  accepted(submit(d), 'spent review');
  writeFileSync(counter(d), '5000\n');
  assert.match(must(d, ['request-approval', 'LC', 'mutation_budget']).out, new RegExp(`requested cap [(]plan and remaining claims[)]: ${budget + 1}\\b`));
  const approvals = path.join(d, RUN, 'approvals');
  const request = path.join(approvals, readdirSync(approvals).filter((name) => name.endsWith('-request-mutation_budget.yaml')).sort().at(-1) ?? '');
  const original = readFileSync(request, 'utf8');
  say(d, 'approve mutation');
  for (const replacement of ['mutation_target: "9000"\n', '']) {
    writeFileSync(request, original.replace(/^mutation_target:.*\n/m, replacement));
    refused(A(d, ['approve', 'LC', 'mutation_budget']), 'altered request target', 'request-approval');
    refused(A(d, ['raise-budget', 'LC', '9000']), 'altered request cannot raise the budget', "needs the user's approval");
    assert.equal(cap(d), budget);
  }
  writeFileSync(request, original);
  must(d, ['approve', 'LC', 'mutation_budget']);
  const names = readdirSync(approvals).filter((name) => name.endsWith('-mutation_budget.yaml'));
  assert.equal(names.filter((name) => name.includes('-request-')).length, 2);
  assert.equal(names.filter((name) => name.includes('-closed-')).length, 1);
  for (const name of names.slice(-2)) {
    assert.match(readFileSync(path.join(approvals, name), 'utf8'), new RegExp(`mutation_target: "${budget + 1}"`));
  }
  const finding = nmId(d);
  approveAsUser(d, `waive:${finding}`, `approve ${finding}`);
  must(d, ['waive', 'LC', finding, '--reason', REASON]);
  for (const count of ['5000', '9'.repeat(400)]) {
    const changed = copyOf(d);
    writeFileSync(counter(changed), `${count}\n`);
    must(changed, ['handoff', 'LC', 'IMPLEMENTED']);
    assert.equal(cap(changed), budget + 1);
  }
  writeFileSync(counter(d), '5000\n');
  refused(A(d, ['raise-budget', 'LC', '5001']), 'above approved target', `approved target ${budget + 1}`);
  must(d, ['raise-budget', 'LC', String(budget + 1)]);
  writeFileSync(counter(d), `${budget}\n`);
  must(d, ['decide', 'LC', 'reviewer', '--focus', 'tests', '--agent-path']);
  review(d, { claims: [claim('AC-1', 'slow one'), claim('AC-2', 'fast one')], list: [], pass: true });
  accepted(submit(d, [], ['--result', 'PASS']), 'complete review after the raise');
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'pass');
  must(d, ['decide', 'LC', 'reviewer', '--focus', 'tests', '--agent-path']);
  review(d);
  writeFileSync(counter(d), `${budget + 1}\n`);
  accepted(submit(d), 'subsequent spent review');
  assert.match(must(d, ['request-approval', 'LC', 'mutation_budget']).out, new RegExp(`requested cap .*: ${budget + 2}`));
  const cfg = path.join(d, '.agents/config.yaml');
  writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(/^  review_rounds: [0-9]+$/m, '  review_rounds: 1'));
  const capped = must(d, ['next', 'LC']).out;
  assert.match(capped, /handoff LC IMPLEMENTING/);
  assert.doesNotMatch(capped, /request-approval LC mutation_budget/);
});

const HOLLOW = { id: 'F001', kind: 'hollow', verdict: 'confirmed', source_commit: 'abc1234', test: { file: 'impl_test.txt', name: 'slow one' }, evidence: [{ path: 'evidence/c1.diff', command: 'node --test impl_test.txt' }],
  observed: { unit: 'impl.txt:lookup', covering_tests: ['slow one'], surviving_mutants: [{ diff_path: 'evidence/c1.diff', summary: 'lookup returns undefined' }] } };
const survived = claim('AC-1', 'slow one', { outcome: 'survived', failure: 'none', killed_by: [] });

test('A487: a three-criterion mixed review checks both caps and offers both routes', () => {
  const d = dispatched(false, PLAN.replace('## Verification commands', '- AC-3: `impl_test.txt` "fast one" (test_kind: unit)\n\n## Verification commands'));
  const budget = cap(d);
  review(d, { claims: [], list: [{ ac: 'AC-1', reason: 'time cap' }, noClaims[1]] });
  writeFileSync(counter(d), `${budget}\n`);
  refused(submit(d), 'time cap always needs a claim', 'a result with 0 claims is refused');
  review(d, { list: [{ ac: 'AC-2', reason: 'time cap' }, { ac: 'AC-3', reason: 'budget' }] });
  refused(submit(d), 'mixed reasons still need the clock', 'minutes cap is not reached');
  backdate(d, DISPATCH_ROW, 121 * 60);
  writeFileSync(counter(d), `${budget - 1}\n`);
  refused(submit(d), 'mixed reasons still need the counter', '1 mutation slots left');

  writeFileSync(counter(d), `${budget}\n`);
  accepted(submit(d), 'mixed list with both limits reached');
  assert.match(record(d), /2 of 3 criteria not mutated \(time cap and mutation budget\): AC-2 AC-3/);
  const next = must(d, ['next', 'LC']).out;
  assert.match(next, /Test review budget minutes/);
  assert.match(next, /handoff LC IMPLEMENTING/);
  assert.doesNotMatch(next, /request-approval LC mutation_budget/);
  assert.match(next, new RegExp(`waive:${nmId(d)}`));
  assert.match(must(d, ['request-approval', 'LC', 'mutation_budget']).out, new RegExp(`requested cap .*: ${budget + 2}`));
  say(d, 'approve mutation');
  must(d, ['approve', 'LC', 'mutation_budget']);
  must(d, ['raise-budget', 'LC', String(budget + 2)]);
  backdate(d, DISPATCH_ROW, -121 * 60);
  const raised = must(d, ['next', 'LC']).out;
  assert.match(raised, /dispatch.sh LC reviewer --focus tests/);
  assert.match(raised, /Test review budget minutes/);
  assert.doesNotMatch(raised, /request-approval LC mutation_budget/);
  const id = nmId(d);
  approveAsUser(d, `waive:${id}`, `approve ${id}`);
  must(d, ['waive', 'LC', id, '--reason', REASON]);
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'waived');
});

test('A487: a partial budget result keeps a separate review finding after waiver', () => {
  const d = dispatched();
  review(d, { claims: [survived], failing: ['F001'], findings: [HOLLOW] });
  writeFileSync(counter(d), `${cap(d)}\n`);
  refused(submit(d), 'missing survivor row', 'give each id of gate.failing its own blocking row');
  accepted(submit(d, ['blocking|impl_test.txt:1|F001: the claim mutant of AC-1 survived: slow one does not observe the criterion (hollow)|ran: node --test impl_test.txt against the mutant, it passed; rule: test-weak']), 'partial result with two blocking rows');
  assert.match(record(d), /NOT MUTATED: 1 of 2 criteria not mutated \(mutation budget\): AC-2/);
  assert.match(must(d, ['next', 'LC']).out, /handoff LC IMPLEMENTING/);
  const id = nmId(d);
  approveAsUser(d, `waive:${id}`, `approve ${id}`);
  accepted(A(d, ['waive', 'LC', id, '--reason', REASON]), 'waive only the list');
  assert.equal(gateStatus(d, 'REVIEW_TESTS'), 'fail');
});

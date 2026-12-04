// @ts-check
// A427 (issue #431): `proofline merge` (GitHub) writes the CI result of a delivery to the run's issue as its OWN comment (marker `<!-- proofline:ci:<ID> -->`, edited in
// place), from what gh reported about the pull request's checks: `pass` after the merge, `red` or `not known` when it refuses. A `ci-rerun <job>: <proof>` ledger note of the
// run adds the re-run and its proof. The GH-49 case of proofline-site is replayed: the first attempt of `verify` red, the lead's note, the re-run green, the merge of PR #70.
// gh is a fake on the child's PATH outside every temporary folder (A401); it keeps the issue's comments in a file.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { newRepo } from '../lib/harness.mjs';
import { joinPath, nodeFake, run, toolRoot } from './run6-lib.mjs';
import { scripts } from './legacy-lib.mjs';

const core = `${scripts}/proofline-core.mjs`;
const SHA = 'a'.repeat(40);
const REPORT = '<!-- proofline:completion-report:GH-49 sha256:' + 'b'.repeat(64) + ' -->\n# Completion Report: GH-49\n\nDelivery: nothing is committed; commit and push each need the user\'s explicit approval\n';
const NOTE = 'ci-rerun verify: run 47216396609 cancelled at timeout-minutes 5 after tests and build passed; install apt fetch logged Fetched 21.5 MB in 2min 31s at 142 kB/s, install 2m44s vs 43s on the last main run';

/** The fake gh: the pull request from view.json, the issue's comments in comments.json (an `issue comment` adds one, a PATCH replaces one). @param {string} st */
const ghSource = (st) => `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const st = ${JSON.stringify(st)}; const a = process.argv.slice(2); const all = a.join(' ');
appendFileSync(st + '/gh.calls', all + '\\n');
const out = (s) => { process.stdout.write(s); process.exit(0); };
const comments = () => JSON.parse(readFileSync(st + '/comments.json', 'utf8'));
if (a[0] === '--version') out('gh version 2\\n');
if (a[0] === 'auth') process.exit(0);
if (all.startsWith('repo view')) out(JSON.stringify({ nameWithOwner: 'o/site' }));
if (all.startsWith('api user')) out(JSON.stringify({ login: 'me' }));
if (all.startsWith('pr view') && all.includes('statusCheckRollup')) out(readFileSync(st + '/view.json', 'utf8'));
if (all.startsWith('pr view')) out(existsSync(st + '/head.json') ? readFileSync(st + '/head.json', 'utf8') : JSON.stringify({ headRefOid: ${JSON.stringify(SHA)} }));
if (all.startsWith('pr checks') && existsSync(st + '/required.json')) out(readFileSync(st + '/required.json', 'utf8'));
if (all.startsWith('pr checks')) { process.stderr.write("no required checks reported on the 'main' branch\\n"); process.exit(1); }
if (all.startsWith('pr merge')) { appendFileSync(st + '/merge.log', all + '\\n'); process.exit(0); }
if (all.startsWith('issue view')) out(JSON.stringify({ comments: comments() }));
if (all.startsWith('issue comment')) {
  const c = comments(); c.push({ body: readFileSync(a[a.indexOf('--body-file') + 1], 'utf8'), url: 'https://github.com/o/site/issues/49#issuecomment-' + (c.length + 1), author: { login: 'me' } });
  writeFileSync(st + '/comments.json', JSON.stringify(c)); process.exit(0);
}
if (a[0] === 'api' && a[2] === 'PATCH') {
  const c = comments(); const id = a[3].replace(/^.*\\//, ''); const x = c.find((y) => y.url.endsWith('-' + id)); if (!x) process.exit(1);
  x.body = readFileSync(a.find((y) => y.startsWith('body=@')).slice(6), 'utf8'); writeFileSync(st + '/comments.json', JSON.stringify(c)); process.exit(0);
}
process.exit(1);
`;

/** A ledger row in the grammar of ledgerAppend (the reader parses rows; the chain is not judged here). @param {number} seq @param {string} event @param {string} detail */
const row = (seq, event, detail) => `seq=${seq} prev=x event=${event} role=lead from=DONE to=DONE digest=d ts=2026-12-03T22:18:39Z epoch=1 detail=${detail}`;

/**
 * A project with tasks.adapter github and a delivered run GH-49 (its source issue o/site#49, its report published to it, the PR record 70), a fake gh on PATH.
 * @param {{ note?: boolean, record?: boolean }} [o]
 */
function setup(o = {}) {
  const dir = realpathSync.native(newRepo());
  const f = path.join(dir, '.agents/config.yaml');
  writeFileSync(f, readFileSync(f, 'utf8').replace(/^ {2}adapter: markdown\n/m, '  adapter: github\n'));
  rmSync(path.join(dir, '.agents/task-integrations/markdown.sh'), { force: true });
  const run49 = path.join(dir, '.agents/runs/GH-49');
  mkdirSync(run49, { recursive: true });
  writeFileSync(path.join(run49, 'TASK.md'), '# Task: GH-49 — Contact form\n\n## Goal\n\nThe form sends.\n\n## Context\n\nSource: github https://github.com/o/site/issues/49\n');
  writeFileSync(path.join(run49, 'RUN.yaml'), 'handoff:\n  state: DONE\n');
  writeFileSync(path.join(run49, 'LEDGER.log'), [row(225, 'publish-completion-report', `github 49#${'b'.repeat(64)}`), ...(o.note ? [row(242, 'note', NOTE)] : []), ''].join('\n'));
  if (o.record !== false) { mkdirSync(path.join(dir, '.agents/local/deliver/GH-49'), { recursive: true }); writeFileSync(path.join(dir, '.agents/local/deliver/GH-49/PR'), '70\n'); }
  const st = path.join(toolRoot, `ci-${path.basename(dir)}`);
  const bin = path.join(st, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(st, 'comments.json'), JSON.stringify([{ body: REPORT, url: 'https://github.com/o/site/issues/49#issuecomment-1', author: { login: 'me' } }]));
  if (process.platform === 'win32') nodeFake(bin, 'gh', ghSource(st));
  else { writeFileSync(path.join(st, 'gh.mjs'), ghSource(st)); writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(st, 'gh.mjs')}" "$@"\n`); chmodSync(path.join(bin, 'gh'), 0o755); }
  /** @param {any[]} checks */
  const checks = (checks) => writeFileSync(path.join(st, 'view.json'), JSON.stringify({ number: 70, state: 'OPEN', isDraft: false, headRefOid: SHA, baseRefName: 'main', statusCheckRollup: checks }));
  return {
    dir, st, checks,
    merge: (/** @type {string[]} */ ...more) => run(dir, process.execPath, [core, 'cli', 'merge', '70', ...more], { PATH: joinPath(bin, process.env.PATH), PROOFLINE_PLATFORM: 'github' }),
    head: (/** @type {string} */ h) => writeFileSync(path.join(st, 'head.json'), JSON.stringify({ headRefOid: h })),
    comments: () => /** @type {{ body: string }[]} */ (JSON.parse(readFileSync(path.join(st, 'comments.json'), 'utf8'))),
    ci: function () { return this.comments().filter((c) => c.body.startsWith('<!-- proofline:ci:GH-49 -->\n')); },
    calls: () => (existsSync(path.join(st, 'gh.calls')) ? readFileSync(path.join(st, 'gh.calls'), 'utf8') : ''),
    merged: () => existsSync(path.join(st, 'merge.log')),
    ledger: () => readFileSync(path.join(run49, 'LEDGER.log'), 'utf8'),
    done: () => { rmSync(dir, { recursive: true, force: true }); rmSync(st, { recursive: true, force: true }); },
  };
}
const GREEN = [{ __typename: 'CheckRun', name: 'verify', status: 'COMPLETED', conclusion: 'SUCCESS' }];

test('AC-1: checks green on the first attempt: after proofline merge the issue has a CI comment naming the pull request, the head and pass; the report comment is unchanged', () => {
  const t = setup();
  try {
    t.checks(GREEN);
    const r = t.merge();
    assert.equal(r.status, 0, r.text);
    assert.ok(t.merged());
    assert.match(r.err, /^proofline merge: CI result of GH-49 posted to its issue: pass$/m);
    const ci = t.ci();
    assert.equal(ci.length, 1);
    assert.match(ci[0].body, new RegExp(`^- CI: pull request #70, head ${SHA}: pass \\(1 of 1 checks of the head passed\\)$`, 'm'));
    assert.doesNotMatch(ci[0].body, /Re-run/);
    assert.equal(t.comments()[0].body, REPORT, 'the report comment was changed');
    assert.match(t.ledger(), /event=ci-result role=\S+ from=- to=posted digest=\S+ ts=\S+ epoch=\S+ detail=github pr=70 head=a{40} result=pass reruns=0$/m);
  } finally { t.done(); }
});

test('AC-2: the GH-49 replay: verify red, the lead\'s ci-rerun note, the re-run green: the CI comment names the red job, the re-run, the note\'s proof and the final pass, edited in place', () => {
  const t = setup({ note: true });
  try {
    t.checks([{ __typename: 'CheckRun', name: 'verify', status: 'COMPLETED', conclusion: 'CANCELLED' }]);
    const red = t.merge();
    assert.equal(red.status, 1, red.text);
    assert.match(red.err, /REFUSED: pull request 70 is not green/);
    assert.match(t.ci()[0].body, /^- CI: pull request #70, head a{40}: red \(failed: verify CANCELLED\)$/m);
    t.checks(GREEN); // `gh run rerun 47216396609 --failed`: attempt 2 ended success
    const r = t.merge();
    assert.equal(r.status, 0, r.text);
    const ci = t.ci();
    assert.equal(ci.length, 1, 'the CI comment is edited in place, not repeated');
    assert.match(ci[0].body, /^- CI: pull request #70, head a{40}: pass/m);
    assert.ok(ci[0].body.includes(`- Re-run: the red job verify was re-run once (A406); the proof the lead recorded first (ledger note ci-rerun): ${NOTE.slice('ci-rerun verify: '.length)}`), ci[0].body);
    assert.match(ci[0].body, /^- Final result after the re-run: pass$/m);
    assert.doesNotMatch(ci[0].body, /: red/);
    assert.equal(t.comments()[0].body, REPORT);
  } finally { t.done(); }
});

test('AC-3: CI still running, or red, and no merge: the CI comment says not known or red and never pass', () => {
  const t = setup();
  try {
    t.checks([{ __typename: 'CheckRun', name: 'verify', status: 'IN_PROGRESS', conclusion: '' }, { __typename: 'StatusContext', context: 'deploy', state: 'PENDING' }]);
    const r = t.merge();
    assert.equal(r.status, 1, r.text);
    assert.ok(!t.merged());
    let body = t.ci()[0].body;
    assert.match(body, /^- CI: pull request #70, head a{40}: not known \(not finished: verify IN_PROGRESS, deploy PENDING\)$/m);
    assert.doesNotMatch(body, /\bpass\b/);
    t.checks([{ __typename: 'CheckRun', name: 'verify', status: 'COMPLETED', conclusion: 'FAILURE' }, { __typename: 'CheckRun', name: 'lint', status: 'QUEUED', conclusion: '' }]);
    assert.equal(t.merge().status, 1);
    body = t.ci()[0].body;
    assert.match(body, /^- CI: pull request #70, head a{40}: red \(failed: verify FAILURE; not finished: lint QUEUED\)$/m);
    assert.doesNotMatch(body, /\bpass\b/);
    assert.equal(t.ci().length, 1);
  } finally { t.done(); }
});

test('a pull request that is no delivery of a run here gets no CI comment and the tracker is not asked', () => {
  const t = setup({ record: false });
  try {
    t.checks(GREEN);
    const r = t.merge();
    assert.equal(r.status, 0, r.text);
    assert.doesNotMatch(r.text, /CI result/);
    assert.doesNotMatch(t.calls(), /^issue |^api user|^repo view/m);
  } finally { t.done(); }
});

test('fix round 1 (SEC): a merge with -R naming another repository posts nothing to this project\'s issue; -R naming the issue\'s own repository posts', () => {
  const t = setup();
  try {
    t.checks(GREEN);
    const r = t.merge('-R', 'evil/other');
    assert.equal(r.status, 0, r.text);
    assert.deepEqual(t.ci(), []);
    assert.match(r.err, /the CI result was not posted to GH-49: pull request 70 of evil\/other is not known to be its delivery/);
    assert.doesNotMatch(t.calls(), /^issue |^api /m);
    // security round 2: the host counts: another host's o/site is not the issue's repository
    const o = t.merge('-R', 'ghe.example.com/o/site');
    assert.equal(o.status, 0, o.text);
    assert.match(o.err, /the CI result was not posted to GH-49: pull request 70 of ghe\.example\.com\/o\/site is not known to be its delivery/);
    assert.deepEqual(t.ci(), []);
    const gh = t.merge('-R', 'github.com/o/site');
    assert.equal(gh.status, 0, gh.text);
    assert.match(t.ci()[0].body, /: pass /);
    const own = t.merge('-R', 'O/Site');
    assert.equal(own.status, 0, own.text);
    assert.match(t.ci()[0].body, /: pass /);
  } finally { t.done(); }
});

test('fix round 1 (SEC): every check SKIPPED is merged as before but reported not known, naming the skipped checks; never pass', () => {
  const t = setup();
  try {
    t.checks([{ __typename: 'CheckRun', name: 'verify', status: 'COMPLETED', conclusion: 'SKIPPED' }]);
    const r = t.merge();
    assert.equal(r.status, 0, r.text);
    const body = t.ci()[0].body;
    assert.match(body, /^- CI: pull request #70, head a{40}: not known \(merged, but no check of the head succeeded; skipped: verify\)$/m);
    assert.doesNotMatch(body, /\bpass\b/);
  } finally { t.done(); }
});

test('fix round 1 (#431 AC-3): a refusal after the checks (the head moved) says not known', () => {
  const t = setup();
  try {
    t.checks(GREEN);
    t.head('c'.repeat(40));
    const r = t.merge();
    assert.equal(r.status, 1, r.text);
    assert.ok(!t.merged());
    const body = t.ci()[0].body;
    assert.match(body, /: not known \(the head of pull request 70 moved after the check/);
    assert.doesNotMatch(body, /\bpass\b/);
  } finally { t.done(); }
});

test('review round 2 (#431 AC-3): checks required but none shown, and a pull request without checks whose local verification fails, both say not known', () => {
  const t = setup();
  try {
    t.checks([]);
    writeFileSync(path.join(t.st, 'required.json'), JSON.stringify([{ name: 'verify', bucket: 'pass' }]));
    const r = t.merge();
    assert.equal(r.status, 1, r.text);
    // a required check that the rollup does not show is refused first as not registered (merge.mjs checks that before the no-check case)
    assert.match(r.err, /required checks missing from the rollup \(not registered yet\?\): verify/);
    assert.match(t.ci()[0].body, /: not known \(not finished: verify not registered\)$/m);
    rmSync(path.join(t.st, 'required.json'));
    // no check at all: the head commit is verified locally; here it is not even in the clone, so the verification fails
    const l = t.merge();
    assert.equal(l.status, 1, l.text);
    assert.match(l.err, /has no checks and its head commit a{40} is not in this clone/);
    const body = t.ci()[0].body;
    assert.match(body, /: not known \(no CI check, and the local verification of the commit did not pass\)$/m);
    assert.doesNotMatch(body, /head a{40}: pass/);
    assert.equal(t.ci().length, 1);
    assert.ok(!t.merged());
  } finally { t.done(); }
});

test('security round 2: the host of -R counts: an issue on a GitHub Enterprise host is not posted for github.com/o/site, a bare o/site is taken on the issue\'s host', () => {
  const t = setup();
  try {
    const f = path.join(t.dir, '.agents/runs/GH-49/TASK.md');
    writeFileSync(f, readFileSync(f, 'utf8').replace('https://github.com/o/site/issues/49', 'https://ghe.example.com/o/site/issues/49'));
    t.checks(GREEN);
    const r = t.merge('-R', 'github.com/o/site');
    assert.equal(r.status, 0, r.text);
    assert.match(r.err, /the CI result was not posted to GH-49: pull request 70 of github\.com\/o\/site is not known to be its delivery/);
    assert.deepEqual(t.ci(), []);
    assert.equal(t.merge('-R', 'ghe.example.com/o/site').status, 0);
    assert.match(t.ci()[0].body, /: pass /);
  } finally { t.done(); }
});

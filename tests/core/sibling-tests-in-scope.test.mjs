// @ts-check
// A403 (issue 395): existing tests that pin the planned output are found at plan time (PLAN.md `## Changed outputs`, the scan `agent.sh pipeline` prints), and an existing test file that
// still turns up during the run joins the frozen scope inside the approval the user gave before the run (the approved batch summary, or the plan approval of a single-task run): the refreeze
// asks no scope approval, writes no approval file, and the RED/GREEN records of the other files still count. Every other amendment keeps the scope refusal of today and writes the request.
// Every case drives the real control plane in a copied project; no clock, no wait, no real gh.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { greenRecords } from '../../control-plane/agents/scripts/core/testmeasure.mjs';
import { ledgerAppend } from '../../control-plane/agents/scripts/core/lock.mjs';
import { PathKinds } from '../../control-plane/agents/scripts/core/pathkind.mjs';
import { siblingCover, siblingInClass } from '../../control-plane/agents/scripts/core/siblingscope.mjs';
import { A, accepted, approveAsUser, buildState, commitAll, must, passAll, project, refused, rv, wclose, wev, wopen, writeReport } from '../lib/harness.mjs';
import { AB, batchApprove, fakes, mktask } from './batch-lib.mjs';

const RUN = '.agents/runs/LC';
const at = (/** @type {string} */ d, /** @type {string} */ f) => path.join(d, RUN, f);
const read = (/** @type {string} */ d, /** @type {string} */ f) => readFileSync(at(d, f), 'utf8');
const ledger = (/** @type {string} */ d) => read(d, 'LEDGER.log');
const put = (/** @type {string} */ d, /** @type {string} */ f, /** @type {string} */ t) => { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), t); };
const approvalNames = (/** @type {string} */ d) => { try { return readdirSync(at(d, 'approvals')).sort(); } catch { return []; } };

const MENU = 'tests/menu.test.mjs';
const ROUTES = 'tests/routes.test.mjs';
/** a test file that is not executable code, for a TRIVIAL run (text and configuration only) */
const MENU_TXT = 'tests/menu.test.txt';
const CHANGED = '\n## Changed outputs\n\n- `Docs`: a menu entry added after `Guide`\n- `/docs/`: the address is now built\n';
const SIBLINGS = (/** @type {string[]} */ ps) => `\n## Sibling tests\n\n${ps.map((p) => `- \`${p}\`: pins the old output\n`).join('')}`;

/**
 * A STANDARD run LC shaped like the site of the issue: one existing test asserts the rendered menu list, one asserts that an address is not built; both, an executable fixture script and a
 * product file are committed before the baseline (so they exist at base_sha). The run is classified and baselined, not frozen. @param {{ autonomy?: string, plan?: string, cls?: string, batchTask?: boolean }} [o]
 */
function site(o = {}) { return buildState(() => siteState(o)); }
/** @param {{ autonomy?: string, plan?: string, cls?: string, batchTask?: boolean }} o */
function siteState(o) {
  const cls = o.cls ?? 'STANDARD';
  const d = project({ fresh: true, cls, autonomy: o.autonomy ?? 'autonomous' });
  put(d, MENU, "import assert from 'node:assert/strict';\nassert.deepEqual(menuLabels(page), ['Home', 'Guide']);\n");
  put(d, ROUTES, "import assert from 'node:assert/strict';\nassert.ok(!existsSync(join(out, 'docs/index.html')), 'the docs page is not built');\n");
  put(d, MENU_TXT, 'expected menu order: home first\n');
  put(d, 'fixtures/build.mjs', 'export default function build() { return 1; }\n');
  put(d, 'extra.txt', 'product text\n');
  if (o.batchTask) mktask(d, 'LC', cls); // the task file a night batch plans from, in the baseline
  commitAll(d, 'site tests');
  must(d, ['classify', 'LC', cls]);
  must(d, ['baseline', 'LC']);
  if (cls !== 'TRIVIAL') appendFileSync(at(d, 'EVIDENCE.md'), 'discovered\n');
  appendFileSync(at(d, 'PLAN.md'), `${o.plan ?? ''}planned\n`);
  return d;
}

/** Freeze LC and start implementing; a supervised run first gets the user's plan approval (request, the user's message, approve), as a single-task run does. @param {string} d @param {boolean} supervised */
function frozen(d, supervised) {
  buildState(() => {
    if (supervised) { A(d, ['freeze', 'LC'], { bind: true }); approveAsUser(d, 'plan', 'approve plan'); }
    accepted(A(d, ['freeze', 'LC'], { bind: true }), 'freeze');
    must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  });
}

/**
 * RED then GREEN for the given targets, each in a worker window: the RED window changes the first target (the test), the GREEN window the implementation file (a GREEN needs an implementation
 * change since its RED, A198). @param {string} d @param {string} target
 */
function redGreen(d, target) {
  for (const [phase, res] of [['RED', 'fail'], ['GREEN', 'pass']]) {
    const w = wopen(d);
    appendFileSync(path.join(d, phase === 'RED' ? target.split(',')[0] : 'impl.txt'), `// ${phase}\n`);
    wev(d, phase, res, { target });
    wclose(d, w);
  }
}

/** Amendment 001 adds the given files to `## Sibling tests` (and `extra` to PLAN.md). @param {string} d @param {string[]} ps @param {string} [extra] */
function amendSiblings(d, ps, extra = '') {
  mkdirSync(at(d, 'amendments'), { recursive: true });
  writeFileSync(at(d, 'amendments/001.md'), '# Amendment: 001-sibling-tests\n\n## Trigger\n\nThe implementer is BLOCKED on existing tests the plan did not list.\n\n## Change\n\nAdds them to ## Sibling tests.\n');
  appendFileSync(at(d, 'PLAN.md'), `${SIBLINGS(ps)}${extra}`);
}

before(() => { site(); site({ autonomy: 'supervised' }); site({ autonomy: 'supervised', cls: 'TRIVIAL' }); });

test('AC-1: the plan-stage scan lists both existing tests with path:line and kind; listed under ## Sibling tests they are frozen in scope and not counted against max_scope_paths', () => {
  const d = site({ plan: CHANGED });
  const r = accepted(A(d, ['pipeline', 'LC']), 'pipeline');
  assert.match(r.out, /^sibling\.scan=tests\/menu\.test\.mjs:2 pinned-output value=Guide listed=no$/m, 'the menu test (the plan adds Docs after Guide) is a pinned output');
  assert.match(r.out, /^sibling\.scan=tests\/routes\.test\.mjs:2 not-built value=\/docs\/ listed=no$/m, 'the routes test claims the address is not built');
  assert.match(r.out, /^sibling\.unlisted=tests\/menu\.test\.mjs tests\/routes\.test\.mjs /m);

  appendFileSync(at(d, 'PLAN.md'), SIBLINGS([MENU, ROUTES]));
  const cfg = path.join(d, '.agents/config.yaml');
  writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(/^( {4}max_scope_paths:) 15$/m, '$1 1'));
  assert.match(accepted(A(d, ['pipeline', 'LC']), 'pipeline').out, /^sibling\.scan=tests\/menu\.test\.mjs:2 pinned-output value=Guide listed=yes$/m);
  const f = accepted(A(d, ['freeze', 'LC'], { bind: true }), 'freeze with one code path and two sibling tests under a limit of one');
  assert.doesNotMatch(f.text, /not listed under ## Sibling tests/, 'no warning once both are listed');
  const scope = rv(d, 'freeze', 'scope_paths').split(',');
  for (const p of [MENU, ROUTES]) assert.ok(scope.includes(p), `${p} is not in the frozen scope: ${scope}`);
});

test('AC-1: the freeze warns about a scanned test that ## Sibling tests does not list; a plan without ## Changed outputs prints no scan', () => {
  const d = site({ plan: CHANGED });
  const f = accepted(A(d, ['freeze', 'LC'], { bind: true }), 'freeze');
  assert.match(f.text, /warning: existing test\(s\) hold a value of PLAN\.md ## Changed outputs but are not listed under ## Sibling tests: tests\/menu\.test\.mjs:2 \(pinned-output, Guide\) tests\/routes\.test\.mjs:2 \(not-built, \/docs\/\)/);
  assert.doesNotMatch(accepted(A(site(), ['pipeline', 'LC']), 'pipeline').out, /^sibling\./m);
});

test('A412 (issue 402 finding 8): a value that is only a file extension (GH-47: `.md`) or shorter than 4 characters is not scanned; a real value on the same lines still is', () => {
  const d = site({ plan: '\n## Changed outputs\n\n- `.md`: pages are now Markdown\n- `*.html`: no longer built\n- `en`: a language code\n- `agents.md`: the new page\n' });
  const many = Array.from({ length: 12 }, (_, i) => `assert.ok(files[${i}].endsWith('.md') && !x.endsWith('.html'), 'en');`).join('\n');
  buildState(() => { put(d, 'tests/agents-page.test.mjs', `${many}\nassert.equal(page, 'agents.md');\n`); commitAll(d, 'GH-47 shaped test'); });
  const out = accepted(A(d, ['pipeline', 'LC']), 'pipeline').out;
  assert.doesNotMatch(out, /value=(\.md|\*\.html|en) /, out);
  assert.deepEqual(out.match(/^sibling\.scan=.*$/gm), ['sibling.scan=tests/agents-page.test.mjs:13 pinned-output value=agents.md listed=no'], out);
});

/** A supervised single-task run with the user's plan approval, RED/GREEN of impl.txt and impl_test.txt recorded, amendment 001 adding both site tests to ## Sibling tests (not refrozen yet). */
function blockedOnSiblings() {
  const d = site({ autonomy: 'supervised' });
  frozen(d, true);
  redGreen(d, 'impl.txt,impl_test.txt');
  amendSiblings(d, [MENU, ROUTES]);
  return d;
}

test('AC-2, AC-5, AC-6: a single-task run with the plan approval on record: the sibling refreeze asks nothing and writes no approval; the sealed row and the amendment name each file and the approval', () => {
  const d = blockedOnSiblings();
  assert.match(ledger(d), /event=approval-request .* detail=plan bound=[0-9a-f]{64} covers=sibling-tests$/m, 'the plan request carries the cover mark');
  const oldPlan = rv(d, 'freeze', 'plan_sha256');
  const names = approvalNames(d);
  const r = accepted(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'the in-class refreeze');
  assert.match(r.out, /sibling tests added in scope: tests\/menu\.test\.mjs tests\/routes\.test\.mjs \(covered by the plan approval \(approvals\/[0-9]{3}-plan\.yaml\); no scope approval asked/);
  assert.deepEqual(approvalNames(d), names, 'AC-6: no approval file and no approval request was written');
  assert.doesNotMatch(ledger(d), /event=approval-request [^\n]* detail=scope /, 'no scope approval request');
  const newPlan = rv(d, 'freeze', 'plan_sha256');
  assert.notEqual(newPlan, oldPlan);
  assert.match(ledger(d), new RegExp(`event=sibling-scope .* detail=amendment=001\\.md from=${oldPlan} to=${newPlan} added=tests/menu\\.test\\.mjs,tests/routes\\.test\\.mjs approval=plan:approvals/[0-9]{3}-plan\\.yaml$`, 'm'));
  const am = read(d, 'amendments/001.md');
  for (const p of [MENU, ROUTES]) assert.match(am, new RegExp(`^- \`${p.replace(/\./g, '\\.')}\`: an existing test file added to PLAN\\.md ## Sibling tests; covered by the plan approval \\(approvals/[0-9]{3}-plan\\.yaml\\), no scope approval asked$`, 'm'));
});

test('AC-3: after the sibling refreeze the earlier GREEN is still genuine; the added test files ask for no RED or GREEN of their own (A473) and are named in the note', () => {
  const d = blockedOnSiblings();
  buildState(() => accepted(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'the in-class refreeze'));
  const ctx = new Context({ env: { PATH: process.env.PATH ?? '' }, cwd: d, stdout: { write: () => true }, stderr: { write: () => true }, scriptPath: `${d}/.agents/scripts/agent.sh` }, `${d}/.agents/scripts/agent.sh`);
  const greens = greenRecords(ctx, 'LC');
  assert.equal(greens.length, 1);
  assert.equal(greens[0].genuine, true, 'the GREEN record of the earlier plan hash still counts');
  // A473 (issue 516): a test file is proved through the RED and GREEN of the product path it covers; before A473 each added test file needed records of its own
  const h = accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED with the added test files covered by the product path\'s cycle');
  assert.ok(h.text.includes(`note: no test asked for these test files (test code is proved through the RED and GREEN of the product path it covers): impl_test.txt ${MENU} ${ROUTES}\n`), `each added test file is named: ${h.text}`);
});

test('AC-5: the completion report must name every added test file in ## Amendments with the approval that covered it', () => {
  const d = blockedOnSiblings();
  buildState(() => accepted(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'the in-class refreeze'));
  redGreen(d, `${MENU},${ROUTES}`);
  buildState(() => {
    must(d, ['handoff', 'LC', 'IMPLEMENTED']); passAll(d); must(d, ['handoff', 'LC', 'CODE_DONE']);
    must(d, ['knowledge-done', 'LC', 'not_applicable', 'nothing durable changed in this synthetic test run']);
  });
  writeReport(d, '', '## Amendments', `- 001.md: adds ${MENU} to ## Sibling tests, covered by the plan approval`);
  refused(A(d, ['publish-completion-report', 'LC', 'markdown']), 'a report that leaves out one added file', `'## Amendments' does not name every sibling test file an in-class refreeze added with the approval that covered it: ${ROUTES} (plan approval)`);
  writeReport(d, '', '## Amendments', `- 001.md: adds ${MENU} and ${ROUTES} to ## Sibling tests, covered by the plan approval (no scope approval asked)`);
  accepted(A(d, ['publish-completion-report', 'LC', 'markdown']), 'publish');
});

test('AC-2: a single-task run with no plan approval on record (autonomous) still asks: the scope refusal of today, and the request is written', () => {
  const d = site();
  frozen(d, false);
  amendSiblings(d, [MENU]);
  const r = A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']);
  refused(r, 'a sibling refreeze nobody approved in advance', `the amendment adds scope paths ( ${MENU} ): a scope approval for this PLAN.md is required ('agent.sh request-approval LC scope')`);
  assert.ok(approvalNames(d).some((n) => /^[0-9]{3}-request-scope\.yaml$/.test(n)), 'the scope approval request is written');
  assert.doesNotMatch(ledger(d), /event=sibling-scope /);
});

const SCOPE_REFUSAL = (/** @type {string} */ added) => `the amendment adds scope paths (${added} ): a scope approval for this PLAN.md is required ('agent.sh request-approval LC scope')`;
/** The refusal of today, the scope request written, nothing recorded as in-class. @param {string} d @param {import('../lib/harness.mjs').Result} r @param {string} what @param {string} added */
function stillAsks(d, r, what, added) {
  refused(r, what, SCOPE_REFUSAL(added));
  assert.ok(approvalNames(d).some((n) => /^[0-9]{3}-request-scope\.yaml$/.test(n)), `${what}: the scope approval request is written`);
  assert.doesNotMatch(ledger(d), /event=sibling-scope /, what);
}

const STANDARD_CASES = [
  { what: 'a product path added to the front matter scope', added: ` extra.txt ${MENU}`, change: (/** @type {string} */ d) => { amendSiblings(d, [MENU]); writeFileSync(at(d, 'PLAN.md'), read(d, 'PLAN.md').replace('  - path: impl_test.txt', '  - path: extra.txt\n    criteria: [AC-1]\n    tdd_exemption: fixture file without executable behaviour to test here\n  - path: impl_test.txt')); } },
  { what: 'a test file that does not exist at base_sha', added: ` ${MENU} tests/new.test.mjs`, change: (/** @type {string} */ d) => { put(d, 'tests/new.test.mjs', 'new\n'); amendSiblings(d, [MENU, 'tests/new.test.mjs']); } },
  { what: 'a fixture file that review.executable_code names', added: ` ${MENU} fixtures/build.mjs`, change: (/** @type {string} */ d) => amendSiblings(d, [MENU, 'fixtures/build.mjs']) },
];
for (const c of STANDARD_CASES) {
  test(`AC-4: with the plan approval on record, a sibling addition with ${c.what} still stops with the scope refusal and writes the request`, () => {
    const d = site({ autonomy: 'supervised' });
    frozen(d, true);
    c.change(d);
    approveAsUser(d, 'plan', 'approve plan'); // a supervised refreeze first asks the plan approval of the amended PLAN.md, as before A403
    stillAsks(d, A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), c.what, c.added);
  });
}

/**
 * A supervised TRIVIAL run (no QA plan, so nothing but the amendment decides) with the plan approval, amendment 001 adding the text test file, plus `extra`; the plan approval of the amended
 * PLAN.md is given too unless `approveAmended` is false. @param {(d: string) => void} extra @param {boolean} [approveAmended]
 */
function trivialAmended(extra, approveAmended = true) {
  const d = site({ autonomy: 'supervised', cls: 'TRIVIAL' });
  frozen(d, true);
  amendSiblings(d, [MENU_TXT]);
  extra(d);
  if (approveAmended) approveAsUser(d, 'plan', 'approve plan'); // a supervised refreeze first asks the plan approval of the amended PLAN.md, as before A403
  return { d, r: A(d, ['refreeze', 'LC', '001.md']) };
}

test('AC-4: with the plan approval on record, a sibling addition in the same amendment as a changed acceptance criterion still asks', () => {
  const { d, r } = trivialAmended((x) => writeFileSync(at(x, 'TASK.md'), read(x, 'TASK.md').replace('- AC-1: lookup behavior', '- AC-1: lookup behavior, an empty key returns the default')));
  stillAsks(d, r, 'an acceptance criterion changed', ` ${MENU_TXT}`);
});

test('AC-4: with the plan approval on record, a sibling addition in the same amendment as a dependency still asks', () => {
  const { d, r } = trivialAmended((x) => appendFileSync(at(x, 'PLAN.md'), '\n## Dependencies\n\n- left-pad@1.3.0 - AC-1\n'));
  stillAsks(d, r, 'a dependency added', ` ${MENU_TXT}`);
});

test('AC-2: the same sibling addition alone in that TRIVIAL run is in class (the control of the two cases above)', () => {
  const { d, r } = trivialAmended(() => {}, false);
  accepted(r, 'the sibling addition alone');
  assert.match(ledger(d), /event=sibling-scope .* added=tests\/menu\.test\.txt approval=plan:approvals\/[0-9]{3}-plan\.yaml$/m);
});

/** A STANDARD run LC in a night batch planned now and approved by the user (the summary lists the sibling class), frozen and implementing. @param {(summary: string) => string} [edit] the summary as approved */
function batchRun(edit) {
  const F = fakes();
  const d = site({ batchTask: true });
  accepted(AB(F, d, ['batch-plan', 'LC']), 'batch-plan');
  if (edit) { const f = path.join(d, '.agents/local/batch/SUMMARY.md'); writeFileSync(f, edit(readFileSync(f, 'utf8'))); }
  batchApprove(d);
  frozen(d, false);
  return { F, d };
}

test('AC-2: a night-batch task whose approved summary lists the class: the sibling refreeze exits 0 with no scope request and no approval file; the summary lists the class as covered, not under NOT covered', () => {
  const { d } = batchRun();
  const summary = readFileSync(path.join(d, '.agents/local/batch/SUMMARY.md'), 'utf8');
  const section = (/** @type {string} */ h) => summary.slice(summary.indexOf(h), summary.indexOf('\n## ', summary.indexOf(h) + 3));
  assert.match(section('## What the approval covers'), /^- sibling tests: an amendment that only adds existing test files to PLAN\.md ## Sibling tests /m);
  assert.doesNotMatch(section('## NOT covered'), /sibling/i);
  assert.match(section('## NOT covered'), /any other scope expansion/);
  redGreen(d, 'impl.txt,impl_test.txt');
  amendSiblings(d, [MENU, ROUTES]);
  const names = approvalNames(d);
  const r = accepted(A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'the in-class refreeze of a batch task');
  assert.match(r.out, /covered by the batch approval \(approved summary of batch [0-9a-f]{12}\)/);
  assert.deepEqual(approvalNames(d), names, 'AC-6: no approval file and no request was written');
  assert.match(ledger(d), /event=sibling-scope .* added=tests\/menu\.test\.mjs,tests\/routes\.test\.mjs approval=batch:[0-9a-f]{12}$/m);
  assert.match(read(d, 'amendments/001.md'), /covered by the batch approval/);
});

test('AC-2: an already approved batch whose summary does not list the class keeps its behaviour: the sibling refreeze asks the user', () => {
  const { d } = batchRun((s) => s.split('\n').filter((l) => !l.startsWith('- sibling tests: ')).join('\n').replace('any other scope expansion', 'a scope expansion'));
  amendSiblings(d, [MENU]);
  stillAsks(d, A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), 'an old summary', ` ${MENU}`);
});

/** A context of the core over a project, for the pure checks. @param {string} d */
const coreCtx = (d) => new Context({ env: { PATH: process.env.PATH ?? '' }, cwd: d, stdout: { write: () => true }, stderr: { write: () => true }, scriptPath: `${d}/.agents/scripts/agent.sh` }, `${d}/.agents/scripts/agent.sh`);

const PRODUCT_LOOKALIKES = ['app/test/page.tsx', 'src/components/SpeedTest.tsx', 'scripts/test_deploy.sh'];
/** test setup and helper code under a test folder: it runs before every test and decides GREEN (review round 2) */
/** helper code in a fixture folder: fake binaries without an extension, code extensions in another case, an unknown extension (review round 3) */
const FIXTURE_CODE = ['tests/fixtures/bin/gh', 'tests/fixtures/bin/fake-git', 'tests/fixtures/setup.JS', 'tests/fixtures/run.SH', 'tests/fixtures/x.coffee', 'tests/fixtures/.env', 'tests/__snapshots__/menu.test.mjs.snap', 'tests/a.test.snap', 'tests/fixtures/expected.golden'];
const SETUP_CODE = ['tests/conftest.py', 'test/setup.js', 'tests/e2e/global-setup.ts', 'test/helpers/db.rb', 'tests/__init__.py', 'tests/browser/x.mjs', 'tests/helpers/db.test.helper.js'];

test('AC-4 (review round 1): a test-like NAME is not enough: product files that match the test globs are out of class, the test shapes of the issue are in', () => {
  const pk = new PathKinds(coreCtx(site()));
  for (const p of PRODUCT_LOOKALIKES) assert.equal(pk.siblingOk(p), true, `fixture: ${p} matches the A362 sibling globs`);
  for (const p of [...PRODUCT_LOOKALIKES, ...SETUP_CODE, 'fixtures/build.mjs', 'tests/fixtures/setup.mjs', 'src/x/test/y.ts', 'tests/../src/a.test.js', 'tests/snapshot.json', ...FIXTURE_CODE]) assert.equal(siblingInClass(pk, p), false, `${p} must ask for the scope approval`);
  for (const p of ['tests/agents-page.test.mjs', 'tests/synced-routes.test.mjs', 'tests/browser/menu.spec.ts', 'tests/menu.test.txt', 'tests/fixtures/menu.json', 'src/__tests__/menu.test.ts', 'tests/fixtures/page.HTML', 'tests/fixtures/menu.yml', 'tests/fixtures/logo.png']) assert.equal(siblingInClass(pk, p), true, `${p} is an existing test or test-data file`);
});

for (const [what, paths] of /** @type {Array<[string, string[]]>} */ ([['product files with test-like names', PRODUCT_LOOKALIKES], ['test setup and helper code', SETUP_CODE.slice(0, 3)], ['helper code in a fixture folder', FIXTURE_CODE.slice(0, 3)]])) test(`AC-4 (review rounds 1, 2): ${what} listed as sibling tests still ask, with the plan approval on record`, () => {
  const d = buildState(() => {
    const x = project({ fresh: true, cls: 'STANDARD', autonomy: 'supervised' });
    for (const p of paths) put(x, p, 'export default function Page() { return null; }\n');
    commitAll(x, 'product');
    must(x, ['classify', 'LC', 'STANDARD']); must(x, ['baseline', 'LC']);
    appendFileSync(at(x, 'EVIDENCE.md'), 'discovered\n'); appendFileSync(at(x, 'PLAN.md'), 'planned\n');
    return x;
  });
  frozen(d, true);
  amendSiblings(d, paths);
  approveAsUser(d, 'plan', 'approve plan');
  stillAsks(d, A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']), what, ` ${paths.join(' ')}`);
  for (const p of paths) assert.ok(!rv(d, 'freeze', 'scope_paths').split(',').includes(p), `${p} entered the scope`);
});

/**
 * An autonomous run (no plan approval of its own) whose sealed ledger is given one plan request row and one plan approval row for the frozen plan, then amendment 001 adding the menu test.
 * The rows are written with the ledger writer, as `request-approval` and `approve` write them, so only the consent fields differ between the cases. @param {string} request @param {string} approval
 */
function consentRows(request, approval) {
  const d = site();
  frozen(d, false);
  const plan = rv(d, 'freeze', 'plan_sha256');
  ledgerAppend(path.join(d, RUN), 'lead', 'approval-request', '-', '-', request.replace('<P>', plan));
  ledgerAppend(path.join(d, RUN), 'lead', 'approval', '-', '-', approval.replace('<P>', plan));
  amendSiblings(d, [MENU]);
  return { d, r: A(d, ['refreeze', 'LC', '001.md', '--rebind-qa']) };
}
const TOKEN = `approvals/009-plan.yaml@${'0'.repeat(64)}`;

test('AC-2 (review round 1): a plan approval whose request carries no cover mark (a request made before A403) gives no in-class refreeze', () => {
  const { d, r } = consentRows('plan bound=<P>', `${TOKEN} plan source=prompt_capture answered_by=user bound=<P>`);
  stillAsks(d, r, 'a request without covers=sibling-tests', ` ${MENU}`);
});

test('AC-2 (review round 1): a plan approval not answered by the user from a captured message or the terminal gives no in-class refreeze', () => {
  for (const approval of [`${TOKEN} plan source=prompt_capture answered_by=lead bound=<P>`, `${TOKEN} plan source=batch answered_by=user bound=<P>`]) {
    const { d, r } = consentRows('plan bound=<P> covers=sibling-tests', approval);
    stillAsks(d, r, approval, ` ${MENU}`);
  }
});

test('AC-2 (review round 1): the control of the consent cases: the user\'s captured approval of a marked request does give the in-class refreeze', () => {
  const { d, r } = consentRows('plan bound=<P> covers=sibling-tests', `${TOKEN} plan source=prompt_capture answered_by=user bound=<P>`);
  accepted(r, 'the marked request answered by the user');
  assert.match(ledger(d), /event=sibling-scope .* approval=plan:approvals\/009-plan\.yaml$/m);
});

test('AC-2 (review round 1): the batch cover never applies to a run classified CRITICAL, even when the approved summary lists the task and the class', () => {
  const { d } = batchRun();
  const ctx = coreCtx(d);
  assert.match(siblingCover(ctx, 'LC'), /^batch:[0-9a-f]{12}$/, 'fixture: the STANDARD batch task is covered');
  const runYaml = at(d, 'RUN.yaml');
  const before = readFileSync(runYaml, 'utf8');
  writeFileSync(runYaml, before.replace(/^( {2}classification:) "?STANDARD"?$/m, '$1 "CRITICAL"'));
  assert.notEqual(readFileSync(runYaml, 'utf8'), before, 'fixture: the classification was rewritten');
  assert.equal(siblingCover(coreCtx(d), 'LC'), '', 'a CRITICAL run is not covered by the batch');
});

test('AC-4 (review round 2): a trailing blank added on a line outside ## Sibling tests makes the amendment out of class (the rest of PLAN.md is compared byte for byte)', () => {
  const { d, r } = trivialAmended((x) => writeFileSync(at(x, 'PLAN.md'), read(x, 'PLAN.md').replace('one storage map; no new module\n', 'one storage map; no new module \n')));
  assert.match(read(d, 'PLAN.md'), /^one storage map; no new module $/m, 'fixture: the edit landed');
  stillAsks(d, r, 'a whitespace edit outside the sibling section', ` ${MENU_TXT}`);
});

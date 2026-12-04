// @ts-check
// A424 (issue 429 AC-1 to AC-4): proofline's own lessons and knowledge writes inside a run are not code changes. A `lessons promote` that the frozen plan names as a lead step, run with the
// user's `rule:` approval on the last attested tree, is attested like a worker window (no tree approval); any other change of AGENTS.md outside a window still needs one. What the knowledge
// step ADDS to a lessons, design or wiki document of the plan scope leaves every gate as it was; a changed code or test file in the scope still makes the gates stale. The GH-53 plan step
// (`agent.sh lessons promote GH-53 lc-3b11f58f`, scope AGENTS.md and docs/wiki/lessons/observations.md) and the GH-52/GH-53 knowledge notes are replayed on a harness run.
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { A, accepted, commitAll, copyOf, must, passAll, refused, say, scaffold, useCoreRun, wclose, wev, wopen, writeReport } from '../lib/harness.mjs';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { installWikiLint } from './gates-s3-lib.mjs';

useCoreRun(runCore);
const RUN = '.agents/runs/LC';
const PAGE = 'docs/wiki/lessons/observations.md';
const DESIGN = 'docs/design/DESIGN.md';
const WIKI = 'docs/wiki/concepts/ci-time-budgets.md';
const CODE = 'src/budget.mjs';
const EX = '    tdd_exemption: a document the run changes, no executable behaviour';
const sha = (/** @type {string} */ f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const ledger = (/** @type {string} */ d) => readFileSync(path.join(d, RUN, 'LEDGER.log'), 'utf8');

/**
 * An orchestrated STANDARD run whose plan scope holds AGENTS.md, the observations page, DESIGN.md, a wiki page and a code file, at IMPLEMENTING after the RED window. A candidate lesson of
 * an earlier run (OLD) is on the page; with STEP the frozen plan names `agent.sh lessons promote LC <cand>` as the lead step of AC-1 (GH-53 PLAN.md:123-129).
 * @param {boolean} step @returns {{ d: string, cand: string }}
 */
function run(step) {
  const d = scaffold({ cls: 'STANDARD', topology: 'orchestrated', autonomy: 'manual', fresh: true });
  mkdirSync(path.join(d, '.agents/runs/OLD/gates'), { recursive: true });
  writeFileSync(path.join(d, '.agents/runs/OLD/gates/001-REVIEW_SMALL.yaml'), 'task_id: "OLD"\ngate: "REVIEW_SMALL"\nresult: "fail"\nfocus: "rules+tests"\nfinding: REVIEW_SMALL-1|blocking|impl.txt:1|a check job ran past its time budget|traced\n');
  const src = `gate:OLD/001-REVIEW_SMALL#REVIEW_SMALL-1@${sha(path.join(d, '.agents/runs/OLD/gates/001-REVIEW_SMALL.yaml'))}`;
  const cand = (/lc-[0-9a-f]{8}/.exec(must(d, ['lessons', 'write', 'OLD', src, 'Give every CI job a timeout-minutes value.']).out) ?? [''])[0];
  writeFileSync(path.join(d, 'AGENTS.md'), '# Project\n\n## Project rules\n\n- keep it small\n');
  for (const [f, t] of [[DESIGN, '# Design\n\n## Decisions\n\n- CI jobs have budgets.\n'], [WIKI, '---\ntitle: ci-time-budgets\nstatus: current\nsource: AGENTS.md\n---\n\n# CI time budgets\n\nEach job states its budget.\n'], [CODE, 'export const budget = 5;\n']]) { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), t); }
  const plan = path.join(d, RUN, 'PLAN.md');
  const extra = ['AGENTS.md', PAGE, DESIGN, WIKI].flatMap((p) => [`  - path: ${p}`, '    criteria: [AC-1]', EX]);
  writeFileSync(plan, readFileSync(plan, 'utf8').replace('  - path: impl_test.txt', [...extra, `  - path: ${CODE}`, '    criteria: [AC-1]', EX, '  - path: impl_test.txt'].join('\n'))
    + (step ? `\n## AC-1: lesson promotion (lead step, not implementer work)\n\nAfter the user's approval of rule:${cand} the lead runs \`agent.sh lessons promote LC ${cand}\` before VERIFY.\n` : ''));
  commitAll(d, 'baseline');
  must(d, ['classify', 'LC', 'STANDARD']); must(d, ['baseline', 'LC']);
  appendFileSync(plan, 'planned\n');
  accepted(A(d, ['freeze', 'LC'], { bind: true }), 'freeze'); must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  const w = wopen(d); appendFileSync(path.join(d, 'impl_test.txt'), 'test: lookup returns the stored value\n'); wev(d, 'RED', 'fail'); wclose(d, w);
  return { d, cand };
}
/** The user's `rule:` approval through the prompt hook. @param {string} d @param {string} cand */
function ruleApproved(d, cand) {
  must(d, ['request-approval', 'LC', `rule:${cand}`]);
  say(d, `approve rule ${cand}`);
  must(d, ['approve-pending', 'LC']);
}
const requests = (/** @type {string} */ d) => readdirSync(path.join(d, RUN, 'approvals')).filter((n) => n.includes('-request-tree'));
/** The GREEN window of the implementer and the IMPLEMENTED handoff. @param {string} d */
function green(d) {
  const w = wopen(d); appendFileSync(path.join(d, 'impl.txt'), 'impl: lookup returns the stored value\n'); wev(d, 'GREEN', 'pass'); wclose(d, w);
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
}

test('429 AC-1: the approved lessons promote step of the frozen plan is attested: the next implementer window opens, no tree request, the ledger names the two files', () => {
  const { d, cand } = run(true);
  ruleApproved(d, cand);
  const r = accepted(A(d, ['lessons', 'promote', 'LC', cand]), 'promote');
  assert.match(r.out, /^plan step attested: LC WINDOW-2 \(lessons promote lc-[0-9a-f]{8}, the user's approval \d{3}-rule-lc-[0-9a-f]{8}\.yaml\)/m, r.out);
  const row = ledger(d).split('\n').find((l) => / event=lessons-promote /.test(l)) ?? '';
  assert.match(row, new RegExp(`detail=worker-evidence/WINDOW-2\\.yaml@[0-9a-f]{64} rule=${cand} approval=\\S+ files=AGENTS\\.md@${sha(path.join(d, 'AGENTS.md'))},docs/wiki/lessons/observations\\.md@${sha(path.join(d, PAGE))} tree=`), row);
  green(d);   // the next implementer launch opens its window on the promoted tree
  assert.deepEqual(requests(d), [], 'a tree approval was requested');
  // after IMPLEMENTED (the GH-53 moment): a second approved step of another candidate, then IMPLEMENTED again on the attested tree
  const e = copyOf(d);
  assert.ok(readFileSync(path.join(e, 'AGENTS.md'), 'utf8').includes(`(lesson ${cand})`));
  accepted(A(e, ['handoff', 'LC', 'IMPLEMENTED']), 'IMPLEMENTED again after the attested promote');
});

test('429 AC-2: AGENTS.md changed outside every window by anything but the approved plan step still needs the tree approval', () => {
  const opens = (/** @type {string} */ d, /** @type {string} */ what) => refused(A(d, ['window-open', 'LC']), what, 'is not the last implementer-attested tree');
  // a hand edit
  let { d, cand } = run(true);
  appendFileSync(path.join(d, 'AGENTS.md'), '- a rule typed by hand\n');
  opens(d, 'a hand edit of AGENTS.md');
  // a promote the plan does not name, with the user's approval
  ({ d, cand } = run(false));
  ruleApproved(d, cand);
  const r = accepted(A(d, ['lessons', 'promote', 'LC', cand]), 'promote without a plan step');
  assert.ok(!r.out.includes('plan step attested'), r.out);
  assert.match(ledger(d), new RegExp(` event=lessons-promote [^\\n]*detail=rule=${cand} files=AGENTS\\.md@[0-9a-f]{64},docs/wiki/lessons/observations\\.md@[0-9a-f]{64} attested=no\\n`));
  opens(d, 'a promote with no plan step');
  // the plan step, but the tree had already moved before the promote: nothing is attested
  ({ d, cand } = run(true));
  ruleApproved(d, cand);
  appendFileSync(path.join(d, DESIGN), 'an edit outside every window\n');
  assert.ok(!accepted(A(d, ['lessons', 'promote', 'LC', cand]), 'promote on a moved tree').out.includes('plan step attested'));
  opens(d, 'a promote on a tree that had already moved');
  // the plan step without the rule approval: the promote itself is refused and nothing is written
  ({ d, cand } = run(true));
  refused(A(d, ['lessons', 'promote', 'LC', cand]), 'promote without the rule approval', 'promotion refused');
  // a window record written by hand that claims the promote (no ledger row binds it)
  ({ d, cand } = run(true));
  appendFileSync(path.join(d, 'AGENTS.md'), `- Give every CI job a timeout-minutes value. (lesson ${cand})\n`);
  const ev = path.join(d, RUN, 'worker-evidence');
  const last = readFileSync(path.join(ev, 'WINDOW-1.yaml'), 'utf8').match(/after_sha256: "([0-9a-f]+)"/)?.[1] ?? '';
  const now = /^([0-9a-f]+)$/m.exec(must(d, ['patch-fingerprint', 'LC']).out)?.[1] ?? '';
  writeFileSync(path.join(ev, 'WINDOW-2.yaml'), `task_id: "LC"\nseq: 2\nrole: "lead"\ntopology: "orchestrated"\nbefore_sha256: "${last}"\nafter_sha256: "${now}"\nexit_status: "0"\nlessons_promote: "${cand}"\n`);
  refused(A(d, ['window-open', 'LC']), 'a forged promote window', 'no lessons-promote command bound it');
});

/** A run at CODE_DONE with every gate passed (the knowledge step). */
function knowledgeStep() {
  const { d } = run(false);
  green(d);
  passAll(d);
  must(d, ['handoff', 'LC', 'CODE_DONE']);
  return d;
}
const facts = (/** @type {string} */ d) => must(d, ['report-facts', 'LC']).out;
const gateLines = (/** @type {string} */ d) => facts(d).split('\n').filter((l) => /Gate [A-Z_]+:/.test(l)).join('\n');

test('429 AC-3: lessons write, a DESIGN.md note and a wiki note in the knowledge step leave every gate as it was, and the additions stay', () => {
  const d = knowledgeStep();
  const before = gateLines(d);
  assert.ok(before !== '' && !/stale/.test(before), before);
  const src = `gate:LC/${readdirSync(path.join(d, RUN, 'gates')).find((n) => n.endsWith('-VERIFY.yaml'))?.replace(/\.yaml$/, '')}@${sha(path.join(d, RUN, 'gates', readdirSync(path.join(d, RUN, 'gates')).find((n) => n.endsWith('-VERIFY.yaml')) ?? ''))}`;
  accepted(A(d, ['lessons', 'write', 'LC', src, 'State the CI time budget of a job in the wiki.']), 'lessons write in the knowledge step');
  appendFileSync(path.join(d, DESIGN), '\n## Decision note (LC)\n\n- The CI budgets are stated per job.\n');
  appendFileSync(path.join(d, WIKI), '\nLC added the per-job budget table.\n');
  assert.equal(gateLines(d), before, 'a knowledge addition made a gate stale');
  assert.ok(readFileSync(path.join(d, PAGE), 'utf8').includes('State the CI time budget of a job in the wiki.'));
  assert.ok(readFileSync(path.join(d, DESIGN), 'utf8').includes('Decision note (LC)'));
  // a CHANGE (not an addition) of a document the gates read makes them stale: the safe side
  const e = copyOf(d);
  writeFileSync(path.join(e, DESIGN), readFileSync(path.join(e, DESIGN), 'utf8').replace('- CI jobs have budgets.', '- CI jobs have no budgets.'));
  assert.match(gateLines(e), /stale/, 'an edit of gated text left every gate fresh');
  // the run still reaches DONE with the additions in place (the CODE_DONE tree and the window chain are unchanged)
  installWikiLint(d); writeFileSync(path.join(d, '.agents/KNOWLEDGE.md'), '# Knowledge\n');
  must(d, ['knowledge-done', 'LC']);
  writeReport(d);
  must(d, ['publish-completion-report', 'LC', 'markdown']);
  accepted(A(d, ['handoff', 'LC', 'DONE']), 'DONE with the knowledge additions');
});

test('429 AC-4: a code file of the plan scope changed in the knowledge step makes the gates stale', () => {
  const d = knowledgeStep();
  appendFileSync(path.join(d, DESIGN), '\n- note\n');
  appendFileSync(path.join(d, CODE), 'export const extra = 1;\n');
  assert.match(gateLines(d), /stale/, 'a code change in the knowledge step left every gate fresh');
});

// ---- review round 1 (A424.3): only a markdown document, only from a line end, only by the run that judges it -----------------------------------------------------------------

/** A STANDARD run at IMPLEMENTED, every gate passed, whose plan scope holds DOC (FIRST at base; the GREEN window appends ADD). @param {string} doc @param {string} first @param {string} add */
function docRun(doc, first, add) {
  const d = scaffold({ cls: 'STANDARD', topology: 'orchestrated', autonomy: 'manual', fresh: true });
  mkdirSync(path.dirname(path.join(d, doc)), { recursive: true }); writeFileSync(path.join(d, doc), first);
  const plan = path.join(d, RUN, 'PLAN.md');
  writeFileSync(plan, readFileSync(plan, 'utf8').replace('  - path: impl_test.txt', [`  - path: ${doc}`, '    criteria: [AC-1]', EX, '  - path: impl_test.txt'].join('\n')));
  commitAll(d, 'baseline');
  must(d, ['classify', 'LC', 'STANDARD']); must(d, ['baseline', 'LC']);
  appendFileSync(plan, 'planned\n');
  accepted(A(d, ['freeze', 'LC'], { bind: true }), 'freeze'); must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  let w = wopen(d); appendFileSync(path.join(d, 'impl_test.txt'), 'test\n'); wev(d, 'RED', 'fail'); wclose(d, w);
  w = wopen(d); appendFileSync(path.join(d, 'impl.txt'), 'impl\n'); appendFileSync(path.join(d, doc), add); wev(d, 'GREEN', 'pass'); wclose(d, w);
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  passAll(d);
  return d;
}
const gatesOf = (/** @type {string} */ d) => must(d, ['report-facts', 'LC']).out.split('\n').filter((l) => /Gate [A-Z_]+:/.test(l)).join('\n');

test('429 review round 1: a YAML document of the plan scope and a markdown one whose reviewed text ends mid-line keep no gate when the knowledge step appends to them', () => {
  for (const [doc, first, add, more] of [['docs/product/flags.yaml', 'flags:\n  checkout_v2: false\n', '  search_v2: false\n', '  checkout_v2: true\n'],
    [DESIGN, '# Design\n\n## Decisions\n\n', '- CI jobs have budgets', ' of 30 minutes, then drop them\n']]) {
    const d = docRun(doc, first, add);
    must(d, ['handoff', 'LC', 'CODE_DONE']);
    assert.doesNotMatch(gatesOf(d), /stale/, doc);
    appendFileSync(path.join(d, doc), more);
    assert.match(gatesOf(d), /stale/, `${doc}: the append kept the gates`);
  }
});

test('429 review round 1: the knowledge base of ANOTHER run at CODE_DONE never hides an append from the gates of the run that judges the document', () => {
  const a = docRun(DESIGN, '# Design\n\n## Decisions\n\n- CI jobs have budgets.\n', '- the reviewed decision.\n');
  must(a, ['handoff', 'LC', 'CODE_DONE']);
  const b = docRun(DESIGN, '# Design\n\n## Decisions\n\n- CI jobs have budgets.\n', '- the reviewed decision.\n');
  cpSync(path.join(a, RUN), path.join(b, '.agents/runs/OLD'), { recursive: true });   // run A's records in B's project: CODE_DONE, the same document in its scope
  assert.doesNotMatch(gatesOf(b), /stale/);
  appendFileSync(path.join(b, DESIGN), '- an unreviewed decision added after every gate passed: drop the CI budgets.\n');
  assert.match(gatesOf(b), /stale/, 'another run at CODE_DONE kept the gates of the judging run');
});

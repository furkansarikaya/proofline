// @ts-check
// A416 (issue 408 AC-3, AC-4): the user's standing document-exemption preference and the task that needs its own run for a new dependency.
// AC-3: option c of the `exempt` question, typed by the user, is kept for the project; a later plan asks no document question for the paths it covers, still asks for an .mdx
// page, and a row no message of the user's says is ignored; `revoke tdd-exempt-docs` (the user's own message) brings the question back.
// AC-4: a task whose text declares a new dependency is named before the questions with `/proofline run <N>` and left out; a batch of only such tasks is refused.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { docPreferenceCovers } from '../../control-plane/agents/scripts/core/standing.mjs';
import { A, AB, batchApprove, binstall, bnew, fakes, gOk, has, lines, mktask, orderIds, put, readIf, say, summaryOf } from './batch-lib.mjs';

const body = (/** @type {string} */ ctx) => `## Goal\n\nIt works.\n\n## Context\n\n${ctx}\n\n## Acceptance criteria\n\n- AC-1: the page lists three rows\n\n## Out of scope\n\n- Other.\n\n## Constraints\n\n- POSIX sh.\n\n## Risks\n\n- None.\n\n## Suggested class\n\nSTANDARD because it is small.\n`;
const task = (/** @type {string} */ dir, /** @type {string} */ id, /** @type {string} */ ctx) => put(`${dir}/.agents/tasks/${id}.md`, `# Task: ${id} — page\n\n${body(ctx)}`);
const lint = (/** @type {string} */ dir) => lines(`${dir}/.agents/local/batch/lint.tsv`).map((l) => l.split('\t'));
// a fixed epoch far after any summary (no clock read): the history name is <epoch>-<8 hex>.txt
const hist = (/** @type {string} */ dir, /** @type {number} */ k, /** @type {string} */ text) => put(`${dir}/.agents/local/prompts/history/${4000000000 + k}-${(0xabc00000 + k).toString(16)}.txt`, text);

test('AC-3: option c typed by the user becomes the standing preference; later plans skip document paths, keep asking .mdx; a planted row and a revoke bring the question back', () => {
  const F = fakes(); const dir = bnew();
  task(dir, 'D-1', 'Writes `docs/guide.md` and `docs/adr/0001-x.md`.');
  task(dir, 'M-1', 'Writes `docs/guide2.md` and `docs/page.mdx`.');
  task(dir, 'J-1', 'Writes `docs/guide3.md` and `docs/openapi.json`.');
  gOk(dir, ['add', '-A']); binstall(dir, { remote: false });
  // never chosen: the question is asked as before, now with the standing option c
  assert.equal(AB(F, dir, ['batch-plan', 'D-1']).status, 0);
  let q = lint(dir).filter((r) => r[2] === 'exempt');
  assert.equal(q.length, 1, summaryOf(dir));
  assert.match(q[0][4], /^a\) tdd_exemption .*\[recommended\]\|b\) a test for each path .*\|c\) as a, and keep it as my standing preference/);
  assert.ok(summaryOf(dir).includes('(docs/adr/0001-x.md docs/guide.md)'));
  batchApprove(dir);
  // "all recommended" is option a: no preference
  hist(dir, 1, 'all recommended\n');
  assert.equal(AB(F, dir, ['batch-answer']).status, 0);
  assert.ok(!has(`${dir}/.agents/local/standing/STANDING.tsv`), 'all recommended made a standing preference');
  // the typed c
  hist(dir, 2, `${q[0][0]} c\n`);
  const r = AB(F, dir, ['batch-answer']);
  assert.equal(r.status, 0, r.text);
  assert.match(r.out, /standing preference tdd-exempt-docs is recorded/);
  assert.match(readIf(`${dir}/.agents/local/standing/STANDING.tsv`), /^preference\ttdd-exempt-docs\tproject\t[0-9a-f]{64}\t[0-9]+-[0-9a-f]{8}\.txt#[0-9a-f]{64}\t[^\t]+\tuser\tbatch:[0-9a-f]{12}:Q1\tq1\n$/);
  // a later batch: no document question for D-1; M-1 is asked for its .mdx page only; the summary shows the preference in force
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'D-1', 'M-1']).status, 0);
  q = lint(dir).filter((r2) => r2[2] === 'exempt');
  assert.deepEqual(q.map((r2) => r2[1]), ['M-1'], summaryOf(dir));
  assert.match(q[0][3], /names 1 content or document path\(s\) \(docs\/page\.mdx\)/);
  assert.match(summaryOf(dir), /^- standing preference tdd-exempt-docs: prose documents .* option c of Q1 /m);
  // review round 1: a data file under docs/ is still asked while the preference stands
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'J-1']).status, 0);
  q = lint(dir).filter((r2) => r2[2] === 'exempt');
  assert.ok(q.length === 1 && q[0][3].includes('(docs/openapi.json)'), summaryOf(dir));
  // a row whose message does not give option c (a planted row citing a real message of the user) carries nothing
  const row = readIf(`${dir}/.agents/local/standing/STANDING.tsv`);
  // review round 1: a row citing the user's real "Q1 c" but no exempt answer of that batch (another batch id: the message could answer a class question) carries nothing
  put(`${dir}/.agents/local/standing/STANDING.tsv`, row.replace(/\tbatch:[0-9a-f]{12}:Q1\t/, '\tbatch:000000000000:Q1\t'));
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'D-1']).status, 0);
  assert.equal(lint(dir).filter((r2) => r2[2] === 'exempt').length, 1, 'a row without the exempt answer record removed the question');
  const planted = row.replace(/\t[0-9]+-[0-9a-f]{8}\.txt#[0-9a-f]{64}\t/, () => {
    hist(dir, 3, 'Q1 a\n');
    const name = `${4000000003}-${(0xabc00003).toString(16)}.txt`;
    return `\t${name}#${createHash('sha256').update('Q1 a\n', 'latin1').digest('hex')}\t`;
  });
  put(`${dir}/.agents/local/standing/STANDING.tsv`, planted);
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'D-1']).status, 0);
  assert.equal(lint(dir).filter((r2) => r2[2] === 'exempt').length, 1, 'a row without the user\'s message removed the question');
  put(`${dir}/.agents/local/standing/STANDING.tsv`, row);
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'D-1']).status, 0);
  assert.equal(lint(dir).filter((r2) => r2[2] === 'exempt').length, 0);
  // the agent cannot revoke on its own; the user's message "revoke tdd-exempt-docs" can, and the question is back
  say(dir, 'please continue');
  assert.notEqual(A(dir, ['standing', 'revoke', 'tdd-exempt-docs']).status, 0);
  say(dir, 'revoke tdd-exempt-docs');
  assert.equal(A(dir, ['standing', 'revoke', 'tdd-exempt-docs']).status, 0);
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'D-1']).status, 0);
  assert.equal(lint(dir).filter((r2) => r2[2] === 'exempt').length, 1);
});

test('AC-4: a task that declares a new dependency is named before the questions with /proofline run and left out; a batch of only that task is not offered', () => {
  const F = fakes(); const dir = bnew();
  task(dir, 'DEP-1', 'New dependency: `pagefind` as an exact version. Writes `src/search.js`.');
  task(dir, 'NO-1', 'No new dependency. Writes `src/a.js`.');
  mktask(dir, 'T-1', 'STANDARD');
  gOk(dir, ['add', '-A']); binstall(dir, { remote: false });
  assert.equal(AB(F, dir, ['batch-plan', 'DEP-1', 'NO-1', 'T-1']).status, 0);
  const sum = summaryOf(dir);
  const named = sum.indexOf('## Needs its own run: a new dependency (A416)');
  assert.ok(named > 0 && named < sum.indexOf('## Pre-flight questions'), sum);
  assert.match(sum, /^- DEP-1: its text declares a new dependency, which needs your own approval; a batch does not cover it, so it is left out: run it as a single task with \/proofline run DEP-1$/m);
  assert.ok(!sum.includes('- NO-1: its text declares'), 'a task that rules out a new dependency was named');
  assert.equal(orderIds(dir), 'NO-1 T-1');
  assert.ok(!lint(dir).some((r) => r[2] === 'dep'), 'the old dependency question is still asked');
  const dq = lint(dir).filter((r) => r[2] === 'deprun');
  assert.deepEqual(dq.map((r) => r[1]), ['DEP-1']);
  // the batch of only that task: refused before any summary or approval request
  const r = AB(F, dir, ['batch-plan', '--replace', 'DEP-1']);
  assert.notEqual(r.status, 0);
  assert.match(r.err, /DEP-1: its text declares a new dependency.*\/proofline run DEP-1/);
  assert.match(r.err, /no task can be batched; nothing was written/);
  // review round 1: the reading can be wrong; "all recommended" keeps it out, the user's typed b takes it back at the next plan, which says so
  batchApprove(dir);
  hist(dir, 10, 'all recommended\n');
  assert.equal(AB(F, dir, ['batch-answer']).status, 0);
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'DEP-1', 'NO-1', 'T-1']).status, 0);
  assert.equal(orderIds(dir), 'NO-1 T-1');
  batchApprove(dir);
  const q2 = lint(dir).find((x) => x[2] === 'deprun');
  hist(dir, 11, `${q2?.[0]} b\n`);
  assert.equal(AB(F, dir, ['batch-answer']).status, 0);
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'DEP-1', 'NO-1', 'T-1']).status, 0);
  assert.ok(orderIds(dir).split(' ').includes('DEP-1'), orderIds(dir));
  assert.match(summaryOf(dir), /^- DEP-1: its text reads as declaring a new dependency, but you answered b \(no dependency\) in your message [0-9]+-[0-9a-f]{8}\.txt/m);
});

test('A416 review round 1: the preference covers prose documents only, as plain relative paths', () => {
  for (const p of ['docs/guide.md', 'docs/adr/0001-x.md', 'README.MD', 'docs/x.rst', 'docs/x.adoc']) assert.ok(docPreferenceCovers(p), p);
  for (const p of ['docs/openapi.json', 'docs/config.yaml', 'docs/schema.graphql', 'docs/x.ipynb', 'docs/x.MJS', 'docs/page.mdx', 'docs/../src/data.md', './docs/x.md', '/docs/x.md', 'docs//x.md', 'docs\\x.md', ' docs/x.md', 'docs/a b.md', 'docs/a\nb.md', 'docs/x.md\t']) assert.ok(!docPreferenceCovers(p), p);
});

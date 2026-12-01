// @ts-check
// A419 items 4 and 5: option c of the batch `accept` question keeps the listed DESIGN.md rationales for the project, and option c of a `split` question keeps "proceed without
// splitting" up to the bound that question stated. Both only from the user's typed answer (A416 mechanism): a later batch-plan does not ask them again, a changed rationale line
// or a larger task is asked again, and a row an agent plants carries nothing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { splitPreferenceBound } from '../../control-plane/agents/scripts/core/standing.mjs';
import { AB, batchApprove, binstall, bnew, fakes, gOk, lines, put, readIf, summaryOf } from './batch-lib.mjs';

const body = (/** @type {string} */ ctx, cls = 'STANDARD') => `## Goal\n\nIt works.\n\n## Context\n\n${ctx}\n\n## Acceptance criteria\n\n- AC-1: the page lists three rows\n\n## Out of scope\n\n- Other.\n\n## Constraints\n\n- POSIX sh.\n\n## Risks\n\n- None.\n\n## Suggested class\n\n${cls} because it is small.\n`;
const task = (/** @type {string} */ dir, /** @type {string} */ id, /** @type {string} */ ctx, cls = 'STANDARD') => put(`${dir}/.agents/tasks/${id}.md`, `# Task: ${id} — page\n\n${body(ctx, cls)}`);
const lint = (/** @type {string} */ dir) => lines(`${dir}/.agents/local/batch/lint.tsv`).map((l) => l.split('\t'));
// a fixed epoch far after any summary (no clock read): the history name is <epoch>-<8 hex>.txt
const hist = (/** @type {string} */ dir, /** @type {number} */ k, /** @type {string} */ text) => put(`${dir}/.agents/local/prompts/history/${4000000000 + k}-${(0xabc00000 + k).toString(16)}.txt`, text);
const STANDING = (/** @type {string} */ dir) => `${dir}/.agents/local/standing/STANDING.tsv`;
const design = (/** @type {string} */ mono) => `# Design\n\n## Pattern justifications\n\n- hairline-newspaper: thin rules separate the sections like a newspaper\n- mono-labels: ${mono}\n`;
/** The `accept R` lines of the summary. @param {string} dir */
const acceptedR = (dir) => summaryOf(dir).split('\n').filter((l) => l.startsWith('- accept R ')).map((l) => l.replace(/^- accept R ([^:]*):.*$/, '$1'));

test('A419 item 4: option c of the accept question keeps the listed rationales; the next plan lists none of them; a changed line and a planted row are asked again', () => {
  const F = fakes(); const dir = bnew();
  put(`${dir}/DESIGN.md`, design('labels use the mono face'));
  task(dir, 'R-1', 'Writes `src/page.js`.');
  gOk(dir, ['add', '-A']); gOk(dir, ['commit', '-qm', 'design']); binstall(dir, { remote: false });
  assert.equal(AB(F, dir, ['batch-plan', 'R-1']).status, 0);
  let q = lint(dir).find((r) => r[2] === 'accept');
  assert.ok(q, summaryOf(dir));
  assert.match(q[4], /\|c\) as b, and keep each listed DESIGN\.md rationale for this project while its exact line stays/);
  assert.deepEqual(acceptedR(dir), ['hairline-newspaper', 'mono-labels']);
  batchApprove(dir);
  hist(dir, 1, `${q[0]} c\n`);
  const r = AB(F, dir, ['batch-answer']);
  assert.equal(r.status, 0, r.text);
  assert.match(r.out, /the DESIGN\.md rationale hairline-newspaper is kept for this project/);
  const rows = readIf(STANDING(dir));
  assert.match(rows, /^rationale\tmono-labels\tDESIGN\.md\t[0-9a-f]{64}\t[0-9]+-[0-9a-f]{8}\.txt#[0-9a-f]{64}\t[^\t]+\tuser\tbatch:[0-9a-f]{12}:Q[0-9]+\tq[0-9]+$/m);
  // the next batch: nothing standing is listed, so no accept question at all
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'R-1']).status, 0);
  assert.deepEqual(acceptedR(dir), []);
  assert.ok(!lint(dir).some((x) => x[2] === 'accept'), summaryOf(dir));
  assert.match(summaryOf(dir), /^- standing rationale mono-labels on DESIGN\.md .* option c of Q[0-9]+ /m);
  // a changed line (another bound hash) is asked again; the unchanged one is not
  put(`${dir}/DESIGN.md`, design('labels use the mono face, upper case'));
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'R-1']).status, 0);
  assert.deepEqual(acceptedR(dir), ['mono-labels']);
  // no agent can set it: a row citing another batch (no accept answer there) carries nothing
  put(`${dir}/DESIGN.md`, design('labels use the mono face'));
  put(STANDING(dir), rows.replace(/\tbatch:[0-9a-f]{12}:/g, '\tbatch:000000000000:'));
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'R-1']).status, 0);
  assert.deepEqual(acceptedR(dir), ['hairline-newspaper', 'mono-labels'], 'a planted row removed the rationale from the question');
});

const paths = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => `\`src/f${i + 1}.js\``).join(', ');

test('A419 item 5: option c of a split question keeps proceeding without splitting up to its bound for that class; a larger task, another class, CRITICAL and a planted row are asked again', () => {
  const F = fakes(); const dir = bnew();
  task(dir, 'S-1', `Writes ${paths(17)}.`);
  task(dir, 'S-2', `Writes ${paths(20)}.`);
  task(dir, 'S-3', `Writes ${paths(30)}.`);
  task(dir, 'C-1', `Writes ${paths(20)}.`, 'COMPLEX');
  gOk(dir, ['add', '-A']); binstall(dir, { remote: false });
  assert.equal(AB(F, dir, ['batch-plan', 'S-1']).status, 0);
  const q = lint(dir).find((r) => r[2] === 'split');
  assert.ok(q, summaryOf(dir));
  assert.match(q[4], /\|c\) as b, and keep it as my standing preference: a later STANDARD task up to 26 code paths is not split and not asked/);
  batchApprove(dir);
  // a click cannot make it standing: "all recommended" is a, and nothing is kept
  hist(dir, 1, 'all recommended\n');
  assert.equal(AB(F, dir, ['batch-answer']).status, 0);
  assert.ok(readIf(STANDING(dir)) === '', 'all recommended made a standing preference');
  hist(dir, 2, `${q[0]} c\n`);
  const r = AB(F, dir, ['batch-answer']);
  assert.equal(r.status, 0, r.text);
  assert.match(r.out, /standing preference proceed-unsplit is recorded: later STANDARD tasks up to 26 code paths/);
  const row = readIf(STANDING(dir));
  // within the bound: no split question; above it: asked
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'S-2', 'S-3', 'C-1']).status, 0);
  const asked = lint(dir).filter((x) => x[2] === 'split');
  assert.deepEqual(asked.map((x) => x[1]).sort(), ['C-1', 'S-3'], summaryOf(dir));
  // the bound the freeze reads: the STANDARD preference holds for STANDARD only, never for another class or a CRITICAL run (a batch never holds CRITICAL work)
  const ctx = new Context({ env: { ...process.env }, cwd: dir, stdout: { write() {} }, stderr: { write() {} } }, `${dir}/.agents/scripts/agent.sh`);
  assert.deepEqual(['STANDARD', 'COMPLEX', 'CRITICAL'].map((c) => splitPreferenceBound(ctx, c)), [26, 0, 0]);
  assert.match(summaryOf(dir), /^- standing preference proceed-unsplit: a STANDARD task .* up to 26, /m);
  // a planted row with a larger bound (no answer of the user's states it) carries nothing
  put(STANDING(dir), row.replace(/\tSTANDARD:paths:26\t[0-9a-f]{64}\t/, () => `\tSTANDARD:paths:40\t${'0'.repeat(64)}\t`));
  assert.equal(AB(F, dir, ['batch-plan', '--replace', 'S-2', 'S-3']).status, 0);
  assert.deepEqual(lint(dir).filter((x) => x[2] === 'split').map((x) => x[1]), ['S-2', 'S-3'], 'a planted row removed a split question');
});

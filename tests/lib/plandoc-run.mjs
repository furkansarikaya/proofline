// @ts-check
// A run at IMPLEMENTED whose plan scope names design documents (issue 550, A497): the GH-7 shape, where docs/design/DATA_MODEL.md is part of the reviewed patch. Used by
// tests/core/knowledge-plan-docs-550.test.mjs and tests/hook/knowledge-doc-550.test.mjs.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { accepted, A, commitAll, must, scaffold, wclose, wev, wopen } from './harness.mjs';

export const RUN = '.agents/runs/LC';
export const DOC = 'docs/design/DATA_MODEL.md';
/** A design contract outside the plan scope. */
export const OTHER = 'docs/design/CONVENTIONS.md';
/** A knowledge document outside the plan scope that is no contract; its name holds blanks. */
export const PAGE = 'docs/product/user notes.md';
export const REVIEWED = '# Data model\n\n## user_account (planned)\n\nThe table of `src/missing.js` users.\n';
/** @param {string} d @param {string} f @param {string} t */
export const put = (d, f, t) => { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), t); };
/** @param {string} d @param {string} f */
export const read = (d, f) => readFileSync(path.join(d, f), 'utf8');

/**
 * @param {Record<string, string>} [docs] the plan-scope documents and what the implementer writes into them (default: DOC with REVIEWED)
 * @param {(d: string) => void} [before] what the tree holds, not committed, when the run records its baseline
 */
export function planDocRun(docs = { [DOC]: REVIEWED }, before = () => {}) {
  const d = scaffold({ cls: 'STANDARD', topology: 'orchestrated', autonomy: 'manual', fresh: true });
  put(d, OTHER, '# Conventions\n\nThe version column is `integer`.\n\nFor all users.\n');
  put(d, PAGE, '# Notes\n\nThe version column is `integer`.\n');
  for (const f of Object.keys(docs)) put(d, f, '# Draft\n');
  const plan = path.join(d, RUN, 'PLAN.md');
  const rows = Object.keys(docs).flatMap((p) => [`  - path: ${p}`, '    criteria: [AC-1]', '    tdd_exemption: a document the run changes, no executable behaviour']);
  writeFileSync(plan, readFileSync(plan, 'utf8').replace('  - path: impl_test.txt', [...rows, '  - path: impl_test.txt'].join('\n')));
  commitAll(d, 'baseline'); before(d);
  must(d, ['classify', 'LC', 'STANDARD']); must(d, ['baseline', 'LC']);
  appendFileSync(plan, 'planned\n');
  accepted(A(d, ['freeze', 'LC'], { bind: true }), 'freeze'); must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  let w = wopen(d); appendFileSync(path.join(d, 'impl_test.txt'), 'test\n'); wev(d, 'RED', 'fail'); wclose(d, w);
  w = wopen(d); appendFileSync(path.join(d, 'impl.txt'), 'impl\n'); for (const [f, t] of Object.entries(docs)) put(d, f, t); wev(d, 'GREEN', 'pass'); wclose(d, w);
  must(d, ['handoff', 'LC', 'IMPLEMENTED']);
  return d;
}

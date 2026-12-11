// @ts-check
// A459 (issue #482 AC-2): a run whose TASK.md keeps the numbers of the criteria a split left it (AC-1, AC-2, AC-5, AC-6, with `Moved to: GH-9 (AC-3, AC-4)` in Out of scope)
// goes through the readers of AC numbers of the control plane: the freeze's AC coverage check (the plan-contract validator, which sees AC-5 and refuses a plan without it),
// the QA plan binding, the gates, the completion report and the handoff to DONE. None of them assumes AC-1..AC-n; this test keeps it so.
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, finishDone, must, project, repo, rv, toCodeDone } from '../lib/harness.mjs';

test('A459 (#482 AC-2): a run with the criteria AC-1, AC-2, AC-5 and AC-6 freezes, passes its gates and reaches DONE; the freeze coverage check reads AC-5', () => {
  const d = project({ fresh: true, taskExtra: '- AC-2: second behavior\n- AC-5: fifth behavior\n- AC-6: sixth behavior\n\n## Out of scope\n\nMoved to: GH-9 (AC-3, AC-4)',
    scopeExtra: 'AC-2, AC-6', qaExtra: '- QA-2 (AC-2): second\n- QA-3 (AC-5): fifth\n- QA-4 (AC-6): sixth' });
  cpSync(path.join(repo, 'skills/plan-contract'), path.join(d, '.agents/skills/plan-contract'), { recursive: true });
  const run = path.join(d, '.agents/runs/LC');
  must(d, ['classify', 'LC', 'COMPLEX']); must(d, ['baseline', 'LC']);
  appendFileSync(path.join(run, 'EVIDENCE.md'), 'discovered\n'); appendFileSync(path.join(run, 'PLAN.md'), 'planned\n');
  // the plan leaves AC-5 out: the coverage check names it
  const r = A(d, ['freeze', 'LC'], { bind: true });
  assert.notEqual(r.status, 0, r.text);
  assert.match(r.text, /plan defect: AC-5: maps to no scope path and no explicit test/);
  writeFileSync(path.join(run, 'PLAN.md'), readFileSync(path.join(run, 'PLAN.md'), 'utf8').replace('criteria: [AC-2, AC-6]', 'criteria: [AC-2, AC-5, AC-6]'));
  must(d, ['freeze', 'LC'], { bind: true });
  must(d, ['handoff', 'LC', 'IMPLEMENTING']);
  toCodeDone(d);
  finishDone(d);
  assert.equal(rv(d, 'handoff', 'state'), 'DONE');
});

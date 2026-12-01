// @ts-check
// A409 (issue 402 AC-4): a role report that quotes product text this task wrote into a changed file of its own diff (the plan scope; committed or not) passes the
// language check at `handoff DONE`; the same quote of a sentence in no file of the diff, no committed file and not in TASK.md is still refused with the path and line,
// and a sentence in a changed file OUTSIDE the plan scope vouches for nothing. Replay of GH-46: snapshot cd866d6d3e29 line 15 quoted the page's new Turkish intro line,
// which existed only in uncommitted product files.
import { mkdirSync, writeFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { A, accepted, copyOf, finishDone, must, passAll, project, refused, worker, writeReport } from '../lib/harness.mjs';

const INTRO = 'Ajanlar sayfası artık her rolün ne yaptığını tek bakışta gösteriyor';
const SNAP = '.agents/runs/LC/reports/snapshots/cd866d6d3e29-qa-reviews_visual-proof_REPORT.md';
/** The QA snapshot of GH-46: the quote sits on line 15. @param {string} sentence */
const snapshot = (sentence) => `${['# Visual proof', '', '## Pages', '', '- /agents', '', '## Checks', '', 'Each check below ran on the built site.', '', '1. The page loads.', '2. The header shows.', '3. The navigation works.', '',
  `4. The intro reads "${sentence}" under the title.`, ''].join('\n')}\n`;

let base = '';
before(() => {
  // the implementer writes the new intro line into impl.txt (a path of the plan scope), uncommitted, before CODE_DONE
  base = project({ topology: 'orchestrated' });
  worker(base, 'RED', 'fail', 'impl_test.txt', 'test: lookup returns the stored value');
  worker(base, 'GREEN', 'pass', 'impl.txt', `<p>${INTRO}</p>`);
  must(base, ['handoff', 'LC', 'IMPLEMENTED']); passAll(base); must(base, ['handoff', 'LC', 'CODE_DONE']);
});

/** knowledge, the report and its publication, then the DONE handoff. @param {string} d */
const done = (d) => {
  must(d, ['knowledge-done', 'LC', 'not_applicable', 'nothing durable changed in this synthetic test run']);
  writeReport(d);
  must(d, ['publish-completion-report', 'LC', 'markdown']);
  return A(d, ['handoff', 'LC', 'DONE']);
};

test('GH-46 replay: a snapshot quoting the new intro line of an uncommitted file of the task diff passes handoff DONE without a commit', () => {
  const d = copyOf(base);
  mkdirSync(`${d}/.agents/runs/LC/reports/snapshots`, { recursive: true });
  writeFileSync(`${d}/${SNAP}`, snapshot(INTRO));
  accepted(done(d), 'a quote of the task diff was refused');
});

test('the same quote of a sentence in no file of the diff, no committed file and not in TASK.md is refused with the path and line 15', () => {
  const d = copyOf(base);
  mkdirSync(`${d}/.agents/runs/LC/reports/snapshots`, { recursive: true });
  writeFileSync(`${d}/${SNAP}`, snapshot('Hesabınız silindi, lütfen tekrar giriş yapın şimdi'));
  const r = done(d);
  refused(r, 'an invented sentence passed DONE', 'language: run artifacts are English');
  refused(r, 'the refusal does not name the snapshot and its line', `${SNAP}:15`);
});

test('a sentence found only in a changed file outside the plan scope vouches for nothing', () => {
  const d = copyOf(base);
  const other = 'Bu cümle görev kapsamı dışındaki bir dosyada duruyor yalnızca';
  writeFileSync(`${d}/outside-scope.html`, `<p>${other}</p>\n`);
  mkdirSync(`${d}/.agents/runs/LC/reports/snapshots`, { recursive: true });
  writeFileSync(`${d}/${SNAP}`, snapshot(other));
  // the language check itself (handoff DONE would stop first at the unmapped path): the file is changed in the worktree but not part of the task's diff
  refused(A(d, ['language-check', SNAP]), 'a sentence of a file outside the task diff was accepted', 'language: run artifacts are English');
  accepted(A(d, ['language-check', '-', SNAP], { input: snapshot(INTRO) }), 'the in-scope sentence was refused by the same check');
});

test('the run without any foreign text still reaches DONE (the fixture itself is sound)', () => {
  finishDone(copyOf(base));
});

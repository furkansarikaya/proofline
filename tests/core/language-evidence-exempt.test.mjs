// @ts-check
// A388 (issue 379 AC-5): a file under reviews/<skill>/<focus>/evidence/ of a run is tool output (strings a reviewer's script extracted from the project's tests, which may be in
// any language), so the language check at `handoff DONE` does not read it; the reports beside it are prose and stay checked.
import { mkdirSync, writeFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { A, copyOf, finishDone, must, project, refused, toCodeDone, writeReport } from '../lib/harness.mjs';

const TR = 'Siparişleriniz başarıyla kaydedildi, teşekkürler';
const EV = '.agents/runs/LC/reviews/test-trust/tests';
let base = '';
before(() => { base = project({ topology: 'orchestrated' }); toCodeDone(base); });

test('handoff DONE: a Turkish string in reviews/test-trust/tests/evidence/assertions.json is not refused', () => {
  const d = copyOf(base);
  mkdirSync(`${d}/${EV}/evidence`, { recursive: true });
  writeFileSync(`${d}/${EV}/evidence/assertions.json`, `${JSON.stringify({ assertions: [{ file: 'tests/home.test.mjs', line: 3, text: TR }] })}\n`);
  finishDone(d);
});

test('handoff DONE: the same string in reviews/test-trust/tests/REPORT.md is still refused', () => {
  const d = copyOf(base);
  mkdirSync(`${d}/${EV}`, { recursive: true });
  writeFileSync(`${d}/${EV}/REPORT.md`, `# Test review\n\nThe home test checks: ${TR}\n`);
  must(d, ['knowledge-done', 'LC', 'not_applicable', 'nothing durable changed in this synthetic test run']);
  writeReport(d);
  must(d, ['publish-completion-report', 'LC', 'markdown']);
  refused(A(d, ['handoff', 'LC', 'DONE']), 'a Turkish report passed DONE', 'language: run artifacts are English');
});

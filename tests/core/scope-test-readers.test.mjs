// @ts-check
// A419 item 3: before the freeze, `next` lists the existing test files outside the scope that name a file the plan changes, so the lead asks one scope question instead of
// the implementer returning BLOCKED for an amendment. A file listed under ## Sibling tests, or one that names only a manifest, is not listed.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { A, git } from '../lib/harness.mjs';
import { RUN, rrun, wr } from './risk-s1-lib.mjs';

/** An unfrozen run whose scope changes impl.txt and package.json, with tracked tests that read impl.txt or only package.json. @param {string} [planExtra] */
function planned(planExtra = '') {
  const d = rrun('STANDARD', 'package.json', planExtra);
  wr(d, 'impl.txt', 'impl: base\n');
  wr(d, 'package.json', '{}\n');
  wr(d, 'tests/reader.test.mjs', "import { readFileSync } from 'node:fs';\nreadFileSync(new URL('../impl.txt', import.meta.url));\n");
  wr(d, 'tests/manifest.test.mjs', "import { readFileSync } from 'node:fs';\nreadFileSync('package.json');\n");
  wr(d, 'tests/near.test.mjs', "// names other files whose names contain the scope path: ximpl.txt, lib/impl.txt, impl.txt.bak\n");
  git(d, ['add', '-f', 'impl.txt', 'package.json', 'tests']); git(d, ['commit', '-q', '-m', 'existing tests']);
  return d;
}

test('A419: an existing test that names a scope path is listed before the freeze; a manifest reader and a longer path are not', () => {
  const d = planned();
  const nx = A(d, ['next', 'LC']).out;
  assert.match(nx, /^lint=scope_test_readers tests\/reader\.test\.mjs\(impl\.txt\): /m, `next does not list the existing test that reads a scope file: ${nx}`);
  assert.ok(!nx.includes('tests/manifest.test.mjs'), `a test that names only a manifest is listed: ${nx}`);
  assert.ok(!nx.includes('tests/near.test.mjs'), `a test that names only longer paths containing the scope path is listed: ${nx}`);
  assert.equal(A(d, ['next', 'LC']).out.match(/^lint=scope_test_readers .*$/m)?.[0], nx.match(/^lint=scope_test_readers .*$/m)?.[0], 'the cached scan differs from the first one');
});

test('A419: a reader listed under ## Sibling tests is not listed again', () => {
  const d = planned();
  appendFileSync(path.join(d, RUN, 'PLAN.md'), '\n## Sibling tests\n\n- `tests/reader.test.mjs`: reads impl.txt\n');
  const nx = A(d, ['next', 'LC']).out;
  assert.match(nx, /next=agent\.sh (freeze|request-approval) LC/, `next did not reach the freeze step: ${nx}`);
  assert.ok(!nx.includes('lint=scope_test_readers'), `a listed sibling test is offered again: ${nx}`);
});

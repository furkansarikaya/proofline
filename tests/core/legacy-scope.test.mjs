// @ts-check
// Absolute Node port of the former enforcement-test.sh out_of_scope: a change outside the plan scope is blocked at verify-scope and at the IMPLEMENTED handoff.
// The refusal names the unexpected path and only that path (the in-scope test file the worker also changed is not named). Nothing is compared with a shell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { A, accepted, existsSync, project, readFileSync, refused, verbs, writeFileSync } from './legacy-lib.mjs';
import { mkdirSync } from 'node:fs';

test('out_of_scope: an out-of-scope change is blocked at verify-scope and handoff IMPLEMENTED', () => {
  const dir = project('scaffold orchestrated no COMPLEX ""');
  const w = verbs(dir, "wopen; printf 'outside the plan\\n' > other.txt; printf 'test\\n' >> impl_test.txt; wev RED fail; wclose");
  assert.equal(w.status, 0, w.text);
  const scope = A(dir, ['verify-scope', 'LC']);
  refused(scope, 'verify-scope', 'unexpected or unmapped task-introduced paths:\nother.txt\n');
  assert.ok(!scope.text.includes('impl_test.txt'), `the in-scope test file is named: ${scope.text}`);
  const handoff = A(dir, ['handoff', 'LC', 'IMPLEMENTED']);
  refused(handoff, 'handoff IMPLEMENTED', 'unexpected or unmapped task-introduced paths:\nother.txt\n');
});

// A416 (issue 410 AC-5, issue 408 AC-6): a specialist's browser tool leaves an untracked snapshot under .playwright-mcp/ (GH-48: one BLOCKED dispatch and about 6 minutes).
// The handoff prints it as ignored tool output and records IMPLEMENTED; another untracked path outside the scope, or a tracked path under .playwright-mcp/, still stops it.
const SNAP = '.playwright-mcp/page-2026-12-01T12-16-02-334Z.yml';
const implemented = () => project("scaffold orchestrated; worker RED fail impl_test.txt 'test: lookup returns the stored value'; worker GREEN pass impl.txt 'impl: lookup returns the stored value'");
const snapshot = (/** @type {string} */ d) => { mkdirSync(path.join(d, '.playwright-mcp'), { recursive: true }); writeFileSync(path.join(d, SNAP), '- generic [ref=e1]\n'); };

test('scope check: an untracked browser-tool snapshot under .playwright-mcp/ is ignored tool output; IMPLEMENTED is recorded and the file stays', () => {
  const d = implemented();
  snapshot(d);
  const r = accepted(A(d, ['handoff', 'LC', 'IMPLEMENTED']), 'handoff IMPLEMENTED with a browser-tool snapshot');
  assert.ok(r.text.includes(`ignored tool output`) && r.text.includes(`  ${SNAP}\n`), `the ignored path is not named: ${r.text}`);
  assert.match(readFileSync(path.join(d, '.agents/runs/LC/RUN.yaml'), 'utf8'), /^ {2}state: "IMPLEMENTED"$/m);
  assert.ok(existsSync(path.join(d, SNAP)), 'the snapshot was removed: only the check ignores it');
});

test('scope check: another untracked path outside the scope still stops the handoff, and so does a tracked path under .playwright-mcp/', () => {
  const d = implemented();
  snapshot(d);
  writeFileSync(path.join(d, 'other.txt'), 'outside the plan\n');
  const r = A(d, ['handoff', 'LC', 'IMPLEMENTED']);
  refused(r, 'handoff IMPLEMENTED with an untracked path outside the scope', 'unexpected or unmapped task-introduced paths:\nother.txt\n');
  const e = implemented();
  snapshot(e);
  const add = spawnSync('git', ['add', '-f', SNAP], { cwd: e, encoding: 'utf8' });
  assert.equal(add.status, 0, add.stderr);
  refused(A(e, ['handoff', 'LC', 'IMPLEMENTED']), 'handoff IMPLEMENTED with a tracked .playwright-mcp path', `unexpected or unmapped task-introduced paths:\n${SNAP}\n`);
});

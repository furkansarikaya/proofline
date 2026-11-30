// @ts-check
// A401 (maintainer request, after A389 and A394): with `tasks.adapter: mcp` the task text the lead returned with `agent.sh mcp-result read <ID> --file <file>` never
// reaches the delivery commit. The stored read (.agents/local/mcp/<ID>.md and .tsv), the batch copy (.agents/local/batch/tasks/<ID>.md) and the task file `start`
// writes under tasks.dir all stay on disk, are not listed by `git status`, and `git add -A` stages none of them; the delivery commit is the commit step's own two
// commands (`git add -A`, then `git commit`), run directly as in batch-copy-untracked.test.mjs. The test is the fake MCP tool: it acts as the lead and returns the
// read; no gh, no shell-script fake, no network.
import assert from 'node:assert/strict';
import { cpSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import { tempDir } from '../lib/tempdir.mjs';
import { A, batchApprove, bnew, binstall, gOk, path, put, read, readIf, repo, writeFileSync } from './batch-lib.mjs';

const ISSUE = ['# Lookup default', '', '## Goal', '', 'Return the default for an empty key.', '', '## Acceptance criteria', '', '- it works', '- nothing else breaks', '',
  '## Out of scope', '', '- other', '', '## Constraints', '', '- keep it small', '', '## Risks', '', '- none', '', '## Suggested class', '', 'STANDARD', ''].join('\n');
const ENV = { env: { PROOFLINE_TEST: '1' } };

/** A committed project whose task source is mcp (no remote, no platform tool). */
function mcpProject() {
  const dir = bnew();
  writeFileSync(`${dir}/.agents/config.yaml`, read(`${dir}/.agents/config.yaml`).replace(/^ {2}adapter: markdown\n/m, '  adapter: mcp\n  mcp:\n    read_tool: tracker_read\n    update_tool: tracker_update\n'));
  cpSync(path.join(repo, 'control-plane/agents/templates/tasks'), `${dir}/.agents/templates/tasks`, { recursive: true });
  binstall(dir, { remote: false });
  return dir;
}
/** The lead returns the read of ID (as the MCP tool gave it), from a file of its own outside the project. @param {string} dir @param {string} id */
function returnRead(dir, id) {
  const f = path.join(tempDir('proofline-mcpread-'), `${id}.md`);
  writeFileSync(f, ISSUE);
  const r = A(dir, ['mcp-result', 'read', id, '--file', f], ENV);
  assert.equal(r.status, 0, r.text);
}
/** The task file the run recorded (task_source.path). @param {string} dir @param {string} id */
const taskPathOf = (dir, id) => (/^ {2}path: (.*)$/m.exec(readIf(`${dir}/.agents/runs/${id}/RUN.yaml`)) ?? [])[1] ?? '';
/** The lines of a git listing under a task location (tasks.dir or the stored MCP reads). @param {string} out */
const taskLines = (out) => out.split('\n').filter((l) => l.includes('.agents/tasks/') || l.includes('.agents/local/mcp/') || l.includes('.agents/local/batch/'));

/** AC: every task-text file of the run is on disk, unlisted, unstaged, and outside the delivery commit. @param {string} dir @param {string[]} files relative paths */
function assertLocalOnly(dir, files) {
  for (const f of files) assert.ok(existsSync(`${dir}/${f}`), `${f} is not on disk`);
  assert.deepEqual(taskLines(gOk(dir, ['status', '--porcelain', '--untracked-files=all', '--ignored=no'])), [], 'git status lists a task file');
  put(`${dir}/src/lookup.js`, 'export const lookup = (k) => k ?? "default";\n');
  gOk(dir, ['add', '-A']);
  assert.deepEqual(taskLines(gOk(dir, ['diff', '--cached', '--name-only'])), [], 'git add -A stages a task file');
  gOk(dir, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--no-verify', '-m', 'feat: lookup default']);
  const commit = gOk(dir, ['show', '--name-only', '--format=', 'HEAD']);
  assert.deepEqual(taskLines(commit), [], `the delivery commit holds a task file:\n${commit}`);
  assert.ok(commit.includes('src/lookup.js'), commit);
  for (const f of files) assert.ok(existsSync(`${dir}/${f}`), `${f} is gone after the delivery`);
  assert.deepEqual(taskLines(gOk(dir, ['ls-files'])), [], 'git tracks a task file');
}

test('mcp start: the stored read and the task file start writes stay on disk, untracked and ignored; the delivery commit holds none of them', () => {
  const dir = mcpProject();
  const w = A(dir, ['start', 'GH-12'], ENV);
  assert.equal(w.status, 75, w.text);
  returnRead(dir, 'GH-12');
  const s = A(dir, ['start', 'GH-12'], ENV);
  assert.equal(s.status, 0, s.text);
  const tp = taskPathOf(dir, 'GH-12');
  assert.match(tp, /^\.agents\/tasks\/in-progress\/GH-12-.*\.md$/);
  assertLocalOnly(dir, ['.agents/local/mcp/GH-12.md', '.agents/local/mcp/GH-12.tsv', tp]);
});

test('mcp --batch-copy: the batch copy and the task file the night start writes stay on disk, untracked and ignored; the delivery commit holds none of them', () => {
  const dir = mcpProject();
  assert.equal(A(dir, ['batch-plan', 'GH-12'], ENV).status, 75);
  returnRead(dir, 'GH-12');
  const p = A(dir, ['batch-plan', 'GH-12'], ENV);
  assert.equal(p.status, 0, p.text);
  batchApprove(dir);
  const s = A(dir, ['start', 'GH-12', '--batch-copy'], ENV);
  assert.equal(s.status, 0, s.text);
  const tp = taskPathOf(dir, 'GH-12');
  assert.match(tp, /^\.agents\/tasks\/in-progress\/GH-12-.*\.md$/);
  assertLocalOnly(dir, ['.agents/local/batch/tasks/GH-12.md', '.agents/local/mcp/GH-12.md', tp]);
});

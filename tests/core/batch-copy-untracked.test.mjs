// @ts-check
// A389 (issue #376 AC-1, AC-2): the task file a run of a tracker-sourced task writes under tasks.dir (the copy `--batch-copy` starts from, or the import of a single
// tracker task on stdin) stays on disk but is untracked AND ignored: `start` names it in the repository's info/exclude, so the delivery commit step (`git add -A`,
// then `git commit`) never takes it. A task of a markdown-source project stays an ordinary file that git adds, as before. The delivery commit is the commit step's
// own two commands (deliver.mjs prints `git add -A` and `git commit -F ...`), run here directly without the gates, which other tests drive.
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync } from 'node:fs';
import { after, test } from 'node:test';
import { tempDir } from '../lib/tempdir.mjs';
import { fakeExe } from '../lib/winfake.mjs';
import { A, AB, batchApprove, bnew, binstall, fakes, gOk, mkdirSync, path, put, read, readIf, repo, rmSync, writeFileSync } from './batch-lib.mjs';

const ISSUE = ['## Goal', '', 'Return the default for an empty key.', '', '## Acceptance criteria', '', '- it works', '- it still works', '- nothing else breaks', '', '## Out of scope', '', '- other', '',
  '## Constraints', '', '- keep it small', '', '## Risks', '', '- none', '', '## Suggested class', '', 'STANDARD', ''].join('\n');

const toolRoot = path.join(repo, 'tests/core/.fake-tools', `copyfile-${process.pid}`);
after(() => { rmSync(toolRoot, { recursive: true, force: true }); });
let n = 0;
/**
 * A fake gh inside the checkout (A180) that answers `issue view N` from a state folder and accepts every other call. A Node script (A401): behind a `#!/bin/sh` launcher
 * that execs node off Windows, behind a real `.exe` (fakeExe, A263) on Windows, so the test never needs a real gh and runs on every platform.
 */
function tracker() {
  const bin = path.join(toolRoot, String(++n), 'bin');
  const S = tempDir('proofline-cpy-');
  mkdirSync(bin, { recursive: true });
  const script = path.join(bin, 'gh.mjs');
  writeFileSync(script, `import { readFileSync } from 'node:fs';
const a = process.argv.slice(2);
if (a[0] === 'issue' && a[1] === 'view') { try { process.stdout.write(readFileSync(${JSON.stringify(S)} + '/' + a[2] + '.json')); } catch { process.exit(1); } }
process.exit(0);
`);
  if (process.platform === 'win32') fakeExe(toolRoot, bin, 'gh', script);
  else { writeFileSync(`${bin}/gh`, `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`); chmodSync(`${bin}/gh`, 0o755); }
  after(() => { rmSync(S, { recursive: true, force: true }); });
  return { bin, issue: (/** @type {number} */ num, /** @type {string} */ title) => writeFileSync(`${S}/${num}.json`, JSON.stringify({ title, url: `https://github.com/o/r/issues/${num}`, body: ISSUE, labels: [] })) };
}
/** A committed project whose tasks.adapter is NAME. @param {string} name */
function project(name) {
  const dir = bnew();
  writeFileSync(`${dir}/.agents/config.yaml`, read(`${dir}/.agents/config.yaml`).replace(/^ {2}adapter: markdown/m, `  adapter: ${name}`));
  cpSync(path.join(repo, 'control-plane/agents/templates/tasks'), `${dir}/.agents/templates/tasks`, { recursive: true });
  binstall(dir, { remote: false });
  return dir;
}
/** The task file the run recorded (task_source.path). @param {string} dir @param {string} id */
const taskPathOf = (dir, id) => (/^ {2}path: (.*)$/m.exec(readIf(`${dir}/.agents/runs/${id}/RUN.yaml`)) ?? [])[1] ?? '';
const underTasks = (/** @type {string} */ out) => out.split('\n').filter((l) => l.includes('.agents/tasks/'));
/** The delivery commit step: a product change, `git add -A`, `git commit` (hooks off: the gates are other tests' subject); returns its file list. @param {string} dir */
function deliveryCommit(dir) {
  put(`${dir}/src/lookup.js`, 'export const lookup = (k) => k ?? "default";\n');
  gOk(dir, ['add', '-A']);
  gOk(dir, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--no-verify', '-m', 'feat: lookup default']);
  return gOk(dir, ['show', '--stat', '--name-only', '--format=', 'HEAD']);
}
/** AC-1 and AC-2 for the task file TP of a project. @param {string} dir @param {string} tp */
function assertLocalOnly(dir, tp) {
  assert.match(tp, /^\.agents\/tasks\/in-progress\/GH-12-.*\.md$/);
  assert.ok(existsSync(`${dir}/${tp}`), 'the task file is on disk');
  assert.deepEqual(underTasks(gOk(dir, ['status', '--porcelain', '--untracked-files=all'])), [], 'git status lists the task file');
  const files = deliveryCommit(dir);
  assert.deepEqual(underTasks(files), [], `the delivery commit holds a task file:\n${files}`);
  assert.ok(files.includes('src/lookup.js'), files);
  assert.ok(existsSync(`${dir}/${tp}`), 'the task file is still on disk after the delivery');
  gOk(dir, ['add', '-A']);
  assert.deepEqual(underTasks(gOk(dir, ['diff', '--cached', '--name-only'])), [], 'git add -A stages a task file');
  assert.equal(gOk(dir, ['check-ignore', '--', tp]), tp, 'the task file is ignored');
}

test('a run started with --batch-copy: the delivery commit holds no task file, and the copy stays on disk, untracked and ignored', () => {
  const F = fakes(); const T = tracker(); const dir = project('github');
  const env = { PATH: `${T.bin}${path.delimiter}${F.env.PATH}` };
  T.issue(12, 'Lookup default');
  const p = AB(F, dir, ['batch-plan', '12'], { env });
  assert.equal(p.status, 0, p.text);
  batchApprove(dir);
  const s = AB(F, dir, ['start', 'GH-12', '--batch-copy'], { env });
  assert.equal(s.status, 0, s.text);
  assertLocalOnly(dir, taskPathOf(dir, 'GH-12'));
});

test('a single tracker task imported on stdin: the same, its task file never reaches a commit', () => {
  const F = fakes(); const T = tracker(); const dir = project('github');
  const s = A(dir, ['start', 'GH-12', '--title', 'Lookup default'], { env: { ...F.env, PATH: `${T.bin}${path.delimiter}${F.env.PATH}` }, input: `# Task: GH-12 — Lookup default\n\n${ISSUE}` });
  assert.equal(s.status, 0, s.text);
  assertLocalOnly(dir, taskPathOf(dir, 'GH-12'));
});

test('a markdown-source project: the task file start writes is an ordinary file git adds (tracked as before), nothing is excluded', () => {
  const F = fakes(); const dir = project('markdown');
  const s = A(dir, ['start', 'MD-1', '--title', 'Lookup default'], { env: F.env, input: `# Task: MD-1 — Lookup default\n\n${ISSUE}` });
  assert.equal(s.status, 0, s.text);
  const tp = taskPathOf(dir, 'MD-1');
  assert.match(tp, /^\.agents\/tasks\/in-progress\/MD-1-.*\.md$/);
  assert.deepEqual(underTasks(gOk(dir, ['status', '--porcelain', '--untracked-files=all'])), [`?? ${tp}`]);
  assert.ok(underTasks(deliveryCommit(dir)).includes(tp), 'the markdown task file is committed with the delivery');
  const ex = readIf(gOk(dir, ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']));
  assert.ok(!ex.includes('.agents/tasks'), ex);
});

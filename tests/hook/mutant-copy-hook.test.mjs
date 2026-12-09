// @ts-check
// A433 (issue 447 AC-2): the mutation copy `agent.sh build-record <ID> mutant-copy` writes lies under the run's scratch/, where the runtime hook lets the implementer (and the tests
// reviewer) write a mutant, run the tests with node, and ask for the copy and the mutant list. Nothing was widened for it: node on the control plane and a write outside the copy
// stay refused for the same role.
import { test, before, after } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { tempDir } from '../lib/tempdir.mjs';
import path from 'node:path';
import { folderKey, liveFolder, physicalPath, replayOk } from '../../adapters/claude/hooks/guards/stash.mjs';
import { buildTemplate, copyProject, runHook, rmSync, mkdirSync } from './harness.mjs';

const COPY = '.agents/runs/LC/scratch/mutant-copy';
/** A path as a command text spells it: forward slashes (in a shell a backslash is an escape, so a Windows temp path is written C:/Users/...). @param {string} p */
const S = (p) => p.replace(/\\/g, '/');
const WHO = { agent_type: 'proofline-implementer', agent_id: 'a1' };
let withRun = ''; let base = '';
before(() => { withRun = buildTemplate(); base = tempDir('hook-mutant-copy-'); });
after(() => { for (const d of [withRun, base]) rmSync(d, { recursive: true, force: true }); });

/** The refusal reason, or null when the hook lets the call through. @param {string} dir @param {string} tool @param {Record<string, string>} input */
async function pre(dir, tool, input) {
  const r = await runHook('node', dir, 'pretool', { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, ...WHO });
  return r.stdout === '' ? null : /** @type {string} */ (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason);
}

test('the implementer asks for the copy and the list, writes a mutant in the copy and runs the tests there with node', async () => {
  const d = copyProject(withRun, base);
  // the copy the command writes is the folder the hook lets the implementer mutate (A433): the command exists and writes it there
  const r = spawnSync('sh', ['.agents/scripts/agent.sh', 'build-record', 'LC', 'mutant-copy'], { cwd: d, encoding: 'utf8', env: { ...process.env, AGENT_ROLE: 'implementer' }, timeout: 120000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /^mutation copy: .*\.agents\/runs\/LC\/scratch\/mutant-copy/m, r.stdout);
  assert.ok(existsSync(`${d}/${COPY}/.git`) === false && existsSync(`${d}/${COPY}`), 'the copy is a plain folder under the run scratch');
  mkdirSync(`${d}/${COPY}/src`, { recursive: true });
  for (const c of ['AGENT_ROLE=implementer sh .agents/scripts/agent.sh build-record LC mutant-copy', 'AGENT_ROLE=implementer sh .agents/scripts/agent.sh build-record LC mutant-list']) assert.equal(await pre(d, 'Bash', { command: c }), null, c);
  assert.equal(await pre(d, 'Write', { file_path: `${d}/${COPY}/src/limits.mjs`, content: 'export const MAX = 4;\n' }), null, 'a mutant written in the copy');
  assert.equal(await pre(d, 'Edit', { file_path: `${d}/${COPY}/src/limits.mjs`, old_string: '4', new_string: '3' }), null, 'a mutant edited in the copy');
  assert.equal(await pre(d, 'Bash', { command: `cd ${COPY} && node --test tests/limits.test.mjs` }), null, 'the tests run in the copy');
  assert.equal(await pre(d, 'Bash', { command: `sed -i.bak 's/>= 3/> 3/' ${COPY}/src/limits.mjs` }), null, 'a shell mutant in the copy');
  // A438: the reviewer's recorded diff (mutant-list prints its path) is applied with plain git apply in the copy, in the git -C form mutant-list prints
  assert.equal(await pre(d, 'Bash', { command: `git -C ${COPY} apply ../../reviews/test-trust/tests/mutants/impl.txt_fitSize-L1.lit-0123456789ab.diff` }), null, 'a recorded diff applied in the copy');
});

test('the rules around it are unchanged: node on the control plane and a write outside the copy stay refused', async () => {
  const d = copyProject(withRun, base);
  assert.match(await pre(d, 'Bash', { command: 'node .agents/scripts/core/buildrecord.mjs' }) ?? '', /never starts Node on the control plane/);
  assert.match(await pre(d, 'Bash', { command: 'echo x > .agents/runs/LC/LEDGER.log' }) ?? '', /written only by agent.sh/);
  assert.notEqual(await pre(d, 'Bash', { command: 'echo x > /var/proofline-mutant-copy-outside/x' }), null, 'a write outside the project');
});

// A439 (review of A438): `git -C <dir>` is no blanket exemption from the live-tree rule of a specialist. The target is resolved: the project root, an ancestor of it or a
// folder inside it is the live tree, and the only git writer allowed there is the replay of a recorded mutation diff in exactly this form
//   git -C .agents/runs/<ID>/scratch/mutant-copy apply [-R] ../../reviews/test-trust/tests/mutants/<name>.diff
// An evidence worktree or a clone outside the project stays free.
const DIFF = '../../reviews/test-trust/tests/mutants/impl.txt_fitSize-L1.lit-0123456789ab.diff';
test('A439: git -C into the live tree is refused for a specialist; only the exact replay of a recorded diff in the copy passes', async () => {
  const d = copyProject(withRun, base);
  mkdirSync(`${d}/${COPY}`, { recursive: true });
  for (const c of [
    'git -C . reset --hard', 'git -C . clean -fdx', 'git -C . checkout -- .', 'git -C . apply x.diff', `git -C ${S(d)} apply x.diff`, 'git -C .agents reset --hard',
    'git -C .agents/runs/LC apply x.diff', `git -C ${COPY}/../../../.. apply x.diff`, `git -C ${COPY} apply --directory=../../../../.. ${DIFF}`,
    `git -C ${COPY} apply --index ${DIFF}`, `git -C ${COPY} apply ../../scratch/mine.diff`, `git -C ${COPY} apply ${DIFF} ${DIFF}`, `git -C ${COPY} reset --hard`,
    `git -C ${COPY} apply ../../reviews/test-trust/tests/mutants/../../../../scratch/mine.diff`, `git -C ${S(d)}/.. apply x.diff`,
  ]) assert.match(await pre(d, 'Bash', { command: c }) ?? '(allowed)', /must not change the live working tree/, c);
  for (const c of [`git -C ${COPY} apply ${DIFF}`, `git -C ${COPY} apply -R ${DIFF}`, `git -C ${S(d)}/${COPY} apply ${S(d)}/.agents/runs/LC/reviews/test-trust/tests/mutants/x.diff`]) {
    assert.equal(await pre(d, 'Bash', { command: c }), null, c);
  }
  // an evidence worktree or a clone outside the project stays free
  for (const c of [`git -C ${S(base)}/elsewhere-wt reset --hard`, 'git -C "$TMPDIR/wt" checkout -- src/service.js', 'git -C $W apply x.diff']) assert.equal(await pre(d, 'Bash', { command: c }), null, c);
});

test('A439: the recorded diff copies are written by the control plane alone: every role is refused a write, a removal or a FIFO there', async () => {
  const d = copyProject(withRun, base);
  const M = '.agents/runs/LC/reviews/test-trust/tests/mutants';
  for (const who of [WHO, { agent_type: 'proofline-reviewer', agent_id: 'r1' }]) {
    const p = async (/** @type {string} */ tool, /** @type {Record<string, string>} */ input) => {
      const r = await runHook('node', d, 'pretool', { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, ...who });
      return r.stdout === '' ? null : /** @type {string} */ (JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason);
    };
    assert.match(await p('Write', { file_path: `${d}/${M}/a.diff`, content: 'x\n' }) ?? '(allowed)', /written only by agent.sh/, `${who.agent_type} Write`);
    for (const c of [`echo x > ${M}/a.diff`, `rm -f ${M}/a.diff`, `mkfifo ${M}/a.diff`]) assert.match(await p('Bash', { command: c }) ?? '(allowed)', /written only by agent.sh/, `${who.agent_type}: ${c}`);
  }
});

// A439 round 2: the text net counts a git writer only where a shell can run it (command position, after a wrapper, inside sh -c / eval), never in a quoted or printed
// argument of another command; a substitution as the -C or cd folder, a GIT_WORK_TREE / GIT_DIR assignment anywhere and `git apply --directory|--unsafe-paths` are refused
test('A439: a git writer named as data stays allowed; the documented worktree flows stay allowed', async () => {
  const d = copyProject(withRun, base);
  mkdirSync(`${base}/outside-wt2`, { recursive: true });
  for (const c of [
    'rg -n "git apply -R" skills', "grep -rn 'git -C . reset --hard' tests", 'node --test --test-name-pattern="git reset --hard" x', 'git -C "$TMPDIR/wt" log --grep="git apply x"',
    'echo git -C . reset --hard', 'git commit -m "fix: git reset --hard was allowed"',
    'git -C "$TMPDIR/verify-LC" checkout -- src/a.js', 'git -C $W apply x.diff', 'git diff --binary HEAD | git -C "$wt/change" apply', `git -C ${S(base)}/outside-wt2 apply --index --binary -`,
    'git worktree add "$TMPDIR/wt" HEAD', 'git worktree remove --force "$TMPDIR/wt"', 'git -C . log', 'git -C . status', 'git -C . diff', 'git -C . show HEAD',
  ]) assert.equal(await pre(d, 'Bash', { command: c }), null, c);
});

test('A439: a substitution as the folder, a GIT_WORK_TREE or GIT_DIR assignment, and git apply --directory or --unsafe-paths are refused', async () => {
  const d = copyProject(withRun, base);
  mkdirSync(`${base}/outside-wt3`, { recursive: true });
  const W = `${S(base)}/outside-wt3`;
  for (const c of [
    'git -C $(git rev-parse --show-toplevel) reset --hard', 'git -C "$(cd . && pwd)" reset --hard', 'git -C `pwd` checkout -- .', 'cd $(git rev-parse --show-toplevel) && git reset --hard',
    `GIT_WORK_TREE=$PWD git -C ${W} checkout -- .`, `export GIT_WORK_TREE=$PWD; git -C ${W} reset --hard`, `GIT_DIR=.git git -C ${W} reset --hard`,
    `git -C ${W} apply --unsafe-paths --directory=${S(d)}/src x.diff`, `git -C ${W} apply --directory=sub x.diff`, `git -C ${W} apply --unsafe-paths x.diff`,
    'sh -c "git -C . reset --hard"', 'bash -c \'git reset --hard\'', 'eval "git reset --hard"',
  ]) assert.match(await pre(d, 'Bash', { command: c }) ?? '(allowed)', /must not change the live working tree/, c);
});

// A439 (Windows CI): the folder comparison is pure and its Windows semantics (a drive letter, backslashes, a volume that folds case, a \\?\ prefix) are tested on every host;
// the 8.3 short name (C:/Users/RUNNER~1) is expanded by physDir (realpath native) before the key is made, as ctx.root is
test('A439: the folder keys under win32 semantics: the live tree, a folder outside it, and the replay path resolved with path.win32', () => {
  const root = folderKey('C:\\Users\\runneradmin\\AppData\\Local\\Temp\\proofline-t-x\\p3', true);
  assert.equal(root, 'c:/users/runneradmin/appdata/local/temp/proofline-t-x/p3');
  const roots = [root];
  for (const d of ['C:/Users/RunnerAdmin/AppData/Local/Temp/proofline-t-x/p3', 'c:\\users\\runneradmin\\appdata\\local\\temp\\proofline-t-x\\p3\\src', 'C:/Users', '\\\\?\\C:\\Users\\runneradmin\\AppData\\Local\\Temp\\proofline-t-x\\p3']) {
    assert.ok(liveFolder(folderKey(d, true), roots), d);
  }
  for (const d of ['C:/Users/runneradmin/AppData/Local/Temp/proofline-t-x/p30', 'C:/Users/runneradmin/AppData/Local/Temp/proofline-t-x/elsewhere', 'D:/a/proofline/p3']) assert.ok(!liveFolder(folderKey(d, true), roots), d);
  const copy = folderKey('C:\\Users\\runneradmin\\AppData\\Local\\Temp\\proofline-t-x\\p3\\.agents\\runs\\LC\\scratch\\mutant-copy', true);
  assert.ok(replayOk(copy, [DIFF], roots, true, path.win32), 'the replay from the copy, resolved with win32');
  assert.ok(replayOk(copy, ['-R', DIFF.replaceAll('/', '\\')], roots, true, path.win32), 'the same with backslashes, undone');
  assert.ok(!replayOk(copy, ['../../scratch/mine.diff'], roots, true, path.win32), 'a diff outside the mutants folder');
  assert.ok(!replayOk(copy, ['D:/x/a.diff'], roots, true, path.win32), 'another drive');
  assert.ok(!replayOk(folderKey('C:/Users/runneradmin/AppData/Local/Temp/proofline-t-x/p3', true), [DIFF], roots, true, path.win32), 'not from the copy');
  // a volume that keeps case (Linux): another case is another folder
  assert.ok(!liveFolder(folderKey('/home/u/P3', false), [folderKey('/home/u/p3', false)]));
});

test('A439: an absolute replay diff spelled with the 8.3 short temp root (RUNNER~1) matches the copy and the root resolved to the long name', () => {
  // the resolver seam: a fake Windows volume where only these folders exist, each reported by its long, physical name (what realpath native gives); the mutants folder does not exist
  const long = 'C:/Users/runneradmin/AppData/Local/Temp/proofline-t-hook-mutant-copy-X/p3';
  const exists = new Set([long, `${long}/.agents`, `${long}/.agents/runs`, `${long}/.agents/runs/LC`, `${long}/.agents/runs/LC/scratch`, `${long}/.agents/runs/LC/scratch/mutant-copy`].map((x) => x.toLowerCase()));
  const pd = (/** @type {string} */ p) => { const q = p.replace(/\\/g, '/').replace(/RUNNER~1/gi, 'runneradmin').replace(/\/+$/, ''); return exists.has(q.toLowerCase()) ? q : ''; };
  const short = 'C:/Users/RUNNER~1/AppData/Local/Temp/proofline-t-hook-mutant-copy-X/p3';
  const roots = [folderKey(pd(long), true)];
  const copy = pd(`${short}/.agents/runs/LC/scratch/mutant-copy`);
  assert.notEqual(copy, '', 'the copy folder resolves to its long name');
  const diff = physicalPath(`${short}/.agents/runs/LC/reviews/test-trust/tests/mutants/x.diff`, copy, path.win32, pd);
  assert.match(diff, /runneradmin/, diff);
  assert.ok(replayOk(folderKey(copy, true), [diff], roots, true, path.win32), 'the absolute short-name diff is the replay');
  assert.ok(replayOk(folderKey(copy, true), [physicalPath(DIFF, copy, path.win32, pd)], roots, true, path.win32), 'the relative form too');
  assert.ok(!replayOk(folderKey(copy, true), [physicalPath(`${short}/.agents/runs/LC/scratch/mine.diff`, copy, path.win32, pd)], roots, true, path.win32), 'a short-name diff outside the mutants folder');
  assert.equal(physicalPath('~/x.diff', copy, path.win32, pd), '~/x.diff', 'a leading tilde is not placed');
});

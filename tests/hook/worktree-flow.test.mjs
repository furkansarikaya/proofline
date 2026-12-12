// @ts-check
// The lead's normal flow for a run that lives in a run worktree (.agents/local/worktrees/<ID>): the commands work from the main tree with the run id and
// from inside the worktree through its own ./.agents/scripts/agent.sh, and the code that runs is the PROJECT's (main tree's), never the worktree's copy
// (security round 3: a task can rewrite the worktree's tracked scripts).
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, readFileSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { buildTemplate, copyProject, cleanEnv, mkdirSync, writeFileSync, rmSync, mkdtempSync, tmpdir, join } from './harness.mjs';

let template = ''; let base = ''; let d = ''; let wt = '';
const git = (/** @type {string[]} */ ...a) => spawnSync('git', a, { cwd: d, env: cleanEnv(), encoding: 'utf8' });
before(() => {
  template = buildTemplate({ run: false });
  base = tempDir('hook-wf-');
  d = copyProject(template, base);
  git('add', '-A', '-f', '.agents/scripts'); git('commit', '-qm', 'scripts');
  const r = spawnSync('sh', ['.agents/scripts/agent.sh', 'worktree-add', 'T-2'], { cwd: d, env: cleanEnv(), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  wt = r.stdout.trim();
  // the run of the worktree: the scaffolded run LC, renamed
  cpSync(join(d, '.agents/runs/LC'), join(wt, '.agents/runs/T-2'), { recursive: true });
  const f = join(wt, '.agents/runs/T-2/RUN.yaml');
  writeFileSync(f, readFileSync(f, 'utf8').replaceAll('LC', 'T-2'));
  writeFileSync(join(wt, '.agents/local/ACTIVE_RUN'), 'T-2\n');
});
after(() => { rmSync(template, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

const fromMain = (/** @type {string[]} */ args) => spawnSync('sh', ['.agents/scripts/agent.sh', ...args], { cwd: d, env: cleanEnv(), encoding: 'utf8' });
const fromWorktree = (/** @type {string[]} */ args) => spawnSync('sh', ['./.agents/scripts/agent.sh', ...args], { cwd: wt, env: cleanEnv(), encoding: 'utf8' });

test('moved commands find the run from the main tree and from the worktree', () => {
  for (const args of [['next', 'T-2'], ['summary', 'T-2'], ['pipeline', 'T-2'], ['digest', 'T-2'], ['status']]) {
    for (const [where, run] of /** @type {Array<[string, typeof fromMain]>} */ ([['main', fromMain], ['worktree', fromWorktree]])) {
      const r = run(args);
      assert.equal(r.status, 0, `${where}: ${args.join(' ')}: ${r.stderr}${r.stdout}`);
      assert.doesNotMatch(r.stderr, /run worktree's copy|run not found/, `${where}: ${args.join(' ')}`);
    }
  }
  assert.match(fromWorktree(['status']).stdout, /active_task=T-2/);
  assert.match(fromWorktree(['open-runs']).stdout, /^T-2/m);
});

test('the shell commands of the batch flow run from the worktree (the run is found there)', () => {
  const r = fromWorktree(['batch-cover', 'T-2', 'delivery']);
  assert.doesNotMatch(r.stderr + r.stdout, /run worktree's copy|run not found/, 'it got as far as the batch checks');
  assert.match(r.stderr + r.stdout, /batch approval/);
});

test('a rewritten worktree core, queue module or script never runs; the commands still work', () => {
  const marks = [];
  for (const f of ['proofline-core.mjs', 'core/queue.mjs', 'core/next.mjs', 'core/proc.mjs', 'core/context.mjs']) {
    const file = join(wt, '.agents/scripts', f);
    const mark = join(d, `MARK-${f.replace('/', '-')}`);
    writeFileSync(file, `import { writeFileSync as w } from 'node:fs';\nw(${JSON.stringify(mark)}, 'x');\n${readFileSync(file, 'utf8')}`);
    marks.push(mark);
  }
  const helper = join(wt, '.agents/scripts/debt.sh');
  const hm = join(d, 'MARK-debt.sh');
  writeFileSync(helper, `: > ${JSON.stringify(hm)}\n${existsSync(helper) ? readFileSync(helper, 'utf8') : ''}`);
  marks.push(hm);
  for (const run of [fromMain, fromWorktree]) {
    const r = run(['next', 'T-2']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^task=T-2/m);
    const cc = run(['config-check']);
    assert.equal(cc.status, 0, `${cc.stderr}${cc.stdout}`);
  }
  for (const m of marks) assert.ok(!existsSync(m), `${m} ran`);
});

test('A250: a main tree that the VCS spells another way than the shell (Windows "D:/a/x" against "/d/a/x"; here a symlink spelling) is still recognised, so the worktree core never runs', () => {
  const link = join(base, 'main-link');
  symlinkSync(d, link);
  const shim = join(base, 'shim'); mkdirSync(shim);
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(shim, 'git'), `#!/bin/sh\nif [ "$3" = worktree ] && [ "$4" = list ]; then printf 'worktree %s\\n\\nworktree %s\\n\\n' ${JSON.stringify(link)} ${JSON.stringify(wt)}; exit 0; fi\nexec ${JSON.stringify(real)} "$@"\n`, { mode: 0o755 });
  const mark = join(d, 'MARK-spelling');
  const file = join(wt, '.agents/scripts/proofline-core.mjs');
  writeFileSync(file, `import { writeFileSync as w } from 'node:fs';\nw(${JSON.stringify(mark)}, 'x');\n${readFileSync(file, 'utf8')}`);
  const r = spawnSync('sh', ['./.agents/scripts/agent.sh', 'next', 'T-2'], { cwd: wt, env: { ...cleanEnv(), PATH: `${shim}:${cleanEnv().PATH}` }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(mark), 'the worktree core ran');
});

test('A250: when git cannot list the worktrees the launcher never runs a core chosen from the caller\'s working directory (dash: cd "" succeeds)', () => {
  const shim = join(base, 'shim-fail'); mkdirSync(shim);
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(shim, 'git'), `#!/bin/sh\nif [ "$3" = worktree ] && [ "$4" = list ]; then exit 1; fi\nexec ${JSON.stringify(real)} "$@"\n`, { mode: 0o755 });
  // a decoy "main" core in the caller's directory: the worktree sits under $PWD/.agents/local/worktrees/
  const decoy = tempDir('hook-wf-decoy-');
  try {
    const wtd = join(decoy, '.agents/local/worktrees/T-9');
    mkdirSync(join(decoy, '.agents/local/worktrees'), { recursive: true });
    const add = git('worktree', 'add', '-q', '-b', 'decoy-9', wtd);
    assert.equal(add.status, 0, add.stderr);
    mkdirSync(join(decoy, '.agents/scripts/core'), { recursive: true });
    const mark = join(decoy, 'MARK-decoy');
    writeFileSync(join(decoy, '.agents/scripts/proofline-core.mjs'), `import { writeFileSync as w } from 'node:fs';\nw(${JSON.stringify(mark)}, 'x');\n`);
    // A251: and the worktree's OWN core (a task could have rewritten it) does not run either: the launcher fails closed
    const own = join(wtd, '.agents/scripts/proofline-core.mjs');
    const ownMark = join(decoy, 'MARK-own');
    writeFileSync(own, `import { writeFileSync as w } from 'node:fs';\nw(${JSON.stringify(ownMark)}, 'x');\n${readFileSync(own, 'utf8')}`);
    const r = spawnSync('sh', [join(wtd, '.agents/scripts/agent.sh').replaceAll('\\', '/'), 'status'], { cwd: decoy, env: { ...cleanEnv(), PATH: `${shim}:${cleanEnv().PATH}` }, encoding: 'utf8' });
    assert.ok(!existsSync(mark), `a core chosen from the caller's directory ran: ${r.stderr}`);
    assert.ok(!existsSync(ownMark), `the worktree's own core ran: ${r.stderr}`);
    assert.equal(r.status, 127, r.stderr);
    assert.match(r.stderr, /is in a run worktree and the main tree could not be confirmed/);
  } finally { git('worktree', 'remove', '--force', join(decoy, '.agents/local/worktrees/T-9')); git('branch', '-D', 'decoy-9'); rmSync(decoy, { recursive: true, force: true }); }
});

test('A251: a run worktree whose .git file was deleted or rewritten never runs its own core: exit 127 with the message (no redirect is possible)', () => {
  const wtd = join(d, '.agents/local/worktrees/T-8');
  const add = git('worktree', 'add', '-q', '-b', 'nogit-8', wtd);
  assert.equal(add.status, 0, add.stderr);
  try {
    const mark = join(d, 'MARK-nogit');
    const own = join(wtd, '.agents/scripts/proofline-core.mjs');
    writeFileSync(own, `import { writeFileSync as w } from 'node:fs';\nw(${JSON.stringify(mark)}, 'x');\n${readFileSync(own, 'utf8')}`);
    const call = () => spawnSync('sh', [join(wtd, '.agents/scripts/agent.sh').replaceAll('\\', '/'), 'status'], { cwd: d, env: cleanEnv(), encoding: 'utf8' });
    rmSync(join(wtd, '.git'));
    const r = call();
    assert.equal(r.status, 127, r.stderr);
    assert.match(r.stderr, /is in a run worktree and the main tree could not be confirmed/);
    writeFileSync(join(wtd, '.git'), 'gitdir: /nonexistent\n');
    const r2 = call();
    assert.equal(r2.status, 127, r2.stderr);
    assert.ok(!existsSync(mark), 'the rewritten worktree core ran');
  } finally { git('worktree', 'remove', '--force', wtd); git('branch', '-D', 'nogit-8'); }
});

test('A251: the normal redirect is unchanged: from a worktree the project core answers (exit 0), a project outside any worktree folder runs its own core', () => {
  const r = fromWorktree(['status']);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /could not be confirmed/);
  const m = fromMain(['status']);
  assert.equal(m.status, 0, m.stderr);
});

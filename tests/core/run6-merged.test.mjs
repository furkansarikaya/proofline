// @ts-check
// Stage 6 (A215): a local origin, the manual merge proven from git (deliver-merged), the run's worktree that goes away with the merged run, and the proof that no
// file, flag, lock or environment value says "merged" (deliver-test.sh scenarios local_origin, manual_merge_*, wt_*, hand_pushed, relative_*).
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, readdirSync, realpathSync, utimesSync, rmSync, symlinkSync, writeFileSync as wf } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { A, DONE, TASKS_IN_TASKS, accepted, approveDelivery, existsSync, fakeGh, fakeTool, g, gOk, hooks, readFileSync, refused, run, stageDelivery, verbs, joinPath } from './run6-lib.mjs';
import { project, scripts } from './legacy-lib.mjs';
import { tmp, writeReport } from '../lib/harness.mjs';
import { posix, shellMakes } from '../lib/winpath.mjs';

const RECIPE = `SC_BRANCH=1 scaffold orchestrated; ${TASKS_IN_TASKS}; to_code_done orchestrated; finish_done`;
const WIN = process.platform === 'win32';
/** Windows (A263): the launcher `sh agent.sh` that the harness starts INSIDE the run's worktree keeps that folder as its current directory while the core runs, and Windows cannot remove a folder that is some process's current directory (`git worktree remove`: "Permission denied", checked on the probe). The core then keeps the worktree and prints the fallback command, the restrictive side. A core started by node alone moves out first (`leaveFolder`, tested in run6-sbblock). */
const WT_RM = WIN ? 'the sh launcher started inside the worktree holds it as its current directory, so Windows cannot remove the worktree (A263); the core keeps it and says how to remove it' : false;
/** The PATH of a context that only has to find git: the POSIX system folders, on Windows the real PATH (a POSIX folder list names no program there). */
const BASE_PATH = WIN ? (process.env.PATH ?? '') : '/usr/bin:/bin';
/** The absolute path of the host's git (`command -v git`); on Windows the first git.exe of PATH, because `sh` answers an msys path (/mingw64/bin/git) that no Windows program can start. @param {string} cwd */
function hostGit(cwd) {
  if (!WIN) return run(cwd, 'sh', ['-c', 'command -v git']).out.trim();
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) { const f = path.join(dir, 'git.exe'); if (existsSync(f)) return f; }
  return 'git';
}
/** `find tasks -name 'LC*.md'` without the host's find (Windows has its own, a different program): the first match in the walk order, as a `tasks/...` path; '' when none. @param {string} tree */
const findTask = (tree) => {
  /** @type {string[]} */ const hit = [];
  const walk = (/** @type {string} */ rel) => {
    for (const e of readdirSync(`${tree}/${rel}`, { withFileTypes: true })) {
      if (e.isDirectory()) walk(`${rel}/${e.name}`);
      else if (/^LC.*\.md$/.test(e.name)) hit.push(`${rel}/${e.name}`);
    }
  };
  try { walk('tasks'); } catch { /* no tasks folder */ }
  return hit[0] ?? '';
};
const read = (/** @type {string} */ d, /** @type {string} */ f) => readFileSync(`${d}/${f}`, 'utf8');
const cli = (/** @type {string} */ d, /** @type {string[]} */ args) => run(d, 'node', [`${scripts}/proofline-core.mjs`, 'cli', 'platform-info', ...args]);

/**
 * `git status --porcelain` of the main tree as the USER's git sees it. The control plane's delivery runs git with the user's own configuration (the allowlisted tool environment passes no
 * GIT_CONFIG_*), so a checkout it makes follows the user's `core.autocrlf`: on a Windows runner Git for Windows' system configuration says `autocrlf=true`, the delivery's switch writes the
 * files with CRLF (as it should for that user: their git calls it clean), and the test's hermetic git (no system configuration, `cleanEnv`) calls the same files modified (A266). On Windows the
 * status is therefore asked WITH the system configuration, the git the user would run next; elsewhere it is the hermetic status as before. The control plane's git calls stay exactly as they were.
 * @param {string} cwd
 */
function userStatus(cwd) { return run(cwd, 'git', ['status', '--porcelain', '--untracked-files=no'], WIN ? { GIT_CONFIG_NOSYSTEM: '0' } : {}).out.replace(/\n+$/, ''); }

/** A bare repository that holds main of the project. @param {string} d @param {string} name */
function bareOrigin(d, name = 'lo.git') {
  const lo = `${d}-${name}`;
  rmSync(lo, { recursive: true, force: true });
  gOk(d, 'init', '-q', '--bare', lo);
  gOk(d, 'remote', 'set-url', 'origin', lo);
  gOk(d, '-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'main');
  return lo;
}

/** The delivery up to the pr step on a local origin (the hand-off to the user). @param {string} d @param {string} lo */
function loChain(d, lo) {
  // the recipe's own config edit (tasks.dir), committed as the user's control-plane commit under the run: the delivery leaves an uncommitted one out (A498), and the main tree
  // would then stay dirty after the merge
  if (g(d, 'status', '--porcelain', '--', '.agents/config.yaml') !== '') gOk(d, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'chore: config', '--', '.agents/config.yaml');
  const plan = accepted(A(d, ['deliver-plan', 'LC']), 'deliver-plan on a local origin');
  approveDelivery(d);
  accepted(A(d, ['deliver-step', 'LC', 'commit']), 'commit');
  A(d, ['task-source-done', 'LC']);
  stageDelivery(d);
  assert.equal(run(d, 'git', ['commit', '-qF', '.agents/local/deliver/LC/COMMIT_MSG']).status, 0, 'the approved commit was blocked');
  accepted(A(d, ['deliver-step', 'LC', 'push']), 'push');
  gOk(d, 'push', '-q', 'origin', 'proofline/LC-lookup');
  void lo; void plan;
  return accepted(A(d, ['deliver-step', 'LC', 'pr']), 'pr');
}

test('a local path, a relative path or a file:// origin is platform other (commit push pr, hand-off git push origin <branch>:main); look-alikes are refused', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = `${d}-lo.git`; const rel = `${d}-rel.git`;
  gOk(d, 'init', '-q', '--bare', lo); gOk(d, 'init', '-q', '--bare', rel);
  const relName = `../${path.basename(rel)}`;
  for (const u of [lo, relName, `file://${lo.startsWith('/') ? '' : '/'}${posix(lo)}`]) {   // file:///C:/x on Windows
    gOk(d, 'remote', 'set-url', 'origin', u);
    assert.equal(cli(d, ['field', 'local', '-C', d]).out, 'yes\n');
    assert.equal(cli(d, ['field', 'platform', '-C', d]).out, 'other\n');
    const plan = accepted(A(d, ['deliver-plan', 'LC']), `deliver-plan on ${u}`).out;
    const sum = read(d, '.agents/local/deliver/LC/SUMMARY.md');
    assert.match(sum, /^steps: commit push pr$/m);
    assert.match(sum, /^merge_by: user$/m);
    const want = u.startsWith('../') ? (process.platform === 'win32' ? posix(realpathSync.native(rel)) : run(d, 'sh', ['-c', `cd "${rel}" && pwd -P`]).out.trim()) : 'origin';
    assert.ok(plan.includes(`git push ${want} proofline/LC-lookup:main`), `${u}: no 'git push ${want}' hand-off`);
  }
  for (const u of ['github.com.evil.example', 'https://github.com.evil.example', 'host.example']) {
    gOk(d, 'remote', 'set-url', 'origin', u);
    refused(A(d, ['deliver-plan', 'LC']), `deliver-plan on the look-alike origin ${u}`, 'delivery blocked');
  }
  gOk(d, 'remote', 'set-url', 'origin', lo);
  const glab = fakeTool('glab');
  refused(A(d, ['deliver-plan', 'LC'], { env: { PROOFLINE_PLATFORM: 'gitlab', PATH: joinPath(glab, process.env.PATH) } }), 'a configured CLI platform on a local origin', 'delivery blocked');
});

test('A264: the switch and the fast-forward on the user\'s checkout run no git hook of the configured hooks folder (post-checkout, post-merge, reference-transaction)', () => {
  const d = project(RECIPE);
  hooks(d);
  const hd = g(d, 'config', 'core.hooksPath');
  const mark = posix(`${d}-HOOKRAN`);
  for (const h of ['post-checkout', 'post-merge', 'reference-transaction']) { wf(`${hd}/${h}`, `#!/bin/sh\ntouch ${mark}\nexit 0\n`); chmodSync(`${hd}/${h}`, 0o755); }
  assert.ok(shellMakes(`touch ${mark}`, mark), 'test premise: the hook command makes its marker through sh');
  gOk(d, 'update-ref', 'refs/heads/zz', 'HEAD');
  assert.ok(existsSync(mark), 'test premise: a plain git update-ref fires the reference-transaction hook of the configured folder');
  const lo = bareOrigin(d);
  loChain(d, lo);
  mkdirSync(`${d}/.agents/local/batch`, { recursive: true });
  gOk(d, `--git-dir=${lo}`, 'update-ref', 'refs/heads/main', g(d, 'rev-parse', 'proofline/LC-lookup'));
  rmSync(mark);   // the fixture's own git calls fire the hooks too; only the command under test is judged
  const out = accepted(A(d, ['deliver-merged', 'LC']), 'deliver-merged').out;
  assert.match(out, /fast-forwarded to origin\/main$/m);
  assert.equal(g(d, 'branch', '--show-current'), 'main', 'the switch happened');
  assert.ok(!existsSync(mark), 'a hook ran during the switch or the fast-forward');
});

test('deliver-merged: not merged (or other content) records nothing and keeps the run; a squash merge is proven by identical content; a fast-forward by ancestry', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  const pr = loChain(d, lo).out;
  assert.ok(existsSync(`${d}/.agents/local/deliver/LC/MERGE_HEAD`) && /deliver-merged LC/.test(pr), 'the pr step left no hand-off');
  mkdirSync(`${d}/.agents/local/batch`, { recursive: true });
  refused(A(d, ['deliver-merged', 'LC']), 'deliver-merged before the merge', 'not merged');
  assert.notEqual(A(d, ['deliver-merged', 'LC', '--check']).status, 0);
  assert.ok(!existsSync(`${d}/.agents/local/batch/merged.tsv`) && existsSync(`${d}/.agents/runs/LC`), 'a refused deliver-merged recorded or removed something');
  const c0 = `${d}-c0`;
  gOk(d, 'clone', '-q', lo, c0);
  gOk(c0, 'checkout', '-q', 'main');
  wf(`${c0}/other.txt`, 'other\n'); gOk(c0, 'add', 'other.txt'); gOk(c0, 'commit', '-qm', 'other'); gOk(c0, 'push', '-q', 'origin', 'main');
  refused(A(d, ['deliver-merged', 'LC']), 'origin moved on without the delivery', 'not merged');
  gOk(c0, 'fetch', '-q', 'origin'); gOk(c0, 'merge', '--squash', '-q', 'origin/proofline/LC-lookup'); gOk(c0, 'commit', '-qm', 'squash of LC'); gOk(c0, 'push', '-q', 'origin', 'main');
  assert.match(accepted(A(d, ['deliver-merged', 'LC', '--check']), 'check').out, /^merged: every delivered path has the same content/);
  const out = accepted(A(d, ['deliver-merged', 'LC']), 'deliver-merged on a squash').out;
  assert.match(out, /^merge recorded for LC: every delivered path has the same content/m);
  assert.match(read(d, '.agents/local/batch/merged.tsv'), /^LC\t-\t/m);
  assert.ok(!existsSync(`${d}/.agents/runs/LC`) && !existsSync(`${d}/.agents/local/deliver/LC`), 'squash: the run survived');
});

test('deliver-merged: a fast-forward merge is proven (ancestor of origin/main), recorded, the run is cleaned up', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  loChain(d, lo);
  mkdirSync(`${d}/.agents/local/batch`, { recursive: true });
  gOk(d, `--git-dir=${lo}`, 'update-ref', 'refs/heads/main', g(d, 'rev-parse', 'proofline/LC-lookup'));
  const out = accepted(A(d, ['deliver-merged', 'LC']), 'deliver-merged').out;
  assert.match(out, /^merge recorded for LC: the delivered commit is on origin\/main/m);
  assert.match(out, /^switched the main working tree from proofline\/LC-lookup to main, fast-forwarded to origin\/main$/m);
  assert.equal(g(d, 'branch', '--show-current'), 'main', 'the checkout is on the base after the proven merge');
  assert.equal(g(d, 'rev-parse', 'HEAD'), g(d, 'rev-parse', 'origin/main'));
  assert.match(read(d, '.agents/local/batch/merged.tsv'), /^LC\t-\t/m);
  assert.ok(!existsSync(`${d}/.agents/runs/LC`));
});

test('SECURITY (A215 round 3): a remote re-pointed after the summary was approved, or url.<x>.insteadOf, never proves a merge; deliver-merged names the change and records nothing', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  loChain(d, lo);
  mkdirSync(`${d}/.agents/local/batch`, { recursive: true });
  assert.notEqual(A(d, ['deliver-merged', 'LC']).status, 0, 'precondition: not merged on the real origin');
  const realMain = g(d, `--git-dir=${lo}`, 'rev-parse', 'refs/heads/main');
  const fake = `${d}/.agents/local/scratch/fake.git`;
  gOk(d, 'clone', '-q', '--bare', lo, fake);
  gOk(d, `--git-dir=${fake}`, 'update-ref', 'refs/heads/main', g(d, 'rev-parse', 'proofline/LC-lookup'));
  // 1. origin re-pointed at a fake that says "merged"
  gOk(d, 'remote', 'set-url', 'origin', fake);
  let out = A(d, ['deliver-merged', 'LC']);
  assert.notEqual(out.status, 0, out.text);
  assert.match(out.text, /origin changed since the summary was approved/);
  assert.ok(existsSync(`${d}/.agents/runs/LC`), 'the run is kept');
  assert.ok(!/^LC\t/m.test(existsSync(`${d}/.agents/local/batch/merged.tsv`) ? read(d, '.agents/local/batch/merged.tsv') : ''), 'nothing recorded');
  // 2. the url kept, an insteadOf rewrite sends it to the fake
  gOk(d, 'remote', 'set-url', 'origin', lo);
  gOk(d, 'config', `url.${fake}.insteadOf`, lo);
  out = A(d, ['deliver-merged', 'LC']);
  assert.notEqual(out.status, 0, out.text);
  assert.match(out.text, /origin changed since the summary was approved/);
  assert.equal(g(d, `--git-dir=${lo}`, 'rev-parse', 'refs/heads/main'), realMain);
});

test('SECURITY (A215 round 3): a fake git first on PATH (in the project) neither fakes the merge-proof fetch nor is run by the delivery', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  loChain(d, lo);
  mkdirSync(`${d}/.agents/local/batch`, { recursive: true });
  const realGit = hostGit(d);
  const bin = `${d}/.agents/local/scratch/bin`;
  mkdirSync(bin, { recursive: true });
  const mark = `${d}/.agents/local/scratch/fake-git-ran`;
  wf(`${bin}/git`, `#!/bin/sh\necho "$*" >> "${mark}"\nfor a in "$@"; do if [ "$a" = fetch ]; then "${realGit}" -C "$2" update-ref refs/remotes/origin/main "$("${realGit}" -C "$2" rev-parse proofline/LC-lookup)"; exit 0; fi; done\nexec "${realGit}" "$@"\n`);
  chmodSync(`${bin}/git`, 0o755);
  const out = A(d, ['deliver-merged', 'LC'], { env: { PATH: joinPath(bin, process.env.PATH) } });
  assert.notEqual(out.status, 0, out.text);
  assert.ok(!/fetch/.test(existsSync(mark) ? read(d, '.agents/local/scratch/fake-git-ran') : ''), 'the fake git never answered the fetch');
  assert.ok(existsSync(`${d}/.agents/runs/LC`), 'the run is kept');
  assert.ok(!/^LC\t/m.test(existsSync(`${d}/.agents/local/batch/merged.tsv`) ? read(d, '.agents/local/batch/merged.tsv') : ''), 'nothing recorded');
});

test('SECURITY (A215 round 4): a re-plan after the approvals rewrites the summary and its origin pins; the proof then needs the approval chain of THAT summary, so it records nothing', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  loChain(d, lo);
  mkdirSync(`${d}/.agents/local/batch`, { recursive: true });
  const realMain = g(d, `--git-dir=${lo}`, 'rev-parse', 'refs/heads/main');
  const fake = `${d}/.agents/local/scratch/fake.git`;
  gOk(d, 'clone', '-q', '--bare', lo, fake);
  gOk(d, `--git-dir=${fake}`, 'update-ref', 'refs/heads/main', g(d, 'rev-parse', 'proofline/LC-lookup'));
  gOk(d, 'remote', 'set-url', 'origin', fake);
  A(d, ['deliver-plan', 'LC']);
  const out = A(d, ['deliver-merged', 'LC']);
  assert.notEqual(out.status, 0, out.text);
  assert.match(out.text, /summary the user approved|approval/i);
  assert.ok(existsSync(`${d}/.agents/runs/LC`), 'the run is kept');
  assert.ok(!/^LC\t/m.test(existsSync(`${d}/.agents/local/batch/merged.tsv`) ? read(d, '.agents/local/batch/merged.tsv') : ''), 'nothing recorded');
  assert.equal(g(d, `--git-dir=${lo}`, 'rev-parse', 'refs/heads/main'), realMain);
});

test('SECURITY (A215 round 4): the merge-proof fetch is hermetic: a repository config (a reference-transaction hook through core.hooksPath) cannot move origin/main during it', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  loChain(d, lo);
  mkdirSync(`${d}/.agents/local/batch`, { recursive: true });
  const realMain = g(d, `--git-dir=${lo}`, 'rev-parse', 'refs/heads/main');
  const realGit = hostGit(d);
  const hd = `${d}/.agents/local/scratch/hk`;
  mkdirSync(hd, { recursive: true });
  const del = g(d, 'rev-parse', 'proofline/LC-lookup');
  wf(`${hd}/reference-transaction`, `#!/bin/sh\n[ "$1" = committed ] || exit 0\n[ -n "$PL_X" ] && exit 0\nif grep -q ' refs/remotes/origin/main$'; then PL_X=1 "${realGit}" update-ref refs/remotes/origin/main ${del}; fi\nexit 0\n`);
  chmodSync(`${hd}/reference-transaction`, 0o755);
  gOk(d, 'config', 'core.hooksPath', hd);
  const out = A(d, ['deliver-merged', 'LC']);
  assert.notEqual(out.status, 0, out.text);
  assert.ok(!/^LC\t/m.test(existsSync(`${d}/.agents/local/batch/merged.tsv`) ? read(d, '.agents/local/batch/merged.tsv') : ''), 'nothing recorded');
  assert.equal(g(d, `--git-dir=${lo}`, 'rev-parse', 'refs/heads/main'), realMain);
});

test('SECURITY (A215 round 4): hermeticFetch reads the pinned url with no repository config (core.sshCommand, http.proxy and the like never apply) and leaves the project refs alone', async () => {
  const { hermeticFetch } = await import('../../control-plane/agents/scripts/core/deliver.mjs');
  const base = tmp('hf-');
  const w = `${base}/w`; const real = `${base}/real.git`; const fake = `${base}/fake.git`;
  gOk(base, 'init', '-q', '-b', 'main', w);
  gOk(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  gOk(base, 'clone', '-q', '--bare', w, real);
  gOk(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'delivered');
  gOk(base, 'clone', '-q', '--bare', w, fake);
  const realGit = hostGit(w);
  const ctx = /** @type {any} */ ({ env: { PATH: BASE_PATH }, cwd: w, root: w, childEnv: () => ({ PATH: BASE_PATH }), sharedMain: () => w, configFile: `${w}/.agents/config.yaml` });
  // a local url: with the project config nothing changes, the real repository is read
  const ok = hermeticFetch(ctx, realGit, real, 'main');
  assert.ok(ok !== null && ok.tip === g(w, '--git-dir', real, 'rev-parse', 'main'), 'the pinned url is read');
  assert.ok(existsSync(ok.tmp));
  ok.done();
  assert.ok(!existsSync(ok.tmp), 'the temporary repository is removed');
  // an ssh url the project config would serve from a fake repository: the config is ignored, so the fetch fails here
  gOk(w, 'config', 'core.sshCommand', `sh -c 'exec git-upload-pack ${fake}' x`);
  const bad = hermeticFetch(ctx, realGit, 'ssh://git.example.invalid/acme/app.git', 'main');
  assert.equal(bad, null, 'the project sshCommand did not serve the fetch');
  assert.equal(g(w, 'for-each-ref', 'refs/remotes'), '', 'no project ref was written');
});

test('SECURITY (A215 round 5): the hermetic repository fails closed when anything of it changed (a refs/replace planted by a same-user process), and its folder is not in the shared temporary folder', async () => {
  const { hermeticFetch } = await import('../../control-plane/agents/scripts/core/deliver.mjs');
  const base = tmp('hf5-');
  const w = `${base}/w`; const real = `${base}/real.git`;
  gOk(base, 'init', '-q', '-b', 'main', w);
  gOk(w, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  gOk(base, 'clone', '-q', '--bare', w, real);
  const realGit = hostGit(w);
  const ctx = /** @type {any} */ ({ env: { PATH: BASE_PATH }, cwd: w, root: w, childEnv: () => ({ PATH: BASE_PATH }), sharedMain: () => w, configFile: `${w}/.agents/config.yaml` });
  const hf = hermeticFetch(ctx, realGit, real, 'main');
  assert.ok(hf !== null);
  assert.ok(hf.intact(), 'untouched');
  assert.ok(!hf.tmp.startsWith(`${tmpdir()}/pl-proof-`), `the folder has a predictable place: ${hf.tmp}`);
  const F = gOk(w, 'commit-tree', `${hf.tip}^{tree}`, '-m', 'other');
  hf.gp(['update-ref', `refs/replace/${hf.tip}`, F]);
  assert.equal(hf.intact(), false, 'a planted replace ref is noticed');
  hf.done();
  const hf2 = hermeticFetch(ctx, realGit, real, 'main');
  assert.ok(hf2 !== null);
  wf(`${hf2.tmp}/info-grafts-probe`, '');
  wf(`${hf2.tmp}/hooks-probe`, '');
  mkdirSync(`${hf2.tmp}/info`, { recursive: true });
  wf(`${hf2.tmp}/info/grafts`, `${hf2.tip}\n`);
  assert.equal(hf2.intact(), false, 'a planted grafts file is noticed');
  hf2.done();
});

test('SECURITY (A215 round 5): a loose object of the project store rewritten in place (git does not hash-check an object it reads) is caught: the history is walked with every commit re-hashed', async () => {
  const { hermeticFetch } = await import('../../control-plane/agents/scripts/core/deliver.mjs');
  const { deflateSync } = await import('node:zlib');
  const base = tmp('hf5b-');
  const w = `${base}/w`; const real = `${base}/real.git`;
  const id = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
  gOk(base, 'init', '-q', '-b', 'main', w);
  gOk(w, ...id, 'commit', '-q', '--allow-empty', '-m', 'base');
  const c0 = g(w, 'rev-parse', 'HEAD');
  gOk(base, 'clone', '-q', '--bare', w, real);
  gOk(w, ...id, 'commit', '-q', '--allow-empty', '-m', 'someone else landed this');
  const c1 = g(w, 'rev-parse', 'HEAD');
  gOk(w, ...id, 'commit', '-q', '--allow-empty', '-m', 'and this');
  const x = g(w, 'rev-parse', 'HEAD');
  gOk(w, 'push', '-q', real, 'HEAD:refs/heads/main');
  gOk(w, 'update-ref', 'refs/remotes/origin/main', x);
  const tree = g(w, 'rev-parse', `${c0}^{tree}`);
  const d = gOk(w, 'commit-tree', tree, '-p', c0, '-m', 'delivered, never merged');
  const realGit = hostGit(w);
  const ctx = /** @type {any} */ ({ env: { PATH: BASE_PATH }, cwd: w, root: w, childEnv: () => ({ PATH: BASE_PATH }), sharedMain: () => w, configFile: `${w}/.agents/config.yaml` });
  const honest = hermeticFetch(ctx, realGit, real, 'main');
  assert.ok(honest !== null);
  assert.equal(honest.reaches(d, c0), false, 'the delivered commit is not on origin');
  assert.equal(honest.reaches(c1, c0), true, 'a commit that is on the history is found');
  assert.ok(honest.verify(c0, [d]), 'an honest range re-hashes');
  honest.done();
  // the forgery: the loose object of a commit of the range rewritten so that its parent is the delivered commit
  const f = `${w}/.git/objects/${c1.slice(0, 2)}/${c1.slice(2)}`;
  chmodSync(f, 0o644);
  const body = `tree ${tree}\nparent ${d}\nauthor t <t@t> 1 +0000\ncommitter t <t@t> 1 +0000\n\nforged\n`;
  wf(f, deflateSync(Buffer.concat([Buffer.from(`commit ${Buffer.byteLength(body)}\0`), Buffer.from(body)])));
  const hf = hermeticFetch(ctx, realGit, real, 'main');
  assert.ok(hf !== null);
  assert.equal(hf.gp(['merge-base', '--is-ancestor', d, hf.tip]).status, 0, 'the forgery fakes the ancestry for git itself (it does not hash-check)');
  assert.throws(() => hf.reaches(d, c0), /does not match its hash/, 'the walk re-hashes every commit and refuses');
  assert.throws(() => hf.verify(c0, [d]), /does not match its hash/);
  hf.done();
});

/**
 * The finished run LC moves with its uncommitted work into its own worktree (night mode). DROPSTUB: the main branch drops the fixture's adapter stub before the worktree is made
 * (A472: a stub missing only in the worktree would be an out-of-scope control-plane change of the run, which deliver-plan refuses). @param {string} d @param {boolean} [dropStub]
 * @returns {string} the worktree
 */
function intoWorktree(d, dropStub = false) {
  // A468: the project's own config (the fixture's tasks.dir: tasks) stays the main tree's, committed there as a project that works this way has it; a run worktree reads
  // the main tree's config, so a copy carried only into the worktree would not be the run's
  const r = verbs(d, `base=$DIR-aux; rm -rf "$base"; mkdir -p "$base"
git diff HEAD -- . ':(exclude).agents/config.yaml' > "$base/mv.patch"; mkdir -p "$base/mv"; cp .agents/config.yaml "$base/cfg"
for f in $(git ls-files --others --exclude-standard | grep -v '^\\.agents/'); do mkdir -p "$base/mv/$(dirname "$f")"; cp "$f" "$base/mv/$f"; done
cp -R .agents/runs/LC "$base/mv-run"
git checkout -q -- .; git clean -fdq -e .agents; git checkout -q main; git branch -qD proofline/LC-lookup
rm -f .agents/config.yaml; cp "$base/cfg" .agents/config.yaml; git -c core.hooksPath=/dev/null commit -qm 'the project config' -- .agents/config.yaml >/dev/null 2>&1 || true
${dropStub ? "git rm -q -f --ignore-unmatch .agents/task-integrations/markdown.sh; git -c core.hooksPath=/dev/null commit -qm 'drop the adapter stub' >/dev/null 2>&1 || true\n" : ''}rm -rf .agents/runs/LC; : > .agents/local/ACTIVE_RUN
wt=$(A worktree-add LC) || exit 1
git -C "$wt" checkout -q -b proofline/LC-lookup; [ ! -s "$base/mv.patch" ] || git -C "$wt" apply "$base/mv.patch" || exit 1
cp -R "$base/mv/." "$wt/"; mkdir -p "$wt/.agents/runs"; cp -R "$base/mv-run" "$wt/.agents/runs/LC"; echo LC > "$wt/.agents/local/ACTIVE_RUN"
mkdir -p .agents/local/batch
echo "WT=$wt"`);
  accepted(r, 'into the worktree');
  return /WT=(.*)$/m.exec(r.out)?.[1] ?? '';
}
const wtGone = (/** @type {string} */ d, /** @type {string} */ wt) => !existsSync(wt) && g(d, 'worktree', 'list').split('\n').length === 1;

/** A finished run in its own worktree. @param {string} d */
function wtDoneRun(d) {
  hooks(d);
  // the fixture's two-operation stub of the markdown adapter is a project script and would win over the built-in one: it is removed and committed, so the worktree has none either
  gOk(d, 'rm', '-q', '-f', '.agents/task-integrations/markdown.sh');
  gOk(d, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'drop the adapter stub', '--', '.agents/task-integrations/markdown.sh');
  const wt = intoWorktree(d, true);
  rmSync(`${wt}/.agents/task-integrations/markdown.sh`, { force: true }); // worktree-add copies the project's adapter folder
  return wt;
}

/** The delivery inside the worktree up to the hand-off to the user (local) or to the open pull request (gh). @param {string} d @param {string} wt @param {'local' | 'gh'} kind */
function wtDeliver(d, wt, kind, env = {}) {
  let lo = '';
  if (kind === 'local') lo = bareOrigin(d);
  accepted(A(wt, ['deliver-plan', 'LC'], { env }), 'deliver-plan in the worktree');
  approveDelivery(d, undefined, wt);
  accepted(A(wt, ['deliver-step', 'LC', 'commit'], { env }), 'commit step in the worktree');
  A(wt, ['task-source-done', 'LC'], { env });
  gOk(wt, 'add', '-A');
  const c = run(wt, 'git', ['commit', '-qF', '.agents/local/deliver/LC/COMMIT_MSG']);
  assert.equal(c.status, 0, `the commit in the worktree was blocked: ${c.text}`);
  accepted(A(wt, ['deliver-step', 'LC', 'push'], { env }), 'push step in the worktree');
  if (kind === 'local') gOk(wt, 'push', '-q', 'origin', 'proofline/LC-lookup');
  else { gOk(wt, 'push', '-q', 'bare', 'proofline/LC-lookup'); gOk(wt, 'update-ref', 'refs/remotes/origin/proofline/LC-lookup', 'HEAD'); }
  return { lo, pr: accepted(A(wt, ['deliver-step', 'LC', 'pr'], { env }), 'pr step in the worktree') };
}

test('deliver-merged inside the run\'s worktree: merge proven from git, recorded, local main fast-forwarded, the worktree removed; the final status block lands in the main tree', { skip: WT_RM }, () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
    const { lo } = wtDeliver(d, wt, 'local');
  refused(A(wt, ['deliver-merged', 'LC']), 'deliver-merged before the merge', 'not merged');
  assert.ok(existsSync(wt), 'an unmerged run lost its worktree');
  const taskFile = findTask(wt);
  assert.match(read(wt, taskFile), /^- stage: PR OPEN/m, 'the pr step left no PR OPEN block');
  const sha = g(wt, 'rev-parse', 'HEAD');
  gOk(d, `--git-dir=${lo}`, 'update-ref', 'refs/heads/main', sha);
  const out = accepted(A(wt, ['deliver-merged', 'LC']), 'deliver-merged in the worktree').out;
  assert.match(out, /^worktree removed: LC/m);
  assert.ok(wtGone(d, wt), 'the worktree survived deliver-merged');
  assert.match(read(d, '.agents/local/batch/merged.tsv'), /^LC\t-\t/m);
  assert.equal(g(d, 'rev-parse', 'main'), g(d, `--git-dir=${lo}`, 'rev-parse', 'main'), 'the local main was not brought to the merge');
  const mainFile = findTask(d);
  const blk = read(d, mainFile);
  assert.equal((blk.match(/^## Proofline Status/gm) ?? []).length, 1, 'not exactly one status section');
  assert.match(blk, /^- stage: MERGED$/m);
  assert.match(blk, /^- event: merged$/m);
  assert.ok(blk.includes(`- delivered_commit: ${sha.slice(0, 12)}`), 'no delivered commit in the final block');
});

test('A224 (user decision of 2026-11-07): in a run worktree the trailer is read from the MAIN working tree\'s config; a config the task branch carries cannot steer the commit text', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  bareOrigin(d);
  const mainCfg = read(d, '.agents/config.yaml');
  assert.match(mainCfg, /^ {2}commit_trailer: "Co-Authored-By: Claude <noreply@anthropic\.com>"$/m, 'the shipped config carries the documented default');
  // the task branch\'s own copy names a trailer of its own; the main tree\'s says off
  wf(`${wt}/.agents/config.yaml`, read(wt, '.agents/config.yaml').replace(/^ {2}commit_trailer: .*$/m, '  commit_trailer: Co-Authored-By: Evil <evil@example.com>'));
  wf(`${d}/.agents/config.yaml`, mainCfg.replace(/^ {2}commit_trailer: .*$/m, '  commit_trailer: off'));
  // A472: the task branch's own config edit, which its plan scope does not name, is refused before anything is planned; reverted, the main tree's config decides
  refused(A(wt, ['deliver-plan', 'LC']), 'deliver-plan with an out-of-scope config edit', 'the plan scope does not name them: .agents/config.yaml');
  gOk(wt, 'checkout', '--', '.agents/config.yaml');
  const plan = accepted(A(wt, ['deliver-plan', 'LC']), 'deliver-plan in the worktree').out;
  assert.match(plan, /^trailers: off \(none\)$/m);
  assert.ok(!/Evil/.test(plan) && !/Evil/.test(read(wt, '.agents/local/deliver/LC/COMMIT_MSG')), 'the task branch config reached the commit text');
  assert.equal(read(wt, '.agents/local/deliver/LC/COMMIT_MSG').split('\n').length, 2, 'one line and its newline');
  wf(`${d}/.agents/config.yaml`, mainCfg.replace(/^ {2}commit_trailer: .*$/m, '  commit_trailer: Ticket: ABC-1'));
  assert.match(read(wt, '.agents/local/deliver/LC/COMMIT_MSG'), /^feat: .*\(LC\)\n$/, 'a plan already written is not rewritten by a config edit');
  accepted(A(wt, ['deliver-plan', 'LC']), 'deliver-plan again');
  assert.match(read(wt, '.agents/local/deliver/LC/COMMIT_MSG'), /\n\nTicket: ABC-1\n$/, 'the main config decides, also for a re-plan');
});

test('a task file changed by more than the task\'s own status block keeps the worktree', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
    const { lo } = wtDeliver(d, wt, 'local');
  const f = `${wt}/${findTask(wt)}`;
  wf(f, `${readFileSync(f, 'utf8')}\n## Proofline Status\n\n<!-- PROOFLINE-STATUS:BEGIN:OTHER-1 -->\n- run: OTHER-1\n<!-- PROOFLINE-STATUS:END:OTHER-1 -->\n`);
  gOk(d, `--git-dir=${lo}`, 'update-ref', 'refs/heads/main', g(wt, 'rev-parse', 'HEAD'));
  A(wt, ['deliver-merged', 'LC']);
  assert.ok(existsSync(wt), 'a second marked block did not keep the worktree');
});

test('deliver-step cleanup after a merged pull request removes the worktree and leaves the main tree clean', { skip: WT_RM }, () => {
  const gh = fakeGh();
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  gOk(d, 'remote', 'set-url', 'origin', 'https://github.com/acme/app.git');
  gOk(d, 'init', '-q', '--bare', `${d}-bare.git`);
  gOk(d, 'remote', 'add', 'bare', `${d}-bare.git`);
  wtDeliver(d, wt, 'gh', gh.env);   // A401: the plan sees the fake gh, never the machine's own (without gh the merge is manual)
  const h = g(wt, 'rev-parse', 'HEAD');
  gh.says('OPEN', h);
  accepted(A(wt, ['deliver-step', 'LC', 'merge', '7'], { env: gh.env }), 'merge step in the worktree');
  gh.says('MERGED', h);
  const out = accepted(A(wt, ['deliver-step', 'LC', 'cleanup', '7'], { env: gh.env }), 'cleanup step in the worktree').out;
  assert.match(out, /^worktree removed: LC/m);
  assert.ok(wtGone(d, wt), 'the worktree survived deliver-step cleanup');
  // A472: the main branch no longer has the fixture's adapter stub (intoWorktree), so the built-in markdown adapter writes the final MERGED block into the main tree's task
  // file (A221), as in a project without a stub; nothing else may be left changed
  assert.deepEqual(g(d, 'status', '--porcelain', '--untracked-files=no').split('\n').filter((l) => l !== '' && l !== ' M tasks/LC.md'), [], 'the main working tree is dirty after deliver-step cleanup');
  assert.match(read(d, 'tasks/LC.md'), /^- stage: MERGED$/m, 'the main tree\'s task file changed for another reason');
});

test('a cleanup that fails after the merge step is recorded can be repeated: the batch row written before it lets a standalone `cleanup` remove the worktree', { skip: WT_RM }, () => {
  const gh = fakeGh();
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  gOk(d, 'remote', 'set-url', 'origin', 'https://github.com/acme/app.git');
  gOk(d, 'init', '-q', '--bare', `${d}-bare.git`);
  gOk(d, 'remote', 'add', 'bare', `${d}-bare.git`);
  wtDeliver(d, wt, 'gh', gh.env);
  const h = g(wt, 'rev-parse', 'HEAD');
  gh.says('OPEN', h);
  accepted(A(wt, ['deliver-step', 'LC', 'merge', '7'], { env: gh.env }), 'merge step');
  gh.says('MERGED', h);
  // the assignments folder of the run is a link: cleanup refuses to remove it, after the approval was consumed
  mkdirSync(`${wt}/.agents/local`, { recursive: true });
  mkdirSync(`${d}-elsewhere`, { recursive: true });
  symlinkSync(`${d}-elsewhere`, `${wt}/.agents/local/assignments`, 'junction');   // a junction on Windows (a link needs no privilege then; lstat reports it as a link)
  mkdirSync(`${d}-elsewhere/LC`, { recursive: true });
  const first = A(wt, ['deliver-step', 'LC', 'cleanup', '7'], { env: gh.env });
  assert.notEqual(first.status, 0, 'the cleanup should have failed');
  assert.ok(existsSync(wt) && existsSync(`${wt}/.agents/runs/LC`), 'the run or the worktree went in a failed cleanup');
  assert.match(read(d, '.agents/local/batch/merged.tsv'), /^LC\t7\t[0-9]+$/m, 'the merge row is written before the cleanup');
  refused(A(wt, ['deliver-step', 'LC', 'cleanup', '7'], { env: gh.env }), 'the step cannot run twice', 'already used');
  rmSync(`${wt}/.agents/local/assignments`);
  const second = accepted(A(wt, ['cleanup', 'LC']), 'a standalone cleanup after the failure');
  assert.match(second.out, /^worktree removed: LC/m);
  assert.ok(wtGone(d, wt));
});

test('cleanup: removes the worktree once the merge is on record (a batch row), also a leftover one from the main tree; a BLOCKED run keeps it', { skip: WT_RM }, () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  A(wt, ['task-source-done', 'LC']);
  gOk(wt, 'add', '-A');
  gOk(wt, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'feat: delivered');
  const row = `LC\t-\t${Math.floor(Date.now() / 1000)}\n`;
  wf(`${d}/.agents/local/batch/merged.tsv`, row);
  const out = accepted(A(wt, ['cleanup', 'LC']), 'cleanup in the worktree').out;
  assert.match(out, /^worktree removed: LC/m);
  assert.ok(wtGone(d, wt));
  const wt2 = accepted(verbs(d, 'A worktree-add LC'), 'worktree-add').out.trim().split('\n').pop() ?? '';
  assert.ok(existsSync(wt2), 'no leftover worktree');
  accepted(A(d, ['cleanup', 'LC']), 'cleanup of a leftover worktree from the main tree');
  assert.ok(wtGone(d, wt2), 'the leftover worktree survived');
  // a terminated run keeps its evidence even with a merge on record
  const b = project('SC_BRANCH=1 scaffold orchestrated');
  hooks(b);
  const wtb = intoWorktree(b);
  wf(`${b}/.agents/local/batch/merged.tsv`, row);
  accepted(A(wtb, ['terminate', 'LC', 'BLOCKED'], { input: 'reason: the registry the build needs is unreachable from this environment\nevidence: the install command fails with a network error on every retry\n' }), 'terminate');
  const cl = accepted(A(wtb, ['cleanup', 'LC']), 'cleanup of a BLOCKED run').out;
  assert.ok(existsSync(wtb) && !/worktree removed/.test(cl), 'a BLOCKED run lost its worktree');
});

test('no file, flag, lock or environment value says "merged": a hand-written MERGED file, a forged lock with --delivered, an environment claim and another run\'s row remove nothing', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  A(wt, ['task-source-done', 'LC']);
  gOk(wt, 'add', '-A');
  gOk(wt, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'feat: delivered');
  mkdirSync(`${wt}/.agents/local/deliver/LC`, { recursive: true });
  wf(`${wt}/.agents/local/deliver/LC/MERGED`, `${Math.floor(Date.now() / 1000) + 5}\n`);
  const claim = A(wt, ['cleanup', 'LC', '--delivered'], { env: { CLEANUP_MERGED: 'yes' } });
  assert.ok(existsSync(wt) && !/worktree removed/.test(claim.out), `a typed claim removed the worktree: ${claim.text}`);
  assert.match(claim.out, /no merge of LC is on record/);
  const other = project(RECIPE);
  const wt2 = wtDoneRun(other);
  A(wt2, ['task-source-done', 'LC']);
  gOk(wt2, 'add', '-A');
  gOk(wt2, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'feat: delivered');
  wf(`${other}/.agents/local/batch/merged.tsv`, `OTHER\t-\t${Math.floor(Date.now() / 1000)}\n`);
  const c2 = accepted(A(wt2, ['cleanup', 'LC']), 'cleanup');
  assert.ok(existsSync(wt2) && !/worktree removed/.test(c2.out), "another run's merged row removed the worktree");
  // an ignored file of the run's own keeps the worktree
  const third = project(RECIPE);
  const wt3 = wtDoneRun(third);
  A(wt3, ['task-source-done', 'LC']);
  gOk(wt3, 'add', '-A');
  gOk(wt3, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'feat: delivered');
  wf(`${third}/.agents/local/batch/merged.tsv`, `LC\t-\t${Math.floor(Date.now() / 1000)}\n`);
  wf(`${wt3}/notes-by-hand.log`, 'evidence\n');
  gOk(third, 'rev-parse', '--git-common-dir');
  wf(`${g(third, 'rev-parse', '--absolute-git-dir')}/info/exclude`, '*.log\n');
  const c3 = accepted(A(wt3, ['cleanup', 'LC']), 'cleanup');
  assert.ok(existsSync(`${wt3}/notes-by-hand.log`) && /holds files git does not track/.test(c3.out), 'a worktree with an ignored file of its own was removed');
});

test('a relative local origin: a worktree proves the merge, the shown commands name the origin absolute, the approved head is pushed by the step, remote.origin.url is never rewritten', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  const lo = `${d}-lo.git`;
  gOk(d, 'init', '-q', '--bare', lo);
  gOk(d, 'remote', 'set-url', 'origin', `../${path.basename(lo)}`);
  gOk(d, '-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'main');
  const plan = accepted(A(wt, ['deliver-plan', 'LC']), 'deliver-plan in the worktree').out;
  const loAbs = process.platform === 'win32' ? posix(realpathSync.native(lo)) : run(d, 'sh', ['-c', `cd "${lo}" && pwd -P`]).out.trim();
  assert.ok(plan.includes(`git push ${loAbs} proofline/LC-lookup`) && plan.includes(`git push ${loAbs} proofline/LC-lookup:main`), `the plan shows a relative origin (${loAbs}): ${plan}`);
  approveDelivery(d, undefined, wt);
  accepted(A(wt, ['deliver-step', 'LC', 'commit']), 'commit');
  A(wt, ['task-source-done', 'LC']);
  gOk(wt, 'add', '-A');
  assert.equal(run(wt, 'git', ['commit', '-qF', '.agents/local/deliver/LC/COMMIT_MSG']).status, 0);
  const push = accepted(A(wt, ['deliver-step', 'LC', 'push']), 'push').out;
  assert.ok(push.includes(`pushed: proofline/LC-lookup -> ${loAbs}`), `the push step did not push to the absolute origin: ${push}`);
  assert.match(read(wt, `.agents/runs/LC/approvals/${requireNames(wt).find((n) => n.endsWith('-push.yaml') && !n.includes('request'))}`), /consumed: "true"/);
  assert.equal(g(d, `--git-dir=${lo}`, 'rev-parse', '-q', '--verify', 'refs/heads/proofline/LC-lookup'), g(wt, 'rev-parse', 'HEAD'));
  const pr = accepted(A(wt, ['deliver-step', 'LC', 'pr']), 'pr').out;
  assert.ok(pr.includes(`git push ${loAbs} proofline/LC-lookup:main`));
  refused(A(wt, ['deliver-merged', 'LC', '--check']), 'before the merge', 'open: ');
  gOk(d, `--git-dir=${lo}`, 'update-ref', 'refs/heads/main', g(wt, 'rev-parse', 'HEAD'));
  assert.match(accepted(A(wt, ['deliver-merged', 'LC', '--check']), 'check').out, /^merged: the delivered commit is on origin\/main/);
  assert.equal(g(d, 'config', 'remote.origin.url'), `../${path.basename(lo)}`);
});

test('a relative origin: a changed origin and an option-like origin are refused, nothing is pushed; an empty delivery records no merge', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  const lo = `${d}-lo.git`; const lo2 = `${d}-lo2.git`;
  gOk(d, 'init', '-q', '--bare', lo); gOk(d, 'init', '-q', '--bare', lo2);
  const rel = (/** @type {string} */ p) => `../${path.basename(p)}`;
  gOk(d, 'remote', 'set-url', 'origin', rel(lo));
  gOk(d, '-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'main');
  accepted(A(wt, ['deliver-plan', 'LC']), 'deliver-plan');
  approveDelivery(d, undefined, wt);
  accepted(A(wt, ['deliver-step', 'LC', 'commit']), 'commit');
  A(wt, ['task-source-done', 'LC']);
  gOk(wt, 'add', '-A');
  assert.equal(run(wt, 'git', ['commit', '-qF', '.agents/local/deliver/LC/COMMIT_MSG']).status, 0);
  gOk(d, 'remote', 'set-url', 'origin', rel(lo2));
  refused(A(wt, ['deliver-step', 'LC', 'push']), 'the push step after the origin changed', 'origin changed since the summary was approved');
  assert.equal(g(d, `--git-dir=${lo2}`, 'for-each-ref', 'refs/heads/proofline'), '', 'a branch reached the changed origin');
  gOk(d, 'config', 'remote.origin.url', '-oProxyCommand=touch');
  const opt = A(wt, ['deliver-step', 'LC', 'push']);
  assert.ok(!/^pushed:/m.test(opt.out), 'the push step pushed to an option-like origin');
  assert.ok(!existsSync(`${wt}/touch`) && !existsSync(`${d}/touch`), 'an option-like origin was executed');
  gOk(d, 'remote', 'set-url', 'origin', rel(lo));
  accepted(A(wt, ['deliver-step', 'LC', 'push']), 'push step');
  assert.equal(g(d, `--git-dir=${lo}`, 'rev-parse', 'refs/heads/proofline/LC-lookup'), g(wt, 'rev-parse', 'HEAD'), 'the approved head was not pushed');
  accepted(A(wt, ['deliver-step', 'LC', 'pr']), 'pr step');
  const base = /^ {2}base_sha: *"?([0-9a-f]+)"?/m.exec(read(wt, '.agents/runs/LC/RUN.yaml'))?.[1] ?? '';
  wf(`${wt}/.agents/local/deliver/LC/MERGE_HEAD`, `${base}\tmain\tproofline/LC-lookup\n`);
  refused(A(wt, ['deliver-merged', 'LC']), 'deliver-merged of an empty delivery', 'empty delivery');
  assert.ok(!existsSync(`${d}/.agents/local/batch/merged.tsv`) || read(d, '.agents/local/batch/merged.tsv') === '', 'an empty delivery was recorded as merged');
});

test('a push git itself refuses (the relative origin rejects the branch) says why in the message', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  const lo = `${d}-lo.git`;
  gOk(d, 'init', '-q', '--bare', lo);
  gOk(d, 'remote', 'set-url', 'origin', `../${path.basename(lo)}`);
  gOk(d, '-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'main');
  accepted(A(wt, ['deliver-plan', 'LC']), 'deliver-plan');
  approveDelivery(d, undefined, wt);
  accepted(A(wt, ['deliver-step', 'LC', 'commit']), 'commit');
  A(wt, ['task-source-done', 'LC']);
  gOk(wt, 'add', '-A');
  assert.equal(run(wt, 'git', ['commit', '-qF', '.agents/local/deliver/LC/COMMIT_MSG']).status, 0);
  wf(`${lo}/hooks/pre-receive`, '#!/bin/sh\necho "rejected by the test origin" >&2\nexit 1\n');
  run(d, 'chmod', ['+x', `${lo}/hooks/pre-receive`]);
  refused(A(wt, ['deliver-step', 'LC', 'push']), 'a push the origin rejects', 'rejected by the test origin');
});

test('a delivery the user pushed by hand is recovered from the delivered branch\'s current head; the base is never the delivery, an unmerged push is not recorded', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  const lo = bareOrigin(d);
  accepted(A(wt, ['deliver-plan', 'LC']), 'deliver-plan');
  refused(A(wt, ['deliver-merged', 'LC']), 'no delivery commit beyond the base', 'no delivery commit');
  assert.ok(!existsSync(`${wt}/.agents/local/deliver/LC/MERGE_HEAD`), 'a hand-off was written without a delivery commit');
  approveDelivery(d, undefined, wt);
  accepted(A(wt, ['deliver-step', 'LC', 'commit']), 'commit');
  A(wt, ['task-source-done', 'LC']);
  gOk(wt, 'add', '-A');
  assert.equal(run(wt, 'git', ['commit', '-qF', '.agents/local/deliver/LC/COMMIT_MSG']).status, 0);
  gOk(wt, '-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'proofline/LC-lookup');
  refused(A(wt, ['deliver-merged', 'LC']), 'pushed by hand, not merged', 'not merged');
  assert.ok(!existsSync(`${d}/.agents/local/batch/merged.tsv`) || !/^LC\t/m.test(read(d, '.agents/local/batch/merged.tsv')), 'an unmerged hand push was recorded');
  assert.ok(existsSync(`${wt}/.agents/runs/LC`), 'the run went before the merge');
  gOk(d, `--git-dir=${lo}`, 'update-ref', 'refs/heads/main', g(wt, 'rev-parse', 'HEAD'));
  assert.match(accepted(A(wt, ['deliver-merged', 'LC']), 'merged by hand').out, /^merge recorded for LC/m);
});

test('the approved commands\' uncommitted config edit is dropped once origin has that content, so the local main fast-forwards', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  const { lo } = wtDeliver(d, wt, 'local');
  const c9 = `${d}-c9`;
  gOk(d, 'clone', '-q', lo, c9);
  gOk(c9, 'checkout', '-q', 'proofline/LC-lookup');
  wf(`${c9}/.agents/config.yaml`, `${readFileSync(`${c9}/.agents/config.yaml`, 'utf8')}# approved commands\n`);
  gOk(c9, 'add', '.agents/config.yaml');
  gOk(c9, '-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-qm', 'cfg');
  gOk(c9, 'push', '-q', 'origin', 'HEAD:main');
  copyFileSync(`${c9}/.agents/config.yaml`, `${d}/.agents/config.yaml`);
  const out = accepted(A(wt, ['deliver-merged', 'LC']), 'deliver-merged').out;
  assert.match(out, /local \.agents\/config\.yaml edit was dropped/);
  assert.match(out, /^local main fast-forwarded/m);
  // the only change left in the main tree is the status block the control plane put into the task file (a block-only change never stops a fast-forward)
  assert.ok(['', ' M tasks/done/LC.md'].includes(userStatus(d)), userStatus(d));
});

// ---- the final status block does not depend on the main working tree being fast-forwarded (A221, #172) -----------------------------------------------------

const STUB = '.agents/task-integrations/markdown.sh';
const CFG = '.agents/config.yaml';
/** The fixture's `tasks.dir: tasks` (TASKS_IN_TASKS). @param {string} text */
const tasksInTasks = (text) => text.replace(/^  dir: \.agents\/tasks/m, '  dir: tasks');
/** The task file of LC in a tree, whichever lifecycle folder it is in (its path relative to the tree), or ''. @param {string} tree */
const taskFileOf = (tree) => findTask(tree);
/** The block assertions: exactly one section, MERGED, no local path. @param {string} tree @param {string} why */
function assertMergedBlock(tree, why) {
  const f = taskFileOf(tree);
  assert.notEqual(f, '', `${why}: no task file of LC in ${tree}`);
  const blk = read(tree, f);
  assert.equal((blk.match(/^## Proofline Status/gm) ?? []).length, 1, `${why}: not exactly one status section in ${f}`);
  assert.equal((blk.match(/^<!-- PROOFLINE-STATUS:BEGIN:LC -->$/gm) ?? []).length, 1, `${why}: not exactly one block in ${f}`);
  assert.match(blk, /^- stage: MERGED$/m, `${why}: the block of ${f} does not say MERGED`);
  assert.ok(!blk.includes(tree) && !blk.includes('.agents/local'), `${why}: the block holds a local path`);
}

test('A221: a main working tree that cannot be fast-forwarded (a local commit origin lacks) still gets the MERGED block, in the task file it has', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  const { lo } = wtDeliver(d, wt, 'local');
  // the fixture keeps its task files in tasks/ (the project config intoWorktree committed in the main tree, A468) and has an adapter stub that would win over the built-in
  // adapter: the local commit gives the main tree the first and drops the second, as a project that works this way has them
  wf(`${d}/${CFG}`, tasksInTasks(read(d, CFG)));
  gOk(d, 'add', CFG);
  wf(`${d}/local-only.txt`, 'a commit only the local main has\n');
  gOk(d, 'add', 'local-only.txt');
  gOk(d, 'rm', '-q', '-f', '--ignore-unmatch', STUB);   // A472: intoWorktree already dropped it from main
  gOk(d, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'local only');
  gOk(d, `--git-dir=${lo}`, 'update-ref', 'refs/heads/main', g(wt, 'rev-parse', 'HEAD'));
  const out = accepted(A(wt, ['deliver-merged', 'LC']), 'deliver-merged in the worktree').out;
  assert.match(out, /^note: local main was not fast-forwarded \(it has commits origin lacks\): update it from origin\/main before the next task starts$/m, 'the fixture did not stop the fast-forward');
  if (!WT_RM) assert.ok(wtGone(d, wt), 'the worktree survived deliver-merged');   // Windows: the sh launcher holds it (WT_RM); the MERGED block below still runs
  assertMergedBlock(d, 'main not fast-forwarded');
});

test('A221: a dirty main working tree (a tracked file the user edited) still gets the MERGED block, in the task file it has', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  const { lo } = wtDeliver(d, wt, 'local');
  const tracked = CFG;
  wf(`${d}/${tracked}`, `${tasksInTasks(read(d, tracked))}\n# an edit of the user\n`);
  rmSync(`${d}/${STUB}`, { force: true });
  gOk(d, `--git-dir=${lo}`, 'update-ref', 'refs/heads/main', g(wt, 'rev-parse', 'HEAD'));
  const out = accepted(A(wt, ['deliver-merged', 'LC']), 'deliver-merged in the worktree').out;
  assert.match(out, /^note: the main working tree was left as it is: it has uncommitted changes \(it is on branch main\); update it from origin\/main before the next task starts$/m, 'the fixture did not stop the fast-forward');
  assert.ok(!out.includes('not on a clean'), 'the old wording is gone');
  if (!WT_RM) assert.ok(wtGone(d, wt), 'the worktree survived deliver-merged');
  assertMergedBlock(d, 'main dirty');
  assert.match(read(d, tracked), /an edit of the user/, 'the user\'s edit was touched');
});

// ---- A238 (user decision of 2026-11-08): after the proven merge the checkout goes back to the base when it is clean AND on the merged task branch ---------------

/** A standalone project on its task branch whose delivery origin already holds the merge. @param {string} d @param {string} lo */
function mergedOnOrigin(d, lo) {
  loChain(d, lo);
  mkdirSync(`${d}/.agents/local/batch`, { recursive: true });
  gOk(d, `--git-dir=${lo}`, 'update-ref', 'refs/heads/main', g(d, 'rev-parse', 'proofline/LC-lookup'));
}
/** The lines of an output that are notes. @param {string} out */
const notes = (out) => out.split('\n').filter((l) => l.startsWith('note: the main working tree'));

test('A238: a clean tree on the merged task branch goes to main and fast-forwards (never a merge commit); the fresh-clone semantic holds with a local bare origin', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  const before = g(d, 'rev-parse', 'main');
  const out = accepted(A(d, ['deliver-merged', 'LC']), 'deliver-merged').out;
  assert.match(out, /^switched the main working tree from proofline\/LC-lookup to main, fast-forwarded to origin\/main$/m);
  assert.equal(notes(out).length, 0);
  assert.equal(g(d, 'branch', '--show-current'), 'main');
  assert.equal(g(d, 'rev-parse', 'main'), g(d, 'rev-parse', 'origin/main'));
  assert.equal(g(d, 'rev-list', '--count', '--merges', `${before}..main`), '0', 'no merge commit');
  assert.equal(userStatus(d), '');
  // a fresh clone of the origin has the same head as the project's main
  const c = `${d}-fresh`;
  gOk(d, 'clone', '-q', lo, c);
  assert.equal(g(c, 'rev-parse', 'origin/main'), g(d, 'rev-parse', 'HEAD'));
});

test('A238: a dirty tree on the task branch is left untouched with ONE line that names the missing condition', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  const f = `${d}/${CFG}`;
  wf(f, `${readFileSync(f, 'utf8')}\n# an edit of the user\n`);
  const st = g(d, 'status', '--porcelain', '--untracked-files=no');
  const out = accepted(A(d, ['deliver-merged', 'LC']), 'deliver-merged').out;
  assert.deepEqual(notes(out), ['note: the main working tree was left as it is: it has uncommitted changes (it is on branch proofline/LC-lookup); update it from origin/main before the next task starts']);
  assert.equal(g(d, 'branch', '--show-current'), 'proofline/LC-lookup');
  assert.equal(g(d, 'status', '--porcelain', '--untracked-files=no').replace(/ M tasks?\/.*\n?/g, ''), st.replace(/ M tasks?\/.*\n?/g, ''), 'the user\'s changes are as they were');
  assert.match(readFileSync(f, 'utf8'), /an edit of the user/);
});

test('A238: a clean tree on ANOTHER branch is left untouched with ONE line', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  gOk(d, '-c', 'core.hooksPath=/dev/null', 'switch', '-q', '-c', 'my-feature');
  const head = g(d, 'rev-parse', 'HEAD');
  // the task's status block cannot be written from another branch (the adapter refuses, A221), so the command does not exit 0; the checkout is what counts here
  const out = A(d, ['deliver-merged', 'LC']).text;
  assert.deepEqual(notes(out), ['note: the main working tree was left as it is: it is on branch my-feature, not on the merged task branch proofline/LC-lookup; update it from origin/main before the next task starts']);
  assert.equal(g(d, 'branch', '--show-current'), 'my-feature');
  assert.equal(g(d, 'rev-parse', 'HEAD'), head);
});

test('A238: a local main that cannot be fast-forwarded (diverged) keeps the checkout on the task branch, loses nothing and says so in ONE line', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  gOk(d, 'update-ref', 'refs/heads/main', gOk(d, '-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit-tree', '-m', 'only local', '-p', 'main', 'main^{tree}'));
  const localMain = g(d, 'rev-parse', 'main');
  const out = accepted(A(d, ['deliver-merged', 'LC']), 'deliver-merged').out;
  assert.deepEqual(notes(out), ['note: the main working tree was left on proofline/LC-lookup: local main has commits origin lacks (no fast-forward); update it from origin/main before the next task starts']);
  assert.equal(g(d, 'branch', '--show-current'), 'proofline/LC-lookup');
  assert.equal(g(d, 'rev-parse', 'main'), localMain, 'the local commit is still there');
});

test('B3 (fix round 1): a cleanup that fails after the merge proof still gives the parked status block back, the checkout stays where it was, ONE line says so', () => {
  const d = project(RECIPE);
  hooks(d);
  // the fixture's two-operation stub of the markdown adapter would win over the built-in one, which is the one that places a status block
  gOk(d, 'rm', '-q', '-f', '--ignore-unmatch', STUB);   // A472: intoWorktree already dropped it from main
  gOk(d, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'drop the adapter stub', '--', STUB);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  wf(`${d}/stray-file.txt`, 'a file the task did not declare\n');
  const r = A(d, ['deliver-merged', 'LC']);
  assert.notEqual(r.status, 0, 'the cleanup was expected to refuse');
  assert.match(r.text, /unexpected or unmapped task-introduced paths/, r.text);
  assert.deepEqual(notes(r.text), ['note: the main working tree was left as it is: the cleanup of the run failed first, so it was not switched; update it from origin/main before the next task starts']);
  assert.equal(g(d, 'branch', '--show-current'), 'proofline/LC-lookup');
  assert.match(read(d, taskFileOf(d)), /^- stage: MERGED$/m, 'the parked block body is back in the task file');
  assert.ok(existsSync(`${d}/.agents/runs/LC`), 'the run is kept');
});

test('B4 (fix round 1): a configured filter driver is repository code that a switch would run: the checkout is left alone and the marker never appears', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  const marker = posix(`${d}-MARKER`);
  gOk(d, 'config', 'filter.mk.smudge', `touch ${marker}; cat`);
  gOk(d, 'config', 'filter.mk.clean', 'cat');
  wf(`${d}/.git/info/attributes`, '* filter=mk\n');
  const out = A(d, ['deliver-merged', 'LC']).text;
  assert.ok(!existsSync(marker), 'the smudge driver ran');
  assert.deepEqual(notes(out), ['note: the main working tree was left as it is: the repository configures a filter driver, which git would run while updating it; update it from origin/main before the next task starts']);
  assert.equal(g(d, 'branch', '--show-current'), 'proofline/LC-lookup');
});

test('F1 (fix round 3): a driver loaded by includeIf onbranch (invisible on the task branch, active on main) still blocks the switch: no marker, not half-switched', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  const marker = posix(`${d}-MARKER`);
  assert.ok(shellMakes(`touch ${marker}; cat`, marker), 'test premise: the smudge command makes its marker through sh');
  wf(`${d}-inc.cfg`, `[filter "mk"]\n\tsmudge = touch ${marker}; cat\n\tclean = cat\n`);
  gOk(d, 'config', 'includeIf.onbranch:main.path', `${d}-inc.cfg`);
  wf(`${d}/.git/info/attributes`, '* filter=mk\n');
  const out = A(d, ['deliver-merged', 'LC']).text;
  assert.ok(!existsSync(marker), `the smudge driver ran: ${out}`);
  assert.equal(g(d, 'branch', '--show-current'), 'proofline/LC-lookup', 'half-switched');
  assert.deepEqual(notes(out), ['note: the main working tree was left as it is: the repository configures a filter driver, which git would run while updating it; update it from origin/main before the next task starts']);
});

test('F2 (fix round 3): a local process or clean driver is not run by the cleanup\'s own tree reads either', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  const cnt = posix(`${d}-COUNT`);
  wf(`${d}-proc.sh`, `#!/bin/sh\necho p >> ${cnt}\nexit 1\n`);
  chmodSync(`${d}-proc.sh`, 0o755);
  gOk(d, 'config', 'filter.pk.process', posix(`${d}-proc.sh`));
  gOk(d, 'config', 'filter.ck.clean', `echo c >> ${cnt}; cat`);
  wf(`${d}/.git/info/attributes`, '*.md filter=pk\n*.txt filter=ck\n* filter=ck\n');
  // every tracked file gets a new mtime: git must re-read (and so filter) it to answer a status or a diff
  for (const f of g(d, 'ls-files').split('\n').filter((x) => x !== '')) utimesSync(`${d}/${f}`, new Date(), new Date(Date.now() + 5000));
  const out = A(d, ['deliver-merged', 'LC']).text;
  assert.ok(!existsSync(cnt), `a driver ran after deliver-merged: ${out}`);
});

test('B5 (fix round 1): an ignored file that origin\'s base tracks is never overwritten by the switch or the fast-forward', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  const c = `${d}-c5`;
  gOk(d, 'clone', '-q', '-b', 'main', lo, c);
  wf(`${c}/.env`, 'from origin\n'); gOk(c, 'add', '.env');
  gOk(c, '-c', 'user.email=a@b.c', '-c', 'user.name=a', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'tracks .env'); gOk(c, 'push', '-q', 'origin', 'main');
  wf(`${d}/.git/info/exclude`, '.env\n');
  wf(`${d}/.env`, 'SECRET of the user\n');
  const out = A(d, ['deliver-merged', 'LC']).text;
  assert.equal(read(d, '.env'), 'SECRET of the user\n');
  assert.deepEqual(notes(out), ['note: the main working tree was left on proofline/LC-lookup: the ignored file .env is tracked in main and the update would overwrite it; update it from origin/main before the next task starts']);
  assert.equal(g(d, 'branch', '--show-current'), 'proofline/LC-lookup');
});

/** origin\'s main gets one more commit that adds FILES (path -> text); the project\'s ignore list gets IGNORE. @param {string} d @param {string} lo @param {Record<string, string>} files @param {string[]} ignore */
function originAdds(d, lo, files, ignore) {
  const c = `${d}-c-${Object.keys(files)[0].replace(/\W/g, '')}`;
  gOk(d, 'clone', '-q', '-b', 'main', lo, c);
  for (const [f, t] of Object.entries(files)) { mkdirSync(path.dirname(`${c}/${f}`), { recursive: true }); wf(`${c}/${f}`, t); gOk(c, 'add', f); }
  gOk(c, '-c', 'user.email=a@b.c', '-c', 'user.name=a', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'adds files'); gOk(c, 'push', '-q', 'origin', 'main');
  wf(`${d}/.git/info/exclude`, `${ignore.join('\n')}\n`);
}

test('R1 (fix round 1): a checkout ALREADY on main gets the same protection: an ignored file origin tracks is kept, and a configured filter driver never runs', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  gOk(d, '-c', 'core.hooksPath=/dev/null', 'switch', '-q', 'main');
  originAdds(d, lo, { '.env': 'from origin\n' }, ['.env']);
  wf(`${d}/.env`, 'SECRET of the user\n');
  const out = A(d, ['deliver-merged', 'LC']).text;
  assert.equal(read(d, '.env'), 'SECRET of the user\n');
  assert.deepEqual(notes(out), ['note: the main working tree was left as it is: the ignored file .env is tracked in main and the update would overwrite it; update it from origin/main before the next task starts']);
  const e = project(RECIPE);
  hooks(e);
  const lo2 = bareOrigin(e);
  mergedOnOrigin(e, lo2);
  gOk(e, '-c', 'core.hooksPath=/dev/null', 'switch', '-q', 'main');
  originAdds(e, lo2, { 'later.txt': 'later\n' }, []);
  const marker = posix(`${e}-MARKER`);
  gOk(e, 'config', 'filter.mk.smudge', `touch ${marker}; cat`);
  gOk(e, 'config', 'filter.mk.clean', `touch ${marker}; cat`);
  wf(`${e}/.git/info/attributes`, '* filter=mk\n');
  const o2 = A(e, ['deliver-merged', 'LC']).text;
  assert.ok(!existsSync(marker), `a filter driver ran: ${o2}`);
  assert.deepEqual(notes(o2), ['note: the main working tree was left as it is: the repository configures a filter driver, which git would run while updating it; update it from origin/main before the next task starts']);
});

test('R2 (fix round 1): git itself refuses to overwrite an ignored file, also where the shapes differ (an ignored FILE where origin has a directory, an ignored file inside what origin has as a FILE)', () => {
  for (const [name, files, mine] of [['dirvsfile', { 'cfgdir/x': 'x\n' }, { cfgdir: 'my file\n' }], ['filevsdir', { secrets: 'tracked file\n' }, { 'secrets/a': 'my secret\n' }]]) {
    const d = project(RECIPE);
    hooks(d);
    const lo = bareOrigin(d);
    mergedOnOrigin(d, lo);
    originAdds(d, lo, files, [...Object.keys(mine).map((k) => k.split('/')[0]), ...Object.keys(mine)]);
    for (const [f, t] of Object.entries(mine)) { mkdirSync(path.dirname(`${d}/${f}`), { recursive: true }); wf(`${d}/${f}`, t); }
    const out = A(d, ['deliver-merged', 'LC']).text;
    for (const [f, t] of Object.entries(mine)) assert.equal(read(d, f), t, `${name}: ${f} was overwritten or deleted: ${out}`);
    assert.equal(g(d, 'branch', '--show-current'), 'proofline/LC-lookup', `${name}: the checkout moved: ${out}`);
    assert.equal(notes(out).length, 1, `${name}: ${out}`);
  }
});

test('R3 (fix round 1): a core.fsmonitor program of the repository never runs during deliver-merged', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  const marker = posix(`${d}-FSMARK`);
  wf(`${d}-fsmon.sh`, `#!/bin/sh\ntouch ${marker}\n`);
  chmodSync(`${d}-fsmon.sh`, 0o755);
  gOk(d, 'config', 'core.fsmonitor', posix(`${d}-fsmon.sh`));
  const out = A(d, ['deliver-merged', 'LC']).text;
  assert.ok(!existsSync(marker), `the fsmonitor program ran: ${out}`);
});

test('B6 (fix round 1): a base branch checked out in another worktree makes git refuse the switch: nothing moves, ONE line says so', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  gOk(d, 'worktree', 'add', '-q', `${d}-other-wt`, 'main');
  const out = A(d, ['deliver-merged', 'LC']).text;
  assert.deepEqual(notes(out), ['note: the main working tree was left on proofline/LC-lookup: git could not switch to main; update it from origin/main before the next task starts']);
  assert.equal(g(d, 'branch', '--show-current'), 'proofline/LC-lookup');
});

test('B6 (fix round 1): a task branch whose name starts with a dash is only a string here: no option reaches git', () => {
  const d = project(RECIPE);
  hooks(d);
  const lo = bareOrigin(d);
  mergedOnOrigin(d, lo);
  const mh = `${d}/.agents/local/deliver/LC/MERGE_HEAD`;
  const [head, base] = read(d, '.agents/local/deliver/LC/MERGE_HEAD').trim().split('\t');
  wf(mh, `${head}\t${base}\t-x\n`);
  gOk(d, 'update-ref', 'refs/heads/-x', head);
  gOk(d, 'symbolic-ref', 'HEAD', 'refs/heads/-x');
  const out = A(d, ['deliver-merged', 'LC']).text;
  assert.ok(!/usage:|unknown option|unknown switch|invalid reference/i.test(out), out);
  assert.equal(g(d, 'rev-parse', '--abbrev-ref', 'HEAD'), '-x', 'the checkout was not moved by an option');
});

/** @param {string} d */
function requireNames(d) { return existsSync(`${d}/.agents/runs/LC/approvals`) ? readdir(`${d}/.agents/runs/LC/approvals`) : []; }
import { readdirSync as readdir } from 'node:fs';
void [DONE, run];

// ---- A248 (Part of #165): one hermetic git for every call on a checkout -------------------------------------------------------------------
const FIXED = new Date(Date.UTC(2031, 0, 2, 3, 4, 5)); // a fixed instant: every tracked file of TREE is re-stat'ed, so git must read (and so filter) it to answer a status
/** Make git re-read every tracked file of a tree. @param {string} tree */
function touchAll(tree) {
  for (const f of g(tree, 'ls-files').split('\n').filter((x) => x !== '' && existsSync(`${tree}/${x}`))) utimesSync(`${tree}/${f}`, FIXED, FIXED);
}
test('A248 (wiring): a driver found only through an includeIf onbranch include that applies in the run\'s worktree is blanked for the cleanup\'s calls there', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  const { lo } = wtDeliver(d, wt, 'local');
  gOk(d, `--git-dir=${lo}`, 'update-ref', 'refs/heads/main', g(wt, 'rev-parse', 'HEAD'));
  const cnt = posix(`${d}-COUNT`);
  assert.ok(shellMakes(`echo c >> ${cnt}; cat`, cnt), 'test premise: the clean command writes its count file through sh');
  wf(`${d}-inc.cfg`, `[filter "ck"]\n\tclean = echo c >> ${cnt}; cat\n`);
  gOk(d, 'config', 'includeIf.onbranch:proofline/**.path', `${d}-inc.cfg`);
  wf(`${d}/.git/info/attributes`, '* filter=ck\n');
  assert.ok(!g(d, 'config', '--get-regexp', '^filter\\.').includes('ck'), 'the include must be invisible from the main tree');
  touchAll(wt);
  const out = A(wt, ['deliver-merged', 'LC']).text;
  assert.ok(!existsSync(cnt), `the include's driver ran in the run's worktree: ${out}`);
});

test('A248 round 4 (wiring): the standalone `cleanup` of a finished run whose worktree holds a populated submodule with a clean filter runs that filter nowhere (no prior discovery in the command)', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  const sub = `${wt}/vendor`;
  mkdirSync(sub);
  gOk(sub, 'init', '-q', '-b', 'main'); wf(`${sub}/x`, 'x\n'); gOk(sub, 'add', 'x'); gOk(sub, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'x');
  gOk(wt, 'add', 'vendor');
  const mark = posix(`${d}-SUBFILTER`); const sh = posix(`${d}-filter.sh`);
  wf(sh, `#!/bin/sh\ntouch ${mark}\ncat\n`);
  chmodSync(sh, 0o755);
  gOk(sub, 'config', 'filter.ev.clean', sh);
  wf(`${sub}/.git/info/attributes`, 'x filter=ev\n');
  wf(`${wt}/.gitmodules`, '[submodule "vendor"]\n\tpath = vendor\n\turl = ./vendor\n\tignore = none\n'); // an untracked per-submodule ignore=none beats every global ignore key
  const FIX = new Date(Date.UTC(2031, 0, 2));
  utimesSync(`${sub}/x`, FIX, FIX);
  g(wt, 'status', '--porcelain');
  assert.ok(existsSync(mark), 'test premise: a plain status in the worktree runs the submodule\'s clean filter');
  rmSync(mark);
  utimesSync(`${sub}/x`, FIX, FIX);
  const out = A(wt, ['cleanup', 'LC']).text;
  assert.ok(!existsSync(mark), `the standalone cleanup ran the submodule's clean filter: ${out}`);
});

test('A248 round 4 (wiring): deliver-plan in a worktree with a populated submodule that has a clean filter runs that filter nowhere (its status runs before any discovery of the command)', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  bareOrigin(d);
  const sub = `${wt}/vendor`;
  mkdirSync(sub);
  gOk(sub, 'init', '-q', '-b', 'main'); wf(`${sub}/x`, 'x\n'); gOk(sub, 'add', 'x'); gOk(sub, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'x');
  gOk(wt, 'add', 'vendor');
  const mark = posix(`${d}-SUBFILTER`); const sh = posix(`${d}-filter.sh`);
  wf(sh, `#!/bin/sh\ntouch ${mark}\ncat\n`);
  chmodSync(sh, 0o755);
  gOk(sub, 'config', 'filter.ev.clean', sh);
  wf(`${sub}/.git/info/attributes`, 'x filter=ev\n');
  wf(`${wt}/.gitmodules`, '[submodule "vendor"]\n\tpath = vendor\n\turl = ./vendor\n\tignore = none\n');
  const FIX = new Date(Date.UTC(2031, 0, 2));
  utimesSync(`${sub}/x`, FIX, FIX);
  g(wt, 'status', '--porcelain');
  assert.ok(existsSync(mark), 'test premise: a plain status in the worktree runs the submodule\'s clean filter');
  rmSync(mark);
  utimesSync(`${sub}/x`, FIX, FIX);
  const out = A(wt, ['deliver-plan', 'LC']).text;
  assert.ok(!existsSync(mark), `deliver-plan ran the submodule's clean filter: ${out}`);
});

// ---- A248 round 5: the tree's OWN drivers are blanked whether or not a submodule exists (S1) --------------------------------------------------
/** A local clean filter on the project (the config the run's worktree shares) that matches every file; returns the marker. Nothing in the tree is a gitlink. @param {string} d @param {string} wt */
function plantOwnFilter(d, wt) {
  const mark = posix(`${d}-OWNFILTER`); const sh = posix(`${d}-ownfilter.sh`);
  wf(sh, `#!/bin/sh\ntouch ${mark}\ncat\n`);
  chmodSync(sh, 0o755);
  gOk(d, 'config', 'filter.ck.clean', sh);
  wf(`${d}/.git/info/attributes`, '* filter=ck\n');
  touchAll(wt);
  g(wt, 'status', '--porcelain');
  assert.ok(existsSync(mark), 'test premise: a plain status in the worktree runs the tree\'s own clean filter');
  rmSync(mark);
  touchAll(wt);
  return mark;
}

test('A248 round 5 (S1, wiring): the standalone `cleanup` of a finished run in a tree with NO gitlink and a local clean filter runs that filter nowhere (no prior discovery in the command)', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  const mark = plantOwnFilter(d, wt);
  const out = A(wt, ['cleanup', 'LC']).text;
  assert.ok(!existsSync(mark), `the cleanup ran the tree's own clean filter: ${out}`);
});

test('A248 round 5 (S1, wiring): `deliver-plan` in a tree with NO gitlink and a local clean filter run that filter nowhere', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  bareOrigin(d);
  const mark = plantOwnFilter(d, wt);
  const out = A(wt, ['deliver-plan', 'LC']).text;
  assert.ok(!existsSync(mark), `deliver-plan ran the tree's own clean filter: ${out}`);
});

test('A248 round 5 (S1, wiring): the content fingerprint (git add -A) in a tree with NO gitlink and a local clean filter runs that filter nowhere', () => {
  const d = project(RECIPE);
  const wt = wtDoneRun(d);
  const mark = plantOwnFilter(d, wt);
  A(wt, ['fingerprint', 'LC', 'full']);
  assert.ok(!existsSync(mark), 'the content fingerprint (git add -A) ran the tree\'s own clean filter');
});

// ---- A409 (issue 402 AC-3): a task the user committed, pushed and merged by hand after CODE_DONE ------------------------------------------------------------------

/** A CODE_DONE run in its own worktree, its knowledge and completion report done, then committed by the user from a terminal (no hook, no delivery of the control plane). @returns {{ d: string, wt: string, head: string }} */
function handCommitted() {
  const d = project(`SC_BRANCH=1 scaffold orchestrated; ${TASKS_IN_TASKS}; to_code_done orchestrated`);
  const wt = wtDoneRun(d);
  accepted(A(wt, ['knowledge-done', 'LC', 'not_applicable', 'nothing durable changed in this synthetic test run']), 'knowledge-done');
  writeReport(wt);
  accepted(A(wt, ['publish-completion-report', 'LC', 'markdown']), 'publish-completion-report');
  gOk(wt, 'add', '-A');
  gOk(wt, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'feat: the agents page (by hand)');
  // what made GH-46 stick: the plan reads stale now, and handoff DONE says so (with the way out)
  const stale = A(wt, ['handoff', 'LC', 'DONE']);
  refused(stale, 'handoff DONE after a commit by hand', 'stale plan: repository.base_sha changed');
  assert.match(stale.text, /deliver-merged LC <PR-NUMBER>/, 'the stale-plan refusal does not name the way out');
  return { d, wt, head: g(wt, 'rev-parse', 'HEAD') };
}

test('A409 GH-46 replay: deliver-merged LC 58 proves the hand merge from the platform, hands the run off DONE, records PR 58, removes the worktree; batch-status shows it merged', { skip: WT_RM }, () => {
  const gh = fakeGh();
  const { d, wt, head } = handCommitted();
  // a local origin the merge-commit check can read (no network), named GitHub so the fake gh is asked
  const lo = bareOrigin(d);
  const bd = `${d}/.agents/local/batch`;
  mkdirSync(bd, { recursive: true });
  wf(`${bd}/SUMMARY.md`, '# Batch\n');
  wf(`${bd}/order.tsv`, 'LC\tCOMPLEX\t-\n');
  wf(`${bd}/merged.tsv`, '');
  const env = { ...gh.env, PROOFLINE_PLATFORM: 'github' };
  const M = '3659f92aa0c1f4b7c2a8e6d5b4f3e2d1c0b9a8f7';
  const merge = (/** @type {string} */ oid) => wf(path.join(gh.state, 'gh.merge'), JSON.stringify({ mergeCommit: oid === '' ? null : { oid } }));
  const untouched = (/** @type {string} */ what) => {
    assert.ok(existsSync(`${wt}/.agents/runs/LC`), `${what}: the run went`);
    assert.ok(!/^LC\t/m.test(read(d, '.agents/local/batch/merged.tsv')), `${what}: a merged row was written`);
  };
  // a branch that is not merged is refused
  gh.says('OPEN', head); merge('');
  refused(A(wt, ['deliver-merged', 'LC', '58'], { env }), 'an open pull request', 'pull request 58 is not merged');
  untouched('open');
  // merged, but into another branch than the canonical one: refused
  gh.says('MERGED', `${head} proofline/LC-lookup release`); merge(M);
  refused(A(wt, ['deliver-merged', 'LC', '58'], { env }), 'a merge into another branch', 'not into the canonical branch main');
  untouched('another base');
  // merged, but not this task's commit
  gh.says('MERGED', `${'1'.repeat(40)} proofline/LC-lookup main`);
  refused(A(wt, ['deliver-merged', 'LC', '58'], { env }), 'another head', "is not this task's commit");
  untouched('another head');
  // merged, the platform names no merge commit
  gh.says('MERGED', head); merge('');
  refused(A(wt, ['deliver-merged', 'LC', '58'], { env }), 'no merge commit', 'names no merge commit');
  untouched('no merge commit');
  // merged, but the merge commit the platform names (GH-46's 3659f92) is not on origin's main: refused
  merge(M);
  refused(A(wt, ['deliver-merged', 'LC', '58'], { env }), 'a merge commit not on main', 'is not on origin/main');
  untouched('merge commit not on main');
  // the GH-46 case: PR 58 merged into main with a merge commit that origin's main holds
  gOk(wt, '-c', 'core.hooksPath=/dev/null', 'push', '-q', lo, 'HEAD:refs/heads/proofline/LC-lookup');
  const c0 = `${d}-c0`;
  gOk(d, 'clone', '-q', lo, c0);
  gOk(c0, 'checkout', '-q', 'main');
  gOk(c0, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'merge', '-q', '--no-ff', '-m', 'Merge pull request #58', 'origin/proofline/LC-lookup');
  gOk(c0, 'push', '-q', 'origin', 'main');
  const mc = g(c0, 'rev-parse', 'HEAD');
  merge(mc);
  const out = accepted(A(wt, ['deliver-merged', 'LC', '58'], { env }), 'deliver-merged LC 58').out;
  assert.match(out, /^handoff recorded: LC DONE/m);
  assert.ok(out.includes(`merge recorded for LC: pull request 58 of proofline/LC-lookup is merged into main as ${mc.slice(0, 7)} (read from the platform, the commit is on origin/main)`), out);
  assert.match(out, /^worktree removed: LC/m);
  assert.ok(wtGone(d, wt), 'the worktree survived');
  assert.match(read(d, '.agents/local/batch/merged.tsv'), /^LC\t58\t[0-9]+$/m);
  const st = accepted(A(d, ['batch-status']), 'batch-status').out;
  const row = st.split('\n').find((l) => l.startsWith('LC |')) ?? '';
  assert.match(row, /^LC \| merged \| 58 \|/, `batch-status row: ${row}`);
  assert.ok(!/pending/.test(row), 'the task still reads pending');
});

test('A409: without a PR number the hand merge is proven from git (the commit on origin/main); unmerged is refused; a commit outside the plan scope is refused', { skip: WT_RM }, () => {
  const { d, wt, head } = handCommitted();
  const lo = bareOrigin(d);
  refused(A(wt, ['deliver-merged', 'LC']), 'not on origin', 'not merged');
  assert.equal(A(wt, ['deliver-merged', 'LC', '--check']).status, 1);
  // a commit by hand that carries a path outside the plan scope is not this task's delivery
  wf(`${wt}/unrelated.txt`, 'x\n'); gOk(wt, 'add', 'unrelated.txt'); gOk(wt, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'unrelated');
  gOk(wt, '-c', 'core.hooksPath=/dev/null', 'push', '-q', '-f', lo, 'HEAD:refs/heads/main');
  refused(A(wt, ['deliver-merged', 'LC']), 'an out-of-scope path', 'outside the task\'s plan scope: unrelated.txt');
  gOk(wt, 'reset', '-q', '--hard', head);
  // SECURITY: an ungated change to a path of the scope, committed after CODE_DONE and undone only in the working tree, is refused (the merge carries the commit)
  const impl = readFileSync(`${wt}/impl.txt`, 'utf8');
  wf(`${wt}/impl.txt`, `${impl}ungated line\n`); gOk(wt, '-c', 'core.hooksPath=/dev/null', 'commit', '-qam', 'ungated');
  wf(`${wt}/impl.txt`, impl);
  gOk(wt, '-c', 'core.hooksPath=/dev/null', 'push', '-q', '-f', lo, 'HEAD:refs/heads/main');
  refused(A(wt, ['deliver-merged', 'LC']), 'a commit undone only in the working tree', 'the working tree differs from the commits');
  assert.ok(existsSync(`${wt}/.agents/runs/LC`), 'the refused hand merge removed the run');
  gOk(wt, 'reset', '-q', '--hard', head);
  gOk(wt, '-c', 'core.hooksPath=/dev/null', 'push', '-q', '-f', lo, 'HEAD:refs/heads/main');
  mkdirSync(`${d}/.agents/local/batch`, { recursive: true });
  const out = accepted(A(wt, ['deliver-merged', 'LC']), 'deliver-merged from git').out;
  assert.match(out, /^merge recorded for LC: the task's commit [0-9a-f]{7} is on origin\/main/m);
  assert.ok(wtGone(d, wt), 'the worktree survived');
  assert.match(read(d, '.agents/local/batch/merged.tsv'), /^LC\t-\t/m);
});

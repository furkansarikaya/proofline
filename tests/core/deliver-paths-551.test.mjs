// @ts-check
// A498 (issue 551): the delivery commit is exactly the paths the approved summary lists. A control-plane change the plan scope does not name is left out and named as a separate
// decision; one the scope names is delivered; the approved commands block is carried and named; the commit step stages by literal NUL-separated pathspecs. The CI-fix commit: run6-cifix.test.mjs.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync as wf } from 'node:fs';
import { before, test } from 'node:test';
import { A, DONE, TASKS_IN_TASKS, accepted, approveDelivery, fakeGh, g, gOk, hooks, readFileSync, refused, run } from './run6-lib.mjs';
import { project, template } from './legacy-lib.mjs';
import { cleanEnv } from '../lib/harness.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { commitPaths } from '../../control-plane/agents/scripts/core/commitpaths.mjs';
import { stageLines } from '../../control-plane/agents/scripts/core/deliver.mjs';

const CFG = '.agents/config.yaml';
const REL = '.agents/local/deliver/LC';
const read = (/** @type {string} */ d, /** @type {string} */ f) => readFileSync(`${d}/${f}`, 'utf8');
const S = (/** @type {string} */ d, /** @type {Record<string, string>} */ env, /** @type {string[]} */ ...a) => A(d, ['deliver-step', 'LC', ...a], { env });
const inHead = (/** @type {string} */ d) => gOk(d, '-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', 'HEAD^', 'HEAD').split('\n');
const listed = (/** @type {string} */ sum) => (/changed paths \(the commit\):\n((?: {2}.. .*\n)*)/.exec(sum)?.[1] ?? '').split('\n').filter((l) => l !== '').map((l) => l.slice(5));
/** Raise a value of the config, as the user did during the run of the issue. @param {string} d */
const raise = (d) => appendFileSync(`${d}/${CFG}`, '\n# raised during the run\n');

const UTF8 = 'veri dosyası.txt';
/** A DONE run whose plan scope also names PATH, changed in the run. @param {string} p */
const scoped = (p) => DONE.replace('SC_BRANCH=1', `SC_BRANCH=1 SC_SCOPE_NAMED='${p}'`).replace('to_code_done orchestrated',
  "worker RED fail impl_test.txt 'test: lookup returns the stored value'; worker GREEN pass impl.txt 'impl: lookup returns the stored value'; "
  + `worker GREEN pass '${p}' '# changed on purpose'; A handoff LC IMPLEMENTED >/dev/null; pass_all; A handoff LC CODE_DONE >/dev/null`);
const upgrade = scoped(CFG).replace('scaffold orchestrated;', 'SC_SCOPE_EXTRA=AC-1 scaffold orchestrated yes;')
  .replace(`worker GREEN pass '${CFG}' '# changed on purpose'`,
    `wopen; ${TASKS_IN_TASKS}; rm -f other.txt; wev GREEN pass; wclose`);
// The shared run templates are built outside the measured time of each test
before(() => { for (const r of [DONE, scoped(UTF8)]) template(r); });

/** A DONE run with the git hooks installed. @param {string} [recipe] */
function done(recipe = DONE) {
  const d = project(recipe);
  hooks(d);
  return d;
}
/** The split of the changed paths and the lines that stage it, asked in this process. @param {string} d */
function stageIn(d) {
  const ctx = new Context({ env: cleanEnv(), cwd: d, stdout: { write: () => true }, stderr: { write: () => true }, scriptPath: `${d}/.agents/scripts/agent.sh` }, `${d}/.agents/scripts/agent.sh`);
  mkdirSync(`${d}/${REL}`, { recursive: true });
  const split = commitPaths(ctx, 'LC');
  const text = (/** @type {{ path: string }} */ x) => Buffer.from(x.path, 'latin1').toString('utf8');
  return { split: { rows: split.rows.map(text), left: split.left.map(text) }, lines: stageLines(ctx, 'LC', split) };
}
/** Run the printed `run:` lines as the lead does, word by word (no shell: the lines need none). @param {string} d @param {string} out */
function runLines(d, out) {
  let last = { status: /** @type {number | null} */ (0), text: '' };
  for (const l of out.split('\n').filter((x) => x.startsWith('run: ')).map((x) => x.slice(5))) {
    const [cmd, ...args] = l.split(' ');
    if (cmd === 'sh') { accepted(A(d, args.slice(1)), l); continue; }
    last = run(d, cmd, args);
    if (last.status !== 0) return last;
  }
  return last;
}

test('a config value raised during the run is named as a separate decision, stays out of the commit and in the working tree; push accepts the commit', () => {
  const gh = fakeGh();
  const d = done();
  raise(d);
  const plan = accepted(A(d, ['deliver-plan', 'LC'], { env: gh.env }), 'deliver-plan').out;
  assert.ok(!listed(plan).includes(CFG), 'the summary lists the config as part of the commit');
  assert.match(plan, /separate decisions \(NOT covered by "approve delivery"\):\n {2}control-plane change, NOT in this commit: {2}M \.agents\/config\.yaml\n/);
  const sum = read(d, `${REL}/SUMMARY.md`);
  approveDelivery(d);
  const step = accepted(S(d, gh.env, 'commit'), 'commit').out;
  assert.ok(!/^run: git add -A$/m.test(step), step);
  assert.match(step, /^left out of this commit .*: \.agents\/config\.yaml$/m);
  const c = runLines(d, step);
  assert.equal(c.status, 0, c.text);
  assert.deepEqual(inHead(d).sort(), listed(sum).sort());
  assert.match(g(d, 'status', '--porcelain'), /^.?M \.agents\/config\.yaml$/m, 'the user\'s change is gone from the working tree');
  accepted(S(d, gh.env, 'push'), 'push');
});

test('a left-out change that is staged (git add -A by hand) blocks the approved commit, and the printed lines take it out of the index', () => {
  const gh = fakeGh();
  const d = done();
  raise(d);
  accepted(A(d, ['deliver-plan', 'LC'], { env: gh.env }), 'deliver-plan');
  approveDelivery(d);
  accepted(S(d, gh.env, 'commit'), 'commit');
  const head = g(d, 'rev-parse', 'HEAD');
  gOk(d, 'add', '-A');
  const bad = run(d, 'git', ['commit', '-qF', `${REL}/COMMIT_MSG`]);
  assert.notEqual(bad.status, 0, 'a staged config change entered the approved commit');
  assert.match(bad.text, /leaves these control-plane changes out of the commit, but they are staged: \.agents\/config\.yaml/);
  assert.equal(g(d, 'rev-parse', 'HEAD'), head);
  const step = accepted(S(d, gh.env, 'commit'), 'the step again (its approval was not used)').out;
  assert.match(step, /^run: git restore --staged --pathspec-from-file=/m);
  const c = runLines(d, step);
  assert.equal(c.status, 0, c.text);
  assert.ok(!inHead(d).includes(CFG));
});

test('without the hook too: a commit with a path the summary does not list stops the chain at push', () => {
  const gh = fakeGh();
  const d = done();
  raise(d);
  accepted(A(d, ['deliver-plan', 'LC'], { env: gh.env }), 'deliver-plan');
  approveDelivery(d);
  accepted(S(d, gh.env, 'commit'), 'commit');
  gOk(d, 'add', '-A');
  gOk(d, '-c', 'core.hooksPath=/dev/null', 'commit', '-qF', `${REL}/COMMIT_MSG`);
  refused(S(d, gh.env, 'push'), 'a commit with the config', 'holds paths the approved summary does not list: .agents/config.yaml');
});

test('a control-plane file the plan scope names (an upgrade on purpose) is delivered; its change after the approval stops the commit', () => {
  const gh = fakeGh();
  const d = done(upgrade);
  const plan = accepted(A(d, ['deliver-plan', 'LC'], { env: gh.env }), 'deliver-plan').out;
  assert.ok(listed(plan).includes(CFG), plan);
  assert.ok(!plan.includes('NOT in this commit'), plan);
  approveDelivery(d);
  const before = read(d, CFG);
  raise(d);
  refused(S(d, gh.env, 'commit'), 'the scoped config changed after the approval', 'the content changed since the approved summary');
  wf(`${d}/${CFG}`, before);
  const c = runLines(d, accepted(S(d, gh.env, 'commit'), 'commit').out);
  assert.equal(c.status, 0, c.text);
  const changes = gOk(d, 'diff', '--no-renames', '--name-status', 'HEAD^', 'HEAD');
  assert.match(changes, /^M\t\.agents\/config\.yaml$/m);
  assert.match(changes, /^D\tother\.txt$/m);
  assert.match(changes, /^A\ttasks\/done\/LC\.md$/m);
  accepted(S(d, gh.env, 'push'), 'push');
});

test('the commands block (A200) is carried by the commit and named; another key beside it leaves the file out; a change after the approval stops the commit', () => {
  const gh = fakeGh();
  const d = done();
  const orig = read(d, CFG);
  const cmds = /^commands:/m.test(orig) ? orig.replace(/^commands:.*$/m, (l) => `${l}\n  # approved`) : `${orig}\ncommands:\n  lint: none\n`;
  wf(`${d}/${CFG}`, `${cmds}`);
  const plan = accepted(A(d, ['deliver-plan', 'LC'], { env: gh.env }), 'deliver-plan').out;
  assert.ok(listed(plan).includes(CFG), plan);
  assert.match(plan, /^ {2}control-plane change in this commit: \.agents\/config\.yaml \(sha256 [0-9a-f]{64}\): only its commands block differs/m);
  assert.match(plan, /separate decisions [^\n]+\n  commands approval, unchecked separately: \.agents\/config\.yaml/);
  assert.match(plan, /commands are not checked against a commands approval/);
  approveDelivery(d);
  wf(`${d}/${CFG}`, cmds.replace(/^commands:.*$/m, (l) => `${l}\n  # another command`));
  refused(S(d, gh.env, 'commit'), 'other commands than the approved ones', 'the control-plane change this commit carries is not the one');
  wf(`${d}/${CFG}`, `schema_note: raised\n${cmds}`);
  refused(S(d, gh.env, 'commit'), 'another key after the approval', 'the changed paths are not the ones the approved summary lists: .agents/config.yaml');
  const again = accepted(A(d, ['deliver-plan', 'LC'], { env: gh.env }), 'a new plan').out;
  assert.ok(!listed(again).includes(CFG) && again.includes('NOT in this commit:  M .agents/config.yaml'), again);
});

test('renames, deletions, spaces, glob characters and non-ASCII names, staged or not, are staged exactly; a prestaged deletion needs no pathspec', () => {
  const names = ['dir a/old name.txt', 'gone.txt', 'gone staged.txt', 'şema ü.txt', 'new name.txt', 'plain[1].txt'];
  const d = done();
  // the gates of the fixture would refuse these paths (outside its scope), so the split and its lines are asked directly, in the run's own tree
  gOk(d, 'config', 'core.hooksPath', '/dev/null');
  mkdirSync(`${d}/dir a`, { recursive: true });
  for (const n of names.slice(0, 3)) wf(`${d}/${n}`, `${n}\n`);
  wf(`${d}/plain1.txt`, 'a decoy the glob plain[1].txt would match\n');
  gOk(d, 'add', '--', 'dir a/old name.txt', 'gone.txt', 'gone staged.txt', 'plain1.txt'); gOk(d, 'commit', '-qm', 'base');
  renameSync(`${d}/dir a/old name.txt`, `${d}/new name.txt`);
  rmSync(`${d}/gone.txt`); gOk(d, 'rm', '-q', '--', 'gone staged.txt');
  wf(`${d}/şema ü.txt`, 'x\n'); wf(`${d}/plain[1].txt`, 'x\n');
  raise(d); gOk(d, 'add', CFG);
  const { split, lines } = stageIn(d);
  assert.deepEqual(split.left, [CFG]);
  for (const n of names) assert.ok(split.rows.includes(n), `${n} is not in ${split.rows.join(', ')}`);
  appendFileSync(`${d}/plain1.txt`, 'changed after the list was written\n');
  const r = runLines(d, lines);
  assert.equal(r.status, 0, r.text);
  const staged = gOk(d, '-c', 'core.quotePath=false', 'diff', '--cached', '--no-renames', '--name-only').split('\n');
  assert.deepEqual(staged.sort(), [...split.rows].sort());
  assert.ok(!staged.includes('plain1.txt'), 'a name was read as a glob');
});

test('a scoped path with a space and non-ASCII letters goes through the whole chain', () => {
  const gh = fakeGh();
  const name = UTF8;
  const d = done(scoped(UTF8));
  const plan = accepted(A(d, ['deliver-plan', 'LC'], { env: gh.env }), 'deliver-plan').out;
  assert.ok(listed(plan).includes(name), plan);
  approveDelivery(d);
  const c = runLines(d, accepted(S(d, gh.env, 'commit'), 'commit').out);
  assert.equal(c.status, 0, c.text);
  assert.ok(inHead(d).includes(name), inHead(d).join(', '));
  accepted(S(d, gh.env, 'push'), 'push');
});

test('a carried config changed after the printed commit step is refused by the hook and at push', () => {
  const gh = fakeGh();
  const d = done();
  const config = read(d, CFG).replace(/^commands:.*$/m, '$&\n  # planned commands');
  assert.notEqual(config, read(d, CFG));
  gOk(d, 'config', 'core.autocrlf', 'true');
  wf(`${d}/${CFG}`, config.replace(/\r?\n/g, '\r\n'));
  accepted(A(d, ['deliver-plan', 'LC'], { env: gh.env }), 'deliver-plan');
  approveDelivery(d);
  const step = accepted(S(d, gh.env, 'commit'), 'commit').out;
  wf(`${d}/${CFG}`, config.replace('# planned commands', '# different commands'));
  const bad = runLines(d, step);
  assert.notEqual(bad.status, 0, bad.text);
  assert.match(bad.text, /staged control-plane config does not match/);
  assert.match(bad.text, /git restore --staged -- \.agents\/config\.yaml, then restore the approved commands in \.agents\/config\.yaml and run agent\.sh deliver-step LC commit again/);
  mkdirSync(`${d}/.git/empty-hooks`);
  gOk(d, '-c', `core.hooksPath=${d}/.git/empty-hooks`, 'commit', '-qF', `${REL}/COMMIT_MSG`);
  refused(S(d, gh.env, 'push'), 'commit bypassed the hook', 'committed control-plane config does not match');
});

test('a carried CRLF config matches the normalized index and committed blob', () => {
  const gh = fakeGh();
  const d = done();
  gOk(d, 'config', 'core.autocrlf', 'true');
  const config = read(d, CFG).replace(/^commands:.*$/m, '$&\n  # carried commands').replace(/\r?\n/g, '\r\n');
  wf(`${d}/${CFG}`, config);
  accepted(A(d, ['deliver-plan', 'LC'], { env: gh.env }), 'deliver-plan');
  approveDelivery(d);
  const committed = runLines(d, accepted(S(d, gh.env, 'commit'), 'commit').out);
  assert.equal(committed.status, 0, committed.text);
  accepted(S(d, gh.env, 'push'), 'push');
});

for (const mode of ['missing', 'regenerated']) {
  test(`a ${mode} summary cannot authorize a commit by fingerprint alone`, () => {
    const gh = fakeGh();
    const d = done();
    raise(d);
    accepted(A(d, ['deliver-plan', 'LC'], { env: gh.env }), 'deliver-plan');
    approveDelivery(d);
    accepted(S(d, gh.env, 'commit'), 'commit');
    if (mode === 'missing') rmSync(`${d}/${REL}/SUMMARY.md`);
    else accepted(A(d, ['deliver-plan', 'LC'], { env: gh.env }), 'regenerate summary');
    gOk(d, 'add', '-A');
    const bad = run(d, 'git', ['commit', '-qF', `${REL}/COMMIT_MSG`]);
    assert.notEqual(bad.status, 0, bad.text);
    assert.match(bad.text, /approved delivery summary is missing or changed/);
  });
}

test('a symlink replacing a directory stages the tracked deletion before the link', (t) => {
  const d = done();
  mkdirSync(`${d}/.git/empty-hooks`);
  gOk(d, 'config', 'core.hooksPath', `${d}/.git/empty-hooks`);
  gOk(d, 'config', 'core.symlinks', 'true');
  mkdirSync(`${d}/old`);
  mkdirSync(`${d}/target`);
  wf(`${d}/old/file.txt`, 'tracked\n');
  gOk(d, 'add', 'old/file.txt');
  gOk(d, 'commit', '-qm', 'track the directory');
  rmSync(`${d}/old/file.txt`);
  rmSync(`${d}/old`, { recursive: true });
  try { symlinkSync('target', `${d}/old`, 'dir'); } catch (err) {
    if (!['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(err.code)) throw err;
    t.skip('directory symlinks are unavailable');
    return;
  }
  const result = runLines(d, stageIn(d).lines);
  assert.equal(result.status, 0, result.text);
  assert.match(gOk(d, 'diff', '--cached', '--no-renames', '--name-status'), /^A\told\nD\told\/file\.txt$/m);
});

test('a tracked file in an ignored directory stages without taking its untracked neighbor', () => {
  const d = done();
  mkdirSync(`${d}/.git/empty-hooks`);
  gOk(d, 'config', 'core.hooksPath', `${d}/.git/empty-hooks`);
  mkdirSync(`${d}/ignored`);
  wf(`${d}/ignored/tracked.txt`, 'tracked\n');
  gOk(d, 'add', 'ignored/tracked.txt');
  gOk(d, 'commit', '-qm', 'track the file');
  appendFileSync(`${d}/.git/info/exclude`, '\n/ignored/\n');
  appendFileSync(`${d}/ignored/tracked.txt`, 'changed\n');
  wf(`${d}/ignored/untracked.txt`, 'untracked\n');
  const result = runLines(d, stageIn(d).lines);
  assert.equal(result.status, 0, result.text);
  assert.match(gOk(d, 'diff', '--cached', '--name-only'), /^ignored\/tracked\.txt$/m);
  assert.doesNotMatch(gOk(d, 'diff', '--cached', '--name-only'), /untracked/);
});

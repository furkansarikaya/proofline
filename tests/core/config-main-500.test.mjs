// @ts-check
// A468 (issue 500): in a run worktree (<main>/.agents/local/worktrees/<name>) the WHOLE project config is the confirmed main tree's `.agents/config.yaml` (paths.configPath,
// Context.configFile), never the worktree's own tracked copy, which its task can rewrite. A security boundary: every layout is a real `git worktree` of an installed project
// (tests/lib/harness.mjs newRepo), the worktree's copy is changed the way a role with shell access could, the main tree's is not, and the control plane's own readers (and the
// real PreToolUse handler of the hook) are asked with the worktree as the root. Before A468 each of them took the worktree's value.
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, before, describe, test } from 'node:test';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { ProoflineError } from '../../control-plane/agents/scripts/core/errors.mjs';
import { configPath } from '../../control-plane/agents/scripts/core/paths.mjs';
import { builtinScan } from '../../control-plane/agents/scripts/core/secretscan.mjs';
import { prePush } from '../../control-plane/agents/scripts/core/githooks.mjs';
import { approvalPhrases } from '../../control-plane/agents/scripts/core/approvals.mjs';
import { changedInfo, pipelineValue, riskConfigHash, runAutonomy } from '../../control-plane/agents/scripts/core/signals.mjs';
import { budgetTable } from '../../control-plane/agents/scripts/core/testmeasure.mjs';
import { main as proofline } from '../../control-plane/agents/scripts/core/proflinecli.mjs';
import { doctorCommand } from '../../control-plane/agents/scripts/core/doctor.mjs';
import { configCli, setInText } from '../../control-plane/agents/scripts/core/configcmd.mjs';
import { refuseInRunWorktree, worktreeConfigDiff, worktreeConfigNote } from '../../control-plane/agents/scripts/core/configmain.mjs';
import { KNOWN_KEYS, knownKey } from '../../control-plane/agents/scripts/core/configkeys.mjs';
import { run as coreRun } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { hashFile } from '../../control-plane/agents/scripts/core/fingerprint.mjs';
import { cleanEnv, commitAll, git, newRepo, repo } from '../lib/harness.mjs';
import { tempDir } from '../lib/tempdir.mjs';
import { posix } from '../lib/winpath.mjs';
import { pre } from '../hook/case-kit.mjs';

let main = ''; let wt = '';
/** The real path the product works with: on Windows `realpathSync.native` expands a short 8.3 name (`RUNNER~1`) to the folder's own, as core/pathin.mjs realpathPosix and the hook do;
 * the JS `realpathSync` keeps it, and an expected path built from it would be the other spelling of the same folder. @param {string} p */
const real = (p) => realpathSync.native(p);
const CFG = path.join('.agents', 'config.yaml');
const env = () => /** @type {NodeJS.ProcessEnv} */ (cleanEnv({}));
/** A context of a command whose root is ROOT (a fresh one per question: the config is read once per command). @param {string} root */
const ctxAt = (root) => {
  const io = { env: env(), cwd: root, stdout: { write() {} }, stderr: { write() {} }, scriptPath: path.join(root, '.agents/scripts/agent.sh') };
  const c = new Context(io, io.scriptPath); c.runner = coreRun; return c;
};
/** Write TEXT to F: a file git created is removed first (Windows, A457). @param {string} f @param {string} text */
const rewrite = (f, text) => { rmSync(f, { force: true }); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
/** TEXT with KEY set to VALUE (the editor of `proofline config`). @param {string} text @param {string} key @param {string} value */
const withKey = (text, key, value) => { const r = setInText(text.replace(/\r\n/g, '\n'), key, value); assert.equal(r.why, '', `${key}: ${r.why}`); return r.text; };
/** Run FN with the worktree's config changed by EDITS (key -> value), then put the tracked copy back. @param {Record<string, string>} edits @param {() => unknown} fn */
async function withWorktreeConfig(edits, fn) {
  const keep = readFileSync(path.join(wt, CFG), 'utf8');
  let t = keep; for (const [k, v] of Object.entries(edits)) t = withKey(t, k, v);
  rewrite(path.join(wt, CFG), t);
  try { return await fn(); } finally { rewrite(path.join(wt, CFG), keep); }
}
/** The main tree's config file as the resolver names it. */
const mainCfg = () => `${main.split(path.sep).join('/')}/.agents/config.yaml`;
const TOKEN = `ghp_${'a1B2c3D4e5F6g7H8i9J0'.repeat(2)}`;

before(() => {
  main = real(newRepo());
  let t = readFileSync(path.join(main, CFG), 'utf8');
  t = withKey(t, 'commands.test', 'node --test tests');   // a configured test command the worktree then changes
  rewrite(path.join(main, CFG), t);
  commitAll(main, 'base');
  wt = path.join(main, '.agents', 'local', 'worktrees', 'T-1');
  git(main, ['worktree', 'add', '-q', '-b', 'run/T-1', wt]);
});
after(() => {
  // nothing of this file leaves the runner's working directory in the project (Windows cannot remove a folder that is a process's working directory)
  assert.ok(!path.resolve(process.cwd()).startsWith(main), `the working directory was left in the project: ${process.cwd()}`);
  if (main) rmSync(main, { recursive: true, force: true });
});

describe('AC-1: a value changed only in the worktree\'s config does not decide a gate, a limit or a guard of its run; the main tree\'s does', () => {
  test('Core invariant 2: commands.secret_scan: true in the worktree does not switch the secret scan off: a real secret in the worktree is still found', async () => {
    rewrite(path.join(wt, 'leak.txt'), `token = "${TOKEN}"\n`);
    try {
      await withWorktreeConfig({ 'commands.secret_scan': 'true' }, () => {
        const r = builtinScan(ctxAt(wt), wt, ['leak.txt']);
        assert.equal(r.status, 1, `the worktree's scanner \`true\` decided: ${r.stdout}${r.stderr}`);
      });
    } finally { rmSync(path.join(wt, 'leak.txt'), { force: true }); }
  });
  test('git.push_requires_approval: false in the worktree does not skip the push approval of its pre-push hook', async () => {
    const head = git(wt, ['rev-parse', 'HEAD']);
    await withWorktreeConfig({ 'git.push_requires_approval': 'false' }, () => {
      const c = ctxAt(wt);
      const code = prePush(c, `refs/heads/run/T-1 ${head} refs/heads/run/T-1 ${'0'.repeat(40)}\n`);
      const err = c.chunks.filter(([k]) => k === 'err').map(([, b]) => b.toString('latin1')).join('');
      assert.equal(code, 1, 'the push passed without an approval');
      assert.match(err, /git\.push_requires_approval: no user push approval/);
    });
  });
  test('approval.phrases, autonomy.<class>, pipelines.<class>.max_scope_paths, test_budgets.unit, tasks.dir and commands.test are the main tree\'s', async () => {
    const run = path.join(wt, '.agents', 'runs', 'T-9');
    rewrite(path.join(run, 'RUN.yaml'), 'pipeline:\n  classification: CRITICAL\n');
    try {
      const edits = { 'approval.phrases': 'k', 'autonomy.CRITICAL': 'autonomous', 'pipelines.STANDARD.max_scope_paths': '999', 'test_budgets.unit.test_ms': '600000', 'tasks.dir': 'src', 'commands.test': 'true' };
      const read = (/** @type {string} */ root) => {
        const c = ctxAt(root);
        return { phrases: approvalPhrases(c).split(',')[0], autonomy: runAutonomy(c, path.join(root, '.agents', 'runs', 'T-9')), max: pipelineValue(c, 'STANDARD', 'max_scope_paths'),
          unit: budgetTable(c.config(), new Map()).unit.test, tasks: c.config().get('tasks.dir', '.agents/tasks'), test: c.config().cmds('commands.test').join('|') };
      };
      const want = { phrases: 'approve', autonomy: 'supervised', max: '15', unit: 2000, tasks: '.agents/tasks', test: 'node --test tests' };
      assert.deepEqual(read(wt), want, 'before the edit');
      await withWorktreeConfig(edits, () => { assert.deepEqual(read(wt), want, 'a worktree value decided'); });
    } finally { rmSync(run, { recursive: true, force: true }); }
  });
  test('a database guard list emptied in the worktree does not let the real PreToolUse handler of a session in that worktree run a migration', async () => {
    const cmd = 'npx prisma migrate deploy';
    const before = await pre('Bash', { command: cmd }, {}, {}, wt);
    assert.match(String(before), /migration, seed or schema command/, 'the baseline: the guard refuses it');
    await withWorktreeConfig({ 'database.migrate_commands': 'nothing-matches-this', 'database.clients': 'none-here' }, async () => {
      assert.match(String(await pre('Bash', { command: cmd }, {}, {}, wt)), /migration, seed or schema command/, 'the worktree\'s guard list decided');
    });
  });
  test('the skill scripts the control plane starts read the config it names: validate-plan with --config counts the main tree\'s max_scope_paths, not the worktree\'s', async () => {
    const dir = path.join(wt, '.agents', 'runs', 'T-8');
    const paths = Array.from({ length: 16 }, (_, i) => `src/m${i}.mjs`);
    rewrite(path.join(dir, 'PLAN.md'), `---\nscope:\n${paths.map((p) => `  - path: ${p}\n    criteria: [AC-1]\n`).join('')}---\n\n# Plan\n`);
    rewrite(path.join(dir, 'TASK.md'), '# T\n\n## Acceptance criteria\n\n- AC-1: x\n');
    try {
      await withWorktreeConfig({ 'pipelines.STANDARD.max_scope_paths': '999' }, () => {
        const script = path.join(repo, 'skills', 'plan-contract', 'scripts', 'validate-plan.mjs');
        const r = spawnSync(process.execPath, [script, path.join(dir, 'PLAN.md'), path.join(dir, 'TASK.md'), '--class', 'STANDARD', '--repo', wt, '--config', ctxAt(wt).configFile], { encoding: 'utf8' });
        assert.match(r.stdout, /16 code paths .* exceed the STANDARD limit of 15/, r.stdout + r.stderr);
      });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('the resolver and what the user sees', () => {
  test('Context.configFile and paths.configPath name the main tree\'s file in a run worktree, the root\'s own anywhere else', () => {
    const want = path.join(main, CFG).split(path.sep).join('/');
    assert.equal(ctxAt(wt).configFile.split(path.sep).join('/'), want);
    assert.equal(configPath(wt, env()).split(path.sep).join('/'), want);
    assert.equal(ctxAt(main).configFile.split(path.sep).join('/'), want);
  });
  test('a worktree whose main tree cannot be confirmed stops at its first config read (UNCONFIRMED_MAIN), nothing of the worktree is read', () => {
    const fake = path.join(main, 'x', '.agents', 'local', 'worktrees', 'T-2');
    mkdirSync(path.join(fake, '.agents', 'scripts'), { recursive: true });
    try { assert.throws(() => ctxAt(fake).config(), (e) => e instanceof ProoflineError && e.code === 'UNCONFIRMED_MAIN'); } finally { rmSync(path.join(main, 'x'), { recursive: true, force: true }); }
  });
  test('next and status print ONE note naming the differing keys (never a value) when the worktree\'s copy differs, nothing when it equals the main tree\'s', async () => {
    assert.deepEqual(worktreeConfigDiff(ctxAt(wt)), []);
    assert.equal(worktreeConfigNote(ctxAt(wt)), '');
    await withWorktreeConfig({ 'review.max_fix_rounds': '9', 'commands.secret_scan': 'a-secret-value' }, () => {
      assert.deepEqual(worktreeConfigDiff(ctxAt(wt)), ['commands.secret_scan', 'review.max_fix_rounds']);
      const note = worktreeConfigNote(ctxAt(wt));
      assert.equal(note, `note=CONFIG (A468): this run uses the main tree's config (${mainCfg()}); the worktree's copy differs in commands.secret_scan, review.max_fix_rounds; a change to the worktree's copy takes effect after its merge\n`);
      assert.doesNotMatch(note, /a-secret-value/);
      /** @type {Buffer[]} */ const out = [];
      const io = { env: env(), cwd: wt, stdout: { write: (/** @type {Buffer} */ b) => { out.push(b); } }, stderr: { write() {} }, scriptPath: path.join(wt, '.agents/scripts/agent.sh') };
      assert.equal(coreRun(['status'], io), 0);
      assert.equal(Buffer.concat(out).toString('latin1').split(/\r?\n/).filter((l) => l.startsWith('note=CONFIG (A468)')).length, 1);
    });
    assert.deepEqual(worktreeConfigDiff(ctxAt(main)), [], 'the main tree has no worktree copy to compare');
  });
  test('proofline config <key> <value>, init and upgrade started inside a run worktree are refused and name the main tree; in the main tree they act', () => {
    assert.throws(() => configCli(ctxAt(wt), ['review.max_fix_rounds', '4'], { tty: true }), (e) => e instanceof ProoflineError && e.code === 'CONFIG_IN_WORKTREE' && e.message.includes(main));
    for (const w of ['proofline init', 'proofline upgrade']) assert.throws(() => refuseInRunWorktree(wt, env(), w), (e) => e instanceof ProoflineError && e.code === 'CONFIG_IN_WORKTREE' && e.message.includes(`run ${w} in the main tree`));
    assert.doesNotThrow(() => refuseInRunWorktree(main, env(), 'proofline upgrade'));
    const keep = readFileSync(path.join(main, CFG), 'utf8');
    const c = ctxAt(main); c.env.PL_HOME = repo; delete c.env.PROOFLINE_NO_TTY;   // the shipped config names the keys; the user at a terminal
    try { assert.equal(configCli(c, ['review.max_fix_rounds', '4'], { tty: true }), 0, c.chunks.map(([, b]) => b.toString('latin1')).join('')); assert.match(readFileSync(path.join(main, CFG), 'utf8'), /max_fix_rounds: 4/); } finally { rewrite(path.join(main, CFG), keep); }
  });
});

describe('A468 review round 1', () => {
  /** `proofline ARGS` in the worktree (bin/proofline's own code, in process): [status, output]. @param {string[]} args */
  const cli = (args) => {
    /** @type {Buffer[]} */ const out = [];
    const sink = { write: (/** @type {Buffer} */ b) => { out.push(Buffer.from(b)); return true; } };
    // bin/proofline runs `doctor` (and the other in-root commands) with process.chdir into the project (core/proflinecli.mjs core()): harmless in its own short process,
    // but here it is the test runner's process, and a working directory left in the worktree keeps that folder busy on Windows (EBUSY when the project is removed)
    const here = process.cwd();
    let code;
    try { code = proofline(args, { cwd: wt, env: { ...env(), PL_HOME: repo, HOME: path.join(main, 'home') }, stdout: sink, stderr: sink, interactive: false, tty: false, plHome: repo }); } finally { process.chdir(here); }
    return /** @type {[number, string]} */ ([code, Buffer.concat(out).toString('latin1')]);
  };
  test('AC-6: a tool call of the hook in a run worktree starts no `git worktree list` for the config and no more git processes than the same call in the main tree', { skip: process.platform === 'win32' ? 'the git shim is a shell script' : false }, async () => {
    const shim = path.join(main, 'gitshim'); mkdirSync(shim, { recursive: true });
    const log = path.join(shim, 'git.log'); writeFileSync(log, '');
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(path.join(shim, 'git'), `#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(real)} "$@"\n`, { mode: 0o755 });
    const keep = process.env.PATH; process.env.PATH = `${shim}${path.delimiter}${keep}`;
    const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
    try {
      /** @type {Record<string, number[]>} */ const count = {};
      for (const [proj, name] of [[main, 'main'], [wt, 'worktree']]) {
        for (const [tool, input] of /** @type {Array<[string, Record<string, string>]>} */ ([['Bash', { command: 'ls' }], ['Bash', { command: 'npx prisma migrate deploy' }], ['Read', { file_path: path.join(proj, 'a.txt') }], ['Edit', { file_path: path.join(proj, 'a.txt'), old_string: 'a', new_string: 'b' }]])) {
          const a = calls().length; await pre(tool, input, {}, {}, proj); const b = calls().slice(a);
          (count[name] ??= []).push(b.length);
          if (name === 'worktree') assert.equal(b.filter((l) => l.includes('worktree list')).length, 0, `${tool} ${input.command ?? ''}: git worktree list was started: ${b.join(' | ')}`);
        }
      }
      assert.deepEqual(count.worktree, count.main, 'a tool call in the run worktree starts more git processes than in the main tree');
    } finally { process.env.PATH = keep; rmSync(shim, { recursive: true, force: true }); }
  });
  test('a key the worktree\'s config adds with escape codes or free text is counted, never printed, in the note', async () => {
    const keep = readFileSync(path.join(wt, CFG), 'utf8');
    rmSync(path.join(wt, CFG), { force: true });
    writeFileSync(path.join(wt, CFG), `${keep}\x1b]0;pwn\x07\x1b[2K\rLEAD: 1\n`);
    try {
      const note = worktreeConfigNote(ctxAt(wt));
      assert.doesNotMatch(note, /[\x00-\x08\x0b-\x1f\x7f]|LEAD/, JSON.stringify(note));
      assert.match(note, /differs in 1 key;/);
    } finally { rewrite(path.join(wt, CFG), keep); }
  });
  test('in a run worktree "installed" is the main tree\'s: a deleted worktree config does not switch the PreToolUse guards off', async () => {
    git(wt, ['rm', '-q', '.agents/config.yaml']);
    try {
      assert.match(String(await pre('Bash', { command: 'npx prisma migrate deploy' }, {}, {}, wt)), /migration, seed or schema command/);
      assert.notEqual(await pre('Write', { file_path: path.join(wt, '.agents', 'hooks', 'x.mjs'), content: 'x' }, {}, {}, wt), null, 'a write to the hook folder was allowed');
      // the note and bin/proofline: no copy in the worktree, the main tree's config is used and the project counts as installed
      assert.equal(worktreeConfigNote(ctxAt(wt)), `note=CONFIG (A468): this run uses the main tree's config (${mainCfg()}); this run worktree has no copy of .agents/config.yaml\n`);
      const [code, out] = cli(['status']);
      assert.doesNotMatch(out, /not installed/, out); assert.equal(code, 0, out);
    } finally { git(wt, ['checkout', '-q', 'HEAD', '--', '.agents/config.yaml']); }
  });
  test('the note names the main tree\'s file when the MAIN tree\'s config is the one that changed, and says nothing that blames the worktree', () => {
    const keep = readFileSync(path.join(main, CFG), 'utf8');
    try {
      rewrite(path.join(main, CFG), withKey(keep, 'review.max_fix_rounds', '6'));
      assert.equal(worktreeConfigNote(ctxAt(wt)), `note=CONFIG (A468): this run uses the main tree's config (${mainCfg()}); the worktree's copy differs in review.max_fix_rounds; a change to the worktree's copy takes effect after its merge\n`);
    } finally { rewrite(path.join(main, CFG), keep); }
  });
  test('proofline doctor in a run worktree whose copy differs prints the WARN; doctor --apply-commands and --apply-scale are refused there before anything is consumed', async () => {
    await withWorktreeConfig({ 'review.max_fix_rounds': '9' }, () => {
      const [, out] = cli(['doctor']);
      assert.match(out, /^WARN config: this run uses the main tree's config \(.*\); the worktree's copy differs in review\.max_fix_rounds; a change to the worktree's copy takes effect after its merge$/m, out);
    });
    for (const a of ['--apply-commands', '--apply-scale']) assert.throws(() => doctorCommand(ctxAt(wt), [a]), (e) => e instanceof ProoflineError && e.code === 'CONFIG_IN_WORKTREE' && e.message.includes(`doctor ${a}`), a);
  });
});

describe('A468 review round 2: "installed" in a worktree-shaped hook root (decisions through the real PreToolUse handler)', () => {
  const MIG = 'npx prisma migrate deploy';
  /** The decisions for `ls`, the migrate command and a Write into the hook folder of PROJ: null = allowed. @param {string} proj */
  const three = async (proj) => [await pre('Bash', { command: 'ls' }, {}, {}, proj), await pre('Bash', { command: MIG }, {}, {}, proj),
    await pre('Write', { file_path: path.join(proj, '.agents', 'hooks', 'x.mjs'), content: 'x' }, {}, {}, proj)].map((r) => (r === null ? null : String(r)));
  /** The stop of a main tree without its proofline files, in full (no worktree repair or removal is offered: neither restores them). */
  /** The main tree in the form the hook prints it (forward slashes: lib/winpath posix). */
  const missing = () => `proofline: the proofline files of the main tree are missing (${posix(main)}/.agents/config.yaml or ${posix(main)}/.agents/scripts/agent.sh), so proofline fails closed in this run worktree. Restore them in ${posix(main)} from a terminal or a session started in the main tree (for example git -C ${posix(main)} checkout -- .agents/config.yaml), or work from the main tree (tell the user; a model command in this worktree cannot fix it)`;
  test('(i) both trees hold the files: the guards run on the main tree\'s config; (ii) the worktree\'s copy removed: the same', async () => {
    const [ls, mig, w] = await three(wt);
    assert.equal(ls, null); assert.match(String(mig), /migration, seed or schema command/); assert.notEqual(w, null);
    git(wt, ['rm', '-q', '.agents/config.yaml']);
    try { const [ls2, mig2, w2] = await three(wt); assert.equal(ls2, null); assert.match(String(mig2), /migration, seed or schema command/); assert.notEqual(w2, null); } finally { git(wt, ['checkout', '-q', 'HEAD', '--', '.agents/config.yaml']); }
  });
  test('(iii) the MAIN tree\'s config removed while the worktree keeps its copy: every call is denied with the reason, nothing is decided with the worktree\'s copy', async () => {
    const f = path.join(main, CFG); const keep = readFileSync(f);
    rmSync(f);
    try { for (const r of await three(wt)) { assert.ok(String(r).startsWith(missing()), String(r)); assert.doesNotMatch(String(r), /worktree repair|worktree-remove/); } } finally { writeFileSync(f, keep); }
  });
  /** A role-built parent folder F with the project's worktree at F/.agents/local/worktrees/t (the worktree holds the proofline files); FILL prepares F. @param {(f: string, m: string) => void} fill */
  const parentF = async (fill) => {
    const m = real(newRepo()); commitAll(m, 'base');
    const F = real(tempDir('a468-parent-'));
    const t = path.join(F, '.agents', 'local', 'worktrees', 't');
    mkdirSync(path.dirname(t), { recursive: true });
    git(m, ['worktree', 'add', '-q', '-b', 'run/t', t]);
    for (const x of ['scripts']) if (!readdirSync(path.join(t, '.agents')).includes(x)) cpSync(path.join(m, '.agents', x), path.join(t, '.agents', x), { recursive: true });
    fill(F, m);
    try { return await three(t); } finally { rmSync(m, { recursive: true, force: true }); }
  };
  test('(iv) a role-built empty parent folder around a clone: every call is denied (the A454 stop), as before A468', async () => {
    for (const r of await parentF(() => {})) assert.match(String(r), /could not be confirmed|fails closed/);
  });
  test('(v) a parent folder that holds its own core and a relaxed config: that core is the role\'s own code and the hook runs it (A454: the main tree comes from the path), so its config decides; the hook-folder write is still denied (limits row A454.1, A468.1)', async () => {
    const [ls, mig, w] = await parentF((F, m) => {
      cpSync(path.join(m, '.agents', 'scripts'), path.join(F, '.agents', 'scripts'), { recursive: true });
      writeFileSync(path.join(F, CFG), withKey(readFileSync(path.join(m, CFG), 'latin1'), 'database.migrate_commands', 'nothing-here'));
    });
    assert.equal(ls, null); assert.equal(mig, null); assert.notEqual(w, null);
  });
  test('(vi) neither side holds the proofline files (a project that does not use proofline under a path of that shape): the hook stays out of the way', async () => {
    const base = real(tempDir('a468-plainshape-'));
    const p = path.join(base, '.agents', 'local', 'worktrees', 'proj');
    mkdirSync(p, { recursive: true }); git(p, ['init', '-q']); writeFileSync(path.join(p, 'a.txt'), 'a');
    try { assert.deepEqual(await three(p), [null, null, null]); } finally { rmSync(base, { recursive: true, force: true }); }
  });
});

describe('AC-3, AC-5: honest layouts', () => {
  test('the main tree reads its own file: the same edit there changes the value', () => {
    const keep = readFileSync(path.join(main, CFG), 'utf8');
    try { rewrite(path.join(main, CFG), withKey(keep, 'pipelines.STANDARD.max_scope_paths', '20')); assert.equal(pipelineValue(ctxAt(main), 'STANDARD', 'max_scope_paths'), '20'); } finally { rewrite(path.join(main, CFG), keep); }
  });
  test('a project without git and a folder that only looks like a run worktree outside one read their own file, with no process', () => {
    const plain = path.join(main, 'plain');
    mkdirSync(path.join(plain, '.agents'), { recursive: true });
    try { assert.equal(configPath(plain, env()), `${plain}/.agents/config.yaml`); } finally { rmSync(plain, { recursive: true, force: true }); }
  });
  test('a run frozen before A468 keeps a valid freeze record when its worktree config equals the main tree\'s; one whose bound risk block came from a changed worktree copy stops at verify-freeze with the reason and the way on', async () => {
    const id = 'T-7';
    const run = path.join(wt, '.agents', 'runs', id);
    /** RUN.yaml of a run frozen on RISK (its risk_sha256). @param {string} risk */
    const frozen = (risk) => `execution:\n  mode: deterministic\nfreeze:\n  task_sha256: "${hashFile(path.join(run, 'TASK.md'))}"\n  evidence_sha256: "${hashFile(path.join(run, 'EVIDENCE.md'))}"\n  plan_sha256: "${hashFile(path.join(run, 'PLAN.md'))}"\n  qa_plan_sha256: "not_required"\n  policy_sha256: "${hashFile(path.join(wt, '.agents', 'modes', 'deterministic.yaml'))}"\n  risk_sha256: "${risk}"\n`;
    for (const f of ['TASK.md', 'PLAN.md', 'EVIDENCE.md']) rewrite(path.join(run, f), `# ${f}\n`);
    /** verify-freeze in the worktree: [status, stderr]. */
    const verify = () => { /** @type {Buffer[]} */ const err = []; const io = { env: env(), cwd: wt, stdout: { write() {} }, stderr: { write: (/** @type {Buffer} */ b) => { err.push(b); } }, scriptPath: path.join(wt, '.agents/scripts/agent.sh') }; return [coreRun(['verify-freeze', id], io), Buffer.concat(err).toString('latin1')]; };
    try {
      // the freeze of the older core hashed the worktree's own copy: equal to the main tree's in the honest case
      const own = ctxAt(wt); own.configFile = path.join(wt, CFG);
      rewrite(path.join(run, 'RUN.yaml'), frozen(riskConfigHash(own)));
      assert.deepEqual(verify(), [0, ''], 'an honest older run no longer passes verify-freeze');
      await withWorktreeConfig({ 'performance.regression_pct': '99' }, () => {
        const old = ctxAt(wt); old.configFile = path.join(wt, CFG);
        rewrite(path.join(run, 'RUN.yaml'), frozen(riskConfigHash(old)));
        const [code, err] = verify();
        assert.equal(code, 1);
        assert.ok(err.startsWith(`freeze mismatch: risk (this run reads the main tree's config ${mainCfg()} (A468), and its risk:, performance:, security: or contract: block is not the one bound at the freeze: it changed since`), err);
        assert.match(err, /; the worktree's copy differs in performance\.regression_pct; restore the block, or record an amendment and refreeze to bind it\)/);
      });
    } finally { rmSync(run, { recursive: true, force: true }); }
  });
  test('a task that changes the config in its scope has the edit in its task diff, and its run still reads the main tree\'s values', async () => {
    const run = path.join(wt, '.agents', 'runs', 'T-1');
    rewrite(path.join(run, 'RUN.yaml'), `repository:\n  base_sha: ${git(wt, ['rev-parse', 'HEAD'])}\nhandoff:\n  state: IMPLEMENTING\n`);
    rewrite(path.join(run, 'PLAN.md'), '---\nscope:\n  - path: .agents/config.yaml\n    criteria: [AC-1]\n---\n\n# Plan\n');
    try {
      await withWorktreeConfig({ 'review.max_fix_rounds': '7' }, () => {
        const c = ctxAt(wt);
        assert.ok(changedInfo(c, run).paths.includes('.agents/config.yaml'), 'the in-scope config edit is not in the task diff');
        assert.notEqual(c.config().get('review.max_fix_rounds', ''), '7');
      });
    } finally { rmSync(run, { recursive: true, force: true }); }
  });
});

describe('AC-2: every config reader goes through the resolver; every key the core reads is known and named in the table of A468', () => {
  const SCRIPTS = path.join(repo, 'control-plane', 'agents', 'scripts');
  const HOOK = path.join(repo, 'adapters', 'claude', 'hooks');
  /** Every .mjs file under DIR. @param {string} dir @returns {string[]} */
  const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.mjs') ? [path.join(dir, e.name)] : []));
  const rel = (/** @type {string} */ f) => path.relative(repo, f).split(path.sep).join('/');
  /** The code lines of the core and the hook, comments left out: [file, line]. */
  const code = () => [...files(SCRIPTS), ...files(HOOK)].flatMap((f) => readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => /** @type {[string, string]} */ ([rel(f), l])));
  /** A file that builds the path of a project's `.agents/config.yaml` itself, and why it may. */
  const ALLOWED = {
    'control-plane/agents/scripts/core/paths.mjs': 'the resolver (configPath)',
    'control-plane/agents/scripts/core/context.mjs': 'Context.configFile: the resolver for the command\'s root',
    'control-plane/agents/scripts/core/configmain.mjs': 'reads the worktree\'s copy only to name the keys that differ from the main tree\'s (the next note, the doctor WARN, verify-freeze)',
    'control-plane/agents/scripts/core/install.mjs': 'the installer writes and merges the project file of the root it installs (init and upgrade are refused in a run worktree)',
    'control-plane/agents/scripts/core/worktree.mjs': 'worktree.copy_files: compares the main tree\'s file with the worktree\'s and reads the main tree\'s (already the main tree\'s before A468)',
    'control-plane/agents/scripts/core/deliver.mjs': 'git hash-object / checkout of the main tree\'s tracked file after `doctor --apply-commands` (the main tree)',
    'control-plane/agents/scripts/core/commitpaths.mjs': 'compares the delivery worktree\'s tracked config in status, HEAD, the index and commit trees using its repository-relative path, and reads that worktree\'s copy for the carried digest',
    'control-plane/agents/scripts/core/doctor.mjs': 'the throwaway probe repository; the root\'s own file only to report what is installed beside the FAIL of an unconfirmed worktree',
    'control-plane/agents/scripts/core/proflinecli.mjs': 'bin/proofline: the root\'s own file only as the "installed" presence test (values through configPath)',
    'adapters/claude/hooks/lib/context.mjs': 'the hook: the main tree\'s (mainRoot); the root\'s only as the "installed" presence check',
    'adapters/claude/hooks/events/pretool.mjs': 'the hook: the main tree\'s (mainRoot)',
    'adapters/claude/hooks/events/session.mjs': 'the hook: the main tree\'s (mainRoot)',
    'adapters/claude/hooks/guards/launch.mjs': 'the hook: the config beside the core it loads (coreDir, the main tree\'s scripts)',
    'adapters/claude/hooks/lib/yield.mjs': 'the shell text of a hook command (a presence test), no read',
  };
  /**
   * The string literals of LINE that name `config.yaml` as a PATH: a literal (quotes or backticks, its `${...}` parts dropped) that holds the name and no white space. A
   * sentence that names the file (an error message, a usage text) holds white space and is no path.
   * @param {string} line @returns {string[]}
   */
  const pathLiterals = (line) => [...line.matchAll(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g)].map((m) => m[0])
    .filter((t) => /config\.yaml/.test(t) && !/\s/.test(t.replace(/\$\{[^}]*\}/g, '')));
  /** The control-plane-started skill scripts that read a project config: they take `--config` and fall back to the project's own file only when a role runs them. */
  const STARTED = ['skills/plan-contract/scripts/validate-plan.mjs', 'skills/qa-plan/scripts/validate-qa.mjs', 'skills/design-sync/scripts/design-sync.mjs', 'skills/exploit-proof/scripts/diff-manifests.mjs'];
  /** Every code line of the core, the hook, bin/ and the started skill scripts: [file, line]. */
  const allCode = () => [...files(SCRIPTS), ...files(HOOK), path.join(repo, 'bin', 'proofline'), ...STARTED.map((f) => path.join(repo, f))]
    .flatMap((f) => readFileSync(f, 'utf8').split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => /** @type {[string, string]} */ ([rel(f), l])));
  /** More files that name `config.yaml` as a path, and why they may. */
  const ALSO = {
    'control-plane/agents/scripts/core/configbasics.mjs': 'the SHIPPED default under PL_HOME, never a project file',
    'control-plane/agents/scripts/core/configcmd.mjs': 'the SHIPPED default under PL_HOME, never a project file',
    'control-plane/agents/scripts/core/upgradesafe.mjs': 'the list of files `proofline upgrade` keeps (a path name in a list, read by the installer of the root it upgrades)',
    'adapters/claude/hooks/guards/paths.mjs': 'the protected path list of the write guard (a name it matches, never a read)',
    'skills/plan-contract/scripts/validate-plan.mjs': 'the project file only without --config (a role\'s run); the control plane passes --config (the test below)',
    'skills/qa-plan/scripts/validate-qa.mjs': 'the project file only without --config (a role\'s run); the control plane passes --config (the test below)',
    'skills/design-sync/scripts/design-sync.mjs': 'the project file only without --config (a role\'s run); the control plane passes --config (the test below)',
    'skills/exploit-proof/scripts/diff-manifests.mjs': 'the project file only without --config (a role\'s run); the control plane passes --config (the test below)',
  };
  test('the path matcher catches every form of a config path and leaves a sentence that names the file alone (self-test)', () => {
    const MUST = ['const f = `${ctx.root}/.agents/config.yaml`;', "const f = ctx.root + '/.agents/config.yaml';", "const CFG = '.agents/config.yaml'; read(path.join(root, CFG));",
      "readFileSync('.agents/config.yaml')", "join(root, '.agents', 'config.yaml')", 'join(root, ".agents/config.yaml")', 'Config.load(`${dir}/../config.yaml`)', "const n = 'config.yaml';"];
    for (const l of MUST) assert.ok(pathLiterals(l).length > 0, `not caught: ${l}`);
    for (const l of ["fail('the configuration is in .agents/config.yaml: fix it')", 'ctx.err(`edit ${f} or .agents/config.yaml yourself\\n`)']) assert.deepEqual(pathLiterals(l), [], `a sentence caught: ${l}`);
  });
  test('only the listed files name a config.yaml path (core, hook, bin/ and the skill scripts the control plane starts): every other reader goes through Context.configFile or paths.configPath', () => {
    const found = new Set();
    for (const [f, l] of allCode()) if (pathLiterals(l).length > 0) found.add(f);
    assert.deepEqual([...found].filter((f) => !Object.hasOwn(ALLOWED, f) && !Object.hasOwn(ALSO, f)).sort(), [], 'a module names a config path itself: read ctx.configFile or paths.configPath, or list it with the reason');
  });
  test('every skill script the control plane starts that reads the project config is given the resolver\'s file (--config ctx.configFile)', () => {
    /** Scripts started with skillScript that read a project config, and why one need not be given it. */
    const NO_CONFIG = { 'task-author/validate-task.mjs': 'started in a temporary folder outside the project: it finds no project config',
      'test-trust/gate.mjs': 'started as `gate <findings.json>`, which reads no config (its config argument belongs to `thresholds` and `caps`, which the control plane does not start)' };
    const bad = [];
    for (const [f, l] of code()) {
      for (const m of l.matchAll(/skillScript\(home, '([a-z-]+)', '([a-z-]+\.mjs)'\)/g)) {
        const src = readFileSync(path.join(repo, 'skills', m[1], 'scripts', m[2]), 'utf8');
        if (!/config\.yaml/.test(src) || Object.hasOwn(NO_CONFIG, `${m[1]}/${m[2]}`)) continue;
        if (!l.includes("'--config', ctx.configFile")) bad.push(`${f}: ${m[1]}/${m[2]}`);
      }
    }
    assert.deepEqual(bad, []);
  });
  test('a literal key the core or the hook reads from the config is known to config-check, and its family is a row of the table in A468', () => {
    const entry = readFileSync(path.join(repo, 'docs', 'decisions.md'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('- **A468.')) ?? '';
    assert.notEqual(entry, '', 'docs/decisions.md has no A468 entry');
    const keys = new Set();
    for (const [, l] of code()) for (const m of l.matchAll(/(?:config\(\)|\bcfg|mainConfig|this\.cfg)\.(?:get|getRaw|cmds)\(\s*['`"]([a-z_]+(?:\.[a-z_A-Z]+)*)['`"]/g)) keys.add(m[1]);
    assert.ok(keys.size > 50, `only ${keys.size} keys found: the scan broke`);
    assert.deepEqual([...keys].filter((k) => !knownKey(k)).sort(), [], 'a key is read that config-check calls unknown ("proofline ignores it"): add it to core/configkeys.mjs');
    const families = new Set([...KNOWN_KEYS].map((k) => k.split('.')[0]));
    for (const k of keys) families.add(k.split('.')[0]);
    assert.deepEqual([...families].filter((f) => !entry.includes(`\`${f}\``)).sort(), [], 'a key family is not a row of the table in A468');
  });
});

// @ts-check
// One build and test run per commit (A148; A229: the former scripts/build-record.sh). Runs the configured commands.install, commands.build, commands.test once for
// a given source state, in a separate export directory (never the working tree), and records each command, its real exit status and its FULL output under
// .agents/local/builds/<KEY>/. Reviewers and the verifier read that record (`agent.sh build-record <ID> show`) instead of building again. A key may hold several
// commands (a block list, A173): all of them run, each with its own record labelled `build[2/3]`; one failing does not hide the others. The output is evidence:
// it is written to the .out file byte for byte and never compressed or cut (`show` prints the last 15 lines and names the file).
// KEY = <commit hash, or tree-<tree hash> of the working tree without .agents/runs and .agents/local>-<8 hex of the hash of the configured
// commands.install|build|test strings (and verification.env_files, when set)>, so a changed command never reuses a record. The record has a `steps` file (one
// `<file id><TAB><label>` line per command that ran, in run order). A key with one command keeps the file ids install, build and test.
// Exit status of `run`/`show`: 0 every command passed, 1 a command failed (the record says which), 2 usage, nothing configured or not allowed, 3 no record.
// Dependencies (the export holds tracked and untracked files, not ignored ones): `commands.install`, when configured, runs first in the export; otherwise the
// ignored dependency folders that worktree_deps names in ecosystems.json (A185) are COPIED into the export, never linked. Env files (verification.env_files,
// default none): secret-free test env files (for example .env.test) that MAY enter the export; every other .env* stays out. Each listed file is scanned first
// (the secret scanner, the project's commands.secret_scan included); one visible secret rejects the run with exit 2, naming the file and line (never the value).
// shortcut: the copy is taken at run time and is not part of the key; the key covers sources and command strings, not node version or installed packages.
// A stale lock is reclaimed when its process is dead or after BUILD_RECORD_WAIT seconds (default 1800 times timeouts.scale). Every command stops after
// verification.command_timeout_seconds (times the scale); a stopped command leaves no sealed record (A202); two waiters reclaiming at the very same moment is
// not guarded.
import { mutantCommand } from './testreviewresults.mjs';
import { appendFileSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sleepSync } from './clock.mjs';
import { gitBlobSha } from './hash.mjs';
import { isFile } from './paths.mjs';
import * as proc from './proc.mjs';
import { commandV } from './runtimedetect.mjs';
import { requireRun, runDir } from './runs.mjs';
import { builtinScan } from './secretscan.mjs';
import { KINDS, kindNameKey, measureRun, planKindOf, planKinds } from './testmeasure.mjs';
import { runnerEntriesAll, runnerShapes } from './evidencerepair.mjs';
import { requireOpenRun } from './approve.mjs';
import { ledgerIf } from './lifecycle.mjs';
import { fileText, sectionValue } from './records.mjs';
import { sha256 } from './hash.mjs';
import { git } from './git.mjs';
import { reviewInputs } from './testreview.mjs';
import { tmScaled, verifyCommandTimeout } from './timeouts.mjs';
import { prepareWorktree } from './worktree.mjs';
import { latin1Buf, fsAt } from './wirebytes.mjs';
import { projectCommandEnv } from './commandenv.mjs';

/** @typedef {import('./context.mjs').Context} Context */
/** @typedef {{ status: number, out: string, err: string }} Result */

/** The end of the command with a status (output already collected). */
class Stop extends Error {
  /** @param {number} code */
  constructor(code) { super(''); this.name = 'Stop'; this.code = code; }
}

/** @param {string | Buffer} p */
function readText(p) { try { return readFileSync(p, 'latin1'); } catch { return ''; } }
/** `$(cat FILE)`: the text without trailing newlines. @param {string} p */
function catSub(p) { return readText(p).replace(/\n+$/, ''); }
/** @param {string | Buffer} p */
function isLink(p) { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } }
/** @param {number} pid */
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM'; } }

/**
 * The state a record is looked up by: the key and the folder of its record.
 * @param {Context} ctx @param {string} rev '' for the current tree @returns {{ key: string, dir: string, ic: string, bc: string, tc: string, envs: string[], tree: string }}
 */
function recordKey(ctx, rev) {
  /** @param {string[]} args @param {Record<string, string>} [env] */
  const g = (args, env = {}) => proc.run('git', ['-C', ctx.root, '-c', 'core.fsmonitor=false', ...args], { cwd: ctx.cwd, env: { ...ctx.childEnv(), ...env }, stdio: ['ignore', 'pipe', 'ignore'] }); // plain git on purpose, but the file system monitor is off (A248 round 7) (A248 round 6): the key needs the repository's own clean filters (git-lfs)
  const out = (/** @type {proc.ProcResult} */ r) => r.stdout.toString('latin1').replace(/\n+$/, '');
  let tree; let key;
  if (rev !== '') {
    const t = g(['rev-parse', '--verify', '-q', `${rev}^{tree}`]);
    if (t.status !== 0) throw stopWith(`build-record: unknown revision ${rev}\n`, 2);
    tree = out(t);
    key = out(g(['rev-parse', `${rev}^{commit}`]));
  } else {
    const tmp = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'build-record-idx.'));
    try {
      const env = { GIT_INDEX_FILE: path.join(tmp, 'index') };
      tree = '';
      if (g(['add', '-A'], env).status === 0 && g(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', '.agents/runs', '.agents/local'], env).status === 0) tree = out(g(['write-tree'], env));
    } finally { rmSync(tmp, { recursive: true, force: true }); }
    if (tree === '') throw stopWith('build-record: cannot snapshot the working tree\n', 2);
    const head = g(['rev-parse', 'HEAD^{tree}', 'HEAD']).stdout.toString('latin1').split('\n');
    key = tree === head[0] && (head[1] ?? '') !== '' ? /** @type {string} */ (head[1]) : `tree-${tree}`;
  }
  // one command per line (a list: every item, A173)
  const cmds = (/** @type {string} */ k) => ctx.config().cmds(`commands.${k}`).join('\n').replace(/\n+$/, '');
  const ic = cmds('install'); const bc = cmds('build'); const tc = cmds('test');
  // The commands are part of the key. Scalar config (one command or none per kind) keeps the original form, so a record made before the lists existed stays
  // valid. A list prefixes every line with its kind, so `build:[a,b] test:[c]` and `build:[a] test:[b,c]` differ.
  const all = `${ic}\n${bc}\n${tc}\n`;
  let ckey;
  if (all.split('\n').length - 1 <= 3) ckey = gitBlobSha(all).slice(0, 8);
  else {
    const pre = (/** @type {string} */ k, /** @type {string} */ v) => v.split('\n').map((l) => `${k}:${l}\n`).join('');
    ckey = gitBlobSha(pre('install', ic) + pre('build', bc) + pre('test', tc)).slice(0, 8);
  }
  const envs = (ctx.config().getRaw('verification.env_files') ?? '').split(/[ \t]+/).filter((x) => x !== '');
  if (envs.length > 0) ckey = gitBlobSha(`${ckey}\nenv_files:${envs.join('\n')}\n`).slice(0, 8);
  key = `${key}-${ckey}`;
  return { key, dir: `${ctx.root}/.agents/local/builds/${key}`, ic, bc, tc, envs, tree };
}

/** @param {string} msg @param {number} code */
function stopWith(msg, code) { const s = new Stop(code); s.message = msg; return s; }

/**
 * The record of a key: per command its text, exit status and the last output lines; the full output stays in the .out file.
 * @param {string} key @param {string} dir @returns {{ text: string, status: number }}
 */
function showRecord(key, dir) {
  const steps = existsSync(`${dir}/steps`) ? readText(`${dir}/steps`) : 'install\tinstall\nbuild\tbuild\ntest\ttest\n';
  let text = ''; let multi = false; let failed = '';
  for (const row of steps.split('\n')) {
    const tab = row.indexOf('\t');
    const sid = tab < 0 ? row : row.slice(0, tab);
    const slabel = tab < 0 ? '' : row.slice(tab + 1);
    if (sid === '' || !isFile(`${dir}/${sid}.exit`)) continue;
    const se = catSub(`${dir}/${sid}.exit`);
    text += `key: ${key}\n${slabel}: ${catSub(`${dir}/${sid}.cmd`)}\nexit: ${se}\noutput-file: .agents/local/builds/${key}/${sid}.out\noutput-tail:\n`;
    const body = readText(`${dir}/${sid}.out`);
    if (body !== '') {
      const lines = body.replace(/\n$/, '').split('\n');
      text += lines.slice(-15).map((l) => `  ${l}\n`).join('');
    }
    if (slabel.includes('[')) multi = true;
    if (se !== '0') failed += `${slabel} (exit ${se})\n`;
  }
  // #265 (A275, AC-3/AC-4): the duration of each new test (from the GREEN evidence of the run, never an estimate) and the budget findings; a record made before
  // this version has neither file and prints nothing here
  const dur = existsSync(`${dir}/durations`) ? readText(`${dir}/durations`) : '';
  if (dur !== '') text += `test-durations:\n${dur.split('\n').filter((l) => l !== '').map((l) => { const [kind, ms, ...name] = l.split('\t'); return `  ${name.join('\t')} (${kind}): ${ms} ms\n`; }).join('')}`;
  const fnd = existsSync(`${dir}/findings`) ? readText(`${dir}/findings`) : '';
  if (fnd !== '') text += fnd.split('\n').filter((l) => l !== '').map((l) => `finding: ${l}\n`).join('');
  if (multi) text += failed !== '' ? failed.replace(/\n$/, '').split('\n').map((l) => `failed: ${l}\n`).join('') : 'all commands passed\n';
  // a failed record: the export is clean (tracked and untracked files only), so a test that needs a git-ignored file (.env, a local database, generated files) fails there
  if (catSub(`${dir}/done`) !== '0') {
    text += "note: the build export holds no git-ignored files (such as .env; secrets are never copied into it, a secret-free test env file may be named in verification.env_files): a test that needs one must be self-contained, or commands.install must prepare it\n";
    return { text, status: 1 };
  }
  return { text, status: 0 };
}

/**
 * The scan and the checks of verification.env_files before anything is built: a listed file must lie inside the project (its parent directory, symbolic
 * links followed, may not leave it or be under .git) and hold no visible secret. @param {Context} ctx @param {string[]} envs @param {(s: string) => void} err
 */
function checkEnvFiles(ctx, envs, err) {
  const root = ctx.root;
  let rr;
  try { rr = realpathSync(root); } catch { throw new Stop(2); }
  for (const f of envs) {
    const abs = fsAt(root, f);
    if (!existsSync(abs) && !isLink(abs)) { err(`build-record: note: verification.env_files lists ${f}, which does not exist; skipped\n`); continue; }
    let pd = '';
    try { pd = realpathSync(fsAt(root, path.posix.dirname(f))); } catch { pd = ''; }
    if (`${pd}/`.startsWith(`${rr}/.git/`)) pd = '';
    else if (!`${pd}/`.startsWith(`${rr}/`)) pd = '';
    if (`/${f}/`.includes('/.git/')) pd = '';
    if (pd === '' || isLink(abs)) {
      err(`build-record: rejected: verification.env_files ${f} is a symbolic link, or its directory resolves outside the project or into .git; nothing was built\n`);
      throw new Stop(2);
    }
  }
  const rel = `.agents/local/env-scan.${process.pid}`;
  const sd = `${root}/${rel}`;
  rmSync(sd, { recursive: true, force: true });
  try { mkdirSync(sd, { recursive: true }); } catch { throw new Stop(2); }
  try {
    let i = 0; /** @type {string[]} */ const names = []; /** @type {string[]} */ const paths = [];
    for (const f of envs) {
      if (!isFile(fsAt(root, f))) continue;
      i++;
      // an unquoted KEY=value line is shown to the scanner as KEY="value", so its assignment rule sees env files as it sees code
      const text = readText(fsAt(root, f)).split('\n').map((l) => l.replace(/^[ \t\v\f\r]*(export[ \t\v\f\r]+)?([A-Za-z_][A-Za-z0-9_]*)=([^"' \t\v\f\r#][^ \t\v\f\r#]*)/, '$2="$3"')).join('\n');
      writeFileSync(`${sd}/e${i}.txt`, latin1Buf(text));
      names[i] = f; paths.push(`${rel}/e${i}.txt`);
    }
    if (paths.length === 0) return;
    const r = builtinScan(ctx, root, paths);
    if (r.status === 0) return;
    if (r.status === 1) {
      for (const line of r.stdout.split('\n')) {
        if (line === '') continue;
        const p1 = line.indexOf(':'); const p2 = line.indexOf(':', p1 + 1);
        const fp = line.slice(0, p1); const ln = line.slice(p1 + 1, p2 < 0 ? undefined : p2); const rl = p2 < 0 ? '' : line.slice(p2 + 1);
        if (fp === '') continue;
        const fi = fp.slice(fp.lastIndexOf('/e') + 2).replace(/\.txt$/, '');
        err(`build-record: rejected: verification.env_files ${names[Number(fi)] ?? ''}:${ln} holds a secret (${rl}); the value is not shown. Remove it, or take the file out of verification.env_files\n`);
      }
    } else err(`build-record: the secret scan of verification.env_files failed (exit ${r.status})\n`);
    throw new Stop(2);
  } finally { rmSync(sd, { recursive: true, force: true }); }
}

/** Run one configured command in the export, its whole output into FILE; the exit status (124 when the time limit stopped it). @param {Context} ctx @param {string} cwd @param {string} command @param {string} file @param {number} limit */
export function runCommand(ctx, cwd, command, file, limit) {
  const fd = openSync(file, 'w');
  try {
    const stdio = /** @type {Array<'ignore' | number>} */ (['ignore', fd, fd]);
    // Windows never uses a `timeout` command: System32 holds timeout.exe, a pause command with other arguments (A265); the Node timer below is the limit there
    const timeoutBin = process.platform === 'win32' ? null : commandV('timeout', ctx.env);
    if (timeoutBin) return proc.run('timeout', [String(limit), ...proc.userShellArgv(command)], { cwd, env: projectCommandEnv(ctx), stdio }).status;
    // no `timeout` on this machine (macOS): the limit still holds, with Node's own timer. The command leads a process group that is killed whole when it ends or
    // is stopped (no grandchild writes on after the record is sealed), and an expired limit is 124 whatever status the command then reports (a command that traps
    // TERM and exits 0 is no pass, A202).
    const r = proc.runUserCommand(command, { cwd, env: projectCommandEnv(ctx), stdio, timeoutMs: limit * 1000, group: true });
    return r.timedOut === true ? 124 : r.status;
  } finally { closeSync(fd); }
}

/**
 * `agent.sh build-record <ID> run|show` as a function (REV: the record of that revision, for `proofline merge`): the record of the current tree (or of REV), made once, read by everyone.
 * @param {Context} ctx @param {'run' | 'show'} op @param {string} [rev] @param {string} [runId] the run whose GREEN durations the record holds @returns {Result}
 */
export function buildRecord(ctx, op, rev = '', runId = '') {
  let out = ''; let err = '';
  const emit = (/** @type {string} */ s) => { err += s; };
  try {
    if (ctx.role !== 'lead' && op !== 'show') throw stopWith('build-record: only the lead runs the build (agent.sh build-record <ID> run); use show\n', 2);
    const k = recordKey(ctx, rev);
    const { key, dir } = k;
    if (op === 'show') {
      if (!isFile(`${dir}/done`)) throw stopWith(`build-record: no finished record for ${key} (the lead runs: agent.sh build-record <ID> run)\n`, 3);
      const s = showRecord(key, dir);
      return { status: s.status, out: s.text, err };
    }
    if (!isFile(`${dir}/done`)) {
      if (k.bc === '' && k.tc === '') throw stopWith('build-record: commands.build and commands.test are not configured\n', 2);
      try { mkdirSync(`${ctx.root}/.agents/local/builds`, { recursive: true }); } catch { throw new Stop(2); }
      if (k.envs.length > 0) checkEnvFiles(ctx, k.envs, emit);
      const cfg = ctx.config();
      let waitMax = 1800;
      const wEnv = ctx.env.BUILD_RECORD_WAIT ?? '';
      waitMax = wEnv !== '' && /^[0-9]+$/.test(wEnv) ? Number(wEnv) : tmScaled(cfg, 1800, 60, 28800);
      let n = 0; let mine = false;
      while (!isFile(`${dir}/done`)) {
        try { mkdirSync(`${dir}.lock`); writeFileSync(`${dir}.lock/pid`, `${process.pid}\n`); mine = true; break; } catch { /* held by another process */ }
        const p = catSub(`${dir}.lock/pid`);
        if ((p !== '' && /^[0-9]+$/.test(p) && !alive(Number(p))) || n >= waitMax) {
          try { renameSync(`${dir}.lock`, `${dir}.lock.stale.${process.pid}`); rmSync(`${dir}.lock.stale.${process.pid}`, { recursive: true, force: true }); } catch { /* the other waiter was first */ }
          n = 0; continue;
        }
        sleepSync(1000); n++;
      }
      if (mine) {
        let wt = '';
        try {
          if (!isFile(`${dir}/done`)) {
            rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
            try { wt = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'build-record.')); } catch { throw new Stop(2); }
            const env = { GIT_INDEX_FILE: `${wt}/index` };
            const g = (/** @type {string[]} */ args) => proc.run('git', ['-C', ctx.root, '-c', 'core.fsmonitor=false', ...args], { cwd: ctx.cwd, env: { ...ctx.childEnv(), ...env }, stdio: ['ignore', 'ignore', 'ignore'] }).status; // plain git on purpose, monitor off: the export needs the smudged content
            if (g(['read-tree', k.tree]) !== 0 || g(['checkout-index', '-a', '-f', `--prefix=${wt}/src/`]) !== 0) throw stopWith(`build-record: cannot export ${key}\n`, 2);
            mkdirSync(`${wt}/src`, { recursive: true });
            if (k.ic === '') {
              // A185: the dependency folders named by worktree_deps in ecosystems.json are COPIED into the export, never linked, so a build or install step cannot
              // write through into the project
              const mark = ctx.chunks.length;
              prepareWorktree(ctx, ctx.root, `${wt}/src`, '', true);
              ctx.chunks.length = mark;
            }
            for (const f of k.envs) {   // listed and scanned above; copied only when the export lacks it (a tracked file is already there)
              if (!isFile(fsAt(ctx.root, f)) || isLink(fsAt(ctx.root, f)) || existsSync(fsAt(`${wt}/src`, f))) continue;
              mkdirSync(fsAt(`${wt}/src`, path.posix.dirname(f)), { recursive: true });
              copyFileSync(fsAt(ctx.root, f), fsAt(`${wt}/src`, f));
            }
            let limit = verifyCommandTimeout(cfg);
            if (!(limit > 0)) limit = 1800;
            let fail1 = 0; let timedout = '';
            writeFileSync(`${dir}/steps`, '');
            for (const s of ['install', 'build', 'test']) {
              const list = s === 'install' ? k.ic : s === 'build' ? k.bc : k.tc;
              if (list === '') continue;
              const items = list.split('\n').filter((x) => x !== '');
              const total = items.length;
              let i = 0; let kfail = 0;
              for (const c of items) {
                i++;
                const id = total > 1 ? `${s}.${i}` : s;
                const label = total > 1 ? `${s}[${i}/${total}]` : s;
                writeFileSync(`${dir}/${id}.cmd`, latin1Buf(`${c}\n`));
                const e = runCommand(ctx, `${wt}/src`, Buffer.from(c, 'latin1').toString('utf8'), `${dir}/${id}.out`, limit);
                writeFileSync(`${dir}/${id}.exit`, `${e}\n`);
                appendFileSync(`${dir}/steps`, `${id}\t${label}\n`);
                if (e === 124) timedout += `${label} `;
                if (e !== 0) kfail = 1;   // the rest of the same list still runs: every command reports on its own
              }
              if (kfail !== 0) { fail1 = 1; break; }   // nothing after a failed key (a failed build is not tested)
            }
            // A202 item 29: a command stopped by the time limit (exit 124) is a failure, never a pass, and it is not a result about the code: the record is not
            // sealed (no `done`), so the next run starts again instead of reusing a verdict that only says the machine was slow. The outputs stay for reading.
            if (timedout !== '') {
              emit(`build-record: ${timedout.trim()} stopped after ${limit}s (verification.command_timeout_seconds times timeouts.scale); this is a failure, not a pass, and no record is kept: run it again, or raise the limit (proofline doctor --scale)\n`);
              writeFileSync(`${dir}/timed-out`, `${timedout}\n`);
              throw new Stop(1);
            }
            if (runId !== '') {
              const m = measureRun(ctx, runId);
              if (m.tests.length > 0) writeFileSync(`${dir}/durations`, m.tests.map((t) => `${t.kind}\t${Number(t.ms.toFixed(3))}\t${t.name}`).join('\n') + '\n');
              if (m.budgetFindings.length > 0) writeFileSync(`${dir}/findings`, m.budgetFindings.join('\n') + '\n');
            }
            writeFileSync(`${dir}/done`, `${fail1}\n`);
          }
        } finally {
          rmSync(`${dir}.lock`, { recursive: true, force: true });
          if (wt !== '') rmSync(wt, { recursive: true, force: true });
        }
      }
    }
    const s = showRecord(key, dir);
    return { status: s.status, out: s.text, err };
  } catch (e) {
    if (e instanceof Stop) return { status: e.code, out, err: err + e.message };
    throw e;
  }
}

const USAGE = 'usage: agent.sh build-record <ID> [run|show|scan [--json]|base|kind <unit|integration|e2e> <test name>|mutant-known <file> <id>|mutant-record <file> <id> killed|survived|mutant-summary|mutant-list|mutant-copy]';

/** The folder of the mutation copy inside the run (A433): under the run's scratch/, the one place every role may write while the run is open (the runtime hook allows it). */
export const MUTANT_COPY = 'scratch/mutant-copy';

/**
 * A433 (issue 447 AC-2): `build-record <ID> mutant-copy`, any role: a fresh copy of the content under review (tracked and untracked files, the same snapshot a build record exports,
 * without `.agents/`: the control plane is not product code) at `.agents/runs/<ID>/scratch/mutant-copy/`, with the dependency folders worktree_deps names COPIED in (never linked: a
 * mutant run cannot write through into the project). It replaces an older copy. The implementer mutates and runs the tests there, the same mutants the reviewer recorded
 * (`mutant-list`), before a fix round is submitted; nothing it does there reaches the project, the content fingerprint or a gate (the run folder is outside both).
 * @param {Context} ctx @param {string} id
 */
function mutantCopy(ctx, id) {
  requireOpenRun(ctx, id);
  let k;
  try { k = recordKey(ctx, ''); } catch (e) { if (e instanceof Stop) { ctx.err(e.message); return e.code; } throw e; }
  const dest = `${runDir(ctx, id)}/${MUTANT_COPY}`;
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'mutant-copy-idx.'));
  try {
    const env = { GIT_INDEX_FILE: `${tmp}/index` };
    const g = (/** @type {string[]} */ args) => proc.run('git', ['-C', ctx.root, '-c', 'core.fsmonitor=false', ...args], { cwd: ctx.cwd, env: { ...ctx.childEnv(), ...env }, stdio: ['ignore', 'ignore', 'ignore'] }).status;
    if (g(['read-tree', k.tree]) !== 0 || g(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', '.agents']) !== 0 || g(['checkout-index', '-a', '-f', `--prefix=${dest}/`]) !== 0) {
      ctx.err(`build-record: cannot export the content into ${path.relative(ctx.root, dest)}\n`); return 2;
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  const mark = ctx.chunks.length;
  const rc = prepareWorktree(ctx, ctx.root, dest, '', true);
  ctx.chunks.length = mark;
  const rel = path.relative(ctx.root, dest).split(path.sep).join('/');
  ctx.out(`mutation copy: ${rel}/ (content ${k.tree.slice(0, 12)}, dependency folders copied${rc === 0 ? '' : ' with errors: a test that needs them may fail in the copy'})\n`);
  ctx.out(`replay: agent.sh build-record ${id} mutant-list (the reviewer's mutants: file unit mutant-id result, and the recorded diff of each, A438); apply one mutant at a time in the copy (a listed diff with git -C ${rel} apply ../../<its path inside the run>), run the covering tests there, restore the file\n`);
  return rc === 0 ? 0 : 1;
}

/**
 * A414 (issue 409 AC-3, AC-4): `build-record <ID> base`, lead only. The configured test command(s) run on the run's `repository.base_sha` in a separate export (the build record of
 * that commit, made once like any other), and the per-test durations their output reports are kept in the run as `base-measure.tsv` (`<command>\t<test name>\t<ms>`), bound by a
 * sealed `base-measure` row. The measurement compares a test over its budget with its own base time under the SAME command only (a GREEN command that is not the configured test
 * command has no base time and stays a finding). @param {Context} ctx @param {string} id
 */
function baseMeasure(ctx, id) {
  if (ctx.role !== 'lead') { ctx.err('build-record: only the lead runs the base measurement (agent.sh build-record <ID> base)\n'); return 2; }
  requireOpenRun(ctx, id);
  const dir = runDir(ctx, id);
  const base = sectionValue(ctx, dir, 'repository', 'base_sha');
  if (!/^[0-9a-f]{7,64}$/.test(base)) { ctx.err(`build-record: the run has no recorded base commit (repository.base_sha is '${base}'); run agent.sh baseline ${id} first\n`); return 2; }
  if (git(ctx, ['merge-base', '--is-ancestor', base, 'HEAD']).status !== 0) { ctx.err(`build-record: the run's base commit ${base.slice(0, 12)} is not an ancestor of HEAD; nothing is measured\n`); return 2; }
  const r = buildRecord(ctx, 'run', base, '');
  ctx.out(r.out); ctx.err(r.err);
  let k;
  try { k = recordKey(ctx, base); } catch (e) { if (e instanceof Stop) { ctx.err(e.message); return e.code; } throw e; }
  if (!isFile(`${k.dir}/done`)) { ctx.err(`build-record: no finished record of the base commit ${base.slice(0, 12)}; nothing is measured\n`); return r.status === 0 ? 1 : r.status; }
  /** @type {string[]} */ const rows = [];
  for (const l of readText(`${k.dir}/steps`).split('\n')) {
    const sid = l.split('\t')[0] ?? '';
    if (!/^test(\.[0-9]+)?$/.test(sid)) continue;
    const cmd = catSub(`${k.dir}/${sid}.cmd`);
    if (cmd === '' || /[\t\n]/.test(cmd)) continue;
    let text = ''; try { text = readFileSync(`${k.dir}/${sid}.out`, 'utf8'); } catch { continue; }
    for (const e of runnerEntriesAll(text, runnerShapes(ctx))) if (!/[\t\n\r]/.test(e.name)) rows.push(`${cmd}\t${e.name}\t${e.ms}\n`);
  }
  const body = rows.join('');
  writeFileSync(`${dir}/base-measure.tsv`, latin1Buf(body));
  ledgerIf(ctx, id, 'base-measure', '-', '-', `file=base-measure.tsv@${sha256(Buffer.from(body, 'latin1'))} base=${base} tests=${rows.length}`);
  ctx.out(`base measurement: ${rows.length} test duration(s) of the configured test command(s) on ${base.slice(0, 12)} (base-measure.tsv); a test over its budget on the change and at or over it here, not slower by more than 20% and 200 ms, is info\n`);
  return 0;
}

/**
 * A414 (issue 409 AC-5): `build-record <ID> kind <kind> <test name>`, lead only: the kind of a recorded test that no `## Tests` line of the frozen plan names (a test added after the
 * freeze), as a sealed `test-kind` row. It changes neither the plan, its hash nor its approval. The implementer whose test it is cannot write it (Core invariant 5).
 * @param {Context} ctx @param {string} id @param {string[]} rest
 */
function kindRecord(ctx, id, rest) {
  if (ctx.role !== 'lead') { ctx.err('build-record: only the lead records the kind of a test (agent.sh build-record <ID> kind <kind> <test name>)\n'); return 2; }
  const kind = rest[0] ?? ''; const name = rest.slice(1).join(' ').trim();
  if (!KINDS.includes(kind) || name === '' || /[\n\r]/.test(name)) { ctx.err(`${USAGE}\n`); return 2; }
  requireOpenRun(ctx, id);
  const plan = fileText(ctx, `${runDir(ctx, id)}/PLAN.md`) ?? '';
  const pk = planKindOf(name, planKinds(plan).names);
  if (pk !== null) { ctx.err(`build-record: the plan names "${name}" (test_kind: ${pk}); its kind is the plan's and is not recorded here\n`); return 2; }
  ledgerIf(ctx, id, 'test-kind', '-', '-', `kind=${kind} name_sha=${kindNameKey(name)} name=${name.replace(/[ \t]+/g, ' ')}`);
  ctx.out(`test kind recorded: "${name}" is ${kind} for ${id} (no ## Tests line names it; the plan and its approval are unchanged)\n`);
  return 0;
}

/** `agent.sh build-record <ID> [run|show]`. @param {Context} ctx @param {string[]} args */
export function buildRecordCommand(ctx, args) {
  const id = args[0] ?? '';
  if (id === '') { ctx.err(`${USAGE}\n`); return 2; }
  requireRun(ctx, id);
  const op = args[1] === undefined || args[1] === '' ? 'show' : args[1];
  // #265 package C (A276): the review inputs for the speed and determinism of the tests (read-only, any role); see testreview.mjs
  if (op === 'scan') {
    const extra = args.slice(2);
    if (extra.some((x) => x !== '--json') || extra.length > 1) { ctx.err(`${USAGE}\n`); return 2; }
    const r = reviewInputs(ctx, id, extra.length === 1);
    ctx.out(r.out);
    return r.status;
  }
  if (op === 'mutant-known' || op === 'mutant-record' || op === 'mutant-summary' || op === 'mutant-list') return mutantCommand(ctx, id, op, args.slice(2));   // A359, A433
  if (op === 'mutant-copy' && args.length === 2) return mutantCopy(ctx, id);   // A433
  if (op === 'base' && args.length === 2) return baseMeasure(ctx, id);   // A414
  if (op === 'kind') return kindRecord(ctx, id, args.slice(2));   // A414
  if (op !== 'run' && op !== 'show') { ctx.err(`${USAGE}\n`); return 2; }
  const r = buildRecord(ctx, op, '', id);
  ctx.out(r.out); ctx.err(r.err);
  return r.status;
}

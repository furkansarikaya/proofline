// @ts-check
// Stage 4, package 4B: the end of a run: `terminate`, `cleanup` (with the removal of the run's worktree and the archive of its records) and
// `archive_run`. File formats, messages and the order of the checks are those of agent.sh 0.0.47.
import { COPIED } from './ctlcheck.mjs';
import { hgit, populatedGitlinks } from './hgit.mjs';
import { entryRecordPath } from './codexprofile.mjs';
import { frictionReport } from './friction.mjs';
import { rulesCommand } from './rules.mjs';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { now } from './clock.mjs';
import { byCodePoint, inside, posixForm, realpathPosix, samePath } from './pathin.mjs';
import { archiveSkips } from './tarlite.mjs';
import { ecosystemRows } from './ecodata.mjs';
import { fail } from './errors.mjs';
import { fixRoundsSpent, fixRoundsUsed, maxFixRounds, maxSecretsFixRounds, secretsFixRoundsUsed, taskOwnedPaths } from './gates.mjs';
import { git, isAncestor, headSha } from './git.mjs';
import { isTaskCopy, retireCopy } from './taskcopy.mjs';
import { removeImportFolder } from './importscratch.mjs';
import { recordedSource } from './adapters/lib.mjs';
import { verifySeal } from './ledger.mjs';
import { enforceTaskBranch, setRunValue } from './lifecycle.mjs';
import { fieldFromText, justificationOk, led, must, quietly, readStdin } from './lifeutil.mjs';
import { verifyCompletionReport } from './complreport.mjs';
import { requireLead, requireOpenRun } from './approve.mjs';
import { isDir, isFile } from './paths.mjs';
import * as proc from './proc.mjs';
import { fileText, gatesEnforced, ledgerLines, ledgerRows, sectionKeyPresent, sectionValue, textLines } from './records.mjs';
import { requireRun, runDir } from './runs.mjs';
import { asciiLower } from './shellglob.mjs';
import { pipelineClass } from './signals.mjs';
import { hookTime } from './commands/hookcmds.mjs';
import { freshness, verifyHandoff, verifyKnowledgeScope } from './commands/verify.mjs';
import { statusBlockUpdate } from './statusblock.mjs';
import { trackerSync } from './trackersync.mjs';
import { pruneEmptyRunFolders } from './tidy.mjs';
import { leadToolsRecord } from './leadlog.mjs';
import { latin1Buf } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */

// ---- metrics (A80): the run record ---------------------------------------------------------------------------------------------------

/** `metrics_line TASK ROLE RUNTIME MODEL DURATION OUTCOME`. @param {Context} ctx @param {string[]} f */
export function metricsLine(ctx, f) {
  if (ctx.config().get('metrics', 'on') === 'off') return;
  const file = `${ctx.sharedMain()}/.agents/local/metrics/history.tsv`;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    let size = 0;
    try { size = statSync(file).size; } catch { /* new */ }
    const head = size > 0 ? '' : 'time\ttask\trole\truntime\tmodel\tduration_s\toutcome\n';
    writeFileSync(file, latin1Buf(`${head}${now().iso}\t${f.join('\t')}\n`), { flag: 'a' });
  } catch { /* best effort */ }
}

/** `metrics_json KIND TASK ROLE FOCUS GATE RUNTIME MODEL DURATION TIN TOUT TTOT TURNS RETRIES DELEG FIXR RESULT SIZE SCOPE`. @param {Context} ctx @param {string[]} a */
export function metricsJson(ctx, a) {
  if (ctx.config().get('metrics', 'on') === 'off') return;
  const file = `${ctx.sharedMain()}/.agents/local/metrics/records.jsonl`;
  const s = (/** @type {string | undefined} */ v) => { const t = (v ?? '').replace(/[^A-Za-z0-9._+:-]/g, ''); return t === '' || t === '-' ? 'null' : `"${t}"`; };
  const n = (/** @type {string | undefined} */ v) => (v === undefined || !/^[0-9]+$/.test(v) ? 'null' : v);
  const g = (/** @type {number} */ i) => a[i];
  // A411: TIN or TOUT `unavailable:<reason>` is the value "unavailable" and the reason in `tokens_unavailable` (a runtime that reports no input and output split)
  const un = (/** @type {string | undefined} */ v) => /^unavailable:[A-Za-z0-9._-]+$/.exec(v ?? '') !== null;
  const tio = (/** @type {number} */ i) => (un(g(i)) ? '"unavailable"' : n(g(i)));
  const why = un(g(8)) ? (g(8) ?? '').slice(12) : un(g(9)) ? (g(9) ?? '').slice(12) : '';
  const line = `{"schema":"proofline.metrics/1","kind":${s(g(0))},"time":"${now().iso}","task":${s(g(1))},"role":${s(g(2))},"focus":${s(g(3))},"gate":${s(g(4))},"runtime":${s(g(5))},"model":${s(g(6))},"duration_s":${n(g(7))},"tokens_in":${tio(8)},"tokens_out":${tio(9)},"tokens_total":${n(g(10))},"turns":${n(g(11))},"retries":${n(g(12))},"delegations":${n(g(13))},"fix_rounds":${n(g(14))},"result":${s(g(15))},"size":${s(g(16))},"scope_paths":${n(g(17))}${g(18) === undefined ? '' : `,"class":${s(g(18))}`}${why === '' ? '' : `,"tokens_unavailable":"${why}"`}}\n`;
  try { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, latin1Buf(line), { flag: 'a' }); } catch { /* best effort */ }
}

/** `metrics_run ID OUTCOME`: the run record, the hook timings and the friction report. @param {Context} ctx @param {string} id @param {string} outcome */
export function metricsRun(ctx, id, outcome) {
  const dir = runDir(ctx, id);
  const lines = ledgerLines(ctx, dir);
  const m = lines.length > 0 ? / epoch=([0-9]*) /.exec(lines[0]) : null;
  const dur = m ? String(now().epoch - Number(m[1])) : '-';
  const runtime = ctx.config().get('runtime.lead', 'claude');
  metricsLine(ctx, [id, 'lead', runtime, '-', dur, outcome]);
  let deleg = 0;
  try { deleg = readdirSync(`${dir}/decisions`).filter((x) => /^[0-9]{3}-.*\.decision$/.test(x)).length; } catch { /* none */ }
  let fr = '-';
  try { fr = String(fixRoundsUsed(ctx, dir)); } catch { /* shell: 2>/dev/null || echo - */ }
  const task = fileText(ctx, `${dir}/TASK.md`) ?? '';
  let size = '';
  { let fm = false; let seen = false;
    for (const l of textLines(task)) {
      if (/^---[ \t\n\v\f\r]*$/.test(l)) { fm = !fm; if (!fm && seen) break; seen = true; continue; }
      if (fm && l.startsWith('size:')) { size = l.replace(/^size:[ \t]*/, ''); break; }
    } }
  size = size.replace(/[^A-Za-z0-9 ._-]/g, '').slice(0, 16).replace(/ /g, '').replace(/[a-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 32));
  const sp = sectionValue(ctx, dir, 'freeze', 'scope_paths').split(',').filter((x) => x !== '').length;
  metricsJson(ctx, ['run', id, 'lead', '-', '-', runtime, '-', dur, '-', '-', '-', '-', '-', String(deleg), fr, outcome, size, String(sp), pipelineClass(ctx, dir)]);
  leadToolsRecord(ctx, id);   // A258: the lead's own session log, one snapshot (best effort, never throws)
  try { hookTime(ctx, [id]); } catch { /* 2>/dev/null || : */ }
  const mark = ctx.chunks.length;
  try { frictionReport(ctx, id); } catch { /* the report is a courtesy: whatever it says is not the run's result */ }
  ctx.chunks.length = mark;
}

// ---- terminate ----------------------------------------------------------------------------------------------------------------------

/** `terminate_run ID OUTCOME` @param {Context} ctx @param {string} id @param {string} outcome */
export function terminateRun(ctx, id, outcome) {
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  requireLead(ctx);
  if (outcome !== 'FAILED' && outcome !== 'BLOCKED') fail(`invalid outcome: ${outcome} (want FAILED|BLOCKED)`);
  if (!gatesEnforced(ctx, dir)) fail('terminate requires the lifecycle_gates policy');
  requireOpenRun(ctx, id);
  if (sectionValue(ctx, dir, 'execution', 'state') === 'CODE_DONE') fail('a CODE_DONE run is complete, not terminated');
  enforceTaskBranch(ctx, id);
  verifySeal(ctx, id, dir);
  const text = readStdin(ctx);
  const reason = fieldFromText(text, 'reason');
  const evidence = fieldFromText(text, 'evidence');
  if (!justificationOk(reason)) fail('terminate requires a specific reason (>=20 chars)');
  if (!justificationOk(evidence)) fail('terminate requires the evidence behind it (>=20 chars: the failing gate records, the failing command and its output)');
  if (outcome === 'FAILED') {
    const used = fixRoundsUsed(ctx, dir); const max = maxFixRounds(ctx, dir);
    // A423: the SECRETS rounds past their own bound end the run too
    if (fixRoundsSpent(ctx, dir).kind === '') fail(`FAILED requires the fix rounds to be exhausted (${used} failing rounds, max_fix_rounds ${max}; ${secretsFixRoundsUsed(ctx, dir)} SECRETS rounds, review.max_secrets_fix_rounds ${maxSecretsFixRounds(ctx)}); use BLOCKED for an environment/tooling/external blocker`);
  }
  const prev = sectionValue(ctx, dir, 'execution', 'state');
  setRunValue(ctx, id, 'execution', 'state', outcome);
  led(ctx, id, 'terminate', prev, outcome, `reason: ${reason}; evidence: ${evidence}`);
  metricsRun(ctx, id, asciiLower(outcome));
  statusBlockUpdate(ctx, id, 'failed');
  trackerSync(ctx, id, 'parked');
  ctx.out(`run terminated: ${id} ${outcome}\n`);
  return 0;
}

// ---- archive ------------------------------------------------------------------------------------------------------------------------

/** The last lines of a program's error output, at most 400 characters, as `: <text>` ('' when it said nothing). @param {Buffer} b */
function tail(b) {
  const s = b.toString('utf8').trim().split(/\r?\n/).slice(-3).join(' | ');
  return s === '' ? '' : `: ${s.length > 400 ? `...${s.slice(-400)}` : s}`;
}

/** `[ -L P ]` @param {string} p */
function isLink(p) { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } }

/**
 * Where `tar` runs and how it is told the archive file (A263). Off Windows: the absolute FILE and the caller's working folder, exactly as before. On win32 a GNU `tar` (Git for Windows
 * puts its own first on PATH) reads `C:/...` as `host:file` and cannot find a host `C`; the archive name is then relative and tar runs in the archive's own folder (`-C` takes a drive path
 * everywhere). @param {string} file absolute @param {string} cwd the caller's working folder @param {string} [platform] @returns {{ file: string, cwd: string }}
 */
export function tarSpec(file, cwd, platform = process.platform) {
  if (platform !== 'win32') return { file, cwd };
  const at = file.lastIndexOf('/');
  return { file: file.slice(at + 1), cwd: file.slice(0, at) };
}

/**
 * A417 (issue 410 AC-1): the entries of the archive of a run folder, relative to its parent (`<ID>`, `<ID>/LEDGER.log`, ...): every folder and file except what ARCHIVE_LIST
 * (tarlite.mjs, the list the retro reader agrees on) leaves out (`scratch/`, images and videos under `reviews/`). A link is listed as itself and never followed.
 * @param {string} runPath @returns {string[]}
 */
export function archiveEntries(runPath) {
  const base = path.basename(runPath);
  /** @type {string[]} */ const out = [base];
  const walk = (/** @type {string} */ abs, /** @type {string} */ rel) => {
    let names = [];
    try { names = readdirSync(abs).sort(byCodePoint); } catch { return; }
    for (const n of names) {
      const r = rel === '' ? n : `${rel}/${n}`;
      if (archiveSkips(r)) continue;
      out.push(`${base}/${r}`);
      let st = null;
      try { st = lstatSync(`${abs}/${n}`); } catch { continue; }
      if (st.isDirectory()) walk(`${abs}/${n}`, r);
    }
  };
  walk(runPath, '');
  return out;
}

/**
 * A422 (issue 434): the entries of `archiveEntries` copied into STAGE (`<STAGE>/<ID>/...`, a link copied as a link), for a tar that cannot take the list: the Windows tar
 * (`C:\Windows\System32\tar.exe`, bsdtar 3.8.9) reads the `-T` names in the ANSI code page and cannot open a non-ASCII name (`tar: : Couldn't visit directory`), whatever LC_ALL
 * says, while it walks a folder with the wide-character calls. @param {string} runPath @param {string} stage
 */
export function stageEntries(runPath, stage) {
  const parent = path.dirname(runPath);
  for (const e of archiveEntries(runPath)) {
    const from = path.join(parent, e); const to = path.join(stage, e);
    const st = lstatSync(from);
    if (st.isDirectory()) mkdirSync(to, { recursive: true });
    else if (st.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
    else copyFileSync(from, to);
  }
}

/**
 * `archive_run ID RUNDIR` (A200): a compressed copy of the run's records under <main tree>/.agents/local/archive/<ID>/, the newest archive.keep runs kept.
 * @param {Context} ctx @param {string} id @param {string} runPath @param {string} [platform]
 */
export function archiveRun(ctx, id, runPath, platform = process.platform) {
  let keep = ctx.config().get('archive.keep', '10');
  if (keep === '' || /[^0-9]/.test(keep)) keep = '10';
  const kept = Number(keep);
  if (!(kept > 0)) return;
  if (!isDir(runPath)) return;
  const root = `${ctx.sharedMain()}/.agents/local/archive`;
  for (const p of [path.dirname(root), root, `${root}/${id}`]) if (isLink(p)) fail(`refusing to archive under ${p}: it is a symlink; the run is kept`);
  try { mkdirSync(`${root}/${id}`, { recursive: true }); } catch { fail(`could not create ${root}/${id}; the run is kept`); }
  const stamp = now().iso.replace(/[-:]/g, '');
  const file = `${root}/${id}/${id}-${stamp}.tar.gz`;
  const stage = `${root}/${id}/.stage-${stamp}`;
  const old = process.umask(0o077);
  let ok = false; let why = '';
  try {
    const spec = tarSpec(file, ctx.cwd, platform);
    /** @type {{ status: number, stderr: Buffer }} */ let a;
    if (platform === 'win32') {
      // A422: on Windows the kept entries are copied into a private folder that tar walks itself (the folder holds exactly the list; non-ASCII names survive)
      try { stageEntries(runPath, stage); } catch (e) { why = `; staging the records failed: ${e instanceof Error ? e.message : String(e)}`; }
      a = why !== '' ? { status: 1, stderr: Buffer.alloc(0) } : proc.run('tar', ['-czf', spec.file, '-C', stage, '--', path.basename(runPath)], { cwd: spec.cwd, env: { ...ctx.childEnv(), COPYFILE_DISABLE: '1' }, stdio: ['ignore', 'ignore', 'pipe'] });
    } else {
      // A417: the names come on stdin, NUL-separated, without recursion: the list leaves out what ARCHIVE_LIST skips (build copies and screenshots), never the ledger; no macOS
      // AppleDouble (._) copies of extended attributes either
      const list = Buffer.from(`${archiveEntries(runPath).join('\0')}\0`, 'utf8');
      a = proc.run('tar', ['-czf', spec.file, '-C', path.dirname(runPath), '--null', '--no-recursion', '-T', '-'], { cwd: spec.cwd, env: { ...ctx.childEnv(), COPYFILE_DISABLE: '1' }, input: list, stdio: ['pipe', 'ignore', 'pipe'] });
    }
    const t = a.status === 0 ? proc.run('tar', ['-tzf', spec.file], { cwd: spec.cwd, env: ctx.childEnv(), stdio: ['ignore', 'ignore', 'pipe'] }) : a;
    ok = t.status === 0;
    // A422 (issue 434): what tar said is kept for the message, so a failure on another platform can be read from its log
    if (!ok && why === '') why = `; tar ${t === a ? '-c' : '-t'} exit ${t.status}${tail(t.stderr)}`;
  } finally { process.umask(old); rmSync(stage, { recursive: true, force: true }); }
  if (!ok) { rmSync(file, { force: true }); fail(`could not archive the records of ${id} into ${root}/${id}${why}; the run is kept (set archive.keep: 0 to skip the archive)`); }
  // keep the newest archive.keep run folders (by last write), whichever task they belong to
  let names = [];
  try { names = readdirSync(root); } catch { /* none */ }
  const timed = names.map((n) => { let t = 0; try { t = statSync(`${root}/${n}`).mtimeMs; } catch { /* gone */ } return { n, t }; }).sort((x, y) => y.t - x.t || (x.n < y.n ? -1 : 1));
  timed.forEach((e, i) => {
    if (i + 1 <= kept) return;
    if (/[^A-Za-z0-9._-]/.test(e.n) || e.n === '' || e.n === '.' || e.n === '..') return;
    if (isDir(`${root}/${e.n}`) && !isLink(`${root}/${e.n}`)) rmSync(`${root}/${e.n}`, { recursive: true, force: true });
  });
  ctx.out(`evidence archived: .agents/local/archive/${id}/${path.basename(file)} (the newest ${keep} runs are kept)\n`);
}

// ---- cleanup ------------------------------------------------------------------------------------------------------------------------

const SB_KEYS = 'run type class stage event updated branch start_commit runtime session question answer park failure pr ci delivered_commit estimate duration tokens look_at known_issues codex_sandbox'.split(' ');
const reStatusKey = new RegExp(`^- (${SB_KEYS.join('|')}): `);

/** `sb_strip ID` over a text: the status section of the task, when it is only the control plane's own block. @param {string} id @param {string} text */
function sbStrip(id, text) {
  const line = textLines(text);
  const bg = `<!-- PROOFLINE-STATUS:BEGIN:${id} -->`; const en = `<!-- PROOFLINE-STATUS:END:${id} -->`;
  const blank = /^[ \t\n\v\f\r]*$/;
  /** @type {string[]} */ const out = [];
  let done = false;
  for (let i = 0; i < line.length; i++) {
    if (!done && line[i] === '## Proofline Status') {
      let j = i + 1;
      while (j < line.length && blank.test(line[j])) j++;
      if (j < line.length && line[j] === bg) {
        let k = j + 1;
        while (k < line.length && line[k] !== en) k++;
        let ok = k < line.length;
        for (let m = j + 1; ok && m < k; m++) if (!blank.test(line[m]) && !reStatusKey.test(line[m])) ok = false;
        if (ok) { i = k; done = true; continue; }
      }
    }
    out.push(line[i]);
  }
  return out.join('\n').replace(/\n+$/, ''); // a command substitution drops the trailing newlines
}

/** `sb_block_only TREE PATH ID`: the tracked file differs from HEAD only by task ID's own status block. @param {Context} ctx @param {string} tree @param {string} p @param {string} id */
export function sbBlockOnly(ctx, tree, p, id) {
  const run = (/** @type {string[]} */ a) => hgit(ctx, tree, a);
  if (run(['ls-files', '--error-unmatch', '--', p]).status !== 0) return false;
  if (!isFile(`${tree}/${p}`)) return false;
  const head = run(['show', '--no-ext-diff', '--no-textconv', `HEAD:${p}`]);
  const cur = readFileSync(`${tree}/${p}`, 'latin1');
  return sbStrip(id, cur) === sbStrip(id, head.stdout.toString('latin1'));
}

/** `eco_union worktree_deps.folders` over ecosystems.json. @param {Context} ctx */
export function worktreeDepFolders(ctx) {
  /** @type {string[]} */ const out = [];
  for (const f of ecosystemRows(ctx) ?? []) if (f[0] !== '*' && f[1] === 'worktree_deps.folders' && f[2] !== undefined && !out.includes(f[2])) out.push(f[2]);
  return out;
}

/**
 * Windows (A263): a folder that is the current directory of a running process cannot be removed, and this process was started in the worktree it is about to remove (`git worktree
 * remove` answered "Permission denied", the worktree stayed). Before the removal the process moves to the main tree, but only when its current directory is DIR or inside it; off Windows
 * nothing happens (a POSIX process may remove its own current directory). @param {string} dir @param {string} main @param {string} [platform] @param {(() => string)} [cwd] @param {(p: string) => void} [chdir]
 */
export function leaveFolder(dir, main, platform = process.platform, cwd = () => realpathPosix(process.cwd()), chdir = (/** @type {string} */ p) => process.chdir(p)) {
  if (platform !== 'win32') return false;
  try {
    const here = posixForm(cwd(), platform);
    if (!samePath(here, dir, platform) && inside(posixForm(dir, platform), here, platform) === null) return false;
    chdir(main);
    return true;
  } catch { return false; }
}

/**
 * `cleanup_worktree ID TERMINAL` (A169). The worktree of a delivered run is removed only when the merge is proved: IN PROCESS by the delivery code that
 * calls `cleanupRun` with `mergeProved` after its own proof (a pull request seen merged, or git), or by a `batch/merged.tsv` row of this run that is not
 * older than the nonce of this delivery's summary. There is no file, flag, lock or environment value that says "merged" (A215).
 * @param {Context} ctx @param {string} id @param {boolean} terminal @param {boolean} [mergeProved] @param {string} [source] the run's recorded tracker source (`<tracker> <url>`, A395), '' for none
 */
function cleanupWorktree(ctx, id, terminal, mergeProved = false, source = '', branch = { task: '', canonical: '' }) {
  const main = ctx.sharedMain();
  if (terminal || main === ctx.root) return;
  let p;
  try { p = realpathPosix(ctx.root); } catch { return; }   // A263: the real path in the stored form (off Windows `realpathSync`, as before)
  if (!samePath(p, `${main}/.agents/local/worktrees/${id}`)) return;
  const delivered = `${ctx.root}/.agents/local/deliver/${id}/SUMMARY.md`;
  let from = '0';
  try { if (statSync(delivered).size > 0) { const m = /^nonce: ([0-9]*)-/m.exec(readFileSync(delivered, 'latin1')); from = m ? m[1] : '0'; } } catch { /* none */ }
  if (from === '' || /[^0-9]/.test(from)) from = '0';
  let merged = mergeProved;
  if (!merged) {
    const t = fileText(ctx, `${main}/.agents/local/batch/merged.tsv`);
    merged = t !== null && textLines(t).some((l) => { const f = l.split('\t'); return f[0] === id && Number(f[2]) + 0 >= Number(from) + 0; });
  }
  if (!merged) { ctx.out(`note: the worktree ${p} is kept: no merge of ${id} is on record\n`); return; }
  try { for (const r of readdirSync(`${p}/.agents/runs`).sort(byCodePoint)) if (isDir(`${p}/.agents/runs/${r}`)) { ctx.out(`note: the worktree ${p} is kept: it still holds the run ${r}\n`); return; } } catch { /* no runs folder */ }
  let list = [];
  const copied = fileText(ctx, `${p}/.agents/local/worktree-copied`);
  if (copied !== null) list = textLines(copied);
  const st = hgit(ctx, p, ['status', '--porcelain', '--ignore-submodules=all', '--ignored', '--untracked-files=all']);
  if (st.status !== 0) { ctx.out(`note: the worktree ${p} is kept: git status failed\n`); return; }
  // A248: status runs with submodules ignored (it would start git in each one, which reads the submodule's own configuration and runs its filter drivers), so a checked out submodule keeps the worktree
  const sm = populatedGitlinks(ctx, p);
  if (sm.length > 0) { ctx.out(`note: the worktree ${p} is kept: it holds a checked out submodule (${sm[0]}), which is not inspected here\n`); return; }
  let extra = textLines(st.stdout.toString('latin1')).map((l) => l.slice(3)).filter((l) => !l.startsWith('.agents/runs/') && !l.startsWith('.agents/local/') && !list.includes(l));
  if (extra.length > 0) extra = extra.filter((q) => !sbBlockOnly(ctx, p, q, id));
  // A498: the control plane's own copy of an untracked runtime settings file is not committed; while it equals the main tree's file it holds nothing of the user's
  extra = extra.filter((q) => { if (!COPIED.includes(q)) return true; try { return !readFileSync(`${p}/${q}`).equals(readFileSync(`${main}/${q}`)); } catch { return true; } });
  // A395: the local task copy of THIS tracker-sourced run (isTaskCopy: in tasks.dir, named like the task, its recorded source the run's, ignored by start's own exclude
  // line) is the run's transcript of the issue, not work of the user's (it kept every merged tracker run's worktree before). Any other ignored file (an .env, notes, a
  // copy a `!` line un-ignores) still keeps the worktree. The copy is retired only once nothing else keeps it: removed when unchanged, else moved out first.
  const copies = source === '' ? [] : extra.filter((q) => isTaskCopy(ctx, q, id, source));
  extra = extra.filter((q) => !copies.includes(q));
  for (const f of worktreeDepFolders(ctx)) extra = extra.filter((x) => !x.startsWith(`${f}/`) && x !== f);
  if (extra.length > 0) { ctx.out(`note: the worktree ${p} is kept: it holds files git does not track (not removed): ${extra.slice(0, 3).map((x) => `${x} `).join('')}\n`); return; }
  for (const q of copies) {
    const said = retireCopy(ctx, id, q);
    if (said.startsWith('warning:')) { ctx.out(`note: the worktree ${p} is kept: ${said.slice('warning: '.length)}`); return; }
    if (said.includes('was moved')) ctx.out(said);
  }
  leaveFolder(p, main);
  const rm = hgit(ctx, main, ['worktree', 'remove', '--force', p], { cwd: main, stdio: ['ignore', 'ignore', 'ignore'] });
  const pr = rm.status === 0 ? hgit(ctx, main, ['worktree', 'prune'], { cwd: main, stdio: ['ignore', 'pipe', 'pipe'] }) : null;
  if (rm.status === 0) { try { rmSync(entryRecordPath(main, id), { force: true }); } catch { /* none */ } }   // A263: the record of its git folder goes with it
  if (rm.status === 0 && pr && pr.status === 0) ctx.out(`worktree removed: ${id}\n`);
  else ctx.out(`note: the worktree ${p} could not be removed; agent.sh worktree-remove ${id} in the main working tree does it\n`);
  if (rm.status === 0) dropMergedBranch(ctx, main, id, branch.task, branch.canonical);
}

/**
 * A396: after the merge of a run in its worktree is proved and the worktree is gone, its local task branch goes too when every commit of it is on the canonical branch
 * (`git merge-base --is-ancestor <tip> <canonical>`, then the safe `git branch -d`, never forced; git refuses a branch checked out in a worktree). Left behind, it made
 * `agent.sh branch` refuse the next run of the same task. A squash or rebase merge leaves commits the canonical branch lacks: the branch stays and the note names the command
 * to run once the merge is verified on the pull request. Never throws.
 * @param {Context} ctx @param {string} main @param {string} id @param {string} tb @param {string} canonical
 */
function dropMergedBranch(ctx, main, id, tb, canonical) {
  if (tb === '' || tb === 'PENDING' || canonical === '' || canonical === 'PENDING' || !/^[A-Za-z0-9._/-]+$/.test(tb) || tb.startsWith('-') || !/^[A-Za-z0-9._/-]+$/.test(canonical) || tb === canonical) return;
  try {
    // the worktree that was the working folder is gone: git runs in the main tree
    const g = (/** @type {string[]} */ a) => hgit(ctx, main, a, { cwd: main });
    const at = (/** @type {string} */ b) => { const r = g(['rev-parse', '-q', '--verify', `refs/heads/${b}`]); return r.status === 0 ? r.stdout.toString('latin1').trim() : ''; };
    const tip = at(tb);
    if (tip === '' || at(canonical) === '') return;
    const kept = `note: the local branch ${tb} of ${id} is kept`;
    if (g(['merge-base', '--is-ancestor', tip, `refs/heads/${canonical}`]).status !== 0) {
      ctx.out(`${kept}: it holds commits ${canonical} lacks (a squash or rebase merge, or ${canonical} is not up to date here). Once you have verified on the pull request that it is merged: git branch -D ${tb}\n`);
      return;
    }
    if (g(['branch', '-d', tb]).status === 0) ctx.out(`branch removed: ${tb} (every commit of it is on ${canonical})\n`);
    else ctx.out(`${kept}: git branch -d refused it (checked out somewhere, or not merged into its upstream); once the merge is verified: git branch -D ${tb}\n`);
  } catch { /* a courtesy */ }
}

/**
 * The file list of the leftover note: the first five in code-point order (A400: never the platform's readdir order), or `empty`.
 * @param {string[]} files posix-form paths relative to the leftover folder @returns {string}
 */
export function leftoverFiles(files) { return files.length > 0 ? [...files].sort(byCodePoint).slice(0, 5).join(' ') : 'empty'; }

/**
 * A396: the files of this run that a role wrote into the MAIN tree's `.agents/runs/<ID>/` while the run lived in its worktree (a real trial: the verifier wrote VERIFY.md
 * there by an absolute path; the hook refuses that since A396). The folder is this run's leftover only when it is provably not anything else: a plain folder named by
 * the run's id, without RUN.yaml (not a run, A344), holding only plain files and folders (no link), none of them tracked by git. It is moved, never deleted, to
 * <main>/.agents/local/archive/<ID>/leftover-<time>/; anything else stays and is named. Never throws.
 * @param {Context} ctx @param {string} id
 */
function retireMainLeftover(ctx, id) {
  const main = ctx.sharedMain();
  if (main === ctx.root) return;
  const d = `${main}/.agents/runs/${id}`;
  try { if (!lstatSync(d).isDirectory()) return; } catch { return; }
  const keep = (/** @type {string} */ why) => ctx.out(`note: ${d} is kept (${why}); it is not a run of ${id} (no RUN.yaml) and blocks a later start of ${id}: look at it, then move it out of .agents/runs\n`);
  if (isFile(`${d}/RUN.yaml`)) return;
  /** @type {string[]} */ const files = [];
  /** @param {string} rel @returns {boolean} */
  const walk = (rel) => {
    let names = [];
    try { names = readdirSync(rel === '' ? d : `${d}/${rel}`); } catch { return false; }
    for (const n of names) {
      const r = rel === '' ? n : `${rel}/${n}`;
      let st;
      try { st = lstatSync(`${d}/${r}`); } catch { return false; }
      if (st.isDirectory()) { if (!walk(r)) return false; } else if (st.isFile()) files.push(r); else return false;
    }
    return true;
  };
  if (!walk('')) { keep('it holds a link or an entry that cannot be read'); return; }
  const tracked = git(ctx, ['-C', main, 'ls-files', '--', `.agents/runs/${id}`]);
  if (tracked.status !== 0 || tracked.out.trim() !== '') { keep(tracked.status !== 0 ? 'git ls-files failed' : 'git tracks a file in it'); return; }
  const to = `${main}/.agents/local/archive/${id}/leftover-${now().iso.replace(/[-:]/g, '')}`;
  try {
    for (const p of [`${main}/.agents/local`, `${main}/.agents/local/archive`, `${main}/.agents/local/archive/${id}`]) if (isLink(p)) { keep(`${p} is a symlink`); return; }
    if (existsSync(to)) { keep(`${to} exists`); return; }
    mkdirSync(path.dirname(to), { recursive: true });
    renameSync(d, to);
  } catch { keep('it could not be moved'); return; }
  ctx.out(`note: .agents/runs/${id} in the main tree (${leftoverFiles(files)}), files of this run written outside its worktree, was moved to .agents/local/archive/${id}/${path.basename(to)}/\n`);
}

/**
 * `cleanup_run ID`.
 * @param {Context} ctx @param {string} id
 */
export function cleanupRun(ctx, id, mergeProved = false) {
  requireRun(ctx, id);
  const dir = runDir(ctx, id);
  requireLead(ctx);
  if (isLink(dir) || path.dirname(dir) !== `${ctx.root}/.agents/runs`) fail(`refusing to remove ${dir}: not a plain run directory`);
  const state = sectionValue(ctx, dir, 'execution', 'state');
  const term = state === 'FAILED' || state === 'BLOCKED';
  { const mark = ctx.chunks.length; try { rulesCommand(ctx, ['tally']); } catch { /* the counter is a courtesy */ } ctx.chunks.length = mark; }
  if (term) {
    verifySeal(ctx, id, dir);
    // A390: a tracker-state row (the tracker step of terminate) is a note, not a lifecycle transition
    const rows = ledgerRows(ctx, dir, /^/).filter((r) => r.event !== 'hook' && r.event !== 'hook-timeout' && r.event !== 'tracker-state');
    const last = rows.pop();
    const ok = last !== undefined && (last.event === 'terminate' || last.event === 'knowledge-done') && ledgerRows(ctx, dir, 'terminate').length > 0;
    if (!ok) fail(`cleanup of a ${state} run requires its ledgered terminate transition: ${id}`);
  } else {
    if (sectionValue(ctx, dir, 'handoff', 'state') !== 'DONE') fail(`cleanup requires handoff DONE (or a FAILED/BLOCKED run): ${id}`);
    const base = sectionValue(ctx, dir, 'repository', 'base_sha');
    if (base !== headSha(ctx)) {
      // Delivered: the commit moved HEAD past base_sha; task paths are measured from base_sha
      if (!isAncestor(ctx, base, 'HEAD')) fail(`cleanup blocked: HEAD does not descend from the run's base_sha ${base}`);
      ctx.ctpBase = base;
      quietly(ctx, () => { must(freshness(ctx, id)); must(verifyHandoff(ctx, id, true)); must(verifyKnowledgeScope(ctx, id)); });
      const owned = taskOwnedPaths(ctx, dir).map(([p]) => p);
      if (owned.length > 0) {
        const dirty = git(ctx, ['status', '--porcelain', '--untracked-files=all', '--', ...owned]).out.replace(/\n+$/, '');
        if (dirty !== '') fail(`cleanup blocked: task-owned changes are not committed exactly: ${dirty.split('\n').map((x) => `${x} `).join('').replace(/ $/, '')}`);
      }
    } else {
      quietly(ctx, () => { must(freshness(ctx, id)); must(verifyHandoff(ctx, id, true)); });
    }
    if (sectionKeyPresent(ctx, dir, 'completion_report', 'required')) {
      quietly(ctx, () => verifyCompletionReport(ctx, id));
    }
  }
  // A116: the run's per-run assignments directory goes with it; guard before any removal so a refusal leaves both.
  const adir = `${ctx.root}/.agents/local/assignments/${id}`;
  for (const p of [`${ctx.root}/.agents/local`, `${ctx.root}/.agents/local/assignments`]) if (isLink(p)) fail(`refusing to remove assignments under ${p}: it is a symlink`);
  if (existsSync(adir) || isLink(adir)) { if (isLink(adir) || !isDir(adir)) fail(`refusing to remove ${adir}: not a plain assignments directory`); }
  // A390 (review REV-1): a FAILED or BLOCKED run is never delivered: its cleanup sends the issue back to todo, reopened when closed, before its records go (a DONE run may
  // have been merged by hand, so it is left alone); a failure is a warning
  if (term && !mergeProved) trackerSync(ctx, id, 'abandon', { dir });
  const rs = recordedSource(fileText(ctx, `${dir}/TASK.md`) ?? ''); // A395: read before the run goes (its worktree's task copy is told by it)
  const source = rs !== null && rs.tracker !== 'markdown' ? `${rs.tracker} ${rs.url}` : '';
  const branch = { task: sectionValue(ctx, dir, 'repository', 'task_branch'), canonical: sectionValue(ctx, dir, 'repository', 'canonical_branch') }; // A396: read before the run goes
  // A426 (#423 AC-5, AC-6): read before the run goes: the lead's import folders start recorded, and the path of the run's task copy
  const imports = ledgerRows(ctx, dir, 'import-scratch').map((r) => /(?:^| )path=(\S+)/.exec(r.detail)?.[1] ?? '').filter((p) => p !== '');
  const copyPath = sectionValue(ctx, dir, 'task_source', 'path');
  archiveRun(ctx, id, dir);
  const marker = `${ctx.root}/${ctx.config().get('active_run_file', '.agents/local/ACTIVE_RUN')}`;
  if (isFile(marker) && textLines(fileText(ctx, marker) ?? '').filter((l) => !/^[ \t\n\v\f\r]*$/.test(l)).join('\n') === id) writeFileSync(marker, '');
  if (isDir(adir)) { try { rmSync(adir, { recursive: true, force: true }); } catch { fail(`could not remove ${adir}; the run is kept, retry cleanup`); } }
  rmSync(dir, { recursive: true, force: true });
  ctx.forget('file:');
  ctx.out(`run cleaned up: ${id} (runtime artifacts and .agents/local/assignments/${id} removed; ACTIVE_RUN cleared)\n`);
  // A357: folders under .agents/runs that hold nothing at all (an empty scratch folder of a role) go with the run
  const empty = pruneEmptyRunFolders(`${ctx.root}/.agents/runs`);
  if (empty.length > 0) ctx.out(`removed empty run folders: ${empty.join(' ')}\n`);
  for (const rel of [...new Set(imports)]) ctx.out(removeImportFolder(ctx, rel, id));
  // A426 (#423 AC-6): a delivered tracker run (its merge proved by the delivery code) worked in the main working tree retires its local task copy as the worktree path does
  // (A395): removed when its bytes are the ones start recorded, else moved to .agents/local/task-copies/ with a note. A run cleaned up without a proven merge (declined,
  // FAILED or BLOCKED) keeps it: its issue stays open and the next start of the issue retires it.
  if (mergeProved && !term && source !== '' && ctx.sharedMain() === ctx.root && copyPath !== '' && isTaskCopy(ctx, copyPath, id, source)) {
    const said = retireCopy(ctx, id, copyPath);
    if (said.includes('was moved') || said.startsWith('warning:')) ctx.out(said);
  }
  retireMainLeftover(ctx, id);
  cleanupWorktree(ctx, id, term, mergeProved, source, branch);
  return 0;
}

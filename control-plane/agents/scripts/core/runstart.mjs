// @ts-check
// Stage 4, package 4B: `start`. The task adapter (markdown import, status, create) is the built-in one of core/adapters (a project script of the same name wins, A216).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bytes } from './config.mjs';
import { dbSnapshot, dbBaselineFile } from './dbguard.mjs';
import { fail, unsupported } from './errors.mjs';
import { excludeLocalFile } from './git.mjs';
import { copyName, isTaskCopy, recordCopy, retireCopy } from './taskcopy.mjs';
import { requireLead } from './approve.mjs';
import { batchApproval, sharedDirOf } from './approvals.mjs';
import { sha256, sha256File } from './hash.mjs';
import { findImportFolder } from './importscratch.mjs';
import { batchMember } from './next.mjs';
import { testCmdPin } from './testmeasure.mjs';
import { ecoPin } from './testreview.mjs';
import { led, readStdin } from './lifeutil.mjs';
import { isFile } from './paths.mjs';
import { byCodePoint, notRunRelative } from './pathin.mjs';
import { runTaskAdapter, userScript } from './adapters/index.mjs';
import { sectionValue, textLines, validTaskId } from './records.mjs';
import { activeRun, openRuns, runDir } from './runs.mjs';
import { statusBlockUpdate } from './statusblock.mjs';
import { TRACKERS, trackerSync } from './trackersync.mjs';
import { MCP_WAIT } from './adapters/mcp.mjs';
import { keptSource } from './adapters/lib.mjs';
import { isMcp } from './mcpsource.mjs';
import { latin1Buf } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** A byte string as an argument for a child (the bytes must be UTF-8). @param {string} s */
export function toArg(s) {
  const back = Buffer.from(s, 'latin1').toString('utf8');
  if (bytes(back) !== s) throw unsupported('argument is not UTF-8');
  return back;
}

/** `db_guard_baseline ID`: the database files as they are when the run starts. @param {Context} ctx @param {string} id */
export function dbGuardBaseline(ctx, id) {
  const f = dbBaselineFile(ctx, id);
  try {
    mkdirSync(path.dirname(f), { recursive: true });
    const rows = dbSnapshot(ctx);
    writeFileSync(`${f}.tmp`, latin1Buf(rows.length === 0 ? '' : `${rows.join('\n')}\n`));
    renameSync(`${f}.tmp`, f);
  } catch { /* best effort, like the shell */ }
}

/**
 * A task adapter call: stderr goes to the user, stdout is returned (and shown unless `capture`). `keep` is the recorded tracker source the markdown create and import keep
 * (A394). @param {Context} ctx @param {string[]} args @param {boolean} capture @param {string} [keep]
 */
function adapterRun(ctx, args, capture, keep = '') {
  const r = runTaskAdapter(ctx, 'markdown', args, { keepSource: keep }) ?? { status: 127, stdout: Buffer.alloc(0), stderr: Buffer.from('markdown task adapter is missing\n') };
  const out = r.stdout.toString('latin1');
  if (r.stderr.length) ctx.err(r.stderr.toString('latin1'));
  if (!capture && out !== '') ctx.out(out);
  return { status: r.status, out: out.replace(/\n+$/, '') };
}

/**
 * A395: a new run of a tracker task whose earlier run ended (delivered, parked, cancelled) finds that run's local task copy still in tasks.dir (A389 keeps it on disk,
 * ignored); the markdown create would refuse the task ("task file already exists") and the issue could never be run again. Only exactly such a copy (isTaskCopy of
 * taskcopy.mjs: the place, the name, a regular file, this start's recorded source, ignored by start's own exclude line) is retired: removed when unchanged since its run
 * started, else moved to .agents/local/task-copies/ (retireCopy, never a throw). Anything else stays, and the create refuses as before.
 * @param {Context} ctx @param {string} tasks tasks.dir @param {string} id @param {string} keep the recorded source of this start (`<tracker> <url>`)
 */
function dropStaleCopies(ctx, tasks, id, keep) {
  const td = `${ctx.root}/${Buffer.from(tasks, 'latin1').toString('utf8')}`;
  /** @param {string} d */
  const list = (d) => { try { return readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  /** @type {string[]} */ const found = [];
  for (const e of list(td)) {
    if (e.isFile() && copyName(e.name, id)) found.push(`${tasks}/${e.name}`);
    if (e.isDirectory()) for (const f of list(`${td}/${e.name}`)) if (f.isFile() && copyName(f.name, id)) found.push(`${tasks}/${e.name}/${f.name}`);
  }
  for (const rel of found.sort(byCodePoint)) if (isTaskCopy(ctx, rel, id, keep)) ctx.err(retireCopy(ctx, id, rel));
}

/** A395: the task id form of an issue of each built-in tracker (a local T-<n> task is never one). @type {Record<string, RegExp>} */
const TRACKER_KEY = { github: /^GH-[0-9]+$/, gitlab: /^GL-[0-9]+$/, jira: /^(?!T-[0-9]+$)[A-Z][A-Z0-9_]*-[0-9]+$/, linear: /^(?!T-[0-9]+$)[A-Z][A-Z0-9]*-[0-9]+$/ };

/** @param {string} s a path or an adapter name that goes into RUN.yaml */
function plainValue(s) {
  if (/[\x00-\x1f\x7f"\\]/.test(s)) fail('refusing to record a task path or adapter name with a control character, a quote or a backslash');
  return s;
}

/** `start_run ID [--title TITLE] [--task-file PATH]` @param {Context} ctx @param {string[]} argv */
export function startRun(ctx, argv) {
  requireLead(ctx);
  const id = bytes(argv[0] ?? '');
  if (id === '') fail('usage: agent.sh start <TASK-ID> [--title TITLE] [--task-file PATH | --batch-copy]');
  if (!validTaskId(id)) fail(`invalid task id: ${id}`);
  if (/^[^A-Za-z0-9]/.test(id) || id.includes('..')) fail(`invalid task id: ${id}`);
  let title = ''; let file = ''; let copy = false;
  const rest = argv.slice(1);
  while (rest.length > 0) {
    if (rest[0] === '--batch-copy') { copy = true; rest.splice(0, 1); continue; }
    if (rest.length < 2) fail('start option needs a value');
    const opt = rest[0]; const val = bytes(rest[1]);
    if (opt === '--title') title = val; else if (opt === '--task-file') file = val; else fail(`unknown start option: ${bytes(opt)}`);
    rest.splice(0, 2);
  }
  const dir = runDir(ctx, id);
  // A396: a folder without RUN.yaml is not a run (A344); say what it is and what to do, rather than "already exists"
  if (existsSync(dir) && !isFile(`${dir}/RUN.yaml`)) fail(`run already exists: ${id}: .agents/runs/${id} holds no RUN.yaml, so it is not a run but a leftover (a role wrote there from the wrong folder, or a cleanup was cut short; proofline doctor lists it). Look at what it holds, move it out of .agents/runs (or remove it), then start ${id} again`);
  if (existsSync(dir)) fail(`run already exists: ${id}`);
  const open = openRuns(ctx).join('\n');
  if (open !== '') {
    // inside an approved batch the task has a worktree of its own (A169): the lead must run the command there, not in the folder that holds another run (A225)
    const hint = batchMember(ctx, id) ? ` ${id} belongs to the approved batch: run this command from the task's own worktree, .agents/local/worktrees/${id} (agent.sh worktree-add ${id} makes it; agent.sh batch-next names it), not from this folder.` : '';
    fail(`another open run exists in this worktree: ${open}. A second run needs a worktree of its own: agent.sh worktree-add <TASK-ID> in the main working tree (night mode does it for every task, A169)${hint}`);
  }
  const active = activeRun(ctx);
  if (active !== '') {
    // A396: the marker of a terminated run stays until its cleanup; say how it ends
    const st = sectionValue(ctx, runDir(ctx, active), 'execution', 'state');
    if (st === 'FAILED' || st === 'BLOCKED') fail(`another active run exists: ${active} (terminated ${st}; it stays the active run until agent.sh cleanup ${active}, or agent.sh reopen ${active} continues it)`);
    fail(`another active run exists: ${active}`);
  }
  const adapter = ctx.config().get('tasks.adapter', 'markdown');
  const tasks = ctx.config().get('tasks.dir', '.agents/tasks');
  if (notRunRelative(tasks)) fail(`tasks.dir must be project-relative: ${tasks}`);
  const tmpd = mkdtempSync(`${tmpdir()}/agent-start.`);
  const tmp = `${tmpd}/task`;
  try {
    let taskPath;
    /** @type {string | null} issue #370: the body of the task is the local copy pulled when the approved batch was planned, not the tracker */
    let copied = null;
    /** @type {string | null} A426: the text start read on stdin, to find the import folder it came from */
    let stdinBody = null;
    /** A437 (issue 449): the task source the run records (RUN.yaml completion_report.adapter): the configured adapter, or markdown for a local task from free text */
    let source = adapter;
    if (!copy) {
      // a task of the approved batch that was pulled from a tracker starts from its approved copy only: other text (stdin, a task file) is text the user never approved
      const bd = sharedDirOf(ctx, 'batch');
      const listed = isFile(`${bd}/SUMMARY.md`) && textLines(readFileSync(`${bd}/SUMMARY.md`, 'latin1')).some((l) => l.startsWith(`- task copy ${id} sha256:`));
      if ((listed || isFile(`${bd}/tasks/${id}.md`)) && batchApproval(ctx) !== null) fail(`${id} is a task of the approved batch pulled from the tracker: start it with agent.sh start ${id} --batch-copy (the copy the approved summary lists); other task text is refused and nothing was started`);
    }
    if (copy) {
      if (file !== '') fail('--batch-copy and --task-file exclude each other');
      const bd = sharedDirOf(ctx, 'batch');
      const f = `${bd}/tasks/${id}.md`;
      if (!isFile(f)) fail(`no local copy of ${id} in the batch (.agents/local/batch/tasks/${id}.md): only a task of a batch planned from a tracker has one`);
      if (batchApproval(ctx) === null) fail(`the batch is not approved (or its summary changed): the local copy of ${id} starts a run only inside the approved batch`);
      const row = textLines(existsSync(`${bd}/tasks.tsv`) ? readFileSync(`${bd}/tasks.tsv`, 'latin1') : '').map((l) => l.split('\t')).find((r) => r[0] === id);
      const want = row?.[1] ?? '';
      const listed = textLines(readFileSync(`${bd}/SUMMARY.md`, 'latin1')).includes(`- task copy ${id} sha256:${want}`);
      if (want === '' || !listed || sha256File(f) !== want) fail(`the local copy of ${id} changed after the batch was planned (its sha256 is not the one the approved summary lists); nothing was started. Plan the batch again (agent.sh batch-plan --replace ...) to pull the issue anew`);
      copied = readFileSync(f, 'latin1');
    }
    if (file !== '') {
      const root = bytes(ctx.root);
      const rel = file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file.replace(/^\.\//, '');
      if (!rel.startsWith(`${tasks}/`)) fail(`task file must be under tasks.dir (${tasks}): ${file}`);
      if (rel.includes('..')) fail(`invalid task path: ${file}`);
      if (!isFile(`${ctx.root}/${Buffer.from(rel, 'latin1').toString('utf8')}`)) fail(`task file missing: ${file}`);
      const name = rel.slice(rel.lastIndexOf('/') + 1);
      if (!(name === `${id}.md` || (name.startsWith(`${id}-`) && name.endsWith('.md')))) fail(`task file name must start with ${id}: ${file}`);
      const imp = adapterRun(ctx, ['import', toArg(rel), tmp], false);
      if (imp.status !== 0) return imp.status;
      const head = textLines(readFileSync(tmp, 'latin1'))[0] ?? '';
      const m = /^# Task: ([^ ]*) .*/.exec(head);
      if ((m ? m[1] : '') !== id) fail(`task file ID does not match ${id}`);
      const st = adapterRun(ctx, ['status', id, 'in-progress', toArg(rel)], true);
      if (st.status !== 0) fail('could not move task to in-progress');
      taskPath = st.out;
    } else {
      let body;
      const local = /^T-[0-9]+$/.test(id);
      // A394 (review REV-1): an mcp task's text is only the read the lead returned (bound by its sha256), never a title and stdin; a local T-<n> task is unaffected
      if (copied === null && adapter === 'mcp' && title !== '' && !local) fail(`${id} is a task of the mcp source: start it with agent.sh start ${id} (no --title, no stdin); its text is the read returned with agent.sh mcp-result read ${id} --file <file>. Nothing was started`);
      if (copied !== null) body = copied;
      else if (adapter === 'mcp' && !local && isMcp(ctx)) {
        // A394 (issue #378 AC-1, AC-2): the task text is the read the lead returned through the MCP tool, never stdin; with none yet the request is printed and the
        // command waits (MCP_WAIT): no run is started and nothing is called
        const r = runTaskAdapter(ctx, 'mcp', ['import', id, tmp]) ?? { status: 127, stdout: Buffer.alloc(0), stderr: Buffer.from('the mcp task adapter is missing\n') };
        if (r.stdout.length) ctx.out(r.stdout.toString('latin1'));
        if (r.stderr.length) ctx.err(r.stderr.toString('latin1'));
        if (r.status === MCP_WAIT || r.status === 3) return r.status;
        if (r.status !== 0) fail(`${id}: the stored MCP read was refused (above); nothing was started`);
        body = readFileSync(tmp, 'latin1');
      }
      else { body = readStdin(ctx); stdinBody = body; }
      // A394 (bug fix, every tracker): the recorded source of the import (the batch copy, the stored MCP read, or the tracker import the lead pipes on stdin, never an
      // mcp source from stdin) stays the first Source line of the run's TASK.md, so the tracker sync, task-op and the adapters' run guard find their issue
      const keep = adapter === 'mcp' && copied === null && local ? '' : keptSource(adapter, body, id);
      writeFileSync(tmp, latin1Buf(body));
      if (title === '') { const m = /^# Task: [^ ]* — (.*)$/.exec(Buffer.from(textLines(body)[0] ?? '', 'latin1').toString('utf8')); title = m ? bytes(m[1]) : ''; }
      if (title === '') { ctx.out('MISSING title\n'); return 3; }
      if (keep !== '') dropStaleCopies(ctx, tasks, id, keep);
      // A395: an issue key of the tracker started from text that lost the import's Source line (a hand-written or rewritten body) is a run the tracker never hears of
      // (no state, no report comment, no close): said once, the run still starts (a local task may use the same key form)
      if (keep === '' && copied === null && Object.hasOwn(TRACKER_KEY, adapter) && TRACKER_KEY[adapter].test(id)) ctx.err(`note: ${id} was started without the recorded ${adapter} source (the first line under ## Context of the text on stdin is not the import's "Source: ${adapter} <url>" line), so the issue state is never changed for this run (no in-progress, done, close or reopen); to link it, clean the run up and start it again from the text of: node .agents/scripts/proofline-core.mjs cli task-adapter ${adapter} import ${id} <file>\n`);
      // A437 (issue 449): a local task (not the key form of the tracker) started from free text while tasks.adapter is a built-in tracker has no issue behind it: the run
      // records markdown as its task source, so its status blocks and its completion report go to its task file instead of being refused for an issue it never had
      if (keep === '' && copied === null && TRACKERS.includes(adapter) && userScript(ctx.controlRoot, adapter) === '' && !TRACKER_KEY[adapter].test(id)) source = 'markdown';
      const cr = adapterRun(ctx, ['create', id, toArg(title), tmp], true, keep);
      if (cr.status !== 0) { ctx.out(`${cr.out}\n`); return cr.status; }
      taskPath = cr.out;
      const imp = adapterRun(ctx, ['import', taskPath, tmp], false, keep);
      if (imp.status !== 0) fail('created task could not be imported');
    }
    plainValue(taskPath); plainValue(adapter);
    // A389 (issue #376): the task file of a tracker-sourced run (the approved batch copy, or a tracker task imported on stdin) is a local copy of the issue, not
    // project content: it stays on disk, untracked and ignored, so the delivery commit (git add -A) never takes it. A markdown-source task stays tracked.
    if (file === '' && (copied !== null || source !== 'markdown')) {
      const why = excludeLocalFile(ctx, taskPath);
      if (why !== '') ctx.err(`note: ${taskPath} could not be kept out of commits (${why}); leave it out of the delivery commit by hand: git restore --staged -- ${taskPath}\n`);
      else recordCopy(ctx, id, taskPath); // A395: its bytes, so a later retire removes only an unchanged copy (an edited one is moved)
    }
    const template = readFileSync(`${ctx.agents}/templates/RUN.yaml`, 'latin1');
    let section = '';
    const out = [];
    for (const l of textLines(template)) {
      if (l === 'task:') section = 'task';
      if (l === 'task_source:') section = 'task_source';
      if (l === 'completion_report:') section = 'completion_report';
      if (/^[^ \t\n\v\f\r#]/.test(l) && !/^(task|task_source|completion_report):$/.test(l)) section = '';
      if (section === 'task' && l.startsWith('  id:')) { out.push(`  id: ${id}`); continue; }
      if (section === 'task_source' && l.startsWith('  type:')) { out.push('  type: local_markdown'); continue; }
      if (section === 'task_source' && l.startsWith('  path:')) { out.push(`  path: ${taskPath}`); continue; }
      if (section === 'completion_report' && l.startsWith('  adapter:')) { out.push(`  adapter: ${source}`); continue; }
      out.push(l);
    }
    const marker = `${ctx.root}/${ctx.config().get('active_run_file', '.agents/local/ACTIVE_RUN')}`;
    mkdirSync(dir, { recursive: true });
    mkdirSync(path.dirname(marker), { recursive: true });
    writeFileSync(`${dir}/RUN.yaml`, latin1Buf(out.map((l) => `${l}\n`).join('')));
    writeFileSync(`${dir}/TASK.md`, readFileSync(tmp));
    writeFileSync(marker, `${id}\n`);
    ctx.forget('file:');
    led(ctx, id, 'start', '-', 'PLANNED', `task=${taskPath} adapter=${adapter} measure=1`);
    led(ctx, id, 'test-cmd-pin', '-', '-', `testcmd=${testCmdPin(ctx.config().cmds('commands.test'))}`); // the project test command as the run started (A275): the implementer cannot change it later
    led(ctx, id, 'eco-pin', '-', '-', `sha=${ecoPin(ctx)}`); // the scan for real waits (issue 265) must read the definition the run started with (A276)
    if (stdinBody !== null) {
      // A426 (#423 AC-5): the lead's import folder under .agents/local/scratch/ that holds this very text; the run's cleanup removes it (the hook refuses the lead's rm during the run)
      const imp = findImportFolder(ctx, latin1Buf(stdinBody));
      if (imp !== '') led(ctx, id, 'import-scratch', '-', '-', `path=${imp} sha256=${sha256(latin1Buf(stdinBody))}`);
    }
    dbGuardBaseline(ctx, id);
    statusBlockUpdate(ctx, id, 'run-start');
    trackerSync(ctx, id, 'start');
    ctx.out(`run started: ${id} task=${taskPath}\n`);
    return 0;
  } finally { rmSync(tmpd, { recursive: true, force: true }); }
}

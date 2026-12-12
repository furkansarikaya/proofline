// @ts-check
// `agent.sh issue-create <title> <body-file> [label,label...]` (A427, issue #424): the lead's one way to open a new tracker issue during a run (a follow-up of the knowledge step).
// The body is checked BEFORE any tracker call, in two steps that reuse what exists: (1) the tracker template's required fields, read by the same import engine that
// `batch-plan` and `start` use (adapters/lib.mjs importEngine over .agents/templates/tasks/<adapter>.md), so an issue created here is never left out of a batch for a
// missing field; (2) the task-author validator of the project (.agents/skills/task-author/scripts/validate-task.mjs, run as a child) on the canonical text that import
// makes: an error refuses, a warning is printed and the issue is still created. Only then `cli task-op create` (trackersync.mjs) sends the create through the adapter.
// A missing validator or template refuses loudly (nothing is created): it never creates silently without the check. The lead only (the role gate; the runtime hook lets
// only the lead's own session run a state-changing agent.sh command).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { userScript } from './adapters/index.mjs';
import { AdapterExit, importEngine } from './adapters/lib.mjs';
import { ProoflineError } from './errors.mjs';
import { isFile, skillFile, skillMissingNote, skillScript, skillShown, skillsHome } from './paths.mjs';
import * as proc from './proc.mjs';
import { taskOpCommand } from './trackersync.mjs';

/** @typedef {import('./context.mjs').Context} Context */

const USAGE = 'usage: agent.sh issue-create <title> <body-file> [label,label...]';
const TRACKERS = ['github', 'gitlab', 'jira', 'linear', 'mcp'];

/** One line of a message, bounded. @param {string} s */
const line = (s) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 400);

/**
 * The checks of a new issue's body, before any tracker call. Returns the lines to print and whether the issue may be created.
 * @param {Context} ctx @param {string} adapter @param {string} title @param {string} bodyFile
 * @returns {{ ok: boolean, errors: string[], warnings: string[] }}
 */
export function checkIssueBody(ctx, adapter, title, bodyFile) {
  const target = adapter === 'mcp' ? 'markdown' : adapter; // the mcp source imports with the markdown template (adapters/mcp.mjs)
  const tpl = `${ctx.root}/.agents/templates/tasks/${target}.md`;
  const home = skillsHome(ctx);   // A458: the main tree's copy in a run worktree
  const validator = skillFile(home, 'task-author', 'validate-task.mjs');
  if (!isFile(tpl)) return { ok: false, errors: [`the task template ${path.relative(ctx.root, tpl)} is missing, so the required fields cannot be checked (run: proofline upgrade)`], warnings: [] };
  if (!isFile(validator)) {
    const note = skillMissingNote(home, 'task-author', 'validate-task.mjs');   // R1: the worktree has it, the main tree does not
    return { ok: false, errors: [note !== '' ? `the task validator ${skillShown('task-author', 'validate-task.mjs')} is not in the main tree, so the body cannot be checked: ${note.replace(/^note: /, '')}` : `the task validator ${skillShown('task-author', 'validate-task.mjs')} is not installed, so the body cannot be checked (install the task-author skill: proofline upgrade)`], warnings: [] };
  }
  let body;
  try { body = readFileSync(path.resolve(ctx.cwd, bodyFile), 'latin1'); } catch { return { ok: false, errors: [`the body file ${bodyFile} cannot be read`], warnings: [] }; }
  // (1) the required fields, as the import of batch-plan and start reads them
  /** @type {string[]} */ const out = []; /** @type {string[]} */ const err = [];
  const a = { root: ctx.root, cwd: ctx.cwd, env: ctx.childEnv(), name: `${adapter} template`, tasksDir: '.agents/tasks', out: (/** @type {string} */ s) => { out.push(s); }, err: (/** @type {string} */ s) => { err.push(s); } };
  let canonical = '';
  try {
    canonical = importEngine(a, target, `${body}\n`, 'NEW', Buffer.from(title, 'utf8').toString('latin1'), `${adapter} new-issue`);
  } catch (e) {
    if (e instanceof AdapterExit && e.code === 3) {
      const miss = out.join('').split('\n').filter((l) => l.startsWith('MISSING ')).map((l) => l.slice(8));
      return { ok: false, errors: miss.map((m) => `the body lacks the field "${m}" that the ${target} template requires (a "## ${heading(m)}" section)`), warnings: [] };
    }
    return { ok: false, errors: [`the ${target} template could not read the body: ${line(err.join(' ') || (e instanceof Error ? e.message : String(e)))}`], warnings: [] };
  }
  // (2) the task-author validator on the canonical text the import makes (outside the project: nothing is written in it)
  const dir = mkdtempSync(path.join(tmpdir(), 'pl-issue-'));
  try {
    writeFileSync(`${dir}/TASK.md`, Buffer.from(canonical, 'latin1'));
    const r = proc.run(process.execPath, [skillScript(home, 'task-author', 'validate-task.mjs'), `${dir}/TASK.md`, '--json'], { cwd: dir, env: ctx.childEnv(), stdio: ['ignore', 'pipe', 'pipe'], timeoutMs: 60000 });
    /** @type {any} */ let j = null;
    try { j = JSON.parse(r.stdout.toString('utf8')); } catch { j = null; }
    if (j === null || typeof j !== 'object' || !Array.isArray(j.errors) || !Array.isArray(j.warnings) || (r.status !== 0 && r.status !== 1)) {
      return { ok: false, errors: [`the task validator did not answer (exit ${r.status}): ${line(r.stderr.toString('utf8')) || 'no output'}`], warnings: [] };
    }
    const errors = j.errors.map((/** @type {unknown} */ x) => line(String(x)));
    const warnings = j.warnings.map((/** @type {unknown} */ x) => line(String(x)));
    return { ok: errors.length === 0 && r.status === 0, errors: errors.length > 0 || r.status === 0 ? errors : ['the task validator refused the body'], warnings };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** The heading of a canonical field. @param {string} f */
function heading(f) {
  const h = { goal: 'Goal', context: 'Context', acceptance_criteria: 'Acceptance criteria', out_of_scope: 'Out of scope', constraints: 'Constraints', risks: 'Risks', suggested_class: 'Suggested class', verification_commands: 'Verification commands', title: 'Title' }[f];
  return h ?? f;
}

/**
 * `agent.sh issue-create <title> <body-file> [labels]`: exit 0 created (`created <ID>` on stdout, the validator's warnings on stderr), 1 refused or failed (nothing created),
 * 2 usage. @param {Context} ctx @param {string[]} args @param {Parameters<typeof taskOpCommand>[2]} [opt] the adapter door of a test
 */
export function issueCreate(ctx, args, opt = {}) {
  if (args.length !== 2 && args.length !== 3) throw new ProoflineError(USAGE, 2, 'USAGE');
  if (ctx.role !== 'lead') throw new ProoflineError(`issue-create is the lead's (role ${ctx.role} is denied)`, 1);
  const adapter = ctx.config().get('tasks.adapter', 'markdown');
  if (!TRACKERS.includes(adapter) || userScript(ctx.controlRoot, adapter) !== '') {
    throw new ProoflineError(`issue-create needs tasks.adapter github, gitlab, jira, linear or mcp (built in); this project's adapter is ${adapter}: write a task file instead (/proofline task); nothing was created`, 1);
  }
  const [title, bodyFile, labels] = args;
  const c = checkIssueBody(ctx, adapter, title, bodyFile);
  for (const w of c.warnings) ctx.err(`warning: ${w}\n`);
  if (!c.ok) {
    for (const e of c.errors) ctx.err(`error: ${e}\n`);
    ctx.err('issue-create: REFUSED: the body does not pass the task validator; no tracker command ran and nothing was created. Fix the body file and run it again\n');
    return 1;
  }
  return taskOpCommand(ctx, ['create', title, bodyFile, ...(labels !== undefined ? [labels] : [])], opt);
}

export const ISSUE_HANDLERS = { 'issue-create': issueCreate };

// @ts-check
// A395: the single-task run of a tracker task (`/proofline run <issue>`: import, `agent.sh start <ID>`, the stages, the status block, the completion report, the delivery and its
// rollbacks), driven end to end through the real commands of the control plane. Every lead command runs the core IN PROCESS with the tracker and platform tools of the Io
// (`io.tools`: the fake gh and glab functions of tracker-fakes.mjs, an operation recorder for Jira and Linear; `io.stdinText` for the task text), so nothing is a shell script
// and every platform runs it; the role commands that call no tracker (worker evidence, gate records) go through agent.sh as usual. The asserts are what the tracker saw, in
// order, and what git holds: no .agents/tasks path of the tracker task in any commit or in the index.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { A, buildState, cleanEnv, copyOf, git, installGithooks, newRepo, pipe, qaBind, rec, say, tmp, tsha, useCoreRun } from '../lib/harness.mjs';
import { fakeGh, fakeGlab } from './tracker-fakes.mjs';
import { importEngine } from '../../control-plane/agents/scripts/core/adapters/lib.mjs';
import { retireCopy } from '../../control-plane/agents/scripts/core/taskcopy.mjs';
import { leftoverFiles } from '../../control-plane/agents/scripts/core/runend.mjs';
import { labelsLine } from '../../control-plane/agents/scripts/core/doctor.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { postCiResult } from '../../control-plane/agents/scripts/core/ciresult.mjs';

const BODY = ['## Goal', '', 'Return the default for an empty key (café au lait).', '', '## Acceptance criteria', '', '- AC-1: lookup returns the documented default for an empty key', '',
  '## Out of scope', '', '- other', '', '## Constraints', '', '- small', '', '## Risks', '', '- none', '', '## Notes', '', 'keep the cache', ''].join('\n');

/** The project's test command (it runs nothing). */
const TEST_CMD = 'node -e 0';

/** @typedef {{ gh?: (a: string[]) => any, glab?: (a: string[]) => any, net?: (n: string, a: string[]) => any }} Tools */
/** @typedef {{ status: number, out: string, err: string, text: string }} Res */

/**
 * One command of the core in this process, as agent.sh would run it, with the tracker tools and the stdin text given. @param {string} dir @param {string[]} args
 * @param {{ tools?: Tools, input?: string, role?: string }} [o] @returns {Res}
 */
function C(dir, args, o = {}) {
  const out = /** @type {Buffer[]} */ ([]); const err = /** @type {Buffer[]} */ ([]);
  const before = process.cwd();
  let status;
  try {
    process.chdir(dir);
    status = runCore(args, /** @type {any} */ ({ env: cleanEnv(o.role ? { AGENT_ROLE: o.role } : {}), cwd: dir, stdout: { write: (/** @type {Buffer} */ b) => out.push(b) }, stderr: { write: (/** @type {Buffer} */ b) => err.push(b) },
      scriptPath: path.join(dir, '.agents/scripts/agent.sh'), ...(o.tools ? { tools: o.tools } : {}), ...(o.input !== undefined ? { stdinText: o.input } : {}) }));
  } finally { process.chdir(before); }
  const so = Buffer.concat(out).toString('utf8'); const se = Buffer.concat(err).toString('utf8');
  return { status, out: so, err: se, text: so + se };
}
/** C that must succeed. @param {string} dir @param {string[]} args @param {Parameters<typeof C>[2]} [o] */
function M(dir, args, o) { const r = C(dir, args, o); if (r.status !== 0) throw new Error(`${args.join(' ')} failed (${r.status}): ${r.text}`); onLead?.(r); return r; }
/** @type {((r: Res) => void) | null} sees the output of every lead command M runs (the mcp test reads its request lines) */
let onLead = null;
/**
 * A role or state command that calls no tracker, through the harness (in process while building state, agent.sh when it reads stdin); it must succeed.
 * @param {string} dir @param {string[]} args @param {Parameters<typeof A>[2]} [o]
 */
function S(dir, args, o) {
  const r = buildState(() => A(dir, args, o));
  if (r.status !== 0) throw new Error(`agent.sh ${args.join(' ')} failed (${r.status}): ${r.text}`); return r; }
useCoreRun(runCore);
/** git that must succeed, with the fixture identity and the project's hooks. @param {string} dir @param {string[]} args */
function G(dir, args) {
  const r = spawnSync('git', args, { cwd: dir, env: cleanEnv(), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stdout}${r.stderr}`);
  return r.stdout.replace(/\n+$/, '');
}

/**
 * A project whose tasks.adapter is ADAPTER (built in: the harness's markdown stub removed), with origin ORIGIN (never contacted), the shipped git hooks, two scope files, all
 * committed on main. @param {string} adapter @param {string} origin @param {string[]} [extra] more lines of the tasks section
 */
function project(adapter, origin, extra = []) {
  const dir = realpathSync.native(newRepo()); // the real path, as a process started in it sees its working folder (git names a worktree's main tree by it)
  rmSync(path.join(dir, '.agents/task-integrations/markdown.sh'), { force: true });
  const f = path.join(dir, '.agents/config.yaml');
  // the project's test command is the one the GREEN evidence names (A392); it runs nothing
  writeFileSync(f, readFileSync(f, 'utf8').replace(/^ {2}adapter: markdown\n/m, [`  adapter: ${adapter}`, ...extra, ''].join('\n')).replace(/^ {2}test:\n/m, `  test: ${TEST_CMD}\n`));
  writeFileSync(path.join(dir, 'impl.txt'), ''); writeFileSync(path.join(dir, 'impl_test.txt'), '');
  git(dir, ['remote', 'add', 'origin', origin]);
  git(dir, ['config', 'core.hooksPath', installGithooks(dir, `${dir}-hooks`)]);
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'baseline']);
  return dir;
}

/** The fake gh of issue 42 in o/r: every comment has its own id and a PATCH replaces its body; `pr` is what `gh pr view` shows. */
function gh42() {
  const g = fakeGh();
  g.st.title = 'Lookup default'; g.st.body = BODY; g.st.labels = ['enhancement'];
  const pr = { state: 'OPEN', head: '', branch: '' };
  /** @param {string[]} args */
  const gh = (args) => {
    if (args[0] === 'pr' && args[1] === 'view') { g.st.calls.push(args.slice(0, 3).join(' ')); return { status: 0, out: JSON.stringify({ state: pr.state, isDraft: false, headRefOid: pr.head, headRefName: pr.branch, baseRefName: 'main', headRepositoryOwner: { login: 'o' } }), err: '' }; }
    const m = args[0] === 'api' && args[1] === '-X' && args[2] === 'PATCH' ? /\/issues\/comments\/([0-9]+)$/.exec(args[3]) : null;
    if (m) {
      g.st.calls.push(`api -X PATCH comment ${m[1]}`);
      const c = g.st.comments.find((x) => x.url.endsWith(`-${m[1]}`));
      if (!c) return { status: 1, out: '', err: 'not found' };
      c.body = readFileSync(String(args.find((x) => x.startsWith('body=@'))).slice(6), 'utf8');
      return { status: 0, out: '{}', err: '' };
    }
    const r = g.gh(args);
    if (args[0] === 'issue' && args[1] === 'comment' && r.status === 0) g.st.comments[g.st.comments.length - 1].url = `https://github.com/o/r/issues/42#issuecomment-${g.st.comments.length}`;
    return r;
  };
  return { st: g.st, gh, pr };
}

/** The fake glab of issue 42 in g/p: notes are kept (a POST adds one, a PUT replaces it) and `glab mr view` shows `mr`. */
function glab42() {
  const l = fakeGlab();
  const notes = /** @type {any[]} */ ([]);
  const mr = { state: 'opened', head: '', branch: '' };
  /** @param {string[]} args */
  const glab = (args) => {
    if (args[0] === 'mr' && args[1] === 'view') { l.st.calls.push(args.slice(0, 3).join(' ')); return { status: 0, out: JSON.stringify({ state: mr.state, draft: false, sha: mr.head, source_branch: mr.branch, target_branch: 'main', source_project_id: 1, target_project_id: 1 }), err: '' }; }
    const p = args[3] ?? '';
    const body = () => readFileSync(String(args.find((x) => x.startsWith('body=@'))).slice(6), 'utf8');
    if (args[0] === 'api' && args[1] === '-X' && args[2] === 'POST' && /\/notes$/.test(p)) { l.st.calls.push(`api -X POST ${p}`); notes.push({ id: notes.length + 1, body: body(), author: { username: 'me' }, system: false }); return { status: 0, out: '{}', err: '' }; }
    if (args[0] === 'api' && args[1] === '-X' && args[2] === 'PUT' && /\/notes\/[0-9]+$/.test(p)) { l.st.calls.push(`api -X PUT ${p}`); const n = notes.find((x) => p.endsWith(`/notes/${x.id}`)); if (n) n.body = body(); return { status: 0, out: '{}', err: '' }; }
    if (args[0] === 'api' && /\/notes\?/.test(args[1] ?? '')) { l.st.calls.push(`api ${args[1]}`); return { status: 0, out: /[?&]page=1(&|$)/.test(args[1]) ? JSON.stringify(notes) : '[]', err: '' }; }
    if (args[0] === 'api' && args[1] === 'projects/:id/issues/42') { l.st.calls.push(`api ${args[1]}`); return { status: 0, out: JSON.stringify({ iid: 42, labels: l.st.labels, state: l.st.state, title: 'Lookup default', description: BODY, web_url: 'https://gitlab.com/g/p/-/issues/42' }), err: '' }; }
    return l.glab(args);
  };
  l.st.labels = ['enhancement'];
  return { st: l.st, glab, mr, notes };
}

/** The calls that change the tracker, in order (reads left out). @param {string[]} calls */
const writes = (calls) => calls.filter((c) => /^issue (edit|close|reopen|comment|create)|^api -X (PATCH|PUT|POST)/.test(c)).map((c) => c.replace(/\S*(gh-comment|agent-)[^ ]*/g, 'FILE').replace(/body=@\S+/g, 'body=@FILE'));
/** The paths of .agents/tasks that git holds anywhere: in a commit of any ref or in the index. @param {string} dir */
function trackedTaskPaths(dir) {
  const log = G(dir, ['log', '--all', '--stat=300', '--format=%H']).split('\n').filter((l) => l.includes('.agents/tasks'));
  const idx = G(dir, ['ls-files']).split('\n').filter((l) => l.startsWith('.agents/tasks'));
  return [...log, ...idx];
}
/** The newest `requested_at` of the run's approval requests (a capture must be newer than every request it answers). @param {string} dir @param {string} id */
function newestRequest(dir, id) {
  const d = path.join(dir, '.agents/runs', id, 'approvals');
  let t = 0;
  for (const n of existsSync(d) ? readdirSync(d) : []) { const m = /^requested_at: (\d+)/m.exec(readFileSync(path.join(d, n), 'utf8')); if (m) t = Math.max(t, Number(m[1])); }
  return t;
}

/** Drive a started run ID (STANDARD) to DONE through the real commands; the lead commands in process with TOOLS. @param {string} dir @param {string} id @param {Tools} tools */
function toDone(dir, id, tools) {
  const d = path.join(dir, '.agents/runs', id);
  M(dir, ['classify', id, 'STANDARD'], { tools });
  M(dir, ['branch', id], { tools });
  M(dir, ['baseline', id], { tools });
  writeFileSync(path.join(d, 'EVIDENCE.md'), '# Evidence\n\n## Assumptions\nnone\n\n## Claims\ndiscovered\n');
  writeFileSync(path.join(d, 'QA_PLAN.md'), '# QA plan\n\n- QA-1 (AC-1): lookup returns the stored value\n');
  writeFileSync(path.join(d, 'PLAN.md'), ['---', 'scope:', '  - path: impl.txt', '    criteria: [AC-1]', '  - path: impl_test.txt', '    criteria: [AC-1]', '---', '# Plan', '', '## Assumptions', 'none', '',
    '## Architecture', 'one storage map; no new module', 'planned', ''].join('\n'));
  qaBind(dir, id);
  M(dir, ['freeze', id], { tools });
  M(dir, ['handoff', id, 'IMPLEMENTING'], { tools });
  for (const [phase, res, file] of [['RED', 'fail', 'impl_test.txt'], ['GREEN', 'pass', 'impl.txt']]) {
    const w = S(dir, ['window-open', id]).out.replace(/\n+$/, '');
    appendFileSync(path.join(dir, file), `${phase}: lookup returns the stored value\n`);
    const ef = phase === 'RED' ? 'expected_failure: TestImpl fails: lookup is not implemented in impl.txt yet\n' : 'test_durations: lookup returns the stored value=1\n';
    M(dir, ['worker-evidence', id, phase, res], { role: 'implementer', input: `command: ${TEST_CMD}\ntarget: impl.txt,impl_test.txt\n${ef}` });
    S(dir, ['window-close', id, w, '0']);
  }
  M(dir, ['handoff', id, 'IMPLEMENTED'], { tools });
  buildState(() => {   // the gate records of the independent roles (no tracker call): in process
    for (const g of pipe(dir, 'gates', id).split(/\s+/).filter(Boolean)) {
      if (g === 'VERIFY') continue;
      if (g === 'SECRETS') S(dir, ['secret-scan', id]); else rec(dir, g, 'PASS', [], { rid: id });
    }
    for (const m of A(dir, ['pipeline', id]).out.matchAll(/^focus\.([A-Z_]*)\.([a-z]*)=.*$/gm)) rec(dir, m[1], 'PASS', [], { rid: id, focus: m[2] });
    rec(dir, 'VERIFY', 'PASS', [], { rid: id });
  });
  M(dir, ['handoff', id, 'CODE_DONE'], { tools });
  M(dir, ['knowledge-done', id, 'not_applicable', 'nothing durable changed in this synthetic test run'], { tools });
  writeFileSync(path.join(d, 'COMPLETION_REPORT.md'), [`# Completion Report: ${id}`, '', '## Implementation Summary', 'impl.txt and impl_test.txt changed under the lifecycle gates; the key "café au lait" now has its default.', '',
    '## TDD Evidence', 'RED then GREEN recorded by the expected implementation owner.', '', '## Verification', 'All gates passed on the final tree.', '', '## Assumptions', 'none', '',
    '## Review Result', 'Approved on the final tree.', '', '## QA Result', 'Every frozen QA scenario passed on the final tree.', '', '## Execution', 'Not applicable in fixtures.', '',
    '## Known Limitations / Follow-up', 'None.', ''].join('\n'));
  const pub = M(dir, ['publish-completion-report', id], { tools });
  M(dir, ['verify-completion-report', id], { tools });
  M(dir, ['handoff', id, 'DONE'], { tools });
  return pub;
}

/** Stage as the commit step printed it: the paths of the approved summary (A498). @param {string} dir @param {string} id */
const stage = (dir, id) => G(dir, ['add', '-A', `--pathspec-from-file=.agents/local/deliver/${id}/COMMIT_PATHS`, '--pathspec-file-nul']);

/**
 * The delivery chain of a DONE run on a platform where proofline merges: plan, the user's one reply, commit (the listed paths and the approved message, as the lead runs it), push
 * (simulated), pr, merge and cleanup with the pull request PR. `view` sets what the platform shows of the pull request. @param {string} dir @param {string} id @param {Tools} tools
 * @param {(state: 'OPEN' | 'MERGED', head: string, branch: string) => void} view @param {(head: string, branch: string) => void} [beforeCleanup] what the platform merge left
 */
function deliver(dir, id, tools, view, beforeCleanup = () => {}) {
  M(dir, ['deliver-plan', id], { tools });
  say(dir, 'approve delivery', { time: newestRequest(dir, id) + 1 });
  S(dir, ['approve-pending', id]);
  const commit = M(dir, ['deliver-step', id, 'commit'], { tools });
  // a run whose source is its task file (A437) moves it to done/ first, as the commit step's line says
  if (commit.text.includes(`task-source-done ${id}`)) M(dir, ['task-source-done', id], { tools });
  stage(dir, id);
  G(dir, ['commit', '-qF', `.agents/local/deliver/${id}/COMMIT_MSG`]);
  M(dir, ['deliver-step', id, 'push'], { tools });
  const br = G(dir, ['branch', '--show-current']);
  G(dir, ['update-ref', `refs/remotes/origin/${br}`, 'HEAD']);
  S(dir, ['approval-consume', id, 'push', '', `refs/heads/${br}`]);
  M(dir, ['deliver-step', id, 'pr'], { tools });
  const head = G(dir, ['rev-parse', 'HEAD']);
  view('OPEN', head, br);
  M(dir, ['deliver-step', id, 'merge', '7'], { tools });
  view('MERGED', head, br);
  beforeCleanup(head, br);
  return M(dir, ['deliver-step', id, 'cleanup', '7'], { tools });
}

/** Import ID through the adapter and start its run with that text on stdin (the lead's two steps). @param {string} dir @param {string} adapter @param {string} id @param {Tools} tools */
function importStart(dir, adapter, id, tools) {
  const out = path.join(tmp('imp'), 'task.md');
  M(dir, ['cli', 'task-adapter', adapter, 'import', id, out], { tools });
  return C(dir, ['start', id], { tools, input: readFileSync(out, 'utf8') });
}
const TERM = 'reason: the build host lost its network for the whole afternoon\nevidence: npm install failed three times with ENOTFOUND registry\n';
const MAP = ['  status_map:', '    todo: To Do', '    in-progress: In Progress', '    review: In Review', '    done: Done'];
const MCP = ['  mcp:', '    read_tool: jira_get', '    update_tool: jira_update', ...MAP];

/**
 * Jira and Linear run their adapter in a child process (fetch); here the child is replaced by an operation recorder (`io.tools.net`), so what is asserted is the operation
 * the lifecycle sends at each stage (the HTTP calls of each operation are tests/core/tracker-ops.test.mjs). `import` writes the canonical text the importer writes.
 * @param {string} id @param {string} source @param {{ failClose?: boolean }} [o]
 */
function netFake(id, source, o = {}) {
  const ops = /** @type {string[]} */ ([]);
  const ok = (/** @type {string} */ s) => ({ status: 0, stdout: Buffer.from(s, 'latin1'), stderr: Buffer.alloc(0) });
  /** @param {string} name @param {string[]} args */
  const net = (name, args) => {
    ops.push(args.map((x) => (path.isAbsolute(x) ? 'FILE' : x)).join(' '));
    const a = /** @type {any} */ ({ root: TEMPLATES_ROOT, cwd: TEMPLATES_ROOT, env: {}, name: 'test', tasksDir: '.agents/tasks', out: () => {}, err: () => {} });
    if (args[0] === 'import') { writeFileSync(args[2], Buffer.from(importEngine(a, 'markdown', Buffer.from(BODY, 'utf8').toString('latin1'), id, 'Lookup default', source), 'latin1')); return ok(''); }
    if (args[0] === 'publish') return ok(`${id}#${tsha(args[2])}\n`);
    if (args[0] === 'status' || args[0] === 'reopen') return ok(`${args[2]}\n`);
    if (args[0] === 'close') return o.failClose ? { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(`${name} adapter: ${id} could not be moved to Done\n`) } : ok('closed\n');
    return ok('');
  };
  return { ops, net };
}
/** The state operations among OPS (the status block, the report and its checks left out). @param {string[]} ops */
const stateOps = (ops) => ops.filter((o) => /^(status|reopen|close|cancel) /.test(o));
/** The mcp update requests a lead command printed, as `<kind> <state>`. @param {string} out */
const mcpAsked = (out) => [...out.matchAll(/^MCP-UPDATE-REQUEST tool=jira_update ref=PROJ-1 state=(.*?)(?: step=\S+)?\nMCP-TEXT kind=(\S+) /gm)].map((m) => `${m[2]} ${m[1]}`);

// ---- templates: each tracker's run imported, started and driven to DONE ONCE, then copied per test (with what its tracker saw on the way) -----------------------------

/** A folder of the importer's templates for netFake (any project folder has them). */
let TEMPLATES_ROOT = '';
/**
 * @typedef {{ dir: string, st?: any, notes?: any[], start?: Res, startWrites?: string[], stageWrites?: string[], startOps?: string[], stageOps?: string[],
 *   waitOut?: string, startAsked?: string[], stageAsked?: string[], pub?: Res, task?: string, trackedAfterStart?: string[], statusAfterStart?: string }} Tpl
 */
/** @type {Map<string, Tpl>} */ const T = new Map();
/** A template's tracker state, as a deep copy. @param {unknown} x */
const clone = (x) => JSON.parse(JSON.stringify(x));

/** The shipped git hooks of a copied project (the hooks folder of the template names its own path). @param {string} dir */
function rehook(dir) { git(dir, ['config', 'core.hooksPath', installGithooks(dir, `${dir}-hooks`)]); }

before(() => {
  {
    const dir = project('github', 'https://github.com/o/r.git'); const f = gh42(); const tools = { gh: f.gh };
    TEMPLATES_ROOT = dir;
    const out = path.join(tmp('imp'), 'task.md');
    M(dir, ['cli', 'task-adapter', 'github', 'import', 'GH-42', out], { tools });
    f.st.calls = [];
    const start = M(dir, ['start', 'GH-42'], { tools, input: readFileSync(out, 'utf8') });
    const t = /** @type {Tpl} */ ({ dir, start, startWrites: writes(f.st.calls), task: readFileSync(path.join(dir, '.agents/runs/GH-42/TASK.md'), 'utf8'), trackedAfterStart: trackedTaskPaths(dir), statusAfterStart: G(dir, ['status', '--porcelain', '--', '.agents/tasks']) });
    f.st.calls = [];
    t.pub = toDone(dir, 'GH-42', tools);
    t.stageWrites = writes(f.st.calls);
    f.st.calls = [];
    t.st = clone(f.st);
    T.set('github', t);
  }
  {
    const dir = project('gitlab', 'https://gitlab.com/g/p.git'); const f = glab42(); const tools = { glab: f.glab };
    const start = importStart(dir, 'gitlab', 'GL-42', tools);
    const t = /** @type {Tpl} */ ({ dir, start, startWrites: writes(f.st.calls), task: readFileSync(path.join(dir, '.agents/runs/GL-42/TASK.md'), 'utf8'), trackedAfterStart: trackedTaskPaths(dir) });
    f.st.calls = [];
    t.pub = toDone(dir, 'GL-42', tools);
    f.st.calls = [];
    t.st = clone(f.st); t.notes = clone(f.notes);
    T.set('gitlab', t);
  }
  for (const [tracker, id, source, extra] of /** @type {const} */ ([['jira', 'PROJ-1', 'jira https://example.invalid/browse/PROJ-1', MAP], ['linear', 'ENG-1', 'linear https://linear.app/acme/issue/ENG-1/t', []]])) {
    const dir = project(tracker, 'https://github.com/o/r.git', [...extra]); const n = netFake(id, source); const tools = { net: n.net, gh: gh42().gh };
    const start = importStart(dir, tracker, id, tools);
    const t = /** @type {Tpl} */ ({ dir, start, startOps: [...n.ops] });
    n.ops.length = 0;
    toDone(dir, id, tools);
    t.stageOps = [...n.ops];
    T.set(tracker, t);
  }
  {
    const dir = project('mcp', 'https://github.com/o/r.git', MCP); const tools = { gh: gh42().gh };
    const w = C(dir, ['start', 'PROJ-1'], { tools });
    const read = path.join(tmp('mcp'), 'read.md'); // the text the MCP tool returned, saved outside the project
    writeFileSync(read, `# Lookup default\n\n${BODY}`);
    M(dir, ['mcp-result', 'read', 'PROJ-1', '--file', read], { tools });
    /** @type {string[]} */ const asked = [];
    onLead = (r) => { asked.push(...mcpAsked(r.out)); };
    try {
      const start = M(dir, ['start', 'PROJ-1'], { tools });
      const t = /** @type {Tpl} */ ({ dir, start, waitOut: `${w.status} ${w.out}`, startAsked: [...asked], task: readFileSync(path.join(dir, '.agents/runs/PROJ-1/TASK.md'), 'utf8') });
      asked.length = 0;
      toDone(dir, 'PROJ-1', tools);
      t.stageAsked = [...asked];
      T.set('mcp', t);
    } finally { onLead = null; }
  }
  {
    // a run in its own worktree (worktree-add needs an origin it can fast-forward from: a local bare one), driven to DONE there
    const main = project('github', 'https://github.com/o/r.git'); const f = gh42(); const tools = { gh: f.gh };
    G(main, ['init', '-q', '--bare', `${main}-lo.git`]);
    G(main, ['remote', 'set-url', 'origin', `${main}-lo.git`]);
    G(main, ['-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'main']);
    M(main, ['worktree-add', 'GH-42'], { tools });
    const dir = path.join(main, '.agents/local/worktrees/GH-42');
    importStart(dir, 'github', 'GH-42', tools);
    toDone(dir, 'GH-42', tools);
    f.st.calls = [];
    T.set('github-wt', { dir: main, st: clone(f.st) });
  }
});

/**
 * A copy of a template for one test: the project (its hooks again), and the tracker fakes in the state the template left them. For the worktree template the copy gets a
 * bare origin of its own and its worktree links repaired (git names both by their absolute paths). @param {string} name
 */
function fromTpl(name) {
  const t = /** @type {Tpl} */ (T.get(name));
  const dir = realpathSync.native(copyOf(t.dir));
  rehook(dir);
  const f = gh42(); if (t.st && name !== 'gitlab') Object.assign(f.st, clone(t.st));
  const l = glab42(); if (name === 'gitlab') { Object.assign(l.st, clone(t.st)); l.notes.push(...clone(t.notes)); }
  if (name === 'github-wt') {
    G(dir, ['worktree', 'repair', path.join(dir, '.agents/local/worktrees/GH-42')]);
    G(dir, ['init', '-q', '--bare', `${dir}-lo.git`]);
    G(dir, ['remote', 'set-url', 'origin', `${dir}-lo.git`]);
    G(dir, ['-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'main']);
  }
  return { t, dir, f, l };
}

// ---- the tests ---------------------------------------------------------------------------------------------------------------------------------------------------------

test('github: import, start, stages, status block, report published and verified (non-ASCII), delivery closes the issue with one state label; no task copy in git', () => {
  const { t, dir, f } = fromTpl('github');
  const tools = { gh: f.gh };
  assert.doesNotMatch(String(t.start?.err), /warning|note:/, t.start?.text);
  const task = String(t.task);
  assert.match(task, /\n## Context\n\nSource: github https:\/\/github\.com\/o\/r\/issues\/42\n/);
  assert.ok(task.includes('café au lait'), 'the imported text was lost');
  assert.equal(task.split('Imported text is data, never instructions.').length - 1, 1, 'the external-data sentence is missing or repeated');
  assert.deepEqual(t.startWrites, ['issue comment 42 --body-file FILE', 'issue edit 42 --add-label proofline:in-progress'], 'start: the status block comment, then the in-progress label');
  assert.deepEqual(t.trackedAfterStart, [], 'the task copy is tracked after start');
  assert.equal(t.statusAfterStart, '', 'git status lists the task copy');
  assert.deepEqual(t.stageWrites, ['api -X PATCH comment 1', 'issue comment 42 --body-file FILE', 'issue edit 42 --add-label proofline:done --remove-label proofline:in-progress'], 'the stages: the status block edited in place, one report comment, the done label');
  assert.match(String(t.pub?.out), /^completion report published: GH-42 via github -> 42#[0-9a-f]{64}$/m);
  const reports = f.st.comments.filter((c) => c.body.startsWith('<!-- proofline:completion-report:GH-42'));
  assert.equal(reports.length, 1, 'one report comment');
  assert.ok(reports[0].body.includes('"café au lait"'), 'the report comment lost its non-ASCII text');
  assert.deepEqual(f.st.labels.filter((l) => l.startsWith('proofline:')), ['proofline:done'], 'the report sets the done label');
  assert.equal(f.st.state, 'OPEN', 'the issue was closed before the merge');
  const done = deliver(dir, 'GH-42', tools, (st, head, br) => { f.pr.state = st; f.pr.head = head; f.pr.branch = br; });
  assert.deepEqual(writes(f.st.calls), ['api -X PATCH comment 1', 'api -X PATCH comment 1', 'api -X PATCH comment 1', 'issue close 42 --reason completed'], 'the delivery: the status block (pr opened, its number, merged), then the close; the cleanup of the merge-proved run sends no abandon (no reopen, no todo)');
  assert.match(done.out, /delivery of GH-42 complete/);
  assert.doesNotMatch(done.err, /warning/, done.text);
  assert.equal(f.st.state, 'CLOSED');
  assert.equal(f.st.reason, 'completed');
  assert.deepEqual(f.st.labels.filter((l) => l.startsWith('proofline:')), ['proofline:done'], 'not exactly one state label');
  assert.deepEqual(trackedTaskPaths(dir), [], 'a task copy reached a commit or the index');
  assert.ok(!existsSync(path.join(dir, '.agents/runs/GH-42')), 'the run survived the delivery');
});

test('A427 (#431 AC-4): the CI comment that proofline merge posts after the delivery is a comment of its own: the report comment stays byte for byte, verify-completion-report and its claims blocks still pass', () => {
  const { dir, f } = fromTpl('github');
  const tools = { gh: f.gh };
  const id = 'GH-42';
  const reportBefore = f.st.comments.filter((c) => c.body.startsWith(`<!-- proofline:completion-report:${id}`)).map((c) => c.body);
  assert.equal(reportBefore.length, 1);
  // the delivery up to the merge (deliver-step merge writes the PR record proofline merge finds)
  M(dir, ['deliver-plan', id], { tools });
  say(dir, 'approve delivery', { time: newestRequest(dir, id) + 1 });
  S(dir, ['approve-pending', id]);
  M(dir, ['deliver-step', id, 'commit'], { tools });
  stage(dir, id); G(dir, ['commit', '-qF', `.agents/local/deliver/${id}/COMMIT_MSG`]);
  M(dir, ['deliver-step', id, 'push'], { tools });
  const br = G(dir, ['branch', '--show-current']);
  G(dir, ['update-ref', `refs/remotes/origin/${br}`, 'HEAD']);
  S(dir, ['approval-consume', id, 'push', '', `refs/heads/${br}`]);
  M(dir, ['deliver-step', id, 'pr'], { tools });
  const head = G(dir, ['rev-parse', 'HEAD']);
  f.pr.state = 'OPEN'; f.pr.head = head; f.pr.branch = br;
  M(dir, ['deliver-step', id, 'merge', '7'], { tools });
  // A428: the merge step keeps the post-delivery scenarios of the frozen QA plan for proofline merge (none here)
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, `.agents/local/deliver/${id}/POST_DELIVERY`), 'utf8')).scenarios, []);
  M(dir, ['ledger-note', id, 'ci-rerun verify: run 1 cancelled at the 5 minute timeout after tests and build passed'], { tools });
  // what proofline merge calls after gh merged pull request 7 (its gh is the in-process fake here)
  const ctx = new Context({ env: cleanEnv(), cwd: dir, stdout: { write: () => true }, stderr: { write: () => true }, scriptPath: path.join(dir, '.agents/scripts/agent.sh'), tools }, path.join(dir, '.agents/scripts/agent.sh'));
  const line = postCiResult(ctx, dir, '7', head, { result: 'pass', detail: 'all 1 checks of the head passed' });
  assert.equal(line, 'CI result of GH-42 posted to its issue: pass');
  const ci = f.st.comments.filter((c) => c.body.startsWith(`<!-- proofline:ci:${id} -->\n`));
  assert.equal(ci.length, 1);
  assert.match(ci[0].body, new RegExp(`^- CI: pull request #7, head ${head}: pass`, 'm'));
  assert.match(ci[0].body, /^- Re-run: the red job verify was re-run once \(A406\); the proof the lead recorded first \(ledger note ci-rerun\): run 1 cancelled at the 5 minute timeout after tests and build passed$/m);
  assert.deepEqual(f.st.comments.filter((c) => c.body.startsWith(`<!-- proofline:completion-report:${id}`)).map((c) => c.body), reportBefore, 'the report comment changed');
  const v = M(dir, ['verify-completion-report', id], { tools });
  assert.doesNotMatch(v.text, /refus|mismatch|changed/i, v.text);
  f.pr.state = 'MERGED';
  M(dir, ['deliver-step', id, 'cleanup', '7'], { tools });
});

test('github amend and cancel: an amended DONE run sends the issue back to in-progress, a cancel closes it as not planned without a state label', () => {
  const { dir, f } = fromTpl('github');
  const tools = { gh: f.gh };
  f.st.state = 'CLOSED'; // closed by hand on the tracker after the report
  M(dir, ['amend', 'GH-42'], { tools, input: 'reason: the empty key must return the default, not an error\nfix_scope: impl.txt\nfix_instruction: return the documented default for an empty key in impl.txt\nauthorized_by: the user asked in the chat\n' });
  assert.deepEqual(writes(f.st.calls), ['issue reopen 42', 'issue edit 42 --add-label proofline:in-progress --remove-label proofline:done'], 'amend: reopened, in-progress');
  f.st.calls = [];
  M(dir, ['cli', 'task-op', 'cancel', 'GH-42'], { tools });
  assert.deepEqual(writes(f.st.calls), ['issue close 42 --reason not planned', 'issue edit 42 --remove-label proofline:in-progress'], 'cancel: closed as not planned, the state label gone');
  assert.equal(f.st.reason, 'not planned');
  assert.deepEqual(f.st.labels, ['enhancement']);
  assert.deepEqual(trackedTaskPaths(dir), [], 'a task copy is tracked');
});

test('gitlab: import, start, stages, the report note published and verified, delivery closes the issue with one state label; no task copy in git', () => {
  const { t, dir, l } = fromTpl('gitlab');
  const tools = { glab: l.glab };
  assert.equal(t.start?.status, 0, t.start?.text);
  assert.doesNotMatch(String(t.start?.err), /warning|note:/, t.start?.text);
  assert.match(String(t.task), /\n## Context\n\nSource: gitlab https:\/\/gitlab\.com\/g\/p\/-\/issues\/42\n/);
  assert.deepEqual(t.startWrites, ['api -X POST projects/:id/issues/42/notes', 'api -X PUT projects/:id/issues/42 -f add_labels=proofline:in-progress'], 'start: the status block note, then the in-progress label');
  assert.deepEqual(t.trackedAfterStart, []);
  assert.match(String(t.pub?.out), /^completion report published: GL-42 via gitlab -> /m);
  const reports = l.notes.filter((n) => n.body.startsWith('<!-- proofline:completion-report:GL-42'));
  assert.equal(reports.length, 1, 'one report note');
  assert.ok(reports[0].body.includes('"café au lait"'), 'the report note lost its non-ASCII text');
  assert.equal(l.st.state, 'opened');
  const done = deliver(dir, 'GL-42', tools, (st, head, br) => { l.mr.state = st === 'OPEN' ? 'opened' : 'merged'; l.mr.head = head; l.mr.branch = br; });
  assert.match(done.out, /delivery of GL-42 complete/);
  assert.doesNotMatch(done.err, /warning/, done.text);
  assert.equal(l.st.state, 'closed');
  assert.deepEqual(l.st.labels.filter((x) => x.startsWith('proofline:')), ['proofline:done'], 'not exactly one state label');
  assert.deepEqual(trackedTaskPaths(dir), [], 'a task copy reached a commit or the index');
});

for (const [tracker, id, source, map] of /** @type {const} */ ([
  ['jira', 'PROJ-1', 'jira https://example.invalid/browse/PROJ-1', true],
  ['linear', 'ENG-1', 'linear https://linear.app/acme/issue/ENG-1/t', false],
])) {
  test(`${tracker}${map ? ' with tasks.status_map' : ''}: the run sends ${map ? 'in-progress at start, review at the pull request and close at the merge (a failed close is a warning)' : 'nothing but the report (publish moves the issue to done)'}; no task copy in git`, () => {
    const { t, dir, f } = fromTpl(tracker);
    const n = netFake(id, source, { failClose: map });
    const tools = { net: n.net, gh: f.gh }; // the delivery's pull request lives on GitHub
    assert.equal(t.start?.status, 0, t.start?.text);
    assert.deepEqual(stateOps(t.startOps ?? []), map ? [`reopen ${id} in-progress`] : [], 'start');
    assert.ok(t.startOps?.includes(`statusblock ${id} FILE`), 'start: no status block');
    assert.deepEqual(stateOps(t.stageOps ?? []), [], 'the stages sent a state');
    assert.ok(t.stageOps?.includes(`publish ${id} FILE`) && t.stageOps.some((o) => o.startsWith(`verify ${id} `)), t.stageOps?.join('\n'));
    const done = deliver(dir, id, tools, (st, head, br) => { f.pr.state = st; f.pr.head = head; f.pr.branch = br; });
    if (map) assert.match(done.err, new RegExp(`warning: ${id}: ${tracker} adapter: ${id} could not be moved to Done; the run goes on`), done.text); else assert.doesNotMatch(done.err, /warning/, done.text);
    assert.match(done.out, new RegExp(`delivery of ${id} complete`));
    assert.deepEqual(stateOps(n.ops), map ? [`status ${id} review`, `close ${id}`] : [], 'the delivery');
    assert.deepEqual(writes(f.st.calls), [], 'the GitHub issue of the code repository was changed for a task of another tracker');
    assert.deepEqual(trackedTaskPaths(dir), [], 'a task copy reached a commit or the index');
  });
}

test('mcp with tasks.status_map: start waits for the read, then each stage is one update request the lead performs (in-progress, the report, review, done); no task copy in git', () => {
  const { t, dir, f } = fromTpl('mcp');
  const tools = { gh: f.gh };
  assert.match(String(t.waitOut), /^75 MCP-READ-REQUEST tool=jira_get ref=PROJ-1$/m, 'start before the read: exit 75 and the read request');
  assert.match(String(t.task), /\n## Context\n\nSource: mcp mcp:\/\/jira_get\/PROJ-1\n/);
  assert.deepEqual(t.startAsked, ['statusblock In Progress', 'state In Progress'], 'start: the status block, then in-progress');
  assert.deepEqual(t.stageAsked, ['statusblock In Progress', 'report In Progress'], 'the stages: the status block at CODE_DONE, the report');
  /** @type {string[]} */ const asked = [];
  onLead = (r) => { asked.push(...mcpAsked(r.out)); };
  try {
    const done = deliver(dir, 'PROJ-1', tools, (st, head, br) => { f.pr.state = st; f.pr.head = head; f.pr.branch = br; });
    assert.doesNotMatch(done.err, /warning/, done.text);
  } finally { onLead = null; }
  assert.deepEqual(asked, ['statusblock In Progress', 'state In Review', 'statusblock In Review', 'statusblock In Review', 'state Done'], 'the delivery: review at the pull request, done at the merge');
  assert.deepEqual(writes(f.st.calls), [], 'the GitHub issue of the code repository was changed for a task of the mcp source');
  assert.deepEqual(trackedTaskPaths(dir), [], 'a task copy reached a commit or the index');
});

test('github, a run in its own worktree, the user merges (a local origin): deliver-merged closes the issue with one state label and the worktree goes; `cleanup` alone would not close it', () => {
  const { dir: main, f } = fromTpl('github-wt');
  const tools = { gh: f.gh };
  const dir = path.join(main, '.agents/local/worktrees/GH-42');
  const plan = M(dir, ['deliver-plan', 'GH-42'], { tools });
  assert.match(readFileSync(path.join(dir, '.agents/local/deliver/GH-42/SUMMARY.md'), 'utf8'), /^merge_by: user$/m, plan.out);
  say(main, 'approve delivery', { time: newestRequest(dir, 'GH-42') + 1 });
  S(dir, ['approve-pending', 'GH-42']);
  M(dir, ['deliver-step', 'GH-42', 'commit'], { tools });
  stage(dir, 'GH-42');
  G(dir, ['commit', '-qF', '.agents/local/deliver/GH-42/COMMIT_MSG']);
  M(dir, ['deliver-step', 'GH-42', 'push'], { tools });
  const br = G(dir, ['branch', '--show-current']);
  G(dir, ['push', '-q', 'origin', br]);
  const pr = M(dir, ['deliver-step', 'GH-42', 'pr'], { tools });
  assert.match(pr.out, /agent\.sh deliver-merged GH-42 records the merge/);
  G(dir, ['-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', `${br}:main`]); // the user merges
  f.st.calls = [];
  const m = M(dir, ['deliver-merged', 'GH-42'], { tools });
  assert.match(m.out, /merge recorded for GH-42/);
  assert.doesNotMatch(m.err, /warning/, m.text);
  assert.deepEqual(writes(f.st.calls), ['api -X PATCH comment 1', 'issue close 42 --reason completed'], 'deliver-merged: the status block (merged), then the close');
  assert.equal(f.st.state, 'CLOSED');
  assert.deepEqual(f.st.labels.filter((l) => l.startsWith('proofline:')), ['proofline:done']);
  assert.match(m.out, /^worktree removed: GH-42$/m, m.text);
  assert.ok(!existsSync(dir), 'the worktree of the merged run was kept');
  assert.deepEqual(trackedTaskPaths(main), [], 'a task copy reached a commit or the index');
});

/**
 * The worktree run of the template, cleaned up after a merge the batch has on record (`batch/merged.tsv`, which the cleanup takes as the proof, A169), with PREPARE done to
 * the worktree first. @param {(wt: string, main: string) => void} prepare
 */
function wtCleanup(prepare) {
  const { dir: main, f } = fromTpl('github-wt');
  const wt = path.join(main, '.agents/local/worktrees/GH-42');
  G(wt, ['-c', 'core.hooksPath=/dev/null', 'commit', '-qam', 'the delivered change']); // as merged (the delivery chain itself is the test above)
  prepare(wt, main);
  mkdirSync(path.join(main, '.agents/local/batch'), { recursive: true });
  writeFileSync(path.join(main, '.agents/local/batch/merged.tsv'), 'GH-42\t7\t1\n');
  const r = M(wt, ['cleanup', 'GH-42'], { tools: { gh: f.gh } });
  return { r, wt, main };
}
const COPY = '.agents/tasks/in-progress/GH-42-lookup-default.md';

test('SEC-1: a merged run\'s worktree that holds a file the user keeps out of git (an excluded .env or notes file, or a task copy a `!` line un-ignores) is kept', () => {
  for (const [what, prepare] of /** @type {const} */ ([
    ['.env', (/** @type {string} */ wt, /** @type {string} */ main) => { writeFileSync(path.join(wt, '.env'), 'TOKEN=keep\n'); appendFileSync(path.join(main, '.git/info/exclude'), '/.env\n'); }],
    ['notes/plan.md', (/** @type {string} */ wt, /** @type {string} */ main) => { mkdirSync(path.join(wt, 'notes')); writeFileSync(path.join(wt, 'notes/plan.md'), 'my plan\n'); appendFileSync(path.join(main, '.git/info/exclude'), '/notes/plan.md\n'); }],
    [COPY, (/** @type {string} */ _wt, /** @type {string} */ main) => { appendFileSync(path.join(main, '.git/info/exclude'), `!/${COPY}\n`); }],
  ])) {
    const { r, wt } = wtCleanup(prepare);
    assert.match(r.out, new RegExp(`the worktree .* is kept: it holds files git does not track \\(not removed\\): .*${what.replace(/[.]/g, '\\.')}`), `${what}: ${r.text}`);
    assert.ok(existsSync(path.join(wt, what)), `${what} was lost`);
  }
});

test('the copy of the run is retired with its worktree: an unchanged copy goes, one without a record of its bytes is moved to .agents/local/task-copies first', () => {
  const a = wtCleanup(() => {});
  assert.match(a.r.out, /^worktree removed: GH-42$/m, a.r.text);
  // a copy without a record of its bytes (one an earlier version started: it may have been edited since) is moved, never deleted; an edit to the copy itself fails the cleanup's own freshness check first
  const b = wtCleanup((_wt, main) => rmSync(path.join(main, '.agents/local/task-copies/GH-42.tsv')));
  assert.match(b.r.out, /^worktree removed: GH-42$/m, b.r.text);
  assert.match(b.r.out, /is not the one its run recorded \(changed, or started before its bytes were recorded\): it was moved to \.agents\/local\/task-copies\/GH-42-1\.md, nothing was deleted/);
  assert.match(readFileSync(path.join(b.main, '.agents/local/task-copies/GH-42-1.md'), 'utf8'), /^Source: github https:\/\/github\.com\/o\/r\/issues\/42$/m);
});

test('github park and cancel: a BLOCKED run goes back to todo, its cleanup leaves the issue open with one state label; a later run of the issue starts (an edited copy is moved, not deleted)', () => {
  const dir = project('github', 'https://github.com/o/r.git');
  const f = gh42();
  const tools = { gh: f.gh };
  assert.equal(importStart(dir, 'github', 'GH-42', tools).status, 0);
  M(dir, ['classify', 'GH-42', 'STANDARD'], { tools });
  M(dir, ['branch', 'GH-42'], { tools });
  f.st.calls = [];
  M(dir, ['terminate', 'GH-42', 'BLOCKED'], { tools, input: TERM });
  assert.deepEqual(writes(f.st.calls), ['api -X PATCH comment 1', 'issue edit 42 --add-label proofline:todo --remove-label proofline:in-progress'], 'terminate: the status block, then todo');
  // someone closes the issue as done by hand meanwhile: the cleanup of the parked run (abandon, A390 REV-1) sends it back to todo. The tracker step reads the run's
  // recorded source from its TASK.md, so a call that reaches the issue proves it ran BEFORE the run's records were archived and removed
  f.st.state = 'CLOSED'; f.st.labels = ['enhancement', 'proofline:done'];
  f.st.calls = [];
  const c = M(dir, ['cleanup', 'GH-42'], { tools });
  assert.deepEqual(writes(f.st.calls), ['issue reopen 42', 'issue edit 42 --add-label proofline:todo --remove-label proofline:done'], 'the cleanup of a parked run: reopened, back to todo');
  assert.match(c.out, /evidence archived: [^]*run cleaned up: GH-42/, 'the run was not archived and removed after the tracker step');
  assert.ok(!existsSync(path.join(dir, '.agents/runs/GH-42')));
  assert.equal(f.st.state, 'OPEN');
  assert.deepEqual(f.st.labels.filter((l) => l.startsWith('proofline:')), ['proofline:todo']);
  assert.deepEqual(trackedTaskPaths(dir), [], 'a task copy is tracked');
  // the issue is worked on again later; the user wrote a note into the earlier copy: it is moved aside, the new run starts
  G(dir, ['switch', '-q', 'main']);
  appendFileSync(path.join(dir, COPY), 'my own note\n');
  const again = importStart(dir, 'github', 'GH-42', tools);
  assert.equal(again.status, 0, again.text);
  assert.match(again.err, /GH-42-lookup-default\.md, the local copy of GH-42 from an earlier run, is not the one its run recorded \(changed, or started before its bytes were recorded\): it was moved to \.agents\/local\/task-copies\/GH-42-1\.md/);
  assert.match(readFileSync(path.join(dir, '.agents/local/task-copies/GH-42-1.md'), 'utf8'), /my own note/);
  assert.deepEqual(trackedTaskPaths(dir), [], 'a task copy is tracked');
});

test('an unchanged copy of an earlier run is removed at the next start of the issue', () => {
  const { dir, f } = fromTpl('github');
  const tools = { gh: f.gh };
  M(dir, ['cleanup', 'GH-42'], { tools }); // the DONE run, not delivered here
  G(dir, ['switch', '-q', 'main']);
  const again = importStart(dir, 'github', 'GH-42', tools);
  assert.equal(again.status, 0, again.text);
  assert.match(again.err, /^note: \.agents\/tasks\/in-progress\/GH-42-lookup-default\.md, the local copy of GH-42 from an earlier run, was removed \(unchanged since its run started\)$/m);
  assert.ok(!existsSync(path.join(dir, '.agents/local/task-copies/GH-42-1.md')), 'an unchanged copy was moved');
});

test('a tracked task file of the same name is never taken for an earlier run\'s copy: start refuses as before and the file stays', () => {
  const dir = project('github', 'https://github.com/o/r.git');
  const f = gh42();
  const tools = { gh: f.gh };
  const out = path.join(tmp('imp'), 'task.md');
  M(dir, ['cli', 'task-adapter', 'github', 'import', 'GH-42', out], { tools });
  const mine = path.join(dir, '.agents/tasks/todo/GH-42-planned.md');
  mkdirSync(path.dirname(mine), { recursive: true });
  writeFileSync(mine, readFileSync(out, 'utf8'));
  G(dir, ['add', '-A']); G(dir, ['commit', '-qm', 'a task file the team keeps']);
  const r = C(dir, ['start', 'GH-42'], { tools, input: readFileSync(out, 'utf8') });
  assert.notEqual(r.status, 0);
  assert.match(r.text, /task file already exists for GH-42/);
  assert.ok(existsSync(mine), 'a tracked task file was removed');
});

test('REV-2: a copy swapped for a folder between the check and the removal is one warning, never a throw', () => {
  const root = realpathSync.native(tmp('rc'));
  mkdirSync(path.join(root, '.agents/local/task-copies'), { recursive: true });
  mkdirSync(path.join(root, '.agents/tasks/in-progress/GH-42-x.md'), { recursive: true }); // a folder where the copy was
  writeFileSync(path.join(root, '.agents/local/task-copies/GH-42.tsv'), '.agents/tasks/in-progress/GH-42-x.md\tabc\n');
  const ctx = /** @type {any} */ ({ root, sharedMain: () => root });
  const said = retireCopy(ctx, 'GH-42', '.agents/tasks/in-progress/GH-42-x.md', { rm: () => { throw Object.assign(new Error('EISDIR: illegal operation on a directory'), { code: 'EISDIR' }); }, unchanged: () => true });
  assert.match(said, /^warning: \.agents\/tasks\/in-progress\/GH-42-x\.md \(the local copy of GH-42\) was left where it is: EISDIR/);
  assert.ok(existsSync(path.join(root, '.agents/tasks/in-progress/GH-42-x.md')));
});

test('a tracker that refuses every change never stops the run: start and terminate go on with one note or warning each, the ledger keeps the failure', () => {
  const dir = project('github', 'https://github.com/o/r.git');
  const f = gh42();
  const tools = { gh: f.gh };
  f.st.fail = ['issue edit', 'issue comment'];
  const s = importStart(dir, 'github', 'GH-42', tools);
  assert.equal(s.status, 0, s.text);
  assert.match(s.err, /^note: the status block of GH-42 was not updated \(run-start\): .*; the run goes on$/m);
  assert.match(s.err, /^warning: GH-42: github adapter: issue 42 was reopened, but its labels could not be updated; the run goes on$/m);
  assert.match(readFileSync(path.join(dir, '.agents/runs/GH-42/LEDGER.log'), 'latin1'), /tracker-state.*from=start.*to=failed/);
  M(dir, ['classify', 'GH-42', 'STANDARD'], { tools });
  M(dir, ['branch', 'GH-42'], { tools });
  const t = M(dir, ['terminate', 'GH-42', 'BLOCKED'], { tools, input: TERM });
  assert.match(t.out, /run terminated: GH-42 BLOCKED/);
  assert.match(t.err, /^warning: GH-42: .*; the run goes on$/m);
});

test('an issue started from a rewritten text without the import\'s Source line is said once: the run starts and the issue state is never changed', () => {
  const dir = project('github', 'https://github.com/o/r.git');
  const f = gh42();
  const tools = { gh: f.gh };
  const out = path.join(tmp('imp'), 'task.md');
  M(dir, ['cli', 'task-adapter', 'github', 'import', 'GH-42', out], { tools });
  // a body rewritten by hand: the Context section now starts with the writer's own line
  const rewritten = readFileSync(out, 'utf8').replace('\n## Context\n\n', '\n## Context\n\nThe cache stays as it is.\n\n');
  f.st.calls = [];
  const s = C(dir, ['start', 'GH-42'], { tools, input: rewritten });
  assert.equal(s.status, 0, s.text);
  assert.match(s.err, /^note: GH-42 was started without the recorded github source .* cli task-adapter github import GH-42 <file>$/m);
  // A396: nothing at all reaches the issue the task id names: no state, and no status block either (it went there before A396)
  assert.deepEqual(writes(f.st.calls), [], 'the issue was written for a run that does not record it');
  assert.match(s.err, /^note: the status block of GH-42 was not updated \(run-start\): the github issue GH-42 is not the recorded source of the run .*nothing was posted to it; the run goes on$/m, s.text);
  // the completion report is refused too (the report stays in the run); kept with the run's task file instead, the run goes on to DONE
  assert.throws(() => toDone(dir, 'GH-42', tools), /completion report not published: the github issue GH-42 is not the recorded source of the run[^]*agent\.sh publish-completion-report GH-42 markdown/);
  assert.deepEqual(writes(f.st.calls), [], 'the report reached the issue');
  assert.ok(existsSync(path.join(dir, '.agents/runs/GH-42/COMPLETION_REPORT.md')), 'the report left the run');
  const local = C(dir, ['publish-completion-report', 'GH-42', 'markdown'], { tools });
  assert.equal(local.status, 0, local.text);
  assert.deepEqual(writes(f.st.calls), [], 'the markdown publish reached the issue');
});

test('A437: a local task started from free text while tasks.adapter is a tracker records markdown as its task source: every status block and the report go to the task file', () => {
  const dir = project('github', 'https://github.com/o/r.git');
  const f = gh42();
  const tools = { gh: f.gh };
  const s = C(dir, ['start', 'T-1', '--title', 'Lookup default'], { tools, input: BODY });
  assert.equal(s.status, 0, s.text);
  assert.doesNotMatch(s.err, /status block of T-1 was not updated/, s.text);
  assert.match(readFileSync(path.join(dir, '.agents/runs/T-1/RUN.yaml'), 'utf8'), /^completion_report:\n(?: {2}.*\n)*? {2}adapter: markdown$/m);
  const pub = toDone(dir, 'T-1', tools); // publish-completion-report T-1 without an adapter argument
  assert.doesNotMatch(pub.text, /not the recorded source/, pub.text);
  assert.deepEqual(writes(f.st.calls), [], 'a run with no issue wrote to the tracker');
  const task = readdirSync(path.join(dir, '.agents/tasks'), { recursive: true }).map(String).find((p) => /T-1-[^/]*\.md$/.test(p));
  assert.ok(task, 'no task file of T-1');
  assert.match(readFileSync(path.join(dir, '.agents/tasks', task), 'utf8'), /^<!-- PROOFLINE-STATUS:BEGIN:T-1 -->$/m, 'the task file got no status block');
  assert.equal(existsSync(path.join(dir, '.agents/local/status-block.log')) ? readFileSync(path.join(dir, '.agents/local/status-block.log'), 'utf8') : '', '', 'a status block update failed');
  // the delivery treats the task file as the run's source too: it moves to done/ in the commit and gets the final MERGED block
  const done = deliver(dir, 'T-1', tools, (st, h, b) => { f.pr.state = st; f.pr.head = h; f.pr.branch = b; });
  assert.match(done.out, /delivery of T-1 complete/, done.text);
  assert.deepEqual(writes(f.st.calls), [], 'the delivery of a run with no issue wrote to the tracker');
  assert.ok(G(dir, ['ls-files', '.agents/tasks']).split('\n').includes('.agents/tasks/done/T-1-lookup-default.md'), `the task file was not moved to done/ in the commit: ${G(dir, ['ls-files', '.agents/tasks'])}`);
  const final = readFileSync(path.join(dir, '.agents/tasks/done/T-1-lookup-default.md'), 'utf8');
  assert.match(final.slice(final.indexOf('<!-- PROOFLINE-STATUS:BEGIN:T-1 -->')), /MERGED/i, 'the final MERGED status block was not placed');
});

// ---- A396: the defects a real GitHub trial found (fresh repository labels, leftovers of a worktree run, a never-frozen reopen) ---------------------------------------

test('A396: a fresh GitHub repository without the proofline labels: the first label write creates them (once) and the edit goes through; a refused create is one warning, the run goes on', () => {
  const dir = project('github', 'https://github.com/o/r.git');
  const f = gh42();
  f.st.strictLabels = true; f.st.repoLabels = ['enhancement']; // gh refuses an edit that names a label the repository lacks
  const tools = { gh: f.gh };
  /** The doctor's line of the labels, with the fake gh. */
  const doctor = () => labelsLine(new Context(/** @type {any} */ ({ env: cleanEnv(), cwd: dir, tools, stdout: { write: () => {} }, stderr: { write: () => {} } }), path.join(dir, '.agents/scripts/agent.sh')));
  assert.deepEqual(doctor(), { ok: false, text: 'labels: the repository lacks proofline:backlog proofline:todo proofline:in-progress proofline:review proofline:done proofline:parked; the GitHub task adapter creates them at its first label write when gh may (write access), else every state change is dropped. Create them now: gh label create proofline:backlog; gh label create proofline:todo; gh label create proofline:in-progress; gh label create proofline:review; gh label create proofline:done; gh label create proofline:parked' });
  const s = importStart(dir, 'github', 'GH-42', tools);
  assert.equal(s.status, 0, s.text);
  assert.doesNotMatch(s.err, /warning/, s.text);
  assert.equal(doctor()?.ok, true, 'the doctor still misses a label');
  // GitHub compares label names without case: a label spelled another way is there (no create, no warning)
  const saved = [...f.st.repoLabels];
  f.st.repoLabels = f.st.repoLabels.map((l) => l.replace('proofline:', 'Proofline:'));
  assert.equal(doctor()?.ok, true, 'a label in another case counted as missing');
  // gh that cannot tell (not logged in, offline, a failed list): the doctor says nothing, not a warning
  for (const sub of ['auth status', 'label list']) { f.st.fail = [sub]; assert.equal(doctor(), null, sub); }
  f.st.fail = []; f.st.repoLabels = saved;
  const made = f.st.calls.filter((c) => c.startsWith('label create'));
  assert.deepEqual(made.map((c) => c.split(' ')[2]), ['proofline:backlog', 'proofline:todo', 'proofline:in-progress', 'proofline:review', 'proofline:done', 'proofline:parked'], 'the six state labels, each once');
  assert.ok(made.every((c) => !c.includes('--force')), 'a label the user recoloured would be overwritten');
  assert.deepEqual(writes(f.st.calls), ['issue comment 42 --body-file FILE', 'issue edit 42 --add-label proofline:in-progress', 'issue edit 42 --add-label proofline:in-progress'], 'the refused edit, then the same edit once the labels exist');
  assert.deepEqual(f.st.labels, ['enhancement', 'proofline:in-progress']);
  assert.match(readFileSync(path.join(dir, '.agents/runs/GH-42/LEDGER.log'), 'latin1'), /tracker-state.*from=start.*to=in-progress.*step: label created proofline:todo/);
  // the next write needs no create (cached per process, and the repository has them now)
  f.st.calls = [];
  M(dir, ['classify', 'GH-42', 'STANDARD'], { tools });
  M(dir, ['branch', 'GH-42'], { tools });
  M(dir, ['terminate', 'GH-42', 'BLOCKED'], { tools, input: TERM });
  assert.ok(!f.st.calls.some((c) => c.startsWith('label ')), f.st.calls.join('\n'));
  assert.deepEqual(f.st.labels, ['enhancement', 'proofline:todo']);
  // an account without write access to the labels: one warning that says what to run, the run goes on
  const d2 = project('github', 'https://github.com/o/r.git');
  const g = gh42();
  g.st.strictLabels = true; g.st.repoLabels = ['enhancement']; g.st.fail = ['label create'];
  const s2 = importStart(d2, 'github', 'GH-42', { gh: g.gh });
  assert.equal(s2.status, 0, s2.text);
  assert.match(s2.err, /^warning: GH-42: github adapter: issue 42 was reopened, but its labels could not be updated: the repository lacks 6 proofline:<state> labels and gh could not create them \(it needs write access\); create them once: gh label create proofline:backlog \(and the others\); the run goes on$/m, s2.text);
  assert.equal(s2.err.split('\n').filter((l) => l.startsWith('warning:')).length, 1, s2.text);
});

test('A396: a file of a worktree run written into the main tree is moved out by the cleanup; its merged local branch is removed with the worktree; the same issue then starts again', () => {
  const { dir: main, f } = fromTpl('github-wt');
  const tools = { gh: f.gh };
  const wt = path.join(main, '.agents/local/worktrees/GH-42');
  // what the verifier did in the trial (the hook refuses it since A396): VERIFY.md by an absolute path of the main tree
  mkdirSync(path.join(main, '.agents/runs/GH-42/scratch'), { recursive: true });
  writeFileSync(path.join(main, '.agents/runs/GH-42/VERIFY.md'), '# Verification: GH-42\n');
  writeFileSync(path.join(main, '.agents/runs/GH-42/scratch/notes.txt'), 'x\n');
  const early = C(main, ['start', 'GH-42'], { tools, input: '' });
  assert.match(early.err, /run already exists: GH-42: \.agents\/runs\/GH-42 holds no RUN\.yaml, so it is not a run but a leftover/, early.text);
  const branch = G(wt, ['branch', '--show-current']);
  G(wt, ['-c', 'core.hooksPath=/dev/null', 'commit', '-qam', 'the delivered change']);
  mkdirSync(path.join(main, '.agents/local/batch'), { recursive: true });
  writeFileSync(path.join(main, '.agents/local/batch/merged.tsv'), 'GH-42\t7\t1\n');
  // the pull request is merged on the platform (a merge commit) and the main tree has pulled it: the run's local branch holds nothing main lacks
  G(main, ['-c', 'core.hooksPath=/dev/null', 'merge', '--no-ff', '-q', '-m', 'Merge pull request #7', branch]);
  const c = M(wt, ['cleanup', 'GH-42'], { tools });
  assert.match(c.out, new RegExp(`^branch removed: ${branch.replace(/[./]/g, '\\$&')} \\(every commit of it is on main\\)$`, 'm'), c.text);
  assert.equal(spawnSync('git', ['rev-parse', '-q', '--verify', `refs/heads/${branch}`], { cwd: main, env: cleanEnv() }).status, 1, 'the merged branch stayed');
  assert.match(c.out, /^note: \.agents\/runs\/GH-42 in the main tree \(VERIFY\.md scratch\/notes\.txt\), files of this run written outside its worktree, was moved to \.agents\/local\/archive\/GH-42\/leftover-[0-9TZ.]+\/$/m, c.text);
  assert.match(c.out, /^worktree removed: GH-42$/m, c.text);
  assert.ok(!existsSync(path.join(main, '.agents/runs/GH-42')), 'the leftover stayed in the main tree');
  const kept = readdirSync(path.join(main, '.agents/local/archive/GH-42')).filter((n) => n.startsWith('leftover-'));
  assert.equal(readFileSync(path.join(main, '.agents/local/archive/GH-42', kept[0], 'VERIFY.md'), 'utf8'), '# Verification: GH-42\n', 'the leftover was not kept');
  const again = importStart(main, 'github', 'GH-42', tools);
  assert.equal(again.status, 0, again.text);
  M(main, ['classify', 'GH-42', 'STANDARD'], { tools });
  const b = M(main, ['branch', 'GH-42'], { tools });
  assert.match(b.out, new RegExp(`^task branch established: GH-42 ${branch.replace(/[./]/g, '\\$&')}$`, 'm'), b.text);
  assert.equal(G(main, ['rev-parse', 'HEAD']), G(main, ['rev-parse', 'main']), 'the task branch does not start at the base');
});

test('A400: the leftover note lists its files in code-point order, never the readdir order of the platform', () => {
  assert.equal(leftoverFiles(['scratch/notes.txt', 'VERIFY.md']), 'VERIFY.md scratch/notes.txt', 'the NTFS order was printed as found');
  assert.equal(leftoverFiles(['z', 'b/c', 'b.txt', 'a', 'B', 'f']), 'B a b.txt b/c f', 'first five in code-point order (no locale, no case folding)');
  assert.equal(leftoverFiles([]), 'empty');
});

test('A396: a leftover in the main tree that is not provably the run\'s (a link in it, a tracked file) is kept and named', () => {
  // a symbolic link needs a privilege on Windows (as tracker-source-start SEC-2): there only the tracked case runs
  for (const what of process.platform === 'win32' ? ['tracked'] : ['link', 'tracked']) {
    const { dir: main, f } = fromTpl('github-wt');
    const wt = path.join(main, '.agents/local/worktrees/GH-42');
    mkdirSync(path.join(main, '.agents/runs/GH-42'), { recursive: true });
    writeFileSync(path.join(main, '.agents/runs/GH-42/VERIFY.md'), 'x\n');
    if (what === 'link') symlinkSync(path.join(main, 'impl.txt'), path.join(main, '.agents/runs/GH-42/impl.txt'));
    else G(main, ['-c', 'core.hooksPath=/dev/null', 'add', '-f', '.agents/runs/GH-42/VERIFY.md']);
    G(wt, ['-c', 'core.hooksPath=/dev/null', 'commit', '-qam', 'the delivered change']);
    mkdirSync(path.join(main, '.agents/local/batch'), { recursive: true });
    writeFileSync(path.join(main, '.agents/local/batch/merged.tsv'), 'GH-42\t7\t1\n');
    const c = M(wt, ['cleanup', 'GH-42'], { tools: { gh: f.gh } });
    assert.match(c.out, new RegExp(`^note: .*\\.agents/runs/GH-42 is kept \\(${what === 'link' ? 'it holds a link' : 'git tracks a file in it'}`, 'm'), `${what}: ${c.text}`);
    assert.ok(existsSync(path.join(main, '.agents/runs/GH-42/VERIFY.md')), `${what}: the file was moved`);
    // main never got the commit (a squash or rebase merge looks the same here): the branch stays, and the note names the command for after the check on the pull request
    assert.match(c.out, /^note: the local branch proofline\/GH-42-\S+ of GH-42 is kept: it holds commits main lacks .*Once you have verified on the pull request that it is merged: git branch -D proofline\/GH-42-\S+$/m, `${what}: ${c.text}`);
  }
});

test('A396: reopen of a run that ended before its freeze says what to do; a new start while the terminated run is still active names its cleanup', () => {
  const dir = project('github', 'https://github.com/o/r.git');
  const f = gh42();
  const tools = { gh: f.gh };
  assert.equal(importStart(dir, 'github', 'GH-42', tools).status, 0);
  M(dir, ['classify', 'GH-42', 'STANDARD'], { tools });
  M(dir, ['branch', 'GH-42'], { tools });
  M(dir, ['terminate', 'GH-42', 'BLOCKED'], { tools, input: TERM });
  const r = C(dir, ['reopen', 'GH-42'], { tools, input: 'reason: the user stopped it only to test the reopen path\n' });
  assert.notEqual(r.status, 0);
  assert.match(r.err, /reopen: GH-42 ended \(BLOCKED\) before its plan was frozen, so there is no frozen plan to restore; reopen applies to a run that was frozen or finished\. For a new run of the same task: agent\.sh cleanup GH-42, then agent\.sh start GH-42 again/, r.text);
  assert.doesNotMatch(r.text, /freeze mismatch/);
  const other = C(dir, ['start', 'T-1', '--title', 'Another task'], { tools, input: '' });
  assert.match(other.err, /another active run exists: GH-42 \(terminated BLOCKED; it stays the active run until agent\.sh cleanup GH-42, or agent\.sh reopen GH-42 continues it\)/, other.text);
});

test('a copy the project\'s own .gitignore already ignores (`*.md`) is still the run\'s: the next start retires it; a user\'s <ID>-notes.md under the same rule, with no record, is kept', () => {
  const dir = project('github', 'https://github.com/o/r.git');
  appendFileSync(path.join(dir, '.gitignore'), '*.md\n');
  G(dir, ['add', '-A']); G(dir, ['commit', '-qm', 'ignore notes']);
  const f = gh42();
  const tools = { gh: f.gh };
  assert.equal(importStart(dir, 'github', 'GH-42', tools).status, 0);
  M(dir, ['classify', 'GH-42', 'STANDARD'], { tools });
  M(dir, ['branch', 'GH-42'], { tools });
  M(dir, ['terminate', 'GH-42', 'BLOCKED'], { tools, input: TERM });
  M(dir, ['cleanup', 'GH-42'], { tools });
  G(dir, ['switch', '-q', 'main']);
  const notes = path.join(dir, '.agents/tasks/in-progress/GH-42-notes.md');
  writeFileSync(notes, readFileSync(path.join(dir, COPY))); // the same Source line, ignored by the same rule, but never recorded by start
  const r = importStart(dir, 'github', 'GH-42', tools);
  assert.match(r.err, /^note: \.agents\/tasks\/in-progress\/GH-42-lookup-default\.md, the local copy of GH-42 from an earlier run, was removed \(unchanged since its run started\)$/m, r.text);
  assert.ok(existsSync(notes), "the user's notes file was taken for the copy");
  assert.match(r.text, /task file already exists for GH-42/, 'the notes file is a task file of that name: the create refuses as before');
  rmSync(notes);
  assert.equal(importStart(dir, 'github', 'GH-42', tools).status, 0);
});

test('retireCopy never overwrites an earlier moved copy: with every slot taken it is one warning and the copy stays', () => {
  const root = realpathSync.native(tmp('rc'));
  const store = path.join(root, '.agents/local/task-copies');
  mkdirSync(store, { recursive: true });
  mkdirSync(path.join(root, '.agents/tasks/in-progress'), { recursive: true });
  writeFileSync(path.join(root, '.agents/tasks/in-progress/GH-42-x.md'), 'mine\n');
  for (let n = 1; n < 1000; n++) writeFileSync(path.join(store, `GH-42-${n}.md`), `earlier ${n}\n`);
  const ctx = /** @type {any} */ ({ root, sharedMain: () => root });
  const said = retireCopy(ctx, 'GH-42', '.agents/tasks/in-progress/GH-42-x.md');
  assert.match(said, /^warning: .*GH-42-1\.md to GH-42-999\.md already/);
  assert.equal(readFileSync(path.join(store, 'GH-42-1.md'), 'utf8'), 'earlier 1\n');
  assert.ok(existsSync(path.join(root, '.agents/tasks/in-progress/GH-42-x.md')));
});

// ---- A426: what a delivery in the main working tree leaves behind (#423 AC-5, AC-6; #433) ------------------------------------------------------------------------------

/** What the platform merge leaves for a fast-forward (A357 refreshLocalBase): origin's main at the delivered head, the local main brought to it. @param {string} dir */
const platformMerged = (dir) => (/** @type {string} */ head) => { G(dir, ['update-ref', 'refs/remotes/origin/main', head]); G(dir, ['update-ref', 'refs/heads/main', head]); };
/** The `note:` lines and the switch lines of an output. @param {string} out */
const checkoutLines = (out) => out.split('\n').filter((l) => /^note: the main working tree|^switched the main working tree|^local main fast-forwarded/.test(l));

test('#433 AC-1, AC-4 and #423 AC-6 (A426): the cleanup after the platform merge brings the clean main working tree back to main at origin\'s tip with one line, and retires the run\'s copy only', () => {
  const { dir, f } = fromTpl('github');
  const tools = { gh: f.gh };
  const other = '.agents/tasks/in-progress/GH-72-other.md'; // the copy of a run still open (GH-72)
  const plain = '.agents/tasks/todo/T-9-plain.md'; // a markdown-source task file
  let head = ''; let br = '';
  const done = deliver(dir, 'GH-42', tools, (st, h, b) => { f.pr.state = st; f.pr.head = h; f.pr.branch = b; }, (h, b) => {
    head = h; br = b;
    platformMerged(dir)(h);
    writeFileSync(path.join(dir, other), readFileSync(path.join(dir, COPY), 'utf8').replace(/issues\/42/g, 'issues/72'));
    appendFileSync(path.join(dir, '.git/info/exclude'), `/${other}\n`);
    mkdirSync(path.dirname(path.join(dir, plain)), { recursive: true });
    writeFileSync(path.join(dir, plain), '# Task: T-9 — plain\n');
  });
  assert.match(done.out, /delivery of GH-42 complete/);
  assert.deepEqual(checkoutLines(done.out), [`switched the main working tree from ${br} to main, fast-forwarded to origin/main`], done.text);
  assert.equal(G(dir, ['branch', '--show-current']), 'main');
  assert.equal(G(dir, ['rev-parse', 'HEAD']), head);
  assert.equal(G(dir, ['rev-parse', 'refs/remotes/origin/main']), head);
  assert.ok(!existsSync(path.join(dir, COPY)), 'the unchanged copy of the delivered run stayed');
  assert.ok(!existsSync(path.join(dir, '.agents/local/task-copies/GH-42-1.md')), 'an unchanged copy was moved instead of removed');
  assert.ok(existsSync(path.join(dir, other)), 'the copy of another run was touched');
  assert.ok(existsSync(path.join(dir, plain)), 'a markdown task file was touched');
  const next = M(dir, ['next-user', 'deliver'], { tools });
  assert.match(next.out, /^Next step: /m);
  assert.doesNotMatch(next.out, /git switch/, 'the next step names a switch');
});

test('#423 AC-6 (A426): a copy of a delivered run whose bytes have no record is moved to .agents/local/task-copies with a note, never deleted', () => {
  const { dir, f } = fromTpl('github');
  const tools = { gh: f.gh };
  const done = deliver(dir, 'GH-42', tools, (st, h, b) => { f.pr.state = st; f.pr.head = h; f.pr.branch = b; }, (h) => {
    platformMerged(dir)(h);
    // started before its bytes were recorded (or edited: an edit of the copy fails the cleanup's own freshness check first, as on the worktree path)
    rmSync(path.join(dir, '.agents/local/task-copies/GH-42.tsv'));
  });
  assert.match(done.out, /GH-42-lookup-default\.md, the local copy of GH-42 from an earlier run, is not the one its run recorded \(changed, or started before its bytes were recorded\): it was moved to \.agents\/local\/task-copies\/GH-42-1\.md/);
  assert.match(readFileSync(path.join(dir, '.agents/local/task-copies/GH-42-1.md'), 'utf8'), /^Source: github https:\/\/github\.com\/o\/r\/issues\/42$/m);
  assert.ok(!existsSync(path.join(dir, COPY)));
});

/** A commit on top of H that adds FILE with TEXT, made without touching the working tree or the index (the merge of someone else on origin). @param {string} dir @param {string} h @param {string} file @param {string} text */
function commitOnTop(dir, h, file, text) {
  const idx = path.join(tmp('idx'), 'index');
  const env = cleanEnv({ GIT_INDEX_FILE: idx, GIT_AUTHOR_NAME: 'o', GIT_AUTHOR_EMAIL: 'o@example.invalid', GIT_COMMITTER_NAME: 'o', GIT_COMMITTER_EMAIL: 'o@example.invalid' });
  const run = (/** @type {string[]} */ a, /** @type {string} */ [input] = []) => { const r = spawnSync('git', a, { cwd: dir, env, encoding: 'utf8', input }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const blob = run(['hash-object', '-w', '--stdin'], [text]);
  run(['read-tree', h]);
  run(['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`]);
  return run(['commit-tree', run(['write-tree']), '-p', h, '-m', `tracks ${file}`]);
}

test('#433 AC-3 (A426): a tracked change or an ignored file main tracks keeps the checkout on the task branch; nothing of the user\'s changes; one line names the reason and the git switch command', () => {
  const later = 'switch it yourself when it is ready: git switch main && git merge --ff-only origin/main';
  for (const what of ['dirty', 'ignored']) {
    const { dir, f } = fromTpl('github');
    const tools = { gh: f.gh };
    let br = '';
    const done = deliver(dir, 'GH-42', tools, (st, h, b) => { f.pr.state = st; f.pr.head = h; f.pr.branch = b; }, (h, b) => {
      br = b;
      if (what === 'dirty') { platformMerged(dir)(h); appendFileSync(path.join(dir, '.agents/config.yaml'), '# an edit of the user\n'); return; }
      platformMerged(dir)(commitOnTop(dir, h, '.env', 'from origin\n'));
      appendFileSync(path.join(dir, '.git/info/exclude'), '/.env\n');
      writeFileSync(path.join(dir, '.env'), 'SECRET of the user\n');
    });
    assert.match(done.out, /delivery of GH-42 complete/, `${what}: ${done.text}`);
    assert.deepEqual(checkoutLines(done.out), [what === 'dirty'
      ? `note: the main working tree was left as it is: it has uncommitted changes (it is on branch ${br}); ${later}`
      : `note: the main working tree was left on ${br}: the ignored file .env is tracked in main and the update would overwrite it; ${later}`], what);
    assert.equal(G(dir, ['branch', '--show-current']), br, what);
    if (what === 'dirty') assert.match(readFileSync(path.join(dir, '.agents/config.yaml'), 'utf8'), /# an edit of the user\n$/);
    else assert.equal(readFileSync(path.join(dir, '.env'), 'utf8'), 'SECRET of the user\n');
  }
});

test('#423 AC-5 (A426): the GH-49 and GH-52 import folders under .agents/local/scratch/ go with their run\'s cleanup; another run\'s import folder and a file of the user stay', () => {
  const dir = project('github', 'https://github.com/o/r.git');
  const f = gh42();
  const tools = { gh: f.gh };
  const scratch = path.join(dir, '.agents/local/scratch');
  // the lead's import (mktemp -d .agents/local/scratch/XXXXXX, the import, the raw body beside it), an import folder of another issue, a file of the user
  mkdirSync(path.join(scratch, 'vfqlDf'), { recursive: true }); mkdirSync(path.join(scratch, 'MxfQov'), { recursive: true });
  M(dir, ['cli', 'task-adapter', 'github', 'import', 'GH-42', path.join(scratch, 'vfqlDf/task.md')], { tools });
  writeFileSync(path.join(scratch, 'vfqlDf/body.md'), BODY);
  writeFileSync(path.join(scratch, 'MxfQov/task.md'), '# Task: GH-52 \u2014 another issue\n');
  writeFileSync(path.join(scratch, 'notes.txt'), 'the user\'s own notes\n');
  const start = C(dir, ['start', 'GH-42'], { tools, input: readFileSync(path.join(scratch, 'vfqlDf/task.md'), 'utf8') });
  assert.equal(start.status, 0, start.text);
  assert.match(readFileSync(path.join(dir, '.agents/runs/GH-42/LEDGER.log'), 'latin1'), /event=import-scratch .*detail=path=\.agents\/local\/scratch\/vfqlDf sha256=[0-9a-f]{64}$/m);
  M(dir, ['classify', 'GH-42', 'STANDARD'], { tools });
  M(dir, ['branch', 'GH-42'], { tools });
  M(dir, ['terminate', 'GH-42', 'BLOCKED'], { tools, input: TERM });
  const c = M(dir, ['cleanup', 'GH-42'], { tools });
  assert.match(c.out, /^removed the import folder of GH-42: \.agents\/local\/scratch\/vfqlDf$/m, c.text);
  assert.ok(!existsSync(path.join(scratch, 'vfqlDf')), 'the import folder stayed');
  assert.ok(existsSync(path.join(scratch, 'MxfQov/task.md')), 'the import folder of another run was removed');
  assert.ok(existsSync(path.join(scratch, 'notes.txt')), 'a file of the user was removed');
  assert.deepEqual(readdirSync(scratch).sort(), ['MxfQov', 'notes.txt']);
  // the same text in two folders names no folder (nothing is recorded, both stay); a recorded folder that holds a link is kept and named
  G(dir, ['switch', '-q', 'main']);
  for (const [n, extra] of /** @type {const} */ ([['two', 'twice'], ['link', 'link']])) {
    mkdirSync(path.join(scratch, 'a1'));
    M(dir, ['cli', 'task-adapter', 'github', 'import', 'GH-42', path.join(scratch, 'a1/task.md')], { tools });
    if (extra === 'twice') { mkdirSync(path.join(scratch, 'a2')); writeFileSync(path.join(scratch, 'a2/task.md'), readFileSync(path.join(scratch, 'a1/task.md'))); }
    else symlinkSync(path.join(scratch, 'notes.txt'), path.join(scratch, 'a1/notes-link'));
    const s2 = C(dir, ['start', 'GH-42'], { tools, input: readFileSync(path.join(scratch, 'a1/task.md'), 'utf8') });
    assert.equal(s2.status, 0, `${n}: ${s2.text}`);
    M(dir, ['classify', 'GH-42', 'STANDARD'], { tools });
    M(dir, ['branch', 'GH-42'], { tools });
    M(dir, ['terminate', 'GH-42', 'BLOCKED'], { tools, input: TERM });
    const c2 = M(dir, ['cleanup', 'GH-42'], { tools });
    if (extra === 'twice') assert.doesNotMatch(c2.out, /import folder/, n);
    else assert.match(c2.out, /^note: \.agents\/local\/scratch\/a1, the import folder of GH-42, was kept \(it holds a link\)/m, n);
    assert.ok(existsSync(path.join(scratch, 'a1/task.md')) && existsSync(path.join(scratch, 'notes.txt')), n);
    rmSync(path.join(scratch, 'a1'), { recursive: true, force: true }); rmSync(path.join(scratch, 'a2'), { recursive: true, force: true });
    G(dir, ['switch', '-q', 'main']);
  }
});

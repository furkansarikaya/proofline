// @ts-check
// A427 (issue #424): `agent.sh issue-create <title> <body-file> [labels]` runs the tracker template's required-field check and the task-author validator BEFORE any tracker
// call, then creates the issue through the adapter. The fixture of AC-2 is the GH-60 follow-up body of proofline-site's issue #64 as the issue text quotes it (no `## Risks`).
// The core runs in this process with the fake gh FUNCTION of tracker-fakes.mjs (the adapter's tool door, `io.tools`): no test reaches a real gh (A401).
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { runTaskAdapter } from '../../control-plane/agents/scripts/core/adapters/index.mjs';
import { Context } from '../../control-plane/agents/scripts/core/context.mjs';
import { USAGE_LINES } from '../../control-plane/agents/scripts/core/commands/data.mjs';
import { cleanEnv, newRepo, repo } from '../lib/harness.mjs';
import { fakeGh } from './tracker-fakes.mjs';

const TITLE = 'Speed up tests/indexing.test.mjs to the 60 s per-file budget';
/** The follow-up body of the GH-60 knowledge step (#64), as created on 2026-12-03: two criteria, no Risks section. */
const BODY_64 = ['## Goal', '', 'tests/indexing.test.mjs runs within the 60 s per-file budget of the test policy.', '',
  '## Context', '', 'The GH-60 run measured tests/indexing.test.mjs at 74 s locally; the budget is 60 s per file.', '',
  '## Acceptance criteria', '', '- AC-1: `node --test tests/indexing.test.mjs` completes in under 60 s on the CI runner and reports 0 failures', '',
  '- AC-2: the test file keeps every existing test case and its assertions pass unchanged', '',
  '## Out of scope', '', '- The indexing code itself', '', '## Constraints', '', '- No real wait in a test', '',
  '## Suggested class', '', 'STANDARD — one test file, measured budget', '', '## Verification commands', '', '- `node --test tests/indexing.test.mjs`', ''].join('\n');
const RISKS = '\n## Risks\n\n- A shortened test could lose coverage; every case must stay.\n';
/** The same body with Risks and a third criterion: no warning. */
const BODY_FULL = BODY_64.replace('## Out of scope', '- AC-3: the per-file total in the CI duration report shows tests/indexing.test.mjs under 60000 ms\n\n## Out of scope') + RISKS;

/** A project with tasks.adapter github and the task-author skill installed as `proofline init` lays it out. @param {{ skill?: boolean }} [o] */
function project(o = {}) {
  const dir = realpathSync.native(newRepo());
  rmSync(path.join(dir, '.agents/task-integrations/markdown.sh'), { force: true });
  const f = path.join(dir, '.agents/config.yaml');
  writeFileSync(f, readFileSync(f, 'utf8').replace(/^ {2}adapter: markdown\n/m, '  adapter: github\n'));
  if (o.skill !== false) cpSync(path.join(repo, 'skills/task-author'), path.join(dir, '.agents/skills/task-author'), { recursive: true });
  return dir;
}

/** One command of the core in this process with the fake gh. @param {string} dir @param {string[]} args @param {{ gh: (a: string[]) => any, role?: string }} o */
function C(dir, args, o) {
  const out = /** @type {Buffer[]} */ ([]); const err = /** @type {Buffer[]} */ ([]);
  const before = process.cwd();
  let status;
  try {
    process.chdir(dir);
    status = runCore(args, /** @type {any} */ ({ env: cleanEnv(o.role ? { AGENT_ROLE: o.role } : {}), cwd: dir, stdout: { write: (/** @type {Buffer} */ b) => out.push(b) }, stderr: { write: (/** @type {Buffer} */ b) => err.push(b) },
      scriptPath: path.join(dir, '.agents/scripts/agent.sh'), tools: { gh: o.gh } }));
  } finally { process.chdir(before); }
  const so = Buffer.concat(out).toString('utf8'); const se = Buffer.concat(err).toString('utf8');
  return { status, out: so, err: se, text: so + se };
}

/** The files of the project outside .agents/local (a refused create writes nothing there). @param {string} dir */
const files = (dir) => readdirSync(dir, { recursive: true }).map(String).filter((p) => !p.startsWith('.git') && !p.startsWith(`.agents${path.sep}local`)).sort();

test('AC-1, AC-4: a body that passes the validator is created on the tracker with that body, the number is printed, and the import of batch-plan reads it whole', () => {
  const dir = project();
  try {
    writeFileSync(path.join(dir, 'followup.md'), BODY_FULL);
    const g = fakeGh(); g.st.repoLabels.push('proofline:todo');
    const r = C(dir, ['issue-create', TITLE, 'followup.md', 'proofline:todo'], { gh: g.gh });
    assert.equal(r.status, 0, r.text);
    assert.equal(r.out, 'created GH-43\n');
    assert.doesNotMatch(r.err, /warning|error/, r.err);
    assert.equal(g.st.created.length, 1);
    assert.equal(g.st.created[0].title, TITLE);
    assert.equal(g.st.created[0].body, BODY_FULL);
    assert.deepEqual(g.st.created[0].labels, ['proofline:todo']);
    // AC-4: batch-plan pulls a tracker task through the adapter's import and leaves out an issue whose import exits 3 (MISSING fields); this one is read whole
    g.st.body = g.st.created[0].body; g.st.title = TITLE;
    const ctx = new Context({ env: cleanEnv(), cwd: dir, stdout: { write: () => true }, stderr: { write: () => true }, scriptPath: path.join(dir, '.agents/scripts/agent.sh'), tools: { gh: g.gh } }, path.join(dir, '.agents/scripts/agent.sh'));
    const imp = runTaskAdapter(ctx, 'github', ['import', '43', path.join(dir, '.agents/local/in.md')]);
    assert.equal(imp?.status, 0, imp?.stdout.toString() + imp?.stderr.toString());
    // the defect it prevents: the #64 body as it was created is left out by that same import
    g.st.body = BODY_64;
    const bad = runTaskAdapter(ctx, 'github', ['import', '43', path.join(dir, '.agents/local/in2.md')]);
    assert.equal(bad?.status, 3);
    assert.match(String(bad?.stdout), /^MISSING risks$/m);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('AC-2: the GH-60 #64 body without ## Risks creates nothing, runs no tracker command and names the missing field', () => {
  const dir = project();
  try {
    writeFileSync(path.join(dir, 'followup.md'), BODY_64);
    const before = files(dir);
    const g = fakeGh();
    const r = C(dir, ['issue-create', TITLE, 'followup.md', 'proofline:todo'], { gh: g.gh });
    assert.equal(r.status, 1, r.text);
    assert.deepEqual(g.st.calls, [], 'a tracker command ran');
    assert.match(r.err, /^error: the body lacks the field "risks" that the github template requires \(a "## Risks" section\)$/m);
    assert.match(r.err, /no tracker command ran and nothing was created/);
    assert.equal(r.out, '');
    assert.deepEqual(files(dir), before, 'a file was written in the project');
    // two missing fields are each named
    writeFileSync(path.join(dir, 'followup.md'), BODY_64.replace(/## Constraints\n\n- No real wait in a test\n/, ''));
    const two = C(dir, ['issue-create', TITLE, 'followup.md'], { gh: g.gh });
    assert.equal(two.status, 1);
    assert.match(two.err, /lacks the field "constraints"/);
    assert.match(two.err, /lacks the field "risks"/);
    assert.deepEqual(g.st.calls, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('AC-3: a body that passes with a validator warning (2 acceptance criteria) is created and the warning is printed; a validator error refuses', () => {
  const dir = project();
  try {
    writeFileSync(path.join(dir, 'followup.md'), BODY_64 + RISKS);
    const g = fakeGh();
    const r = C(dir, ['issue-create', TITLE, 'followup.md'], { gh: g.gh });
    assert.equal(r.status, 0, r.text);
    assert.equal(r.out, 'created GH-43\n');
    assert.match(r.err, /^warning: the task has 2 acceptance criteria; 3 to 6 outcome-focused criteria are expected/m);
    assert.equal(g.st.created.length, 1);
    // an error of the validator (a vague criterion) creates nothing
    writeFileSync(path.join(dir, 'followup.md'), (BODY_64 + RISKS).replace('reports 0 failures', 'works well'));
    const h = fakeGh();
    const e = C(dir, ['issue-create', TITLE, 'followup.md'], { gh: h.gh });
    assert.equal(e.status, 1, e.text);
    assert.match(e.err, /^error: AC-1 is not testable: vague term "works well"$/m);
    assert.deepEqual(h.st.calls, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a project without the task-author skill refuses loudly (nothing created); a specialist role is refused; markdown is refused; usage exits 2', () => {
  const dir = project({ skill: false });
  try {
    writeFileSync(path.join(dir, 'followup.md'), BODY_FULL);
    const g = fakeGh();
    const r = C(dir, ['issue-create', TITLE, 'followup.md'], { gh: g.gh });
    assert.equal(r.status, 1, r.text);
    assert.match(r.err, /the task validator \.agents\/skills\/task-author\/scripts\/validate-task\.mjs is not installed/);
    assert.deepEqual(g.st.calls, []);
    mkdirSync(path.join(dir, '.agents/skills'), { recursive: true });
    cpSync(path.join(repo, 'skills/task-author'), path.join(dir, '.agents/skills/task-author'), { recursive: true });
    for (const role of ['task_author', 'reviewer', 'implementer']) {
      const x = C(dir, ['issue-create', TITLE, 'followup.md'], { gh: g.gh, role });
      assert.equal(x.status, 1, `${role}: ${x.text}`);
      assert.match(x.err, /command denied for/);
    }
    assert.equal(C(dir, ['issue-create', TITLE], { gh: g.gh }).status, 2);
    const f = path.join(dir, '.agents/config.yaml');
    writeFileSync(f, readFileSync(f, 'utf8').replace(/^ {2}adapter: github\n/m, '  adapter: markdown\n'));
    const m = C(dir, ['issue-create', TITLE, 'followup.md'], { gh: g.gh });
    assert.equal(m.status, 1);
    assert.match(m.err, /needs tasks\.adapter github, gitlab, jira, linear or mcp/);
    assert.deepEqual(g.st.calls, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('AC-5: the lead\'s knowledge step and its role file name agent.sh issue-create as the way to open an issue and say it runs the task validator first', () => {
  const life = readFileSync(path.join(repo, 'skills/proofline-lead/references/LIFECYCLE.md'), 'utf8');
  const k = life.slice(life.indexOf('## 7. Knowledge'), life.indexOf('## 8. '));
  assert.match(k, /every issue you open yourself during a run[^\n]*goes through `A issue-create "<title>" <body-file> \[label,label\.\.\.\]`, never `gh issue create`/);
  assert.match(k, /The command runs the task validator first/);
  const lead = readFileSync(path.join(repo, 'roles/lead.md'), 'utf8');
  assert.match(lead, /A tracker issue you open yourself \(a follow-up\) goes only through `agent\.sh issue-create "<title>" <body-file>`, which runs the task validator before the tracker sees it/);
});

test('A442 (issue #460 AC-3, AC-1): with no label argument the body\'s `## Labels` become the issue\'s labels, an unknown one is left out with a warning and the issue is still created; the lead may then edit it with no run', () => {
  const dir = project();
  try {
    writeFileSync(path.join(dir, 'followup.md'), `${BODY_FULL}\n## Labels\n\n- bug\n- nope\n`);
    const g = fakeGh();
    const r = C(dir, ['issue-create', TITLE, 'followup.md'], { gh: g.gh });
    assert.equal(r.status, 0, r.text);
    assert.equal(r.out, 'created GH-43\n');
    assert.deepEqual(g.st.created[0].labels, ['bug']);
    assert.match(r.err, /^warning: GH-43: github adapter: the repository has no label named nope; it was left out$/m);
    assert.equal(readFileSync(path.join(dir, '.agents/local/tracker/created.tsv'), 'utf8'), 'github\tGH-43\n');
    g.st.calls = [];
    const e = C(dir, ['cli', 'task-op', 'edit', 'GH-43', 'A better title', '-'], { gh: g.gh });
    assert.equal(e.status, 0, e.text);
    assert.match(e.out, /^edited$/m);
    assert.ok(g.st.calls.includes('issue edit 43 --title A better title'), g.st.calls.join('\n'));
    // an issue proofline did not create keeps the A393 refusal
    g.st.calls = [];
    const x = C(dir, ['cli', 'task-op', 'edit', 'GH-44', 'T', '-'], { gh: g.gh });
    assert.match(x.err, /^warning: GH-44: task-op edit needs the run of GH-44 \(its recorded source names the issue\); nothing was sent; the run goes on$/m);
    assert.ok(!g.st.calls.some((c) => c.startsWith('issue edit')), g.st.calls.join('\n'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// A459 (issue #482 AC-3): issue-create and the task-author validator give the same verdict on the same body. Before A459 the import that issue-create validates renumbered every
// criterion from AC-1, so a body whose criteria start at AC-3 (taken over from a running task) was created with only warnings while the validator refused it.
const SPLIT_BODY = BODY_FULL.replace('- AC-1: `node --test', '- AC-3: `node --test').replace('- AC-2: the test file', '- AC-4: the test file').replace('- AC-3: the per-file total', '- AC-5: the per-file total');
const MOVED_FROM = '\nMoved from: GH-2 (AC-3, AC-4)\n';
const withLine = (b) => b.replace('- The indexing code itself\n', `- The indexing code itself${MOVED_FROM}`);

test('A459 (#482 AC-3): issue-create refuses exactly when validate-task.mjs refuses the same body, with and without the `Moved from:` line, and the issue keeps its numbers on import', () => {
  const dir = project();
  try {
    /** validate-task.mjs on the body as a task file (H1 + body), the way the task author checks it. @param {string} body */
    const validator = (body) => {
      writeFileSync(path.join(dir, 'task.md'), `# Task: GH-0 — ${TITLE}\n\n${body}`);
      const r = spawnSync(process.execPath, [path.join(repo, 'skills/task-author/scripts/validate-task.mjs'), path.join(dir, 'task.md'), '--json'], { encoding: 'utf8' });
      return { status: r.status, errors: /** @type {string[]} */ (JSON.parse(r.stdout).errors) };
    };
    for (const [body, ok] of [[SPLIT_BODY, false], [withLine(SPLIT_BODY), true]]) {
      const v = validator(body);
      assert.equal(v.status, ok ? 0 : 1, v.errors.join('\n'));
      writeFileSync(path.join(dir, 'followup.md'), body);
      const g = fakeGh();
      const r = C(dir, ['issue-create', TITLE, 'followup.md'], { gh: g.gh });
      assert.equal(r.status, ok ? 0 : 1, r.text);
      assert.deepEqual(r.err.split(/\r?\n/).filter((l) => l.startsWith('error: ')), v.errors.map((e) => `error: ${e}`));
      if (!ok) {
        assert.match(r.err, /^error: AC numbering must be sequential from AC-1: AC-1 is missing/m);
        assert.deepEqual(g.st.calls, []);
        continue;
      }
      // the import of the created issue (batch-plan, start) keeps AC-3, AC-4 and AC-5
      g.st.body = g.st.created[0].body; g.st.title = TITLE;
      const ctx = new Context({ env: cleanEnv(), cwd: dir, stdout: { write: () => true }, stderr: { write: () => true }, scriptPath: path.join(dir, '.agents/scripts/agent.sh'), tools: { gh: g.gh } }, path.join(dir, '.agents/scripts/agent.sh'));
      const out = path.join(dir, '.agents/local/in.md');
      const imp = runTaskAdapter(ctx, 'github', ['import', '43', out]);
      assert.equal(imp?.status, 0, String(imp?.stderr));
      assert.deepEqual([...readFileSync(out, 'utf8').matchAll(/^- (AC-\d+):/gm)].map((m) => m[1]), ['AC-3', 'AC-4', 'AC-5']);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A459 review: the import keeps written numbers only when every criterion carries one (leading zeros dropped); a body that numbers some and not others is numbered 1..n as before', () => {
  const dir = project();
  try {
    const g = fakeGh(); g.st.title = TITLE;
    const ctx = new Context({ env: cleanEnv(), cwd: dir, stdout: { write: () => true }, stderr: { write: () => true }, scriptPath: path.join(dir, '.agents/scripts/agent.sh'), tools: { gh: g.gh } }, path.join(dir, '.agents/scripts/agent.sh'));
    /** the criterion lines the import writes for a body with these criteria lines @param {string} acs */
    const imported = (acs) => {
      g.st.body = BODY_FULL.replace(/- AC-1:[\s\S]*?(?=\n## Out of scope)/, `${acs}\n`);
      const out = path.join(dir, '.agents/local/in.md');
      const imp = runTaskAdapter(ctx, 'github', ['import', '43', out]);
      assert.equal(imp?.status, 0, String(imp?.stderr));
      return [...readFileSync(out, 'utf8').matchAll(/^- (AC-\d+): (.*)$/gm)].map((m) => `${m[1]} ${m[2]}`);
    };
    assert.deepEqual(imported('- AC-1: a\n- b\n- AC-2: c'), ['AC-1 a', 'AC-2 b', 'AC-3 c']);
    assert.deepEqual(imported('- b\n- AC-1: c'), ['AC-1 b', 'AC-2 c']);
    assert.deepEqual(imported('- AC-03: a\n- AC-004: b'), ['AC-3 a', 'AC-4 b']);
    assert.deepEqual(imported('- AC-3: a\n  more of a\n- AC-4: b'), ['AC-3 a', 'AC-4 b']);
    // a body numbered 2, 1 keeps its numbers and stays the validator's numbering error
    assert.deepEqual(imported('- AC-2: a\n- AC-1: b'), ['AC-2 a', 'AC-1 b']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A459 (#482 AC-1, AC-4): agent.sh help has a cli line naming task-op and task-adapter; LIFECYCLE and the lead skill write the whole edit command; the split is one procedure', () => {
  const cli = USAGE_LINES.filter((l) => l.startsWith('  cli '));
  assert.equal(cli.length, 1, USAGE_LINES.join('\n'));
  assert.match(cli[0], /^ {2}cli task-op <create\|edit\|comments\|cancel\|reopen> <args\.\.\.> \| cli task-adapter <adapter> <operation> <args\.\.\.> {3}\(lead, /);
  assert.match(cli[0], /cli task-op edit <ID> <title\|-> <body-file\|->/);
  const life = readFileSync(path.join(repo, 'skills/proofline-lead/references/LIFECYCLE.md'), 'utf8');
  const rows = life.split(/\r?\n/).filter((l) => /^\| `task \[--grill\]` command \||^\| The user asks to change, cancel or reopen a tracker task \|/.test(l));
  assert.equal(rows.length, 2);
  assert.match(rows[0], /`sh \.agents\/scripts\/agent\.sh cli task-op create <title> <body-file> \[label,label\]`/);
  assert.match(rows[1], /`sh \.agents\/scripts\/agent\.sh cli task-op edit <ID> <title\\\|-> <body-file\\\|->`/);
  // the direct start of the core, which the hook refuses in a run, is written nowhere as a command to run
  assert.deepEqual(life.match(/`node \.agents\/scripts\/proofline-core\.mjs cli[^`]*`/g), null);
  const lead = readFileSync(path.join(repo, 'skills/proofline-lead/SKILL.md'), 'utf8');
  assert.match(lead, /`A cli task-op edit <ID> <title\\\|-> <body-file\\\|->`/);
  assert.match(lead, /`A` = `\.agents\/scripts\/agent\.sh`/);
  // AC-4: one procedure: issue-create with `Moved from:`, the edit on the user's request with `Moved to:`, the TASK.md amendment, the tracker number and depends_on
  const split = life.slice(life.indexOf('**Splitting a running task (A459).**'), life.indexOf('\nTask id: '));
  assert.ok(split.length > 0 && split.length < 2000, `the procedure is ${split.length} bytes`);
  for (const re of [/agent\.sh issue-create "<title>" <body-file>/, /`Moved from: <ID> \(AC-3, AC-4\)`/, /on the user's request/, /`sh \.agents\/scripts\/agent\.sh cli task-op edit <ID> - <body-file>`/,
    /`Moved to: <NEW-ID> \(AC-3, AC-4\)`/, /The run's `TASK\.md`/, /`A refreeze <ID> <AMENDMENT>`/, /next free tracker number/, /`depends_on` sets the order/]) assert.match(split, re);
});

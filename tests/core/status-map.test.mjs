// @ts-check
// tasks.status_map (A390, issue #377 AC-4, AC-5, AC-8, AC-9): a project maps proofline's five states to the labels (GitHub, GitLab), workflow states or transitions (Jira) or
// workflow states (Linear) of its tracker. With the key unset every adapter makes exactly the calls it made before (golden file recorded on 0.0.210). A Jira target with no
// direct transition is reached by walking the transitions the tracker offers, each step printed (and recorded by the core); a tracker state the map does not know never stops
// anything. config-check refuses a key that is not one of the five states. Fakes only: no tracker is contacted.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { runGithub } from '../../control-plane/agents/scripts/core/adapters/github.mjs';
import { runGitlab } from '../../control-plane/agents/scripts/core/adapters/gitlab.mjs';
import { runJira, runLinear } from '../../control-plane/agents/scripts/core/adapters/net.mjs';
import { statusMapOf } from '../../control-plane/agents/scripts/core/adapters/lib.mjs';
import { Config, configLines } from '../../control-plane/agents/scripts/core/config.mjs';
import { checkConfigLines } from '../../control-plane/agents/scripts/core/commands/config-check.mjs';
import { unknownKeyWarnings } from '../../control-plane/agents/scripts/core/configkeys.mjs';
import { LADDER, adapterEnv, fakeGh, fakeGlab, fakeJira, fakeLinear, recordUnset } from './tracker-fakes.mjs';
import { repo } from './helpers.mjs';

const FIVE = ['todo', 'in-progress', 'review', 'done', 'parked'];

test('AC-4 golden: with tasks.status_map unset, status (backlog, todo, in-progress, done) and publish make exactly the calls recorded before A390, on all four adapters', async () => {
  const want = JSON.parse(readFileSync(path.join(repo, 'tests/core/golden/tracker/status-unset.json'), 'utf8'));
  assert.deepEqual(await recordUnset({ runGithub, runGitlab, runJira, runLinear }), want);
});

test('AC-4 GitHub and GitLab: each of the five states sends the mapped label; only proofline: labels and mapped labels are removed, another team\'s label stays', async () => {
  const map = { todo: 'status:todo', 'in-progress': 'status:doing', review: 'status:review', done: 'status:done', parked: 'status:on-hold' };
  const { run } = adapterEnv(map);
  const g = fakeGh(); g.st.labels = ['bug', 'team:x', 'proofline:todo'];
  const l = fakeGlab(); l.st.labels = ['bug', 'team:x', 'proofline:todo'];
  for (const s of FIVE) {
    const r = await run(runGithub, { gh: g.gh }, ['status', 'GH-42', s], 'github adapter');
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.endsWith(`${s}\n`), r.out);
    assert.deepEqual([...g.st.labels].sort(), ['bug', /** @type {any} */ (map)[s], 'team:x'].sort(), `github ${s}`);
    const q = await run(runGitlab, { glab: l.glab }, ['status', 'GL-42', s], 'gitlab adapter');
    assert.equal(q.code, 0, q.err);
    assert.deepEqual([...l.st.labels].sort(), ['bug', /** @type {any} */ (map)[s], 'team:x'].sort(), `gitlab ${s}`);
  }
  assert.ok(g.st.calls.includes('issue edit 42 --add-label status:on-hold --remove-label status:done'), g.st.calls.join('\n'));
  // a state the map leaves out keeps its default label
  const part = adapterEnv({ done: 'status:done' });
  const g2 = fakeGh(); g2.st.labels = ['status:done'];
  await part.run(runGithub, { gh: g2.gh }, ['status', 'GH-42', 'review'], 'github adapter');
  assert.deepEqual(g2.st.labels, ['proofline:review']);
});

test('AC-4 and AC-8 Jira: each of the five states reaches its mapped workflow state; with no direct transition the adapter walks the offered transitions in order and prints every step', async () => {
  const map = { todo: 'To Do', 'in-progress': 'In Progress', review: 'In Review', done: 'Done', parked: 'Blocked' };
  const { run } = adapterEnv(map);
  const j = fakeJira(LADDER, 'Backlog');
  const r1 = await run(runJira, { fetch: j.f }, ['status', 'PROJ-1', 'in-progress'], 'jira adapter');
  assert.equal(r1.code, 0, r1.err);
  assert.equal(j.st.status, 'In Progress');
  // Backlog offers only Selected; Selected offers In Progress and Won't Do: the walk takes the nearer step, never a closing one
  assert.equal(r1.out, 'step: Backlog -> Selected\nstep: Selected -> In Progress\nin-progress\n');
  for (const [s, want] of /** @type {const} */ ([['review', 'In Review'], ['done', 'Done'], ['todo', 'To Do'], ['parked', 'Blocked']])) {
    const r = await run(runJira, { fetch: j.f }, ['status', 'PROJ-1', s], 'jira adapter');
    assert.equal(r.code, 0, `${s}: ${r.err}`);
    assert.equal(j.st.status, want, s);
    assert.ok(r.out.endsWith(`${s}\n`), r.out);
  }
  // already there: one read, no transition
  j.st.calls = [];
  const same = await run(runJira, { fetch: j.f }, ['status', 'PROJ-1', 'parked'], 'jira adapter');
  assert.equal(same.code, 0);
  assert.deepEqual(j.st.calls, ['GET /rest/api/3/issue/PROJ-1?fields=status']);
  // a map value may name the transition instead of the state it leads to
  const named = fakeJira({ 'To Do': ['In Progress'] }, 'To Do', { 'In Progress': 'Start work' });
  const t = adapterEnv({ 'in-progress': 'Start work' });
  assert.equal((await t.run(runJira, { fetch: named.f }, ['status', 'PROJ-1', 'in-progress'], 'jira adapter')).code, 0);
  assert.equal(named.st.status, 'In Progress');
});

test('AC-8 the walk is bounded and never repeats a state: an unreachable target is a failure naming the issue, after at most 8 steps', async () => {
  const { run } = adapterEnv({ done: 'Done' });
  // a cycle that never offers Done
  const j = fakeJira({ 'To Do': ['In Progress'], 'In Progress': ['In Review', 'To Do'], 'In Review': ['In Progress', 'To Do'] }, 'To Do');
  const r = await run(runJira, { fetch: j.f }, ['status', 'PROJ-1', 'done'], 'jira adapter');
  assert.equal(r.code, 1);
  assert.match(r.err, /PROJ-1/);
  assert.match(r.err, /Done/);
  const steps = r.out.split('\n').filter((x) => x.startsWith('step: '));
  assert.ok(steps.length <= 8, r.out);
  const to = steps.map((x) => x.replace(/^.* -> /, ''));
  assert.equal(new Set(to).size, to.length, `a state was visited twice: ${r.out}`);
  // a long chain past the bound
  const chain = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`S${i}`, [`S${i + 1}`]]));
  const long = fakeJira(chain, 'S0');
  const lr = await adapterEnv({ done: 'S12' }).run(runJira, { fetch: long.f }, ['status', 'PROJ-1', 'done'], 'jira adapter');
  assert.equal(lr.code, 1);
  assert.equal(lr.out.split('\n').filter((x) => x.startsWith('step: ')).length, 8, lr.out);
});

test('AC-9 a tracker state proofline does not know never stops anything: Jira moves on from QA and says so; a state with no mapping is skipped with a warning and exit 0', async () => {
  const map = { todo: 'To Do', 'in-progress': 'In Progress', review: 'In Review', done: 'Done' };
  const { run } = adapterEnv(map);
  const j = fakeJira(LADDER, 'QA');
  const r = await run(runJira, { fetch: j.f }, ['status', 'PROJ-1', 'done'], 'jira adapter');
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, 'unmapped: QA\nstep: QA -> In Review\nstep: In Review -> Done\ndone\n');
  // parked is not mapped and Jira has no default for it: skipped, nothing is sent
  j.st.calls = [];
  const p = await run(runJira, { fetch: j.f }, ['status', 'PROJ-1', 'parked'], 'jira adapter');
  assert.equal(p.code, 0);
  assert.equal(p.out, 'skipped\n');
  assert.match(p.err, /PROJ-1.*no tracker state is mapped for parked.*tasks\.status_map\.parked/);
  assert.ok(!j.st.calls.some((c) => c.startsWith('POST')), j.st.calls.join('\n'));
  // Linear: an issue in a state the map does not name is moved all the same; a mapped name the team lacks is a failure naming the issue
  const lin = adapterEnv({ ...map, done: 'Done', parked: 'Nope' });
  const n = fakeLinear('QA');
  const lr = await lin.run(runLinear, { fetch: n.f }, ['status', 'ENG-1', 'done'], 'linear adapter');
  assert.equal(lr.code, 0, lr.err);
  assert.equal(lr.out, 'unmapped: QA\nstep: QA -> Done\ndone\n');
  const bad = await lin.run(runLinear, { fetch: n.f }, ['status', 'ENG-1', 'parked'], 'linear adapter');
  assert.equal(bad.code, 1);
  assert.match(bad.err, /ENG-1.*Nope/);
  // GitHub: a label the map does not know (QA) is left alone
  const g = fakeGh(); g.st.labels = ['QA', 'proofline:todo'];
  await adapterEnv(map).run(runGithub, { gh: g.gh }, ['status', 'GH-42', 'done'], 'github adapter');
  assert.deepEqual(g.st.labels.sort(), ['Done', 'QA']);
});

test('AC-4 Linear: each of the five states sets the mapped workflow state (Linear sets any state directly: one step)', async () => {
  const map = { todo: 'Todo', 'in-progress': 'In Progress', review: 'In Review', done: 'Done', parked: 'Backlog' };
  const { run } = adapterEnv(map);
  const n = fakeLinear('Todo');
  for (const s of FIVE) {
    const r = await run(runLinear, { fetch: n.f }, ['status', 'ENG-1', s], 'linear adapter');
    assert.equal(r.code, 0, `${s}: ${r.err}`);
    assert.equal(n.name(), /** @type {any} */ (map)[s], s);
  }
  assert.ok(n.st.calls.some((c) => c.includes('issueUpdate') && c.includes('"s":"s4"')), 'review did not set In Review');
});

test('AC-5 config-check: a tasks.status_map key that is not one of the five states is refused, naming the key; the five states pass and are no unknown key', () => {
  const shipped = readFileSync(path.join(repo, 'control-plane/agents/config.yaml'), 'latin1');
  const withMap = (/** @type {string} */ block) => configLines(shipped.replace(/^ {2}dir: \.agents\/tasks\n/m, `  dir: .agents/tasks\n  status_map:\n${block}`));
  const good = withMap('    todo: proofline:todo\n    in-progress: "In Progress"\n    review: In Review\n    done: Done\n    parked: Blocked\n');
  const g = checkConfigLines(good);
  assert.deepEqual(g.messages, []);
  assert.deepEqual(unknownKeyWarnings(good, g.messages), []);
  const bad = withMap('    doing: In Progress\n');
  const b = checkConfigLines(bad);
  assert.ok(b.messages.some((m) => m.includes('tasks.status_map.doing') && /todo, in-progress, review, done or parked/.test(m)), b.messages.join('\n'));
  const comma = checkConfigLines(withMap('    done: a,b\n'));
  assert.ok(comma.messages.some((m) => m.includes('tasks.status_map.done')), comma.messages.join('\n'));
  // the map the adapters get
  const cfg = new Config('x', good);
  assert.deepEqual(statusMapOf(cfg), { todo: 'proofline:todo', 'in-progress': 'In Progress', review: 'In Review', done: 'Done', parked: 'Blocked' });
  assert.deepEqual(statusMapOf(new Config('x', configLines(shipped))), {});
});

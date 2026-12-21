// @ts-check
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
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

const DRAFTS = '.agents/local/task-author';

test('A477: recorded creation removes only its draft', () => {
  const dir = project();
  try {
    const parent = path.join(dir, DRAFTS);
    mkdirSync(path.join(parent, 'sibling'), { recursive: true });
    for (const [slug, command] of [
      ['followup', ['issue-create']],
      ['new-task', ['cli', 'task-op', 'create']],
    ]) {
      const draft = path.join(parent, slug);
      mkdirSync(draft);
      writeFileSync(path.join(draft, 'body.md'), BODY_FULL);
      writeFileSync(path.join(draft, 'check.md'), 'draft check');
      writeFileSync(path.join(draft, 'NEW.paths'), '');
      const g = fakeGh();
      const r = C(dir, [...command, TITLE, `${DRAFTS}/${slug}/body.md`], { gh: g.gh });
      assert.equal(r.status, 0, r.text);
      assert.equal(r.out, 'created GH-43\n');
      assert.equal(readFileSync(path.join(dir, '.agents/local/tracker/created.tsv'), 'utf8'), 'github\tGH-43\n');
      assert.equal(existsSync(draft), false);
      assert.ok(existsSync(path.join(parent, 'sibling')));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A477: tracker failure, disabled local state and a blocked creation record keep the draft', () => {
  const dir = project();
  try {
    const draft = path.join(dir, DRAFTS, 'draft');
    mkdirSync(draft, { recursive: true });
    writeFileSync(path.join(draft, 'body.md'), BODY_FULL);
    const args = ['issue-create', TITLE, `${DRAFTS}/draft/body.md`];
    const g = fakeGh();
    g.st.fail.push('issue create');
    assert.equal(C(dir, args, { gh: g.gh }).status, 1);
    assert.ok(existsSync(draft));

    const config = path.join(dir, '.agents/config.yaml');
    const original = readFileSync(config, 'utf8');
    writeFileSync(config, original.replace(/^local_state:.*\r?\n/gm, '') + '\nlocal_state: off\n');
    const off = C(dir, args, { gh: fakeGh().gh });
    assert.equal(off.status, 0, off.text);
    assert.match(off.err, /local_state is off/);
    assert.ok(existsSync(draft));

    writeFileSync(config, original);
    const record = path.join(dir, '.agents/local/tracker/created.tsv');
    mkdirSync(record, { recursive: true });
    const blocked = C(dir, args, { gh: fakeGh().gh });
    assert.equal(blocked.status, 0, blocked.text);
    assert.match(blocked.err, /was not written/);
    assert.ok(existsSync(draft));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A477: outside paths, parent traversal and linked drafts never trigger cleanup', (t) => {
  const dir = project();
  try {
    const draft = path.join(dir, DRAFTS, 'draft');
    mkdirSync(draft, { recursive: true });
    writeFileSync(path.join(draft, 'body.md'), BODY_FULL);
    writeFileSync(path.join(dir, 'outside.md'), BODY_FULL);
    try { symlinkSync(draft, path.join(dir, DRAFTS, 'alias'), 'junction'); }
    catch { t.skip('this platform cannot create a junction here'); return; }
    for (const body of ['outside.md', `${DRAFTS}/alias/../draft/body.md`, `${DRAFTS}/alias/body.md`]) {
      const r = C(dir, ['cli', 'task-op', 'create', TITLE, body], { gh: fakeGh().gh });
      assert.equal(r.status, 0, r.text);
      if (body !== 'outside.md') assert.match(r.err, /warning:.*task-author draft/);
      assert.ok(existsSync(path.join(draft, 'body.md')), body);
      assert.ok(existsSync(path.join(dir, DRAFTS, 'alias')), body);
      assert.ok(existsSync(path.join(dir, 'outside.md')), body);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A477: bodies without a slug or below a nested directory are kept', () => {
  const dir = project();
  try {
    mkdirSync(path.join(dir, DRAFTS, 'slug/sub'), { recursive: true });
    for (const body of [`${DRAFTS}/body.md`, `${DRAFTS}/slug/sub/body.md`]) {
      writeFileSync(path.join(dir, body), BODY_FULL);
      const r = C(dir, ['issue-create', TITLE, body], { gh: fakeGh().gh });
      assert.equal(r.status, 0, r.text);
      assert.match(r.err, /warning:.*task-author draft/);
      assert.ok(existsSync(path.join(dir, body)));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A477: a linked body inside a real slug is kept', (t) => {
  const dir = project();
  try {
    const body = `${DRAFTS}/slug/body.md`;
    const target = path.join(dir, 'outside.md');
    mkdirSync(path.dirname(path.join(dir, body)), { recursive: true });
    writeFileSync(target, BODY_FULL);
    try { symlinkSync(target, path.join(dir, body), 'file'); }
    catch { t.skip('this platform cannot create a file symlink here'); return; }
    const r = C(dir, ['issue-create', TITLE, body], { gh: fakeGh().gh });
    assert.equal(r.status, 0, r.text);
    assert.match(r.err, /warning:.*task-author draft/);
    assert.equal(readFileSync(path.join(dir, body), 'utf8'), BODY_FULL);
    assert.equal(readFileSync(target, 'utf8'), BODY_FULL);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A477: split drafts and their paths stay until the last issue is recorded', () => {
  const dir = project();
  try {
    const slug = `${DRAFTS}/split`;
    mkdirSync(path.join(dir, slug), { recursive: true });
    for (const file of ['first.md', 'second.md']) {
      writeFileSync(path.join(dir, slug, file), BODY_FULL);
    }
    writeFileSync(path.join(dir, slug, 'second.paths'), 'src/example.js\n');
    const g = fakeGh();
    const first = C(dir, ['issue-create', TITLE, `${slug}/first.md`], { gh: g.gh });
    assert.equal(first.status, 0, first.text);
    assert.match(first.err, /task-author draft folder kept/);
    assert.equal(existsSync(path.join(dir, slug, 'first.md')), false);
    assert.equal(readFileSync(path.join(dir, slug, 'second.md'), 'utf8'), BODY_FULL);
    assert.equal(readFileSync(path.join(dir, slug, 'second.paths'), 'utf8'), 'src/example.js\n');
    const second = C(dir, ['issue-create', TITLE, `${slug}/second.md`], { gh: g.gh });
    assert.equal(second.status, 0, second.text);
    assert.equal(existsSync(path.join(dir, slug)), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A477: cleanup works through a linked project root', (t) => {
  const dir = project();
  const alias = `${dir}-alias`;
  try {
    try { symlinkSync(dir, alias, 'junction'); }
    catch { t.skip('this platform cannot create a junction here'); return; }
    const body = `${DRAFTS}/slug/body.md`;
    mkdirSync(path.dirname(path.join(dir, body)), { recursive: true });
    writeFileSync(path.join(dir, body), BODY_FULL);
    const r = C(alias, ['issue-create', TITLE, path.join(alias, body)], { gh: fakeGh().gh });
    assert.equal(r.status, 0, r.text);
    assert.equal(existsSync(path.join(dir, DRAFTS, 'slug')), false);
  } finally {
    rmSync(alias, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

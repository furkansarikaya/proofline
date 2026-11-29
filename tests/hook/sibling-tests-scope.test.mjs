// @ts-check
// A388 (issue 379 AC-3): the frozen scope holds the `## Sibling tests` paths of PLAN.md (A362, records.mjs scopeMappings), so the PreToolUse path check of the implementer
// reads them with the same parser (records.mjs siblingTestPaths): a sibling test is editable, any other test is still refused, and `none` adds no path.
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, realpathSync } from 'node:fs';
import { buildContext, finish } from '../../adapters/claude/hooks/lib/context.mjs';
import { handle } from '../../adapters/claude/hooks/events/pretool.mjs';
import { buildTemplate, cleanEnv, copyProject, mkdirSync, writeFileSync, rmSync, join } from './harness.mjs';

/** @type {string} */ let base = '';
/** @type {string} */ let template = '';
/** @type {string} */ let dir = '';

const PLAN = (/** @type {string} */ sib) => `---\nscope:\n  - path: src/site.mjs\n---\n\n# Plan\n\n## Sibling tests\n\n${sib}\n\n## Steps\n\n- \`tests/steps.test.mjs\` is no sibling\n`;

before(() => {
  template = buildTemplate();
  base = realpathSync.native(tempDir('hook-sib-')).replaceAll('\\', '/');
  dir = copyProject(template, base);
  cpSync(new URL('../../control-plane/agents/owns.conf', import.meta.url), join(dir, '.agents/owns.conf'));
  mkdirSync(join(dir, '.agents/local/windows'), { recursive: true });
  writeFileSync(join(dir, '.agents/local/windows/i7'), 'W\n');
  mkdirSync(join(dir, 'tests'), { recursive: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  for (const f of ['tests/site.test.mjs', 'tests/other.test.mjs', 'tests/steps.test.mjs', 'src/site.mjs']) writeFileSync(join(dir, f), 'x\n');
});
after(() => { rmSync(template, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }); });

/** @param {string} p @returns {Promise<string | null>} the deny reason, null when allowed */
async function edit(p) {
  const raw = Buffer.from(JSON.stringify({ cwd: dir, session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: p, old_string: 'x', new_string: 'y' }, agent_type: 'proofline-implementer', agent_id: 'i7' }));
  const ctx = await buildContext('pretool', 'claude', raw, cleanEnv({ CLAUDE_PROJECT_DIR: dir }));
  assert.ok(ctx);
  try {
    const out = (await handle(ctx)) ?? '';
    return out.trim() === '' ? null : JSON.parse(out).hookSpecificOutput.permissionDecisionReason;
  } finally { finish(ctx); }
}

test('a `## Sibling tests` path is editable by the implementer; another test and a backticked path of another section are refused', async () => {
  writeFileSync(join(dir, '.agents/runs/LC/PLAN.md'), PLAN('- `tests/site.test.mjs` asserts the old title'));
  assert.equal(await edit('src/site.mjs'), null, 'the scope path');
  assert.equal(await edit('tests/site.test.mjs'), null, 'the sibling test');
  assert.match(String(await edit('tests/other.test.mjs')), /is outside the paths role implementer owns/);
  assert.match(String(await edit('tests/steps.test.mjs')), /is outside the paths role implementer owns/);
});

test('`## Sibling tests` set to none adds no path', async () => {
  writeFileSync(join(dir, '.agents/runs/LC/PLAN.md'), PLAN('none'));
  assert.match(String(await edit('tests/site.test.mjs')), /is outside the paths role implementer owns/);
  assert.equal(await edit('src/site.mjs'), null);
});

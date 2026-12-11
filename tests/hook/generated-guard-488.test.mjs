// @ts-check
// A455 (issue 488 B-4): while a run is open, the PreToolUse hook refuses a direct Edit, Write, MultiEdit or NotebookEdit (and a Codex patch) of a generated path (ecosystems.json
// `generated_paths`: the EF Core designer file and model snapshot), for every role, with a reason that names the file kind and says to run the generating tool. The migration itself
// stays editable for the implementer, and with no run open the rule does not apply.
import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readdirSync, realpathSync } from 'node:fs';
import { buildContext, finish } from '../../adapters/claude/hooks/lib/context.mjs';
import { handle } from '../../adapters/claude/hooks/events/pretool.mjs';
import { buildTemplate, cleanEnv, copyProject, mkdirSync, writeFileSync, rmSync, join } from './harness.mjs';

const MIG = 'src/App/Migrations/20261211141055_AddMenu.cs';
const DESIGNER = 'src/App/Migrations/20261211141055_AddMenu.Designer.cs';
const SNAPSHOT = 'src/App/Migrations/AppDbContextModelSnapshot.cs';
const ROLES = readdirSync(new URL('../../roles/', import.meta.url)).filter((f) => f.endsWith('.md') && f !== 'README.md').map((f) => f.slice(0, -3)).sort();
const GENERATED = /is a generated file \(generated_paths of \.agents\/ecosystems\.json: the migration tool writes it beside the migration\); do not edit it by hand: run the tool that generates it through the shell instead/;

/** @type {string} */ let base = '';
/** @type {string} */ let runDir = '';
/** @type {string} */ let noRunDir = '';
/** @type {string} */ let noDefDir = '';

/** @param {string} d */
function prepare(d) {
  cpSync(new URL('../../control-plane/agents/owns.conf', import.meta.url), join(d, '.agents/owns.conf'));
  mkdirSync(join(d, '.agents/local/windows'), { recursive: true });
  for (const r of ROLES) writeFileSync(join(d, `.agents/local/windows/${r}1`), 'W\n');
  mkdirSync(join(d, 'src/App/Migrations'), { recursive: true });
  for (const f of [MIG, DESIGNER, SNAPSHOT]) writeFileSync(join(d, f), '// x\n');
  writeFileSync(join(d, '.agents/runs/LC/PLAN.md'), `---\nscope:\n  - path: ${MIG}\n  - path: ${DESIGNER}\n  - path: ${SNAPSHOT}\n---\n`);
}

before(() => {
  base = realpathSync.native(tempDir('hook-gen-')).replaceAll('\\', '/');
  let template = buildTemplate();
  runDir = copyProject(template, base); prepare(runDir);
  noDefDir = copyProject(template, base); prepare(noDefDir); rmSync(join(noDefDir, '.agents/ecosystems.json'), { force: true });
  rmSync(template, { recursive: true, force: true });
  template = buildTemplate({ run: false });
  noRunDir = copyProject(template, base); prepare(noRunDir);
  rmSync(template, { recursive: true, force: true });
});
after(() => { rmSync(base, { recursive: true, force: true }); });

/**
 * One PreToolUse call through the router with the real guards. @param {string} dir @param {string} role ('lead' is the main session) @param {string} tool @param {Record<string, unknown>} input
 * @returns {Promise<string | null>} the deny reason, null when allowed
 */
async function call(dir, role, tool, input) {
  const who = role === 'lead' ? {} : { agent_type: `proofline-${role.replace(/_/g, '-')}`, agent_id: `${role}1` };
  const raw = Buffer.from(JSON.stringify({ cwd: dir, session_id: 's1', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, ...who }));
  const ctx = await buildContext('pretool', 'claude', raw, cleanEnv({ CLAUDE_PROJECT_DIR: dir }));
  assert.ok(ctx);
  try {
    const out = (await handle(ctx)) ?? '';
    return out.trim() === '' ? null : JSON.parse(out).hookSpecificOutput.permissionDecisionReason;
  } finally { finish(ctx); }
}

/** The tool inputs that write PATH. @param {string} p @returns {Array<[string, Record<string, unknown>]>} */
const writes = (p) => [
  ['Edit', { file_path: p, old_string: 'x', new_string: 'y' }],
  ['Write', { file_path: p, content: '// y\n' }],
  ['MultiEdit', { file_path: p, edits: [{ old_string: 'x', new_string: 'y' }] }],
  ['NotebookEdit', { notebook_path: p, new_source: 'y' }],
  ['apply_patch', { input: `*** Begin Patch\n*** Update File: ${p}\n@@\n-// x\n+// y\n*** End Patch\n` }],
];

test('with a run open, every role is refused a direct write of a generated file, and the reason says to run the generating tool', async () => {
  assert.ok(ROLES.includes('implementer') && ROLES.includes('lead') && ROLES.length >= 10, `roles: ${ROLES.join(' ')}`);
  for (const role of ROLES) {
    for (const p of [DESIGNER, SNAPSHOT]) {
      for (const [tool, input] of writes(p)) {
        const why = await call(runDir, role, tool, input);
        assert.match(String(why), GENERATED, `${role} ${tool} ${p}: ${why}`);
      }
    }
  }
});

test('with a run open, the implementer still edits the migration itself and reads the generated file', async () => {
  assert.equal(await call(runDir, 'implementer', 'Edit', { file_path: MIG, old_string: 'x', new_string: 'y' }), null);
  assert.equal(await call(runDir, 'implementer', 'Read', { file_path: DESIGNER }), null);
});

test('with no run open the rule does not apply: the implementer writes the generated file, and the lead is refused only by its own product-file rule', async () => {
  for (const [tool, input] of writes(DESIGNER)) assert.equal(await call(noRunDir, 'implementer', tool, input), null, `${tool} with no run`);
  const lead = await call(noRunDir, 'lead', 'Edit', { file_path: DESIGNER, old_string: 'x', new_string: 'y' });
  assert.doesNotMatch(String(lead), GENERATED);
});

test('F8: with the project\'s .agents/ecosystems.json missing, the guard reads the copy shipped with its core and still refuses', async () => {
  assert.match(String(await call(noDefDir, 'implementer', 'Edit', { file_path: DESIGNER, old_string: 'x', new_string: 'y' })), GENERATED);
});

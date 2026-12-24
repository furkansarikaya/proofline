// @ts-check
// A497 (issue 550 AC-1): in the knowledge step the PreToolUse hook refuses, before it is made, a write of the lead that changes the reviewed text of a plan-scope document, and names the
// way a fix takes; lines added at the end (A424), a document outside the plan scope and a text put back pass. The real router, guards and core, in this process.
import assert from 'node:assert/strict';
import { cpSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { buildContext, finish } from '../../adapters/claude/hooks/lib/context.mjs';
import { handle } from '../../adapters/claude/hooks/events/pretool.mjs';
import { cleanEnv, must, passAll } from '../lib/harness.mjs';
import { DOC, OTHER, PAGE, REVIEWED, RUN, planDocRun, put, read } from '../lib/plandoc-run.mjs';
import { tempDir } from '../lib/tempdir.mjs';
import { refusal, runHook } from './harness.mjs';

const YAML = 'docs/product/flags.yaml';
const OPEN = 'docs/design/OPEN.md';
const CRLF = 'docs/design/CRLF.md';
const BLANK = 'docs/product/my flags.txt';
/** @type {string} */ let base = '';
/** @type {string} */ let template = '';
let n = 0;
before(() => {
  base = realpathSync.native(tempDir('knowledge-doc-'));
  template = planDocRun({ [DOC]: REVIEWED, [YAML]: 'flags: off\n', [OPEN]: '# Open\n\nno line end', [BLANK]: 'a b\n', [CRLF]: '# Data\r\n\r\nplanned\r\n' });
  passAll(template);
  must(template, ['handoff', 'LC', 'CODE_DONE']);
});
after(() => { rmSync(base, { recursive: true, force: true }); });
function project() { const d = path.join(base, `p${++n}`); cpSync(template, d, { recursive: true }); return d.replaceAll('\\', '/'); }

/** One PreToolUse call of the lead: the refusal, null when it may go on. @param {string} d @param {string} tool @param {Record<string, unknown>} input @param {string} [rt] */
async function call(d, tool, input, rt = 'claude') {
  const ctx = await buildContext('pretool', rt, Buffer.from(JSON.stringify({ cwd: d, session_id: 's1', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input })), cleanEnv({ CLAUDE_PROJECT_DIR: d }));
  assert.ok(ctx);
  try { return refusal((await handle(ctx)) ?? ''); } finally { finish(ctx); }
}
const edit = (/** @type {string} */ p, /** @type {string} */ a, /** @type {string} */ b, all = false) => ({ file_path: p, old_string: a, new_string: b, replace_all: all });
const TOLD = /is in the plan scope[^]*agent\.sh amend LC with fix_scope docs\/[^]*follow-up task/;
const patch = (/** @type {string} */ f) => ({ command: `*** Begin Patch\n*** Update File: ${f}\n@@\n-# Data model\n+# Model\n*** End Patch\n` });

test('550 AC-1: every way to change the reviewed text of a plan-scope document is refused with the route of the fix, and nothing is written', async () => {
  const d = project();
  for (const [tool, input] of /** @type {Array<[string, Record<string, unknown>]>} */ ([
    ['Edit', edit(DOC, ' (planned)', '')], ['Edit', edit(`${d}/${DOC}`, 'table', 'view', true)],
    ['MultiEdit', { file_path: DOC, edits: [{ old_string: 'users.\n', new_string: 'users.\n\nA note.\n' }, { old_string: ' (planned)', new_string: '' }] }],
    ['Write', { file_path: DOC, content: REVIEWED.replace(' (planned)', '') }], ['Write', { file_path: DOC, content: '' }],
    ['Bash', { command: `sed -i.bak 's/ (planned)//' ${DOC}` }], ['Bash', { command: `echo x > ${DOC}` }], ['Bash', { command: `echo x >> ${DOC}; sed -i.bak 's/a/b/' ${DOC}` }],
    ['Bash', { command: `cp ${OTHER} ${DOC}` }], ['apply_patch', patch(DOC)],
    ['Edit', edit(CRLF, 'planned', 'built')], ['Edit', edit(YAML, 'off\n', 'off\nmore: on\n')], ['Bash', { command: `echo x >> ${YAML}` }],
    ['Bash', { command: `echo ' more' >> ${OPEN}` }],
  ])) assert.match((await call(d, tool, input, tool === 'apply_patch' ? 'codex' : 'claude')) ?? 'allowed', TOLD, `${tool} ${JSON.stringify(input)}`);
  assert.equal(read(d, DOC), REVIEWED);
});

test('550 AC-1: lines added at the end, a document outside the plan scope and the reviewed text put back are let through', async () => {
  const d = project();
  for (const [tool, input] of /** @type {Array<[string, Record<string, unknown>]>} */ ([
    ['Edit', edit(DOC, 'users.\n', 'users.\n\n## Note\n\nBuilt, costs $& and $1.\n')], ['Write', { file_path: DOC, content: `${REVIEWED}\n## Note\n` }],
    ['Bash', { command: `echo 'a note' >> ${DOC}` }], ['Bash', { command: `printf 'a note\\n' >> "${d}/${DOC}"` }],
    ['Edit', edit(CRLF, 'planned\n', 'planned\n\nA note.\n')],
    ['Bash', { command: `echo 'see DATA_MODEL.md' >> ${DOC}` }],
    ['Edit', edit(PAGE, 'integer', 'bigint')], ['Write', { file_path: 'docs/design/NEW.md', content: '# New\n' }], ['Write', { file_path: 'docs/design/DESIGN.md', content: '# Design\n' }], ['Write', { file_path: 'docs/adr/0009-x.md', content: '# X\n' }],
    ['Edit', edit(OTHER, 'users.\n', 'users.\n\nA note.\n')], ['Bash', { command: `echo 'a note' >> ${OTHER}` }], ['Write', { file_path: 'docs/wiki/concepts/users.md', content: '# Users\n' }],
  ])) assert.equal(await call(d, tool, input), null, `${tool} ${JSON.stringify(input)}`);
  put(d, DOC, REVIEWED.replace(' (planned)', ''));
  assert.match((await call(d, 'Bash', { command: `echo x >> ${DOC}` })) ?? 'allowed', TOLD, 'an addition to a changed text');
  // F3: the content the gates passed may be put back whatever the file is; anything else in the same file stays refused
  for (const [f, text] of [[DOC, REVIEWED], [OPEN, '# Open\n\nno line end'], [YAML, 'flags: off\n'], [BLANK, 'a b\n']]) {
    put(d, f, 'other\n');
    assert.equal(await call(d, 'Write', { file_path: f, content: text }), null, `the passed content of ${f} put back`);
    assert.match((await call(d, 'Write', { file_path: f, content: `x ${text}` })) ?? 'allowed', TOLD, `another content of ${f}`);
  }
  const was = read(d, OTHER); put(d, OTHER, 'other\n');
  assert.equal(await call(d, 'Write', { file_path: OTHER, content: was }), null, 'the text of a contract outside the plan scope put back');
});

test('550 F1: the text of an existing design contract outside the plan scope is refused in the knowledge step, with the route of the fix', async () => {
  const d = project();
  for (const [tool, input] of /** @type {Array<[string, Record<string, unknown>]>} */ ([
    ['Edit', edit(OTHER, 'integer', 'bigint')], ['Write', { file_path: OTHER, content: '# Conventions\n' }], ['Bash', { command: `sed -i.bak 's/integer/bigint/' ${OTHER}` }], ['Bash', { command: `rm ${OTHER}` }],
    ['Bash', { command: `echo x >> ${OTHER}; cd docs/design && sed -i.bak 's/integer/x/' CONVENTIONS.md` }],
  ])) assert.match((await call(d, tool, input)) ?? 'allowed', /is a design contract[^]*agent\.sh amend LC with fix_scope docs\/design\/CONVENTIONS\.md and plan_change: yes[^]*follow-up task/, `${tool} ${JSON.stringify(input)}`);
});

test('550 F5: a command that adds to the document and writes it under another spelling is no addition', async () => {
  const d = project();
  for (const command of [
    `echo x >> ${DOC}; cd docs/design && sed -i.bak 's/planned/x/' DATA_MODEL.md`, `echo x >> ${DOC}; sed -i.bak 's/a/b/' docs/design/./DATA_MODEL.md`,
    `echo x >> ${DOC}; sed -i.bak 's/a/b/' docs/design/DATA_"MODEL".md`, `echo x >> ${DOC}; cd docs/design; rm data_model.md`, `sed -i.bak 's/a/b/' docs/design/./DATA_MODEL.md >> ${DOC}`,
  ]) assert.match((await call(d, 'Bash', { command })) ?? 'allowed', TOLD, command);
});

test('550 AC-1: a run that ended FAILED binds no gate, so its documents may be updated; a product path stays refused in both', async () => {
  const d = project();
  assert.match((await call(d, 'Edit', edit('impl.txt', 'impl', 'x'))) ?? '', /the lead writes only run artifacts/);
  put(d, `${RUN}/RUN.yaml`, read(d, `${RUN}/RUN.yaml`).replace(/^( {2}state: )"?CODE_DONE"?$/m, '$1FAILED'));
  assert.equal(await call(d, 'Edit', edit(DOC, ' (planned)', '')), null);
  assert.match((await call(d, 'Edit', edit('impl.txt', 'impl', 'x'))) ?? '', /the lead writes only run artifacts/);
});

test('550 AC-1: the real hook process refuses the edit and ends with status 0', async () => {
  const d = project();
  const r = await runHook('node', d, 'pretool', { hook_event_name: 'PreToolUse', tool_name: 'Edit', session_id: 's', tool_input: edit(DOC, ' (planned)', '') }, {});
  assert.equal(r.status, 0, r.stderr);
  assert.match(refusal(r.stdout) ?? 'allowed', TOLD);
});

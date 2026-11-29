// @ts-check
// Night mode with the mcp task source (A394, issue #378 AC-5): `batch-plan` waits (exit 75) with one read request per named task until the lead (this test, the fake
// MCP tool) returned each read with `agent.sh mcp-result read`, then writes the local copies and lists their sha256 in the summary the user approves; the night run starts
// from the copy with `--batch-copy` without a new read, and an edited copy is refused. No network, no tracker tool.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync } from 'node:fs';
import { test } from 'node:test';
import { AB, batchApprove, bnew, binstall, fakes, has, lines, nextline, path, read, repo, rmSync, summaryOf, writeFileSync } from './batch-lib.mjs';

const sha = (/** @type {string} */ t) => createHash('sha256').update(Buffer.from(t, 'utf8')).digest('hex');
const ISSUE = (/** @type {string} */ title, /** @type {string} */ goal, ac = true) => [`# ${title}`, '', '## Goal', '', goal, '', ...(ac ? ['## Acceptance criteria', '', '- it works', '- nothing else breaks', ''] : []),
  '## Out of scope', '', '- other', '', '## Constraints', '', '- keep it small', '', '## Risks', '', '- none', '', '## Suggested class', '', 'STANDARD', ''].join('\n');

test('AC-5: batch-plan waits for the MCP reads, then binds the copies to the summary; --batch-copy starts without a new read; an edited copy is refused', () => {
  const F = fakes();
  const dir = bnew();
  writeFileSync(`${dir}/.agents/config.yaml`, read(`${dir}/.agents/config.yaml`).replace(/^ {2}adapter: markdown\n/m, '  adapter: mcp\n  mcp:\n    read_tool: tracker_read\n    update_tool: tracker_update\n'));
  cpSync(path.join(repo, 'control-plane/agents/templates/tasks'), `${dir}/.agents/templates/tasks`, { recursive: true });
  binstall(dir, { remote: false });
  const bd = `${dir}/.agents/local/batch`;
  const w = AB(F, dir, ['batch-plan', 'GH-12', 'GH-13']);
  assert.equal(w.status, 75, w.text);
  assert.equal(w.out, 'MCP-READ-REQUEST tool=tracker_read ref=GH-12\nMCP-READ-REQUEST tool=tracker_read ref=GH-13\n');
  assert.match(w.err, /batch: waiting for the lead: .*nothing was written/);
  assert.ok(!has(`${bd}/SUMMARY.md`) && !has(`${bd}/tasks`), 'a waiting plan wrote a summary or a copy');
  // the lead reads both with the tool and returns them; GH-13 lacks its criteria
  writeFileSync(`${dir}/r12.md`, ISSUE('Lookup default', 'Return the default for an empty key.'));
  writeFileSync(`${dir}/r13.md`, ISSUE('Thin issue', 'No criteria here.', false));
  for (const id of ['12', '13']) assert.equal(AB(F, dir, ['mcp-result', 'read', `GH-${id}`, '--file', `${dir}/r${id}.md`]).status, 0);
  const p = AB(F, dir, ['batch-plan', 'GH-12', 'GH-13']);
  assert.equal(p.status, 0, p.text);
  const copy = `${bd}/tasks/GH-12.md`;
  const text = read(copy);
  assert.ok(text.startsWith('# Task: GH-12 — Lookup default') && text.includes('Source: mcp mcp://tracker_read/GH-12'), text);
  assert.deepEqual(lines(`${bd}/tasks.tsv`), [`GH-12\t${sha(text)}\tmcp`]);
  const sum = summaryOf(dir);
  assert.ok(sum.includes(`- task copy GH-12 sha256:${sha(text)}`), 'the copy hash is not in the summary');
  assert.match(sum, /^- GH-13: .*acceptance_criteria/m);
  batchApprove(dir);
  assert.match(nextline(F, dir), /agent\.sh start GH-12 --batch-copy/);
  // the stored reads are gone: the night start needs none, it works from the approved copy
  rmSync(`${dir}/.agents/local/mcp`, { recursive: true, force: true });
  writeFileSync(copy, `${text}\nextra\n`);
  const bad = AB(F, dir, ['start', 'GH-12', '--batch-copy']);
  assert.notEqual(bad.status, 0, bad.text);
  assert.match(bad.text, /local copy of GH-12 changed after the batch was planned/);
  writeFileSync(copy, text);
  const ok = AB(F, dir, ['start', 'GH-12', '--batch-copy']);
  assert.equal(ok.status, 0, ok.text);
  assert.ok(!ok.out.includes('MCP-READ-REQUEST'), 'the night start asked for a new read');
  const task = read(`${dir}/.agents/runs/GH-12/TASK.md`);
  assert.match(task, /## Context\n\nSource: mcp mcp:\/\/tracker_read\/GH-12\n/, 'the run does not record the mcp source');
  assert.match(ok.out, /^MCP-UPDATE-REQUEST tool=tracker_update ref=GH-12 state=in-progress$/m, 'the run start sent no update request');
});

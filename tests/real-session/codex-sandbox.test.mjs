// @ts-check
// The Codex launch check (codex-sandbox.mjs) needs the Codex CLI and is not CI; what CI covers without it: the script's no-Codex behaviour, the sandbox arguments
// `dispatch.sh codex-profile` prints (A415: danger-full-access, no permission profile) and the reading of the sandbox modes from `codex exec --help`.
import { tempDir } from '../lib/tempdir.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { project, scripts } from '../lib/harness.mjs';
import { launchArgs, sandboxModes } from './codex-sandbox.mjs';

test('without the Codex CLI the script says so and exits 0', () => {
  const r = spawnSync(process.execPath, [path.join(import.meta.dirname, 'codex-sandbox.mjs')], { encoding: 'utf8', env: { PATH: tempDir('no-codex-'), HOME: '/nonexistent' } });   // node by absolute path; its own folder may hold a codex
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'codex-sandbox: the Codex CLI is not installed; nothing checked\n');
});

test('A415: the worker launch arguments are -s danger-full-access, with no permission profile', () => {
  const d = project({ cls: 'STANDARD' });
  copyFileSync(path.join(scripts, 'dispatch.sh'), path.join(d, '.agents/scripts/dispatch.sh'));
  mkdirSync(path.join(d, '.agents/runs/LC'), { recursive: true });
  const args = launchArgs(d);
  assert.deepEqual(args, ['-s', 'danger-full-access']);
  assert.doesNotMatch(args.join('\n'), /proofline-worker|workspace-write|default_permissions/);
});

test('the sandbox modes are read from the --sandbox entry of codex exec --help', () => {
  const help = '  -s, --sandbox <SANDBOX_MODE>\n          Select the sandbox policy\n\n          [possible values: read-only, workspace-write, danger-full-access]\n\n      --other\n          [possible values: a, b]\n';
  assert.deepEqual(sandboxModes(help), ['read-only', 'workspace-write', 'danger-full-access']);
  assert.deepEqual(sandboxModes('no such option'), []);
});

// @ts-check
// A494 (issue 552 AC-4): the "no RED record yet" notice comes from the PreToolUse hook. A dispatch whose implementer it may not reach (a command-template runtime, a Claude worker
// without the wired hook) says so on its output; a dispatch with the wired hook, and any other role, says nothing.
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { test } from 'node:test';
import { skipOnWin32 } from '../lib/winpath.mjs';
import { fixture } from './dispatch-lib.mjs';

const fakeTest = skipOnWin32(test, 'starts a shell-script fake runtime from a temp folder; on Windows only a real .exe outside temp folders runs, by design (A252, A262)');
const SAID = /this implementer may not be told at a write that a scope path has no RED record yet \(A494\)/;

fakeTest('552 AC-4: a dispatch names the implementer runtime the RED notice may not reach, and only that one', async () => {
  const fx = fixture();
  const go = async (/** @type {string[]} */ args) => { fx.reset(); const r = await fx.dispatch(['LC', ...args]); assert.equal(r.code, 0, r.err); return r.err; };
  assert.match(await go(['implementer', '--runtime', 'mycli']), /the runtime mycli is started through dispatch\.command_template/);
  assert.match(await go(['implementer', '--runtime', 'mycli']), SAID);
  assert.doesNotMatch(await go(['reviewer', '--runtime', 'mycli']), SAID);
  assert.doesNotMatch(await go(['implementer', '--runtime', 'codex']), SAID);
  fx.setConfig({ extra: { claude_permission_mode: 'acceptEdits' } });
  assert.doesNotMatch(await go(['implementer', '--runtime', 'claude']), SAID);
  rmSync(fx.file('.claude/settings.json'));
  const e = await go(['implementer', '--runtime', 'claude']);
  assert.match(e, /hook is not wired in \.claude\/settings\.json/); assert.match(e, SAID);
});

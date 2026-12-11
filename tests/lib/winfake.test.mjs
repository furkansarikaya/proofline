// @ts-check
// tests/lib/winfake.mjs (A457, issue 497): the compiled launcher is built once per process in a folder that lives as long as the process, so a second caller still gets it after the
// folder of the first caller (a sandbox of tests/core/frontend-lib.mjs) was removed. Off Windows the compiler is a stand-in found through WINDIR, the seam the helper already reads; on
// Windows the real csc.exe builds it. The copy, the .cfg file and the build count are what the helper does on every platform.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { tmp } from './harness.mjs';
import { fakeExe } from './winfake.mjs';

test('two sandboxes in one process: the second gets the launcher after the first sandbox\'s folder is gone, and it is compiled once', () => {
  const log = path.join(tmp('wf-log'), 'csc.log');
  if (process.platform !== 'win32') {
    const windir = tmp('wf-windir');
    const csc = path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    mkdirSync(path.dirname(csc), { recursive: true });
    // the stand-in compiler: writes the /out: file and logs one line per build
    writeFileSync(csc, `#!/bin/sh\nfor a in "$@"; do case "$a" in /out:*) printf 'MZ' > "\${a#/out:}" ;; esac; done\necho built >> '${log}'\n`);
    chmodSync(csc, 0o755);
    process.env.WINDIR = windir;
  }
  const script = path.join(tmp('wf-script'), 'tool.mjs');
  writeFileSync(script, 'process.exit(0);\n');
  const first = tmp('wf-sandbox');   // the first sandbox: its bin, removed by its cleanup before the second sandbox is made
  const binA = path.join(first, 'bin'); mkdirSync(binA);
  const a = fakeExe(binA, 'claude', script);
  assert.ok(existsSync(a));
  rmSync(first, { recursive: true, force: true });
  const second = tmp('wf-sandbox');
  const binB = path.join(second, 'bin'); mkdirSync(binB);
  const b = fakeExe(binB, 'claude', script);
  assert.ok(existsSync(b), 'the second sandbox has no launcher');
  assert.equal(readFileSync(`${b}.cfg`, 'utf8'), `${process.execPath}\n${script}\n`);
  if (process.platform !== 'win32') assert.equal(readFileSync(log, 'utf8'), 'built\n', 'the launcher was compiled more than once');
});

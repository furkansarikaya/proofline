// @ts-check
// A455 review round 2 (R3): every skill script the control plane starts as a child is started by its real path (core/paths.mjs skillScript). Several scripts run their main() only
// when argv[1] resolves to their own path, and Node gives a main module its real path: through a linked project path such a validator did nothing and exited 0, which the caller read
// as accepted. This file keeps the list of spawn sites as data, checks that the list is complete and that each site uses the helper, and starts each script through a link with an
// input it must refuse: the exit status must not be 0.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { skillScript } from '../../control-plane/agents/scripts/core/paths.mjs';
import { repo, tmp } from '../lib/harness.mjs';

const CORE = path.join(repo, 'control-plane/agents/scripts/core');
const BAD = path.join(path.parse(repo).root, 'nonexistent-skill-input', 'x');
/** The spawn sites: core file (relative to core/), the skill script, an argument list its validator must refuse. */
const SITES = [
  ['commands/runcmds.mjs', 'design-sync/scripts/design-sync.mjs', ['--root', BAD]],
  ['doctor.mjs', 'verify-proof/scripts/runtime-versions.mjs', [BAD]],
  ['freeze.mjs', 'plan-contract/scripts/validate-plan.mjs', [BAD]],
  ['issuecreate.mjs', 'task-author/scripts/validate-task.mjs', [BAD]],
  ['knowledge.mjs', 'llm-wiki/scripts/validate-wiki.mjs', [BAD]],
  ['qacorrect.mjs', 'qa-plan/scripts/validate-qa.mjs', [BAD]],
  ['record.mjs', 'visual-proof/scripts/lint-source.mjs', [BAD]],
  ['record.mjs', 'visual-proof/scripts/validate-visual.mjs', [BAD]],
  ['resultutil.mjs', 'proof-review/scripts/gate.mjs', [BAD]],
  ['resultutil.mjs', 'proof-review/scripts/validate-findings.mjs', [BAD]],
  ['resultutil.mjs', 'test-trust/scripts/gate.mjs', [BAD]],
  ['resultutil.mjs', 'verify-proof/scripts/validate-verify.mjs', [BAD]],
  ['submit.mjs', 'test-trust/scripts/validate-findings.mjs', [BAD]],
];

/** Every (core file, skill script) a core file that starts node names in code (not in a comment). */
function spawnedScripts() {
  /** @type {string[]} */ const out = [];
  const walk = (/** @type {string} */ d) => {
    for (const f of readdirSync(d)) {
      const p = path.join(d, f);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!p.endsWith('.mjs')) continue;
      const t = readFileSync(p, 'utf8');
      if (!/process\.execPath|nodeRun\(/.test(t)) continue;
      for (const l of t.split(/\r?\n/)) {
        if (/^\s*(\/\/|\*)/.test(l)) continue;
        for (const m of l.matchAll(/[`'"][^`'"]*skills\/([a-z-]+)\/scripts\/([a-z-]+\.mjs)/g)) out.push(`${path.relative(CORE, p).split(path.sep).join('/')} ${m[1]}/scripts/${m[2]}`);
      }
    }
  };
  walk(CORE);
  return [...new Set(out)].sort();
}

test('the list of spawn sites is complete, and every site starts its script through skillScript', () => {
  assert.deepEqual(spawnedScripts(), SITES.map(([f, s]) => `${f} ${s}`).sort(), 'a core file starts a skill script this test does not list: add it to SITES with an input it must refuse');
  for (const [f] of SITES) assert.match(readFileSync(path.join(CORE, f), 'utf8'), /skillScript\(/, `${f} does not start its skill script through skillScript`);
});

test('each listed skill script, started the way the control plane starts it through a linked path, refuses an input it must refuse', (t) => {
  const d = tmp('skill-link');
  const link = path.join(d, 'skills');
  try { symlinkSync(path.join(repo, 'skills'), link, 'dir'); } catch (e) { t.skip(`a directory link cannot be created here (${e instanceof Error ? e.message : String(e)}); the real-path rule is then not exercised`); return; }
  for (const [, s, args] of SITES) {
    const r = spawnSync(process.execPath, [skillScript(path.join(link, s)), ...args], { encoding: 'utf8', timeout: 60000 });
    assert.notEqual(r.status, 0, `${s} through a link accepted an input it must refuse: ${r.stdout}${r.stderr}`);
  }
});

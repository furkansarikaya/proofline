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
import { skillDir, skillFile, skillScript, skillsHome } from '../../control-plane/agents/scripts/core/paths.mjs';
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
  ['qarebind.mjs', 'exploit-proof/scripts/diff-manifests.mjs', [BAD]],
  ['record.mjs', 'visual-proof/scripts/lint-source.mjs', [BAD]],
  ['record.mjs', 'visual-proof/scripts/validate-visual.mjs', [BAD]],
  ['resultutil.mjs', 'proof-review/scripts/gate.mjs', [BAD]],
  ['resultutil.mjs', 'proof-review/scripts/validate-findings.mjs', [BAD]],
  ['resultutil.mjs', 'test-trust/scripts/gate.mjs', [BAD]],
  ['resultutil.mjs', 'verify-proof/scripts/validate-verify.mjs', [BAD]],
  ['submit.mjs', 'test-trust/scripts/validate-findings.mjs', [BAD]],
];

/** The code lines (not comments) of every core file, as [relative file, line]. */
function codeLines() {
  /** @type {Array<[string, string]>} */ const out = [];
  const walk = (/** @type {string} */ d) => {
    for (const f of readdirSync(d)) {
      const p = path.join(d, f);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!p.endsWith('.mjs')) continue;
      for (const l of readFileSync(p, 'utf8').split(/\r?\n/)) if (!/^\s*(\/\/|\*)/.test(l)) out.push([path.relative(CORE, p).split(path.sep).join('/'), l]);
    }
  };
  walk(CORE);
  return out;
}

/** Every (core file, skill script) a core file starts through skillScript (A458: `skillScript(home, '<skill>', '<script>')`). */
function spawnedScripts() {
  /** @type {string[]} */ const out = [];
  for (const [f, l] of codeLines()) for (const m of l.matchAll(/skillScript\([^,()]+(?:\([^()]*\))?,\s*'([a-z-]+)',\s*'([a-z-]+\.mjs)'\)/g)) out.push(`${f} ${m[1]}/scripts/${m[2]}`);
  return [...new Set(out)].filter((s) => !IN_PROCESS.includes(s)).sort();
}
/** Skill scripts a core file loads IN PROCESS (createRequire on the real path from skillScript), not as a child: the main-module trap of the spawn rule does not apply to them. */
const IN_PROCESS = ['approve.mjs test-trust/scripts/gate.mjs'];

/**
 * A458 (fix round 1, R2): the core files that may spell a skill path (`.agents/skills`, `skills/<name>/scripts`) in code, each with its reason. Every other file reaches a skill only
 * through paths.mjs (`skillsHome`, `skillFile`, `skillDir`, `skillScript`, `skillShown`), so a site cannot start or read the run worktree's copy by naming `${ctx.root}/.agents/skills`.
 */
const SKILL_PATH_ALLOWED = {
  'paths.mjs': 'the resolver itself',
  'batchplan.mjs': 'a refusal message that names the task-author validator; starts nothing',
  'freeze.mjs': 'a refusal message that names the plan-contract validator; starts nothing (the spawn goes through skillScript)',
  'commands/verify.mjs': 'a refusal message that names the plan-contract validator; starts nothing',
  'codetrust.mjs': 'the code-trust comparison of the installed files with the plugin\'s (reads bytes, starts nothing)',
  'install.mjs': 'the installer copies the plugin\'s skills into .agents/skills',
  'doctor.mjs': 'reports which skills are installed and which files are gone (starts nothing from a project)',
  'contextsize.mjs': 'measures the size of the installed skill texts',
  'proflinecli.mjs': 'a message that names the lead skill file',
  'ctlcheck.mjs': 'A472: the list of folders a runtime loads from the worktree, compared byte for byte with the main tree\'s; starts and reads no skill',
};

test('the list of spawn sites is complete, and every site starts its script through skillScript', () => {
  assert.deepEqual(spawnedScripts(), SITES.map(([f, s]) => `${f} ${s}`).sort(), 'a core file starts a skill script this test does not list: add it to SITES with an input it must refuse');
});

test('A458 R2: no core file outside paths.mjs spells a skill path in code (a site must take the main tree\'s copy through skillsHome), unless the allow-list says why', () => {
  const offenders = [...new Set(codeLines().filter(([f, l]) => !(f in SKILL_PATH_ALLOWED) && /\.agents\/skills|skills\/[a-z-]+\/scripts|skills\/\$\{/.test(l)).map(([f, l]) => `${f}: ${l.trim().slice(0, 120)}`))];
  assert.deepEqual(offenders, [], 'a skill path built outside paths.mjs');
  for (const f of Object.keys(SKILL_PATH_ALLOWED)) assert.ok(codeLines().some(([g, l]) => g === f && /\.agents\/skills|skills\/[a-z-]+\/scripts|skills\/\$\{|skills`/.test(l)), `${f} is allowed but spells no skill path: drop it from the list`);
});

test('A458 R2: skillScript, skillFile and skillDir refuse a plain path (only the SkillsHome of skillsHome(ctx))', () => {
  for (const f of [() => skillScript(/** @type {any} */ (repo), 'proof-review', 'gate.mjs'), () => skillFile(/** @type {any} */ (repo), 'x', 'y.mjs'), () => skillDir(/** @type {any} */ (repo), 'x')]) assert.throws(f, TypeError);
});

test('each listed skill script, started the way the control plane starts it through a linked path, refuses an input it must refuse', (t) => {
  const d = tmp('skill-link');
  const link = path.join(d, 'skills');
  try { symlinkSync(path.join(repo, 'skills'), link, 'dir'); } catch (e) { t.skip(`a directory link cannot be created here (${e instanceof Error ? e.message : String(e)}); the real-path rule is then not exercised`); return; }
  for (const [, s, args] of SITES) {
    const [skill, , script] = s.split('/');
    const r = spawnSync(process.execPath, [skillScript(skillsHome({ trustedScripts: path.join(d, 'scripts') }), skill ?? '', script ?? ''), ...args], { encoding: 'utf8', timeout: 60000 });   // A458: the home is the folder that holds `skills` (here the link)
    assert.notEqual(r.status, 0, `${s} through a link accepted an input it must refuse: ${r.stdout}${r.stderr}`);
  }
});

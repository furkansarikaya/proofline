// @ts-check
// Real Codex launch check (A415; it replaced the permission-profile probe of A199, A203, A386), no model call: a Codex worker of every role runs WITHOUT the OS sandbox, as a Claude
// worker, and the proofline hooks guard both runtimes. The script checks that the installed Codex CLI offers the sandbox mode the dispatcher selects (`codex exec --sandbox
// danger-full-access`), and that `dispatch.sh codex-profile <ID>` (the sandbox arguments the dispatcher passes) prints exactly that mode and no permission profile, for a run in the
// main tree and for a run in a worktree. Needs the Codex CLI; without it the script says so and exits 0. Not part of CI (the arguments are covered by
// tests/real-session/codex-sandbox.test.mjs, tests/core/codex-sandbox-permission.test.mjs and tests/core/dispatch-golden.test.mjs; the hook parity by tests/hook/codex-parity.test.mjs).
// A real Codex session that launches Chromium under these arguments is a manual trial (issue 408 AC-2), recorded in the pull request.
//   node tests/real-session/codex-sandbox.mjs
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { A, cleanEnv, git, scripts, project } from '../lib/harness.mjs';

/** @param {string} bin @param {string} [pathEnv] */
export function onPath(bin, pathEnv = process.env.PATH ?? '') {
  return pathEnv.split(path.delimiter).some((d) => d !== '' && existsSync(path.join(d, bin)));
}

/** The shell's `die`. @param {string} msg @returns {never} */
function die(msg) { console.error(`FAIL: ${msg}`); process.exit(1); }

/** The sandbox arguments a Codex worker of the run LC gets, as `dispatch.sh codex-profile LC` prints them (one per line). @param {string} runRoot */
export function launchArgs(runRoot) {
  const r = spawnSync('sh', [path.join(runRoot, '.agents/scripts/dispatch.sh'), 'codex-profile', 'LC'], { cwd: runRoot, encoding: 'utf8', env: cleanEnv() });
  return r.stdout.split('\n').filter((l, i, a) => !(i === a.length - 1 && l === ''));
}

/** The sandbox modes `codex exec --help` lists for `--sandbox` (empty when the help has no such line). @param {string} help */
export function sandboxModes(help) {
  const at = help.indexOf('--sandbox');
  const m = at < 0 ? null : /possible values: ([^\]]+)\]/.exec(help.slice(at));
  return m === null ? [] : m[1].split(',').map((s) => s.trim());
}

function main() {
  if (!onPath('codex')) { console.log('codex-sandbox: the Codex CLI is not installed; nothing checked'); return 0; }
  const version = spawnSync('codex', ['--version'], { encoding: 'utf8' }).stdout.trim();
  const help = spawnSync('codex', ['exec', '--help'], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } }).stdout ?? '';
  const modes = sandboxModes(help);
  if (!modes.includes('danger-full-access')) die(`A415: ${version} does not offer the sandbox mode danger-full-access (codex exec --sandbox values: ${modes.join(', ') || 'none found'})`);
  console.log(`ok: A415 ${version} offers codex exec --sandbox danger-full-access (values: ${modes.join(', ')})`);

  for (const where of ['main', 'worktree']) {
    const main = project({ cls: 'STANDARD' });
    copyFileSync(path.join(scripts, 'dispatch.sh'), path.join(main, '.agents/scripts/dispatch.sh'));
    mkdirSync(path.join(main, '.agents/runs/LC'), { recursive: true });
    git(main, ['add', '-A']); git(main, ['commit', '-q', '-m', 'fixture']);
    let runRoot = main;
    if (where === 'worktree') {
      const rw = A(main, ['worktree-add', 'RW-1']);
      if (rw.status !== 0) die(`A415 worktree-add: ${rw.text}`);
      const wt = realpathSync(path.join(main, '.agents/local/worktrees/RW-1'));
      mkdirSync(path.join(wt, '.agents/runs'), { recursive: true });
      cpSync(path.join(main, '.agents/runs/LC'), path.join(wt, '.agents/runs/LC'), { recursive: true });
      for (const e of ['scripts', 'hooks']) if (existsSync(path.join(main, '.agents', e))) { rmSync(path.join(wt, '.agents', e), { recursive: true, force: true }); cpSync(path.join(main, '.agents', e), path.join(wt, '.agents', e), { recursive: true }); }
      copyFileSync(path.join(main, '.agents/config.yaml'), path.join(wt, '.agents/config.yaml'));
      runRoot = wt;
    }
    const args = launchArgs(runRoot);
    if (args.join(' ') !== '-s danger-full-access') die(`A415 (${where}) the Codex worker's sandbox arguments: want "-s danger-full-access", got "${args.join(' ')}"`);
    console.log(`ok: A415 (${where}) dispatch.sh gives a Codex worker -s danger-full-access and no permission profile`);
  }
  console.log('codex-sandbox: passed');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) process.exitCode = main();

// @ts-check
// Shared helpers of the Node hook tests: a throwaway installed-project fixture (the scaffold of the legacy self-tests, the core beside agent.sh),
// the two hooks run on the same recorded input, and a normalised view of what they left on disk.
import { tempDir } from '../lib/tempdir.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { realpathSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { tmpdir as osTmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { cleanEnv } from '../lib/harness.mjs';
import { buildRecipe } from '../lib/recipe.mjs';

/** The temp directory in its long physical form: on a Windows runner `os.tmpdir()` is the 8.3 short path (`C:\\Users\\RUNNER~1\\...`) while git, the guards and `realpathSync.native` give `C:\\Users\\runneradmin\\...`; a test that compares paths must not mix the two (A246). */
export const tmpdir = () => realpathSync.native(osTmpdir());

export const repo = resolve(import.meta.dirname, '../..');
/** The hook under test: HOOK_UNDER_TEST=<path of proofline-hook.mjs> (a harness choice for mutation checks, as the former shell suites read it); the shipped hook by default. */
export const nodeHook = process.env.HOOK_UNDER_TEST || join(repo, 'adapters/claude/hooks/proofline-hook.mjs');
const scripts = join(repo, 'control-plane/agents/scripts');
export const haveJq = spawnSync('jq', ['--version']).status === 0;

export { cleanEnv };

/**
 * A fixture template: the scaffold of the self-tests (orchestrated run LC, COMPLEX, committed), with the core next to agent.sh. The caller removes it.
 * @param {{ run?: boolean }} [opt] run: false removes ACTIVE_RUN (no active run)
 */
export function buildTemplate(opt = {}) {
  const out = tempDir('hook-fx-');
  buildRecipe('scaffold orchestrated no COMPLEX', out, { timeout: 120000, errexit: false });
  appendFileSync(join(out, '.git/info/exclude'), '.agents/local/\n');
  if (opt.run === false) rmSync(join(out, '.agents/local/ACTIVE_RUN'), { force: true });
  return out;
}

let counter = 0;
/** A copy of the template. @param {string} template @param {string} base */
export function copyProject(template, base) {
  const dir = join(base, `p${++counter}`);
  cpSync(template, dir, { recursive: true });
  return dir;
}

/**
 * Run a hook on an event. @param {'node'} kind @param {string} dir @param {string} ev @param {object | string} payload
 * @param {{ env?: Record<string, string>, runtime?: string }} [opt] @returns {Promise<{ status: number | null, stdout: string, stderr: string }>}
 */
export function runHook(kind, dir, ev, payload, opt = {}) {
  const text = typeof payload === 'string' ? payload : JSON.stringify({ cwd: dir, session_id: 's1', ...payload });
  const args = [nodeHook, ev, opt.runtime ?? 'claude'];
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, args, { cwd: dir, env: cleanEnv({ CLAUDE_PROJECT_DIR: dir, ...opt.env }), timeout: 120000, killSignal: 'SIGKILL' });   // the failsafe of a hung hook is the runner's own `timeout`
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (status) => { resolveRun({ status, stdout, stderr }); });
    child.stdin.on('error', () => {});
    child.stdin.end(text);
  });
}

/** The refusal text of a PreToolUse answer; null when the call was let through: no output, or only a notice, which carries no `permissionDecision` (A494). @param {string} out @returns {string | null} */
export function refusal(out) {
  if (out.trim() === '') return null;
  const h = JSON.parse(out).hookSpecificOutput;
  return h.permissionDecision === undefined ? null : h.permissionDecisionReason;
}

/** Everything under .agents/local and .agents/runs as {relative path: text}, times and process ids normalised. @param {string} dir */
export function snapshot(dir) {
  /** @type {Record<string, string>} */ const out = {};
  /** @param {string} d */
  const walk = (d) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const st = statSync(p);
      if (st.isDirectory()) { walk(p); continue; }
      const rel = p.slice(dir.length + 1).split(sep).join('/');
      if (/\.agents\/local\/(hook-times|hooks-inflight|hooklock\/)/.test(rel) || rel.endsWith('/.git') || /\/worktrees\//.test(rel)) continue;
      const name = rel.replace(/\/prompts\/intake\/[0-9]+-[0-9]+\.json$/, '/prompts/intake/<ms>-<pid>.json').replace(/\/prompts\/history\/[0-9]+-/, '/prompts/history/<s>-');
      out[name] = norm(readFileSync(p, 'utf8'), dir);
    }
  };
  for (const sub of ['.agents/local', '.agents/runs']) if (existsSync(join(dir, sub))) walk(join(dir, sub));
  return out;
}

/** Times (epoch seconds and milliseconds), paths of the fixture and dates become placeholders. @param {string} text @param {string} dir */
export function norm(text, dir) {
  return text.split(dir).join('<P>').replace(/"time":[0-9]{10}/g, '"time":<T>').replace(/:[0-9]{10}:/g, ':<T>:').replace(/\b1[0-9]{9,12}\b/g, '<T>')
    .replace(/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z/g, '<D>').replace(/\b(total_|max_)?ms=[0-9]*/g, 'ms=<N>').replace(/prev=[0-9a-f]{64}/g, 'prev=<H>').replace(/@[0-9a-f]{64}/g, '@<H>');
}

export { mkdirSync, writeFileSync, rmSync, mkdtempSync, join, existsSync, readFileSync, spawnSync };

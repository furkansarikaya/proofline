// @ts-check
// The task adapters of the core (stage 6B, A216). `runTaskAdapter` is the one door: a user-written `.agents/task-integrations/<name>.sh` of the project
// (and the stub a test fixture writes) runs as a child through proc.mjs, exactly as before; otherwise the built-in adapters markdown, github and gitlab run in
// this process and jira and linear (which use `fetch`) run in one Node child; mcp (A394, adapters/mcp.mjs) calls nothing and runs in this process. An unknown name is null. The adapter name is one file name: a slash,
// a backslash, a control character or a leading dot never leaves the folder.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Config } from '../config.mjs';
import { posixForm } from '../pathin.mjs';
import { configPath } from '../paths.mjs';
import { cleanToolEnv, detectPlatform, platformEnv, resolveTool } from '../platform.mjs';
import * as proc from '../proc.mjs';
import { monoMs } from '../clock.mjs';
import { AdapterExit, adapterArgs, cancelStateOf, isFile, statusMapOf } from './lib.mjs';
import { missingStateLabels, runGithub } from './github.mjs';
import { runGitlab } from './gitlab.mjs';
import { runMarkdown } from './markdown.mjs';
import { mcpToolsOf, runMcp } from './mcp.mjs';

/** @typedef {import('../context.mjs').Context} Context */
/** @typedef {{ status: number, stdout: Buffer, stderr: Buffer }} AdapterResult */

export const BUILTIN = ['markdown', 'github', 'gitlab', 'jira', 'linear', 'mcp'];

/** Is this a name the adapter folder can hold? @param {string} name */
export function adapterNameOk(name) { return name !== '' && !/[/\\\x00-\x1f\x7f]/.test(name) && !name.startsWith('.'); }

/** The project's own script for the adapter, or ''. @param {string} root @param {string} name */
export function userScript(root, name) {
  const p = `${root}/.agents/task-integrations/${name}.sh`;
  return adapterNameOk(name) && isFile(p) ? p : '';
}

/** Is there an adapter of this name (a user script or a built-in)? @param {string} root @param {string} name */
export function adapterExists(root, name) { return adapterNameOk(name) && (userScript(root, name) !== '' || BUILTIN.includes(name)); }

/**
 * The arguments a USER adapter script gets (A263). Off Windows exactly ARGS. On win32 an argument that is a drive path of an existing file (`C:\Users\r\run\COMPLETION_REPORT.md`, the core's mixed
 * `C:\Users\r\p1/.agents/...`) is handed over in the form a shell script reads: forward slashes. `awk -v rf="$report"` would turn the backslashes into escapes (the report was read as
 * an empty file and its receipt never matched the block). Text that is not an existing file stays as it is. @param {string[]} args @param {string} [platform] @param {(p: string) => boolean} [exists]
 */
export function scriptAdapterArgs(args, platform = process.platform, exists = existsSync) {
  if (platform !== 'win32') return args;
  return args.map((a) => (/^[A-Za-z]:[\\/]/.test(a) && exists(a) ? posixForm(a, platform) : a));
}

const netMain = path.join(path.dirname(fileURLToPath(import.meta.url)), 'netmain.mjs');

/**
 * A396 (doctor): the `proofline:<state>` labels the project's GitHub repository lacks, through the same gh door as the adapter (the tool of PATH, the cleaned environment,
 * the origin's host), bounded by TIMEOUTMS; null when it cannot be told (no gh, not logged in, offline). @param {Context} ctx @param {number} timeoutMs @returns {string[] | null}
 */
export function githubLabelsMissing(ctx, timeoutMs) {
  const tools = ctx.io?.tools;
  let gh;
  if (tools?.gh) gh = tools.gh;
  else {
    const t = resolveTool(ctx, 'gh');
    if ('unreadable' in t) return null;
    const env = { ...cleanToolEnv(ctx), ...platformEnv(detectPlatform(ctx)) };
    gh = (/** @type {string[]} */ a) => { const r = proc.run(t.path, a, { cwd: ctx.cwd, env, input: '', stdio: ['pipe', 'pipe', 'pipe'], timeoutMs }); return r.started ? { status: r.status, out: r.stdout.toString('utf8'), err: r.stderr.toString('utf8') } : null; };
  }
  // a gh that is not logged in (offline check, no network) cannot tell: nothing is listed and the doctor says nothing
  if ((gh(['auth', 'status']) ?? { status: 1 }).status !== 0) return null;
  return missingStateLabels((a) => gh(a) ?? { status: 127, out: '', err: '' });
}

/**
 * Run one operation of the adapter NAME for the project at `root` (default the context's). Returns null for an unknown adapter.
 * @param {Context} ctx @param {string} name @param {string[]} args the operation and its arguments
 * @param {{ root?: string, cwd?: string, timeoutMs?: number, keepSource?: string }} [opt] keepSource: the built-in markdown adapter keeps this recorded tracker source (A394)
 * @returns {AdapterResult | null}
 */
export function runTaskAdapter(ctx, name, args, opt = {}) {
  const root = opt.root ?? ctx.root;
  const cwd = opt.cwd ?? ctx.cwd;
  if (!adapterNameOk(name)) return null;
  const script = userScript(root, name);
  if (script !== '') {
    const r = proc.runScript([script, ...scriptAdapterArgs(args)], { cwd, env: ctx.childEnv(), input: '', stdio: ['pipe', 'pipe', 'pipe'], timeoutMs: opt.timeoutMs });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  }
  if (!BUILTIN.includes(name)) return null;
  const tools = ctx.io?.tools; // A395: the tools of an in-process call (tests); never set from a command line, file or variable
  if (name === 'jira' || name === 'linear') {
    if (tools?.net) return tools.net(name, args);
    const r = proc.run(process.execPath, [netMain, root, name, ...adapterArgs(args, true)], { cwd, env: ctx.childEnv(), input: '', stdio: ['pipe', 'pipe', 'pipe'], timeoutMs: opt.timeoutMs });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  }
  /** @type {Buffer[]} */ const out = []; /** @type {Buffer[]} */ const err = [];
  const cfg = Config.load(root === ctx.root ? ctx.configFile : configPath(root, ctx.env));   // A468: the main tree's in a run worktree
  // A393 (review SEC-3): `timeoutMs` bounds the whole operation, not each of its gh or glab calls; a call that would start after the end is a failure (124)
  const end = opt.timeoutMs !== undefined ? monoMs() + opt.timeoutMs : Infinity;
  const left = () => Math.min(120000, Math.floor(end - monoMs()));
  const late = { status: 124, out: '', err: 'the operation ran out of time' };
  /** @type {Record<string, string> | undefined} */ let hostEnv;
  const a = {
    root, cwd, env: ctx.childEnv(), name: `${name} adapter`, tasksDir: cfg.get('tasks.dir', '.agents/tasks'), statusMap: statusMapOf(cfg), cancelState: cancelStateOf(cfg), keepSource: opt.keepSource ?? '',
    out: (/** @type {string} */ s) => { out.push(Buffer.from(s, 'latin1')); }, err: (/** @type {string} */ s) => { err.push(Buffer.from(s, 'latin1')); },
    gh: (/** @type {string[]} */ ghArgs) => {
      if (left() < 1) return late;
      if (tools?.gh) return tools.gh(ghArgs);
      const t = resolveTool(ctx, 'gh');
      if ('unreadable' in t) return null;
      // a private host (GitHub Enterprise): GH_HOST comes from the origin's host, as for the delivery (A186); the caller's GH_HOST, GH_REPO and config are dropped (A215)
      hostEnv ??= platformEnv(detectPlatform(ctx));
      const r = proc.run(t.path, ghArgs, { cwd, env: { ...cleanToolEnv(ctx), ...hostEnv }, input: '', stdio: ['pipe', 'pipe', 'pipe'], timeoutMs: Math.max(1, left()) });
      return r.started ? { status: r.status, out: r.stdout.toString('utf8'), err: r.stderr.toString('utf8') } : null;
    },
    glab: (/** @type {string[]} */ glArgs) => {
      if (left() < 1) return late;
      if (tools?.glab) return tools.glab(glArgs);
      const t = resolveTool(ctx, 'glab');
      if ('unreadable' in t) return null;
      // a self-hosted GitLab: GITLAB_HOST comes from git.platform_host, as for the delivery (A186); the token stays glab's own (its config or GITLAB_TOKEN of the user's environment)
      hostEnv ??= platformEnv(detectPlatform(ctx));
      const r = proc.run(t.path, glArgs, { cwd, env: { ...cleanToolEnv(ctx), ...hostEnv }, input: '', stdio: ['pipe', 'pipe', 'pipe'], timeoutMs: Math.max(1, left()) });
      return r.started ? { status: r.status, out: r.stdout.toString('utf8'), err: r.stderr.toString('utf8') } : null;
    },
  };
  let status = 0;
  try {
    if (name === 'markdown') runMarkdown(a, args); else if (name === 'mcp') runMcp({ ...a, mcp: mcpToolsOf(cfg) }, args); else if (name === 'gitlab') runGitlab(a, args); else runGithub(a, args);
  } catch (e) {
    if (e instanceof AdapterExit) status = e.code;
    else { status = 1; err.push(Buffer.from(`${a.name}: ${e instanceof Error ? e.message : String(e)}\n`)); }
  }
  return { status, stdout: Buffer.concat(out), stderr: Buffer.concat(err) };
}

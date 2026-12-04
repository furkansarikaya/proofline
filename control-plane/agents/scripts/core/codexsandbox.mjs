// @ts-check
// The Codex worker's sandbox mode and the hand-over of a sandbox-stopped Codex implementer (A372, narrowed by A386, A415). A386 (issue 370, parity): a Codex worker gets no more
// restrictions than a Claude worker. A415 (issue 408): a Codex worker of every role runs WITHOUT the OS sandbox (`codex exec -s danger-full-access`), as a Claude worker has none:
// the Seatbelt sandbox of the former profile `proofline-worker` refused Chromium's Mach port, so a Codex test reviewer could not launch a browser test the Claude implementer ran.
// The proofline hooks run in both runtimes and are the protection in both: a tripwire for honest mistakes (approvals come only from the user's message, SECRETS and SECURITY are
// not exemptable, the author never reviews, evidence comes from deterministic commands), not a boundary against a hostile agent. The dispatcher starts a Codex worker only while
// the project's `.codex/hooks.json` wires the PreToolUse hook (as a Claude worker under bypassPermissions only while `.claude/settings.json` wires it, A114) and the Codex
// config the worker reads trusts the project (Codex runs no project hook in an untrusted project: `codexTrust`).
// The two A372 keys `codex.sandbox.network` and `codex.sandbox.local_server` are retired (an old project file may still hold them: config-check accepts them and doctor says they
// do nothing). One key stays:
//   codex.sandbox.failover: off | claude   a Codex implementer stopped by a sandbox is handed to the Claude implementer (reason `sandbox_block`, D7/A203). Since A415 the worker
//                                          has no sandbox of its own; a refusal can still come from a sandbox the dispatcher itself runs in (a Codex lead session started in
//                                          `workspace-write`, whose Seatbelt sandbox its child processes are expected to inherit on macOS; not tested), so the key keeps that narrower meaning.
// Its default is off, and ANYTHING but the exact word `claude` reads as off. Nothing in this module writes the config (the file is the user's, invariant 3).
import { realpathSync } from 'node:fs';
import { roleGroup } from './execpolicy.mjs';
import { asciiUpper } from './shellglob.mjs';

/** @typedef {{ failover: boolean, invalid: string[], retired: string[] }} SandboxPermission */

export const SANDBOX_KEYS = /** @type {const} */ (['codex.sandbox.failover']);
/** A386: the keys of A372 that no longer change anything (a Codex worker always has network and a loopback listener) */
export const RETIRED_SANDBOX_KEYS = /** @type {const} */ (['codex.sandbox.network', 'codex.sandbox.local_server']);
const ROLES = ['task_author', 'explorer', 'architect', 'data_architect', 'designer', 'qa', 'implementer', 'reviewer', 'security_reviewer', 'verifier'];

/** @param {{ get(key: string, def?: string): string }} cfg @returns {SandboxPermission} */
export function sandboxPermission(cfg) {
  /** @type {string[]} */ const invalid = [];
  const v = cfg.get(SANDBOX_KEYS[0], '').trim();
  if (v !== '' && v !== 'off' && v !== 'claude') invalid.push(`${SANDBOX_KEYS[0]}: ${v} (want claude|off; read as off)`);
  const retired = RETIRED_SANDBOX_KEYS.filter((k) => cfg.get(k, '').trim() !== '');
  return { failover: v === 'claude', invalid, retired };
}

/** The one line doctor and the batch summary show. @param {SandboxPermission} p */
export function permissionLine(p) {
  return `codex workers: no OS sandbox (danger-full-access, as a Claude worker; the hooks guard both), failover to the Claude implementer on a sandbox block: ${p.failover ? 'ON' : 'off'}`;
}

/** The sandbox arguments of every Codex worker (A415): Codex's `danger-full-access` mode and no filesystem permission profile; the hooks are the guard, as for a Claude worker. @returns {string[]} */
export function workerSandboxArgs() {
  return ['-s', 'danger-full-access'];
}

/** A415: the hooks feature of every Codex worker is switched on on the command line, so `[features] hooks = false` in a config.toml cannot leave a trusted project unguarded. @returns {string[]} */
export function workerHookArgs() {
  return ['-c', 'features.hooks=true'];
}

/**
 * The folder of the Codex configuration a worker started with ENV reads (A415): `<PROOFLINE_CODEX_HOME_DIR>/.codex` (the dispatcher gives the worker that HOME), else CODEX_HOME, else
 * `<HOME>/.codex`; '' when none can be named. @param {Record<string, string | undefined>} env @returns {string}
 */
export function codexConfigDir(env) {
  if ((env.PROOFLINE_CODEX_HOME_DIR ?? '') !== '') return `${env.PROOFLINE_CODEX_HOME_DIR}/.codex`;
  if ((env.CODEX_HOME ?? '') !== '') return String(env.CODEX_HOME);
  if ((env.HOME ?? '') !== '') return `${env.HOME}/.codex`;
  return '';
}

/**
 * Where the Codex sessions of a worker started with ENV are written (the check of a `codex_session_id` in worker evidence reads them): CODEX_SESSION_DIR when given, else
 * `<config folder>/sessions` of `codexConfigDir` (before A415 always `~/.codex/sessions`, which missed a CODEX_HOME). @param {Record<string, string | undefined>} env @returns {string}
 */
export function codexSessionsDir(env) {
  if ((env.CODEX_SESSION_DIR ?? '') !== '') return String(env.CODEX_SESSION_DIR);
  const d = codexConfigDir(env);
  return d === '' ? '' : `${d}/sessions`;
}

/** A TOML string key as written (basic `"..."` with escapes, or literal `'...'`), unquoted; null when it is not one. @param {string} s */
function tomlKey(s) {
  if (s.startsWith("'")) return s.endsWith("'") && s.length >= 2 && !s.slice(1, -1).includes("'") ? s.slice(1, -1) : null;
  if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return null;
  let out = ''; const b = s.slice(1, -1);
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === '"') return null;
    if (c !== '\\') { out += c; continue; }
    const n = b[++i];
    const map = /** @type {Record<string, string>} */ ({ '"': '"', '\\': '\\', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' });
    if (n !== undefined && n in map) out += map[n];
    else if (n === 'u' && /^[0-9A-Fa-f]{4}$/.test(b.slice(i + 1, i + 5))) { out += String.fromCharCode(parseInt(b.slice(i + 1, i + 5), 16)); i += 4; }
    else return null;
  }
  return out;
}

/**
 * The projects a Codex `config.toml` text marks `trust_level = "trusted"` in a `[projects."<path>"]` table (the form Codex writes when you trust a folder). A line it cannot read
 * (a table header of another shape, or any line holding a multi-line string delimiter `"""` or `'''`, whose content could otherwise pass for a trusted table) makes the whole file unreadable: `ok: false`, and the caller treats every project as untrusted (fail closed).
 * Other spellings (an inline table, a dotted key) are not read: such a project counts as untrusted (the safe side). @param {string} text @returns {{ ok: boolean, trusted: string[] }}
 */
export function trustedProjects(text) {
  /** @type {string[]} */ const trusted = [];
  /** @type {string | null} */ let table = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (raw.includes('"""') || raw.includes("'''")) return { ok: false, trusted: [] };   // multi-line strings are not read: fail closed
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      const m = /^\[\s*projects\s*\.\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*\]\s*(?:#.*)?$/.exec(line);
      if (m) { const k = tomlKey(m[1]); if (k === null) return { ok: false, trusted: [] }; table = k; continue; }
      if (!/^\[\[?\s*[^[\]]+\]\]?\s*(?:#.*)?$/.test(line)) return { ok: false, trusted: [] };
      table = null; continue;
    }
    if (table !== null && /^trust_level\s*=\s*("trusted"|'trusted')\s*(?:#.*)?$/.test(line)) trusted.push(table);
  }
  return { ok: true, trusted };
}

/**
 * A415: does Codex run the project's hooks for a worker in one of DIRS? Codex 0.172 runs no project hook in a project it does not trust, and it trusts a folder whose own path
 * or whose main repository's path is marked trusted (probe of 2026-12-01: for a linked worktree the trusted main tree counts; a trusted parent folder does not). DIRS are the
 * worker's folder, its main tree and their real paths. A422 (issue 434): with RESOLVE (`folderResolver`, Windows only) a trusted key and a folder that both resolve to the same
 * folder match too (an 8.3 short name such as `RUNNER~1`, `/` or `\`, the drive letter's case); a key that does not resolve matches only as written (fail closed).
 * @param {string | null} configText the config.toml text, null when it cannot be read @param {string[]} dirs @param {((p: string) => string | null) | null} [resolve]
 * @returns {{ trusted: boolean, why: 'trusted' | 'missing' | 'unparsable' | 'untrusted' }}
 */
export function codexTrust(configText, dirs, resolve = null) {
  if (configText === null) return { trusted: false, why: 'missing' };
  const t = trustedProjects(configText);
  if (!t.ok) return { trusted: false, why: 'unparsable' };
  const norm = (/** @type {string} */ p) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
  const set = new Set(t.trusted.map(norm));
  const ds = dirs.filter((d) => d !== '');
  if (ds.some((d) => set.has(norm(d)))) return { trusted: true, why: 'trusted' };
  if (resolve !== null) {
    const keys = new Set(t.trusted.map(resolve).filter((k) => k !== null && k !== ''));
    if (ds.some((d) => { const k = resolve(d); return k !== null && keys.has(k); })) return { trusted: true, why: 'trusted' };
  }
  return { trusted: false, why: 'untrusted' };
}

/**
 * A422 (issue 434): on Windows the same folder has several spellings (`C:\Users\RUNNER~1\...` and `C:/Users/runneradmin/...`); `codexTrust` compares them by the folder they
 * name: the operating system's own real path (`realpathSync.native` expands an 8.3 short name, which `realpathSync` keeps), with `\` separators, an upper-case drive letter and no
 * trailing separator. null when PATH does not resolve (a key for a folder that does not exist then matches only as written). Off Windows there is no resolver (null): the keys
 * are compared as written, with the real paths the caller passes. @param {string} [platform] @param {(p: string) => string} [native] @returns {((p: string) => string | null) | null}
 */
export function folderResolver(platform = process.platform, native = realpathSync.native) {
  if (platform !== 'win32') return null;
  return (p) => {
    let r = '';
    try { r = native(p); } catch { return null; }
    if (typeof r !== 'string' || r === '') return null;
    r = r.replace(/\//g, '\\').replace(/^\\\\\?\\/, '').replace(/^[a-z]:/, asciiUpper);
    return /^[A-Z]:\\$/.test(r) ? r : r.replace(/\\+$/, '');
  };
}

/** The one-time step that makes Codex trust the project MAIN, for a message. @param {string} file the config.toml path @param {string} main */
export function trustStep(file, main) {
  return `Trust the project once: run codex in ${main} and accept its trust prompt, or add to ${file} the two lines [projects."${main.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"] and trust_level = "trusted"`;
}

/** The roles of this project that run on Codex. @param {{ get(key: string, def?: string): string }} cfg @returns {string[]} */
export function codexRoles(cfg) {
  return ROLES.filter((r) => (cfg.get(`runtime.roles.${r}`, '') || cfg.get(`runtime.${roleGroup(r)}`, '') || 'claude') === 'codex');
}

/**
 * Is the end of a Codex log a sandbox refusal that is not the API connection (that one is `runtime_unavailable:network`)? A loopback listener or bind refused, or an outbound
 * connection or name lookup refused by the sandbox.
 * @param {string[]} tail the last lines of the log
 */
export function sandboxBlockLines(tail) {
  return tail.some((l) => /\b(listen|bind)\b.*\b(EPERM|EACCES|operation not permitted)\b|\b(EPERM|EACCES)\b.*\b(listen|bind)\b|\bsandbox\b.*\b(denied|blocked|refused|not permitted)\b|\b(denied|blocked|refused)\b.*\bby\b.*\bsandbox\b|getaddrinfo (EAI_AGAIN|ENOTFOUND)|Could not resolve host|Network is unreachable/i.test(l));
}

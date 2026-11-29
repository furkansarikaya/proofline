// @ts-check
// The Codex worker's network and the hand-over of a sandbox-stopped Codex implementer (A372, narrowed by A386). A Codex worker runs under the profile `proofline-worker`
// (codexprofile.mjs, dispatcher.mjs `codexProfileArgs`). A386 (issue 370, parity): a Codex worker gets no more restrictions than a Claude worker. The proofline hooks run in
// both runtimes and they are the tripwire for honest mistakes (approvals come only from the user's message, SECRETS and SECURITY are not exemptable, the author never reviews,
// evidence comes from deterministic commands); the sandbox does not add a boundary of its own that a Claude worker does not have. A Claude worker reaches the network and starts
// a loopback test server, so the profile always grants outbound network and a loopback listener; the two A372 keys `codex.sandbox.network` and `codex.sandbox.local_server`
// are retired (an old project file may still hold them: config-check accepts them and doctor says they do nothing). One key stays:
//   codex.sandbox.failover: off | claude   a Codex implementer stopped by the sandbox is handed to the Claude implementer (reason `sandbox_block`, D7/A203)
// Its default is off, and ANYTHING but the exact word `claude` reads as off. Nothing in this module writes the config (the file is the user's, invariant 3).
import { roleGroup } from './execpolicy.mjs';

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
  return `codex network and local server: on (as for a Claude worker), failover to the Claude implementer on a sandbox block: ${p.failover ? 'ON' : 'off'}`;
}

/** The `-c` arguments of the network table of the Codex profile: always on (A386), as a Claude worker has network and may listen on loopback. @returns {string[]} */
export function profileNetworkArgs() {
  return ['-c', 'permissions.proofline-worker.network.enabled=true', '-c', 'permissions.proofline-worker.network.allow_local_binding=true'];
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

// The git of the product and task skills' scripts, hardened against the repository they read (A461, A462; issues 483 and 485). A repository's own configuration can name programs
// that git starts on a read: `log.showSignature` with `gpg.program` (a signed commit in the history), a pager, an external diff, a file system monitor, a hook, and a repository
// that calls itself a partial clone fetches a missing object by itself through a transport it configures. The control plane's read-only git (core/hgit.mjs `readOnlyEnv`) blanks
// them; a skill is installed alone and cannot import the core, so this file carries the same settings. ONE content in every skill that starts git (product-discovery,
// product-assess, product-spec, task-author), byte-identical (tests/shared/check-shared.mjs); tests/skills/product-assess.test.mjs pins it to the core's `readOnlyEnv` with the
// core's `hooksOff()`. The settings travel in the ENVIRONMENT (GIT_CONFIG_COUNT, GIT_CONFIG_KEY_n, GIT_CONFIG_VALUE_n), which git applies after every configuration file; the
// variables that would point git at another repository, add configuration after ours, or name a program (GIT_DIR, GIT_WORK_TREE, GIT_CONFIG_PARAMETERS and the GIT_CONFIG_COUNT
// family, GIT_EXTERNAL_DIFF, GIT_PAGER, PAGER, ...) are removed. The user's own global and system configuration (GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM) stay, as in the core
// (A238). No process is started here: the caller starts `programOf("git", dir)` (winprog.mjs, A270) with `gitArgs` and `gitEnv`. `core.hooksPath` is the value of the core's
// `hooksOff()` (core/hooksoff.mjs, A264) on each platform: `/dev/null` on POSIX; on Windows (where `NUL` is a relative folder name) the empty folder
// `<home>/.cache/proofline-hooks-off` of the account, made when missing and checked before every use (a real folder, not a link, its real path the expected one, nothing in it);
// when that cannot be made sure, `gitEnv` throws and the git call is not run.
import { lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";

/** The settings, in the order of core/hgit.mjs `readOnlyEnv` (`hermeticEnv` plus `protocol.allow=never`; no filter names: these scripts read no work tree file).
 * `protocol.allow=never` refuses every transport and `GIT_NO_LAZY_FETCH=1` (git 2.45 and later) stops the lazy fetch of a partial clone, so a missing old version of a file is
 * only "not in the history". */
export const GIT_SETTINGS = [
  ["core.fsmonitor", "false"], ["diff.submodule", "short"], ["submodule.recurse", "false"],
  ["merge.verifySignatures", "false"], ["log.showSignature", "false"], ["commit.gpgSign", "false"], ["tag.gpgSign", "false"],
  ["gpg.program", ""], ["gpg.openpgp.program", ""], ["gpg.ssh.program", ""], ["gpg.x509.program", ""], ["gpg.ssh.defaultKeyCommand", ""],
  ["core.hooksPath", "/dev/null"], ["gc.auto", "0"], ["maintenance.auto", "false"], ["receive.autogc", "false"], ["gc.recentObjectsHook", ""],
  ["protocol.allow", "never"],
];

/** The environment variables that are removed (case-insensitive: Windows). */
export const GIT_DROP = /^(?:GIT_(?:DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|REPLACE_REF_BASE|CONFIG|CONFIG_COUNT|CONFIG_PARAMETERS|CONFIG_KEY_\d+|CONFIG_VALUE_\d+|EXTERNAL_DIFF|PAGER|EXEC_PATH|SSH|SSH_COMMAND|ASKPASS|EDITOR|SEQUENCE_EDITOR)|PAGER)$/i;

const lowerAscii = (s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
const winForm = (p) => p.replace(/^\\\\[?.]\\(?=[A-Za-z]:[\\/])/, "").replace(/^([a-z]):/, (_m, d) => `${d.toUpperCase()}:`).split("\\").join("/");
/** The `core.hooksPath` value that turns hooks off, as core/hooksoff.mjs `hooksOff` gives it. @param {string} [platform] @param {string} [home] @returns {string} */
export function hooksOff(platform = process.platform, home) {
  if (platform !== "win32") return "/dev/null";
  let h = home;
  if (h === undefined) { try { h = userInfo().homedir; } catch { h = homedir(); } }
  const root = winForm(realpathSync.native(h));
  if (!/^[A-Za-z]:\//.test(root)) throw new Error(`the home folder ${root} is not on a local drive`);
  const dir = `${root.replace(/\/+$/, "")}/.cache/proofline-hooks-off`;
  mkdirSync(dir, { recursive: true });
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${dir} is not a real folder`);
  const real = winForm(realpathSync.native(dir));
  if (lowerAscii(real).replace(/\/+$/, "") !== lowerAscii(dir)) throw new Error(`${dir} resolves to ${real}`);
  if (readdirSync(dir).length > 0) throw new Error(`${dir} must be empty`);
  return real;
}

/** The environment of a git call: BASE without the removed variables, plus the settings. @param {Record<string, string | undefined>} [base] @returns {Record<string, string>} */
export function gitEnv(base = process.env) {
  /** @type {Record<string, string>} */ const out = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !GIT_DROP.test(k)) out[k] = v;
  GIT_SETTINGS.forEach(([k, v], i) => { out[`GIT_CONFIG_KEY_${i}`] = k; out[`GIT_CONFIG_VALUE_${i}`] = k === "core.hooksPath" ? hooksOff() : v; });
  out.GIT_CONFIG_COUNT = String(GIT_SETTINGS.length);
  out.GIT_NO_LAZY_FETCH = "1";
  // as the core (A472): replace refs and grafts are not read, so a name reads the object it points at
  out.GIT_NO_REPLACE_OBJECTS = "1"; out.GIT_GRAFT_FILE = process.platform === "win32" ? "NUL" : "/dev/null";
  return out;
}

/** The arguments of a git call on DIR: no pager, ARGS. @param {string} dir @param {string[]} args */
export const gitArgs = (dir, args) => ["--no-pager", "-C", dir, ...args];

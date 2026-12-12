// The git of this skill's scripts, hardened against the repository it reads (A461 review, issue 483). A repository's own configuration can name programs that git starts on a
// read: `log.showSignature` with `gpg.program` (a signed commit in the history), a pager, an external diff, a file system monitor. The control plane blanks them for every git
// call (core/hgit.mjs `hermeticEnv`); a skill is installed alone and cannot import the core, so this file carries the same settings (tests/skills/product-spec.test.mjs keeps
// them equal to the core's) and one copy per skill that starts git, byte-identical (product-spec, task-author). The settings travel in the ENVIRONMENT (GIT_CONFIG_COUNT,
// GIT_CONFIG_KEY_n, GIT_CONFIG_VALUE_n), which git applies after every configuration file; the variables that would point git at another repository, add configuration after
// ours, or name a program (GIT_DIR, GIT_WORK_TREE, GIT_CONFIG_PARAMETERS and the GIT_CONFIG_COUNT family, GIT_EXTERNAL_DIFF, GIT_PAGER, PAGER, ...) are removed. The user's
// own global and system configuration (GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM) stay, as in the core (A238). No process is started here: the caller starts
// `programOf("git", dir)` (winprog.mjs, A270) with `gitArgs` and `gitEnv`.

/** The settings, in the order of core/hgit.mjs `readOnlyEnv` (`hermeticEnv` plus `protocol.allow=never`; no filter names: these scripts read no work tree file). A461 review
 * round 2: a repository that calls itself a partial clone makes git fetch a missing object by itself through a transport the repository configures; `protocol.allow=never`
 * refuses every transport and `GIT_NO_LAZY_FETCH=1` (git 2.45 and later) stops the lazy fetch, so a missing old PRD version is only "not in the history". */
export const GIT_SETTINGS = [
  ["core.fsmonitor", "false"], ["diff.submodule", "short"], ["submodule.recurse", "false"],
  ["merge.verifySignatures", "false"], ["log.showSignature", "false"], ["commit.gpgSign", "false"], ["tag.gpgSign", "false"],
  ["gpg.program", ""], ["gpg.openpgp.program", ""], ["gpg.ssh.program", ""], ["gpg.x509.program", ""], ["gpg.ssh.defaultKeyCommand", ""],
  ["core.hooksPath", "/dev/null"], ["gc.auto", "0"], ["maintenance.auto", "false"], ["receive.autogc", "false"], ["gc.recentObjectsHook", ""],
  ["protocol.allow", "never"],
];

/** The environment variables that are removed (case-insensitive: Windows). */
export const GIT_DROP = /^(?:GIT_(?:DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|CONFIG|CONFIG_COUNT|CONFIG_PARAMETERS|CONFIG_KEY_\d+|CONFIG_VALUE_\d+|EXTERNAL_DIFF|PAGER|EXEC_PATH|SSH|SSH_COMMAND|ASKPASS|EDITOR|SEQUENCE_EDITOR)|PAGER)$/i;

/** The environment of a git call: BASE without the removed variables, plus the settings. @param {Record<string, string | undefined>} [base] @returns {Record<string, string>} */
export function gitEnv(base = process.env) {
  /** @type {Record<string, string>} */ const out = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !GIT_DROP.test(k)) out[k] = v;
  GIT_SETTINGS.forEach(([k, v], i) => { out[`GIT_CONFIG_KEY_${i}`] = k; out[`GIT_CONFIG_VALUE_${i}`] = v; });
  out.GIT_CONFIG_COUNT = String(GIT_SETTINGS.length);
  out.GIT_NO_LAZY_FETCH = "1";
  return out;
}

/** The arguments of a git call on DIR: no pager, ARGS. @param {string} dir @param {string[]} args */
export const gitArgs = (dir, args) => ["--no-pager", "-C", dir, ...args];

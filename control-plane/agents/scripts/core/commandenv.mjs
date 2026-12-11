// @ts-check
// A453 (issue 486): the environment the project's own commands run in. Each ecosystem of ecosystems.json may carry `command_env`, the variables that make its tools print English on
// a machine whose system language is not English. They are DATA of the ecosystem: no line here names one. The user's command text is never rewritten, a variable the user already set
// (in the environment, or in the command text, which a shell then applies) is never overridden, and a `command_env` is never combined with a C or POSIX locale on the same command:
// with one, the control plane does not add its own `LC_ALL=C` (childEnv) and adds nothing at all when the user's own environment holds a C or POSIX locale. The control plane's own
// tool calls (git and the rest) keep childEnv() as it was.
import { coreDefinition, trustedDefinition } from './ecodata.mjs';
import { presentEcosystems } from './discover.mjs';
import { asciiLower, asciiUpper } from './shellglob.mjs';

/** @typedef {import('./context.mjs').Context} Context */
/** @typedef {Array<[string, string]>} Vars */

/**
 * A variable name `command_env` may set: upper-case letters, digits and `_`, ENDING in one of the suffixes of a user-interface language variable (`<TOOL>_CLI_UI_LANGUAGE`,
 * `<TOOL>_LANGUAGE`, `<TOOL>_LANG`, `<TOOL>_LOCALE`; A453). A name that only holds LANG somewhere (`LANGCHAIN_TRACING_V2`, `LANG_PRELOAD`, `CLANG_FORMAT`) is refused.
 */
const NAME = /^[A-Z][A-Z0-9_]{0,63}(_UI_LANGUAGE|_LANGUAGE|_LANG|_LOCALE)$/;
/** The generic locale variables: never from `command_env` (AC-6: no measurement on both macOS and Linux shows them safe, A453). */
const GENERIC = /^(LANG|LANGUAGE|LC_[A-Z0-9_]*)$/;
/** Loader, search path, git, runtime and proofline variables: never, whatever the suffix (a copy of ecosystems.json must not inject them). */
const DENIED = /^(PATH|LD_|DYLD_|GIT_|NODE_|NPM_|PYTHON|PERL|RUBY|JAVA_|BASH_|ENV$|SHELL|HOME$|TMP|TEMP|PROOFLINE_|AGENT_|CLAUDE|CODEX|ANTHROPIC|OPENAI|RTK_)/;
/** A value: a short language tag (`en`, `en-US`, `1033`). */
const VALUE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/** Is V the C or POSIX locale, in any letter case (`C.UTF-8` is a UTF-8 locale, measured safe beside a command_env on macOS, A453)? @param {string} v */
const cOrPosix = (v) => { const l = asciiLower(v); return l === 'c' || l === 'posix'; };
/** A value that names the C or POSIX locale with any suffix (`C.UTF-8`, `posix@x`), in any letter case: never a `command_env` value. @param {string} v */
const cOrPosixAny = (v) => /^(c|posix)([._@].*)?$/.test(asciiLower(v));

/** May `command_env` set NAME to VALUE? @param {string} name @param {unknown} value */
export function acceptedCommandVar(name, value) {
  return NAME.test(name) && !GENERIC.test(name) && !DENIED.test(name) && typeof value === 'string' && VALUE.test(value) && !cOrPosixAny(value);
}

/**
 * The `command_env` of the ecosystems IDS in DEFINITION, in the order of the definition; the first ecosystem that names a variable wins. A variable the rule refuses is left out and named in `refused`.
 * @param {any} definition @param {string[]} ids @returns {{ vars: Vars, refused: string[] }}
 */
export function commandVarsOf(definition, ids) {
  /** @type {Vars} */ const vars = []; /** @type {string[]} */ const refused = [];
  for (const e of definition?.ecosystems ?? []) {
    if (!ids.includes(String(e?.id)) || e.command_env === null || typeof e.command_env !== 'object' || Array.isArray(e.command_env)) continue;
    for (const [k, v] of Object.entries(e.command_env)) {
      if (!acceptedCommandVar(k, v)) { refused.push(`${e.id}.${k}`); continue; }
      if (!vars.some(([n]) => n === k)) vars.push([k, /** @type {string} */ (v)]);
    }
  }
  return { vars, refused };
}

// A458 (fix round 1, R3): the definition file is read in ecodata.mjs only (the one module that resolves it); the two resolvers are re-exported for the readers of command_env.
export { coreDefinition, trustedDefinition } from './ecodata.mjs';

/**
 * The ecosystems of the project at ROOT and the `command_env` they bring, from DEFINITION (default: the running core's own copy; never a file under ROOT). A missing or unreadable
 * definition brings nothing. @param {string} root @param {any} [definition] @returns {{ ids: string[], vars: Vars, refused: string[] }}
 */
export function projectCommandVars(root, definition) {
  const data = definition === undefined ? coreDefinition() : definition;
  if (!data) return { ids: [], vars: [], refused: [] };
  let ids;
  try { ids = presentEcosystems(root, data); } catch { return { ids: [], vars: [], refused: [] }; }
  return { ids, ...commandVarsOf(data, ids) };
}

/** Is NAME set in ENV? Off Windows names are compared exactly; on win32 without regard to case (`Path` is `PATH` there). @param {NodeJS.ProcessEnv} env @param {string} name @param {string} platform */
export function envHas(env, name, platform = process.platform) {
  if (platform !== 'win32') return env[name] !== undefined;
  const u = asciiUpper(name);
  return Object.keys(env).some((k) => asciiUpper(k) === u && env[k] !== undefined);
}

/** The C or POSIX locale ENV holds (`LANG=C`), or ''. @param {NodeJS.ProcessEnv} env @param {string} [platform] */
export function cLocaleOf(env, platform = process.platform) {
  for (const n of ['LC_ALL', 'LC_MESSAGES', 'LANG']) {
    for (const k of Object.keys(env)) {
      if (platform === 'win32' ? asciiUpper(k) !== n : k !== n) continue;
      const v = env[k];
      if (v !== undefined && cOrPosix(v)) return `${k}=${v}`;
    }
  }
  return '';
}

/**
 * THE builder (A453): ENV with VARS added. A variable ENV already holds is kept as it is (the user's own value wins); nothing is added when ENV holds a C or POSIX locale (the measured
 * crash risk of a .NET tool, AC-4). ENV itself is not changed. @param {NodeJS.ProcessEnv} env @param {Vars} vars @param {string} [platform] @returns {NodeJS.ProcessEnv}
 */
export function withCommandEnv(env, vars, platform = process.platform) {
  const out = { ...env };
  if (vars.length === 0 || cLocaleOf(env, platform) !== '') return out;
  for (const [k, v] of vars) if (!envHas(env, k, platform)) out[k] = v;
  return out;
}

/**
 * The project's ecosystems and `command_env` for this invocation (read once), from trustedDefinition. A stand-in context without the trusted scripts folder (a test's) reads the running
 * core's own copy. @param {Context} ctx @returns {{ ids: string[], vars: Vars, refused: string[] }}
 */
export function contextCommandEnvInfo(ctx) {
  const root = /** @type {any} */ (ctx).root;
  if (typeof root !== 'string' || root === '') return { ids: [], vars: [], refused: [] };
  const f = () => projectCommandVars(root, typeof (/** @type {any} */ (ctx).trustedScripts) === 'string' ? trustedDefinition(ctx) : coreDefinition());
  return typeof ctx.once === 'function' ? ctx.once(`command-env ${root}`, f) : f();
}

/** The project's `command_env` for this invocation. @param {Context} ctx @returns {Vars} */
export function contextCommandVars(ctx) { return contextCommandEnvInfo(ctx).vars; }

/**
 * The environment of a run of the PROJECT's command (build, test, lint, install, a plan-listed command): childEnv() without its `LC_ALL=C` when the project has a `command_env` (the
 * user's own LC_ALL, if any, stays), with the variables added by withCommandEnv. A project without one gets childEnv() unchanged.
 * @param {Context} ctx @param {string} [platform] @returns {NodeJS.ProcessEnv}
 */
export function projectCommandEnv(ctx, platform = process.platform) {
  const child = ctx.childEnv();
  const vars = contextCommandVars(ctx);
  if (vars.length === 0) return child;
  const own = /** @type {NodeJS.ProcessEnv | undefined} */ (/** @type {any} */ (ctx).env)?.LC_ALL;
  const base = { ...child };
  if (own === undefined) delete base.LC_ALL; else base.LC_ALL = own;
  return withCommandEnv(base, vars, platform);
}

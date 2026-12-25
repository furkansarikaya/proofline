#!/usr/bin/env node
// Loader of the ecosystem definition (A173): ecosystems.json is the single source; this file reads it for node
// scripts (A245: the flat copy ecosystems.tsv and its sh reader are gone; flatten() gives the same rows to the core).
// Skills are installable alone, so a skill that uses this carries byte-identical copies of ecosystems.mjs and
// ecosystems.json (references/ or scripts/); tests/shared/check-shared.mjs compares them with the control plane's.
//
// Library: import { loadEcosystems, ... } from "./ecosystems.mjs"
//   loadEcosystems([file])        the parsed definition (cached); looks next to this file, in ../references/ and in ../
//   ecosystemIds(), ecosystem(id), globalDef()
//   globToRegExp(glob), matchesGlob(path, glob), matchesAny(path, globs)    the agent.sh glob dialect
//   pruneDirs([id]), isPruned(path, [id])   global prune dirs plus the ecosystem's own
//   riskyPaths()                  every risky glob: global + per ecosystem (risky_paths, manifests, locks, settings)
//   dependencyPaths()             every glob a dependency review must look at: manifests, locks and settings of all ecosystems
//   allPruneDirs()                the global prune dirs plus those of every ecosystem (for a scan that is not ecosystem-specific)
//   manifestGlobs()               every manifest glob of all ecosystems
//   classifyPath(path)            [{ecosystem, role}] roles: manifest, lock, settings, project, solution, workspace, risky
//   toRegExp(spec)                "/source/flags" -> RegExp; a bare string is a source
//   flatten(data)                 the flat rows [id, path, value] (the core reads the definition through them)
// Workspace members (A187): workspace_roots[].members says how a workspace file's member list is read, commands.*[].workspace and
// at_workspace are command templates with {members}; core/discover.mjs (members, rule) builds the command from them.
// CLI: node ecosystems.mjs sync|check|validate|get <id|*> <path>|ids|risky|dependency
//   sync      validate, then refreshes the byte-identical copies in every skills/*/ that carries one (the control plane only)
//   check     the same as validate (kept for the doctor and the CI step that call it)
//   validate  the schema (every key every consumer relies on exists)
import { readFileSync, existsSync, readdirSync, copyFileSync, realpathSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
// A skill installed in a project (.agents/skills/<name>/scripts) prefers the project's own .agents/ecosystems.json, so a language
// added there reaches every node reader without touching the skill's copy; the skill's own copy is the fallback.
const IN_PROJECT = /[\\/]\.agents[\\/]skills[\\/][^\\/]+[\\/]scripts$/.test(HERE);
const CANDIDATES = (name) => [...(IN_PROJECT ? [join(HERE, "..", "..", "..", name)] : []), join(HERE, name), join(HERE, "..", "references", name), join(HERE, "..", name)];
let cache = null;

export function findDefinition(name = "ecosystems.json") {
  return CANDIDATES(name).find((p) => existsSync(p)) ?? null;
}

export function loadEcosystems(file) {
  if (!file && cache) return cache;
  const p = file ?? findDefinition();
  if (!p) throw new Error("ecosystems.json not found next to ecosystems.mjs, in ../references or in ..");
  const data = JSON.parse(readFileSync(p, "utf8"));
  if (!file) cache = data;
  return data;
}

export const ecosystemIds = (data = loadEcosystems()) => data.ecosystems.map((e) => e.id);
export const ecosystem = (id, data = loadEcosystems()) => data.ecosystems.find((e) => e.id === id) ?? null;
export const globalDef = (data = loadEcosystems()) => data.global;

// --- globs: the dialect of agent.sh (g2re): no / means any depth, ** spans directories, * and ? stay in a segment
const GLOBS = new Map();
export function globToRegExp(glob) {
  const hit = GLOBS.get(glob);
  if (hit) return hit;
  const re = buildGlob(glob);
  GLOBS.set(glob, re);
  return re;
}
function buildGlob(glob) {
  const p = glob.includes("/") ? glob : `**/${glob}`;
  let r = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "*") {
      if (p[i + 1] === "*") {
        if (p[i + 2] === "/") { r += "(.*/)?"; i += 2; } else { r += ".*"; i += 1; }
      } else r += "[^/]*";
    } else if (c === "?") r += "[^/]";
    else if (".+()|^$[]{}\\".includes(c)) r += `\\${c}`;
    else r += c;
  }
  return new RegExp(`^${r}$`);
}
export const matchesGlob = (path, glob) => globToRegExp(glob).test(path);
export const matchesAny = (path, globs) => globs.some((g) => matchesGlob(path, g));

export function allPruneDirs(data = loadEcosystems()) {
  return [...new Set([...data.global.prune, ...data.ecosystems.flatMap((e) => e.prune ?? [])])];
}
export function pruneDirs(id, data = loadEcosystems()) {
  const own = id ? ecosystem(id, data)?.prune ?? [] : [];
  return [...new Set([...data.global.prune, ...own])];
}
// A path is pruned when one of its directory segments (not the file name) is a prune dir.
export function isPruned(path, id, data = loadEcosystems()) {
  const dirs = new Set(pruneDirs(id, data));
  return path.split("/").slice(0, -1).some((s) => dirs.has(s));
}

const riskyOf = (e) => [...(e.risky_paths ?? []), ...(e.manifests ?? []), ...(e.locks ?? []), ...(e.settings ?? [])];
export function riskyPaths(data = loadEcosystems()) {
  return [...new Set([...data.global.risky_paths, ...data.ecosystems.flatMap(riskyOf)])];
}

// What a dependency review must look at: manifests, locks and package-source settings. Build-only risky files are not in it.
export function dependencyPaths(data = loadEcosystems()) {
  return [...new Set(data.ecosystems.flatMap((e) => [...e.manifests, ...e.locks, ...e.settings]))];
}
export const manifestGlobs = (data = loadEcosystems()) => [...new Set(data.ecosystems.flatMap((e) => e.manifests))];

export function classifyPath(path, data = loadEcosystems()) {
  const out = [];
  const add = (ecosystem, role) => { if (!out.some((o) => o.ecosystem === ecosystem && o.role === role)) out.push({ ecosystem, role }); };
  for (const e of data.ecosystems) {
    if (matchesAny(path, e.manifests)) add(e.id, "manifest");
    if (matchesAny(path, e.locks)) add(e.id, "lock");
    if (matchesAny(path, e.settings)) add(e.id, "settings");
    if (matchesAny(path, e.project_files)) add(e.id, "project");
    if (matchesAny(path, e.solution_files)) add(e.id, "solution");
    if (e.workspace_roots.some((w) => matchesGlob(path, w.file))) add(e.id, "workspace");
    if (matchesAny(path, riskyOf(e))) add(e.id, "risky");
  }
  if (matchesAny(path, data.global.risky_paths)) add("*", "risky");
  return out;
}

// "/source/flags" -> RegExp; anything else is taken as a source
export function toRegExp(spec) {
  const m = /^\/(.*)\/([a-z]*)$/s.exec(spec);
  return m ? new RegExp(m[1], m[2]) : new RegExp(spec);
}

// --- flat form: id TAB path TAB value. A scalar array repeats its path; an array of objects adds an index segment.
const scalar = (v) => v === null || typeof v !== "object";
export function flatten(data) {
  const rows = [];
  const walk = (id, path, v) => {
    if (Array.isArray(v)) {
      if (v.every(scalar)) for (const x of v) rows.push([id, path, String(x)]);
      else v.forEach((o, i) => { if (scalar(o)) throw new Error(`${id} ${path}: mixed array`); walk(id, `${path}.${i}`, o); });
    } else if (v !== null && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) walk(id, path ? `${path}.${k}` : k, x);
    } else rows.push([id, path, String(v)]);
  };
  walk("*", "", Object.fromEntries(Object.entries(data.global)));
  for (const e of data.ecosystems) {
    const { id, ...rest } = e;
    rows.push([id, "id", id]);
    walk(id, "", rest);
  }
  return rows;
}

// --- schema: the keys every consumer may rely on
const ECO_ARRAYS = ["prune", "project_files", "manifests", "locks", "settings", "workspace_roots", "solution_files", "version_files", "risky_paths", "native_ui"];
const COMMAND_KEYS = ["truth", "tools", "ci_lint", "runners", "build", "test", "lint"];
const TEST_KEYS = ["status", "runners", "no_tests", "compile", "assertion", "exit_codes"];
const BENCH_KEYS = ["scripts", "dirs", "files", "dependencies", "config_files"];
// A heuristic for the data-driven patterns (A276). It is NOT a proof of linear time (the scan also runs every pattern on windows of bounded length, waitscan.mjs lineWindows). True when the source
// has a backreference, a bounded repeat over 100, an open-ended {n,}, a repeat inside a repeated group, an alternation inside a repeated group (one level of parentheses), or two adjacent
// large repeats of the same atom or of a class, a dot or a class escape.
export const REPEAT_LIMIT = 100;
export function backtracks(src) {
  if (/\\[1-9]|\\k</.test(src)) return true;
  for (const m of src.matchAll(/\{(\d+)(?:,(\d*))?\}/g)) if (m[2] === "" || Math.max(Number(m[1]), m[2] === undefined ? 0 : Number(m[2])) > REPEAT_LIMIT) return true;
  const IN = String.raw`(?:[^()\\]|\\.)*`;
  const UNB = String.raw`(?:[*+]|\{\d+,\})`;          // an open-ended repeat
  const ANY = String.raw`(?:[*+?]|\{\d+(?:,\d*)?\})`; // any repeat
  if (new RegExp(`\\(${IN}${UNB}${IN}\\)${ANY}`).test(src) || new RegExp(`\\(${IN}${ANY}${IN}\\)${UNB}`).test(src)) return true;
  if (new RegExp(String.raw`\(${IN}\|${IN}\)(?:[*+]|\{\d+(?:,\d*)?\})`).test(src)) return true;
  // adjacent large repeats: tokens of atom + optional quantifier; a group edge or an alternation breaks the run
  let prev = null; let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "(" || c === ")" || c === "|") { prev = null; i++; continue; }
    let atom;
    if (c === "\\") { atom = src.slice(i, i + 2); i += 2; }
    else if (c === "[") { let k = i + 1; while (k < src.length && src[k] !== "]") k += src[k] === "\\" ? 2 : 1; atom = src.slice(i, k + 1); i = k + 1; }
    else { atom = c; i++; }
    const q = /^(?:[*+]|\{\d+(?:,\d*)?\})/.exec(src.slice(i));
    let big = false;
    if (q) { i += q[0].length; big = q[0] === "*" || q[0] === "+" || /^\{\d+,\d*\}$/.test(q[0]) && (q[0].endsWith(",}") || Number(/,(\d+)/.exec(q[0])?.[1]) > 1); if (src[i] === "?") i++; }
    const wide = atom === "." || atom[0] === "[" || /^\\[A-Za-z]/.test(atom);
    if (big && prev && (prev.atom === atom || prev.wide || wide)) return true;
    prev = big ? { atom, wide } : null;
  }
  return false;
}
// A456 (issue 488 T3, T6): THE check of a regular expression taken from data before it is applied to text a command or a file printed: it compiles, `backtracks` is false, and under
// the m flag `^` is not followed by \s* or \s+ (that start can span blank lines from every line start: quadratic). The core holds a byte-identical copy of `REPEAT_LIMIT`, `backtracks`
// and this function (core/regexsafe.mjs: the core must run without this file), and tests/core/tdd-paths-488.test.mjs keeps the copies equal.
export function unsafePattern(src, flags = "") {
  try { new RegExp(src, flags); } catch { return "does not compile"; }
  if (backtracks(src)) return `can backtrack badly (a repeat or an alternation inside a repeated group, a backreference, an unbounded {n,} or a repeat over ${REPEAT_LIMIT}, or two large repeats in a row)`;
  if (flags.includes("m") && /\^\\s[*+]/.test(src)) return "starts with ^ and \\s* or \\s+ under the m flag (it spans blank lines from every line start); write [ \\t]* or trim the line";
  return "";
}
export function validate(data = loadEcosystems()) {
  const err = [];
  const need = (cond, msg) => { if (!cond) err.push(msg); };
  need(data.schema_version === 1, "schema_version must be 1");
  const g = data.global ?? {};
  for (const key of ["install_command_prefixes", "install_command_launchers"]) {
    need(Array.isArray(g[key]) && g[key].every((value) => typeof value === "string" &&
      value.trim() !== "" && !/[\p{Cc}\u2028\u2029]/u.test(value)),
    `global.${key} must be an array of non-empty single-line strings without control characters`);
  }
  for (const k of ["prune", "risky_paths", "security_paths"]) need(Array.isArray(g[k]) && g[k].length > 0, `global.${k} must be a non-empty array`);
  for (const k of ["discover_max_markers", "version_scan_depth", "version_scan_max_files", "scan_max_files"]) need(/^[0-9]+$/.test(g.limits?.[k] ?? ""), `global.limits.${k} must be a digit string`);
  for (const k of ["tools", "build", "test", "lint"]) need(g.ci_scan && k in g.ci_scan, `global.ci_scan.${k} missing`);
  // #265 (A275): where the project's own CI or test-runner configuration retries a test (reported, never used). file is a glob, pattern a line pattern.
  need(Array.isArray(g.test_paths) && g.test_paths.length > 0 && g.test_paths.every((x) => typeof x === "string" && x !== ""), "global.test_paths must be a non-empty array of path globs (the folders and names that mark a test file)");
  const globs = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x !== "");
  need(g.ui_paths && globs(g.ui_paths.always) && globs(g.ui_paths.ambiguous), "global.ui_paths needs the non-empty arrays always (unambiguous frontend file types) and ambiguous (script types that count only in a frontend directory, A340)");
  need(globs(g.ui_dirs), "global.ui_dirs must be a non-empty array of path globs (the frontend directories, A340)");
  need(globs(g.ui_config), "global.ui_config must be a non-empty array of path globs (the files that drive the look of the UI: theme, tokens, tailwind, postcss, vite, A340)");
  need(globs(g.ui_exclude), "global.ui_exclude must be a non-empty array of path globs (backend route folders such as pages/api that never make a script a UI file, A340)");
  // A455 (optional): the folders and files of a database migration whatever the ecosystem (the case variants of config `risk.migration.paths`), added at read time to that signal and to the risky set
  if (g.migration_paths !== undefined) need(globs(g.migration_paths), "global.migration_paths must be a non-empty array of path globs (database migration folders and files, A455)");
  // A455 (optional, global and per ecosystem): migration_files, the NARROW set that exempts a file from the test demand: the file shapes a migration tool writes into its own folder,
  // each a glob or a /source/flags regular expression on the whole path that compiles and cannot backtrack badly. The core reads it from the trusted copy only.
  const fileShapes = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => { if (typeof x !== "string" || x === "") return false; const m = /^\/(.*)\/([a-z]*)$/s.exec(x); if (!m) return true; try { new RegExp(m[1], m[2]); } catch { return false; } return !backtracks(m[1]); });
  if (g.migration_files !== undefined) need(fileShapes(g.migration_files), "global.migration_files must be a non-empty array of path globs or /regular expressions/ that cannot backtrack (A455)");
  need(Array.isArray(g.test_retry) && g.test_retry.length > 0, "global.test_retry must be a non-empty array");
  for (const x of g.test_retry ?? []) {
    need(typeof x.file === "string" && x.file !== "" && typeof x.pattern === "string" && x.pattern !== "" && typeof x.what === "string" && x.what !== "", "global.test_retry entries need file, pattern and what");
    try { new RegExp(x.pattern); } catch { err.push(`global.test_retry pattern ${x.pattern} is not a regular expression`); }
  }
  const seen = new Set();
  for (const e of data.ecosystems ?? []) {
    const w = `ecosystem ${e.id}`;
    need(/^[a-z][a-z0-9_]*$/.test(e.id ?? ""), `${w}: id must be lower-case letters, digits, _`);
    need(!seen.has(e.id), `${w}: duplicate id`);
    seen.add(e.id);
    need(typeof e.name === "string" && e.name !== "", `${w}: name missing`);
    for (const k of ECO_ARRAYS) need(Array.isArray(e[k]), `${w}: ${k} must be an array`);
    for (const k of ["project_files", "manifests"]) need(e[k]?.length > 0, `${w}: ${k} must not be empty`);
    for (const x of e.workspace_roots ?? []) {
      need(typeof x.file === "string" && /^[^/*]+$/.test(x.file), `${w}: workspace_roots.file must be one plain file name`);
      if (x.members === undefined) continue;
      // members (A187): how the member list of the workspace file is read and written into a command
      const m = x.members, mw = `${w}: workspace_roots ${x.file} members`;
      need(m && typeof m === "object" && !Array.isArray(m), `${mw} must be an object`);
      const known = ["single_prefix", "block_open", "block_close", "block_item_prefix", "comment", "format"];
      for (const k of Object.keys(m ?? {})) need(known.includes(k) && typeof m[k] === "string" && m[k] !== "", `${mw}: ${k} must be one of ${known.join(", ")} and a non-empty string`);
      need(typeof m?.format === "string" && m.format.includes("{member}"), `${mw}: format must hold {member}`);
      need(Boolean(m?.single_prefix) || Boolean(m?.block_open && m?.block_close), `${mw}: needs single_prefix or block_open with block_close`);
      for (const k of ["single_prefix", "block_open", "block_close", "block_item_prefix"]) if (m?.[k]) { try { new RegExp(m[k]); } catch { err.push(`${mw}: ${k} is not a regular expression`); } }
    }
    const canList = (e.workspace_roots ?? []).some((x) => x.members);
    for (const kind of ["build", "test", "lint"]) for (const r of e.commands?.[kind] ?? []) {
      if (r.workspace === undefined && r.at_workspace === undefined) continue;
      need(canList, `${w}: commands.${kind} has a workspace template but no workspace_roots entry has members`);
      need(typeof r.workspace === "string" && r.workspace.includes("{members}"), `${w}: commands.${kind} workspace must hold {members}`);
      need(typeof r.at_workspace === "string" && r.at_workspace.includes("{members}"), `${w}: commands.${kind} at_workspace must hold {members}`);
    }
    for (const x of e.version_files ?? []) need(["workflow", "line", "tool_versions", "match", "gitlab_image"].includes(x.kind), `${w}: version_files kind ${x.kind}`);
    const u = e.units ?? {};
    need(["dir", "file"].includes(u.target), `${w}: units.target must be dir or file`);
    need(typeof u.bare === "string", `${w}: units.bare missing`);
    need(Array.isArray(u.stages) && Array.isArray(u.legacy), `${w}: units.stages and units.legacy must be arrays`);
    if (u.target === "file") need(u.stages.length > 0, `${w}: a file-target ecosystem needs units.stages`);
    const r = e.runtime ?? {};
    for (const k of ["name", "compare"]) need(typeof r[k] === "string" && r[k] !== "", `${w}: runtime.${k} missing`);
    need(Array.isArray(r.present) && r.present.length > 0 && Array.isArray(r.local?.commands) && typeof r.local?.extract === "string", `${w}: runtime.present and runtime.local missing`);
    // A279 (optional): what is installed when the version commands give nothing; the extract is applied to every output line
    if (r.local?.installed !== undefined) need(Array.isArray(r.local.installed.commands) && r.local.installed.commands.length > 0 && typeof r.local.installed.extract === "string", `${w}: runtime.local.installed needs commands and extract`);
    for (const k of COMMAND_KEYS) need(k in (e.commands ?? {}), `${w}: commands.${k} missing`);
    need(["scripts", "tools"].includes(e.commands?.truth), `${w}: commands.truth must be scripts or tools`);
    for (const k of TEST_KEYS) need(k in (e.test_output ?? {}), `${w}: test_output.${k} missing`);
    for (const k of BENCH_KEYS) need(k in (e.benchmark ?? {}), `${w}: benchmark.${k} missing`);
    // optional: a browser-test dependency the project declares in `manifest` and has installed under `deps_dir` (probe_visual of agent.sh)
    if (e.browser_test !== undefined) need(typeof e.browser_test.manifest === "string" && /^[A-Za-z0-9._-]+$/.test(e.browser_test.manifest) && typeof e.browser_test.deps_dir === "string" && /^[A-Za-z0-9._-]+$/.test(e.browser_test.deps_dir) && Array.isArray(e.browser_test.names) && e.browser_test.names.length > 0, `${w}: browser_test needs manifest, deps_dir (plain names) and a non-empty names array`);
    // A453 (optional): the environment variables that make the ecosystem's tools print English (a language variable each, its name ending in _UI_LANGUAGE, _LANGUAGE, _LANG or _LOCALE, never LANG, LANGUAGE or LC_*, never a C or POSIX value in any letter case;
    // the core applies the same rule, core/commandenv.mjs, and leaves out what it refuses)
    if (e.command_env !== undefined) {
      need(e.command_env !== null && typeof e.command_env === "object" && !Array.isArray(e.command_env) && Object.keys(e.command_env).length > 0, `${w}: command_env must be a non-empty object of variables`);
      for (const [k, v] of Object.entries(e.command_env ?? {})) need(/^[A-Z][A-Z0-9_]{0,63}(_UI_LANGUAGE|_LANGUAGE|_LANG|_LOCALE)$/.test(k) && !/^(LANG|LANGUAGE|LC_[A-Z0-9_]*)$/.test(k) && !/^(PATH|LD_|DYLD_|GIT_|NODE_|NPM_|PYTHON|PERL|RUBY|JAVA_|BASH_|ENV$|SHELL|HOME$|TMP|TEMP|PROOFLINE_|AGENT_|CLAUDE|CODEX|ANTHROPIC|OPENAI|RTK_)/.test(k) && typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(v) && !/^(C|POSIX)([._@].*)?$/i.test(v), `${w}: command_env ${k} must be a language variable (upper case, ending in _UI_LANGUAGE, _LANGUAGE, _LANG or _LOCALE, not LANG, LANGUAGE or LC_*, no loader, path or git variable) with a short language tag value, never C or POSIX`);
    }
    // A185: git-ignored dependency folders a run worktree gets its own copy of (never a link into the main tree)
    need(Array.isArray(e.worktree_deps?.folders), `${w}: worktree_deps.folders must be an array`);
    for (const x of e.worktree_deps?.folders ?? []) need(/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(x) && !x.split("/").some((q) => q === "." || q === ".." || q === ".git" || q === ".agents"), `${w}: worktree_deps.folders entry ${x} must be a plain relative folder name`);
    if (e.test_budget_hints !== undefined) {
      const h = e.test_budget_hints;
      need(h && Object.keys(h).length === 2 && Array.isArray(h.container_libraries) && h.container_libraries.length > 0 &&
        h.container_libraries.every((x) => typeof x === "string" && x.trim() !== "" && !/[\u0000-\u001f\u007f]/.test(x)) &&
        Number.isSafeInteger(h.integration_test_ms) && h.integration_test_ms > 10000,
      `${w}: test_budget_hints needs literal container_libraries and an integration_test_ms above 10000`);
    }
    // #265 (A273): the facts the rules for fast, deterministic tests rest on. A missing fake-clock facility is "unsupported", never a gap.
    const ft = e.fast_tests ?? {};
    need(["supported", "unsupported"].includes(ft.fake_clock?.status), `${w}: fast_tests.fake_clock.status must be supported or unsupported`);
    need(typeof ft.fake_clock?.facility === "string" && ft.fake_clock.facility.trim() !== "", `${w}: fast_tests.fake_clock.facility must be a non-empty string`);
    // #265 package C (A276): the source files the scan applies the lists to (globs); a scan of a file that no ecosystem claims reports nothing
    need(Array.isArray(ft.files) && ft.files.length > 0 && ft.files.every((x) => typeof x === "string" && /^\*\.[A-Za-z0-9]+$/.test(x)), `${w}: fast_tests.files must be a non-empty array of "*.<extension>" globs`);
    // the markers that say a file holds tests whatever its name (a regular expression each, searched in the text): the scan looks for waits in such a file even when its name is not a test name
    need(Array.isArray(ft.test_markers) && ft.test_markers.length > 0 && ft.test_markers.every((x) => { try { new RegExp(x); return typeof x === "string" && x !== ""; } catch { return false; } }), `${w}: fast_tests.test_markers must be a non-empty array of regular expressions`);
    // a pattern the scan runs over text must not be able to backtrack badly: no repetition inside a repeated group, no unbounded `{n,}`, no two unbounded repeats of the same kind of character in a row
    for (const x of Array.isArray(ft.test_markers) ? ft.test_markers : []) need(typeof x === "string" && !backtracks(x), `${w}: fast_tests.test_markers ${String(x)} can backtrack badly (a repeat or an alternation inside a repeated group, a backreference, an unbounded {n,} or a repeat over ${REPEAT_LIMIT}, or two large repeats in a row); bound the repetition`);
    for (const k of ["sleep", "clock_reads"]) need(Array.isArray(ft[k]) && ft[k].length > 0 && ft[k].every((x) => typeof x === "string" && x.trim() !== ""), `${w}: fast_tests.${k} must be a non-empty array of non-empty strings`);
    // A283 (optional, default []): the native audit tools of the ecosystem, in the order they are offered: the binary looked up on PATH and the command proposed (one line, no control characters)
    if (e.audit !== undefined) {
      need(Array.isArray(e.audit), `${w}: audit must be an array`);
      for (const x of Array.isArray(e.audit) ? e.audit : []) need(x && typeof x === "object" && typeof x.tool === "string" && /^[A-Za-z0-9._-]+$/.test(x.tool) && typeof x.command === "string" && x.command.trim() !== "" && !/[\u0000-\u001f\u007f]/.test(x.command), `${w}: audit entries need tool (a plain binary name) and command (a non-empty single line without control characters)`);
    }
    // A373 (optional): how the control plane asks the advisory service about the lock file, once (`agent.sh advisory-check`): the kind of request (one parser and one request builder per kind),
    // the FIXED https url of the service (never taken from the project), the lock files it parses at the project root (as JSON only) and the changed file names that make it run
    if (e.advisory !== undefined) {
      const a = e.advisory;
      const strs = (/** @type {unknown} */ v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && /^[A-Za-z0-9._@/-]+$/.test(x));
      need(a && typeof a === "object" && !Array.isArray(a), `${w}: advisory must be an object`);
      need(typeof a?.kind === "string" && /^[a-z0-9-]+$/.test(a.kind), `${w}: advisory.kind names the request kind`);
      need(typeof a?.url === "string" && /^https:\/\/[a-z0-9.-]+(\/[A-Za-z0-9._~/-]*)?$/.test(a.url), `${w}: advisory.url is a plain https url (host and path only: no credentials, port, query or fragment)`);
      need(strs(a?.locks) && strs(a?.watch) && (a?.locks ?? []).every((/** @type {string} */ x) => !x.includes("/")), `${w}: advisory.locks (file names at the root) and watch are required`);
      need(Object.keys(a ?? {}).every((k) => ["kind", "url", "locks", "watch"].includes(k)), `${w}: advisory has only kind, url, locks and watch`);
    }
    // A495 (optional): how the freeze restores the packages the user approved, into the local cache, by a throwaway project: a plain program name, arguments with one {file}, the project file's
    // name and lines (one {packages}, one {targets}), the grammars of a name and of an exact version, and the patterns that read a vulnerability or a failure from the output
    if (e.restore !== undefined) {
      const x = e.restore ?? {};
      const known = ["program", "args", "version_args", "audit_version_min", "advisory_code", "env", "neutral_file", "neutral_text", "config_files", "config_comment", "config_block", "config_left", "config_entry", "config_entry_left", "config_attribute", "config_name", "config_value", "file", "package_name", "package_version", "package_line", "target_line", "target", "target_inherited", "target_default", "template", "vulnerable", "failure", "probe_args", "stage_args", "source_args", "isolated_args", "lock_args", "cache_args", "config_template", "audit_source_line", "default_source", "assets_file", "assets_folders", "metadata_file", "metadata_source", "resolution", "unchecked", "config_strict_entry", "config_wrapper", "config_declaration", "config_strict_block", "fallback_separator"];
      const texts = (v) => Array.isArray(v) && v.length > 0 && v.every((y) => typeof y === "string" && y !== "" && !/[\u0000-\u001f\u007f]/.test(y));
      need(known.every((k) => k in x) && Object.keys(x).every((k) => known.includes(k)), `${w}: restore needs exactly ${known.join(", ")}`);
      need(/^[A-Za-z0-9._-]+$/.test(x.program ?? "") && /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(x.file ?? ""), `${w}: restore.program and restore.file must be plain names`);
      need(texts(x.args) && x.args.filter((y) => y === "{file}").length === 1, `${w}: restore.args must be non-empty strings with one {file}`);
      need(x.env !== null && typeof x.env === "object" && !Array.isArray(x.env) && Object.values(x.env).every((v) => typeof v === "string"), `${w}: restore.env must be an object of strings`);
      need(texts(x.config_files) && texts([x.neutral_file, x.neutral_text, x.config_name, x.config_value]) && [x.neutral_file, ...(x.config_files ?? [])].every((k) => !/[\\/]/.test(k)), `${w}: restore.neutral_file, neutral_text, config_files, config_name and config_value are required, the files as plain names`);
      for (const k of ["version_args", "probe_args", "stage_args", "source_args", "isolated_args", "lock_args", "cache_args", "config_template"]) need(texts(x[k]), `${w}: restore.${k} must be non-empty strings`);
      need(/^\d+\.\d+\.\d+$/.test(x.audit_version_min ?? ""), `${w}: restore.audit_version_min must be a numeric version triple`);
      need(texts([x.audit_source_line, x.default_source, x.fallback_separator, x.assets_file, x.assets_folders, x.metadata_file, x.metadata_source]), `${w}: restore audit and package metadata fields are required`);
      need(texts(x.template) && x.template.filter((y) => y === "{packages}").length === 1 && x.template.filter((y) => y.includes("{targets}")).length === 1, `${w}: restore.template must hold one line {packages} and one {targets}`);
      need(texts(x.target_inherited) && texts([x.target_default, x.package_line]) && String(x.package_line).includes("{name}") && String(x.package_line).includes("{version}"), `${w}: restore.package_line must hold {name} and {version}; target_inherited and target_default are required`);
      for (const k of ["package_name", "package_version", "target_line", "target", "vulnerable", "failure", "advisory_code", "config_comment", "config_block", "config_left", "config_entry", "config_entry_left", "config_attribute", "config_strict_entry", "config_wrapper", "config_declaration", "config_strict_block", "resolution", "unchecked"]) {
        const m = /^\/(.*)\/$/s.exec(typeof x[k] === "string" ? x[k] : "");
        const why = m ? unsafePattern(m[1]) : "is not a /regular expression/ without flags";
        need(why === "", `${w}: restore.${k} ${why}`);
        if (["package_name", "package_version", "target"].includes(k)) need(m !== null && m[1].startsWith("^") && m[1].endsWith("$"), `${w}: restore.${k} must be anchored at both ends`);
      }
    }
    // A455 (optional): migration_paths, the ecosystem's own migration folders and files, the WIDE set (added at read time to the signal whose check is `migration` and to the
    // risky set: it adds a review); generated_paths, the files its migration tool writes beside a migration and nobody edits by hand (path kind `generated`: not counted
    // against max_scope_paths, no test asked, refused to the Edit and Write tools during a run; read from the trusted copy only)
    for (const k of ["migration_paths", "generated_paths"]) if (e[k] !== undefined) need(globs(e[k]), `${w}: ${k} must be a non-empty array of path globs (A455)`);
    if (e.migration_files !== undefined) need(fileShapes(e.migration_files), `${w}: migration_files must be a non-empty array of path globs or /regular expressions/ that cannot backtrack (A455)`);
    // A456 (optional): test_paths, the test layouts of the ecosystem (a test project or folder by its convention), added to the generic test globs of the core's ONE test-path rule
    // (read from the trusted copy only: a test path loses its scope count and its TDD demand)
    if (e.test_paths !== undefined) need(globs(e.test_paths), `${w}: test_paths must be a non-empty array of path globs (A456)`);
    // A456 (optional): the runner's failure frames (start and end line of one failed test), the pass summaries, the per-test result lines (named groups name and duration, applied by the
    // control plane to the output of commands it runs: anchored, no backtracking) and the option that makes the runner print them
    const rx = (v) => { const m = typeof v === "string" ? /^\/(.*)\/([a-z]*)$/s.exec(v) : null; if (!m) return null; try { return new RegExp(m[1], m[2]); } catch { return null; } };
    // A456 T3, T6: every pattern of test_output is applied to a runner's output: each passes unsafePattern (no backtracking, no ^\s* under m)
    for (const k of ["no_tests", "compile", "assertion", "passed", "frames", "result_lines"]) for (const x of Array.isArray(e.test_output?.[k]) ? e.test_output[k] : []) for (const f of ["pattern", "unless", "start", "end"]) {
      if (typeof x?.[f] !== "string") continue;
      const m = /^\/(.*)\/([a-z]*)$/s.exec(x[f]);
      const why = m ? unsafePattern(m[1], m[2]) : unsafePattern(x[f]);
      need(why === "", `${w}: test_output.${k} ${f} ${x[f]} ${why} (A456)`);
    }
    const to = e.test_output ?? {};
    if (to.frames !== undefined) need(Array.isArray(to.frames) && to.frames.every((f) => rx(f?.start) && rx(f?.end) && typeof f.runner === "string" && ["captured", "docs"].includes(f.source) && typeof f.evidence === "string"), `${w}: test_output.frames entries need start and end (/regular expressions/), runner, source (captured or docs) and evidence (A456)`);
    if (to.passed !== undefined) need(Array.isArray(to.passed) && to.passed.every((x) => rx(x?.pattern) && (x.unless === undefined || rx(x.unless)) && typeof x.runner === "string" && ["captured", "docs"].includes(x.source)), `${w}: test_output.passed entries need pattern (a /regular expression/), runner and source (A456)`);
    for (const x of Array.isArray(to.result_lines) ? to.result_lines : []) {
      const m = typeof x?.pattern === "string" ? /^\/(.*)\/([a-z]*)$/s.exec(x.pattern) : null;
      const ok = m !== null && rx(x.pattern) !== null && ["passed", "failed"].includes(x.status) && (x.unit === undefined || ["ms", "s"].includes(x.unit)) && m[1].startsWith("^") && m[1].endsWith("$") && !backtracks(m[1]) && /\(\?<name>/.test(m[1]) && (x.status !== "passed" || /\(\?<duration>/.test(m[1]));
      need(ok, `${w}: test_output.result_lines ${String(x?.pattern)} must be a /regular expression/ anchored at both ends that cannot backtrack, with the named groups name (and duration for status passed), status passed or failed, unit ms or s (A456)`);
    }
    if (to.result_lines !== undefined) need(Array.isArray(to.result_lines), `${w}: test_output.result_lines must be an array (A456)`);
    if (to.per_test_hint !== undefined) need(typeof to.per_test_hint === "string" && to.per_test_hint.trim() !== "" && !/[\u0000-\u001f]/.test(to.per_test_hint), `${w}: test_output.per_test_hint must be a one-line string (A456)`);
    for (const x of e.native_ui ?? []) need(typeof x.file === "string" && ["mobile", "shell", "desktop"].includes(x.kind) && typeof x.platform === "string" && typeof x.why === "string", `${w}: native_ui entries need file, platform, kind (mobile, shell or desktop) and why`);
    for (const x of e.benchmark?.dependencies ?? []) need(Array.isArray(x.in) && x.in.length > 0 && typeof x.contains === "string" && typeof x.why === "string", `${w}: benchmark.dependencies entries need in, contains and why`);
    for (const x of e.benchmark?.files ?? []) need(typeof x.glob === "string" && typeof x.contains === "string" && typeof x.why === "string", `${w}: benchmark.files entries need glob, contains and why`);
  }
  for (const [id, path, value] of flatten(data)) {
    need(!/[\t\n]/.test(value), `${id} ${path}: a value holds a tab or newline`);
    need(!path.split(".").some((s) => s === ""), `${id} ${path}: an empty key`);
  }
  const keys = (v, a = []) => { if (v && typeof v === "object" && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) { a.push(k); keys(x, a); } else if (Array.isArray(v)) v.forEach((x) => keys(x, a)); return a; };
  need(!keys(data).some((k) => k !== "$comment" && k.includes(".")), "a key holds a dot (the flat form joins keys with dots)");
  return err;
}

const main = () => {
  const [cmd, a, b] = process.argv.slice(2);
  const json = findDefinition();
  if (!json) { console.error("ecosystems: ecosystems.json not found"); process.exit(2); }
  const data = loadEcosystems(json);
  if (cmd === "validate" || cmd === "check") {
    const e = validate(data);
    if (e.length) { console.error(e.join("\n")); process.exit(1); }
    return;
  }
  if (cmd === "sync") {
    const e = validate(data); if (e.length) { console.error(e.join("\n")); process.exit(1); }
    // only in the repository layout (control-plane/agents next to skills/); an installed .agents/ has no skills/ to refresh
    const here = dirname(json), skills = basename(here) === "agents" && basename(dirname(here)) === "control-plane" ? join(here, "..", "..", "skills") : null;
    const pairs = [["scripts/ecosystems.mjs", "ecosystems.mjs"], ["references/ecosystems.json", "ecosystems.json"]];
    if (skills && existsSync(skills)) for (const d of readdirSync(skills)) for (const [rel, src] of pairs) {
      const to = join(skills, d, rel), from = join(dirname(json), src);
      if (existsSync(to)) { if (readFileSync(to, "utf8") !== readFileSync(from, "utf8")) { copyFileSync(from, to); console.log(`synced skills/${d}/${rel}`); } }
    }
    return;
  }
  if (cmd === "dependency") { console.log(dependencyPaths(data).join("\n")); return; }
  if (cmd === "ids") { console.log(ecosystemIds(data).join("\n")); return; }
  if (cmd === "risky") { console.log(riskyPaths(data).join("\n")); return; }
  if (cmd === "get" && a && b) { for (const [id, p, v] of flatten(data)) if (id === a && p === b) console.log(v); return; }
  console.error("usage: ecosystems.mjs sync|check|validate|ids|risky|dependency|get <id|*> <path>");
  process.exit(2);
};
if (process.argv[1] && (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })()) main();

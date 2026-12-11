#!/usr/bin/env node
// The scope estimate of task-author's split (A460): which planned paths would count against `pipelines.<CLASS>.max_scope_paths` at the freeze. An estimate, never a gate: it reads
// a list of planned paths (taken from a design document, one per line) and prints the counted paths, the paths left out by kind and the limit. It never fails a validation and never
// writes. Exit codes: 0 printed (over or under the limit), 2 usage or read error. No dependencies.
//   node scope-estimate.mjs <paths-file> --class <CLASS> (--limit <n> | --config <.agents/config.yaml>) [--root <project>] [--json]
// The rule is the freeze's (control-plane core/freeze.mjs, core/pathkind.mjs, core/testpaths.mjs; A364, A455, A456): a path counts when its kind is code and it is neither a test
// file, a fixture or test-data file nor a generated file. The skill is installed alone, so the rule is copied here; the ecosystem data comes from the skill's own byte-identical
// copy of ecosystems.json (tests/shared/check-shared.mjs) and tests/skills/task-author.test.mjs runs this copy against the core over a table of paths, so the two cannot drift.
// --root (default: the folder above the config's .agents/, else the working folder) is read for two things, as the core reads the project root: the ecosystems the project has
// (their `test_paths` apply) and the top-level names a glob word of a path list expands to.
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEcosystems, matchesAny, unsafePattern } from "./ecosystems.mjs";

// core/testpaths.mjs and core/pathkind.mjs (the test compares the exported ones)
export const TEST_PATH_GLOBS = "**/test/** **/tests/** **/__tests__/** *_test.* *.test.* *.spec.* test_*.* *Test.* *Tests.*";
export const FIXTURE_GLOBS = "**/fixtures/** fixtures/** **/testdata/** testdata/** **/__snapshots__/** **/__fixtures__/**";
export const EXECUTABLE_CODE_DEFAULT = "*.go *.py *.pyw *.js *.mjs *.cjs *.jsx *.ts *.mts *.cts *.tsx *.java *.kt *.kts *.scala *.groovy *.rs *.c *.cc *.cpp *.cxx *.h *.hh *.hpp *.cs *.fs *.vb *.rb *.php *.swift *.m *.mm *.dart *.lua *.pl *.pm *.r *.jl *.ex *.exs *.erl *.hs *.ml *.clj *.sh *.bash *.zsh *.fish *.ps1 *.bat *.cmd *.sql *.vue *.svelte *.gradle";
const CONFIG_NAMES = ["*lock*", ".env*", "*.env", "Dockerfile*", "docker-compose*", "compose.*", "Makefile", "*config*", "*.conf", "*.cfg", "*.ini", "*.toml", "*require*", "*constrain*", "*depend*", "openapi*", "swagger*", "*.proto", "*.graphql", "*.gql", "*.sql", "*.json", "*.yaml", "*.yml", "*.xml", "*.properties", ".*rc"];
const CODE_EXT = ["*.js", "*.jsx", "*.mjs", "*.cjs", "*.ts", "*.tsx", "*.py", "*.go", "*.rs", "*.java", "*.kt", "*.rb", "*.php", "*.cs", "*.swift", "*.sh", "*.scala", "*.ex", "*.exs"];
const TEST_FILE_NAMES = ["*_test.*", "*.test.*", "*.spec.*", "test_*.*", "*Test.*", "*Tests.*"];
export const KINDS = ["test", "fixture", "generated", "content", "unclassified"];

const words = (s) => s.split(/[ \t\n]+/).filter(Boolean);
const any = (p, globs) => matchesAny(p, words(globs));
/** A word the core refuses (core/shellglob.mjs throws "input not supported"): the freeze cannot run with it. */
class Refused extends Error {}
const compiled = new Map();
/**
 * `caseMatch` of core/shellglob.mjs: a shell `case` pattern, `*` any string, `?` one character, `[...]` and `[!...]` a class (a `]` first is literal, `a-z` a range), the rest literal;
 * a backslash, `[^`, a class name, a reversed range or an unclosed `[` is refused, as the core refuses it.
 */
function caseMatch(pat, s) {
  let re = compiled.get(pat);
  if (!re) {
    if (pat.includes("\\")) throw new Refused("backslash in a case pattern");
    const u = (c) => `\\u${c.toString(16).padStart(4, "0")}`;
    let r = ""; let i = 0;
    while (i < pat.length) {
      const c = pat[i];
      if (c === "*") { r += "[^]*"; i++; continue; }
      if (c === "?") { r += "[^]"; i++; continue; }
      if (c === "[") {
        let j = i + 1; let neg = false;
        if (pat[j] === "^") throw new Refused("[^ in a case pattern");
        if (pat[j] === "!") { neg = true; j++; }
        const first = j; let items = ""; let closed = false;
        while (j < pat.length) {
          if (pat[j] === "]" && j > first) { closed = true; break; }
          if (pat[j] === "[" && ":.=".includes(pat[j + 1] ?? "x")) throw new Refused("class name in a case pattern");
          if (pat[j + 1] === "-" && j + 2 < pat.length && pat[j + 2] !== "]") {
            if (pat.charCodeAt(j + 2) < pat.charCodeAt(j)) throw new Refused("reversed range in a case pattern");
            items += `${u(pat.charCodeAt(j))}-${u(pat.charCodeAt(j + 2))}`; j += 3; continue;
          }
          items += u(pat.charCodeAt(j)); j++;
        }
        if (!closed) throw new Refused("unclosed [ in a case pattern");
        r += `[${neg ? "^" : ""}${items}]`; i = j + 1; continue;
      }
      r += u(pat.charCodeAt(i)); i++;
    }
    re = new RegExp(`^${r}$`);
    compiled.set(pat, re);
  }
  return re.test(s);
}
const nameMatch = caseMatch;

/** The dotted keys of a config.yaml as the core reads them (core/config.mjs configLines, scalars only): comments and quotes stripped. */
export function configValues(text) {
  const out = new Map(); const at = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#/.test(line) || /^\s*$/.test(line)) continue;
    const ind = line.search(/[^ ]/); const body = line.slice(ind);
    if (/^-(\s|$)/.test(body) || !body.includes(":")) continue;
    const k = body.slice(0, body.indexOf(":"));
    let v = body.slice(body.indexOf(":") + 1).replace(/\s+#[^]*$/, "").trim();
    if (/^".*"$/s.test(v)) v = v.slice(1, -1);
    at[Math.floor(ind / 2)] = k; at.length = Math.floor(ind / 2) + 1;
    const key = at.join(".");
    if (!out.has(key)) out.set(key, v);
  }
  const pre = "design_docs.design.surfaces.";
  const surfaces = [...new Set([...out.keys()].filter((k) => k.startsWith(pre) && k.indexOf(".", pre.length) > 0).map((k) => k.slice(pre.length, k.indexOf(".", pre.length))))];
  return { surfaces, get: (k, def = "") => { const v = out.get(k); return v === undefined || v === "" ? def : v; } };
}

/**
 * `expandWords` of core/shellglob.mjs: a word with glob characters (`*`, `?`, or a `[` a later `]` closes) becomes the top-level names of ROOT it matches, else stays as it is; such a
 * word with a slash or a backslash, or that starts with a dot, is refused (Refused), as the core refuses it.
 */
function expand(text, root) {
  let names = null; const out = [];
  for (const w of words(text)) {
    if (!(/[*?]/.test(w) || /\[[^]*\]/.test(w))) { out.push(w); continue; }
    if (w.includes("/") || w.includes("\\") || w.startsWith(".")) throw new Refused(`\`${w}\` is a glob with a slash or a leading dot`);
    if (names === null) { try { names = readdirSync(root, { encoding: "latin1" }).sort(); } catch { names = []; } }
    const m = names.filter((n) => !n.startsWith(".") && nameMatch(w, n));
    out.push(...(m.length ? m : [w]));
  }
  return out;
}

/** The ids of the ecosystems ROOT has: a project or solution file below it, the prune folders not entered (core/discover.mjs presentEcosystems). */
function presentEcosystems(root, data) {
  const prune = new Set(data.global?.prune ?? []);
  const names = new Set(data.ecosystems.flatMap((e) => [...(e.project_files ?? []), ...(e.solution_files ?? []), ...(e.workspace_roots ?? []).map((w) => w.file)]).filter(Boolean));
  const found = [];
  const walk = (rel) => {
    let entries; try { entries = readdirSync(rel === "" ? root : join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) { if (!prune.has(e.name)) walk(r); } else if (e.isFile() && matchesAny(e.name, [...names])) found.push(r);
    }
  };
  walk("");
  found.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const marks = found.slice(0, Number(data.global?.limits?.discover_max_markers) || 1000);
  return data.ecosystems.filter((e) => {
    const skip = new Set([...prune, ...(e.prune ?? [])]);
    return marks.some((m) => !m.split("/").slice(0, -1).some((s) => skip.has(s)) && matchesAny(m, [...(e.project_files ?? []), ...(e.solution_files ?? [])]));
  }).map((e) => e.id);
}

/** The classifier of one project: kindOf(path) is test | fixture | generated | content | code; only code counts. */
export function classifier({ root, config = configValues(""), data = loadEcosystems() }) {
  const eco = data.ecosystems; const present = presentEcosystems(root, data);
  const testGlobs = [...words(TEST_PATH_GLOBS), ...eco.filter((e) => present.includes(e.id)).flatMap((e) => (e.test_paths ?? []).filter((v) => typeof v === "string" && v !== "" && !/\s/.test(v)))];
  const risky = [...data.global.risky_paths, ...(data.global.migration_paths ?? []), ...eco.flatMap((e) => [...(e.risky_paths ?? []), ...(e.manifests ?? []), ...(e.locks ?? []), ...(e.settings ?? []), ...(e.migration_paths ?? [])]), ...words(config.get("review.risky_paths"))];
  const generated = eco.flatMap((e) => e.generated_paths ?? []);
  const migFiles = [...(data.global.migration_files ?? []), ...eco.flatMap((e) => e.migration_files ?? [])].flatMap((v) => {
    const m = /^\/(.*)\/([a-z]*)$/s.exec(v);
    if (!m) return [v];
    return unsafePattern(m[1], m[2]) === "" ? [new RegExp(m[1], m[2])] : [];
  });
  const exec = config.get("review.executable_code", EXECUTABLE_CODE_DEFAULT);
  // design_doc_paths, the knowledge scope and verification.doc_paths of core/pathkind.mjs
  const ks = [["knowledge_scope_root", config.get("knowledge_scope_root", "docs/design/ docs/adr/ docs/wiki/ docs/product/")], ...["architecture", "data_model", "api"].map((k) => [`design_docs.${k}`, config.get(`design_docs.${k}`)])];
  if (config.surfaces.length === 0) ks.push(["design_docs.design", config.get("design_docs.design")]);
  else ks.push(["design_docs.design.shared", config.get("design_docs.design.shared")], ...config.surfaces.map((n) => [`design_docs.design.surfaces.${n}.doc`, config.get(`design_docs.design.surfaces.${n}.doc`)]));
  const adr = config.get("design_docs.adr_dir");
  if (adr !== "") ks.push(["design_docs.adr_dir", `${adr.replace(/\/$/, "")}/`]);
  // a config word the core refuses stops the freeze for every path that needs the document check: those paths get no kind here (`unclassified`), never a guessed one
  const refused = [];
  const expandKey = (key, text) => { try { return expand(text, root); } catch (e) { if (!(e instanceof Refused)) throw e; refused.push(`${key}: ${e.message}`); return []; } };
  const knowledge = ks.flatMap(([k, v]) => (v ? expandKey(k, v) : []));
  const knowledgeRefused = refused.length > 0;
  const docs = expandKey("verification.doc_paths", config.get("verification.doc_paths", "docs/ *.md *.mdx *.rst *.adoc"));
  const docsRefused = refused.length > (knowledgeRefused ? 1 : 0);
  // as isDocPath of the core: the knowledge scope first (a refused word there stops every path), then doc_paths (a refused word there stops the paths outside the knowledge scope)
  const isDoc = (p) => {
    if (knowledgeRefused) return null;
    if (knowledge.some((e) => (e.endsWith("/") ? p.startsWith(e) : p === e))) return true;
    if (docsRefused) return null;
    return docs.some((e) => (e.endsWith("/") ? p.startsWith(e) : e.startsWith("*.") ? p.endsWith(e.slice(1)) : p === e));
  };
  const genPath = (p) => generated.length > 0 && matchesAny(p, generated);
  const migration = (p) => !any(p, "*.md *.mdx *.rst *.adoc *.txt") && (genPath(p) || migFiles.some((f) => (typeof f === "string" ? matchesAny(p, [f]) : f.test(p))));
  const testFolder = (p) => matchesAny(p, testGlobs.filter((g) => g.endsWith("/**")));
  const testCode = (p) => {
    const b = p.slice(p.lastIndexOf("/") + 1);
    if (!matchesAny(p, testGlobs) || matchesAny(p, risky) || (migration(p) && !testFolder(p))) return false;
    const testNamed = TEST_FILE_NAMES.some((g) => nameMatch(g, b)) && CODE_EXT.some((g) => nameMatch(g, b));
    if (!testNamed && CONFIG_NAMES.some((g) => nameMatch(g, b))) return false;
    return [...CODE_EXT, ...TEST_FILE_NAMES].some((g) => nameMatch(g, b));
  };
  const kindOf = (p) => {
    if (testCode(p)) return "test";
    if (any(p, FIXTURE_GLOBS) && !any(p, exec)) return "fixture";
    if (genPath(p)) return "generated";
    if (p !== "" && any(p, exec)) return "code";
    const d = isDoc(p);
    return d === null ? "unclassified" : d ? "content" : "code";
  };
  return { kindOf, present, refused };
}

/**
 * The planned paths of a list file: one path per line (CRLF tolerated; blank and `#` lines skipped). A leading list marker (`- `, `* `, `1. `) and backticks around the path are
 * stripped, `\` is read as `/`, and `./`, doubled slashes and `.` segments are removed before a repeated path is dropped. A line that is not one path (more than one, anything after
 * it, a space in it, a folder ending in a slash, an absolute path or a `..` segment) is not counted: it is returned in `notRead` with its line number, so the estimate says it is incomplete.
 */
export function readPaths(text) {
  const paths = []; const notRead = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const p = line.replace(/^(?:[-*]|[0-9]+\.)[ \t]+/, "").replace(/^`([^`]*)`$/, "$1");
    const segs = p.replace(/\\/g, "/").split("/").filter((s) => s !== "" && s !== ".");
    if (p === "" || /[\s`]/.test(p) || /[/\\]$/.test(p) || /^[/\\]/.test(p) || /^[A-Za-z]:/.test(p) || segs.includes("..") || segs.length === 0) { notRead.push({ line: i + 1, text: line }); return; }
    const n = segs.join("/");
    if (!paths.includes(n)) paths.push(n);
  });
  return { paths, notRead };
}

/** The estimate of a path list: { counted, excluded: {kind: paths}, limit, over }. */
export function estimate(paths, kindOf, limit) {
  const excluded = Object.fromEntries(KINDS.map((k) => [k, []]));
  const counted = [];
  for (const p of paths) { const k = kindOf(p); if (k === "code") counted.push(p); else excluded[k].push(p); }
  return { counted, excluded, limit, over: counted.length > limit };
}

function usage(msg) { process.stderr.write(`scope-estimate: ${msg}\nusage: node scope-estimate.mjs <paths-file> --class <CLASS> (--limit <n> | --config <.agents/config.yaml>) [--root <project>] [--json]\n`); return 2; }

export function main(argv) {
  const opt = { json: false };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") opt.json = true;
    else if (["--class", "--limit", "--config", "--root"].includes(a)) { if (argv[i + 1] === undefined) return usage(`${a} needs a value`); opt[a.slice(2)] = argv[++i]; }
    else if (a.startsWith("--")) return usage(`unknown option ${a}`);
    else rest.push(a);
  }
  if (rest.length !== 1) return usage("one paths file is needed");
  const cls = opt.class ?? "";
  if (!/^(TRIVIAL|STANDARD|COMPLEX|CRITICAL)$/.test(cls)) return usage("--class must be TRIVIAL, STANDARD, COMPLEX or CRITICAL");
  if (opt.limit === undefined && opt.config === undefined) return usage("give the limit: --limit <n>, or --config <.agents/config.yaml> to read pipelines.<CLASS>.max_scope_paths (no default is guessed)");
  let config = configValues(""); let limit; let source;
  if (opt.config !== undefined) {
    try { config = configValues(readFileSync(opt.config, "utf8")); } catch (e) { return usage(`cannot read ${opt.config}: ${e.code ?? e.message}`); }
  }
  if (opt.limit !== undefined) {
    if (!/^[0-9]+$/.test(opt.limit)) return usage("--limit must be a whole number");
    limit = Number(opt.limit); source = "--limit";
  } else {
    const v = config.get(`pipelines.${cls}.max_scope_paths`);
    if (v !== "" && !/^[0-9]+$/.test(v)) return usage(`pipelines.${cls}.max_scope_paths in ${opt.config} is not a whole number: ${v}`);
    limit = v === "" ? 15 : Number(v);
    source = v === "" ? `pipelines.${cls}.max_scope_paths is not set in ${opt.config}; 15 is the freeze's value for a class without the key (core/freeze.mjs)` : `pipelines.${cls}.max_scope_paths of ${opt.config}`;
  }
  let root = opt.root;
  if (root === undefined) { const c = resolve(opt.config ?? "x"); root = opt.config !== undefined && basename(dirname(c)) === ".agents" ? dirname(dirname(c)) : process.cwd(); }
  let text; try { text = readFileSync(rest[0], "utf8"); } catch (e) { return usage(`cannot read ${rest[0]}: ${e.code ?? e.message}`); }
  const { paths, notRead } = readPaths(text);
  const c = classifier({ root, config });
  const r = estimate(paths, c.kindOf, limit);
  if (opt.json) { process.stdout.write(`${JSON.stringify({ class: cls, limit, limit_source: source, counted: r.counted, excluded: r.excluded, over: r.over, not_read: notRead, config_refused: c.refused }, null, 2)}\n`); return 0; }
  const gaps = [notRead.length ? `${notRead.length} lines not read as a path` : "", r.excluded.unclassified.length ? `${r.excluded.unclassified.length} paths not classified` : ""].filter(Boolean);
  let out = `scope estimate (an estimate, never a gate): ${r.counted.length} counted paths, limit ${limit} for ${cls} (${source})${gaps.length ? `; ${gaps.join(", ")}: the estimate is incomplete` : ""}\n`;
  for (const x of c.refused) out += `the freeze will refuse this config value (input not supported): ${x}; the paths that need the document check are not classified\n`;
  out += `counted (code):\n${r.counted.map((p) => `  ${p}\n`).join("")}`;
  for (const k of KINDS) if (r.excluded[k].length) out += `not counted, ${k} (${r.excluded[k].length}):\n${r.excluded[k].map((p) => `  ${p}\n`).join("")}`;
  if (notRead.length) out += `lines not read as a path (${notRead.length}; one path per line):\n${notRead.map((l) => `  line ${l.line}: ${l.text}\n`).join("")}`;
  out += r.over ? `over the limit by ${r.counted.length - limit}: propose the task split, or keep it one with \`same file\` or \`pattern x N\` as the basis (task-author references/SCOPE-ESTIMATE.md)\n` : "within the limit\n";
  process.stdout.write(out);
  return 0;
}

const self = (() => { try { return realpathSync(fileURLToPath(import.meta.url)); } catch { return ""; } })();
const arg = (() => { try { return realpathSync(process.argv[1] ?? ""); } catch { return ""; } })();
if (self !== "" && self === arg) process.exitCode = main(process.argv.slice(2));

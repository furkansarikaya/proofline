import { readdirSync } from "node:fs";
import { join } from "node:path";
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
  const executable = (p) => p !== "" && any(p, exec);
  return {
    kindOf, present, refused,
    pathKind: (p) => !executable(p) && isDoc(p) === true ? "content" : "code",
    executable,
    testOrFixture: (p) => testCode(p) || (any(p, FIXTURE_GLOBS) && !any(p, exec)),
    generated: genPath,
  };
}


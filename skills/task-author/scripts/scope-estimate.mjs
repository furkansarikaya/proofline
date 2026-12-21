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
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifier, configValues, KINDS } from "./scope-classifier.mjs";
export { classifier, configValues, KINDS, TEST_PATH_GLOBS, FIXTURE_GLOBS, EXECUTABLE_CODE_DEFAULT } from "./scope-classifier.mjs";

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

#!/usr/bin/env node
// Validates a proofline PLAN.md against its TASK.md and the repository (see ../references/).
// Checks: canonical `scope:` front matter, path <-> criterion mapping in both directions,
// scope paths exist (or are `new: true`), no globs, no duplicates, tdd_exemption quality,
// sections required by class, `## Data` first line, `## Assumptions` register shape, no placeholder sections.
// No dependencies.
// Usage: node <skill-dir>/scripts/validate-plan.mjs <PLAN.md> <TASK.md> [--class C] [--repo <dir>] [--config <config.yaml>] [--entry-words <regex>]
// --config names the project config to read (default <repo>/.agents/config.yaml); the control plane passes the main tree's file for a run worktree (A468).
// Exit codes: 0 valid, 1 invalid (one message per line), 2 usage or read error.

import { readFileSync, realpathSync, statSync, existsSync } from "node:fs";
import { resolve, sep, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { countedScope, dependenciesStated, dependencyItems, planRiskProblem } from "./plan-lint-rules.mjs";

// A172: ids compare by key (case-insensitive, leading zeros ignored); every message and record keeps the spelling its author wrote.
const idKey = (s) => String(s).toUpperCase().replace(/-0+(?=\d)/g, "-");

// Shared rule, duplicated in verify-proof's validate-verify.mjs (skills share no files; tests pin both): an
// optional bullet marker followed by a space, optional backticks, `visual_proof:` and the value.
// A112: the same line visual-proof's validate-visual.mjs accepts as the same-origin-write allowance.
const VISUAL_WRITES_LINE = /^\s*(?:[-*]\s*)?`?visual_writes:[ \t]*\S/m;
const VISUAL_PROOF_LINE = /^\s*(?:[-*]\s+)?`?visual_proof:\s*([^`]*?)\s*`?\s*$/;

export const CLASSES = ["TRIVIAL", "STANDARD", "COMPLEX", "CRITICAL"];
// Issue 265 AC-8 (A273): test kinds and budgets in the plan. A `## Tests` line may carry `test_kind: unit|integration|e2e`; the section
// `## Test budgets` has one line per kind: `- <kind>: test <ms> ms; suite <ms> ms` or `- <kind>: default` (the numeric defaults belong to the config of a later package).
export const TEST_KINDS = ["unit", "integration", "e2e"];
const KIND_MARK = /\btest_kind:\s*([A-Za-z0-9_-]+)/;
const BUDGET_LINE = /^test (\d+) ms; suite (\d+) ms$/;
// A343: a `## Tests` bullet that states a test_kind must NAME its test: a quoted string, outside code spans, before the description dash, read exactly the way the control plane reads it
// (`scanTestBullet` and `reTestBullet` are identical copies of core/testmeasure.mjs; a test compares them). A backtick span that opens first is code (quotes inside are ignored); a quote that opens first
// reads the name to its closing quote, backticks included.
const TEST_BULLET = /^\s*[-*]\s+AC-\d+:/i;
const reSeparator = /^ (—|–|\u00e2\u0080\u0094|\u00e2\u0080\u0093|--|-) /;
function scanTestBullet(line, from) {
  const names = [];
  let quoted = false, open = -1;
  for (let i = from; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (open < 0) open = i; else if (i > open + 1) { names.push(line.slice(open + 1, i)); open = -1; } else open = i;
      quoted = open >= 0;
    } else if (c === '`' && !quoted) {
      let n = 1; while (line[i + n] === '`') n++;
      let close = -1;
      for (let j = i + n; j < line.length;) {
        if (line[j] !== '`') { j++; continue; }
        let m = 1; while (line[j + m] === '`') m++;
        if (m === n) { close = j + m; break; }
        j += m;
      }
      if (close >= 0) i = close - 1; else i += n - 1;
    } else if (c === ' ' && !quoted && reSeparator.test(line.slice(i, i + 5))) return { names, end: i };
  }
  return { names, end: line.length };
}
export function hasTestName(line) {
  const from = TEST_BULLET.exec(line)?.[0].length ?? 0;
  return scanTestBullet(line, from).names.some((n) => n.trim() !== "");
}
export function testKindProblems(testLines, budgetLines) {
  const errors = [];
  const used = new Set();
  for (const l of testLines || []) {
    // A LOOSE detector: any line of `## Tests` that declares a kind (`test_kind:`), whatever its markers or whitespace, must be a bullet the control plane reads. The control plane reads the file as latin1 bytes, so the
    // predicate runs on the same bytes (a UTF-8 non-breaking space, an ideographic space or a byte order mark is not whitespace there, and the bullet would never be measured).
    const k = KIND_MARK.exec(l);
    if (!/test_kind\s*:/i.test(l) || !k) continue;
    const b = Buffer.from(l, "utf8").toString("latin1");
    const m = /AC-\d+/i.exec(l) ?? ["a line"];
    if (!TEST_BULLET.test(b)) { errors.push(`Tests: ${m[0]} is not a plan test bullet the control plane reads: write \`- AC-n: \`<test file>\` "<test name>" — <what it asserts> (test_kind: unit)\` (a dash or star, one space, AC-n:, no other marker, bold, checkbox, number or non-ASCII whitespace before it)`); continue; }
    m[1] = m[0];
    if (!hasTestName(b)) errors.push(`Tests: ${m[1]} declares a test_kind but names no test: a bullet MUST start with the quoted test name before the dash, in the form \`- ${m[1]}: \`<test file>\` "<test name>" — <what it asserts> (test_kind: unit)\` (the text after the dash is description; quotes inside a code span are code, not a name)`);
    if (!TEST_KINDS.includes(k[1])) errors.push(`Tests: ${m[1]} test_kind must be one of ${TEST_KINDS.join("|")}, got ${k[1]}`);
    else used.add(k[1]);
  }
  const given = new Map();
  for (const l of budgetLines || []) {
    if (l.trim() === "") continue;
    if (l.length > 4096) { errors.push('section "## Test budgets": a line is longer than 4096 characters'); continue; }
    const m = /^\s*-\s*([A-Za-z0-9_-]+):(.*)$/.exec(l);
    if (m) m[2] = m[2].trim();
    if (!m) { errors.push(`section "## Test budgets": expected "- <kind>: test <ms> ms; suite <ms> ms" or "- <kind>: default", got "${l.trim().slice(0, 60)}"`); continue; }
    if (!TEST_KINDS.includes(m[1])) { errors.push(`section "## Test budgets": unknown test kind ${m[1]} (${TEST_KINDS.join("|")})`); continue; }
    given.set(m[1], m[2]);
    if (m[2] === "default") continue;
    const b = BUDGET_LINE.exec(m[2]);
    if (!b || Number(b[1]) < 1 || Number(b[2]) < 1) errors.push(`section "## Test budgets": ${m[1]}: budget line must be "test <ms> ms; suite <ms> ms" with whole numbers of 1 or more, or "default"`);
    else if (Number(b[1]) > Number(b[2])) errors.push(`section "## Test budgets": ${m[1]}: the test budget ${b[1]} ms is above its suite budget ${b[2]} ms`);
  }
  if (used.size && !budgetLines) errors.push('section "## Test budgets" is required when ## Tests names a test_kind (one line per kind used)');
  else if (budgetLines) for (const k of used) if (!given.has(k)) errors.push(`section "## Test budgets": no budget line for the test kind ${k} that ## Tests uses`);
  return errors;
}
// Issue 265 package C (A276): `## Test exceptions` is the only place a plan justifies a real wait, a test over its budget or a test that was not measured, so REVIEW_TESTS
// can clear the finding. A line is `- wait|budget|measure: <test file or "test name"> -- <reason>` (the separator is `--` or an em dash between blanks); the reason has at
// least 20 characters. Linear: a line over 4096 characters is refused before it is looked at, and the separator is searched for, not backtracked to.
export function testExceptionProblems(lines) {
  const errors = [];
  for (const l of lines || []) {
    if (l.trim() === "") continue;
    if (l.length > 4096) { errors.push('section "## Test exceptions": a line is longer than 4096 characters'); continue; }
    const head = /^[ \t]*[-*][ \t]*(wait|budget|measure):/.exec(l);
    const rest = head ? l.slice(head[0].length) : "";
    const sep = rest.search(/[ \t](?:--|—)[ \t]/);
    const reason = sep < 0 ? "" : rest.slice(sep).replace(/^[ \t](?:--|—)[ \t]/, "").trim();
    if (!head || sep < 0 || rest.slice(0, sep).trim() === "" || reason.length < 20) errors.push(`section "## Test exceptions": expected "- wait|budget|measure: <test file or \\"test name\\"> -- <reason of at least 20 characters>", got "${l.trim().slice(0, 60)}"`);
  }
  return errors;
}
// A359 (issue 338 C1): `## Test review budget` bounds the REVIEW_TESTS loop from the plan, so nobody types a cap at hour 6. Lines `- rounds|minutes|mutants|units|lines: <whole number 1..100000>`, each at most once.
// The mutation budget the plan needs is the largest of the `## Tests` criteria, `mutants`, units x 4 and lines / 25; a number above test_trust.mutation_budget still needs the user's approval.
export function testReviewBudgetProblems(lines) {
  const errors = [];
  const seen = new Set();
  for (const l of lines || []) {
    if (l.trim() === "") continue;
    const m = l.length <= 4096 ? /^[ \t]*[-*][ \t]*(rounds|minutes|mutants|units|lines):[ \t]*([0-9]+)[ \t]*$/.exec(l) : null;
    if (!m) errors.push(`section "## Test review budget": expected "- rounds|minutes|mutants|units|lines: <whole number>", got "${l.trim().slice(0, 60)}"`);
    else if (Number(m[2]) < 1 || Number(m[2]) > 100000) errors.push(`section "## Test review budget": ${m[1]} must be a whole number from 1 to 100000`);
    else if (seen.has(m[1])) errors.push(`section "## Test review budget": ${m[1]} is given twice`);
    else seen.add(m[1]);
  }
  return errors;
}
export const BASE_SECTIONS = ["Behavior", "Tests", "Verification commands", "Dependencies", "Contracts", "Assumptions"];
export const ARCHITECTURE_CLASSES = ["COMPLEX", "CRITICAL"];
export const MAX_SCOPE_PATHS = { TRIVIAL: 2 };
// A162 input validation at entry points. Mirrors agent.sh entry_tier / plan_entries / plan_validation_missing (skills
// share no files, so the code and the default expressions are copied; a test compares them with the config). Each
// `## Contracts` bullet is MANDATORY when it declares an entry point (words), is not that entry point's own removal,
// is not unchanged or documented (skip) and marks new or changed input (an input word, or a new word with no output
// word): declares && !removed && !skip && (input || (new && !output)). Other bullets that mention an entry word are
// information only (entryMentions), never an error. A mandatory entry point is named by its first backticked token,
// else by the text before the first colon, and needs a `## Validation` bullet naming it with `accepts`, `limits`
// and `rejected at`. The expressions are the project's `validation.*` keys of .agents/config.yaml (read here when the
// file exists, flat key lookup; --entry-words overrides `entry_words`), else these defaults.
export const ENTRY_WORDS = "(GET|POST|PUT|PATCH|DELETE|HEAD) +/[^ ]*|endpoints?|webhooks?|(route|request|form|event|message|command) +handlers?|(queue|message|event|topic|job) +(consumers?|listeners?)|subscribes? +to|(grpc|rpc) +(methods?|services?|calls?)|graphql +(mutations?|quer(y|ies)|subscriptions?|resolvers?)|mutations?|cli +commands?|sub-?commands?|(new|adds?|added) +(cli +)?commands?|(cli|command-line|positional) +(arguments?|args?|flags?|options?)|argv|--[a-z][a-z0-9-]*|form +(fields?|submissions?)";
export const ENTRY = {
  words: ENTRY_WORDS,
  candidates: "endpoints?|routes?|handlers?|webhooks?|consumers?|subscribers?|forms?|cli +(arguments?|args?|flags?|options?|commands?)|command-line|argv|rpc|grpc|graphql|mutations?|(GET|POST|PUT|PATCH|DELETE|HEAD) +/[^ ]*|--[a-z][a-z0-9-]*|[A-Za-z0-9_-]*[.](graphqls?|gql|proto)",
  input: "accepts?|accepting|takes?|taking|parameters?|params?|quer(y|ies)|bod(y|ies)|payloads?|arguments?|args?|flags?|options?|headers?|inputs?|required|optional|expects?",
  new: "new|adds?|added|adding|introduc(es?|ed|ing)|creates?|created|registers?|registered|exposes?|exposed|fields?|gains?",
  output: "responses?|returns?|returning|returned|omits?|omitted|output|status +codes?|shape|results?",
  skip: "unchanged|documented|documents|no +change|not +changed|unmodified|as +before",
};
const ENTRY_KEYS = { entry_words: "words", entry_candidates: "candidates", entry_input: "input", entry_new: "new", entry_output: "output", entry_skip: "skip" };
const ENTRY_REMOVED = "^[ `*_]*(remove[sd]?|drop(s|ped)?|deprecate[sd]?|retire[sd]?)([^A-Za-z0-9_]|$)|(is|are|was|will be|has been|gets?) +(now +)?(removed|dropped|deprecated|retired)([^A-Za-z0-9_]|$)|[(:`] *(removed|dropped|deprecated|retired)([^A-Za-z0-9_]|$)|no +longer +(exists?|available|supported|served|routed)|/[^ ]*`? +(removed|dropped|deprecated|retired)([^A-Za-z0-9_]|$)";
const ENTRY_BL = "(^|[^A-Za-z0-9_.-])";
const ENTRY_BR = "($|[^A-Za-z0-9_.-]|[.]([^A-Za-z0-9_]|$))";
const entryHas = (words, t) => { if (!words) return false; try { return new RegExp(`${ENTRY_BL}(${words})${ENTRY_BR}`, "i").test(t); } catch { return false; } };
const entryRemoved = (t) => new RegExp(ENTRY_REMOVED, "i").test(t);
// The config file named by --config (A468), else null: then <root>/.agents/config.yaml is read.
let CONFIG_FILE = null;
// An incomplete standalone install can still report structural plan errors.
const scopeRules = await import("./scope-classifier.mjs").catch(() => null);
const configFileOf = (root) => CONFIG_FILE ?? resolve(root || process.cwd(), ".agents/config.yaml");
export function entryConfig(configDirs, wordsOverride) {
  const cfg = { ...ENTRY };
  for (const f of CONFIG_FILE !== null ? [CONFIG_FILE] : (configDirs || []).map((d) => join(d, ".agents", "config.yaml"))) {
    if (!existsSync(f)) continue;
    let inV = false;
    for (const l of readFileSync(f, "utf8").split("\n")) {
      if (/^validation:\s*$/.test(l)) { inV = true; continue; }
      if (inV && /^\S/.test(l)) break;
      const m = inV ? /^  (\w+):\s*(.*)$/.exec(l) : null;
      if (!m || !ENTRY_KEYS[m[1]]) continue;
      let v = m[2].replace(/\s+#.*$/, "").trim();
      if (/^".*"$/.test(v)) v = v.slice(1, -1);
      cfg[ENTRY_KEYS[m[1]]] = v;
    }
    break;
  }
  if (wordsOverride) cfg.words = wordsOverride;
  return cfg;
}
// "mandatory", "information" or "" for one bullet body (the text after the list marker).
export function entryTier(body, c = ENTRY) {
  if (entryHas(c.words, body)) {
    if (entryRemoved(body)) return "";
    if (entryHas(c.skip, body)) return "information";
    return entryHas(c.input, body) || (entryHas(c.new, body) && !entryHas(c.output, body)) ? "mandatory" : "information";
  }
  return entryHas(c.candidates, body) && !entryRemoved(body) ? "information" : "";
}
function entryNames(contractLines, c, tier) {
  const out = [];
  for (const l of contractLines || []) {
    const m = /^\s*[-*]\s+(\S.*)$/.exec(l);
    if (!m || entryTier(m[1], c) !== tier) continue;
    const bt = /`([^`]*)`/.exec(m[1]);
    const name = (bt ? bt[1] : m[1].split(":")[0]).trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}
export function entryPoints(contractLines, c = ENTRY) { return entryNames(contractLines, typeof c === "string" ? { ...ENTRY, words: c } : c, "mandatory"); }
export function entryMentions(contractLines, c = ENTRY) { return entryNames(contractLines, typeof c === "string" ? { ...ENTRY, words: c } : c, "information"); }
export function validationMissing(contractLines, validationLines, words = ENTRY) {
  const lines = (validationLines || []).filter((l) => /^\s*[-*]\s/.test(l));
  return entryPoints(contractLines, words).filter((n) => !lines.some((l) => l.includes(n) && /accepts/i.test(l) && /limits/i.test(l) && /rejected at/i.test(l)));
}
export const SCOPE_KEYS = ["path", "criteria", "new", "tdd_exemption", "kind"];
export const SCOPE_KINDS = ["code", "test", "content", "doc"];   // A202: the optional kind column; a claim, the script derives the kind itself
// Paths that mean persistence or UI changed; the plan then needs `## Data` / `## UI`.
export const DATA_PATH = /(^|\/)(migrations?|schema|db|database|prisma|sql)(\/|\.|$)|\.sql$/i;
export const UI_PATH = /\.(html?|css|scss|less|jsx|tsx|vue|svelte)$|(^|\/)(ui|views|components|pages|templates)\//i;
// Phrases that say "no reason" in many words; stripped before the 20-character minimum is measured.
export const STOCK_PHRASES = [
  "not applicable", "n/a", "no tests needed", "no test needed", "tests not needed", "test not needed",
  "tdd not needed", "not needed", "not testable", "untestable", "trivial change", "trivial", "simple change",
  "configuration change", "config change", "config only", "documentation only", "docs only", "no logic",
  "no behavior change", "for this change", "this change", "this file", "in this case",
];

// A79 assumption register: `## Assumptions` is `none` or a table with exactly these columns. The status written
// in the artifact is verified|unverified; `accepted-by-user` is recorded by the run (the user's answer), never here.
// Mirrors agent.sh assumption_scan and the evidence-map validator (skills are standalone, so the code is copied).
export const ASSUMPTION_COLUMNS = ["id", "assumption", "source", "risk", "verification", "status", "decisions"];
const NO_METHOD = /^(none|n\/a|-|tbd|todo|unknown)?$/i;
export function assumptionProblems(lines) {
  const out = [];
  const content = lines.filter((l) => l.trim() !== "");
  if (content.length === 0) return ['section "## Assumptions" is empty: write "none" or the assumption table'];
  if (content.length === 1 && /^none\s*$/i.test(content[0].trim())) return out;
  const cells = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  const ids = new Set();
  let header = false, rows = 0;
  for (const l of content) {
    if (!/^\s*\|.*\|\s*$/.test(l)) { out.push(`Assumptions: "${l.trim()}" is not a table row (write "none" or the table)`); continue; }
    const c = cells(l);
    if (!header) {
      header = true;
      if (c.join("|").toLowerCase() !== ASSUMPTION_COLUMNS.join("|")) out.push(`Assumptions: header must be | ${ASSUMPTION_COLUMNS.join(" | ")} |`);
      continue;
    }
    if (/^:?-+:?$/.test(c[0])) continue;
    rows++;
    const [id, text, source, risk, method, status, decisions] = c;
    const at = `Assumptions ${id || "(no id)"}`;
    if (c.length !== 7) { out.push(`${at}: expected 7 columns`); continue; }
    if (!/^AS-\d+$/.test(id)) out.push(`${at}: id must match AS-<n>`);
    if (ids.has(idKey(id))) out.push(`${at}: duplicate id`);
    ids.add(idKey(id));
    if (!text) out.push(`${at}: assumption text is empty`);
    if (!source) out.push(`${at}: source is empty`);
    if (!["low", "medium", "high"].includes(risk)) out.push(`${at}: risk must be low|medium|high`);
    if (!["verified", "unverified"].includes(status)) out.push(`${at}: status must be verified|unverified (accepted-by-user is recorded by the run, not written here)`);
    if (status === "verified" && NO_METHOD.test(method)) out.push(`${at}: verified without a verification method (name what was checked, for example a claim id or a command)`);
    if (risk === "high" && NO_METHOD.test(method)) out.push(`${at}: a high-risk assumption needs a verification method`);
    if (!decisions) out.push(`${at}: decisions is empty (name what the assumption affects)`);
  }
  if (rows === 0) out.push('section "## Assumptions" has no assumption rows: write "none" or the table');
  return out;
}

// A destructive `## Data` section is accepted as expand/contract when its step table has a non-destructive
// step in an early phase (expand, backfill, switch) and every destructive step in a late phase (contract, deferred; A141); `single_step: yes` opts out (the control
// plane then requires the user's single_step approval after the freeze, before IMPLEMENT). Mirrors agent.sh plan_migration_shape.
export function migrationShape(lines) {
  let single = false, pre = false, early = false, late = false;
  for (const l of lines) {
    if (/^\s*(?:[-*]\s*)?single_step:\s*yes\s*$/i.test(l)) { single = true; continue; }
    if (!l.startsWith("|")) continue;
    const cells = l.split("|").map((c) => c.trim().toLowerCase());
    if (cells.length < 8) continue;
    const phase = cells[2], dest = cells[5];
    if (!["expand", "backfill", "switch", "contract", "deferred"].includes(phase)) continue;
    if (dest === "yes") { if (phase === "deferred" || phase === "contract") late = true; else early = true; }
    else if (["expand", "backfill", "switch"].includes(phase)) pre = true;
  }
  return single ? "single_step" : pre && late && !early ? "expand_contract" : "missing";
}

export function exemptionProblem(text) {
  if (typeof text !== "string") return "must be a string";
  let norm = text.toLowerCase().replace(/\s+/g, " ").trim();
  if (norm.length < 20) return "must be at least 20 characters";
  for (const p of [...STOCK_PHRASES].sort((a, b) => b.length - a.length)) norm = norm.split(p).join(" ");
  if (norm.replace(/[^a-z0-9]/g, "").length < 15) return "is a stock phrase, not a specific reason";
  return null;
}

const unquote = (v) => {
  const m = /^"(.*)"$/.exec(v) || /^'(.*)'$/.exec(v);
  return m ? m[1] : v;
};

// Parses the canonical front matter (the same subset agent.sh reads with awk):
//   ---\nscope:\n  - path: P\n    criteria: [AC-1, AC-2]\n    new: true\n    tdd_exemption: "..."\n---
export function parseFrontMatter(md) {
  const errors = [];
  const lines = md.split(/\r?\n/);
  if (lines[0] !== "---") return { errors: ["front matter: PLAN.md must start with a '---' line"], scope: [] };
  const end = lines.indexOf("---", 1);
  if (end === -1) return { errors: ["front matter: no closing '---' line"], scope: [] };
  const scope = [];
  let inScope = false;
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    const at = `front matter line ${i + 1}`;
    if (/^\s*(#.*)?$/.test(line)) continue;
    if (line === "scope:") { inScope = true; continue; }
    let m;
    if ((m = /^ {2}- path: (.+)$/.exec(line)) && inScope) {
      // agent.sh reads the path literally with awk, so quoting would make the two disagree.
      if (/^["']|\s$/.test(m[1])) errors.push(`${at}: path must be unquoted, without trailing spaces`);
      scope.push({ path: m[1].trim(), line: i + 1 });
      continue;
    }
    if ((m = /^ {4}([a-z_]+): (.+)$/.exec(line)) && inScope && scope.length) {
      const [, key, raw] = m;
      const entry = scope[scope.length - 1];
      if (!SCOPE_KEYS.includes(key) || key === "path") { errors.push(`${at}: unknown scope key "${key}"`); continue; }
      if (key in entry) { errors.push(`${at}: "${key}" given twice for ${entry.path}`); continue; }
      if (key === "criteria") {
        const fl = /^\[(.*)\]$/.exec(raw.trim());
        if (!fl) { errors.push(`${at}: criteria must be a flow list like [AC-1, AC-2]`); continue; }
        entry.criteria = fl[1].split(",").map((s) => s.trim()).filter(Boolean);
      } else if (key === "new") {
        if (!["true", "false"].includes(raw.trim())) { errors.push(`${at}: new must be true or false`); continue; }
        entry.new = raw.trim() === "true";
      } else if (key === "kind") {
        const v = unquote(raw.trim());
        if (!SCOPE_KINDS.includes(v)) { errors.push(`${at}: kind must be one of ${SCOPE_KINDS.join("|")}`); continue; }
        entry.kind = v;
      } else entry.tdd_exemption = unquote(raw.trim());
      continue;
    }
    errors.push(`${at}: not part of the canonical scope format: ${line.trim()}`);
  }
  if (!inScope) errors.push("front matter: no 'scope:' key");
  return { errors, scope, bodyStart: end + 1 };
}

function sections(lines) {
  const out = new Map();
  let cur = null;
  for (const line of lines) {
    const h = /^## (.+?)\s*$/.exec(line);
    if (h) { cur = h[1]; out.set(cur, out.has(cur) ? null : []); continue; }
    if (cur && out.get(cur)) out.get(cur).push(line);
  }
  return out;
}

export function parseTask(md) {
  const lines = md.split(/\r?\n/);
  const id = (/^# Task: (\S+)/m.exec(md) || [])[1] || null;
  const secs = sections(lines);
  const criteria = [];
  for (const l of secs.get("Acceptance criteria") || []) {
    const m = /^\s*(?:[-*]|\d+\.)?\s*(AC-\d+):\s*\S/i.exec(l);
    if (m) criteria.push(m[1]);
  }
  const cls = ((secs.get("Suggested class") || []).join(" ").match(/\b(TRIVIAL|STANDARD|COMPLEX|CRITICAL)\b/) || [])[1] || null;
  return { id, criteria, cls };
}

const isPlaceholder = (body) => body.every((l) => /^\s*(<[^>]*>|tbd|todo|\.\.\.|-)?\s*$/i.test(l));

// A200 plan-lint. The scope bound counts code paths: a content or document path is no reason to split (forty content files with the
// same correction are one piece of work), and a path that holds code is always counted. Mirrors agent.sh path_kind / scope_code_count
// (skills share no files; a test compares the two). The globs are the project's `review.executable_code` and `verification.doc_paths`
// when .agents/config.yaml names them, else these defaults.
export const EXECUTABLE_CODE = "*.go *.py *.pyw *.js *.mjs *.cjs *.jsx *.ts *.mts *.cts *.tsx *.java *.kt *.kts *.scala *.groovy *.rs *.c *.cc *.cpp *.cxx *.h *.hh *.hpp *.cs *.fs *.vb *.rb *.php *.swift *.m *.mm *.dart *.lua *.pl *.pm *.r *.jl *.ex *.exs *.erl *.hs *.ml *.clj *.sh *.bash *.zsh *.fish *.ps1 *.bat *.cmd *.sql *.vue *.svelte *.gradle";
export const DOC_PATHS = "docs/ *.md *.mdx *.rst *.adoc";
export const MAX_PATHS_DEFAULT = { TRIVIAL: 2, STANDARD: 15, COMPLEX: 15, CRITICAL: 12 };
const VAGUE = /(^|[^a-z])(better|nicer|improve[sd]?|faster|good|clean(er)?|appropriate(ly)?|as needed|user-friendly|robust|properly|etc|and so on|reasonable|intuitive|nice)([^a-z]|$)/i;
function cfgValue(root, section, key) {
  try {
    const f = configFileOf(root);
    if (!existsSync(f)) return "";
    let inS = false;
    for (const l of readFileSync(f, "utf8").split("\n")) {
      if (new RegExp(`^${section}:\\s*$`).test(l)) { inS = true; continue; }
      if (inS && /^\S/.test(l)) break;
      const m = inS ? new RegExp(`^  ${key}:\\s*(.*)$`).exec(l) : null;
      if (m) return m[1].replace(/\s+#.*$/, "").trim().replace(/^"(.*)"$/, "$1");
    }
  } catch { /* the config is optional */ }
  return "";
}
function globHit(path, globs) {
  for (const g of globs.split(/\s+/).filter(Boolean)) {
    if (g.endsWith("/")) { if (path.startsWith(g)) return true; continue; }
    if (g.startsWith("*.")) { if (path.endsWith(g.slice(1))) return true; continue; }
    if (path === g) return true;
  }
  return false;
}
export function pathKinds(paths, root) {
  const exec = cfgValue(root, "review", "executable_code") || EXECUTABLE_CODE;
  const docs = cfgValue(root, "verification", "doc_paths") || DOC_PATHS;
  const out = new Map();
  for (const p of paths) out.set(p, globHit(p, exec) ? "code" : globHit(p, docs) ? "content" : "code");
  return out;
}
const sec2 = (planMd, fm) => sections(planMd.split(/\r?\n/).slice(fm.bodyStart || 0));
// The questions a freeze would raise, told at plan-writing time. Warnings only: the freeze stays the authority.
// A362 (issue 338 C6): `## Sibling tests` lists the EXISTING tests that assert the opposite of the planned output or pin the old output, one bullet each, the path first in backticks
// (`- `tests/x.test.js`: asserts the old column order``), or `none`. The control plane adds each path to the scope at freeze and does not count it in the code-path limit; here each must
// exist (a test the plan creates is a scope path with new: true, not a sibling).
export function siblingTestProblems(lines, root) {
  const errors = [];
  for (const l of lines) {
    if (l.trim() === "" || /^none\b/i.test(l.trim())) continue;
    const m = /^\s*[-*]\s+`([^`]+)`/.exec(l);
    if (!m) { errors.push(`section "## Sibling tests": expected "- \`<existing test file>\`: <what it asserts>" or none, got "${l.trim().slice(0, 60)}"`); continue; }
    const p = m[1];
    if (/[*?[\]{}]/.test(p) || isAbsolute(p) || p.split(/[\\/]/).includes("..") || p.startsWith("./")) { errors.push(`section "## Sibling tests": ${p} must be one repo-relative file, no glob`); continue; }
    if (!existsSync(resolve(root, p))) errors.push(`section "## Sibling tests": ${p} does not exist; a test the plan creates is a scope path with new: true`);
  }
  return errors;
}

// The standalone skill's fallback is pinned to core/testmeasure.mjs by plan-contract.test.mjs.
const INTEGRATION_DEFAULT = { test: 10000, suite: 120000 };
function integrationBudget(root) {
  try {
    const config = readFileSync(configFileOf(root), "utf8");
    const block = (lines, heading, indent) => {
      const start = lines.findIndex((line) => heading.test(line));
      if (start === -1) return [];
      const body = lines.slice(start + 1);
      const end = body.findIndex((line) => !/^\s*(?:#|$)/.test(line) && !line.startsWith(indent));
      return end === -1 ? body : body.slice(0, end);
    };
    const budgets = block(config.split(/\r?\n/), /^test_budgets:\s*(?:#.*)?$/, "  ");
    const integration = block(budgets, /^  integration:\s*(?:#.*)?$/, "    ").join("\n");
    const ms = (key, fallback) => {
      const match = new RegExp(`^    ${key}:[ \\t]*(?:"(\\d+)"|(\\d+))[ \\t]*(?:#[^\\r\\n]*)?\\r?$`, "m").exec(integration);
      const value = Number(match?.[1] ?? match?.[2]);
      return Number.isSafeInteger(value) && value > 0 ? value : fallback;
    };
    return { test: ms("test_ms", INTEGRATION_DEFAULT.test), suite: ms("suite_ms", INTEGRATION_DEFAULT.suite) };
  } catch { return INTEGRATION_DEFAULT; }
}

/** Warn about known commands whose default output omits per-test durations. */
function testOutputWarnings(commands, ecosystems) {
  const warnings = [];
  for (const command of commands) {
    for (const { test_output: output } of ecosystems) {
      const rules = [output?.test_command].flat();
      for (const rule of rules) {
        if (!output?.per_test_hint || typeof rule?.command !== "string" || typeof rule.duration_option !== "string") continue;
        try {
          if (!new RegExp(rule.command, "i").test(command) || new RegExp(rule.duration_option, "i").test(command)) continue;
          warnings.push(`Verification command \`${command}\` needs per-test durations. ${output.per_test_hint}`);
        } catch { continue; }
      }
    }
  }
  return warnings;
}

// A495: an item of `## Dependencies` the freeze would refuse, for the one ecosystem of the scope whose packages it restores (the core's own rule, core/deprestore.mjs); [] when the data cannot be read.
async function dependencyProblems(plan) {
  if (!dependenciesStated(plan)) return [];
  let mine;
  try {
    const { loadEcosystems, matchesAny } = await import("./ecosystems.mjs");
    const paths = parseFrontMatter(plan).scope.map((e) => e.path);
    mine = loadEcosystems(fileURLToPath(new URL("../references/ecosystems.json", import.meta.url))).ecosystems
      .filter((e) => paths.some((p) => matchesAny(p, [...(e.manifests ?? []), ...(e.project_files ?? [])])));
  } catch { return []; }
  if (mine.length !== 1 || !mine[0].restore) return [];
  const pattern = (s) => new RegExp(s.slice(1, -1));
  const { problem } = dependencyItems(plan, { eco: mine[0].id, name: pattern(mine[0].restore.package_name), version: pattern(mine[0].restore.package_version) });
  return problem === "" ? [] : [problem];
}

async function ecosystemWarnings(plan, root) {
  const fm = parseFrontMatter(plan);
  const secs = sections(plan.split(/\r?\n/).slice(fm.bodyStart || 0));
  const lines = secs.get("Tests") ?? [];
  const budgets = secs.get("Test budgets") ?? [];
  const paths = new Set(lines.map((line) => /^\s*[-*]\s+AC-\d+:\s*`([^`]+)`/i.exec(line)?.[1]).filter(Boolean));
  let ecosystems;
  try {
    const { loadEcosystems, validate: validateEcosystems } = await import("./ecosystems.mjs");
    const data = loadEcosystems(fileURLToPath(new URL("../references/ecosystems.json", import.meta.url)));
    if (validateEcosystems(data).length !== 0) return [];
    ({ ecosystems } = data);
  } catch { return []; }
  const commands = (secs.get("Verification commands") ?? []).flatMap((line) => {
    const match = /^[^`]*`([^`]+)`/.exec(line);
    return match ? [match[1].trim()] : [];
  });
  const warnings = testOutputWarnings(commands, ecosystems);
  if (paths.size === 0) return warnings;
  // A479: inspect existing repo-local test files only. Library signatures are literal ecosystem data.
  const current = budgets.map((line) => /^\s*-\s*integration:\s*test (\d+) ms; suite (\d+) ms\s*$/.exec(line)).filter(Boolean).at(-1);
  const effective = current ? { test: Number(current[1]), suite: Number(current[2]) } : integrationBudget(root);
  let repo;
  // Native realpaths use the filesystem's casing for both sides of the containment check.
  try { repo = realpathSync.native(root); } catch { return warnings; }
  const out = warnings;
  for (const path of paths) {
    const normalized = path.replace(/\\/g, "/");
    if (isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized) || normalized.split("/").includes("..")) continue;
    const hints = ecosystems.filter((e) => e.test_budget_hints && e.fast_tests.files.some((glob) => normalized.endsWith(glob.slice(1))));
    if (hints.length === 0) continue;
    let source;
    try {
      const file = realpathSync.native(resolve(repo, normalized));
      if (!file.startsWith(repo.endsWith(sep) ? repo : repo + sep)) continue;
      const info = statSync(file);
      if (!info.isFile() || info.size > 1024 * 1024) continue;
      source = readFileSync(file, "utf8");
    } catch { continue; }
    const suggestion = Math.max(0, ...hints.filter((e) => e.test_budget_hints.container_libraries.some((marker) => source.includes(marker)))
      .map((e) => e.test_budget_hints.integration_test_ms));
    if (suggestion <= effective.test) continue;
    const suite = Math.max(effective.suite, suggestion);
    out.push(`Tests: ${path} uses a container library. Container startup can exceed the integration budget of ${effective.test} ms per test. If it starts a container, consider this ## Test budgets entry, which is approved through plan approval in supervised mode: - integration: test ${suggestion} ms; suite ${suite} ms`);
  }
  return out;
}

const TEST_DIRS = new Set(["test", "tests", "__tests__", "fixtures", "testdata", "__snapshots__", "__fixtures__"]);
function testOrFixturePath(p) {
  const parts = p.split("/");
  const base = parts.pop();
  return parts.some((d) => TEST_DIRS.has(d)) || /(_test|\.test|\.spec)\.[^.]+$/.test(base) || /^test_.+\.[^.]+$/.test(base) || /Tests?\.[^.]+$/.test(base);
}

function scopeCount(scope, kinds, root, config) {
  if (scopeRules) {
    try {
      const scopeKinds = scopeRules.classifier({ root: root || process.cwd(), config });
      const claims = new Map(scope.map((e) => [e.path, e.kind]));
      return { count: countedScope(scope.map((e) => e.path), claims, scopeKinds).length, note: "" };
    } catch { /* An incomplete standalone installation can still estimate the scope. */ }
  }
  return {
    count: scope.filter((e) => kinds.get(e.path) === "code" && !testOrFixturePath(e.path)).length,
    note: " (this validator cannot read the ecosystem data and counts a generated file, which the freeze does not, A455)",
  };
}

export function lint(planMd, taskMd, { root, cls } = {}) {
  const out = [];
  const fm = parseFrontMatter(planMd);
  const task = parseTask(taskMd);
  const klass = cls || task.cls;
  const kinds = pathKinds(fm.scope.map((e) => e.path), root);
  const content = fm.scope.filter((e) => kinds.get(e.path) === "content");
  let config = "";
  try { config = readFileSync(configFileOf(root), "utf8"); } catch { /* optional */ }
  const configMap = scopeRules?.configValues(config);
  const approximateMax = new RegExp(`^  ${klass}:\\s*$[\\s\\S]*?^    max_scope_paths:\\s*(\\d+)`, "m").exec(config)?.[1];
  const max = Number(configMap?.get(`pipelines.${klass}.max_scope_paths`, MAX_PATHS_DEFAULT[klass] ?? "") ??
    approximateMax ?? MAX_PATHS_DEFAULT[klass]);
  if (max && klass !== "TRIVIAL" && fm.scope.length > max) {
    const { count, note } = scopeCount(fm.scope, kinds, root, configMap);
    if (count > max) out.push(`scope: ${count} code paths (${content.length} content or document paths are not counted) exceed the ${klass} limit of ${max}${note}; the freeze stops and asks to split. Split the task now, or ask the user for "proceed without splitting" (a batch pre-flight answer covers it)`);
  }
  // A202: the kind column is a claim; the script derives the kind (pathKinds, and agent.sh test_code_path for a test) and a path it does
  // not agree on counts as code, so a mislabelled path neither lowers the bound nor skips a gate.
  const wrong = fm.scope.filter((e) => e.kind && e.kind !== "code" && e.kind !== "test" && kinds.get(e.path) !== "content").map((e) => `${e.path} (claimed ${e.kind}, derived code)`);
  if (wrong.length) out.push(`scope: kind differs from the derived one: ${wrong.slice(0, 5).join(", ")}${wrong.length > 5 ? ", ..." : ""}; the path is counted as code and its gates run (correct the kind or drop it)`);
  const noEx = content.filter((e) => !("tdd_exemption" in e)).map((e) => e.path);
  if (noEx.length) out.push(`scope: document or content path(s) without a tdd_exemption: ${noEx.slice(0, 5).join(", ")}${noEx.length > 5 ? ", ..." : ""}; a document has no RED/GREEN to show, so add 'tdd_exemption: <specific reason, 20+ characters>' to each, or a test that proves it (the freeze only warns, the implementer cannot finish without it)`);
  const secs = sections(planMd.split(/\r?\n/).slice(fm.bodyStart || 0));
  const testLines = (secs.get("Tests") || []).filter((l) => /^\s*[-*]\s*AC-\d+:/i.test(l) && !KIND_MARK.test(l));
  if (testLines.length) out.push(`Tests: ${testLines.length} line(s) name no test_kind (unit|integration|e2e); write "(test_kind: unit)" after each, so the plan states the kind and its budget (## Test budgets) before the tests run`);
  const dep = (secs.get("Dependencies") || []).filter((l) => l.trim() !== "");
  if (dep.length && !(dep.length === 1 && /^none\b/i.test(dep[0].trim()))) out.push("Dependencies: a new dependency needs the user's own approval (a night batch does not cover it); say so in the plan before the freeze");
  const vague = [...taskMd.matchAll(/^\s*(?:[-*]|\d+\.)?\s*(AC-\d+):\s*(.*)$/gim)].find((m) => VAGUE.test(m[2]));
  if (vague) out.push(`TASK.md ${vague[1]}: cannot be measured as written ("${vague[2].slice(0, 60)}"); QA cannot test it. Rewrite it with a number, a path or an observable result`);
  // A202: COMPLEX and CRITICAL plans carry a short rollback note inside ## Risk (a feature flag, how a migration is reversed, the first step if production breaks).
  if (klass === "COMPLEX" || klass === "CRITICAL") {
    const risk = sec2(planMd, fm).get("Risk") || [];
    if (!risk.some((l) => /^\s*(?:[-*]\s*)?rollback:\s*\S/i.test(l))) out.push(`Risk: a ${klass} plan needs a rollback note inside "## Risk" ("rollback: <feature flag, migration reversal, first step if production breaks>", a few lines at most); the freeze warns until it is there`);
  }
  if (klass === "COMPLEX" && fm.scope.length <= 6) {
    const why = (taskMd.match(/^## Suggested class\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m) || [])[1] || "";
    if (why.replace(/\b(TRIVIAL|STANDARD|COMPLEX|CRITICAL)\b/g, "").trim().length < 20) out.push(`class: COMPLEX with ${fm.scope.length} scope path(s) and no reason in TASK.md "## Suggested class"; write why it is COMPLEX (architect, public contract, data) or classify STANDARD`);
  }
  return out;
}

export function validate(planMd, taskMd, { root, cls, entryWords } = {}) {
  const errors = [];
  const task = parseTask(taskMd);
  const fm = parseFrontMatter(planMd);
  errors.push(...fm.errors);
  const klass = cls || task.cls;
  if (!CLASSES.includes(klass)) errors.push(`class: "${klass}" is not one of ${CLASSES.join("|")} (pass --class or set TASK.md "## Suggested class")`);
  if (task.criteria.length === 0) errors.push("TASK.md: no acceptance criteria (AC-<n>: ...) found");
  if (new Set(task.criteria.map(idKey)).size !== task.criteria.length) errors.push("TASK.md: duplicate acceptance criterion ids");
  const planId = (/^# Plan: (\S+)/m.exec(planMd) || [])[1];
  if (!planId) errors.push('title: "# Plan: <TASK-ID>" is missing');
  else if (task.id && planId !== task.id) errors.push(`title: plan is for ${planId}, task is ${task.id}`);

  const rootReal = realpathSync(root);
  const seen = new Set();
  const mapped = new Set();   // keys of the criteria some scope path or test covers
  const taskHas = (c) => task.criteria.some((t) => idKey(t) === idKey(c));
  if (fm.scope.length === 0 && fm.errors.length === 0) errors.push("scope: empty; a plan without scope changes nothing");
  const kinds = pathKinds(fm.scope.map((e) => e.path), root);
  const codeCount = fm.scope.filter((e) => kinds.get(e.path) === "code").length;
  if (MAX_SCOPE_PATHS[klass] && codeCount > MAX_SCOPE_PATHS[klass]) errors.push(`scope: ${klass} allows at most ${MAX_SCOPE_PATHS[klass]} paths (code paths only: content and document paths are not counted), plan has ${codeCount} code paths; reclassify`);
  for (const e of fm.scope) {
    const at = `scope ${e.path}`;
    if (/[*?[\]{}]/.test(e.path)) { errors.push(`${at}: glob patterns are not allowed; list each file`); continue; }
    if (isAbsolute(e.path) || e.path.split(/[\\/]/).includes("..") || e.path.startsWith("./")) { errors.push(`${at}: must be repo-relative, without "./" or ".."`); continue; }
    if (/(^|\/)\.agents\/(runs|local)\//.test(e.path)) errors.push(`${at}: run artifacts and local state are not scope`);
    if (seen.has(e.path)) errors.push(`${at}: duplicate path`);
    seen.add(e.path);
    if (!e.criteria || e.criteria.length === 0) errors.push(`${at}: maps to no criterion`);
    for (const c of e.criteria || []) {
      if (!taskHas(c)) errors.push(`${at}: unknown criterion ${c}`);
      else mapped.add(idKey(c));
    }
    if ("tdd_exemption" in e) {
      const p = exemptionProblem(e.tdd_exemption);
      if (p) errors.push(`${at}: tdd_exemption ${p}`);
    }
    const abs = resolve(rootReal, e.path);
    if (existsSync(abs)) {
      const real = realpathSync(abs);
      if (real !== rootReal && !real.startsWith(rootReal + sep)) errors.push(`${at}: resolves outside the repository`);
      else if (statSync(real).isDirectory()) errors.push(`${at}: is a directory; list each file`);
      if (e.new) errors.push(`${at}: exists but is marked new: true`);
    } else if (!e.new) errors.push(`${at}: does not exist; mark it new: true if the plan creates it`);
  }

  const body = sections(planMd.split(/\r?\n/).slice(fm.bodyStart || 0));
  const riskProblem = planRiskProblem(planMd);
  if (riskProblem) errors.push(riskProblem);
  for (const [name, content] of body) if (content === null) errors.push(`section "## ${name}" appears more than once`);
  const scopePaths = fm.scope.map((e) => e.path);
  const required = [...BASE_SECTIONS];
  if (ARCHITECTURE_CLASSES.includes(klass)) required.push("Architecture");
  if (scopePaths.some((p) => !/\.d\.[mc]?ts$/i.test(p) && DATA_PATH.test(p))) required.push("Data");
  // A TRIVIAL change is text or configuration: a copy edit in a UI file needs no `## UI` section (and no designer).
  if (klass !== "TRIVIAL" && scopePaths.some((p) => UI_PATH.test(p))) required.push("UI");
  for (const s of required) if (!body.has(s)) errors.push(`section "## ${s}" is required${s === "Architecture" ? ` for ${klass}` : s === "Data" ? " (scope touches persistence)" : s === "UI" ? " (scope touches UI)" : ""}`);
  for (const [name, content] of body) if (content && name !== "Assumptions" && isPlaceholder(content)) errors.push(`section "## ${name}" is empty or a placeholder`);
  if (body.get("Assumptions")) errors.push(...assumptionProblems(body.get("Assumptions")));

  const tests = body.get("Tests") || [];
  for (const l of tests) {
    const m = /^\s*[-*]\s*(AC-\d+):\s*(.*)$/i.exec(l);
    if (!m) continue;
    if (!taskHas(m[1])) { errors.push(`Tests: unknown criterion ${m[1]}`); continue; }
    const refs = [...m[2].matchAll(/`([^`\s:]+)(?::[^`\s]+)?`/g)].map((x) => x[1]);
    const ok = refs.some((p) => scopePaths.includes(p) || (!isAbsolute(p) && !p.split("/").includes("..") && existsSync(resolve(rootReal, p))));
    if (!ok) errors.push(`Tests: ${m[1]} names no test file in backticks that exists or is in scope`);
    else mapped.add(idKey(m[1]));
  }
  for (const c of task.criteria) if (!mapped.has(idKey(c))) errors.push(`${c}: maps to no scope path and no explicit test`);
  errors.push(...testKindProblems(tests, body.get("Test budgets")));
  if (body.get("Test exceptions")) errors.push(...testExceptionProblems(body.get("Test exceptions")));
  if (body.get("Test review budget")) errors.push(...testReviewBudgetProblems(body.get("Test review budget")));
  if (body.get("Sibling tests")) errors.push(...siblingTestProblems(body.get("Sibling tests"), rootReal));

  const data = body.get("Data");
  if (data) {
    const first = data.find((l) => l.trim() !== "");
    const m = /^destructive: (yes|no)\s*$/.exec(first || "");
    if (!m) errors.push('section "## Data": first line must be "destructive: yes" or "destructive: no"');
    else if (m[1] === "yes") {
      if (klass !== "CRITICAL") errors.push(`section "## Data": destructive: yes requires class CRITICAL (got ${klass})`);
      let shape = migrationShape(data);
      // `single_step: yes` is only offered when the task states that the user wants one step (A52).
      if (shape === "single_step" && !/single[- ]step|one[- ]step|one migration|tek ad[ıi]m/i.test(taskMd || "")) shape = "missing";
      if (shape === "missing") errors.push('section "## Data": destructive: yes needs expand/contract steps: a step table (`| step | phase | operation | object | destructive | reversible | rollback | lock |`) with a non-destructive step in phase expand, backfill or switch and every destructive step in phase contract or deferred (a separate, later migration); a single step is possible only when the task itself states that the user wants one step (then add the line "single_step: yes" and request the single_step approval); otherwise plan the drop as a deferred step');
    }
  }
  for (const s of ["Dependencies", "Contracts"]) {
    const c = (body.get(s) || []).filter((l) => l.trim() !== "");
    if (c.length === 0) continue;
    const none = c.length === 1 && /^none\b/i.test(c[0].trim());
    if (!none && !c.every((l) => /^\s*-\s+\S/.test(l))) errors.push(`section "## ${s}": write "none" or one "- " item per line`);
  }
  // A162: an entry point declared in `## Contracts` needs a one-line validation summary in `## Validation`.
  const missingValidation = validationMissing(body.get("Contracts"), body.get("Validation"), entryConfig(root ? [root] : [process.cwd()], entryWords));
  if (missingValidation.length) errors.push(`section "## Validation": no complete line for the entry point(s) ${missingValidation.join(", ")} declared in ## Contracts; write one line each: "- <entry point>: accepts <what>; limits <limits>; rejected at <where, server side>"`);
  // A64: the project's design documents (config design_docs: data_model, api) that exist in the repository are
  // in scope when the plan changes what they describe: a Data section with content beyond its first line, a
  // Contracts section that is not "none". Left out of scope they drift (COMPLEX X-10).
  try {
    const cfg = existsSync(configFileOf(root)) ? readFileSync(configFileOf(root), "utf8") : "";
    const doc = (k) => (new RegExp(`^design_docs:[\\s\\S]*?^\\s+${k}:\\s*(\\S+)`, "m").exec(cfg) || [])[1];
    const needs = [];
    const dataLines = (body.get("Data") || []).filter((l) => l.trim() !== "");
    if (dataLines.length > 1 && doc("data_model")) needs.push(["## Data", doc("data_model")]);
    const contracts = (body.get("Contracts") || []).filter((l) => l.trim() !== "");
    if (contracts.length > 0 && !(contracts.length === 1 && /^none\b/i.test(contracts[0].trim())) && doc("api")) needs.push(["## Contracts", doc("api")]);
    for (const [sec, p] of needs) {
      if (existsSync(resolve(root, p)) && !seen.has(p)) errors.push(`scope: ${p} is the project's design document for ${sec}; the plan changes it, so list it in scope (it is updated in the same change)`);
    }
  } catch { /* the config is optional */ }
  const vc = (body.get("Verification commands") || []).join("\n");
  if (body.has("Verification commands") && !/`[^`]+`|^```/m.test(vc)) errors.push('section "## Verification commands": no command in backticks or a code block');
  // A81: the designer's `visual_proof: <AC ids|none>` line names the criteria that need visual evidence; visual-proof
  // and verify-proof read it from the frozen plan. Validated when present, required for COMPLEX/CRITICAL plans with UI.
  const ui = body.get("UI");
  // A112: QA's visual focus runs for every non-TRIVIAL plan with a UI part; without the allowance it ends INCONCLUSIVE
  // at QA time and forces an amendment. The plan says at plan time how the data the page writes is thrown away.
  if (ui && klass !== "TRIVIAL" && !VISUAL_WRITES_LINE.test(planMd)) errors.push(`section "## UI": the line "visual_writes: <how the data the page writes is thrown away>" is required for ${klass} (QA's visual focus runs; without it same-origin writes make it INCONCLUSIVE and force a plan amendment; write "visual_writes: none, the page sends no same-origin writes" if there are none)`);
  if (ui) {
    const vp = ui.map((l) => VISUAL_PROOF_LINE.exec(l)).filter(Boolean);
    if (vp.length > 1) errors.push('section "## UI": more than one visual_proof line');
    else if (vp.length === 0 && ARCHITECTURE_CLASSES.includes(klass)) errors.push(`section "## UI": the line "visual_proof: <AC ids|none>" is required for ${klass} (the designer marks the criteria that need visual evidence)`);
    else if (vp.length === 1 && !/^none$/i.test(vp[0][1])) {
      const ids = vp[0][1].split(",").map((s) => s.trim());
      if (new Set(ids.map(idKey)).size !== ids.length) errors.push('section "## UI": visual_proof lists a criterion twice');
      for (const id of ids) {
        if (!/^AC-\d+$/i.test(id)) errors.push(`section "## UI": visual_proof "${id}" is not an AC-<n> id (write the ids comma-separated, or none)`);
        else if (!taskHas(id)) errors.push(`section "## UI": visual_proof names unknown criterion ${id}`);
      }
    }
  }
  return errors;
}

async function main(argv) {
  const args = argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i === -1) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v ?? "";
  };
  const cls = opt("--class");
  const entryWords = opt("--entry-words");
  const root = opt("--repo") ?? process.cwd();
  const config = opt("--config");
  if (args.length !== 2 || cls === "" || root === "" || entryWords === "" || config === "") { console.error("usage: validate-plan.mjs <PLAN.md> <TASK.md> [--class C] [--repo <dir>] [--config <config.yaml>] [--entry-words <regex>]"); return 2; }
  if (config !== undefined) CONFIG_FILE = resolve(config);
  let plan, task;
  try { plan = readFileSync(args[0], "utf8"); task = readFileSync(args[1], "utf8"); realpathSync(root); } catch (e) { console.error(`error: ${e.message}`); return 2; }
  const errors = [...validate(plan, task, { root, cls, entryWords }), ...await dependencyProblems(plan)];
  for (const w of lint(plan, task, { root, cls })) console.log(`warning: ${w}`);
  for (const w of await ecosystemWarnings(plan, root)) console.log(`warning: ${w}`);
  for (const e of errors) console.log(e);
  if (errors.length === 0) console.log("valid");
  return errors.length ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exitCode = await main(process.argv);

#!/usr/bin/env node
// Validates a test-trust findings.json against ../schema/findings.schema.json,
// then checks that every evidence file it cites exists. No dependencies.
// Usage: node <skill-dir>/scripts/validate-findings.mjs <path-to-findings.json> [--plan PLAN.md] [--narrow-claims]
// --narrow-claims (A407; proofline's submit passes it for a tests review it dispatched): with --plan, EVERY claim gives files and command, or scope full-suite with a reason.
// With --plan (diff mode), every acceptance criterion of the plan's "## Tests" section needs a claim
// that its named test, run alone, killed a silent-removal mutant by an assertion (A59).
// Exit codes: 0 valid, 1 invalid, 2 usage or read error.

import { readFileSync, existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { computeGate, minMutants } from "./gate.mjs";
// A172: ids compare by key (case-insensitive, leading zeros ignored); records keep the spelling their author wrote.
const idKey = (s) => String(s).toUpperCase().replace(/-0+(?=\d)/g, "-");

const SCHEMA_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "schema", "findings.schema.json");

// shortcut: implements only the JSON Schema keywords findings.schema.json uses; improve when the schema needs another keyword (add it here first).
export function validate(schema, data, root = schema, path = "$") {
  if (schema === true) return [];
  if (schema === false) return [`${path}: not allowed`];
  if (schema.$ref) {
    const target = schema.$ref.replace(/^#\//, "").split("/").reduce((o, k) => o[k], root);
    return validate(target, data, root, path);
  }
  const errors = [];
  const add = (msg) => errors.push(`${path}: ${msg}`);

  if (schema.type) {
    const types = [].concat(schema.type);
    if (!types.some((t) => typeOf(data, t))) return [`${path}: expected ${types.join(" or ")}`];
  }
  if (schema.enum && !schema.enum.includes(data)) add(`must be one of ${schema.enum.join(", ")}`);
  if ("const" in schema && data !== schema.const) add(`must be ${schema.const}`);
  if (typeof data === "string") {
    if (schema.minLength !== undefined && data.length < schema.minLength) add(`shorter than ${schema.minLength}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(data)) add(`does not match ${schema.pattern}`);
  }
  if (typeof data === "number") {
    if (schema.minimum !== undefined && data < schema.minimum) add(`less than ${schema.minimum}`);
    if (schema.maximum !== undefined && data > schema.maximum) add(`greater than ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && data <= schema.exclusiveMinimum) add(`not greater than ${schema.exclusiveMinimum}`);
  }
  if (Array.isArray(data)) {
    if (schema.minItems !== undefined && data.length < schema.minItems) add(`needs at least ${schema.minItems} item(s)`);
    if (schema.items) data.forEach((v, i) => errors.push(...validate(schema.items, v, root, `${path}[${i}]`)));
  }
  if (typeOf(data, "object")) {
    for (const k of schema.required ?? []) if (!(k in data)) add(`missing required "${k}"`);
    for (const [k, sub] of Object.entries(schema.properties ?? {})) {
      if (k in data) errors.push(...validate(sub, data[k], root, `${path}.${k}`));
    }
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(data)) if (!(k in (schema.properties ?? {}))) add(`unexpected "${k}"`);
    }
  }
  for (const sub of schema.allOf ?? []) errors.push(...validate(sub, data, root, path));
  if (schema.anyOf && !schema.anyOf.some((sub) => validate(sub, data, root, path).length === 0)) {
    add("matches none of the allowed alternatives");
  }
  if (schema.if) {
    const branch = validate(schema.if, data, root, path).length === 0 ? schema.then : schema.else;
    if (branch !== undefined) errors.push(...validate(branch, data, root, path));
  }
  return errors;
}

function typeOf(v, t) {
  if (t === "object") return v !== null && typeof v === "object" && !Array.isArray(v);
  if (t === "array") return Array.isArray(v);
  if (t === "integer") return Number.isInteger(v);
  if (t === "null") return v === null;
  return typeof v === t;
}

// Evidence paths are relative to the folder holding findings.json. When the document says
// evidence_pruned, the files were deleted on purpose: paths are still checked for escaping
// the folder, but not for existence.
export function missingEvidence(doc, baseDir) {
  const errors = [];
  const pruned = doc.evidence_pruned === true;
  for (const f of doc.findings ?? []) {
    const paths = [
      ...(f.evidence ?? []).map((e) => e.path),
      ...(f.observed?.surviving_mutants ?? []).map((m) => m.diff_path),
    ];
    for (const p of paths) {
      if (typeof p !== "string") continue;
      const r = relative(baseDir, resolve(baseDir, p));
      if (isAbsolute(p) || r.startsWith("..") || isAbsolute(r)) {
        errors.push(`${f.id}: evidence path escapes the output folder: ${p}`);
        continue;
      }
      if (!pruned && !existsSync(join(baseDir, p))) errors.push(`${f.id}: evidence file not found: ${p}`);
    }
  }
  return errors;
}

// Rules the schema cannot express. diff mode: the gate must equal the one the rule computes,
// hollow findings only on changed units, mutants within budget, slow findings meeting the
// configured ratio, no duplicate ids. Applies to every mode for id uniqueness.
export function checkConsistency(doc) {
  const errors = [];
  const ids = new Set();
  for (const f of doc.findings ?? []) {
    if (ids.has(f.id)) errors.push(`${f.id}: duplicate finding id`);
    ids.add(f.id);
  }
  if (doc.mode !== "diff") return errors;
  const d = doc.scope?.diff;
  const g = computeGate(doc.findings, doc.scope?.diff?.not_mutated);
  if (doc.gate?.result !== g.result) errors.push(`gate.result is ${doc.gate?.result} but the rule computes ${g.result}`);
  if (JSON.stringify([...(doc.gate?.failing ?? [])].sort()) !== JSON.stringify([...g.failing].sort())) {
    errors.push(`gate.failing must list exactly the confirmed flaky, hollow, real wait, clock, over-budget and unmeasured findings: ${g.failing.join(", ") || "none"}`);
  }
  errors.push(...checkFast(doc));
  if (!d) return errors;
  // the mutation budget is a cap (gate.mjs mutant enforces it while mutants run): a record of more executed mutants than the budget is INVALID
  if (d.mutants_run > d.thresholds?.mutation_budget) {
    errors.push(`scope.diff.mutants_run ${d.mutants_run} exceeds mutation_budget ${d.thresholds.mutation_budget}: the budget is a cap, not a warning. Ask \`gate.mjs mutant <count-file>\` before every mutant; findings that record more executed mutants than the budget are refused`);
  }
  for (const f of doc.findings ?? []) {
    if (f.kind === "hollow" && f.observed?.unit && !d.changed_units?.includes(f.observed.unit)) {
      errors.push(`${f.id}: hollow finding on ${f.observed.unit}, which is not a changed unit (diff mode mutates changed units only)`);
    }
    if (f.kind === "slow" && f.verdict === "confirmed" && !(f.observed?.ratio_to_median > d.thresholds?.slow_ratio)) {
      errors.push(`${f.id}: confirmed slow finding does not exceed slow_ratio ${d.thresholds?.slow_ratio}`);
    }
    if (f.carried_forward === true) errors.push(`${f.id}: carried_forward is not allowed in diff mode (every run re-measures)`);
  }
  return errors;
}

// Issue 265 package C (A276): the findings of the speed and determinism check. A candidate the reviewer cannot trace stays a finding (verdict confirmed, outcome
// untraced); only a false positive that names the traced path, or the PLAN's own `## Test exceptions` line, clears it. The verdict must agree with the outcome. Clearing is
// never weaker than the Core invariants: a reason is evidence (at least 30 characters, the test file's name and a line number or the matched text), and a not_measured fact
// is cleared only by a plan line that quotes it.
const base = (p) => String(p ?? "").split("/").pop();
export function checkFast(doc) {
  const errors = [];
  for (const f of doc.findings ?? []) {
    const o = f.observed ?? {};
    if (f.kind === "real_wait" || f.kind === "clock_not_injected") {
      const blocking = o.outcome === "traced" || o.outcome === "untraced";
      if (blocking && f.verdict !== "confirmed") errors.push(`${f.id}: a ${o.outcome} candidate stays a confirmed finding (safe side), not ${f.verdict}`);
      if (!blocking && f.verdict !== "cleared") errors.push(`${f.id}: outcome ${o.outcome} must be a cleared finding, not ${f.verdict}`);
      if (o.outcome === "traced" && !o.trace) errors.push(`${f.id}: a traced candidate needs "trace", the path followed`);
      if (o.outcome === "false_positive") {
        const r = String(o.reason ?? "");
        const c = o.candidate ?? {};
        if (r.length < 30 || !r.includes(base(c.file)) || !(r.includes(String(c.pattern)) || new RegExp(`(^|\\D)${c.line}(\\D|$)`).test(r))) errors.push(`${f.id}: a false_positive needs a "reason" of at least 30 characters that names the traced path: it must contain the file name ${base(c.file)} and the line number ${c.line} or the matched text ${c.pattern}`);
      }
      if (o.outcome === "plan_justified" && (f.kind !== "real_wait" || !o.plan_exception)) errors.push(`${f.id}: plan_justified applies to real_wait only and needs "plan_exception", the exact PLAN ## Test exceptions line`);
    } else if (f.kind === "over_budget") {
      if (o.outcome === "over" && !(o.measured_ms > o.budget_ms)) errors.push(`${f.id}: over_budget with measured_ms ${o.measured_ms} not above budget_ms ${o.budget_ms}`);
      // A285: no verdict but confirmed (blocking) or cleared (plan_justified, with its plan line) exists for this kind: needs_validation and any other verdict do not block, so they never stand for a clearing
      if (!((o.outcome === "over" && f.verdict === "confirmed") || ((o.outcome === "plan_justified" || o.outcome === "base_over") && f.verdict === "cleared"))) errors.push(`${f.id}: outcome ${o.outcome} does not match verdict ${f.verdict} (over is confirmed, plan_justified and base_over are cleared; nothing else is accepted)`);
      if (o.outcome === "plan_justified" && !o.plan_exception) errors.push(`${f.id}: plan_justified needs "plan_exception", the exact PLAN ## Test exceptions line`);
      // A414 (issue 409 AC-3, AC-4): over the budget on the base commit too, under the same command, and not slower than the base by more than 20% AND 200 ms. In a run the
      // control plane only accepts it for a BASE-OVER line of its own measurement (agent.sh build-record <ID> scan); the numbers must say the same here
      if (o.outcome === "base_over") {
        const m = Number(o.measured_ms); const b = Number(o.base_ms); const bud = Number(o.budget_ms);
        if (!(typeof o.base_ms === "number" && b >= bud && m > bud)) errors.push(`${f.id}: base_over needs "base_ms" at or over budget_ms ${o.budget_ms} and measured_ms over it`);
        else if (Math.round(m * 1000) * 5 > Math.round(b * 1000) * 6 && Math.round(m * 1000) - Math.round(b * 1000) >= 200000) errors.push(`${f.id}: base_over does not apply: the change (${m} ms) is more than 20% and at least 200 ms slower than the base (${b} ms); it is a confirmed over_budget finding`);
      }
    } else if (f.kind === "not_measured") {
      if (f.verdict === "cleared" && !o.plan_exception) errors.push(`${f.id}: a not_measured finding is never cleared by the reviewer; only a "- measure: ..." line of PLAN ## Test exceptions that quotes it clears it (give "plan_exception"). A plan test with no recorded duration is cured by re-recording GREEN with a plan-listed command and the duration of every plan-named test (the implementer; in a fix round with an unchanged tree: agent.sh worker-evidence <ID> GREEN rerun), then you judge it again. A GREEN command that is neither plan-listed nor the project test command (command_not_double_run) is cured by re-recording ALL its tests with a plan-listed or project test command: the earlier narrow record is then superseded and needs no finding (A336)`);
      if (f.verdict !== "confirmed" && f.verdict !== "cleared") errors.push(`${f.id}: a not_measured finding is confirmed, or cleared by the plan, never ${f.verdict}`);
    }
  }
  return errors;
}

// With the plan: a plan_exception must be a line of the plan's `## Test exceptions` of the matching kind (wait for real_wait, budget for over_budget, measure for not_measured)
// whose target names the finding's own test file or test name: a line written for another file clears nothing here. Linear: the section is cut line by line and a line over
// 4096 characters is never an exception.
export function exceptionLine(line) {
  if (line.length > 4096) return null;
  const head = /^[ \t]*[-*][ \t]*(wait|budget|measure):/.exec(line);
  if (!head) return null;
  const rest = line.slice(head[0].length);
  const sep = rest.search(/[ \t](?:--|—)[ \t]/);
  if (sep < 0) return null;
  const target = rest.slice(0, sep).trim();
  const reason = rest.slice(sep).replace(/^[ \t](?:--|—)[ \t]/, "").trim();
  return target === "" || reason.length < 20 ? null : { kind: head[1], target: target.replace(/[`"]/g, "") };
}
// The target of the finding is the OBLIGATION it answers, not what the reviewer wrote about it: the candidate's file for a wait, the BUDGET test's name for a budget, the
// `subject` for an unmeasured fact (`submit` makes each of them equal to the scan input's own). The plan line must name exactly that: the same path, or a path ending in it on a
// directory boundary (`B.test.js` for `tests/B.test.js`), with an optional `:line` for a wait; a test name must be equal. No substring match.
function targetFits(kind, f, t) {
  const o = f.observed ?? {};
  if (kind === "wait") {
    const file = String(o.candidate?.file ?? "");
    const m = /^(.*?)(?::(\d+))?$/.exec(t);
    const p = m ? m[1] : t;
    if (m && m[2] !== undefined && Number(m[2]) !== o.candidate?.line) return false;
    return file !== "" && p !== "" && (p === file || file.endsWith(`/${p}`));
  }
  if (kind === "budget") return String(f.test?.name ?? "").trim().toLowerCase() === t.trim().toLowerCase() && t.trim() !== "";
  const subject = String(o.subject ?? "");
  if (subject === "") return false;
  // the path-suffix form only for a subject that is a path; a command or a name is compared whole
  return t === subject || (o.reason === "file_not_scanned" && subject.includes("/") && subject.endsWith(`/${t}`));
}
export function checkPlanExceptions(doc, planText) {
  const errors = [];
  const lines = [];
  let inside = false;
  for (const l of planText.split("\n")) {
    if (l.startsWith("## ")) { inside = l.slice(3).trim() === "Test exceptions"; continue; }
    if (inside && l.trim() !== "") lines.push(l.trim());
  }
  for (const f of doc.findings ?? []) {
    const e = f.observed?.plan_exception;
    if (e === undefined) continue;
    const kind = f.kind === "over_budget" ? "budget" : f.kind === "not_measured" ? "measure" : "wait";
    const x = lines.includes(String(e).trim()) ? exceptionLine(String(e).trim()) : null;
    if (!x || x.kind !== kind) { errors.push(`${f.id}: plan_exception is not a "- ${kind}: ..." line of PLAN ## Test exceptions: ${String(e).slice(0, 80)}`); continue; }
    if (!targetFits(kind, f, x.target)) errors.push(`${f.id}: the plan line is for "${x.target.slice(0, 60)}", which is not the target this finding answers (${kind === "wait" ? f.observed?.candidate?.file : kind === "budget" ? f.test?.name : f.observed?.subject}): a line written for another target clears nothing here`);
  }
  return errors;
}

// No warnings remain: a mutant overrun is an error of checkConsistency (the budget is a cap).
export function checkWarnings() {
  return [];
}

// A402: the test files PLAN "## Tests" maps to each criterion: the first word after `- AC-n:` (a code span or a bare word) when it looks like a path (it holds a `/` or a `.`).
// Keyed by idKey; a criterion with no such word maps to no file (its claim then runs the whole test command, scope full-suite, with a reason).
export function planTestFiles(planText) {
  const out = new Map();
  const m = /^## Tests[^\n]*\n([\s\S]*?)(?=^## |\s*$(?![\s\S]))/m.exec(String(planText ?? ""));
  for (const x of (m ? m[1] : "").matchAll(/^\s*[-*]\s+(AC-\d+):[ \t]*(`[^`\n]+`|[^\s`"]+)/gim)) {
    const file = x[2].replace(/^`|`$/g, "").trim();
    const k = idKey(x[1]);
    if (!out.has(k)) out.set(k, new Set());
    if (file !== "" && !/\s/.test(file) && /[/.]/.test(file)) out.get(k).add(file);
  }
  return out;
}

// A402: the test names PLAN "## Tests" quotes for each criterion (the first "..." of each `- AC-n:` line), keyed by idKey.
export function planTestNames(planText) {
  const out = new Map();
  const m = /^## Tests[^\n]*\n([\s\S]*?)(?=^## |\s*$(?![\s\S]))/m.exec(String(planText ?? ""));
  for (const x of (m ? m[1] : "").matchAll(/^\s*[-*]\s+(AC-\d+):[^\n"]*"([^"\n]+)"/gim)) {
    const k = idKey(x[1]);
    if (!out.has(k)) out.set(k, new Set());
    out.get(k).add(x[2].trim());
  }
  return out;
}

// Claim mutants (A59). A claim that is not killed-by-assertion must leave the gate FAIL; with the plan, every
// AC of "## Tests" needs a claim, or (A402) a `not_mutated` entry with the reason `time cap` or `budget`.
// A402: a claim runs only the files the plan maps to its criterion (`files`, named by `command`), and it is killed only by a test in those files (a `killed_by`
// entry that starts with one of them); a criterion whose file cannot be resolved runs the whole test command with `scope: "full-suite"` and a `reason`.
export function checkClaims(doc, planText, narrow = false) {
  const errors = [];
  if (doc.mode !== "diff") return errors;
  const claims = doc.scope?.diff?.claims ?? [];
  const notMutated = doc.scope?.diff?.not_mutated ?? [];
  const mapped = planText === undefined ? new Map() : planTestFiles(planText);
  const names = planText === undefined ? new Map() : planTestNames(planText);
  // A402: with the plan, a review that lists criteria as not mutated or gives any claim files, a command or a scope is held to the narrow form for EVERY claim: files and command
  // (killed only by a test in those files), or scope full-suite with a reason. A review in the older form (no such field anywhere, no not-mutated list) is still read as before: the Core
  // invariant suite submits one, and a review that needs the time cap cannot use it. A407: a new review (`--narrow-claims`, passed by the control plane for a review it dispatched) is
  // always held to the narrow form; the older form is read only for a past record and the invariant fixtures.
  const strict = planText !== undefined && (narrow || notMutated.length > 0 || claims.some((c) => c.files !== undefined || c.command !== undefined || c.scope !== undefined));
  for (const c of claims) {
    const files = c.files ?? [];
    const inFile = (/** @type {string[]} */ fs) => (c.killed_by ?? []).some((k) => fs.some((f) => String(k) === f || String(k).startsWith(`${f}:`) || String(k).startsWith(`${f} `)));
    // without the narrow form: no plan, anything goes as before; with the plan, a kill counts only by the test the plan quotes for the criterion or a test of a file it maps to it
    // (a criterion the plan quotes no test name and maps no file to has nothing to check the kill against: read as before)
    const legacy = planText === undefined || (!names.get(idKey(c.ac))?.size && !mapped.get(idKey(c.ac))?.size) || (c.killed_by ?? []).some((k) => names.get(idKey(c.ac))?.has(String(k).trim())) || inFile([...(mapped.get(idKey(c.ac)) ?? [])]);
    const inFiles = c.scope === "full-suite" || (!strict && files.length === 0 ? legacy : inFile(files));
    const proven = c.outcome === "killed" && c.failure === "assertion" && (c.killed_by ?? []).length > 0 && inFiles;
    if (c.outcome === "killed" && c.failure !== "assertion") errors.push(`${c.ac}: a kill by ${c.failure} is not a kill of the claim: the named test must fail on an assertion`);
    if (c.outcome === "killed" && c.failure === "assertion" && !inFiles) errors.push(`${c.ac}: killed_by names no test of its files (${(files.length ? files : [...(mapped.get(idKey(c.ac)) ?? [])]).join(", ")}): the claim is killed only by a test in the files PLAN ## Tests maps to it (or the test it quotes for ${c.ac}); write each killing test as "<file>: <test name>"`);
    if (!proven && doc.gate?.result !== "FAIL") errors.push(`${c.ac}: the claim is not proven (${c.outcome}, ${c.failure}) but gate.result is ${doc.gate?.result}: a test that does not observe its criterion is hollow`);
    // a not-mutated list makes the gate FAIL on its own: an unproven claim still needs its own blocking finding, so the user's acceptance of the list never covers it
    // C (review round 2): its own finding: a confirmed hollow finding in gate.failing whose test is the claim's test (or covers it)
    const own = (doc.findings ?? []).some((f) => (doc.gate?.failing ?? []).includes(f.id) && f.kind === "hollow" && f.verdict === "confirmed" && [String(c.test).replace(/^[^\s:]+: /, "")].some((t) => f.test?.name === t || (f.observed?.covering_tests ?? []).includes(t)));
    if (!proven && notMutated.length > 0 && !own) errors.push(`${c.ac}: the claim is not proven (${c.outcome}, ${c.failure}) and no finding fails the gate for its test (${c.test}): an unproven claim is its own confirmed hollow finding in gate.failing, never part of the not-mutated list`);
    if (c.scope === "full-suite") {
      if (String(c.reason ?? "").trim().length < 10) errors.push(`${c.ac}: a whole-suite claim (scope full-suite) needs "reason": why the file PLAN ## Tests maps to ${c.ac} could not be resolved (at least 10 characters)`);
      if (files.length > 0) errors.push(`${c.ac}: a whole-suite claim (scope full-suite) lists no files`);
    } else if (strict || files.length > 0 || c.command !== undefined || c.scope === "files") {
      if (files.length === 0) errors.push(`${c.ac}: a claim names the files PLAN ## Tests maps to it and the command that ran them ("files", "command"), or says scope full-suite with a reason`);
      if (c.command === undefined) errors.push(`${c.ac}: a claim with files names the command that ran them ("command")`);
      for (const f of files) if (c.command !== undefined && !String(c.command).includes(f)) errors.push(`${c.ac}: the command does not name ${f}: it must select exactly the files of the claim`);
      const want = mapped.get(idKey(c.ac));
      if (planText !== undefined) for (const f of files) if (!want?.has(f)) errors.push(`${c.ac}: ${f} is not a file PLAN ## Tests maps to ${c.ac}${want?.size ? ` (${[...want].join(", ")})` : ""}`);
    }
  }
  const nmKeys = new Set();
  for (const n of notMutated) {
    const k = idKey(n.ac);
    if (nmKeys.has(k)) errors.push(`${n.ac}: listed twice in scope.diff.not_mutated`);
    nmKeys.add(k);
    if (claims.some((c) => idKey(c.ac) === k)) errors.push(`${n.ac}: has a claim and is listed in not_mutated: a criterion is either mutated or not`);
    if (planText !== undefined && !mapped.has(k)) errors.push(`${n.ac}: is not a criterion of PLAN ## Tests, so it cannot be listed as not mutated`);
  }
  if (claims.length === 0 && notMutated.some((entry) => entry?.reason !== "budget")) errors.push(`scope.diff.not_mutated lists ${notMutated.length} criteria but no claim mutant was recorded: a result with 0 claims is refused (the time cap never stands for the whole review; run the claim mutants first)`);
  if (planText !== undefined && (doc.scope?.diff?.tests ?? []).length > 0) {
    const m = /^## Tests[^\n]*\n([\s\S]*?)(?=^## |\s*$(?![\s\S]))/m.exec(planText);
    const acs = [...(m ? m[1] : "").matchAll(/^\s*[-*]\s+(AC-\d+):/gim)].map((x) => x[1]);
    const budget = doc.scope.diff.thresholds?.mutation_budget;
    if (budget < minMutants(planText)) errors.push(`scope.diff.thresholds.mutation_budget ${budget} is below the ${minMutants(planText)} criteria of PLAN ## Tests (one claim mutant each): raise it (the user approves, 'agent.sh raise-budget')`);
    for (const ac of new Set(acs.map(idKey))) if (!claims.some((c) => idKey(c.ac) === ac) && !nmKeys.has(ac)) errors.push(`${ac}: PLAN ## Tests names a test for it but findings.json has no claim mutant for it (scope.diff.claims), and it is not listed in scope.diff.not_mutated with the reason time cap or budget`);
  }
  return errors;
}

function main(argv) {
  const narrow = argv.includes("--narrow-claims");
  argv = argv.filter((a) => a !== "--narrow-claims");
  const pi = argv.indexOf("--plan");
  let planText;
  if (pi >= 0) {
    try { planText = readFileSync(resolve(argv[pi + 1]), "utf8"); } catch (e) { console.error(`Cannot read plan: ${e.message}`); return 2; }
    argv = argv.filter((_, i) => i !== pi && i !== pi + 1);
  }
  if (argv.length !== 1) {
    console.error("Usage: node validate-findings.mjs <path-to-findings.json> [--plan PLAN.md] [--narrow-claims]");
    return 2;
  }
  const file = resolve(argv[0]);
  let doc, schema;
  try {
    schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));
    doc = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`Cannot read input: ${e.message}`);
    return 2;
  }
  const errors = validate(schema, doc);
  if (errors.length === 0) errors.push(...checkConsistency(doc), ...checkClaims(doc, planText, narrow), ...(planText === undefined ? [] : checkPlanExceptions(doc, planText)), ...missingEvidence(doc, dirname(file)));
  if (errors.length) {
    console.error(`INVALID: ${file}`);
    for (const e of errors) console.error(`  ${e}`);
    return 1;
  }
  console.log(`VALID: ${file} (${doc.findings.length} finding(s))`);
  for (const w of checkWarnings(doc)) console.log(`WARNING: ${w}`);
  return 0;
}

// Compare real paths: the script is often reached through a symlinked skill folder.
const isCli = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isCli()) {
  process.exitCode = main(process.argv.slice(2));
}

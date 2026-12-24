import { tempDir } from '../lib/tempdir.mjs';
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skill = join(here, "../../skills/plan-contract");
const fixture = join(here, "../../fixtures/plan-contract");
const script = join(skill, "scripts/validate-plan.mjs");
const { validate, lint, pathKinds, exemptionProblem, CLASSES, SCOPE_KEYS } = await import(pathToFileURL(script).href);
const SCHEMA = JSON.parse(readFileSync(join(skill, "schema/plan.schema.json"), "utf8"));
const TASK = readFileSync(join(fixture, "TASK.md"), "utf8");

let base;
let repo;
before(() => {
  base = tempDir("pcfx-");
  repo = join(base, "repo");
  const r = spawnSync(process.execPath, [join(fixture, "setup.mjs"), repo], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
after(() => rmSync(base, { recursive: true, force: true }));

const SCOPE = [
  "  - path: src/shipping.js", "    new: true", "    criteria: [AC-1, AC-2, AC-3]",
  "  - path: src/cart.js", "    criteria: [AC-1, AC-2]",
  "  - path: src/receipt.js", "    criteria: [AC-4]",
  "  - path: test/shipping.test.js", "    new: true", "    criteria: [AC-1, AC-2, AC-3]",
  "  - path: test/receipt.test.js", "    criteria: [AC-4]",
];
const BODY = {
  Behavior: ["- AC-1: `src/shipping.js:shippingFor` returns 0 when subtotal >= threshold", "- AC-4: `src/receipt.js:renderReceipt` prints \"Shipping: free\" for 0"],
  Tests: ["- AC-1: `test/shipping.test.js` \"free at the threshold\"", "- AC-4: `test/receipt.test.js` \"free shipping line\""],
  "Verification commands": ["- `npm test`"],
  Dependencies: ["none"],
  Contracts: ["none"],
  Assumptions: ["none"],
};
function plan({ scope = SCOPE, body = BODY, title = "# Plan: T-7" } = {}) {
  const parts = ["---", "scope:", ...scope, "---", "", title, ""];
  for (const [name, lines] of Object.entries(body)) parts.push(`## ${name}`, "", ...lines, "");
  return parts.join("\n");
}
const errs = (md, o = {}) => validate(md, TASK, { root: repo, ...o });
const has = (e, s) => assert.ok(e.some((x) => x.includes(s)), `expected "${s}" in ${JSON.stringify(e)}`);
const without = (k) => Object.fromEntries(Object.entries(BODY).filter(([n]) => n !== k));

test("accepts a correct plan for the fixture task", () => assert.deepEqual(errs(plan()), []));

test("the known-bad fixture plan is rejected with every planted violation", () => {
  const e = errs(readFileSync(join(fixture, "bad/PLAN.md"), "utf8"));
  for (const s of [
    "glob patterns are not allowed", "duplicate path", "does not exist; mark it new: true", "unknown criterion AC-9",
    "maps to no criterion", "exists but is marked new: true", "tdd_exemption must be at least 20 characters",
    "tdd_exemption is a stock phrase", "is a directory", "AC-4: maps to no scope path and no explicit test",
    'section "## Contracts" is required', 'section "## Dependencies" is empty or a placeholder',
    'first line must be "destructive: yes" or "destructive: no"', "no command in backticks or a code block",
  ]) has(e, s);
});

test("CLI rejects the known-bad plan with exit 1 and accepts the good one with 0", () => {
  const bad = spawnSync(process.execPath, [script, join(fixture, "bad/PLAN.md"), join(repo, "TASK.md"), "--repo", repo], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /glob patterns are not allowed/);
  const good = join(base, "PLAN.md");
  writeFileSync(good, plan());
  assert.equal(spawnSync(process.execPath, [script, good, join(repo, "TASK.md"), "--class", "STANDARD", "--repo", repo]).status, 0);
  assert.equal(spawnSync(process.execPath, [script, good]).status, 2);
});

// core/freeze.mjs (requireAcCoverage, A129) refuses a freeze by matching these two exact error endings; a rewording here
// would silently disable that check, so both the validator and the Node freeze are pinned to the same strings.
test("the coverage errors the Node freeze matches keep their wording", () => {
  const e = errs(plan({ scope: ["  - path: src/cart.js", "    criteria: []"], body: { ...BODY, Tests: [] } }));
  has(e, "src/cart.js: maps to no criterion");
  has(e, "AC-1: maps to no scope path and no explicit test");
  const freeze = readFileSync(join(here, "../../control-plane/agents/scripts/core/freeze.mjs"), "utf8");
  for (const s of ["maps to no scope path and no explicit test", "maps to no criterion"]) assert.ok(freeze.includes(s), `core/freeze.mjs no longer matches "${s}"`);
});

test("every criterion must map to a path or an explicit test", () => {
  const s = ["  - path: src/shipping.js", "    new: true", "    criteria: [AC-1, AC-2, AC-3]", "  - path: test/shipping.test.js", "    new: true", "    criteria: [AC-1, AC-2, AC-3]"];
  const e = errs(plan({ scope: s, body: { ...BODY, Tests: ["- AC-1: `test/shipping.test.js` \"x\""] } }));
  has(e, "AC-4: maps to no scope path and no explicit test");
  // An existing, unchanged test named in ## Tests is an explicit mapping.
  assert.deepEqual(errs(plan({ scope: s, body: { ...BODY, Tests: ["- AC-4: `test/receipt.test.js` \"prints three lines\""] } })), []);
});

test("a Tests line must name a test file that exists or is in scope", () => {
  has(errs(plan({ body: { ...BODY, Tests: ["- AC-4: `test/nope.test.js` \"x\""] } })), "names no test file");
});

test("sections required by class", () => {
  has(errs(plan(), { cls: "COMPLEX" }), 'section "## Architecture" is required for COMPLEX');
  assert.deepEqual(errs(plan({ body: { Architecture: ["- `src/shipping.js` is a pure function module"], ...BODY } }), { cls: "CRITICAL" }), []);
  has(errs(plan({ body: without("Dependencies") })), 'section "## Dependencies" is required');
});

// A79: the mandatory assumption register.
const AHEAD = ["| id | assumption | source | risk | verification | status | decisions |", "|---|---|---|---|---|---|---|"];
const withAssumptions = (...lines) => errs(plan({ body: { ...BODY, Assumptions: lines } }));
const ROW = (o = {}) => { const r = { id: "AS-1", text: "the threshold is stored in cents", source: "E-3", risk: "low", method: "`src/config.js:loadConfig` reads it as an integer", status: "verified", decisions: "AC-1", ...o }; return `| ${r.id} | ${r.text} | ${r.source} | ${r.risk} | ${r.method} | ${r.status} | ${r.decisions} |`; };

test("## Assumptions is mandatory: missing, empty and free text are rejected", () => {
  has(errs(plan({ body: without("Assumptions") })), 'section "## Assumptions" is required');
  has(withAssumptions(), 'section "## Assumptions" is empty');
  has(withAssumptions("the threshold is probably in cents"), "is not a table row");
  has(withAssumptions(...AHEAD), "has no assumption rows");
  assert.deepEqual(withAssumptions("none"), []);
});

test("assumption rows: valid register passes, every shape error is named", () => {
  assert.deepEqual(withAssumptions(...AHEAD, ROW(), ROW({ id: "AS-2", risk: "high", status: "unverified", method: "ask the data owner whether legacy rows exist" })), []);
  has(withAssumptions(...AHEAD, ROW({ id: "A1" })), "id must match AS-<n>");
  has(withAssumptions(...AHEAD, ROW(), ROW()), "duplicate id");
  has(withAssumptions(...AHEAD, ROW({ risk: "critical" })), "risk must be low|medium|high");
  has(withAssumptions(...AHEAD, ROW({ status: "accepted-by-user" })), "status must be verified|unverified");
  has(withAssumptions(...AHEAD, ROW({ decisions: "" })), "decisions is empty");
  has(withAssumptions(...AHEAD, ROW({ source: "" })), "source is empty");
  has(withAssumptions("| id | text | risk |", "|---|---|---|", "| AS-1 | x | low |"), "header must be");
});

test("trap: a high-risk assumption marked verified without a method is rejected; a low-risk unverified one passes", () => {
  const trap = withAssumptions(...AHEAD, ROW({ risk: "high", status: "verified", method: "none" }));
  has(trap, "verified without a verification method");
  has(trap, "a high-risk assumption needs a verification method");
  has(withAssumptions(...AHEAD, ROW({ risk: "high", status: "unverified", method: "-" })), "a high-risk assumption needs a verification method");
  has(withAssumptions(...AHEAD, ROW({ risk: "low", status: "verified", method: "" })), "verified without a verification method");
  assert.deepEqual(withAssumptions(...AHEAD, ROW({ risk: "low", status: "unverified", method: "none" })), []);
  assert.deepEqual(withAssumptions(...AHEAD, ROW({ risk: "medium", status: "unverified", method: "n/a" })), []);
});

test("the known-bad fixture plan reports no Assumptions section", () => {
  has(errs(readFileSync(join(fixture, "bad/PLAN.md"), "utf8")), 'section "## Assumptions" is required');
});

test("TRIVIAL allows at most two scope paths", () => {
  has(errs(plan(), { cls: "TRIVIAL" }), "TRIVIAL allows at most 2 paths");
});

test("A112: every non-TRIVIAL plan with ## UI needs a visual_writes line at plan time; TRIVIAL is unaffected", () => {
  const arch = { Architecture: ["One module, no boundary change."] };
  const withUi = (lines, a = arch) => plan({ body: { ...BODY, ...a, UI: ["Screens S1.", "visual_proof: AC-1", ...lines] } });
  for (const cls of ["STANDARD", "COMPLEX", "CRITICAL"]) has(errs(withUi([]), { cls }), `the line "visual_writes: <how the data the page writes is thrown away>" is required for ${cls}`);
  has(errs(withUi(["visual_writes:"]), { cls: "COMPLEX" }), "visual_writes");
  has(errs(withUi(["visual_writes:", "next line"]), { cls: "STANDARD" }), "visual_writes");
  for (const cls of ["STANDARD", "COMPLEX"]) for (const l of ["visual_writes: DB_PATH=:memory:", "- visual_writes: temp db", "`visual_writes: none`"]) assert.deepEqual(errs(withUi([l]), { cls }), [], `${cls} ${l}`);
  assert.ok(!errs(withUi([], {}), { cls: "TRIVIAL" }).some((e) => e.includes("visual_writes")), "TRIVIAL is not asked");
});

test("A112 drift: the Node freeze, validate-plan and validate-visual accept and refuse the same visual_writes lines", () => {
  const freezeSrc = readFileSync(join(here, "../../control-plane/agents/scripts/core/freeze.mjs"), "utf8");
  const freezeRx = new RegExp(freezeSrc.match(/\/(\^[^\n]*visual_writes[^\n]*?)\/\.test\(l\)/)[1]);
  const vv = readFileSync(join(here, "../../skills/visual-proof/scripts/validate-visual.mjs"), "utf8");
  const jsRx = new RegExp(vv.match(/\/(\^[^\n]*visual_writes[^\n]*?)\/m\.test/)[1], "m");
  const samples = [["visual_writes: x", true], ["- visual_writes: x", true], ["* `visual_writes: x`", true], ["visual_writes:\tx", true], ["visual_writes:", false], ["visual_writes:\nx", false], ["-visual_writes: x", true], ["text visual_writes: x", false]];
  for (const [text, want] of samples) {
    const g = freezeRx.test(text);
    const planOk = !errs(plan({ body: { ...BODY, Architecture: ["One module."], UI: ["Screens S1.", "visual_proof: AC-1", text] } }), { cls: "COMPLEX" }).some((e) => e.includes("visual_writes"));
    assert.deepEqual([g, jsRx.test(text), planOk], [want, want, want], JSON.stringify(text));
  }
});

test("persistence and UI scope paths require ## Data and ## UI", () => {
  const scope = [...SCOPE, "  - path: db/migrations/001_threshold.sql", "    new: true", "    criteria: [AC-3]", "  - path: src/components/Receipt.tsx", "    new: true", "    criteria: [AC-4]"];
  const e = errs(plan({ scope }));
  has(e, 'section "## Data" is required');
  has(e, 'section "## UI" is required');
});

test("A81: ## UI visual_proof line is checked when present and required for COMPLEX/CRITICAL", () => {
  const ui = (lines) => plan({ body: { ...BODY, UI: ["Screens S1 with all states.", "visual_writes: DB_PATH=:memory:", ...lines] } });
  const arch = { Architecture: ["One module, no boundary change."] };
  const strong = (lines) => plan({ body: { ...BODY, ...arch, UI: ["Screens S1.", "visual_writes: DB_PATH=:memory:", ...lines] } });
  assert.deepEqual(errs(ui([])), []);
  assert.deepEqual(errs(ui(["visual_proof: AC-1, AC-4"])), []);
  // A94: the same line shape as verify-proof reads (spacing and backtick variants; a bullet marker needs a space)
  for (const l of ["- visual_proof: AC-1", "* visual_proof:   AC-1  ", "`visual_proof: AC-1`", "- `visual_proof: AC-1`"]) assert.deepEqual(errs(ui([l])), [], l);
  assert.deepEqual(errs(ui(["-visual_proof: AC-1"])), [], "not a visual_proof line for either validator");
  assert.deepEqual(errs(ui(["visual_proof: none"])), []);
  has(errs(ui(["visual_proof: AC-1, AC-9"])), "visual_proof names unknown criterion AC-9");
  has(errs(ui(["visual_proof: AC-1, AC-1"])), "lists a criterion twice");
  has(errs(ui(["visual_proof: yes"])), "is not an AC-<n> id");
  has(errs(ui(["visual_proof: AC-1", "visual_proof: none"])), "more than one visual_proof line");
  has(errs(strong([]), { cls: "COMPLEX" }), '"visual_proof: <AC ids|none>" is required for COMPLEX');
  assert.deepEqual(errs(strong(["- visual_proof: AC-4", "visual_writes: in-memory database"]), { cls: "CRITICAL" }), []);
  // The template's section set (Assumptions, Risk, UI with the visual_proof line) validates together.
  const full = plan({ body: { ...BODY, ...arch, UI: ["Screens S1.", "visual_proof: AC-1", "visual_writes: DB_PATH=:memory:"], Risk: ["contract_change: no", "concurrency: no", "performance_critical: no"] } });
  assert.deepEqual(errs(full, { cls: "COMPLEX" }), []);
});

const STEPS_HEAD =["| step | phase | operation | object | destructive | reversible | rollback | lock |", "|---|---|---|---|---|---|---|---|"];
const EXPAND = "| S1 | expand | switch_reads | books.legacy_fee | no | yes | redeploy the previous release | none |";
const CONTRACT = "| S2 | deferred | drop_column | books.legacy_fee | yes | no | restore from the backup | table rewrite |";

test("TRIVIAL copy change in a UI file needs no ## UI section", () => {
  const scope = ["  - path: public/index.html", "    criteria: [AC-1]"];
  const body = { Behavior: ["- AC-1: `public/index.html` tagline reads library"], Tests: ["- AC-1: `public/index.html` tagline"], "Verification commands": ["- `npm test`"], Dependencies: ["none"], Contracts: ["none"], Assumptions: ["none"] };
  const e = errs(plan({ scope, body }), { cls: "TRIVIAL" });
  assert.ok(!e.some((x) => x.includes('section "## UI"')), JSON.stringify(e));
  has(errs(plan({ scope, body }), { cls: "STANDARD" }), 'section "## UI" is required');
});

test("destructive: yes requires CRITICAL", () => {
  const body = { ...BODY, Data: ["destructive: yes", "", ...STEPS_HEAD, EXPAND, CONTRACT] };
  has(errs(plan({ body })), "destructive: yes requires class CRITICAL");
  assert.deepEqual(errs(plan({ body: { Architecture: ["- one module"], ...body } }), { cls: "CRITICAL" }), []);
});

test("destructive: yes needs expand/contract steps unless the plan says single_step: yes", () => {
  const crit = (Data) => errs(plan({ body: { Architecture: ["- one module"], ...BODY, Data } }), { cls: "CRITICAL" });
  const MSG = "needs expand/contract steps";
  has(crit(["destructive: yes", "", "- drop column legacy_fee"]), MSG);
  has(crit(["destructive: yes", "", ...STEPS_HEAD, CONTRACT]), MSG);                         // no preceding non-destructive step
  has(crit(["destructive: yes", "", ...STEPS_HEAD, "| S1 | expand | drop_column | books.legacy_fee | yes | no | backup | rewrite |"]), MSG); // one release
  has(crit(["destructive: yes", "", ...STEPS_HEAD, EXPAND, "| S2 | expand | drop_column | books.legacy_fee | yes | no | backup | rewrite |"]), MSG);
  // A141: a destructive contract step (a separate, later migration file) after a non-destructive step is accepted
  assert.deepEqual(crit(["destructive: yes", "", ...STEPS_HEAD, EXPAND, "| S2 | contract | drop_column | books.legacy_fee | yes | no | backup | rewrite |"]), []);
  has(crit(["destructive: yes", "", ...STEPS_HEAD, "| S2 | contract | drop_column | books.legacy_fee | yes | no | backup | rewrite |"]), MSG); // no stop-reading step first
  assert.deepEqual(crit(["destructive: yes", "", ...STEPS_HEAD, EXPAND, "| S2 | deferred | drop_column | books.legacy_fee | yes | no | backup | rewrite |"]), []);
  // single_step is offered only when the task states that the user wants one step (A52)
  has(crit(["destructive: yes", "single_step: yes", "", "drop books.legacy_fee in one migration"]), MSG);
  const withUser = (Data) => validate(plan({ body: { Architecture: ["- one module"], ...BODY, Data } }), TASK + "\nThe user wants this as a single step.\n", { root: repo, cls: "CRITICAL" });
  assert.deepEqual(withUser(["destructive: yes", "single_step: yes", "", "drop books.legacy_fee in one migration"]), []);
  // a non-destructive plan is not subject to the check
  assert.deepEqual(crit(["destructive: no", "", "- add a nullable column"]), []);
});

test("path hygiene: absolute, traversal, ./, run artifacts, quoted", () => {
  for (const [p, msg] of [["/etc/passwd", "repo-relative"], ["../x.js", "repo-relative"], ["./src/cart.js", "repo-relative"], [".agents/runs/T-7/PLAN.md", "run artifacts"], ['"src/cart.js"', "unquoted"]]) {
    has(errs(plan({ scope: [...SCOPE, `  - path: ${p}`, "    new: true", "    criteria: [AC-1]"] })), msg);
  }
});

test("non-canonical front matter is rejected", () => {
  has(errs(plan({ scope: [...SCOPE, "    owner: me"] })), 'unknown scope key "owner"');
  has(errs(plan({ scope: [...SCOPE, "  - path: src/config.js", "    criteria: AC-3"] })), "flow list");
  has(errs("# Plan: T-7\n"), "must start with a '---' line");
});

test("title must name the task", () => {
  has(errs(plan({ title: "# Plan: T-8" })), "plan is for T-8, task is T-7");
});

test("placeholders are rejected", () => {
  has(errs(plan({ body: { ...BODY, Behavior: ["<behavior>"] } })), 'section "## Behavior" is empty or a placeholder');
});

test("tdd_exemption: specific reasons pass, stock phrases fail", () => {
  assert.equal(exemptionProblem("data file read by src/config.js; AC-3 proven by test/shipping.test.js"), null);
  assert.match(exemptionProblem("n/a"), /20 characters/);
  assert.match(exemptionProblem("Not applicable for this change"), /stock phrase/);
  assert.match(exemptionProblem("trivial config only change, no logic"), /stock phrase/);
});

test("enums agree with the schema", () => {
  assert.deepEqual(Object.keys(SCHEMA.properties.scope.items.properties), SCOPE_KEYS);
  for (const c of CLASSES) assert.ok(SCHEMA.$comment.includes(c));
});

test("SKILL.md frontmatter and shared rules block", () => {
  const md = readFileSync(join(skill, "SKILL.md"), "utf8");
  const desc = /^description: (.+)$/m.exec(md)[1];
  assert.ok(desc.length <= 900, `description is ${desc.length} chars`);
  assert.match(md, /^name: plan-contract$/m);
  assert.match(md, /^disable-model-invocation: true$/m);
  assert.ok(md.split("\n").length < 500);
  const shared = readFileSync(join(here, "../shared/shared-rules.md"), "utf8").trim();
  assert.ok(md.includes(shared), "shared rules block must be byte-identical");
});

test("design documents of the config are in scope when the plan changes the data model or the contracts (A64)", () => {
  const root = tempDir("pc-docs-");
  mkdirSync(join(root, ".agents"), { recursive: true }); mkdirSync(join(root, "docs/design"), { recursive: true });
  writeFileSync(join(root, ".agents/config.yaml"), "design_docs:\n  data_model: docs/design/DATA_MODEL.md\n  api: docs/design/API.md\n");
  writeFileSync(join(root, "docs/design/DATA_MODEL.md"), "# data\n"); writeFileSync(join(root, "docs/design/API.md"), "# api\n");
  writeFileSync(join(root, "src.js"), "x\n");
  const body = { Architecture: ["- one module"], ...BODY, Data: ["destructive: no", "", "- adds a nullable column"], Contracts: ["- `GET /api/books` gains `tags`"] };
  const e = validate(plan({ body }), TASK, { root, cls: "COMPLEX" });
  has(e, "docs/design/DATA_MODEL.md is the project's design document for ## Data");
  has(e, "docs/design/API.md is the project's design document for ## Contracts");
});

// A141: the plan the data architect wrote in the CRITICAL e2e run (drop as a contract step, destructive: yes) is accepted;
// single_step with it and a destructive step without the header are still refused.
test("CRITICAL e2e data plan shape is accepted; single_step and a missing destructive header are not (A141)", () => {
  const data = readFileSync(join(fixture, "critical-data-section.md"), "utf8").trimEnd().split(/\r?\n/);
  const crit = (Data) => errs(plan({ body: { Architecture: ["- one module"], ...BODY, Data } }), { cls: "CRITICAL" });
  assert.deepEqual(crit(data), []);
  const MSG = "needs expand/contract steps";
  has(crit(["destructive: yes", "single_step: yes", ...data.slice(1)]), MSG); // no user wording for one step in TASK.md
  has(crit(data.map((l) => l.replace(/^(\| S3 \| )contract/, "$1expand"))), MSG); // drop in the expand phase
  has(crit(data.slice(1)), "destructive"); // destructive step, header missing
});

// A162: an entry point declared in ## Contracts needs a complete ## Validation line (accepts, limits, rejected at).
const VAL = "- `POST /orders`: accepts a JSON body with items; limits 1-50 items; rejected at the order handler (400)";
const withContracts = (Contracts, Validation) => plan({ body: { Architecture: ["- one module"], ...BODY, Contracts, ...(Validation ? { Validation } : {}) } });
test("entry point in ## Contracts: no validation line is refused, a complete line passes, a removal is no entry point (A162)", () => {
  const C = ["- `POST /orders` creates an order"];
  has(errs(withContracts(C), { cls: "STANDARD" }), "no complete line for the entry point(s) POST /orders");
  has(errs(withContracts(C, ["- `POST /orders`: accepts a JSON body; limits 50 items"]), { cls: "STANDARD" }), "no complete line for the entry point(s) POST /orders");
  assert.deepEqual(errs(withContracts(C, [VAL]), { cls: "STANDARD" }), []);
  assert.deepEqual(errs(withContracts(["- `POST /orders` is removed"]), { cls: "STANDARD" }), []);
  assert.deepEqual(errs(withContracts(["- `lookup` returns nil for an empty key"]), { cls: "STANDARD" }), []);
});
test("entry-point name is the first backticked token, else the text before the first colon; --entry-words overrides (A162)", async () => {
  const m = await import(pathToFileURL(script).href);
  assert.deepEqual(m.entryPoints(["- `POST /orders` creates", "- webhook: accepts stripe events"]), ["POST /orders", "webhook"]);
  assert.deepEqual(m.entryPoints(["- `POST /orders` creates"], "nomatch"), []);
  assert.deepEqual(m.validationMissing(["- `POST /orders` creates"], [VAL]), []);
  assert.deepEqual(m.validationMissing(["- `POST /orders` creates"], []), ["POST /orders"]);
  const f = join(base, "EP.md"); writeFileSync(f, withContracts(["- `POST /orders` creates an order"]));
  const run = (...a) => spawnSync(process.execPath, [script, f, join(repo, "TASK.md"), "--class", "STANDARD", "--repo", repo, ...a], { encoding: "utf8" });
  assert.equal(run().status, 1);
  assert.match(run().stdout, /no complete line for the entry point\(s\) POST \/orders/);
  assert.equal(run("--entry-words", "nomatch").status, 0);
});
test("the default entry word list equals the config value (A162)", async () => {
  const cfg = readFileSync(join(here, "../../control-plane/agents/config.yaml"), "utf8").match(/^  entry_words: "(.*)"$/m)[1];
  assert.equal((await import(pathToFileURL(script).href)).ENTRY_WORDS, cfg);
});
// A162: validation.entry_words of the project's .agents/config.yaml is honoured without a flag; --entry-words overrides it.
test("a project-tuned validation.entry_words is read from <repo>/.agents/config.yaml; --entry-words overrides it (A162)", () => {
  const r2 = join(base, "tuned"); mkdirSync(join(r2, ".agents"), { recursive: true });
  writeFileSync(join(r2, ".agents/config.yaml"), 'validation:\n  entry_words: "nightly +runner"\n  entry_input: "accepts?"\n');
  const f = join(base, "TUNED.md"); writeFileSync(f, withContracts(["- `nightly runner` accepts a payload", "- `POST /orders` creates an order"]));
  const run = (dir, ...a) => spawnSync(process.execPath, [script, f, join(repo, "TASK.md"), "--class", "STANDARD", "--repo", dir, ...a], { encoding: "utf8" });
  const t = run(r2);
  assert.equal(t.status, 1);
  assert.match(t.stdout, /no complete line for the entry point\(s\) nightly runner(?!, POST)/); // the tuned word counts, the default POST does not
  assert.doesNotMatch(t.stdout, /POST \/orders/);
  assert.match(run(repo).stdout, /entry point\(s\) POST \/orders/); // without the tuned config the default applies
  assert.doesNotMatch(run(r2, "--entry-words", "nomatch").stdout, /entry point/); // scope errors of the bare tmp repo are unrelated
});
test("entryConfig reads validation.* from the first config and the override wins (A162)", async () => {
  const m = await import(pathToFileURL(script).href);
  const d = join(base, "cfgdir"); mkdirSync(join(d, ".agents"), { recursive: true });
  writeFileSync(join(d, ".agents/config.yaml"), 'validation:\n  entry_words: "jobs?"\n  entry_skip: "frozen"\n');
  const c = m.entryConfig([d]);
  assert.equal(c.words, "jobs?"); assert.equal(c.skip, "frozen"); assert.equal(c.input, m.ENTRY.input);
  assert.equal(m.entryConfig([d], "x+").words, "x+");
  assert.equal(m.entryTier("job accepts a payload", c), "mandatory");
  assert.notEqual(m.entryTier("POST /orders accepts a body", c), "mandatory"); // only a candidate now
});

// A200: plan-lint. The validator tells at plan-writing time what the freeze would ask; the content/code scope bound mirrors agent.sh.
test("A200: a content or document path is not counted against the bound, a file that holds code always is", () => {
  const k = pathKinds(["docs/guide.md", "docs/tool.sh", "src/a.js", "notes.md", "content/page.html"], repo);
  assert.equal(k.get("docs/guide.md"), "content"); assert.equal(k.get("notes.md"), "content");
  assert.equal(k.get("docs/tool.sh"), "code"); assert.equal(k.get("src/a.js"), "code"); assert.equal(k.get("content/page.html"), "code");
  const docs = Array.from({ length: 40 }, (_, i) => [`  - path: docs/p${i}.md`, "    new: true", "    criteria: [AC-1, AC-2, AC-3, AC-4]", `    tdd_exemption: "page ${i} is documentation, verified by the docs link check"`]).flat();
  const w = lint(plan({ scope: [...SCOPE, ...docs] }), TASK, { root: repo, cls: "STANDARD" });
  assert.ok(!w.some((x) => x.includes("exceed the STANDARD limit")), JSON.stringify(w));
  const code = Array.from({ length: 16 }, (_, i) => [`  - path: src/m${i}.js`, "    new: true", "    criteria: [AC-1]"]).flat();
  has(lint(plan({ scope: [...SCOPE, ...code] }), TASK, { root: repo, cls: "STANDARD" }), "exceed the STANDARD limit of 15");
  // A364: test files and fixture files are not counted
  const tf = Array.from({ length: 20 }, (_, i) => [`  - path: tests/t${i}.test.js`, "    new: true", "    criteria: [AC-1]"]).concat(Array.from({ length: 10 }, (_, i) => [`  - path: tests/fixtures/f${i}.json`, "    new: true", "    criteria: [AC-1]"])).flat();
  assert.ok(!lint(plan({ scope: [...SCOPE, ...tf] }), TASK, { root: repo, cls: "STANDARD" }).some((x) => x.includes("exceed the STANDARD limit")));
  // TRIVIAL's bound of 2 counts code only
  const e = validate(plan({ scope: docs.slice(0, 12) }), TASK, { root: repo, cls: "TRIVIAL" });
  assert.ok(!e.some((x) => x.includes("allows at most")), JSON.stringify(e));
});
test("A200: lint warns about a document path without tdd_exemption, a dependency, an unmeasurable criterion and a bare COMPLEX", () => {
  const sc = ["  - path: docs/setup.md", "    new: true", "    criteria: [AC-1, AC-2, AC-3, AC-4]"];
  has(lint(plan({ scope: sc }), TASK, { root: repo, cls: "STANDARD" }), "without a tdd_exemption: docs/setup.md");
  const ok = ["  - path: docs/setup.md", "    new: true", "    criteria: [AC-1, AC-2, AC-3, AC-4]", '    tdd_exemption: "documentation page, verified by the docs link check"'];
  assert.ok(!lint(plan({ scope: ok }), TASK, { root: repo, cls: "STANDARD" }).some((x) => x.includes("tdd_exemption")));
  has(lint(plan({ body: { ...BODY, Dependencies: ["- left-pad 1.3.0"] } }), TASK, { root: repo, cls: "STANDARD" }), "new dependency needs the user's own approval");
  has(lint(plan(), TASK.replace("- AC-4: The receipt", "- AC-4: Make the receipt better and the output cleaner. The receipt"), { root: repo, cls: "STANDARD" }), "cannot be measured as written");
  has(lint(plan(), TASK.replace(/STANDARD \(.*\)/, "COMPLEX"), { root: repo, cls: "COMPLEX" }), "COMPLEX with 5 scope path(s) and no reason");
  assert.ok(!lint(plan(), TASK, { root: repo, cls: "COMPLEX" }).some((x) => x.includes("no reason")), "a written reason is accepted");
  // warnings never change the exit code or the error list
  assert.deepEqual(errs(plan({ scope: sc })).filter((x) => x.includes("tdd")), []);
});
test("A200: the CLI prints warnings as 'warning:' lines and still exits 0", () => {
  const f = join(base, "PLAN-w.md");
  writeFileSync(f, plan({ scope: [...SCOPE, "  - path: docs/setup.md", "    new: true", "    criteria: [AC-1]"] }));
  const r = spawnSync(process.execPath, [script, f, join(repo, "TASK.md"), "--class", "STANDARD", "--repo", repo], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /^warning: scope: document or content path\(s\) without a tdd_exemption: docs\/setup\.md/m);
  assert.match(r.stdout, /valid\s*$/);
});

// A202 (items 14, 15): the kind column is a claim the script does not trust; COMPLEX and CRITICAL plans carry a rollback note in Risk.
test("A202: a scope kind must be one of code|test|content|doc, and a mislabelled code file is told and still counted as code", () => {
  const sc = (kind) => SCOPE.map((l) => l === "  - path: src/receipt.js" ? [l, `    kind: ${kind}`] : [l]).flat();
  assert.ok(SCOPE_KEYS.includes("kind"));
  assert.deepEqual(errs(plan({ scope: sc("code") })), []);
  has(errs(plan({ scope: sc("banana") })), "kind must be one of code|test|content|doc");
  const w = lint(plan({ scope: sc("content") }), TASK, { root: repo, cls: "STANDARD" });
  has(w, "src/receipt.js (claimed content, derived code)");
  assert.ok(!lint(plan({ scope: sc("code") }), TASK, { root: repo, cls: "STANDARD" }).some((x) => x.includes("kind differs")));
  // the bound is derived: forty code files labelled content are forty code paths
  const many = Array.from({ length: 18 }, (_, i) => ["  - path: src/gen" + i + ".js", "    new: true", "    kind: content", "    criteria: [AC-1]"]).flat();
  has(lint(plan({ scope: [...SCOPE, ...many] }), TASK, { root: repo, cls: "STANDARD" }), "exceed the STANDARD limit of 15");
  assert.equal(SCHEMA.properties.scope.items.properties.kind.enum.length, 4);
});
test("A202: a COMPLEX or CRITICAL plan without a rollback note in Risk is warned, TRIVIAL and STANDARD are not asked", () => {
  const body = { Architecture: ["- one module"], ...BODY };
  for (const cls of ["COMPLEX", "CRITICAL"]) has(lint(plan({ body }), TASK, { root: repo, cls }), "needs a rollback note");
  for (const cls of ["TRIVIAL", "STANDARD"]) assert.ok(!lint(plan({ body }), TASK, { root: repo, cls }).some((x) => x.includes("rollback")));
  const withNote = { ...body, Risk: ["contract_change: no", "rollback: ship behind the shipping flag; first step if production breaks: switch the flag off"] };
  assert.ok(!lint(plan({ body: withNote }), TASK, { root: repo, cls: "COMPLEX" }).some((x) => x.includes("rollback")));
});

// A visual acceptance criterion is proven by a browser measurement, not by a unit test that counts characters.
test("skill text: visual criteria are proven by browser measurement (visual-proof)", () => {
  const skill = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../skills/plan-contract/SKILL.md"), "utf8");
  assert.match(skill, /\*\*Visual criteria\.\*\* A criterion about layout, overflow[^`]*is proven by a browser measurement \(the `visual-proof` skill/);
  assert.match(skill, /never by a unit test that counts characters/);
});

// Issue 265, AC-8 (A273): the plan states the test kinds and budgets. The numbers are defaults of a later package; here the fields exist and are validated.
const KINDED = {
  ...BODY,
  Tests: ["- AC-1: `test/shipping.test.js` \"free at the threshold\" (test_kind: unit)", "- AC-4: `test/receipt.test.js` \"free shipping line\" (test_kind: integration)"],
  "Test budgets": ["- unit: test 200 ms; suite 5000 ms", "- integration: default"],
};
test("AC-8: a plan with test kinds and a matching budgets section is accepted", () => assert.deepEqual(errs(plan({ body: KINDED })), []));
test("AC-8: a test_kind outside unit|integration|e2e is an error", () => {
  const body = { ...KINDED, Tests: KINDED.Tests.map((l) => l.replace("test_kind: unit", "test_kind: smoke")) };
  has(errs(plan({ body })), "test_kind must be one of unit|integration|e2e");
});
test("AC-8: test kinds without a budgets section, or a used kind without a budget line, are errors", () => {
  has(errs(plan({ body: Object.fromEntries(Object.entries(KINDED).filter(([n]) => n !== "Test budgets")) })), 'section "## Test budgets" is required');
  has(errs(plan({ body: { ...KINDED, "Test budgets": ["- unit: default"] } })), "no budget line for the test kind integration");
});
test("AC-8: a malformed budget line is an error: unknown kind, words for numbers, a test budget above its suite budget", () => {
  const e = (line) => errs(plan({ body: { ...KINDED, "Test budgets": [line, "- integration: default"] } }));
  has(e("- smoke: default"), "unknown test kind smoke");
  has(e("- unit: test fast; suite slow"), "budget line");
  has(e("- unit: test 6000 ms; suite 5000 ms"), "above its suite budget");
  has(e("- unit: test 0 ms; suite 5000 ms"), "budget line");
});
test("AC-8: a Tests line without test_kind is warned, never an error, and a plan with no kinds at all is still valid (older plans)", () => {
  const w = lint(plan(), TASK, { root: repo, cls: "STANDARD" });
  has(w, "no test_kind");
  assert.deepEqual(errs(plan()), []);
  assert.ok(!lint(plan({ body: KINDED }), TASK, { root: repo, cls: "STANDARD" }).some((x) => x.includes("test_kind")));
});
test("A343: a Tests bullet with a test_kind but no quoted name before the dash is an error that shows the required form; the named form is accepted", () => {
  const bad = { ...KINDED, Tests: ["- AC-1: `test/shipping.test.js` asserts `ship(\"5000\")` equals `\"0\"` (test_kind: unit)", KINDED.Tests[1]] };
  const e = errs(plan({ body: bad }));
  has(e, "AC-1 declares a test_kind but names no test");
  has(e, '"<test name>" — <what it asserts> (test_kind: unit)');
  // the quotes of a code span before the dash are code, not a name
  has(errs(plan({ body: { ...KINDED, Tests: ["- AC-1: `test/shipping.test.js` `ship(\"5\")` — returns 0 (test_kind: unit)", KINDED.Tests[1]] } })), "names no test");
  // a quote only after the dash is description, not a name
  has(errs(plan({ body: { ...KINDED, Tests: ["- AC-1: `test/shipping.test.js` — returns \"zero\" (test_kind: unit)", KINDED.Tests[1]] } })), "names no test");
  // a name, then code spans with quotes in the description: accepted
  const ok = { ...KINDED, Tests: ["- AC-1: `test/shipping.test.js` \"free at the threshold\" — `ship(\"5000\")` equals `\"0\"` (test_kind: unit)", KINDED.Tests[1]] };
  assert.deepEqual(errs(plan({ body: ok })), []);
});
test("A343: the validator reads the same bullets as the parser: a star bullet, backticks inside a quoted name, a bullet written without the space", () => {
  const T = (l) => ({ ...KINDED, Tests: [l, KINDED.Tests[1]] });
  has(errs(plan({ body: T("* AC-1: `test/shipping.test.js` asserts `test(\"zero at threshold\")` (test_kind: unit)") })), "names no test");
  assert.deepEqual(errs(plan({ body: T("* AC-1: `test/shipping.test.js` \"zero at threshold\" — x (test_kind: unit)") })), []);
  assert.deepEqual(errs(plan({ body: T("- AC-1: `test/shipping.test.js` \"`--json` prints json\" — x (test_kind: unit)") })), []);
  assert.deepEqual(errs(plan({ body: T("- AC-1: `test/shipping.test.js` \"has `code` in\" — x (test_kind: unit)") })), []);
  has(errs(plan({ body: T("-AC-1: `test/shipping.test.js` \"a\" — x (test_kind: unit)") })), "not a plan test bullet");
  has(errs(plan({ body: T("1. AC-1: `test/shipping.test.js` \"a\" — x (test_kind: unit)") })), "not a plan test bullet");
});
test("A343 round 2: every Tests line that declares a test_kind must be a bullet the control plane reads, byte for byte (markers, bold, checkbox, AC-1.1, Unicode whitespace)", async () => {
  const T = (l) => ({ ...KINDED, Tests: [l, KINDED.Tests[1]] });
  const tail = ' `test/shipping.test.js` "zero at threshold" — x (test_kind: unit)';
  const bad = ["- **AC-1**:", "- [ ] AC-1:", "+ AC-1:", "- AC-1.1:", "-\u00a0AC-1:", "\u00a0- AC-1:", "\u3000- AC-1:", "\ufeff- AC-1:", "1) AC-1:"];
  for (const head of bad) { try { has(errs(plan({ body: T(head + tail) })), "not a plan test bullet the control plane reads"); } catch (e) { throw new Error(JSON.stringify(head) + " " + JSON.stringify(errs(plan({ body: T(head + tail) })))); } }
  // the same bytes through the control plane's parser: it reads none of these lines either (no name, so nothing would be measured)
  const { planKinds, DEFAULTS } = await import("../../control-plane/agents/scripts/core/testmeasure.mjs");
  for (const head of bad) assert.deepEqual(planKinds(Buffer.from(`## Tests\n${head}${tail}\n`, "utf8").toString("latin1")).names, [], head);
  assert.deepEqual(errs(plan({ body: T("- AC-1:" + tail) })), []);
  assert.deepEqual(planKinds("## Tests\n- AC-1:" + tail + "\n").names.map((x) => x.name), ["zero at threshold"]);
});
test("A343 round 2: an unmatched backtick is plain text, a double-backtick span is code", async () => {
  const { hasTestName } = await import("../../skills/plan-contract/scripts/validate-plan.mjs");
  assert.equal(hasTestName('- AC-1: `test/shipping.test.js "zero at threshold" — x (test_kind: unit)'), true);
  assert.equal(hasTestName('- AC-1: `t` ``ship("5000")`` — x (test_kind: unit)'), false);
  assert.equal(hasTestName('- AC-1: `t` ""edge"" — x (test_kind: unit)'), true);
});
test("AC-8: the template and the sections reference describe the kinds and the budgets section", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "../../skills/plan-contract");
  for (const f of ["assets/PLAN.template.md", "references/SECTIONS.md"]) {
    const t = readFileSync(join(dir, f), "utf8");
    assert.match(t, /test_kind/, f);
    assert.match(t, /## Test budgets|`## Test budgets`/, f);
  }
  assert.match(readFileSync(join(dir, "SKILL.md"), "utf8"), /test_kind/);
});
test("AC-8: a Test budgets line over 4096 characters is refused, and a long malformed line is judged without delay", () => {
  const long = `- unit: ${"x ".repeat(3000)}`;
  has(errs(plan({ body: { ...KINDED, "Test budgets": [long, "- integration: default"] } })), "longer than 4096");
  const near = `- unit: ${" ".repeat(3000)}!`;
  has(errs(plan({ body: { ...KINDED, "Test budgets": [near, "- integration: default"] } })), "budget line");
});
test("Sibling tests (A362): an existing test file or none is valid; a missing file, a glob and a prose line are errors", () => {
  const withSib = (l) => plan({ body: { ...BODY, "Sibling tests": l } });
  assert.deepEqual(errs(withSib(["- `test/receipt.test.js`: asserts the old receipt line"])), []);
  assert.deepEqual(errs(withSib(["none"])), []);
  has(errs(withSib(["- `test/gone.test.js`: asserts the old output"])), "test/gone.test.js does not exist");
  has(errs(withSib(["- `test/*.test.js`: all of them"])), "no glob");
  has(errs(withSib(["- the receipt tests"])), 'expected "- `<existing test file>`');
});


test("container libraries in listed test files suggest a parseable integration budget", async () => {
  const { planKinds, DEFAULTS } = await import("../../control-plane/agents/scripts/core/testmeasure.mjs");
  const warnings = (file, source, kind = "integration", budget = "default", config, listed = `test/${file}`) => {
    writeFileSync(join(repo, "test", file), source);
    const text = plan({ body: { ...BODY,
      Tests: [`- AC-1: \`${listed}\` "shipping works" — checks shipping alongside \`test/receipt.test.js\` (test_kind: ${kind})`],
      "Test budgets": [`- ${kind}: ${budget}`],
    } });
    const filePath = join(base, "PLAN-container.md");
    writeFileSync(filePath, text);
    const args = [script, filePath, join(repo, "TASK.md"), "--repo", repo];
    if (config) args.push("--config", config);
    const result = spawnSync(process.execPath, args, { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout.split(/\r?\n/).filter((line) => line.includes("Container startup"));
  };
  const [suggestion] = warnings("container.test.js", 'import { GenericContainer } from "testcontainers";');
  assert.match(suggestion, new RegExp(`container\\.test\\.js.*${DEFAULTS.integration.test_ms} ms`));
  assert.match(suggestion, /approved through plan approval in supervised mode/);
  const bullet = suggestion.slice(suggestion.indexOf("- integration:"));
  assert.deepEqual(planKinds(`## Test budgets\n${bullet}\n`).budgets.get("integration"), { test: 60000, suite: DEFAULTS.integration.suite_ms });
  assert.deepEqual(warnings("plain.test.js", "test('shipping works', () => {});", "unit"), []);
  assert.deepEqual(warnings("shipping_test.swift", 'let library = "testcontainers"'), []);
  assert.deepEqual(warnings("container.test.js", 'import { GenericContainer } from "testcontainers";', "integration", "test 60000 ms; suite 120000 ms"), []);
  const config = join(base, "container-config.yaml");
  const container = 'import { GenericContainer } from "testcontainers";';
  const backslash = warnings("container.test.js", container, "integration", "default", undefined, "test\\container.test.js");
  assert.equal(backslash[0], suggestion.replace("test/container.test.js", "test\\container.test.js"));
  if (process.platform === "win32") {
    const mixedCase = warnings("container.test.js", container, "integration", "default", undefined, "TEST/container.test.js");
    assert.equal(mixedCase[0], suggestion.replace("test/container.test.js", "TEST/container.test.js"));
  }
  const drive = process.platform === "win32" ? repo.slice(0, 2) : "C:";
  if (process.platform !== "win32") {
    mkdirSync(join(repo, "C:test"));
    writeFileSync(join(repo, "C:test", "container.test.js"), container);
  }
  assert.deepEqual(warnings("container.test.js", container, "integration", "default", undefined, drive + "test/container.test.js"), []);
  writeFileSync(config, "test_budgets:\r\n  integration:\r\n    test_ms: 40000 # startup\r\n    suite_ms: 180000\r\n  e2e:\r\n    test_ms: 70000\r\n");
  const [configured] = warnings("container.test.js", container, "integration", "default", config);
  assert.match(configured, /40000 ms.*- integration: test 60000 ms; suite 180000 ms$/);
  writeFileSync(config, "test_budgets:\n  integration:\n    test_ms: 60000\n");
  assert.deepEqual(warnings("container.test.js", container, "integration", "default", config), []);
  assert.match(warnings("container.test.js", container, "integration", "test 40000 ms; suite 80000 ms", config)[0], /40000 ms.*suite 80000 ms$/);
  writeFileSync(config, "test_budgets:\n  integration:\n    test_ms: invalid\n");
  assert.equal(warnings("container.test.js", container, "integration", "default", config)[0], suggestion);
});

test("AC coverage diagnostics survive a missing optional ecosystem module", () => {
  const isolated = join(base, "validate-plan.mjs");
  writeFileSync(isolated, readFileSync(script));
  for (const helper of ["plan-lint-rules.mjs", "scope-classifier.mjs"]) {
    writeFileSync(join(base, helper), readFileSync(join(skill, "scripts", helper)));
  }
  const bad = join(base, "PLAN-missing-ecosystem.md");
  const text = readFileSync(join(fixture, "bad/PLAN.md"), "utf8");
  writeFileSync(bad, text.replace("## Tests", '## Tests\n\n- AC-1: `test/receipt.test.js` "checks receipt"'));
  const result = spawnSync(process.execPath, [isolated, bad, join(repo, "TASK.md"), "--repo", repo], { encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^AC-4: maps to no scope path and no explicit test$/m);
  assert.doesNotMatch(result.stdout, /Container startup/);
});

test("Risk accepts rollback and flag notes but rejects a loose note", () => {
  const risk = ["- concurrency: no because execution is serial", "- rollback: revert the change", "  then rerun the tests"];
  assert.deepEqual(errs(plan({ body: { ...BODY, Risk: risk } })), []);
  const file = join(base, "PLAN-risk.md");
  writeFileSync(file, plan({ body: { ...BODY, Risk: [...risk, "loose note"] } }).replaceAll("\n", "\r\n"));
  const result = spawnSync(process.execPath, [script, file, join(repo, "TASK.md"), "--repo", repo], { encoding: "utf8" });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /PLAN\.md '## Risk' holds only flag lines.*not one: loose note/);
});

test("TypeScript declarations do not require Data, while schema.ts does", () => {
  for (const [path, required] of [["src/schema.d.ts", false], ["src/schema.d.mts", false], ["src/schema.d.cts", false], ["src/schema.ts", true]]) {
    const scope = [...SCOPE, `  - path: ${path}`, "    new: true", "    criteria: [AC-1]"];
    assert.equal(errs(plan({ scope })).some((e) => e.includes('## Data')), required);
  }
});

test("scope warning counts a font and fixture script, excluding test, fixture data and generated source", () => {
  const paths = ["assets/font.woff2", "tests/cart.test.js", "fixtures/cart.json", "fixtures/setup.js", "Migrations/CartModelSnapshot.cs", "Migrations/Cart.Designer.cs"];
  const scope = paths.flatMap((path) => [`  - path: ${path}`, "    new: true", "    criteria: [AC-1]"]);
  const many = Array.from({ length: 14 }, (_, i) => [`  - path: src/file-${i}.js`, "    new: true", "    criteria: [AC-1]"]).flat();
  has(lint(plan({ scope: [...scope, ...many] }), TASK, { root: repo, cls: "COMPLEX" }), "scope: 16 code paths");
});

test("standalone scope warning falls back when the classifier or ecosystem data is missing", async () => {
  const standalone = join(base, "standalone");
  mkdirSync(standalone);
  const scope = Array.from({ length: 16 }, (_, i) => [
    `  - path: src/fallback-${i}.js`, "    new: true", "    criteria: [AC-1]",
  ]).flat();
  for (const [file, dependencies] of [
    ["without-classifier.mjs", []],
    ["without-data.mjs", ["scope-classifier.mjs", "ecosystems.mjs"]],
  ]) {
    const entry = join(standalone, file);
    copyFileSync(script, entry);
    for (const name of ["plan-lint-rules.mjs", ...dependencies]) {
      copyFileSync(join(skill, "scripts", name), join(standalone, name));
    }
    const isolated = await import(pathToFileURL(entry).href);
    has(isolated.lint(plan({ scope }), TASK, { root: repo, cls: "STANDARD" }),
      'scope: 16 code paths (0 content or document paths are not counted) exceed the STANDARD limit of 15 (this validator cannot read the ecosystem data and counts a generated file, which the freeze does not, A455)');
  }
});

test("plan validation names duration options for matching commands", () => {
  const path = join(base, "duration-plan.md");
  const task = join(base, "duration-task.md");
  writeFileSync(task, TASK);
  for (const [command, warns] of [
    ["dotnet test", true],
    ["dotnet test --output Detailed", false],
    ['dotnet test --logger "console;verbosity=normal"', false],
    ['dotnet test -l:"console;verbosity=D"', false],
    ["dotnet test --verbosity:n", false],
    ["dotnet test -v 'normal'", false],
    ['dotnet test -v:"d"', false],
    ["dotnet test --verbosity detailed", false],
    ["dotnet test -v=diag", false],
    ['dotnet test --output:"dEtAiLeD"', false],
    ['dotnet test "--output" "DeTaIlEd"', false],
    ['dotnet test "--output=DETAILED"', false],
    ['dotnet test "-l:console;verbosity=Normal"', false],
    ["dotnet test -v quiet", true],
    ["go test ./...", true],
    ["go test -v ./...", false],
    ["pytest -vv", true],
    ["pytest --durations=0", true],
    ["pytest -vv --durations=0", false],
    ["pytest -xvs --durations=0", false],
    ["pytest -svv --durations=0", false],
    ["pytest -xs --durations=0", true],
    ["pytest -kvalue --durations=0", true],
    ["python -m unittest --durations 0", true],
    ["python -m unittest -v", true],
    ["python -m unittest -v --durations 0", false],
    ["ruby -rminitest/autorun test/example_test.rb", true],
    ["ruby -rminitest/autorun test/example_test.rb -v", false],
    ["ruby -Itest test/example_test.rb", false],
    ["mvn test", false],
    ["cargo test", false],
    ["unrelated test", false],
  ]) {
    writeFileSync(path, plan({ body: { ...BODY, "Verification commands": [`- \`${command}\``] } }));
    const result = spawnSync(process.execPath, [script, path, task, "--repo", repo], { encoding: "utf8" });
    assert.equal(result.stdout.includes("needs per-test durations"), warns, result.stdout);
    if (warns && command.startsWith("dotnet")) assert.match(result.stdout, /--output Detailed/);
  }
});

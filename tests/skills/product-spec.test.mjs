import { tempDir } from '../lib/tempdir.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, cpSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SKILL = fileURLToPath(new URL("../../skills/product-spec/", import.meta.url));
const FIX = fileURLToPath(new URL("../../fixtures/product-spec/orders-export/", import.meta.url));
const { validateClaims } = await import(join(SKILL, "scripts/validate-product-claims.mjs"));
const { checkPrd, readiness } = await import(join(SKILL, "scripts/check-prd.mjs"));
const { coverage } = await import(join(SKILL, "scripts/check-coverage.mjs"));
const { trace } = await import(join(SKILL, "scripts/trace.mjs"));
const PRD = readFileSync(join(FIX, "PRD.md"), "utf8");

// a project root with docs/product/orders-export/{PRD,REVIEW}.md and one task covering FR-1 and NFR-1
function project({ prd = PRD } = {}) {
  const root = tempDir("product-spec-");
  const dir = join(root, "docs/product/orders-export");
  mkdirSync(dir, { recursive: true });
  cpSync(join(FIX, "REVIEW.md"), join(dir, "REVIEW.md"));
  writeFileSync(join(dir, "PRD.md"), prd);
  mkdirSync(join(root, ".agents/tasks/todo"), { recursive: true });
  writeFileSync(join(root, ".agents/tasks/todo/TASK-1.md"), [
    "# Task: TASK-1 - Export CSV", "", "---", "prd: orders-export", "", "---", "", "## Acceptance criteria", "",
    "- AC-1: Clicking Export CSV downloads one row per order of the month.", "  Covers: FR-1, NFR-1", "",
  ].join("\n"));
  return { root, prd: join(dir, "PRD.md") };
}

test("the fixture PRD is clean, its claims valid, and it is ready to split", () => {
  const r = checkPrd(PRD);
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.prd.requirements, ["FR-1", "FR-2", "NFR-1"]);
  assert.equal(validateClaims(PRD, { sections: ["Problem", "Assumptions"] }).unmarked.length, 0);
  const { root, prd } = project();
  assert.equal(readiness(prd).ready, true);
  rmSync(root, { recursive: true, force: true });
});

test("a fact without a source is rejected; an unmarked claim is only reported", () => {
  for (const m of ["[fact]", "[fact: web https://example.org/a]", "[fact: interview \"no id\"]", "[fact: data `q.sql`]"]) {
    const r = validateClaims(`## Problem\n\nExports are slow. ${m}\n`);
    assert.equal(r.valid, false, m);
  }
  assert.match(validateClaims("## Assumptions\n\n- A-1: x [assumption: cost]\n").errors[0].message, /risk type/);
  const u = validateClaims("## Problem\n\nExports are slow.\n");
  assert.equal(u.valid, true);
  assert.equal(u.unmarked.length, 1);
});

test("an acceptance criterion with an unmeasurable word is caught (English, Turkish, config)", () => {
  const rules = (t, o) => checkPrd(t, o).findings.filter((f) => f.rule === "vague-word").map((f) => f.message).join("\n");
  assert.match(rules(PRD.replace("downloads a file with", "quickly downloads a file with")), /AC-1 .*"quickly"/);
  assert.match(rules(PRD.replace("downloads a file that", "hızlı bir şekilde downloads a file that")), /AC-2 .*"hızlı"/);
  assert.equal(rules(PRD.replace("downloads a file with", "snappily downloads a file with")), "");
  assert.match(rules(PRD.replace("downloads a file with", "snappily downloads a file with"), { vagueWords: ["snappily"] }), /snappily/);
  const { root, prd } = project({ prd: PRD.replace("downloads a file with", "snappily downloads a file with") });
  writeFileSync(join(root, ".agents/config.yaml"), "product:\n  dir: docs/product\n  vague_words: snappily, anında\n");
  const cli = spawnSync("node", [join(SKILL, "scripts/check-prd.mjs"), "orders-export", "--root", root, "--json"], { encoding: "utf8" });
  assert.equal(cli.status, 1);
  assert.equal(JSON.parse(cli.stdout).findings[0].rule, "vague-word");
  rmSync(root, { recursive: true, force: true });
});

test("empty non-goals, a metric without its method and a requirement without an id are findings", () => {
  const bad = PRD.replace("- Scheduled or emailed exports.\n- File formats other than CSV.\n", "- none\n")
    .replace("; source: product analytics", "").replace("- FR-2: The file", "- The file");
  const rules = checkPrd(bad).findings.map((f) => f.rule);
  for (const r of ["empty-non-goals", "metric-method", "requirement-id"]) assert.ok(rules.includes(r), `${r} in ${rules}`);
});

test("a PRD with a blocking open question is not splittable; do-not-ship blocks too", () => {
  const { root, prd } = project({ prd: PRD.replace("### Blocking\n\n- none", "### Blocking\n\n- Q-2: Which months may finance export?") });
  const r = readiness(prd);
  assert.equal(r.ready, false);
  assert.match(r.reasons.join("\n"), /blocking open question .*Q-2/);
  const cli = spawnSync("node", [join(SKILL, "scripts/check-prd.mjs"), "--ready", "orders-export", "--root", root], { encoding: "utf8" });
  assert.equal(cli.status, 1);
  writeFileSync(prd, PRD);
  writeFileSync(join(root, "docs/product/orders-export/REVIEW.md"), "verdict: do-not-ship\n");
  assert.match(readiness(prd).reasons.join("\n"), /do-not-ship/);
  rmSync(root, { recursive: true, force: true });
});

test("an uncovered FR is caught by the coverage check; a deferred one with a reason is not", () => {
  const { root, prd } = project();
  const r = coverage(prd, [join(root, ".agents/tasks")]);
  assert.equal(r.complete, false);
  assert.deepEqual(r.gaps, ["FR-2"]);
  writeFileSync(prd, `${PRD}\n## Deferred\n\n- FR-2: column set waits for Q-1\n`);
  assert.equal(coverage(prd, [join(root, ".agents/tasks")]).complete, true);
  rmSync(root, { recursive: true, force: true });
});

test("trace shows a broken link and the full chain from records on disk, writing nothing", () => {
  const { root } = project();
  const files = () => spawnSync("find", [root, "-type", "f"], { encoding: "utf8" }).stdout.split("\n").sort().join("\n");
  const before = files();
  const broken = trace("FR-1", { root });
  assert.equal(broken.complete, false);
  assert.match(broken.missing.join("\n"), /TASK-1 AC-1: no test linked/);
  assert.match(broken.missing.join("\n"), /TASK-1: no PR recorded/);
  assert.match(trace("FR-2", { root }).missing.join("\n"), /FR-2 .*no task linked/);
  const run = join(root, ".agents/runs/TASK-1");
  mkdirSync(join(run, "worker-evidence"), { recursive: true });
  writeFileSync(join(run, "PLAN.md"), "## Tests\n\n- AC-1: `test/export.test.mjs` \"exports the month\"\n");
  writeFileSync(join(run, "worker-evidence/GREEN-1.yaml"), 'task_id: "TASK-1"\nphase: "GREEN"\nresult: "pass"\ncommand: node --test test/export.test.mjs\ntarget: src/export.mjs,test/export.test.mjs\ntimestamp: "2026-10-21T10:00:00Z"\n');
  mkdirSync(join(root, ".agents/local/deliver/TASK-1"), { recursive: true });
  writeFileSync(join(root, ".agents/local/deliver/TASK-1/PR"), "42\n");
  const full = trace("TASK-1", { root });
  assert.deepEqual(full.missing, [], full.missing.join("\n"));
  assert.equal(full.task.criteria[0].tests[0].evidence[0].phase, "GREEN");
  assert.equal(full.task.pr.pr, "42");
  const withRecords = files();
  const cli = spawnSync("node", [join(SKILL, "scripts/trace.mjs"), "FR-1", "--root", root], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /test: test\/export.test.mjs/);
  assert.equal(files(), withRecords);
  assert.notEqual(before, withRecords);
  assert.equal(readdirSync(join(root, ".agents/local")).join(), "deliver");
  rmSync(root, { recursive: true, force: true });
});

test("unknowns: TBD in capitals or a whole-value unknown is flagged, the word inside a sentence is not", () => {
  const rules = (t) => checkPrd(t).findings.filter((f) => f.rule === "unknown-as-fact").length;
  assert.equal(rules(PRD.replace("- FR-2: The file", "- FR-3: Orders with an unknown currency are skipped.\n- FR-2: The file")), 0);
  assert.equal(rules(PRD.replace("- FR-2: The file", "- FR-3: unknown\n- FR-2: The file")), 1);
  assert.equal(rules(PRD.replace("- FR-2: The file", "- FR-3: Columns TBD\n- FR-2: The file")), 1);
  assert.equal(rules(PRD.replace("- FR-2: The file", "- FR-3: a tbd-free note\n- FR-2: The file")), 0);
});

test("requirements are checked for unmeasurable words; a real HTML tag is no placeholder", () => {
  const f = checkPrd(PRD.replace("completes within 5 seconds on the production server", "is fast and easy")).findings;
  assert.ok(f.some((x) => x.rule === "vague-word" && /NFR-1/.test(x.message)), JSON.stringify(f));
  assert.equal(checkPrd(PRD.replace("## Goals\n", "## Goals\n\n<table><tr><td>x</td></tr></table>\n")).findings.filter((x) => x.rule === "placeholder").length, 0);
  assert.equal(checkPrd(PRD.replace("## Goals\n", "## Goals\n\n<the goal>\n")).findings.filter((x) => x.rule === "placeholder").length, 1);
});

test("trace of a delivered task reads the done/ file, the delivery commit and the merge commit, with no false missing link", () => {
  const { root } = project();
  const g = (...a) => { const r = spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  g("init", "-q", "-b", "main"); g("add", "-A"); g("commit", "-q", "-m", "init");
  g("checkout", "-q", "-b", "proofline/TASK-1-export");
  mkdirSync(join(root, "test")); writeFileSync(join(root, "test/export.test.mjs"), "// test\n");
  mkdirSync(join(root, ".agents/tasks/done"));
  const task = readFileSync(join(root, ".agents/tasks/todo/TASK-1.md"), "utf8");
  rmSync(join(root, ".agents/tasks/todo/TASK-1.md"));
  writeFileSync(join(root, ".agents/tasks/done/TASK-1.md"), `${task}\n## Completion Report\n\n<!-- COMPLETION-REPORT:BEGIN:TASK-1 -->\n# Completion Report: TASK-1\n\n## TDD Evidence\n\n- test/export.test.mjs: RED fail, GREEN pass\n<!-- COMPLETION-REPORT:END:TASK-1 -->\n`);
  g("add", "-A"); g("commit", "-q", "-m", "feat: export CSV (TASK-1)");
  g("checkout", "-q", "main"); g("merge", "-q", "--no-ff", "-m", "Merge pull request #7 from o/proofline/TASK-1-export", "proofline/TASK-1-export");
  const before = g("status", "--porcelain");
  const r = trace("FR-1", { root });
  assert.deepEqual(r.missing, []);
  const c = r.chains[0].tasks[0];
  assert.equal(c.criteria[0].tests[0].file, "test/export.test.mjs");
  assert.equal(c.criteria[0].tests[0].evidence[0].phase, "RED");
  assert.equal(c.pr.pr, "7");
  assert.equal(g("status", "--porcelain"), before);
  rmSync(root, { recursive: true, force: true });
});

// a project with a discovery folder: claim C-1 (a valid fact) and C-2 (an assumption) under docs/product/orders-export
function evidenceProject() {
  const { root, prd } = project();
  const dir = join(root, "docs/product/orders-export");
  writeFileSync(join(dir, "RESEARCH.md"), [
    "# Research", "",
    '- C-1 Finance copies 400 rows a month. [fact: interview INT-1 "I copy around 400 rows every month"]',
    "- C-2 Finance accepts CSV. [assumption: usability]", "",
  ].join("\n"));
  return { root, prd, dir };
}

test("a ref fact resolves to a valid fact claim; a missing id or an assumption is an error", () => {
  const { root, dir } = evidenceProject();
  const doc = (id) => `## Problem\n\nWho: finance. [fact: ref orders-export#${id}]\n`;
  assert.equal(validateClaims(doc("C-1"), { root }).valid, true);
  assert.match(validateClaims(doc("C-9"), { root }).errors[0].message, /not found/);
  assert.match(validateClaims(doc("C-2"), { root }).errors[0].message, /an assumption, not a fact/);
  assert.equal(validateClaims("## Problem\n\nx [fact: ref bad slug]\n", { root }).valid, false);
  const f = join(dir, "doc.md");
  writeFileSync(f, doc("C-9"));
  const cli = spawnSync("node", [join(SKILL, "scripts/validate-product-claims.mjs"), f, "--root", root], { encoding: "utf8" });
  assert.equal(cli.status, 1, cli.stderr);
  rmSync(root, { recursive: true, force: true });
});

test("a PRD is not split under decision: stop; no DECISION.md leaves readiness unchanged", () => {
  const { root, prd } = project();
  const dir = join(root, "docs/product/orders-export");
  assert.equal(readiness(prd).ready, true);
  writeFileSync(join(dir, "DECISION.md"), "decision: build\n\n## Decision\n\nStop, the probe was refuted.\n\ndecision: stop\n");
  const r = readiness(prd);
  assert.equal(r.ready, false);
  assert.match(r.reasons.join("\n"), /decision: stop \(Stop, the probe was refuted\.\)/);
  writeFileSync(join(dir, "DECISION.md"), "decision: stop\n\ndecision: build\n");
  assert.equal(readiness(prd).ready, true);
  rmSync(root, { recursive: true, force: true });
});

test("trace follows a ref from the requirement to claim, assumption, probe, decision and outcome, naming each missing link", () => {
  const { root, dir } = evidenceProject();
  const prdFile = join(dir, "PRD.md");
  writeFileSync(prdFile, readFileSync(prdFile, "utf8").replace(/^(- FR-1: .*)$/m, "$1 [fact: ref orders-export#C-1]"));
  const missing = () => trace("FR-1", { root }).missing.filter((m) => /orders-export#C-1/.test(m)).join("\n");
  assert.match(missing(), /no assumption/);
  writeFileSync(join(dir, "ASSUMPTIONS.md"), "- AS-1 Finance wants CSV because of C-1. [assumption: value] importance: high; evidence: low\n");
  assert.match(missing(), /no probe/);
  writeFileSync(join(dir, "PROBES.md"), "- PB-1 Offer CSV to finance, tests AS-1.\n");
  assert.match(missing(), /no decision \(.*DECISION\.md is missing\)/);
  writeFileSync(join(dir, "DECISION.md"), "decision: build\n\n## Context\n\nPB-1 confirmed.\n");
  assert.match(missing(), /no outcome/);
  writeFileSync(join(dir, "OUTCOME.md"), "- OC-1 FR-1 reached the baseline, follows PB-1.\n");
  assert.equal(missing(), "");
  const chain = trace("FR-1", { root }).chains[0].evidence[0];
  assert.deepEqual([chain.assumptions[0].id, chain.probes[0].id, chain.decision.decision, chain.outcomes[0].id], ["AS-1", "PB-1", "build", "OC-1"]);
  rmSync(root, { recursive: true, force: true });
});

test("product.stale_days defaults to 90 and ignores a non-positive value", async () => {
  const { staleDays } = await import(join(SKILL, "scripts/check-prd.mjs"));
  const { root } = project();
  assert.equal(staleDays(root), 90);
  mkdirSync(join(root, ".agents"), { recursive: true });
  writeFileSync(join(root, ".agents/config.yaml"), "product:\n  stale_days: 30\n");
  assert.equal(staleDays(root), 30);
  writeFileSync(join(root, ".agents/config.yaml"), "product:\n  stale_days: 0\n");
  assert.equal(staleDays(root), 90);
  rmSync(root, { recursive: true, force: true });
});

test("ids: Covers matches FR-n/NFR-n in any case and with leading zeros", () => {
  const { root, prd } = project();
  const f = join(root, ".agents/tasks/todo/TASK-1.md");
  writeFileSync(f, readFileSync(f, "utf8").replace("Covers: FR-1, NFR-1", "Covers: fr-01, nfr-1, FR-2"));
  const r = coverage(prd, [join(root, ".agents/tasks")]);
  assert.deepEqual([r.gaps, r.unknown], [[], []]);
  rmSync(root, { recursive: true, force: true });
});

// ---- proposals, completeness, review minimum ----

const { checkReview } = await import(join(SKILL, "scripts/check-review.mjs"));
const REVIEW = readFileSync(join(FIX, "REVIEW.md"), "utf8");

test("marker grammar: an agent proposal needs the user's answer; an estimate needs a basis; a pending proposal is an error", () => {
  const ok = (m) => validateClaims(`## Assumptions\n\n- A-1: x ${m}\n`).errors.map((e) => e.message);
  assert.deepEqual(ok("[assumption: value source agent accepted by user]"), []);
  assert.deepEqual(ok("[assumption: value source agent changed by user]"), []);
  assert.deepEqual(ok('[assumption: value estimate "from the three tickets of C-4"]'), []);
  assert.match(ok("[assumption: value source agent]")[0], /accepted by user/);
  assert.match(ok('[assumption: value estimate "guess"]')[0], /basis/);
  assert.match(ok('[assumption: value estimate "we just feel it is right"]')[0], /real basis/);
  assert.deepEqual(ok('[assumption: value estimate "three interview notes in INT-2"]'), []);
  assert.match(ok("[proposal: risk]")[0], /pending proposal/);
  assert.match(ok("[proposal: dessert]")[0], /type/);
  assert.equal(validateClaims("## Assumptions\n\n- A-1: x [proposal: risk]\n", { allowPending: true }).valid, true);
  const parsed = validateClaims("## Assumptions\n\n- A-1: x [assumption: value source agent accepted by user]\n").claims[0];
  assert.deepEqual([parsed.origin, parsed.accepted], ["agent", "accepted"]);
});

test("rejected proposals are a ledger: the line shape is checked, and the section holds no claims", () => {
  const doc = (l) => `## Problem\n\nWho: finance. [fact: interview INT-1 "we close the books"]\n\n## Rejected proposals\n\n${l}\n`;
  assert.equal(validateClaims(doc("- RP-1 A mobile app rejected by user: out of scope")).valid, true);
  assert.equal(validateClaims(doc("- RP-1 A mobile app rejected by user: out of scope\n- RP-2 Dark mode rejected by user: no reason given")).unmarked.length, 0);
  assert.equal(validateClaims(doc("- RP-1 A mobile app")).valid, false);
  assert.equal(validateClaims(doc("- RP-1 A rejected by user: x\n- RP-1 B rejected by user: y")).valid, false);
  assert.equal(validateClaims(doc("- none")).valid, true);
});

test("the completeness list: a missing topic, an unexplained topic and an undefined id are findings; not applicable passes", () => {
  const rules = (t) => checkPrd(t).findings.filter((f) => f.rule === "completeness").map((f) => f.message);
  assert.deepEqual(rules(PRD), []);
  assert.match(rules(PRD.replace("- security: not applicable to this project\n", ""))[0], /lacks: security/);
  assert.match(rules(PRD.replace("- performance: NFR-1", "- performance: it will be good"))[0], /performance: name the requirement/);
  assert.match(rules(PRD.replace("- performance: NFR-1", "- performance: NFR-9"))[0], /NFR-9 is not defined/);
  assert.equal(checkPrd(PRD.replace(/## Completeness[\s\S]*?(?=## Success)/, "")).findings.some((f) => f.rule === "missing-section"), true);
});

test("the spec review lists at least three topics the PRD never mentions and answers the completeness list", () => {
  assert.deepEqual(checkReview(REVIEW).findings, []);
  const fewer = REVIEW.replace(/- Orders edited after export:.*\n/, "");
  assert.equal(checkReview(fewer).findings[0].rule, "min-never-mentioned");
  assert.equal(checkReview(fewer.replace("- Very large months", "- Very large months: NFR-1 stops at ten thousand orders, so beyond it nothing is defined\n- Very large months")).findings.length, 0);
  assert.equal(checkReview(REVIEW.replace("- security: not applicable\n", "")).findings[0].rule, "completeness-review");
  assert.equal(checkReview(REVIEW.replace("verdict: ship-with-conditions", "verdict: maybe")).findings[0].rule, "verdict");
  const { root, prd } = project();
  assert.equal(readiness(prd).ready, true);
  writeFileSync(join(root, "docs/product/orders-export/REVIEW.md"), fewer);
  const r = readiness(prd);
  assert.equal(r.ready, false);
  assert.match(r.reasons.join("\n"), /REVIEW.md has 1 finding/);
  const cli = spawnSync("node", [join(SKILL, "scripts/check-review.mjs"), "orders-export", "--root", root], { encoding: "utf8" });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /min-never-mentioned/);
  rmSync(root, { recursive: true, force: true });
});

test("a PRD with an agent assumption the user accepted is clean; a pending proposal in it is a claim finding", () => {
  const withA = PRD.replace("## Open questions", "- A-2: Exports may fail on a month with no orders. [assumption: feasibility source agent accepted by user]\n\n## Open questions");
  assert.deepEqual(checkPrd(withA).findings, []);
  const pending = checkPrd(withA.replace("source agent accepted by user]", "] [proposal: risk]"));
  assert.ok(pending.findings.some((f) => f.rule === "claim"));
});

// A444 (#462 AC-1): every G-n goal is named by an FR, NFR, US/AC or M line, or listed under ## Non-goals or ## Deferred;
// the first release only warns (the check stays clean), and the warning names the goal. Ids only, no word matching.
test("A444 goal coverage: an uncovered goal is a warning naming it; covered or deferred goals are none", () => {
  const goalWarnings = (t) => checkPrd(t).warnings.filter((w) => w.rule === "goal-coverage");
  assert.deepEqual(goalWarnings(PRD), [], "the fixture names G-1 on a requirement");
  const two = PRD.replace(/^(- G-1: .*)$/m, "$1\n- G-2: Finance sees the export history of the last year.");
  const w = goalWarnings(two);
  assert.equal(w.length, 1);
  assert.match(w[0].message, /G-2/);
  assert.doesNotMatch(w[0].message, /G-1/);
  assert.equal(w[0].line, two.split("\n").findIndex((l) => l.startsWith("- G-2:")) + 1);
  const r = checkPrd(two);
  assert.equal(r.clean, true, "a warning, not a finding: existing PRDs stay green");
  assert.deepEqual(r.findings, []);
  // covered on each kind of item: FR, NFR, an acceptance criterion, a metric, a table row, Non-goals, Deferred (id key: case and leading zeros)
  for (const covered of [
    two.replace("- FR-2: The file has", "- FR-2: (G-2) The file has"),
    two.replace("- NFR-1: An export", "- NFR-1: [g-02] An export"),
    two.replace("## Non-functional requirements", "| FR | goal |\n|---|---|\n| FR-2 | G-2 |\n\n## Non-functional requirements"),
    two.replace("- AC-2: A month", "- AC-2: G-2: A month"),
    two.replace("- M-1: Exports per month", "- M-1: Exports per month for G-2"),
    two.replace("- File formats other than CSV.", "- File formats other than CSV.\n- G-2 waits for the archive."),
    `${two}\n## Deferred\n\n- FR-2: the history page of G-2 waits for Q-1\n`,
  ]) assert.deepEqual(goalWarnings(covered), [], JSON.stringify(goalWarnings(covered)));
  // a word of the goal, a longer id (G-20, G-2a), a URL, a story heading, prose, or another section does not cover it
  for (const uncovered of [
    two.replace("- FR-2: The file has", "- FR-2: The export history of the last year; the file has"),
    two.replace("- FR-2: The file has", "- FR-2: G-20 The file has"),
    two.replace("- FR-2: The file has", "- FR-2: G-2a The file has"),
    two.replace("- FR-2: The file has", "- FR-2: see https://example.org/G-2 The file has"),
    two.replace("### US-1: As a finance clerk", "### US-1: G-2 As a finance clerk"),
    two.replace("## Non-functional requirements", "This section serves G-2.\n\n## Non-functional requirements"),
    two.replace("- A-1: Finance accepts", "- A-1: G-2 Finance accepts"),
  ]) assert.equal(goalWarnings(uncovered).length, 1);
  // a goal deferred on its own line passes the deferred rule and covers the goal; the check stays clean
  const deferredGoal = checkPrd(`${two}\n## Deferred\n\n- G-2: waits for the archive\n`);
  assert.deepEqual(deferredGoal.findings, []);
  assert.equal(deferredGoal.clean, true);
  assert.deepEqual(deferredGoal.warnings.filter((x) => x.rule === "goal-coverage"), []);
  assert.deepEqual(deferredGoal.prd.deferred, []);
  // an unknown goal, or a goal without a reason, under ## Deferred is a finding naming it
  const unknown = checkPrd(`${two}\n## Deferred\n\n- G-9: waits for the archive\n`).findings.filter((f) => f.rule === "deferred");
  assert.equal(unknown.length, 1);
  assert.match(unknown[0].message, /G-9 .*no goal of this PRD/);
  assert.match(checkPrd(`${two}\n## Deferred\n\n- G-2:\n`).findings.map((f) => f.message).join("\n"), /G-2 is deferred without a reason/);
  // a goal not written as `- G-<n>: <outcome>` is one goal-format warning naming its line, never a finding
  for (const odd of ["- **G-3**: Finance sees totals.", "- G-3 — Finance sees totals."]) {
    const t = two.replace(/^(- G-2: .*)$/m, `$1\n${odd}`);
    const fw = checkPrd(t).warnings.filter((x) => x.rule === "goal-format");
    assert.equal(fw.length, 1, odd);
    assert.equal(fw[0].line, t.split("\n").indexOf(odd) + 1);
    assert.equal(checkPrd(t).clean, true);
  }
  const { root } = project({ prd: two });
  const cli = spawnSync("node", [join(SKILL, "scripts/check-prd.mjs"), "orders-export", "--root", root], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stderr, /warning: .*\[goal-coverage\] .*G-2/);
  rmSync(root, { recursive: true, force: true });
});

// A444 (#462 AC-2): the topic reads "rollout, migration and initial data"; a PRD or review with the old label still passes.
test("A444 completeness: the rollout topic covers initial data, the old label still counts, no eleventh topic", async () => {
  const { COMPLETENESS } = await import(join(SKILL, "scripts/check-review.mjs"));
  assert.equal(COMPLETENESS.length, 10);
  assert.ok(COMPLETENESS.includes("rollout, migration and initial data"));
  assert.ok(!COMPLETENESS.includes("rollout and migration"));
  assert.match(PRD, /^- rollout, migration and initial data: /m);
  assert.deepEqual(checkPrd(PRD).findings, []);
  const old = PRD.replace("- rollout, migration and initial data:", "- rollout and migration:");
  assert.deepEqual(checkPrd(old).findings, []);
  const none = PRD.replace(/^- rollout, migration and initial data: .*\n/m, "");
  assert.match(checkPrd(none).findings.map((f) => f.message).join("\n"), /lacks: rollout, migration and initial data/);
  assert.deepEqual(checkReview(REVIEW).findings, []);
  assert.match(REVIEW, /^- rollout, migration and initial data: /m);
  assert.deepEqual(checkReview(REVIEW.replace("- rollout, migration and initial data:", "- rollout and migration:")).findings, []);
});

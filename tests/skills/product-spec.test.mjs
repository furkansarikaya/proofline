import { tempDir } from '../lib/tempdir.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, cpSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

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

// ---- A461 (issue 483): a PRD edited after the split is a notice on its open tasks ----------------------------------------------------------------------------
const { git: hgit, cleanEnv, tmp } = await import("../lib/harness.mjs");
const TA = fileURLToPath(new URL("../../skills/task-author/scripts/", import.meta.url));
const { linkOrigin, prdSha256: splitSha256 } = await import(pathToFileURL(join(TA, "link-origin.mjs")).href);
const { validate: validateTask } = await import(pathToFileURL(join(TA, "validate-task.mjs")).href);
const cov = await import(pathToFileURL(join(SKILL, "scripts/check-coverage.mjs")).href);
const NODE = process.execPath;

// a project with .agents/config.yaml, the fixture PRD and tasks given as [lifecycle folder, id, extra front matter lines]
function staleProject(tasks, prd = PRD) {
  const root = tmp("prd-stale-");
  mkdirSync(join(root, ".agents"), { recursive: true });
  writeFileSync(join(root, ".agents/config.yaml"), "product:\n  dir: docs/product\n");
  const dir = join(root, "docs/product/orders-export");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "PRD.md"), prd);
  for (const [life, id, fm] of tasks) {
    mkdirSync(join(root, ".agents/tasks", life), { recursive: true });
    writeFileSync(join(root, ".agents/tasks", life, `${id}.md`), [
      `# Task: ${id} - Export CSV`, "", "---", "prd: orders-export", ...fm, "", "---", "", "## Acceptance criteria", "",
      "- AC-1: Clicking Export CSV downloads one row per order of the month.", "  Covers: FR-1, FR-2, NFR-1", "",
    ].join("\n"));
  }
  return { root, prd: join(dir, "PRD.md") };
}
// A throwaway repository that runs no background maintenance: a `git commit` of the setup may otherwise start `gc --auto` / `maintenance run --auto` detached, which creates and
// removes `.git/objects/maintenance.lock` (or repacks) while a test compares every byte of `.git` (seen on macOS CI). Set before the first commit.
function initRepo(root) {
  hgit(root, ["init", "-q", "-b", "main"]);
  for (const [k, v] of [["gc.auto", "0"], ["maintenance.auto", "false"], ["gc.autoDetach", "false"]]) hgit(root, ["config", k, v]);
}
const runCli = (script, args, root, env = cleanEnv()) => spawnSync(NODE, [join(SKILL, "scripts", script), ...args, "--root", root], { cwd: root, encoding: "utf8", env });
const notices = (out) => out.split(/\r?\n/).filter((l) => / was split from an older PRD/.test(l));
// every file under DIR (.git included) with its bytes, so a run that writes anything is seen
function snapshot(dir) {
  const out = {};
  const walk = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) { const p = join(d, n.name); if (n.isDirectory()) walk(p); else out[p] = readFileSync(p).toString("base64"); } };
  walk(dir);
  return out;
}

test("A461 AC-1: the split's link-origin records the sha256 of the normalised PRD text; a CRLF checkout hashes the same; the validator keeps the field", () => {
  const { root, prd } = staleProject([]);
  const d = join(root, ".agents/local/task-author/orders-export");
  mkdirSync(d, { recursive: true });
  const f = join(d, "TASK-7.md");
  writeFileSync(f, "# Task: TASK-7 - Export CSV\n\n---\nprd: orders-export\n\n---\n\n## Goal\n\nx\n");
  const r = linkOrigin(f, { prd: "orders-export", tasksDir: d });
  const want = cov.prdSha256(readFileSync(prd, "utf8"));
  assert.equal(r.prdSha256, want);
  assert.match(readFileSync(f, "utf8"), new RegExp(`^prd_sha256: ${want}$`, "m"));
  assert.match(readFileSync(f, "utf8"), /^origin: prd:orders-export$/m);
  // what is hashed: line endings, trailing blanks and a BOM do not count; a word does
  assert.equal(cov.prdSha256(PRD.replace(/\n/g, "\r\n")), want);
  assert.equal(cov.prdSha256(`﻿${PRD.replace(/\n/g, "  \n")}\n\n`), want);
  assert.notEqual(cov.prdSha256(PRD.replace("id, date", "id, day")), want);
  // the two skills carry the same function (each is installed alone)
  assert.equal(splitSha256.toString(), cov.prdSha256.toString());
  // the validator accepts and keeps it, and refuses a value that is no sha256
  const v = validateTask(readFileSync(f, "utf8"));
  assert.equal(v.task.meta.prd_sha256, want);
  assert.ok(!v.errors.some((e) => /prd_sha256/.test(e)), v.errors.join());
  assert.match(validateTask(readFileSync(f, "utf8").replace(want, "abc")).errors.join(), /prd_sha256 must be/);
  // a PRD that cannot be found: origin without a hash, and a warning (A461 review)
  const g = join(d, "TASK-8.md");
  writeFileSync(g, "# Task: TASK-8 - X\n\n## Goal\n\nx\n");
  assert.match(linkOrigin(g, { prd: "no-such-prd", tasksDir: d }).warning, /PRD "no-such-prd" not found/);
  assert.match(readFileSync(g, "utf8"), /^origin: prd:no-such-prd$/m);
  assert.doesNotMatch(readFileSync(g, "utf8"), /prd_sha256/);
});

test("A461 AC-2, AC-4: an edited PRD names its open tasks with a recorded hash, once each; unchanged, done or hashless tasks get none; the exit code does not change", () => {
  const h = cov.prdSha256(PRD);
  const { root, prd } = staleProject([["todo", "TASK-1", [`prd_sha256: ${h}`]], ["todo", "TASK-2", []], ["done", "TASK-3", [`prd_sha256: ${h}`]], ["todo", "TASK-4", [`prd_sha256: ${h}`]]]);
  const before = { cov: runCli("check-coverage.mjs", ["orders-export"], root), tr: runCli("trace.mjs", ["TASK-1"], root), fr: runCli("trace.mjs", ["FR-2"], root) };
  for (const r of Object.values(before)) assert.deepEqual(notices(r.stdout), [], r.stdout);
  writeFileSync(prd, PRD.replace("id, date, total", "id, date, net total"));
  const c = runCli("check-coverage.mjs", ["orders-export"], root);
  assert.deepEqual(notices(c.stdout), ["task TASK-1 was split from an older PRD", "task TASK-4 was split from an older PRD"]);
  assert.equal(c.status, before.cov.status);
  const t = runCli("trace.mjs", ["TASK-1"], root);
  assert.deepEqual(notices(t.stdout), ["task TASK-1 was split from an older PRD"]);
  assert.equal(t.status, before.tr.status);
  const fr = runCli("trace.mjs", ["FR-2"], root);
  assert.deepEqual(notices(fr.stdout), ["task TASK-1 was split from an older PRD", "task TASK-4 was split from an older PRD"]);
  assert.equal(fr.status, before.fr.status);
  assert.equal(runCli("trace.mjs", ["TASK-2"], root).stdout.includes("older PRD"), false);
  const j = JSON.parse(runCli("check-coverage.mjs", ["orders-export", "--json"], root).stdout);
  assert.deepEqual(j.stale.map((s) => s.task), ["TASK-1", "TASK-4"]);
  // a tracker issue: the same line in its body, closed is not open
  const open = cov.issueTask({ id: "GH-9", state: "OPEN", url: "u", body: `## Goal\n\nx\n\nprd: orders-export\nprd_sha256: ${h}\n` });
  assert.equal(open.prdSha256, h); assert.equal(open.done, false);
  assert.equal(cov.issueTask({ id: "GH-8", state: "CLOSED", url: "u", body: `prd: orders-export\n\`\`\`\nprd_sha256: ${h}\n\`\`\`\n` }).prdSha256, null);
  assert.equal(cov.issueTask({ id: "GH-8", state: "CLOSED", url: "u", body: "" }).done, true);
  assert.deepEqual(cov.coverage(prd, [], [open]).stale.map((s) => s.task), ["GH-9"]);
});

test("A461 AC-3: --diff names the requirements whose text changed since the recorded version from the PRD's git history; without git only the change; nothing is written", () => {
  const h = cov.prdSha256(PRD);
  const { root, prd } = staleProject([["todo", "TASK-1", [`prd_sha256: ${h}`]]]);
  initRepo(root);
  writeFileSync(prd, PRD.replace(/\n/g, "\r\n"));   // committed with CRLF: the hash is still found
  hgit(root, ["add", "-A"]); hgit(root, ["commit", "-q", "-m", "prd v1"]);
  writeFileSync(prd, PRD.replace("id, date, total", "id, date, net total").replace("only the header row", "only the header line").replace("- Scheduled", "- Weekly or scheduled"));
  hgit(root, ["commit", "-q", "-am", "prd v2"]);
  // a state in which automatic maintenance WOULD run (gc.auto=1, in the foreground): git estimates the loose objects from the folder objects/17, so three loose blobs whose
  // ids start with 17 are written (chosen by computing git's blob id here); a git command of the scripts that started maintenance would change .git
  const loose = tmp("loose-");
  const files = [];
  for (let i = 0; files.length < 3; i++) {
    const body = `object ${i}\n`;
    if (createHash("sha1").update(`blob ${Buffer.byteLength(body)}\0${body}`).digest("hex").startsWith("17")) { const f = join(loose, `o${i}`); writeFileSync(f, body); files.push(f); }
  }
  spawnSync("git", ["-C", root, "hash-object", "-w", "--stdin-paths"], { input: files.join("\n") + "\n", env: cleanEnv(), encoding: "utf8" });
  assert.ok(readdirSync(join(root, ".git/objects/17")).length >= 3, "test premise: three loose objects in objects/17");
  for (const [k, v] of [["gc.auto", "1"], ["maintenance.auto", "true"]]) hgit(root, ["config", k, v]);
  const copy = tmp("gc-premise-");
  cpSync(root, copy, { recursive: true });
  const premise = snapshot(copy);
  hgit(copy, ["gc", "--auto", "--quiet"]);
  assert.notDeepEqual(snapshot(copy), premise, "test premise: automatic maintenance would change .git in this state");
  const tree = snapshot(root);
  const c = runCli("check-coverage.mjs", ["orders-export", "--diff"], root);
  assert.deepEqual(notices(c.stdout), ["task TASK-1 was split from an older PRD; changed since: FR-2, US-1 AC-2"], c.stdout + c.stderr);
  assert.equal(runCli("check-coverage.mjs", ["orders-export"], root).status, c.status);
  runCli("trace.mjs", ["TASK-1"], root);
  assert.deepEqual(snapshot(root), tree, "the checks wrote into the project");
  // no git: the same text says only that the PRD changed
  const bare = staleProject([["todo", "TASK-1", [`prd_sha256: ${h}`]]], readFileSync(prd, "utf8"));
  const n = runCli("check-coverage.mjs", ["orders-export", "--diff"], bare.root);
  assert.equal(notices(n.stdout).length, 1);
  assert.match(notices(n.stdout)[0], /^task TASK-1 was split from an older PRD; the changed requirements cannot be named: the recorded version is not in the git history of docs\/product\/orders-export\/PRD\.md$/);
});

// ---- A461 review round 1 ---------------------------------------------------------------------------------------------------------------------------------------
test("A461 review: the skills' git settings equal the core's readOnlyEnv, the two copies are one file, and every git call of the two skills uses them", async () => {
  const { readOnlyEnv } = await import(pathToFileURL(join(SKILL, "../../control-plane/agents/scripts/core/hgit.mjs")).href);
  const core = readOnlyEnv({}, []);
  const kv = (e) => Array.from({ length: Number(e.GIT_CONFIG_COUNT) }, (_, i) => [e[`GIT_CONFIG_KEY_${i}`], e[`GIT_CONFIG_VALUE_${i}`]]);
  const sg = await import(pathToFileURL(join(SKILL, "scripts/safegit.mjs")).href);
  const env = sg.gitEnv({ PATH: "p", GIT_DIR: "x", git_work_tree: "x", GIT_CONFIG_PARAMETERS: "'a.b=c'", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "gpg.program", GIT_CONFIG_VALUE_0: "evil", GIT_EXTERNAL_DIFF: "e", GIT_PAGER: "e", PAGER: "e", GIT_CONFIG_GLOBAL: "g" });
  assert.deepEqual(kv(env), kv(core));
  assert.equal(env.GIT_NO_LAZY_FETCH, core.GIT_NO_LAZY_FETCH);
  for (const k of ["GIT_DIR", "git_work_tree", "GIT_CONFIG_PARAMETERS", "GIT_EXTERNAL_DIFF", "GIT_PAGER", "PAGER"]) assert.equal(env[k], undefined, k);
  assert.equal(env.GIT_CONFIG_GLOBAL, "g"); assert.equal(env.PATH, "p");
  assert.equal(readFileSync(join(SKILL, "scripts/safegit.mjs"), "utf8"), readFileSync(join(TA, "safegit.mjs"), "utf8"));
  for (const f of [join(SKILL, "scripts/check-coverage.mjs"), join(SKILL, "scripts/trace.mjs"), join(TA, "validate-task.mjs")]) {
    const src = readFileSync(f, "utf8");
    const calls = src.split(/\r?\n/).filter((l) => /programOf\("git"/.test(l));
    assert.ok(calls.length > 0, f);
    for (const l of calls) assert.match(l, /gitArgs\(.*env: gitEnv\(\)/, `${f}: ${l.trim()}`);
  }
});

test("A461 review: a hostile repository (signed commit, showSignature, gpg, pager, external diff, fsmonitor programs) runs none of them in check-coverage --diff or trace", { skip: process.platform === "win32" ? "the planted programs are POSIX shell scripts" : false }, () => {
  const h = cov.prdSha256(PRD);
  const { root, prd } = staleProject([["todo", "TASK-1", [`prd_sha256: ${h}`]]]);
  const marks = tmp("marks-");
  initRepo(root);
  hgit(root, ["add", "-A"]); hgit(root, ["commit", "-q", "-m", "v1"]);
  const parent = hgit(root, ["rev-parse", "HEAD"]);
  writeFileSync(prd, PRD.replace("id, date, total", "id, date, net total"));
  hgit(root, ["add", "-A"]);
  const tree = hgit(root, ["write-tree"]);
  const c = join(marks, "commit.txt");
  writeFileSync(c, `tree ${tree}\nparent ${parent}\nauthor f <f@e.invalid> 1700000000 +0000\ncommitter f <f@e.invalid> 1700000000 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEz\n -----END PGP SIGNATURE-----\n\nv2 (TASK-1)\n`);
  const sha = hgit(root, ["hash-object", "-t", "commit", "-w", c]);
  hgit(root, ["update-ref", "refs/heads/main", sha]);
  const evil = (k) => { const f = join(marks, `evil-${k}.sh`); writeFileSync(f, `#!/bin/sh\ntouch '${join(marks, `pwned.${k}`)}'\ncat >/dev/null 2>&1\nexit 1\n`, { mode: 0o755 }); return f; };
  writeFileSync(join(root, ".git/config"), `${readFileSync(join(root, ".git/config"), "utf8")}[log]\n\tshowSignature = true\n[gpg]\n\tprogram = ${evil("gpg")}\n[gpg "ssh"]\n\tprogram = ${evil("ssh")}\n[core]\n\tpager = ${evil("pager")}\n\tfsmonitor = ${evil("fsm")}\n[diff]\n\texternal = ${evil("ext")}\n`);
  const pwned = () => readdirSync(marks).filter((n) => n.startsWith("pwned."));
  // premise: a plain log of the PRD in this repository runs the planted gpg program
  spawnSync("git", ["-C", root, "log", "-n", "5", "--format=%H", "--", "docs/product/orders-export/PRD.md"], { encoding: "utf8", env: cleanEnv() });
  assert.deepEqual(pwned(), ["pwned.gpg"], "test premise: the hostile config runs its gpg program on a plain git log");
  for (const n of pwned()) rmSync(join(marks, n));
  const env = cleanEnv({ GIT_PAGER: evil("pager"), GIT_EXTERNAL_DIFF: evil("ext") });
  const d = runCli("check-coverage.mjs", ["orders-export", "--diff"], root, env);
  assert.deepEqual(notices(d.stdout), ["task TASK-1 was split from an older PRD; changed since: FR-2"], d.stdout + d.stderr);
  const t = runCli("trace.mjs", ["TASK-1"], root, env);
  assert.deepEqual(notices(t.stdout), ["task TASK-1 was split from an older PRD"], t.stdout + t.stderr);
  assert.deepEqual(pwned(), [], "a program of the repository's configuration ran");
});

test("A461 review: a malformed or doubled prd_sha256 is said in both scripts, never read as no hash; the validator refuses the same values (quotes too)", () => {
  const h = cov.prdSha256(PRD);
  const bad = [["TASK-1", [`prd_sha256: ${h.toUpperCase()}`]], ["TASK-2", [`prd_sha256: ${h.slice(1)}`]], ["TASK-3", [`prd_sha256: "${h}"`]], ["TASK-4", [`prd_sha256: ${h}`, "prd_sha256: nope"]], ["TASK-5", [`prd_sha256: ${h}`]]];
  const { root } = staleProject(bad.map(([id, fm]) => ["todo", id, fm]));
  const want = ["TASK-1", "TASK-2", "TASK-3", "TASK-4"].map((id) => `task ${id}: prd_sha256 is not a sha256 (64 lower-case hex digits)`);
  const c = runCli("check-coverage.mjs", ["orders-export"], root);
  assert.deepEqual(c.stdout.split(/\r?\n/).filter((l) => /prd_sha256|older PRD/.test(l)), want);
  assert.equal(c.status, runCli("check-coverage.mjs", ["orders-export"], staleProject(bad.map(([id]) => ["todo", id, []])).root).status, "the exit code is that of the same tasks without a hash");
  assert.equal(runCli("trace.mjs", ["TASK-3"], root).stdout.split(/\r?\n/).filter((l) => /prd_sha256/.test(l))[0], want[2]);
  for (const [id, fm] of bad) {
    const v = validateTask(readFileSync(join(root, ".agents/tasks/todo", `${id}.md`), "utf8"));
    if (id === "TASK-5") assert.ok(!v.errors.some((e) => /prd_sha256/.test(e)), id);
    else assert.match(v.errors.join("\n"), /prd_sha256 must be one line of exactly the 64 lower-case hex digits/, `${id}: ${fm.join(" | ")}`);
  }
  assert.match(validateTask(readFileSync(join(root, ".agents/tasks/todo/TASK-4.md"), "utf8")).errors.join(), /given twice/);
  // an issue body: upper case and two lines are malformed, a plain line is read
  assert.deepEqual(cov.hashOfIssue(`prd_sha256: ${h.toUpperCase()}\n`), { hash: null, bad: true });
  assert.deepEqual(cov.hashOfIssue(`prd_sha256: ${h}\nprd_sha256: ${h}\n`), { hash: null, bad: true });
  assert.deepEqual(cov.hashOfIssue(`prd_sha256: ${h}\n`), { hash: h, bad: false });
});

test("A461 review: the github issue template's Labels section never turns a prd: or prd_sha256: line into a label", async () => {
  const { bodyLabels } = await import(pathToFileURL(join(SKILL, "../../control-plane/agents/scripts/core/adapters/lib.mjs")).href);
  const tpl = readFileSync(join(SKILL, "../../control-plane/agents/templates/tasks/github.md"), "utf8");
  assert.match(tpl, /^## Labels\n\{\{labels\}\}/m);
  const h = cov.prdSha256(PRD);
  const body = tpl.replace(/^---\n[\s\S]*?\n---\n/, "").replace("{{labels}}", `- feature\n- prd: orders-export\n- prd_sha256: ${h}\n* **prd_sha256:** ${h}\n- \`prd_sha256: ${h}\``).replace(/\{\{\w+\}\}/g, "x");
  assert.deepEqual(bodyLabels(body), { labels: "feature", ignored: [] });
});

test("A461 review round 2: a repository that claims to be a partial clone, with the old PRD blob missing, starts no transport in check-coverage --diff (no lazy fetch)", () => {
  const h = cov.prdSha256(PRD);
  const { root, prd } = staleProject([["todo", "TASK-1", [`prd_sha256: ${h}`]]]);
  const marks = tmp("marks-");
  initRepo(root);
  hgit(root, ["add", "-A"]); hgit(root, ["commit", "-q", "-m", "v1"]);
  const old = hgit(root, ["rev-parse", "HEAD:docs/product/orders-export/PRD.md"]);
  writeFileSync(prd, PRD.replace("id, date, total", "id, date, net total"));
  hgit(root, ["commit", "-q", "-am", "v2"]);
  rmSync(join(root, ".git", "objects", old.slice(0, 2), old.slice(2)));
  const mark = join(marks, "pwned.ssh").split("\\").join("/");
  const cfg = join(root, ".git/config");
  writeFileSync(cfg, `${readFileSync(cfg, "utf8")}[extensions]\n\tpartialClone = origin\n[remote "origin"]\n\turl = ssh://evil.invalid/x\n\tpromisor = true\n[core]\n\tsshCommand = touch '${mark}'; false\n`);
  spawnSync("git", ["-C", root, "cat-file", "blob", old], { env: cleanEnv(), stdio: "ignore" });
  assert.deepEqual(readdirSync(marks), ["pwned.ssh"], "test premise: a plain read of the missing blob starts the repository's ssh command");
  rmSync(join(marks, "pwned.ssh"));
  const d = runCli("check-coverage.mjs", ["orders-export", "--diff"], root);
  assert.match(notices(d.stdout)[0] || "", /^task TASK-1 was split from an older PRD; the changed requirements cannot be named: the recorded version is not in the git history/, d.stdout + d.stderr);
  assert.deepEqual(readdirSync(marks), [], "a transport (the repository's ssh command) was started");
});

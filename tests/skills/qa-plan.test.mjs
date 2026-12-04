import { tempDir } from '../lib/tempdir.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validatePlan, validateReport, computeVerdict, sha256 } from "../../skills/qa-plan/scripts/validate-qa.mjs";

const SCRIPT = fileURLToPath(new URL("../../skills/qa-plan/scripts/validate-qa.mjs", import.meta.url));

const TASK = "## Acceptance criteria\n- AC-1: returns 429\n- AC-2: resets counter\n";
const PLAN = `# QA plan: T-1

## Acceptance scenarios
- QA-1 (AC-1): sixth failure is rejected
  input: 6 wrong passwords within 10 minutes
  expected: sixth response is HTTP 429
  execution: auto
  run: \`npm test -- login\`
- QA-2 (AC-2): success resets
  input: 3 failures then a correct password
  expected: next failure count is 1
  execution: auto
  run: \`curl\` sequence in a scratch worktree

## Adversarial scenarios
- QA-3 (AC-1) [concurrency]: parallel attempts
  input: 20 simultaneous wrong passwords
  expected: at most 5 are answered 401, the rest 429
  execution: auto
  run: node script firing 20 requests

## Regression surface
Existing login success path: \`npm test -- auth\`.
`;
const report = (plan, body = {}) => `# QA report: T-1

Verdict: ${body.verdict ?? "PASS"}
Plan sha256: ${body.hash ?? sha256(plan)}

## Scenarios
${body.scenarios ?? "- QA-1: PASS — got 429 on request 6 (`npm test -- login`, exit 0)\n- QA-2: PASS — counter was 1 (`curl` sequence)\n- QA-3: PASS — 15 of 20 answered 429, no defect reproduced"}

## Failures
${body.failures ?? "None."}
`;
const perr = (t, task) => validatePlan(t, task).errors.join("\n");

test("accepts a good plan, with and without task", () => {
  assert.equal(validatePlan(PLAN).valid, true, perr(PLAN));
  assert.equal(validatePlan(PLAN, TASK).valid, true, perr(PLAN, TASK));
});

test("plan: every AC needs an acceptance scenario; unknown AC refs rejected", () => {
  assert.match(perr(PLAN, TASK + "- AC-3: shows banner\n"), /AC-3 has no acceptance scenario/);
  assert.match(perr(PLAN.replace("QA-2 (AC-2)", "QA-2 (AC-9)"), TASK), /unknown AC-9/);
});

test("plan: scenarios need input, expected and run", () => {
  assert.match(perr(PLAN.replace(/  run: `npm test -- login`\n/, "")), /QA-1: missing "run:"/);
  assert.match(perr(PLAN.replace("  expected: next failure count is 1\n", "")), /QA-2: missing "expected:"/);
});

test("plan: adversarial needs a known category; none-applicable allowed with reason", () => {
  assert.match(perr(PLAN.replace("[concurrency]", "[chaos]")), /category/);
  assert.match(perr(PLAN.replace(" [concurrency]", "")), /category/);
  const none = PLAN.replace(/## Adversarial scenarios[\s\S]*## Regression/, "## Adversarial scenarios\nNone applicable: pure text change\n\n## Regression");
  assert.equal(validatePlan(none).valid, true, perr(none));
  assert.match(perr(PLAN.replace(/## Adversarial scenarios[\s\S]*## Regression/, "## Adversarial scenarios\nnone\n\n## Regression")), /None applicable/);
});

test("plan: duplicate ids, missing sections, placeholders", () => {
  assert.match(perr(PLAN.replace("QA-3", "QA-1")), /duplicate scenario id QA-1/);
  assert.match(perr(PLAN.replace("## Regression surface", "## Other")), /missing section "## Regression surface"/);
  assert.match(perr(PLAN.replace("sixth failure", "TBD")), /placeholder/);
});

test("gate rule is mechanical", () => {
  assert.equal(computeVerdict(["PASS", "PASS"]), "PASS");
  assert.equal(computeVerdict(["PASS", "BLOCKED"]), "BLOCKED");
  assert.equal(computeVerdict(["BLOCKED", "FAIL"]), "FAIL");
});

test("accepts a good report and binds it to the plan hash", () => {
  assert.equal(validateReport(report(PLAN), PLAN).valid, true, validateReport(report(PLAN), PLAN).errors.join());
});

test("report: a FAIL scenario forces FAIL and must be described", () => {
  const sc = "- QA-1: PASS — ok (cmd)\n- QA-2: FAIL — counter stayed 3 (curl)\n- QA-3: PASS — fine (script)";
  const e = (b) => validateReport(report(PLAN, b), PLAN).errors.join("\n");
  assert.match(e({ scenarios: sc, verdict: "PASS", failures: "QA-2: expected 1, got 3" }), /contradicts the gate rule/);
  assert.match(e({ scenarios: sc, verdict: "FAIL" }), /QA-2 is FAIL but is not described/);
  assert.equal(e({ scenarios: sc, verdict: "FAIL", failures: "QA-2: expected 1, got 3" }), "");
});

test("report: a failure is described by its exact id (QA-1 is not described by QA-10, qa-01 is QA-1)", () => {
  const sc = "- QA-1: FAIL — wrong (curl)\n- QA-2: PASS — ok (cmd)\n- QA-3: PASS — fine (script)";
  const e = (failures) => validateReport(report(PLAN, { scenarios: sc, verdict: "FAIL", failures }), PLAN).errors.join("\n");
  assert.match(e("QA-10: something else broke"), /QA-1 is FAIL but is not described/);
  assert.equal(e("qa-01: wrong value"), "");
});

test("report: BLOCKED needs a reason; PASS cannot hide a BLOCKED scenario", () => {
  const sc = "- QA-1: PASS — ok (cmd)\n- QA-2: BLOCKED — no database available\n- QA-3: PASS — fine (script)";
  const r = validateReport(report(PLAN, { scenarios: sc, verdict: "PASS", failures: "QA-2: no database" }), PLAN);
  assert.match(r.errors.join(), /contradicts/);
  assert.equal(validateReport(report(PLAN, { scenarios: sc, verdict: "BLOCKED", failures: "QA-2: no database" }), PLAN).valid, true);
});

test("report: stale or foreign plan hash is rejected (no weakening after freeze)", () => {
  const edited = PLAN.replace("HTTP 429", "HTTP 4xx");
  assert.match(validateReport(report(PLAN), edited).errors.join(), /Plan sha256 does not match/);
  assert.match(validateReport(report(PLAN, { hash: "abc" }), PLAN).errors.join(), /Plan sha256/);
});

test("report: missing results, extra results, missing evidence, two verdicts", () => {
  const e = (b, x = "") => validateReport(report(PLAN, b) + x, PLAN).errors.join("\n");
  assert.match(e({ scenarios: "- QA-1: PASS — ok (cmd)" }), /no result for plan scenario QA-2/);
  assert.match(e({ scenarios: "- QA-1: PASS\n- QA-2: PASS — ok\n- QA-3: PASS — ok" }), /QA-1: evidence/);
  assert.match(e({}, "\nVerdict: FAIL\n"), /exactly one/);
});

test("report: result for a scenario not in the plan", () => {
  const sc = "- QA-1: PASS — a\n- QA-2: PASS — b\n- QA-3: PASS — c\n- QA-9: PASS — d";
  assert.match(validateReport(report(PLAN, { scenarios: sc }), PLAN).errors.join(), /QA-9, which is not in the plan/);
});

test("CLI", () => {
  const d = tempDir("qa-");
  writeFileSync(join(d, "task.md"), TASK);
  writeFileSync(join(d, "plan.md"), PLAN);
  writeFileSync(join(d, "rep.md"), report(PLAN));
  const run = (...a) => spawnSync("node", [SCRIPT, ...a], { encoding: "utf8" });
  assert.equal(run("plan", join(d, "plan.md"), "--task", join(d, "task.md")).status, 0);
  assert.equal(run("report", join(d, "rep.md"), "--plan", join(d, "plan.md")).status, 0);
  assert.equal(run("hash", join(d, "plan.md")).stdout.trim(), sha256(PLAN));
  writeFileSync(join(d, "plan.md"), PLAN + "\nmore\n");
  assert.equal(run("report", join(d, "rep.md"), "--plan", join(d, "plan.md")).status, 1);
  assert.equal(run("plan", join(d, "missing.md")).status, 2);
  assert.equal(run("bogus").status, 2);
});

test("team mode ids: qa-<n> for the plan step, QA-<n> for gate findings, qa/ dir for test-trust", () => {
  const md = readFileSync(new URL("../../skills/qa-plan/SKILL.md", import.meta.url), "utf8");
  assert.match(md, /\| qa-<n> \| info \|/);
  assert.match(md, /reports\/qa-evidence\//);
  assert.match(md, /\| QA-<n> \| blocking \|/);
  assert.match(md, /reviews\/test-trust\/qa\//);
});

test("plan: an acceptance scenario may not carry an adversarial category", () => {
  assert.match(perr(PLAN.replace("QA-1 (AC-1):", "QA-1 (AC-1) [concurrency]:")), /QA-1: acceptance scenarios carry no category/);
  assert.equal(validatePlan(PLAN).valid, true);
});

test("report without --plan rejects zero scenario results (and a Scenarios section of prose)", () => {
  const empty = "# QA report: T-1\n\nVerdict: PASS\nPlan sha256: " + "a".repeat(64) + "\n\n## Scenarios\n\nnothing to report\n\n## Failures\n\nNone.\n";
  assert.match(validateReport(empty).errors.join("\n"), /no scenario results/);
  const file = join(tempDir("qa-empty-"), "QA_REPORT.md");
  writeFileSync(file, empty);
  assert.equal(spawnSync(process.execPath, [SCRIPT, "report", file]).status, 1);
  assert.equal(validateReport(report(PLAN)).valid, true);
});

const MAN = PLAN.replace("  execution: auto\n  run: `curl` sequence in a scratch worktree\n", "  execution: manual\n  reason: needs a real browser pager\n  human-check: page 2 link is highlighted\n  run: open /list and click page 2\n");

test("plan: execution field is required and must be auto|manual", () => {
  assert.match(perr(PLAN.replace("  execution: auto\n  run: `npm test -- login`", "  run: `npm test -- login`")), /QA-1: missing "execution/);
  assert.match(perr(PLAN.replace("execution: auto\n  run: `npm", "execution: sometimes\n  run: `npm")), /execution must be auto or manual/);
});

test("plan: manual needs reason and human-check", () => {
  assert.equal(validatePlan(MAN).valid, true, perr(MAN));
  assert.deepEqual(validatePlan(MAN).manual, ["QA-2"]);
  assert.match(perr(MAN.replace("  reason: needs a real browser pager\n", "")), /QA-2: manual scenario needs a "reason:"/);
  assert.match(perr(MAN.replace("  human-check: page 2 link is highlighted\n", "")), /QA-2: manual scenario needs a "human-check:"/);
});

test("report: manual scenarios are not-run (manual) and never block the gate", () => {
  const sc = "- QA-1: PASS — ok (cmd)\n- QA-2: not-run (manual) — human: click page 2, link highlighted\n- QA-3: PASS — fine (script)";
  const r = validateReport(report(MAN, { scenarios: sc }), MAN);
  assert.equal(r.valid, true, r.errors.join());
  assert.equal(computeVerdict(["PASS", "not-run (manual)"]), "PASS");
  assert.equal(computeVerdict(["FAIL", "not-run (manual)"]), "FAIL");
});

test("report: manual scenario cannot be reported run; auto cannot be not-run (manual); gate stays mechanical", () => {
  const e = (plan, sc, b = {}) => validateReport(report(plan, { scenarios: sc, ...b }), plan).errors.join("\n");
  assert.match(e(MAN, "- QA-1: PASS — a\n- QA-2: BLOCKED — no browser\n- QA-3: PASS — c", { verdict: "BLOCKED", failures: "QA-2: x" }), /QA-2 is execution: manual/);
  assert.match(e(PLAN, "- QA-1: PASS — a\n- QA-2: not-run (manual) — human\n- QA-3: PASS — c"), /QA-2 is execution: auto/);
  assert.match(e(MAN, "- QA-1: FAIL — a\n- QA-2: not-run (manual) — human\n- QA-3: PASS — c", { verdict: "PASS", failures: "QA-1" }), /contradicts the gate rule/);
  assert.match(e(MAN, "- QA-1: PASS — a\n- QA-2: not-run (manual) — human\n- QA-3: BLOCKED — no db", { verdict: "PASS", failures: "QA-3" }), /contradicts the gate rule/);
});

// A42: the QA plan is bound to the final PLAN.md.
const PLAN_MD = "---\nscope:\n  - path: src/a.js\n    criteria: [AC-1, AC-2]\n---\n# Plan: T-1\n\n## Behavior\n\n- AC-1: a\n- AC-2: b\n\n## Contracts\n\nnone\n";
const bound = (plan, body) => `# QA plan: T-1\n\nPlan sha256: ${sha256(plan)}\n${body}`;
const BODY = "\n## Acceptance scenarios\n\n- QA-1 (AC-1): a\n  input: x\n  expected: y\n  execution: auto\n  run: node t\n- QA-2 (AC-2): b\n  input: x\n  expected: y\n  execution: auto\n  run: node t\n\n## Adversarial scenarios\n\nNone applicable: trivial\n\n## Regression surface\n\nnone\n";
test("plan binding: a QA plan citing the sha256 of PLAN.md passes", () => {
  const r = validatePlan(bound(PLAN_MD, BODY), undefined, PLAN_MD);
  assert.equal(r.valid, true, r.errors.join("\n"));
});
test("plan binding: a missing or stale hash is refused", () => {
  assert.match(validatePlan(bound(PLAN_MD, BODY).replace(/^Plan sha256:.*\n/m, ""), undefined, PLAN_MD).errors.join("\n"), /missing `Plan sha256/);
  assert.match(validatePlan(bound(PLAN_MD, BODY), undefined, PLAN_MD + "changed\n").errors.join("\n"), /does not match PLAN.md/);
});
test("plan binding: criteria must agree with the plan", () => {
  const more = PLAN_MD.replace("[AC-1, AC-2]", "[AC-1, AC-2, AC-3]");
  assert.match(validatePlan(bound(more, BODY), undefined, more).errors.join("\n"), /AC-3 is in PLAN.md but has no acceptance scenario/);
  const fewer = PLAN_MD.replace("[AC-1, AC-2]", "[AC-1]").replace("- AC-2: b\n", "");
  assert.match(validatePlan(bound(fewer, BODY), undefined, fewer).errors.join("\n"), /AC-2 is not a criterion of PLAN.md/);
});
test("plan binding: a scenario must not expect a term the contracts remove", () => {
  const plan = PLAN_MD.replace("none\n", "- the Book response no longer returns `legacyNotes`\n");
  const back = BODY.replace("expected: y", "expected: the response includes `legacyNotes`");
  assert.match(validatePlan(bound(plan, back), undefined, plan).errors.join("\n"), /expects `legacyNotes`/);
  const gone = BODY.replace("expected: y", "expected: the response has no `legacyNotes` (absent)");
  assert.equal(validatePlan(bound(plan, gone), undefined, plan).valid, true);
});

const REPORT_WITH_PRE = [
  "# QA report: T-1", "", "Verdict: PASS", "", `Plan sha256: ${"a".repeat(64)}`, "", "## Scenarios", "",
  "- QA-1: PASS — got 429 on request 6 (curl sequence)",
  "- QA-2: PRE-EXISTING — fails identically on base d6fef45 (npm test -- login, exit 1)", "",
  "## Failures", "", "QA-2 is a pre-existing defect: it fails on the base revision too.", "",
].join("\n");
test("report: PRE-EXISTING (fails identically on the base revision) never affects the verdict and needs the base run as evidence", () => {
  const ok = validateReport(REPORT_WITH_PRE, undefined);
  assert.equal(ok.valid, true, ok.errors.join("\n"));
  assert.equal(ok.computed, "PASS");
  const bad = validateReport(REPORT_WITH_PRE.replace("fails identically on base d6fef45 (npm test -- login, exit 1)", "fails (npm test -- login, exit 1)"), undefined);
  assert.match(bad.errors.join("\n"), /PRE-EXISTING needs the pre-change run/);
});

// A162: every entry point of PLAN.md ## Contracts needs an [invalid-input] scenario naming it.
const EP_MD = PLAN_MD.replace("## Contracts\n\nnone\n", "## Contracts\n\n- `POST /orders` creates an order\n");
const withScenario = (cat, title, exp = "HTTP 400") => BODY.replace("None applicable: trivial", `- QA-3 (AC-1) [${cat}]: ${title}\n  input: a body with 51 items\n  expected: ${exp}\n  execution: auto\n  run: node t`);
const epErr = (body, plan = EP_MD, words) => validatePlan(bound(plan, body), undefined, plan, words).errors.join("\n");
test("plan: an entry point needs an invalid-input scenario naming it (A162)", () => {
  assert.match(epErr(BODY), /no invalid-input scenario for the entry point POST \/orders/);
  assert.equal(epErr(withScenario("invalid-input", "POST /orders with 51 items")), "");
  assert.equal(epErr(withScenario("invalid-input", "too many items", "POST /orders answers 400")), "");
  assert.match(epErr(withScenario("invalid-input", "POST /refunds with 51 items")), /entry point POST \/orders/); // another entry point
  assert.match(epErr(withScenario("concurrency", "POST /orders with 51 items")), /entry point POST \/orders/); // wrong category
  const gone = EP_MD.replace("creates an order", "is removed");
  assert.equal(epErr(BODY, gone), "");
  assert.equal(epErr(BODY, EP_MD, "nomatch"), "");
});
test("the default entry word list equals the config value and validate-plan's (A162)", async () => {
  const cfg = readFileSync(fileURLToPath(new URL("../../control-plane/agents/config.yaml", import.meta.url)), "utf8").match(/^  entry_words: "(.*)"$/m)[1];
  const m = await import(SCRIPT);
  assert.equal(m.ENTRY_WORDS, cfg);
  assert.equal((await import(fileURLToPath(new URL("../../skills/plan-contract/scripts/validate-plan.mjs", import.meta.url)))).ENTRY_WORDS, cfg);
  assert.deepEqual(m.entryPoints(EP_MD), ["POST /orders"]);
});
test("CLI: validate-qa plan --plan refuses a missing invalid-input scenario (A162)", () => {
  const d = tempDir("qaep-"); writeFileSync(join(d, "P.md"), EP_MD); writeFileSync(join(d, "Q.md"), bound(EP_MD, BODY));
  const run = (...a) => spawnSync(process.execPath, [SCRIPT, "plan", join(d, "Q.md"), "--plan", join(d, "P.md"), ...a], { encoding: "utf8" });
  assert.equal(run().status, 1); assert.match(run().stderr, /invalid-input scenario for the entry point POST \/orders/);
  assert.equal(run("--entry-words", "nomatch").status, 0);
});
// A162: the validator reads validation.* from the project's config (three directories up from --plan, then cwd).
test("CLI: a project-tuned validation.entry_words is honoured without a flag; --entry-words overrides it (A162)", () => {
  const d = tempDir("qatune-"); const rd = join(d, ".agents/runs/T-1"); mkdirSync(rd, { recursive: true });
  writeFileSync(join(d, ".agents/config.yaml"), 'validation:\n  entry_words: "nightly +runner"\n');
  const plan = EP_MD.replace("`POST /orders` creates an order", "`nightly runner` accepts a payload");
  writeFileSync(join(rd, "P.md"), plan); writeFileSync(join(rd, "Q.md"), bound(plan, BODY));
  const run = (...a) => spawnSync(process.execPath, [SCRIPT, "plan", join(rd, "Q.md"), "--plan", join(rd, "P.md"), ...a], { encoding: "utf8", cwd: tmpdir() });
  assert.equal(run().status, 1); assert.match(run().stderr, /invalid-input scenario for the entry point nightly runner/);
  assert.equal(run("--entry-words", "nomatch").status, 0);
  writeFileSync(join(rd, "P.md"), EP_MD); writeFileSync(join(rd, "Q.md"), bound(EP_MD, BODY));
  assert.equal(run().status, 0, run().stderr); // POST is not an entry word of the tuned project
});
test("a backslash entry name matches its scenario (A162)", () => {
  const plan = EP_MD.replace("`POST /orders` creates an order", "`GET /u/\\d+` takes a query parameter");
  assert.match(epErr(BODY, plan), /entry point GET \/u\/\\d\+/);
  assert.equal(epErr(withScenario("invalid-input", "GET /u/\\d+ with letters"), plan), "");
});

test("ids: QA-n and AC-n are one identity in any case and with leading zeros", () => {
  const lower = PLAN.replace(/QA-(\d)/g, "qa-0$1").replace(/\(AC-/g, "(ac-");
  assert.equal(validatePlan(lower, TASK).valid, true, perr(lower, TASK));
  assert.equal(validatePlan(PLAN, TASK.replace(/AC-(\d)/g, "ac-0$1")).valid, true, perr(PLAN, TASK.replace(/AC-(\d)/g, "ac-0$1")));
});

// A202 (item 17): the one place for what the user must eyeball.
test("report: Human checks is optional, at most three items or None., copied by script elsewhere", () => {
  const withHc = (hc) => report(PLAN).replace("## Failures", `## Human checks\n${hc}\n\n## Failures`);
  const e = (hc) => validateReport(withHc(hc), PLAN);
  assert.equal(e("\nNone.").valid, true, e("\nNone.").errors.join());
  assert.equal(e("\n- The error text reads naturally\n- The empty state looks balanced").valid, true);
  assert.match(e("\n- a\n- b\n- c\n- d").errors.join(), /at most 3/);
  assert.match(e("\nsomething free-form").errors.join(), /Human checks/);
  assert.match(e("\n- " + "x".repeat(170)).errors.join(), /over 160/);
  assert.equal(validateReport(report(PLAN), PLAN).valid, true, "old reports without the section stay valid");
});

// A visual acceptance criterion is measured in a browser, not with a unit test that counts characters.
test("skill text: visual criteria are executed by browser measurement (visual-proof)", () => {
  const skill = readFileSync(fileURLToPath(new URL("../../skills/qa-plan/SKILL.md", import.meta.url)), "utf8");
  const refs = readFileSync(fileURLToPath(new URL("../../skills/qa-plan/references/SCENARIOS.md", import.meta.url)), "utf8");
  assert.match(skill, /visual criterion \(layout, overflow[^)]*\): measure it in a browser \(`visual-proof`\), never with a test that counts characters/);
  assert.match(refs, /executed by browser measurement with the `visual-proof` skill/);
});

// Issue 265, AC-8 (A273): the QA plan restates the test kinds and budgets of the plan it is derived from.
const BUDGET_PLAN = "---\nscope:\n  - path: a.js\n    criteria: [AC-1, AC-2]\n---\n\n# Plan: T-1\n\n## Tests\n\n- AC-1: `a.test.js` \"x\" (test_kind: unit)\n- AC-2: `b.test.js` \"y\" (test_kind: integration)\n\n## Test budgets\n\n- unit: test 200 ms; suite 5000 ms\n- integration: default\n";
const KINDS = "\n## Test kinds and budgets\n\n- unit: test 200 ms; suite 5000 ms\n- integration: default\n";
const withKinds = (k) => `${PLAN.replace(/\n## Regression surface/, `${k}\n## Regression surface`)}`;
const withHash = (t) => t.replace("# QA plan: T-1\n", `# QA plan: T-1\n\nPlan sha256: ${sha256(BUDGET_PLAN)}\n`);
const kerr = (t, planMd = BUDGET_PLAN) => validatePlan(withHash(t), TASK, planMd).errors.join("\n");
test("AC-8: a QA plan restating the plan's kinds and budgets is accepted", () => assert.equal(kerr(withKinds(KINDS)), ""));
test("AC-8: a plan that has test budgets needs the QA plan section", () => assert.match(kerr(PLAN), /missing section "## Test kinds and budgets"/));
test("AC-8: a kind or budget that differs from the plan is an error", () => {
  assert.match(kerr(withKinds(KINDS.replace("test 200 ms", "test 900 ms"))), /unit: the budget differs from PLAN\.md/);
  assert.match(kerr(withKinds(KINDS.replace("- integration: default\n", ""))), /integration: .*PLAN\.md/);
  assert.match(kerr(withKinds(`${KINDS}- e2e: default\n`)), /e2e: .*not a test kind of PLAN\.md/);
  assert.match(kerr(withKinds(KINDS.replace("- unit:", "- smoke:"))), /unknown test kind smoke/);
});
test("AC-8: a plan without budgets does not ask for the section, and a section given alone is checked for its format", () => {
  const old = "---\nscope:\n  - path: a.js\n    criteria: [AC-1, AC-2]\n---\n\n# Plan: T-1\n\n## Tests\n\n- AC-1: `a.test.js` \"x\"\n";
  const t = PLAN.replace("# QA plan: T-1\n", `# QA plan: T-1\n\nPlan sha256: ${sha256(old)}\n`);
  assert.equal(validatePlan(t, TASK, old).errors.join("\n"), "");
  const bad = withKinds("\n## Test kinds and budgets\n\n- unit: test fast; suite slow\n");
  assert.match(validatePlan(bad, TASK).errors.join("\n"), /unit: budget line/);
});
test("AC-8: a QA budget line over 4096 characters is refused", () => {
  assert.match(kerr(withKinds(`\n## Test kinds and budgets\n\n- unit: ${"x ".repeat(3000)}\n- integration: default\n`)), /longer than 4096/);
});

// A428 (issue 422 AC-3, AC-5): `stage: post-delivery` marks a scenario observed only on the delivery pull request; it is reported `pending-delivery` and never decides the verdict.
const POST = PLAN.replace("  input: 3 failures then a correct password\n  expected: next failure count is 1\n  execution: auto\n  run: `curl` sequence in a scratch worktree",
  "  input: a re-run of the delivery pull request's CI\n  expected: the log holds `failure count: 1`\n  execution: auto\n  run: gh run view RUN_ID --log\n  stage: post-delivery");
const POST_TASK = "## Acceptance criteria\n- AC-1: returns 429\n- AC-2: resets counter, read in the log of a re-run of the delivery pull request\n";
test("A428: a post-delivery scenario needs a criterion that names the delivery pull request, and the one stage value", () => {
  assert.equal(perr(POST, POST_TASK), "");
  assert.match(perr(POST, TASK), /QA-2 is stage: post-delivery, but AC-2 does not name the delivery pull request/);
  assert.match(perr(POST.replace("stage: post-delivery", "stage: later"), POST_TASK), /QA-2: stage must be post-delivery, got "later"/);
  assert.deepEqual(validatePlan(POST, POST_TASK).postDelivery, ["QA-2"]);
  // fix round 1: the scenario's own input: or run: line names the delivery pull request's CI, expected: quotes the log text, no adversarial category
  assert.match(perr(POST.replace("a re-run of the delivery pull request's CI", "a re-run").replace("gh run view RUN_ID --log", "node t"), POST_TASK), /QA-2: marked post-delivery, but neither its input: nor its run: line names the delivery pull request's CI/);
  assert.match(perr(POST.replace("`failure count: 1`", "a count of 1"), POST_TASK), /QA-2: marked post-delivery, but its expected: line quotes no log text/);
  assert.equal(perr(POST.replace("stage: post-delivery", "stage:post-delivery"), POST_TASK), "", "no space after the colon is the same mark");
  assert.deepEqual(validatePlan(POST.replace("\n  stage: post-delivery", "\n\n<!-- c -->\n  stage: post-delivery"), POST_TASK).postDelivery, ["QA-2"], "a blank and a comment line before it");
});
test("A428: the report lists a post-delivery scenario as pending-delivery; it never decides the verdict; only such a scenario may be pending", () => {
  const sc = (two) => `- QA-1: PASS — got 429 (\`npm test -- login\`, exit 0)\n- QA-2: ${two}\n- QA-3: PASS — 15 of 20 answered 429`;
  const ok = validateReport(report(POST, { scenarios: sc("pending-delivery — checked by proofline merge on the delivery pull request") }), POST);
  assert.equal(ok.valid, true, ok.errors.join("\n"));
  assert.equal(ok.computed, "PASS");
  assert.match(validateReport(report(POST, { scenarios: sc("PASS — counter was 1") }), POST).errors.join("\n"), /QA-2 is stage: post-delivery: it is observed on the delivery pull request and reported as "pending-delivery", not PASS/);
  assert.match(validateReport(report(PLAN, { scenarios: sc("pending-delivery — later") }), PLAN).errors.join("\n"), /QA-2 is not stage: post-delivery; "pending-delivery" is only for such a scenario/);
});

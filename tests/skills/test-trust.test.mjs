import { tempDir } from '../lib/tempdir.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { validate, missingEvidence, checkConsistency, checkClaims, checkWarnings } from "../../skills/test-trust/scripts/validate-findings.mjs";
import { thresholds, computeGate, minMutants } from "../../skills/test-trust/scripts/gate.mjs";

const SCRIPT = new URL("../../skills/test-trust/scripts/validate-findings.mjs", import.meta.url).pathname;
const schema = JSON.parse(readFileSync(new URL("../../skills/test-trust/schema/findings.schema.json", import.meta.url)));

const hollow = () => ({
  id: "F001", kind: "hollow", verdict: "confirmed", source_commit: "abc123",
  test: { file: "billing/refund_test.go", name: "TestRefund" },
  evidence: [{ path: "evidence/hollow-refund-m1.out", command: "go test ./billing -run '^TestRefund$' -count=1" }],
  observed: {
    unit: "billing/refund.go:Refund", covering_tests: ["TestRefund"],
    surviving_mutants: [{ diff_path: "evidence/hollow-refund-m1.diff", summary: "return 0" }],
  },
});
const doc = (...findings) => ({ scope: { slug: "billing", paths: ["billing/"], commit: "abc123" }, findings });

test("valid document passes", () => {
  assert.deepEqual(validate(schema, doc(hollow())), []);
});

test("needs_validation requires missing, others forbid it", () => {
  assert.match(validate(schema, doc({ ...hollow(), verdict: "needs_validation" })).join(), /missing required "missing"/);
  assert.match(validate(schema, doc({ ...hollow(), verdict: "cleared", missing: "x" })).join(), /missing: not allowed/);
});

test("confirmed flaky needs a pass and a fail", () => {
  const f = { ...hollow(), kind: "flaky_nondeterministic", observed: { passes: 20, fails: 0, runs: 20, stage: "isolated" } };
  assert.match(validate(schema, doc(f)).join(), /fails: less than 1/);
});

test("flaky_unclassified is confirmed with missing, and still needs a pass and a fail", () => {
  const f = {
    ...hollow(), kind: "flaky_unclassified", missing: "single-test selection unsupported",
    observed: { passes: 3, fails: 2, runs: 5, stage: "suite" },
  };
  assert.deepEqual(validate(schema, doc(f)), []);
  const { missing, ...noMissing } = f;
  assert.match(validate(schema, doc(noMissing)).join(), /missing required "missing"/);
  assert.match(validate(schema, doc({ ...f, observed: { passes: 5, fails: 0, runs: 5, stage: "suite" } })).join(), /fails: less than 1/);
});

test("confirmed needs evidence; hollow needs a survivor", () => {
  assert.match(validate(schema, doc({ ...hollow(), evidence: [] })).join(), /at least 1/);
  const h = hollow(); h.observed.surviving_mutants = [];
  assert.match(validate(schema, doc(h)).join(), /surviving_mutants: needs at least 1/);
});

test("CLI checks evidence files exist", () => {
  const dir = tempDir("tt-");
  const file = join(dir, "findings.json");
  writeFileSync(file, JSON.stringify(doc(hollow())));
  assert.equal(missingEvidence(doc(hollow()), dir).length, 2);
  assert.throws(() => execFileSync("node", [SCRIPT, file], { stdio: "pipe" }), (e) => e.status === 1);
  mkdirSync(join(dir, "evidence"));
  writeFileSync(join(dir, "evidence/hollow-refund-m1.out"), "");
  writeFileSync(join(dir, "evidence/hollow-refund-m1.diff"), "");
  assert.match(execFileSync("node", [SCRIPT, file]).toString(), /^VALID/);
});

test("absolute and parent-relative evidence paths escape the output folder", () => {
  const dir = tempDir("tt-");
  const f = hollow();
  f.evidence = [{ path: "/etc/hosts" }, { path: "../../etc/hosts" }];
  f.observed.surviving_mutants = [{ diff_path: "/etc/hosts" }, { diff_path: "../../etc/hosts" }];
  const errors = missingEvidence(doc(f), dir);
  assert.equal(errors.length, 4);
  assert.ok(errors.every((error) => error.includes("escapes the output folder")));
});

// ---- proofline extensions: diff mode, gate, thresholds, pruned evidence ----

const GATE = new URL("../../skills/test-trust/scripts/gate.mjs", import.meta.url).pathname;
const flaky = () => ({
  id: "F002", kind: "flaky_nondeterministic", verdict: "confirmed", source_commit: null,
  test: { file: "checkout_test.go", name: "TestBackoff" },
  evidence: [{ path: "evidence/flaky-backoff.out", command: "go test -run '^TestBackoff$' -count=1" }],
  observed: { passes: 3, fails: 2, runs: 5, stage: "isolated" },
});
const slow = (ratio = 40) => ({
  id: "F003", kind: "slow", verdict: "confirmed", source_commit: null,
  test: { file: "checkout_test.go", name: "TestReconcile" },
  evidence: [{ path: "evidence/slow.out", command: "go test -json" }],
  observed: { mean_ms: 1000, runs_ms: [1000, 1001], median_ms: 25, ratio_to_median: ratio, share_of_total: 0.9 },
});
const diffDoc = (gate, ...findings) => ({
  mode: "diff", fingerprint: "a".repeat(40), evidence_pruned: true, gate,
  scope: {
    slug: "diff", paths: ["."], commit: "abc123",
    diff: {
      base: "abc123", thresholds: { repeat: 5, mutation_budget: 20, slow_ratio: 3 },
      changed_units: ["shop.go:NormalizeEmail"], tests: ["TestNormalizeEmail", "TestBackoff"], mutants_run: 4, not_examined: [],
    },
  },
  findings,
});
const diffErrors = (d) => [...validate(schema, d), ...checkConsistency(d)].join("\n");

test("full mode documents stay valid without mode, gate or diff scope", () => {
  assert.deepEqual(validate(schema, doc(hollow())), []);
  assert.deepEqual(checkConsistency(doc(hollow())), []);
  assert.deepEqual(validate(schema, { ...doc(hollow()), mode: "full" }), []);
});

test("gate: confirmed flaky or hollow fails; slow, needs_validation and cleared never do", () => {
  assert.deepEqual(computeGate([flaky()]), { result: "FAIL", failing: ["F002"] });
  assert.deepEqual(computeGate([hollow()]), { result: "FAIL", failing: ["F001"] });
  assert.deepEqual(computeGate([{ ...flaky(), kind: "flaky_unclassified" }]).result, "FAIL");
  assert.deepEqual(computeGate([slow(), { ...hollow(), verdict: "needs_validation" }, { ...flaky(), verdict: "cleared" }]), { result: "PASS", failing: [] });
  assert.deepEqual(computeGate([]), { result: "PASS", failing: [] });
});

test("diff document with a correct gate passes; PASS with only a slow finding passes", () => {
  const h = { ...hollow(), observed: { ...hollow().observed, unit: "shop.go:NormalizeEmail" } };
  assert.equal(diffErrors(diffDoc({ result: "FAIL", failing: ["F001", "F002"] }, h, flaky())), "");
  assert.equal(diffErrors(diffDoc({ result: "PASS", failing: [] }, slow())), "");
});

test("a hand-written gate that disagrees with the rule is rejected", () => {
  assert.match(diffErrors(diffDoc({ result: "PASS", failing: [] }, flaky())), /gate\.result is PASS but the rule computes FAIL/);
  assert.match(diffErrors(diffDoc({ result: "FAIL", failing: [] }, flaky())), /gate\.failing must list exactly/);
  assert.match(diffErrors(diffDoc({ result: "FAIL", failing: ["F003"] }, slow())), /gate\.result is FAIL but the rule computes PASS/);
});

test("diff mode requires gate, fingerprint and scope.diff; full mode forbids gate and scope.diff", () => {
  const d = diffDoc({ result: "PASS", failing: [] });
  const { gate, ...noGate } = d;
  assert.match(diffErrors(noGate), /missing required "gate"/);
  const { fingerprint, ...noFp } = d;
  assert.match(diffErrors(noFp), /missing required "fingerprint"/);
  const noDiff = structuredClone(d); delete noDiff.scope.diff;
  assert.match(diffErrors(noDiff), /missing required "diff"/);
  assert.match(diffErrors({ ...doc(hollow()), gate }), /gate: not allowed/);
  const full = doc(hollow()); full.scope.diff = d.scope.diff;
  assert.match(diffErrors(full), /diff: not allowed/);
});

test("diff mode: hollow only on changed units, mutants within budget, slow above slow_ratio", () => {
  assert.match(diffErrors(diffDoc({ result: "FAIL", failing: ["F001"] }, hollow())), /not a changed unit/);
  for (const n of [21, 22, 59]) {
    const over = diffDoc({ result: "PASS", failing: [] }); over.scope.diff.mutants_run = n;
    assert.match(diffErrors(over), new RegExp(`mutants_run ${n} exceeds mutation_budget 20`));
  }
  const at = diffDoc({ result: "PASS", failing: [] }); at.scope.diff.mutants_run = 20;
  assert.equal(diffErrors(at), "", "exactly the budget passes");
  assert.match(diffErrors(diffDoc({ result: "PASS", failing: [] }, slow(2))), /does not exceed slow_ratio 3/);
});

test("diff mode rejects out-of-range thresholds and carried_forward findings", () => {
  const d = diffDoc({ result: "PASS", failing: [] }); d.scope.diff.thresholds.repeat = 1;
  assert.match(diffErrors(d), /repeat: less than 2/);
  const e = diffDoc({ result: "PASS", failing: [] }); e.scope.diff.thresholds.slow_ratio = 1;
  assert.match(diffErrors(e), /slow_ratio: not greater than 1/);
  assert.match(diffErrors(diffDoc({ result: "FAIL", failing: ["F002"] }, { ...flaky(), carried_forward: true })), /carried_forward is not allowed/);
});

test("duplicate finding ids are rejected in every mode", () => {
  assert.match(checkConsistency(doc(hollow(), hollow())).join(), /F001: duplicate finding id/);
});

test("thresholds: defaults without a config, values from the test_trust block, invalid values fall back", () => {
  assert.deepEqual(thresholds(""), { repeat: 5, mutation_budget: 20, slow_ratio: 3, notes: [] });
  const yaml = "canonical_branch: main\ntest_trust:\n  repeat: 8   # more runs\n  mutation_budget: 12\n  slow_ratio: 2.5\nbudgets:\n  repeat: 99\n";
  assert.deepEqual(thresholds(yaml), { repeat: 8, mutation_budget: 12, slow_ratio: 2.5, notes: [] });
  const bad = thresholds("test_trust:\n  repeat: 1\n  mutation_budget: lots\n  slow_ratio: 1\n");
  assert.deepEqual([bad.repeat, bad.mutation_budget, bad.slow_ratio], [5, 20, 3]);
  assert.equal(bad.notes.length, 3);
  assert.deepEqual(thresholds("test_trust:\n  repeat: 4\n").mutation_budget, 20);
});

test("gate.mjs CLI: thresholds from a file, gate exit codes, usage error", () => {
  const dir = tempDir("tt-gate-");
  const cfg = join(dir, "config.yaml");
  writeFileSync(cfg, "test_trust:\n  repeat: 7\n");
  assert.equal(execFileSync("node", [GATE, "thresholds", cfg]).toString(), "repeat=7\nmutation_budget=20\nslow_ratio=3\n");
  assert.equal(execFileSync("node", [GATE, "thresholds", join(dir, "absent.yaml")]).toString(), "repeat=5\nmutation_budget=20\nslow_ratio=3\n");
  const pass = join(dir, "pass.json"), fail = join(dir, "fail.json");
  writeFileSync(pass, JSON.stringify(doc(slow())));
  writeFileSync(fail, JSON.stringify(doc(flaky())));
  assert.equal(execFileSync("node", [GATE, "gate", pass]).toString().trim(), "PASS");
  assert.throws(() => execFileSync("node", [GATE, "gate", fail], { stdio: "pipe" }), (e) => e.status === 1 && /FAIL F002/.test(e.stdout.toString()));
  assert.throws(() => execFileSync("node", [GATE], { stdio: "pipe" }), (e) => e.status === 2);
});

test("evidence_pruned skips the existence check but still rejects escaping paths", () => {
  const dir = tempDir("tt-");
  const d = { ...doc(hollow()), evidence_pruned: true };
  assert.deepEqual(missingEvidence(d, dir), []);
  const f = hollow(); f.evidence = [{ path: "../../etc/hosts", command: "x" }];
  assert.match(missingEvidence({ ...d, findings: [f] }, dir).join(), /escapes the output folder/);
  assert.equal(missingEvidence(doc(hollow()), dir).length, 2);
});

test("validator CLI rejects a diff document whose gate was edited, and runs through a symlinked skill folder", () => {
  const dir = tempDir("tt-");
  const file = join(dir, "findings.json");
  writeFileSync(file, JSON.stringify(diffDoc({ result: "PASS", failing: [] }, flaky())));
  const r = spawnSync("node", [SCRIPT, file], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /gate\.result is PASS but the rule computes FAIL/);
  writeFileSync(file, JSON.stringify(diffDoc({ result: "FAIL", failing: ["F002"] }, flaky())));
  const link = join(tempDir("tt-link-"), "skill");
  symlinkSync(new URL("../../skills/test-trust", import.meta.url).pathname, link);
  const ok = spawnSync("node", [join(link, "scripts", "validate-findings.mjs"), file], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^VALID/);
});

test("the schema declares the diff-mode fields", () => {
  assert.deepEqual(schema.properties.mode.enum, ["full", "diff"]);
  assert.ok(schema.properties.gate && schema.properties.evidence_pruned && schema.properties.fingerprint);
  assert.ok(schema.properties.scope.properties.diff.required.includes("thresholds"));
});

test("run output dirs: tests/ for the gate, qa/ for the QA role (never a gate artifact)", () => {
  const md = readFileSync(new URL("../../skills/test-trust/SKILL.md", import.meta.url), "utf8");
  assert.match(md, /reviews\/test-trust\/tests\//);
  assert.match(md, /reviews\/test-trust\/qa\/[^\n]*never a gate artifact/);
  assert.match(md, /ARTIFACT: reviews\/test-trust\/tests\/REPORT\.md/);
  assert.doesNotMatch(md, /ARTIFACT: reviews\/test-trust\/REPORT\.md/);
});

// ---- fix round 2: quoted config numbers, result contract, QA use ----

test("thresholds: quoted numbers in config are parsed (repeat: \"7\", 'mutation_budget': '9')", () => {
  const t = thresholds('test_trust:\n  repeat: "7"\n  mutation_budget: \'9\'\n  slow_ratio: "2.5"   # quoted\n');
  assert.deepEqual(t, { repeat: 7, mutation_budget: 9, slow_ratio: 2.5, notes: [] });
  const bad = thresholds('test_trust:\n  repeat: "1"\n  mutation_budget: "lots"\n  slow_ratio: "1"\n');
  assert.deepEqual([bad.repeat, bad.mutation_budget, bad.slow_ratio], [5, 20, 3]);
  assert.equal(bad.notes.length, 3);
  assert.equal(thresholds('test_trust:\n  repeat: "7\n').repeat, 5); // an unbalanced quote is invalid, not parsed
});

test("gate.mjs CLI prints quoted thresholds", () => {
  const dir = tempDir("tt-q-");
  const cfg = join(dir, "config.yaml");
  writeFileSync(cfg, 'test_trust:\n  repeat: "7"\n');
  const gate = new URL("../../skills/test-trust/scripts/gate.mjs", import.meta.url).pathname;
  assert.equal(execFileSync("node", [gate, "thresholds", cfg]).toString(), "repeat=7\nmutation_budget=20\nslow_ratio=3\n");
});

test("SKILL.md result contract: REVIEW_TESTS rows, blocking|info, PASS|FAIL|BLOCKED, QA use has no result of its own", () => {
  const md = readFileSync(new URL("../../skills/test-trust/SKILL.md", import.meta.url), "utf8");
  const i = md.indexOf("## Result in a run");
  const res = md.slice(i);
  assert.match(res, /^FOCUS: tests$/m);
  assert.match(res, /^RESULT: PASS \| FAIL \| BLOCKED$/m);
  assert.doesNotMatch(res, /^QUESTIONS:/m);
  const rows = [...res.matchAll(/^\| (\S+) \| (\S+) \|/gm)].map((m) => [m[1], m[2]]).filter(([id]) => id !== "id");
  assert.ok(rows.length >= 2);
  for (const [id, sev] of rows) { assert.match(id, /^REVIEW_TESTS-\d+$/); assert.match(sev, /^(blocking|info)$/); }
  assert.match(res, /F002: flaky_nondeterministic/); // internal id inside the finding text
  assert.match(res, /never `NEEDS_INPUT` or `DONE`/);
  assert.match(md, /\*\*QA use\*\*[^\n]*no result header[^\n]*no `FOCUS` and no `RESULT` of its own[^\n]*QA_REPORT\.md/);
  assert.match(res, /In the QA use there is no such message/);
  const noShared = md.replace(/<!-- proofline:shared-rules:begin[\s\S]*?shared-rules:end -->/, "");
  assert.doesNotMatch(noShared, /becomes `RESULT: NEEDS_INPUT`|is `NEEDS_INPUT` inside a run|`NEEDS_INPUT` with the estimate/);
  assert.match(readFileSync(new URL("../../skills/test-trust/references/DIFF.md", import.meta.url), "utf8"), /first-build failure is `BLOCKED` inside a run/);
});

// ---- A59: claim mutants (the named test must observe its criterion) ----
const withClaims = (claims, gate = { result: "PASS", failing: [] }) => {
  const d = diffDoc(gate);
  d.scope.diff.claims = claims;
  return d;
};
const PLAN_TESTS = "# Plan\n\n## Tests\n\n- AC-8: `tests/tags.test.js` \"deleting a book removes its tag links\"\n- AC-2: `tests/tags.test.js` \"filters by tag\"\n\n## Verification commands\n\n- npm test\n";
const claim = (ac, over = {}) => ({ ac, test: "t", mutant: "drops the cascade without an error", outcome: "killed", failure: "assertion", killed_by: ["tests/tags.test.js: t"], ...over });
test("claims: the schema accepts them and every proven claim passes", () => {
  const d = withClaims([claim("AC-8"), claim("AC-2")]);
  assert.deepEqual(validate(schema, d), []);
  assert.deepEqual(checkClaims(d, PLAN_TESTS), []);
});
test("claims: a kill by an error is not a kill, and an unproven claim needs a failing gate", () => {
  const byError = withClaims([claim("AC-8", { failure: "error" }), claim("AC-2")]);
  assert.match(checkClaims(byError, PLAN_TESTS).join("\n"), /AC-8: a kill by error is not a kill of the claim/);
  const survived = withClaims([claim("AC-8", { outcome: "survived", failure: "none", killed_by: [] }), claim("AC-2")]);
  assert.match(checkClaims(survived, PLAN_TESTS).join("\n"), /AC-8: the claim is not proven/);
  const failed = withClaims([claim("AC-8", { outcome: "survived", failure: "none", killed_by: [] }), claim("AC-2")], { result: "FAIL", failing: ["F004"] });
  assert.deepEqual(checkClaims(failed, PLAN_TESTS), []);
});
test("claims: every criterion of PLAN ## Tests needs a claim", () => {
  const d = withClaims([claim("AC-2")]);
  assert.match(checkClaims(d, PLAN_TESTS).join("\n"), /AC-8: PLAN ## Tests names a test for it but findings.json has no claim mutant/);
  assert.deepEqual(checkClaims(d, undefined), []);
});

// The evidence run: 33 criteria in PLAN ## Tests against mutation_budget 20 blocked REVIEW_TESTS twice.
test("mutation_budget: never below one mutant per criterion (validator and thresholds CLI)", () => {
  const acs = Array.from({ length: 33 }, (_, i) => `- AC-${i + 1}: \`t.test.js\` "t${i + 1}"`).join("\n");
  const plan = `## Tests\n\n${acs}\n\n## Verification commands\n\n- npm test\n`;
  assert.equal(minMutants(plan), 33);
  const d = withClaims(Array.from({ length: 33 }, (_, i) => claim(`AC-${i + 1}`)));
  assert.match(checkClaims(d, plan).join("\n"), /mutation_budget 20 is below the 33 criteria/);
  const run = tempDir("tt-run-");
  writeFileSync(join(run, "PLAN.md"), plan);
  const out = (...a) => execFileSync("node", [GATE, "thresholds", join(run, "none.yaml"), ...a], { stdio: ["ignore", "pipe", "ignore"] }).toString();
  assert.match(out(run), /mutation_budget=33\n/);
  writeFileSync(join(run, "mutation_budget"), "40\n");
  assert.match(out(run), /mutation_budget=33\n/, "an override file without its ledger row is ignored");
  writeFileSync(join(run, "LEDGER.log"), "seq=9 prev=x event=raise-budget role=lead from=- to=- digest=x ts=t epoch=1 detail=test_trust.mutation_budget 40 for this run, approval 001\n");
  assert.match(out(run), /mutation_budget=40\n/);
  writeFileSync(join(run, "mutation_budget"), "040\n");
  assert.match(out(run), /mutation_budget=40\n/, "a leading zero is the same number as the ledger row's");
  assert.match(out(), /mutation_budget=20\n/);
});

// Reviewers ran 22 to 59 mutants against a budget of 20: the budget is a cap enforced by a counter, not a sentence in the prose.
const GATE_PATH = new URL("../../skills/test-trust/scripts/gate.mjs", import.meta.url).pathname;
test("mutant: the counter allows exactly mutation_budget mutants and refuses the rest", () => {
  const dir = tempDir("tt-mut-");
  const cfg = join(dir, "config.yaml"); writeFileSync(cfg, "test_trust:\n  mutation_budget: 3\n");
  const count = join(dir, "reviews", "mutants.count");
  const ask = () => spawnSync("node", [GATE_PATH, "mutant", count, cfg], { encoding: "utf8" });
  const answers = Array.from({ length: 59 }, ask);
  assert.equal(answers.filter((r) => r.status === 0).length, 3, "only the budget's worth of mutants is allowed, however many are asked");
  assert.match(answers[0].stdout, /^OK 1\/3/);
  assert.match(answers[2].stdout, /^OK 3\/3/);
  assert.equal(answers[3].status, 1);
  assert.match(answers[3].stdout, /^REFUSED 3\/3/);
  assert.equal(readFileSync(count, "utf8").trim(), "3", "a refused call does not move the count");
});
test("mutant: the cap follows the run's floor (one mutant per criterion) when a run directory is given", () => {
  const run = tempDir("tt-mutrun-");
  const acs = Array.from({ length: 25 }, (_, i) => `- AC-${i + 1}: \`t.test.js\` "t${i + 1}"`).join("\n");
  writeFileSync(join(run, "PLAN.md"), `## Tests\n\n${acs}\n\n## Verification commands\n\n- npm test\n`);
  const count = join(run, "mutants.count");
  const ok = Array.from({ length: 30 }, () => spawnSync("node", [GATE_PATH, "mutant", count, join(run, "none.yaml"), run], { encoding: "utf8" })).filter((r) => r.status === 0).length;
  assert.equal(ok, 25);
});

// ---- A402 (issue 394): claim mutants judged by the mapped files, the time cap's not-mutated list, the stage order ----
const PLAN_402 = "# Plan\n\n## Tests\n\n- AC-3: `tests/docs-nav.test.mjs` \"lists every skill\"\n- AC-5: `tests/browser/docs-layout.mjs` \"keeps the sidebar\"\n- AC-7: the layout survives a reload\n\n## Verification commands\n\n- npm test\n";
const narrow = (ac, file, over = {}) => claim(ac, { files: [file], command: `node --test ${file}`, killed_by: [`${file}: the named test`], ...over });
test("A402 AC-1: a claim names the files PLAN ## Tests maps to its criterion and the command that ran only them; a whole-suite claim needs a reason", () => {
  const ok = withClaims([narrow("AC-5", "tests/browser/docs-layout.mjs"), narrow("AC-3", "tests/docs-nav.test.mjs"),
    claim("AC-7", { scope: "full-suite", command: "npm test", reason: "AC-7 names no test file in PLAN ## Tests" })]);
  assert.deepEqual(validate(schema, ok), [], "the schema accepts files, command, scope and reason");
  assert.deepEqual(checkClaims(ok, PLAN_402), []);
  const errs = (c) => checkClaims(withClaims([c, narrow("AC-3", "tests/docs-nav.test.mjs"), claim("AC-7", { scope: "full-suite", reason: "AC-7 names no test file" })]), PLAN_402).join("\n");
  assert.match(errs(narrow("AC-5", "tests/docs-nav.test.mjs")), /AC-5: tests\/docs-nav\.test\.mjs is not a file PLAN ## Tests maps to AC-5 \(tests\/browser\/docs-layout\.mjs\)/);
  assert.match(errs(narrow("AC-5", "tests/browser/docs-layout.mjs", { command: "npm test" })), /AC-5: the command does not name tests\/browser\/docs-layout\.mjs/);
  assert.match(errs(narrow("AC-5", "tests/browser/docs-layout.mjs", { killed_by: ["tests/docs-nav.test.mjs: lists every skill"] })), /AC-5: killed_by names no test of its files/);
  assert.match(errs(narrow("AC-5", "tests/browser/docs-layout.mjs", { command: undefined })), /AC-5: a claim with files names the command/);
  const noReason = checkClaims(withClaims([narrow("AC-5", "tests/browser/docs-layout.mjs"), narrow("AC-3", "tests/docs-nav.test.mjs"), claim("AC-7", { scope: "full-suite", command: "npm test" })]), PLAN_402).join("\n");
  assert.match(noReason, /AC-7: a whole-suite claim \(scope full-suite\) needs "reason"/);
  // once a review uses the narrow form, every claim must: a bare claim beside it is refused naming its criterion, and so is its kill by an unnamed test
  const mixed = checkClaims(withClaims([narrow("AC-5", "tests/browser/docs-layout.mjs"), claim("AC-3"), claim("AC-7", { scope: "full-suite", reason: "AC-7 names no test file" })]), PLAN_402).join("\n");
  assert.match(mixed, /AC-3: a claim names the files PLAN ## Tests maps to it and the command that ran them/);
  assert.match(mixed, /AC-3: killed_by names no test of its files/);
  // the older form (no narrow field anywhere): with the plan, a kill counts only by the test the plan quotes for the criterion or a test of a file it maps to it
  const bare = (k) => checkClaims(withClaims([claim("AC-3", { killed_by: [k] })]), "## Tests\n\n- AC-3: `tests/docs-nav.test.mjs` \"lists every skill\"\n").join("\n");
  assert.match(bare("tests/other.test.mjs: x"), /AC-3: killed_by names no test of its files \(tests\/docs-nav\.test\.mjs\)/);
  assert.match(bare("tests/other.test.mjs: x"), /AC-3: the claim is not proven \(killed, assertion\) but gate\.result is PASS/);
  assert.equal(bare("lists every skill"), "", "the plan's quoted test name kills it");
  assert.equal(bare("tests/docs-nav.test.mjs: lists every skill"), "", "a test of the mapped file kills it");
});

test("A407: with --narrow-claims (a review the control plane dispatched) every claim needs files and command or a reasoned whole-suite scope; without it the older form is read as before", () => {
  const plan = "## Tests\n\n- AC-3: `tests/docs-nav.test.mjs` \"lists every skill\"\n";
  const old = withClaims([claim("AC-3", { killed_by: ["lists every skill"] })]);
  assert.equal(checkClaims(old, plan).join("\n"), "", "a past record in the older form is still read");
  assert.match(checkClaims(old, plan, true).join("\n"), /AC-3: a claim names the files PLAN ## Tests maps to it and the command that ran them/);
  assert.match(checkClaims(withClaims([claim("AC-3", { scope: "full-suite", command: "npm test" })]), plan, true).join("\n"), /AC-3: a whole-suite claim \(scope full-suite\) needs "reason"/);
  assert.equal(checkClaims(withClaims([narrow("AC-3", "tests/docs-nav.test.mjs")]), plan, true).join("\n"), "");
  // the CLI: the same document is VALID without the flag and INVALID with it
  const dir = tempDir("tt-407-");
  writeFileSync(join(dir, "PLAN.md"), plan);
  const file = join(dir, "findings.json");
  writeFileSync(file, JSON.stringify(old));
  assert.equal(spawnSync("node", [SCRIPT, file, "--plan", join(dir, "PLAN.md")], { encoding: "utf8" }).status, 0);
  const r = spawnSync("node", [SCRIPT, file, "--plan", join(dir, "PLAN.md"), "--narrow-claims"], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /AC-3: a claim names the files PLAN ## Tests maps to it/);
});

const cap28 = () => {
  const plan = `## Tests\n\n${Array.from({ length: 28 }, (_, i) => `- AC-${i + 1}: \`tests/f${i % 7}.test.mjs\` "t${i + 1}"`).join("\n")}\n\n## Verification commands\n\n- npm test\n`;
  const d = diffDoc({ result: "FAIL", failing: [] });
  d.scope.diff.thresholds.mutation_budget = 30;
  d.scope.diff.claims = Array.from({ length: 9 }, (_, i) => narrow(`AC-${i + 1}`, `tests/f${i % 7}.test.mjs`));
  d.scope.diff.not_mutated = Array.from({ length: 19 }, (_, i) => ({ ac: `AC-${i + 10}`, reason: "time cap" }));
  return { plan, d };
};
test("A402 AC-2: the minutes cap after 9 of 28 claims: the 19 others listed not mutated (time cap) pass validate-findings --plan, and the gate is FAIL with '19 of 28 criteria not mutated'", () => {
  const dir = tempDir("tt-402-");
  const { plan, d } = cap28();
  writeFileSync(join(dir, "PLAN.md"), plan);
  const file = join(dir, "findings.json");
  writeFileSync(file, JSON.stringify(d));
  assert.match(execFileSync("node", [SCRIPT, file, "--plan", join(dir, "PLAN.md")]).toString(), /^VALID/);
  const g = spawnSync("node", [GATE, "gate", file], { encoding: "utf8" });
  assert.equal(g.status, 1);
  assert.equal(g.stdout.trim(), "FAIL 19 of 28 criteria not mutated (time cap)");
  // today's refusal without the list: 19 criteria with no claim
  const bare = JSON.parse(JSON.stringify(d)); delete bare.scope.diff.not_mutated; bare.gate = { result: "PASS", failing: [] };
  writeFileSync(file, JSON.stringify(bare));
  const r = spawnSync("node", [SCRIPT, file, "--plan", join(dir, "PLAN.md")], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.equal((r.stderr.match(/no claim mutant for it/g) ?? []).length, 19);
  // the list never makes the gate PASS, never stands for every criterion, and holds only criteria of the plan with no claim
  assert.match(diffErrors({ ...d, gate: { result: "PASS", failing: [] } }), /gate\.result is PASS but the rule computes FAIL/);
  const none = JSON.parse(JSON.stringify(d)); none.scope.diff.claims = []; none.scope.diff.not_mutated = Array.from({ length: 28 }, (_, i) => ({ ac: `AC-${i + 1}`, reason: "time cap" }));
  assert.match(checkClaims(none, plan).join("\n"), /no claim mutant was recorded: a result with 0 claims is refused/);
  const spent = JSON.parse(JSON.stringify(none));
  spent.scope.diff.not_mutated = spent.scope.diff.not_mutated.map((entry) => ({ ...entry, reason: "budget" }));
  assert.deepEqual(validate(schema, spent), []);
  assert.deepEqual(checkClaims(spent, plan), []);
  writeFileSync(file, JSON.stringify(spent));
  const capped = spawnSync("node", [GATE, "gate", file], { encoding: "utf8" });
  assert.equal(capped.status, 1);
  assert.equal(capped.stdout.trim(), "FAIL 28 of 28 criteria not mutated (mutation budget)");
  spent.scope.diff.not_mutated[0].reason = "time cap";
  assert.match(checkClaims(spent, plan).join("\n"), /0 claims is refused/);
  const twice = JSON.parse(JSON.stringify(d)); twice.scope.diff.not_mutated.push({ ac: "AC-1", reason: "time cap" });
  assert.match(checkClaims(twice, plan).join("\n"), /AC-1: has a claim and is listed in not_mutated/);
  const other = JSON.parse(JSON.stringify(d)); other.scope.diff.not_mutated[0] = { ac: "AC-99", reason: "time cap" };
  assert.match(checkClaims(other, plan).join("\n"), /AC-99: is not a criterion of PLAN ## Tests/);
  assert.match(validate(schema, { ...d, scope: { ...d.scope, diff: { ...d.scope.diff, not_mutated: [{ ac: "AC-10", reason: "slow" }] } } }).join("\n"), /reason:.*budget/);
  // a claim that survived next to the list needs its own blocking finding: the acceptance of the list never covers it
  const surv = JSON.parse(JSON.stringify(d)); surv.scope.diff.claims[0] = claim("AC-1", { outcome: "survived", failure: "none", killed_by: [] });
  assert.match(checkClaims(surv, plan).join("\n"), /AC-1: the claim is not proven \(survived, none\) and no finding fails the gate/);
  const byError = JSON.parse(JSON.stringify(d)); byError.scope.diff.claims[0] = narrow("AC-1", "tests/f0.test.mjs", { failure: "error" });
  const be = checkClaims(byError, plan).join("\n");
  assert.match(be, /AC-1: a kill by error is not a kill of the claim/);
  assert.match(be, /AC-1: the claim is not proven \(killed, error\) and no finding fails the gate/);
  // gate.failing must hold a confirmed hollow finding of the claim's OWN test: one for a different test, or a finding of another kind, does not carry it
  const NOT_OWN = /AC-1: the claim is not proven \(survived, none\) and no finding fails the gate for its test/;
  const withF = (findings, failing) => ({ ...JSON.parse(JSON.stringify(surv)), findings, gate: { result: "FAIL", failing } });
  assert.match(checkClaims(withF([hollow()], ["F001"]), plan).join("\n"), NOT_OWN, "a confirmed hollow finding of another test (TestRefund)");
  assert.match(checkClaims(withF([flaky()], [flaky().id]), plan).join("\n"), NOT_OWN, "a confirmed flaky finding (not hollow)");
  assert.doesNotMatch(checkClaims(withF([{ ...hollow(), test: { file: "tests/f0.test.mjs", name: "t" } }], ["F001"]), plan).join("\n"), NOT_OWN, "its own hollow finding carries it");
});

test("A402 AC-5: DIFF.md runs the claim mutants first, then unit mutants, repeats, timing runs of unrecorded tests only, and the diff reading last", () => {
  const md = readFileSync(new URL("../../skills/test-trust/references/DIFF.md", import.meta.url), "utf8");
  const order = /## 2a\. Order of the stages \(A402\)\n\n[^\n]*\n\n1\. \*\*Claim mutants\*\*[^\n]*\n2\. \*\*Unit mutants\*\*[^\n]*\n3\. \*\*Isolated repeats\*\*[^\n]*\n4\. \*\*Timing runs\*\*: only the tests with no recorded duration, once each, last\.\n5\. \*\*Diff reading\*\*/;
  assert.match(md, order);
  assert.match(md, /a test whose duration is recorded is \*\*not run again to be timed\*\* \(the ledger shows `timing runs: 0` for it\)/);
  assert.match(md, /Run \*\*only the test files the plan maps to that criterion\*\*/);
  assert.match(readFileSync(new URL("../../skills/test-trust/references/HOLLOW.md", import.meta.url), "utf8"), /minutes of mutant work in the tests reviewer's own dispatches of this loop/);
});

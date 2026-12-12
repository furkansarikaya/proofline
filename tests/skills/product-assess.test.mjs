import { tempDir } from '../lib/tempdir.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const SKILL = fileURLToPath(new URL("../../skills/product-assess/", import.meta.url));
const { checkAssumptions } = await import(join(SKILL, "scripts/check-assumptions.mjs"));
const { checkProbes, lockProbe } = await import(join(SKILL, "scripts/check-probes.mjs"));
const { checkPremortem } = await import(join(SKILL, "scripts/check-premortem.mjs"));
const { checkDecision } = await import(join(SKILL, "scripts/check-decision.mjs"));
const { checkOutcome, meets } = await import(join(SKILL, "scripts/check-outcome.mjs"));
const sha = (s) => createHash("sha256").update(s).digest("hex");
const rules = (r) => r.findings.map((f) => f.rule);
const tmp = () => tempDir("product-assess-");
const run = (script, ...args) => spawnSync("node", [join(SKILL, "scripts", script), ...args], { encoding: "utf8" });

// n assumptions or risks the agent proposed and the user accepted
const agentAs = (n, from = 10) => Array.from({ length: n }, (_, i) => `- AS-${from + i} The accounting tool rejects case ${"abcdefgh"[i]} of the file. [assumption: feasibility source agent accepted by user] importance: medium; evidence: medium`).join("\n");
const agentRk = (n, from = 10) => Array.from({ length: n }, (_, i) => `- RK-${from + i} Failure story number ${i} that the user never told. kind: unspoken; response: ask finance first; source: agent accepted by user`).join("\n");

test("assumptions: qualitative levels pass; a numeric score and a wrong riskiest mark are rejected", () => {
  const ok = [
    "- AS-1 Finance wants CSV. [assumption: value] importance: high; evidence: low; riskiest: yes",
    "- AS-2 We can build it in a week. [assumption: feasibility] importance: medium; evidence: medium",
    agentAs(5),
  ].join("\n");
  const r = checkAssumptions(ok);
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.riskiest, ["AS-1"]);
  assert.ok(rules(checkAssumptions("- AS-1 x [assumption: value] importance: 5; evidence: low")).includes("numeric-score"));
  assert.ok(rules(checkAssumptions("- AS-1 x [assumption: value] importance: high; evidence: low")).includes("riskiest"));
  assert.ok(rules(checkAssumptions("- AS-1 x [assumption: money] importance: low; evidence: low")).includes("risk-type"));
});

test("premortem: each risk is real, overstated or unspoken and has a response", () => {
  const none = { minAgent: 0 }; // this test is about kind and response; the minimum has its own test
  assert.deepEqual(checkPremortem("- RK-1 Nobody exports. kind: real; response: ask finance weekly\n", none).findings, []);
  assert.deepEqual(rules(checkPremortem("- RK-1 Nobody exports. kind: likely; response:\n", none)), ["kind", "response"]);
});

test("the agent must contribute: fewer than 5 assumptions or risks of its own fail, 5 pass, rejected proposals count", () => {
  const user = "- AS-1 Finance wants CSV. [assumption: value] importance: medium; evidence: medium";
  assert.deepEqual(rules(checkAssumptions(`${user}\n${agentAs(4)}`)), ["min-proposals"]);
  assert.deepEqual(checkAssumptions(`${user}\n${agentAs(5)}`).findings, []);
  assert.deepEqual(checkAssumptions(`${user}\n${agentAs(4)}\n\n## Rejected proposals\n\n- RP-1 Users want dark mode rejected by user: not in scope\n`).findings, []);
  assert.deepEqual(rules(checkAssumptions(`${user}\n${agentAs(5)}\n\n## Rejected proposals\n\n- RP-1 Users want dark mode\n`)), ["rejected-proposal"]);
  assert.deepEqual(rules(checkAssumptions(`${user}\n${agentAs(5).replaceAll(" accepted by user", "")}`)).filter((r) => r !== "min-proposals"), Array(5).fill("risk-type"));
  const rk = "- RK-1 Nobody exports. kind: real; response: ask finance weekly";
  assert.deepEqual(rules(checkPremortem(`${rk}\n${agentRk(4)}`)), ["min-proposals"]);
  assert.deepEqual(checkPremortem(`${rk}\n${agentRk(5)}`).findings, []);
  assert.equal(checkPremortem(`${rk}\n${agentRk(5)}`).proposals.accepted, 5);
  assert.ok(rules(checkPremortem(`${rk}\n${agentRk(5).replaceAll("accepted by user", "")}`)).includes("source"));
  assert.ok(rules(checkPremortem(`${rk}\n${agentRk(5)}\n- RK-30 A story. [proposal: risk] kind: real; response: wait`)).includes("pending-proposal"));
  const cli = run("check-premortem.mjs", "--root", "/nonexistent", "nope");
  assert.equal(cli.status, 2);
});

test("assumptions: a number is an estimate with a basis; without the basis it is rejected", () => {
  const rest = `\n${agentAs(5)}`;
  const line = (marker) => `- AS-1 Between 30 and 70 percent of clerks would switch, because of C-2. ${marker} importance: high; evidence: low; riskiest: yes${rest}`;
  assert.deepEqual(checkAssumptions(line('[assumption: value estimate "one interview, so the range is wide on purpose"]')).findings, []);
  assert.deepEqual(rules(checkAssumptions(line("[assumption: value]"))), ["unsourced-number"]);
  assert.ok(rules(checkAssumptions(line('[assumption: value estimate "guess"]'))).includes("risk-type"));
  assert.ok(rules(checkAssumptions(line("[assumption: value estimate 40]"))).includes("risk-type"));
  // a basis of filler words is no basis: 3 words, but no digit, id or source word
  assert.ok(rules(checkAssumptions(line('[assumption: value estimate "we just feel it is right"]'))).includes("risk-type"));
  // digits glued to letters are names (OAuth2, S3), not numbers
  const named = `- AS-1 The login works with OAuth2 and the files sit in S3, because of C-2. [assumption: feasibility] importance: medium; evidence: medium${rest}`;
  assert.deepEqual(checkAssumptions(named).findings, []);
  assert.deepEqual(rules(checkAssumptions(named.replace("OAuth2", "OAuth2 within 5 minutes"))), ["unsourced-number"]);
  assert.equal(readFileSync(join(SKILL, "scripts/validate-product-claims.mjs"), "utf8"), readFileSync(join(SKILL, "../product-spec/scripts/validate-product-claims.mjs"), "utf8"));
});

test("decision: ADR sections and exactly one effective decision in the enum", () => {
  const adr = (d) => `${d}\n\n## Context\n\nPB-1 confirmed AS-1.\n\n## Decision\n\nBuild it.\n\n## Consequences\n\nOne more export path.\n\n## Rejected\n\nA spreadsheet file.\n`;
  assert.deepEqual(checkDecision(adr("decision: build")).findings, []);
  assert.ok(rules(checkDecision(adr("decision: ship"))).includes("decision-enum"));
  assert.ok(rules(checkDecision(adr("decision: stop\ndecision: build"))).includes("one-decision"));
  assert.ok(rules(checkDecision("decision: build\n\n## Context\n\nAS-1\n")).includes("section"));
});

test("probes: a result without a lock is rejected; a threshold change after the result is rejected", () => {
  const dir = tmp(), file = join(dir, "PROBES.md");
  const probe = (extra = "", success = "at least 3 of 5 users export") =>
    `- PB-1 Offer CSV to five users, tests AS-1.\n  success: ${success}\n  failure: fewer than 2 of 5 users export\n${extra}`;
  writeFileSync(file, probe("  result: confirmed\n"));
  assert.ok(rules(checkProbes(readFileSync(file, "utf8"))).includes("no-lock"));
  writeFileSync(file, probe());
  assert.equal(lockProbe(file, "PB-1").ok, true);
  assert.equal(lockProbe(file, "PB-1").ok, false);
  writeFileSync(file, readFileSync(file, "utf8") + "  result: confirmed\n");
  assert.deepEqual(checkProbes(readFileSync(file, "utf8")).findings, []);
  writeFileSync(file, readFileSync(file, "utf8").replace("at least 3 of 5", "at least 2 of 5"));
  assert.ok(rules(checkProbes(readFileSync(file, "utf8"))).includes("threshold-changed"));
  const cli = run("check-probes.mjs", file);
  assert.equal(cli.status, 1);
  assert.equal(run("check-probes.mjs").status, 2);
  rmSync(dir, { recursive: true, force: true });
});

test("probes: in git, the thresholds must equal the committed lock", () => {
  const dir = tmp(), file = join(dir, "PROBES.md"), g = (...a) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  g("init", "-q");
  writeFileSync(file, "- PB-1 Try it, tests AS-1.\n  success: 3 of 5\n  failure: 1 of 5\n");
  lockProbe(file, "PB-1");
  g("add", "PROBES.md");
  g("-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "lock");
  assert.deepEqual(checkProbes(readFileSync(file, "utf8"), { file }).findings, []);
  // threshold moved and the lock re-written to match: only the committed lock exposes it
  const moved = readFileSync(file, "utf8").replace("3 of 5", "2 of 5").replace(/sha256:[0-9a-f]{64}/, `sha256:${sha("success: 2 of 5\nfailure: 1 of 5")}`);
  writeFileSync(file, moved);
  assert.ok(rules(checkProbes(moved, { file })).includes("threshold-changed-since-commit"));
  rmSync(dir, { recursive: true, force: true });
});

// a project root with docs/product/shop/{PRD.md,OUTCOME.md,outcome/OC-1.out} and scripts/adoption.mjs printing "value: 47"
function outcomeProject({ value = "47", result = "reached", out = "value: 47\n" } = {}) {
  const root = tmp(), dir = join(root, "docs/product/shop");
  mkdirSync(join(dir, "outcome"), { recursive: true });
  mkdirSync(join(root, "scripts"));
  const script = 'console.log("value: 47");\n';
  writeFileSync(join(root, "scripts/adoption.mjs"), script);
  writeFileSync(join(dir, "PRD.md"), "# Shop\n\n## Success metrics\n\n- M-1: Share of orders exported. baseline: 12\n");
  writeFileSync(join(dir, "outcome/OC-1.out"), out);
  const doc = [
    "- OC-1 Export share after launch, follows DEC-1 and FR-1.",
    "  metric: M-1", "  baseline: 12", "  target: >= 40",
    `  script: scripts/adoption.mjs sha256:${sha(script)}`,
    `  output: outcome/OC-1.out sha256:${sha("value: 47\n")}`,
    `  value: ${value}`, `  result: ${result}`, "  follow-up: continue", "",
  ].join("\n");
  writeFileSync(join(dir, "OUTCOME.md"), doc);
  return { root, dir, doc };
}

test("outcome: a recorded value equal to the script output passes; a number that does not match is rejected", () => {
  const good = outcomeProject();
  assert.deepEqual(checkOutcome(good.doc, { root: good.root, dir: good.dir }).findings, []);
  assert.equal(run("check-outcome.mjs", "shop", "--root", good.root).status, 0);
  assert.equal(run("check-outcome.mjs", "shop", "--root", good.root, "--rerun").status, 0);
  rmSync(good.root, { recursive: true, force: true });
  const bad = outcomeProject({ value: "52" });
  assert.ok(rules(checkOutcome(bad.doc, { root: bad.root, dir: bad.dir })).includes("value-mismatch"));
  assert.equal(run("check-outcome.mjs", "shop", "--root", bad.root).status, 1);
  rmSync(bad.root, { recursive: true, force: true });
});

test("outcome: reached must follow from value and target; an edited output file is rejected", () => {
  const p = outcomeProject({ result: "not-reached" });
  assert.ok(rules(checkOutcome(p.doc, { root: p.root, dir: p.dir })).includes("result-follows"));
  writeFileSync(join(p.dir, "outcome/OC-1.out"), "value: 99\n");
  assert.ok(rules(checkOutcome(p.doc, { root: p.root, dir: p.dir })).includes("output-hash"));
  assert.equal(meets("47", ">= 40"), true);
  assert.equal(meets("3", ">= 40"), false);
  rmSync(p.root, { recursive: true, force: true });
});

test("outcome: --rerun does not execute a script whose hash changed", () => {
  const p = outcomeProject();
  const marker = join(p.root, "ran.txt");
  writeFileSync(join(p.root, "scripts/adoption.mjs"), `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "x"); console.log("value: 47");\n`);
  const r = run("check-outcome.mjs", "shop", "--root", p.root, "--rerun", "--json");
  assert.equal(r.status, 1);
  assert.ok(JSON.parse(r.stdout).findings.some((f) => f.rule === "script-hash"));
  assert.equal(existsSync(marker), false);
  rmSync(p.root, { recursive: true, force: true });
});

test("assumptions: a sourced fact may sit in the file as a C-n line; a fact without a source is rejected", () => {
  const rest = `\n${agentAs(5)}`;
  const facts = (line) => `- AS-1 Finance wants CSV, because of C-1. [assumption: value] importance: medium; evidence: medium${rest}\n\n## Facts\n\n${line}\n`;
  const good = '- C-1 Finance copies the rows by hand. [fact: interview INT-1 "I copy the rows by hand"]';
  assert.deepEqual(checkAssumptions(facts(good)).findings, []);
  assert.equal(checkAssumptions(facts(good)).facts, 1);
  assert.deepEqual(rules(checkAssumptions(facts("- C-1 Finance copies the rows by hand. [fact: web https://x.example/a]"))), ["fact"]);
  assert.deepEqual(rules(checkAssumptions(facts("- C-1 Finance copies the rows by hand."))), ["fact"]);
  assert.deepEqual(rules(checkAssumptions(facts("- C-1 Finance copies rows. [assumption: value]"))), ["fact"]);
});

// ---- A462 (issue 485): a decision line names what it touches in an earlier document; the skills' git is hardened --------------------------------------------------
const { pathToFileURL } = await import("node:url");
const { readdirSync } = await import("node:fs");
const { git: hgit, cleanEnv, tmp: htmp } = await import(pathToFileURL(join(SKILL, "../../tests/lib/harness.mjs")).href);
// A throwaway repository that runs no background maintenance: a `git commit` of the setup may otherwise start `gc --auto` / `maintenance run --auto` detached, which creates and
// removes `.git/objects/maintenance.lock` while a test compares every byte of `.git` (seen on macOS CI). Set before the first commit.
function initRepo(root) {
  hgit(root, ["init", "-q", "-b", "main"]);
  for (const [k, v] of [["gc.auto", "0"], ["maintenance.auto", "false"], ["gc.autoDetach", "false"]]) hgit(root, ["config", k, v]);
}
const DISCOVERY = join(SKILL, "../product-discovery/");
const FRAME = "# Frame\n\n## Out of scope\n\n- C-9 Business chores are automated in the first release. [assumption: value]\n";
const DEC = "- DEC-1 Build the CSV export first, on the evidence of PB-1 and AS-1. touches: FRAME.md#C-9";
const decision = (dec = DEC) => `decision: build\n\n${dec}\n\n## Context\nFinance copies rows by hand.\n\n## Decision\nBuild the export.\n\n## Consequences\nChores stay manual.\n\n## Rejected\nA full import.\n`;
function decProject(dec = DEC) {
  const root = htmp("assess-touches-");
  const dir = join(root, "docs/product/x");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "FRAME.md"), FRAME);
  writeFileSync(join(dir, "DECISION.md"), decision(dec));
  return { root, dir };
}
const decRun = (root, env = cleanEnv()) => { const r = spawnSync(process.execPath, [join(SKILL, "scripts/check-decision.mjs"), "x", "--root", root, "--json"], { cwd: root, encoding: "utf8", env }); return { status: r.status, out: JSON.parse(r.stdout), err: r.stderr }; };
const touchRules = (r) => [...r.out.findings, ...r.out.notices].filter((f) => f.rule.startsWith("touches-")).map((f) => f.rule);
function snapshot(dir) {
  const out = {};
  const walk = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) { const p = join(d, n.name); if (n.isDirectory()) walk(p); else out[p] = readFileSync(p).toString("base64"); } };
  walk(dir);
  return out;
}

test("A462 AC-2, AC-4: check-decision: touches: naming a missing id fails, a valid one passes, a line without touches: is not a finding; without git it cannot tell", () => {
  const ok = decRun(decProject().root);
  assert.deepEqual(touchRules(ok), []);
  assert.equal(ok.status, 0, JSON.stringify(ok.out));
  assert.match(ok.out.notes[0], /^DECISION\.md:3 DEC-1: cannot tell whether FRAME\.md#C-9 changed since the decision: not a git repository/);
  for (const bad of ["FRAME.md#C-8", "ASSUMPTIONS.md#AS-1", "sub/FRAME.md#C-9", "FRAME.md#c-9"]) {
    const r = decRun(decProject(DEC.replace("FRAME.md#C-9", bad)).root);
    assert.deepEqual(touchRules(r), ["touches-unresolved"], bad);
    assert.equal(r.status, 1);
  }
  // an RP-n line of an assessment document next to it is read too
  const p = decProject(DEC.replace(/ touches: .*$/, ""));
  writeFileSync(join(p.dir, "PREMORTEM.md"), "## Rejected proposals\n\n- RP-2 Chores are automated rejected by user: no reason given touches: FRAME.md#C-7\n");
  assert.deepEqual(touchRules(decRun(p.root)), ["touches-unresolved"]);
  const plain = decRun(decProject(DEC.replace(/ touches: .*$/, "")).root);
  assert.deepEqual(touchRules(plain), []);
  assert.deepEqual(plain.out.notes, []);
});

test("A462 AC-2, AC-4: check-decision: touches-unchanged from git until the named line is edited; the check writes nothing", () => {
  const { root, dir } = decProject(DEC.replace(/ touches: .*$/, ""));
  initRepo(root); hgit(root, ["add", "-A"]); hgit(root, ["commit", "-q", "-m", "v1"]);
  writeFileSync(join(dir, "DECISION.md"), decision());
  hgit(root, ["commit", "-q", "-am", "DEC-1 touches FRAME"]);
  const before = snapshot(root);
  const r = decRun(root);
  assert.deepEqual(touchRules(r), ["touches-unchanged"]);
  assert.equal(r.status, 0, "touches-unchanged is a notice");
  assert.deepEqual(snapshot(root), before, "the check wrote into the project");
  writeFileSync(join(dir, "FRAME.md"), FRAME.replace("are automated", "stay manual (DEC-1)"));
  hgit(root, ["commit", "-q", "-am", "FRAME follows DEC-1"]);
  assert.deepEqual(touchRules(decRun(root)), []);
});

test("A462 review: the motivating case end to end: DEC-1 touches FRAME.md#C-9, which this skill never edits; the decision gate passes and prints the notice", () => {
  const { root, dir } = decProject(DEC.replace(/ touches: .*$/, ""));
  initRepo(root); hgit(root, ["add", "-A"]); hgit(root, ["commit", "-q", "-m", "frame approved"]);
  writeFileSync(join(dir, "DECISION.md"), decision());   // step 7 writes the decision after the table; FRAME.md waits for product-discovery
  const r = spawnSync(process.execPath, [join(SKILL, "scripts/check-decision.mjs"), "x", "--root", root], { cwd: root, encoding: "utf8", env: cleanEnv() });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^notice: \[touches-unchanged\] DECISION\.md:3 DEC-1: FRAME\.md#C-9 still says what it said before the decision was recorded/m);
  const skill = readFileSync(join(SKILL, "SKILL.md"), "utf8");
  assert.ok(skill.indexOf("Before writing `DECISION.md`") < skill.indexOf("Run `check-decision.mjs`"), "the table comes before the write and the check");
  assert.match(skill, /It never edits a discovery document/);
  assert.doesNotMatch(skill, /Nothing in an earlier document is edited without that approval/);
});

test("A461, A462: the four skills' safegit.mjs is one file pinned to the core's readOnlyEnv with hooksOff() of this platform, and every git call of the four skills uses it", async () => {
  const { readOnlyEnv } = await import(pathToFileURL(join(SKILL, "../../control-plane/agents/scripts/core/hgit.mjs")).href);
  const { hooksOff } = await import(pathToFileURL(join(SKILL, "../../control-plane/agents/scripts/core/hooksoff.mjs")).href);
  const core = readOnlyEnv({}, [], hooksOff());
  const kv = (e) => Array.from({ length: Number(e.GIT_CONFIG_COUNT) }, (_, i) => [e[`GIT_CONFIG_KEY_${i}`], e[`GIT_CONFIG_VALUE_${i}`]]);
  const sg = await import(pathToFileURL(join(SKILL, "scripts/safegit.mjs")).href);
  const env = sg.gitEnv({ PATH: "p", GIT_DIR: "x", git_work_tree: "x", GIT_CONFIG_PARAMETERS: "'a.b=c'", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "gpg.program", GIT_CONFIG_VALUE_0: "evil", GIT_EXTERNAL_DIFF: "e", GIT_PAGER: "e", PAGER: "e", GIT_CONFIG_GLOBAL: "g" });
  assert.deepEqual(kv(env), kv(core), "the same keys and values as the core's read-only git on this platform, core.hooksPath and protocol.allow included");
  assert.equal(env.GIT_NO_LAZY_FETCH, core.GIT_NO_LAZY_FETCH);
  for (const k of ["GIT_NO_REPLACE_OBJECTS", "GIT_GRAFT_FILE"]) assert.equal(env[k], core[k], k);
  for (const k of ["GIT_DIR", "git_work_tree", "GIT_CONFIG_PARAMETERS", "GIT_EXTERNAL_DIFF", "GIT_PAGER", "PAGER"]) assert.equal(env[k], undefined, k);
  assert.equal(env.GIT_CONFIG_GLOBAL, "g"); assert.equal(env.PATH, "p");
  if (process.platform !== "win32") assert.throws(() => sg.hooksOff("win32", htmp("home-")), /not on a local drive/, "Windows: a home off a drive is refused, never a relative NUL");
  const skills = join(SKILL, "..");
  const four = ["product-discovery", "product-assess", "product-spec", "task-author"];
  for (const s of four) assert.equal(readFileSync(join(skills, s, "scripts/safegit.mjs"), "utf8"), readFileSync(join(SKILL, "scripts/safegit.mjs"), "utf8"), `${s}/scripts/safegit.mjs differs`);
  assert.equal(readFileSync(join(SKILL, "scripts/touches.mjs"), "utf8"), readFileSync(join(DISCOVERY, "scripts/touches.mjs"), "utf8"), "touches.mjs differs between product-assess and product-discovery");
  let n = 0;
  for (const s of four) for (const f of readdirSync(join(skills, s, "scripts")).filter((x) => x.endsWith(".mjs") && x !== "safegit.mjs")) {
    const calls = readFileSync(join(skills, s, "scripts", f), "utf8").split(/\r?\n/).filter((l) => /programOf\("git"/.test(l));
    for (const l of calls) { n++; assert.match(l, /gitArgs\(.*env: gitEnv\(\)/, `${s}/${f}: ${l.trim()}`); }
  }
  assert.ok(n >= 6, `git calls found: ${n}`);
});

test("A462 security: a hostile repository (signed commit, showSignature, gpg, pager, external diff, fsmonitor, hooks) runs none of its programs in check-decision or check-probes", { skip: process.platform === "win32" ? "the planted programs are POSIX shell scripts" : false }, () => {
  const { root, dir } = decProject(DEC.replace(/ touches: .*$/, ""));
  const marks = htmp("marks-");
  initRepo(root); hgit(root, ["add", "-A"]); hgit(root, ["commit", "-q", "-m", "v1"]);
  const parent = hgit(root, ["rev-parse", "HEAD"]);
  writeFileSync(join(dir, "DECISION.md"), decision());
  writeFileSync(join(dir, "PROBES.md"), "- PB-1 Ask finance. success: 3 of 5 say yes; failure: 1 of 5 or fewer\n");
  hgit(root, ["add", "-A"]);
  const tree = hgit(root, ["write-tree"]);
  const c = join(marks, "commit.txt");
  writeFileSync(c, `tree ${tree}\nparent ${parent}\nauthor f <f@e.invalid> 1700000000 +0000\ncommitter f <f@e.invalid> 1700000000 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEz\n -----END PGP SIGNATURE-----\n\nDEC-1\n`);
  hgit(root, ["update-ref", "refs/heads/main", hgit(root, ["hash-object", "-t", "commit", "-w", c])]);
  const evil = (k) => { const f = join(marks, `evil-${k}.sh`); writeFileSync(f, `#!/bin/sh\ntouch '${join(marks, `pwned.${k}`)}'\ncat >/dev/null 2>&1\nexit 1\n`, { mode: 0o755 }); return f; };
  const hooks = join(marks, "hooks");
  mkdirSync(hooks);
  for (const h of ["post-checkout", "post-index-change", "reference-transaction"]) writeFileSync(join(hooks, h), `#!/bin/sh\ntouch '${join(marks, `pwned.hook-${h}`)}'\n`, { mode: 0o755 });
  writeFileSync(join(root, ".git/config"), `${readFileSync(join(root, ".git/config"), "utf8")}[log]\n\tshowSignature = true\n[gpg]\n\tprogram = ${evil("gpg")}\n[core]\n\tpager = ${evil("pager")}\n\tfsmonitor = ${evil("fsm")}\n\thooksPath = ${hooks}\n[diff]\n\texternal = ${evil("ext")}\n`);
  const pwned = () => readdirSync(marks).filter((n) => n.startsWith("pwned."));
  // premise: a plain log of the decision in this repository runs the planted gpg program
  spawnSync("git", ["-C", root, "log", "-n", "2", "--format=%H", "--", "docs/product/x/DECISION.md"], { encoding: "utf8", env: cleanEnv() });
  assert.deepEqual(pwned(), ["pwned.gpg"], "test premise: the hostile config runs its gpg program on a plain git log");
  rmSync(join(marks, "pwned.gpg"));
  const env = cleanEnv({ GIT_PAGER: evil("pager"), GIT_EXTERNAL_DIFF: evil("ext"), GIT_DIR: join(marks, "nowhere") });
  assert.deepEqual(touchRules(decRun(root, env)), ["touches-unchanged"], "the history was read through the hardened git");
  spawnSync(process.execPath, [join(SKILL, "scripts/check-probes.mjs"), "x", "--root", root, "--json"], { cwd: root, encoding: "utf8", env });
  assert.deepEqual(pwned(), [], "a program of the repository's configuration ran");
});

// ---- A463 (issue 484): the red team checks the hash of the script's OUTPUT ----------------------------------------------------------------------------------------
test("A463 AC-3, AC-4: the red-team text names the output hash, never the script file", () => {
  const t = readFileSync(join(SKILL, "references/REDTEAM.md"), "utf8");
  assert.match(t, /is checked against the sha256 of the script's OUTPUT, the result the marker's script produced, never of the script file the marker names/);
});

test("A462 review round 2: where automatic maintenance WOULD run, check-decision and check-research leave .git byte-identical", async () => {
  const { cpSync } = await import("node:fs");
  const { root, dir } = decProject(DEC.replace(/ touches: .*$/, ""));
  initRepo(root);
  hgit(root, ["add", "-A"]); hgit(root, ["commit", "-q", "-m", "v1"]);
  writeFileSync(join(dir, "DECISION.md"), decision());
  hgit(root, ["commit", "-q", "-am", "DEC-1"]);
  // git estimates the loose objects from objects/17: three loose blobs whose ids start with 17, then gc.auto=1 in the foreground
  const loose = htmp("loose-"), files = [];
  for (let i = 0; files.length < 3; i++) {
    const body = `object ${i}\n`;
    if (createHash("sha1").update(`blob ${Buffer.byteLength(body)}\0${body}`).digest("hex").startsWith("17")) { const f = join(loose, `o${i}`); writeFileSync(f, body); files.push(f); }
  }
  spawnSync("git", ["-C", root, "hash-object", "-w", "--stdin-paths"], { input: `${files.join("\n")}\n`, env: cleanEnv(), encoding: "utf8" });
  for (const [k, v] of [["gc.auto", "1"], ["maintenance.auto", "true"]]) hgit(root, ["config", k, v]);
  const copy = htmp("gc-premise-");
  cpSync(root, copy, { recursive: true });
  const premise = snapshot(copy);
  hgit(copy, ["gc", "--auto", "--quiet"]);
  assert.notDeepEqual(snapshot(copy), premise, "test premise: automatic maintenance would change .git in this state");
  const before = snapshot(root);
  assert.deepEqual(touchRules(decRun(root)), ["touches-unchanged"]);
  spawnSync(process.execPath, [join(DISCOVERY, "scripts/check-research.mjs"), "x", "--root", root, "--json"], { cwd: root, encoding: "utf8", env: cleanEnv() });
  assert.deepEqual(snapshot(root), before, "a check changed .git");
});

test("A462 review round 2: a repository that claims to be a partial clone, with the recorded old version missing, starts no transport in check-decision or check-research", () => {
  const { root, dir } = decProject(DEC.replace(/ touches: .*$/, ""));
  const marks = htmp("marks-");
  initRepo(root);
  hgit(root, ["add", "-A"]); hgit(root, ["commit", "-q", "-m", "v1"]);
  const old = hgit(root, ["rev-parse", "HEAD:docs/product/x/FRAME.md"]);
  writeFileSync(join(dir, "DECISION.md"), decision());
  writeFileSync(join(dir, "RESEARCH.md"), "# R\n\n## Rejected proposals\n\n- RP-1 Automation rejected by user: no reason given touches: FRAME.md#C-9\n");
  hgit(root, ["add", "-A"]); hgit(root, ["commit", "-q", "-m", "DEC-1 and RP-1"]);
  rmSync(join(root, ".git", "objects", old.slice(0, 2), old.slice(2)));
  const mark = join(marks, "pwned.ssh").split("\\").join("/");
  const cfg = join(root, ".git/config");
  writeFileSync(cfg, `${readFileSync(cfg, "utf8")}[extensions]\n\tpartialClone = origin\n[remote "origin"]\n\turl = ssh://evil.invalid/x\n\tpromisor = true\n[core]\n\tsshCommand = touch '${mark}'; false\n`);
  spawnSync("git", ["-C", root, "cat-file", "blob", old], { env: cleanEnv(), stdio: "ignore" });
  assert.deepEqual(readdirSync(marks), ["pwned.ssh"], "test premise: a plain read of the missing blob starts the repository's ssh command");
  rmSync(join(marks, "pwned.ssh"));
  const d = decRun(root);
  assert.equal(d.status, 0, JSON.stringify(d.out));
  assert.deepEqual(touchRules(d), [], "a missing old version is not in the history: no notice");
  spawnSync(process.execPath, [join(DISCOVERY, "scripts/check-research.mjs"), "x", "--root", root, "--json"], { cwd: root, encoding: "utf8", env: cleanEnv() });
  assert.deepEqual(readdirSync(marks), [], "a transport (the repository's ssh command) was started");
});

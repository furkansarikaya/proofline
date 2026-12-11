// A173: classify-red against the runner output the definition's patterns were written from (tests/skills/fixtures/tdd-proof-output/).
// Every fixture is a real run ("source: captured" in its header); the exit-code table of ecosystems.json also holds entries taken from
// the runners' documentation ("source: docs"), tested separately and named so. A test never adds a pattern to ecosystems.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmp } from "../lib/harness.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { classify } from "../../skills/tdd-proof/scripts/classify-red.mjs";
import { loadEcosystems, unsafePattern } from "../../skills/tdd-proof/scripts/ecosystems.mjs";

const DIR = fileURLToPath(new URL("./fixtures/tdd-proof-output/", import.meta.url));
const CLI = fileURLToPath(new URL("../../skills/tdd-proof/scripts/classify-red.mjs", import.meta.url));
const FIXTURES = readdirSync(DIR).filter((f) => f.endsWith(".txt")).sort().map((f) => {
  const text = readFileSync(DIR + f, "utf8"), at = text.indexOf("=== OUTPUT ===\n");
  const header = Object.fromEntries(text.slice(0, at).split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));
  return { name: f.replace(/\.txt$/, ""), header, output: text.slice(at + "=== OUTPUT ===\n".length) };
});
const cli = (args, input) => spawnSync("node", [CLI, ...args], { input, encoding: "utf8" });
const byName = (n) => FIXTURES.find((f) => f.name === n) ?? assert.fail(`no fixture ${n}`);

test("fixtures: the directory holds real captured runs, each with a header the table below can use", () => {
  assert.ok(FIXTURES.length >= 90, `${FIXTURES.length} fixtures`);
  for (const f of FIXTURES) {
    for (const k of ["ecosystem", "runner", "command", "exit_code", "scenario", "expected_class", "source"]) assert.ok(f.header[k] !== undefined, `${f.name}: header lacks ${k}`);
    assert.equal(f.header.source, "captured", `${f.name} is not captured`);
  }
});

test("classify-red over every captured fixture: the class of the output alone is the header's expected_class", () => {
  // `expected_class_without_exit_code` (A456 review round 2): a passing test that prints an assertion message of its own is told apart only by its exit code
  const want = (f) => (f.header.expected_class_without_exit_code ?? f.header.expected_class).split(" ")[0];
  const bad = FIXTURES.filter((f) => classify(f.output).class !== want(f))
    .map((f) => `${f.name}: ${classify(f.output).class}, header says ${want(f)}`);
  assert.deepEqual(bad, [], `${bad.length} of ${FIXTURES.length}:\n${bad.join("\n")}`);
});

test("classify-red over every captured fixture, with its recorded --exit-code and --ecosystem: the same class (a green run may only fall back to no_tests, never to RED)", () => {
  const bad = [];
  for (const f of FIXTURES) {
    const r = classify(f.output, { exitCode: f.header.exit_code, ecosystem: f.header.ecosystem });
    if (f.header.expected_class === "unknown") { if (r.red_valid || r.class === "assertion") bad.push(`${f.name}: ${r.class} red_valid=${r.red_valid} for a run that is not RED`); continue; }
    if (r.class !== f.header.expected_class) bad.push(`${f.name}: ${r.class}, header says ${f.header.expected_class}`);
    if (r.red_valid !== (f.header.expected_class === "assertion")) bad.push(`${f.name}: red_valid=${r.red_valid}`);
  }
  assert.deepEqual(bad, [], bad.join("\n"));
});

test("exit 0 never leaves an assertion as RED (captured assertion fixtures re-run with --exit-code 0)", () => {
  const assertions = FIXTURES.filter((f) => f.header.expected_class === "assertion");
  assert.ok(assertions.length >= 15);
  for (const f of assertions) {
    const r = classify(f.output, { exitCode: 0, ecosystem: f.header.ecosystem });
    assert.equal(r.red_valid, false, f.name); assert.notEqual(r.class, "assertion", f.name);
  }
  // the CLI's exit status for one fixture of each ecosystem (A456 review round 2: one process per fixture of 90 outgrew the time budget; the function above covers every one)
  for (const eco of [...new Set(assertions.map((f) => f.header.ecosystem))]) {
    const f = assertions.find((x) => x.header.ecosystem === eco);
    assert.equal(cli(["--exit-code", "0", "--ecosystem", eco], f.output).status, 1, `${f.name}: CLI exit status`);
  }
});

test("Microsoft.Testing.Platform exit code 8 is no_tests (captured: dotnet MTP fixtures and the bare exit code)", () => {
  const mtp = FIXTURES.filter((f) => f.header.ecosystem === "dotnet" && f.header.exit_code === "8");
  assert.ok(mtp.length >= 4, `${mtp.length} MTP exit-8 fixtures`);
  for (const f of mtp) assert.equal(classify(f.output, { exitCode: 8, ecosystem: "dotnet" }).class, "no_tests", f.name);
  // output the patterns do not know: the exit code alone names the class, the CLI says so too
  const r = JSON.parse(cli(["--exit-code", "8", "--ecosystem", "dotnet"], "some banner text\n").stdout);
  assert.equal(r.class, "no_tests"); assert.equal(r.red_valid, false); assert.equal(r.exit_code, 8);
  assert.match(r.evidence, /exit code 8 \(microsoft\.testing\.platform/);
  // without --ecosystem the code is a cross-check only: nothing is guessed
  assert.equal(classify("some banner text\n", { exitCode: 8 }).class, "unknown");
});

test("VSTest exit 0 with nothing run is no_tests (captured: dotnet vstest fixtures; empty output with the exit code)", () => {
  const vs = FIXTURES.filter((f) => f.header.ecosystem === "dotnet" && f.name.includes("-vstest-") && f.header.expected_class === "no_tests");
  assert.ok(vs.length >= 3, `${vs.length} vstest no-test fixtures`);
  for (const f of vs) assert.equal(classify(f.output, { exitCode: f.header.exit_code, ecosystem: "dotnet" }).class, "no_tests", f.name);
  assert.equal(classify("", { exitCode: 0, ecosystem: "dotnet" }).class, "no_tests");
  assert.equal(classify("", { exitCode: 0 }).class, "unknown", "no ecosystem: an empty output stays unknown");
});

test("the `unless` guard (captured go test): one package without test files beside another's failing assertion is an assertion", () => {
  for (const n of ["go-test-mixed-assertion", "go-test-mixed-filter-assertion"]) {
    const f = byName(n), r = classify(f.output, { exitCode: f.header.exit_code, ecosystem: "go" });
    assert.equal(r.class, "assertion", n); assert.equal(r.red_valid, true, n);
    assert.match(f.output, /\[no test files\]|\[no tests to run\]/, `${n} really holds a no-tests package line`);
  }
  // the same line alone, or in every package, is no_tests
  assert.equal(classify(byName("go-test-no-test-files").output, { exitCode: 0, ecosystem: "go" }).class, "no_tests");
  assert.equal(classify(byName("go-test-no-tests-all-packages").output, { exitCode: 0, ecosystem: "go" }).class, "no_tests");
  assert.equal(classify("?   \texample.com/a\t[no test files]\nok  \texample.com/b\t0.2s\n", { ecosystem: "go" }).class, "passed", "a package that ran and passed beside a package without tests: it passed (A456), never no_tests or RED");
});

test("exit-code table of ecosystems.json: every entry names its class (captured entries)", () => exitTable("captured"));
test("exit-code table of ecosystems.json: every entry names its class (docs entries)", () => exitTable("docs"));
function exitTable(source) {
  let n = 0; const bad = [];
  for (const e of loadEcosystems().ecosystems) {
    const table = e.test_output?.exit_codes ?? {};
    for (const [cls, list] of Object.entries(table)) for (const x of list) {
      if (x.source !== source) continue;
      n++;
      const others = ["no_tests", "compile", "assertion"].filter((c) => c !== cls && (table[c] ?? []).some((y) => String(y.code) === String(x.code)));
      const r = classify("unrecognised runner banner\n", { exitCode: x.code, ecosystem: e.id });
      // a code listed for two classes (go: 1 is compile and assertion) cannot decide alone; an assertion code is never taken from the code alone
      const want = others.length || cls === "assertion" ? "unknown" : cls;
      if (r.class !== want) bad.push(`${e.id} ${x.runner} code ${x.code}: ${cls} -> ${r.class}, want ${want}`);
      if (r.red_valid) bad.push(`${e.id} code ${x.code} gave a RED from the exit code alone`);
    }
  }
  assert.ok(n > 0, `no ${source} entries`);
  assert.deepEqual(bad, [], bad.join("\n"));
}

// A281: pytest 9.2.0 and jest 29.7.0 captured in throwaway installs; each case names the class the real output gets.
const PYTEST_JEST = {
  "python-pytest-assertion": ["python", "assertion", true],
  "python-pytest-no-tests": ["python", "no_tests", false],
  "python-pytest-no-tests-filter": ["python", "no_tests", false],
  "python-pytest-import": ["python", "import", false],
  "python-pytest-syntax": ["python", "syntax", false],
  "python-pytest-fixture": ["python", "setup_crash", false],
  "npm-jest-assertion": ["npm", "assertion", true],
  "npm-jest-no-tests": ["npm", "no_tests", false],
  "npm-jest-import": ["npm", "import", false],
  "npm-jest-syntax": ["npm", "syntax", false],
};
test("pytest 9.2.0 and jest 29.7.0 (captured): each real output has its class, alone and with its exit code", () => {
  for (const [name, [eco, cls, red]] of Object.entries(PYTEST_JEST)) {
    const f = byName(name);
    assert.equal(f.header.ecosystem, eco, name); assert.equal(f.header.expected_class, cls, name);
    for (const opts of [{}, { ecosystem: eco }, { ecosystem: eco, exitCode: f.header.exit_code }]) {
      const r = classify(f.output, opts);
      assert.equal(r.class, cls, `${name} ${JSON.stringify(opts)}`); assert.equal(r.red_valid, red, name);
    }
  }
  assert.equal(byName("python-pytest-no-tests-filter").header.exit_code, "5");
  assert.equal(byName("python-pytest-no-tests").header.exit_code, "5");
  assert.equal(byName("python-pytest-import").header.exit_code, "2");
  assert.match(byName("python-pytest-assertion").header.tool, /pytest 9\.2\.0/);
  assert.match(byName("npm-jest-assertion").header.tool, /jest 29\.7\.0/);
});

test("exit-code evidence names the runner of the matched signature alone; from the code alone it names every runner of the code", () => {
  const ev = (name) => classify(byName(name).output, { exitCode: byName(name).header.exit_code, ecosystem: "python" }).evidence;
  assert.match(ev("python-pytest-no-tests-filter"), /; exit code 5 \(pytest, captured\)$/);
  assert.match(ev("python-pytest-no-tests"), /; exit code 5 \(pytest, captured\)$/);
  assert.match(ev("python-unittest-no-tests"), /; exit code 5 \(unittest, captured\)$/);
  assert.doesNotMatch(ev("python-pytest-no-tests-filter"), /unittest/);
  assert.doesNotMatch(ev("python-unittest-no-tests"), /pytest/);
  // no signature matched: the code alone cannot tell the runners apart, so all are named
  const r = classify("unrecognised banner\n", { exitCode: 5, ecosystem: "python" });
  assert.equal(r.class, "no_tests"); assert.equal(r.evidence, "exit code 5 (unittest, captured; pytest, captured)");
  // without --exit-code or --ecosystem nothing is appended
  assert.equal(classify(byName("python-pytest-no-tests").output, { ecosystem: "python" }).evidence, "collected 0 items");
  assert.doesNotMatch(classify("", { exitCode: 8, ecosystem: "dotnet" }).evidence, /^exit code 8 \(unittest/);
});

// A456 (issue 488 C-1..C-3): .NET SDK 11.0.100 (xunit 2 VSTest, xunit.v3 Microsoft.Testing.Platform, NUnit 4, MSTest 4), go 1.27.4, Minitest 6.0.0 and
// Python 3.12.3 unittest, captured in throwaway projects. Each list names the fixtures; the class is the header's and is checked alone and with the run's exit code.
const both = (name) => { const f = byName(name); return [classify(f.output), classify(f.output, { exitCode: f.header.exit_code, ecosystem: f.header.ecosystem })]; };

test("C-1: the runner's own failure frame is RED for any assertion library (Assert.Fail, Shouldly, FluentAssertions, Minitest assert, assert_includes, assert_raises, refute_nil)", () => {
  const red = ["dotnet-xunit2-vstest-fail-call", "dotnet-xunit2-vstest-shouldly", "dotnet-xunit2-vstest-fluent", "dotnet-xunit3-mtp-fail-call", "dotnet-xunit3-mtp-shouldly",
    "dotnet-xunit3-mtp-fluent", "dotnet-nunit-vstest-fail-call", "ruby-minitest-assert", "ruby-minitest-assert-includes", "ruby-minitest-assert-raises", "ruby-minitest-refute-nil"];
  for (const n of red) for (const r of both(n)) { assert.equal(r.class, "assertion", `${n}: ${r.evidence}`); assert.equal(r.red_valid, true, n); }
  // the frame is not taken for a crash or a timeout of the same runner: the exception type or the timeout line comes first in the frame
  for (const [n, cls] of [["dotnet-xunit2-vstest-null-reference", "crash"], ["dotnet-xunit3-mtp-null-reference", "crash"], ["dotnet-nunit-vstest-null-reference", "crash"],
    ["dotnet-mstest-vstest-null-reference", "crash"], ["ruby-minitest-error", "crash"], ["dotnet-xunit2-vstest-timeout", "timeout"], ["dotnet-xunit3-mtp-timeout", "timeout"]]) {
    for (const r of both(n)) { assert.equal(r.class, cls, n); assert.equal(r.red_valid, false, n); }
  }
});

test("C-2: an asserted value or a test's own message that reads like another class stays RED; a real compile error or timeout outside a frame stays non-RED", () => {
  const asserted = ["dotnet-xunit2-vstest-asserted-timed-out", "dotnet-xunit2-vstest-asserted-compile-text", "dotnet-xunit2-vstest-asserted-syntax-text",
    "dotnet-xunit2-vstest-asserted-missing-file-text", "dotnet-xunit3-mtp-asserted-timed-out", "dotnet-nunit-vstest-asserted-timed-out", "dotnet-mstest-vstest-asserted-timed-out",
    "go-test-asserted-syntax", "go-test-asserted-timed-out", "go-test-asserted-missing-file", "ruby-minitest-asserted-timed-out", "ruby-minitest-asserted-syntax",
    "python-unittest-asserted-timed-out"];
  for (const n of asserted) for (const r of both(n)) { assert.equal(r.class, "assertion", `${n}: ${r.evidence}`); assert.equal(r.red_valid, true, n); }
  // the opposite error: a compile error whose message says "expected", and real build failures and timeouts, are never RED
  for (const [n, cls] of [["dotnet-xunit2-vstest-compile-expected", "compile"], ["go-test-syntax", "syntax"], ["dotnet-xunit3-vstest-compile", "compile"],
    ["dotnet-xunit2-vstest-timeout", "timeout"], ["dotnet-xunit3-mtp-timeout", "timeout"]]) for (const r of both(n)) assert.equal(r.class, cls, n);
  // a compile error printed beside an assertion frame still wins: it is outside the frame
  const f = byName("dotnet-xunit2-vstest-asserted-timed-out").output, c = byName("dotnet-xunit2-vstest-compile-expected").output;
  assert.equal(classify(`${c}\n${f}`, { ecosystem: "dotnet" }).class, "compile");
});

test("C-3: a passing run is its own class with its own message (RED was expected); a real zero-tests run stays no_tests", () => {
  const passing = ["dotnet-xunit2-vstest-pass", "dotnet-xunit2-vstest-pass-normal", "dotnet-xunit3-vstest-pass", "dotnet-xunit3-mtp-pass", "dotnet-xunit3-mtp-pass-filter",
    "dotnet-xunit3-mtp-pass-detailed", "dotnet-nunit-vstest-pass-normal", "dotnet-mstest-vstest-pass-normal", "go-test-pass", "go-test-pass-v", "ruby-minitest-pass",
    "ruby-minitest-pass-v", "python-unittest-pass", "python-unittest-pass-durations", "npm-node-test-pass", "swift-xctest-pass", "swift-testing-pass"];
  for (const n of passing) {
    const f = byName(n); assert.equal(f.header.exit_code, "0", n);
    const r = classify(f.output, { exitCode: 0, ecosystem: f.header.ecosystem });
    assert.equal(r.class, "passed", n); assert.equal(r.red_valid, false, n);
    assert.match(r.evidence, /RED was expected, so the test does not fail for the reason claimed/, n);
    assert.equal(cli(["--exit-code", "0", "--ecosystem", f.header.ecosystem], f.output).status, 1, `${n}: CLI exit status`);
    // a pass summary beside a non-zero exit code is not a pass
    assert.notEqual(classify(f.output, { exitCode: 1, ecosystem: f.header.ecosystem }).class, "passed", n);
  }
  for (const n of ["dotnet-xunit2-vstest-no-tests-filter", "dotnet-xunit3-vstest-no-tests", "dotnet-xunit3-mtp-no-tests", "go-test-no-tests-to-run", "go-test-no-test-files",
    "ruby-minitest-no-tests", "ruby-minitest-no-tests-filter", "python-unittest-no-tests"]) {
    const f = byName(n); assert.equal(classify(f.output, { exitCode: f.header.exit_code, ecosystem: f.header.ecosystem }).class, "no_tests", n);
  }
});

// Documented formats of tools that are not installed here (JUnit 4 and 5, AssertJ, kotlin.test, RSpec, pytest, cargo test): source docs, never a captured fixture.
const DOCS_DIR = fileURLToPath(new URL("./fixtures/tdd-proof-output-docs/", import.meta.url));
test("documented formats (not captured): each output has the class its header names, alone and with the exit code", () => {
  const files = readdirSync(DOCS_DIR).filter((f) => f.endsWith(".txt"));
  assert.ok(files.length >= 13, `${files.length} documented-format fixtures`);
  const bad = [];
  for (const f of files) {
    const text = readFileSync(DOCS_DIR + f, "utf8"), at = text.indexOf("=== OUTPUT ===\n");
    const h = Object.fromEntries(text.slice(0, at).split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));
    assert.equal(h.source, "docs", f); assert.match(h.evidence, /^https:\/\//, f);
    const out = text.slice(at + "=== OUTPUT ===\n".length);
    for (const opts of [{}, { exitCode: h.exit_code, ecosystem: h.ecosystem }]) { const r = classify(out, opts); if (r.class !== h.expected_class) bad.push(`${f} ${JSON.stringify(opts)}: ${r.class}, header says ${h.expected_class}`); }
  }
  assert.deepEqual(bad, [], bad.join("\n"));
});

// A456 review round 1 (T1 to T3): the reviewers' captures, kept as fixtures.
test("T1: a product exception whose type name has another ending (V.DomainFault, V.MyCheckFailed) is never RED; only the assertion types the data names are RED with a type prefix", () => {
  for (const n of ["dotnet-xunit2-vstest-domain-exception", "dotnet-xunit3-mtp-domain-exception", "dotnet-xunit2-vstest-custom-exception"]) for (const r of both(n)) { assert.notEqual(r.class, "assertion", n); assert.equal(r.red_valid, false, n); }
  for (const n of ["dotnet-xunit2-vstest-shouldly", "dotnet-xunit3-mtp-shouldly"]) for (const r of both(n)) assert.equal(r.class, "assertion", n);
  const frame = (first) => `  Failed V.T.X [1 ms]\n  Error Message:\n   ${first}\n  Stack Trace:\n`;
  for (const t of ["Acme.Billing.PriceRuleViolation : no", "V.Fault`1[System.Int32] : no"]) assert.notEqual(classify(frame(t), { ecosystem: "dotnet" }).class, "assertion", t);
  for (const t of ["menu price must be 5 but the service returned 0", "total : 3 expected 5"]) assert.equal(classify(frame(t), { ecosystem: "dotnet" }).class, "assertion", t);
});

test("T2: a [Theory] row of Microsoft.Testing.Platform (a name with spaces and parentheses) is a frame like a [Fact]: an asserted \"timed out\" stays RED", () => {
  for (const r of both("dotnet-xunit3-mtp-theory-asserted-timed-out")) { assert.equal(r.class, "assertion"); assert.equal(r.red_valid, true); }
});

test("T3: the evidence is the matching line, never a blank one; every shipped pattern passes unsafePattern and runs in bounded time on long hostile input; an unsafe pattern of a hand-edited copy is skipped", () => {
  assert.match(both("ruby-minitest-flunk")[1].evidence, /^1\) Failure:/);
  assert.match(both("dotnet-xunit2-vstest-pass-minimal")[1].evidence, /^Passed! +- Failed: +0/);
  for (const e of loadEcosystems().ecosystems) for (const k of ["no_tests", "compile", "assertion", "passed", "frames", "result_lines"]) for (const x of e.test_output?.[k] ?? []) {
    for (const f of ["pattern", "unless", "start", "end"]) if (x[f]) { const m = /^\/(.*)\/([a-z]*)$/s.exec(x[f]); assert.equal(unsafePattern(m[1], m[2]), "", `${e.id} ${k} ${f} ${x[f]}`); }
  }
  // the classifier over 20 000 blank lines, spaces and repeated frame starts; the child is killed at 10 s (a bound, not a wait or a clock read)
  const script = `import { classify } from ${JSON.stringify(pathToFileURL(CLI).href)};
    for (const t of ["\\n".repeat(20000), " ".repeat(20000), " \\n".repeat(10000), "Failure/Error: x\\n" + " \\n".repeat(9990), "  Error Message:\\n".repeat(1250), "failed x (" + "a".repeat(19990)])
      for (const eco of [undefined, "dotnet", "ruby", "python", "go", "npm"]) classify(t, { ecosystem: eco, exitCode: 1 });`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10000 });
  assert.equal(r.signal, null, "the classifier ran past the bound"); assert.equal(r.status, 0, r.stderr);
});

// A456 review round 2 (B1 to B3, B6 to B8): the reviewers' captures of rounds 1 and 2 are fixtures (review-*), and the index holds every one with its class before round 2.
const INDEX = readFileSync(fileURLToPath(new URL("./fixtures/tdd-proof-review-index.tsv", import.meta.url)), "utf8").split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split("\t"));
test("B1 to B3: the truth table of every reviewer capture: no honest assertion is non-RED, no crash is RED (the index: before round 2, now, expected)", () => {
  assert.ok(INDEX.length >= 120, `${INDEX.length} rows`);
  const bad = [];
  for (const [name, , now, expected] of INDEX) {
    const f = byName(name), r = classify(f.output, { exitCode: f.header.exit_code, ecosystem: f.header.ecosystem });
    if (r.class !== expected || now !== expected) bad.push(`${name}: ${r.class}, index now ${now}, expected ${expected}`);
    if (/Crash|GlobalOops/.test(name) && r.red_valid) bad.push(`${name}: a crash is RED`);
  }
  assert.deepEqual(bad, [], bad.join("\n"));
  const row = (n) => INDEX.find((x) => x[0] === n);
  // B1: MSTest under Microsoft.Testing.Platform prints the from line first; a crash behind it is never RED, and FluentAssertions is RED by its type
  for (const n of ["review-rr-tm-CrashInvalidOp", "review-rr-tm-CrashDomain"]) { assert.equal(row(n)[1], "assertion", `${n} was RED at 442c13c7`); assert.equal(both(n)[1].red_valid, false, n); }
  assert.match(both("review-rr-tm-FaEqual")[1].evidence, /^FluentAssertions\.Execution\.AssertionFailedException:/);
  // B2, B3: FluentAssertions under MSTest VSTest, and an xUnit Assert.Fail message holding " : "
  for (const n of ["review-rr-tv-FaEqual", "review-rr-xv-XFail", "review-rr-xm-XFail"]) { assert.equal(row(n)[1], "unknown", n); assert.equal(both(n)[1].class, "assertion", n); }
});

// A456 round 3: an exception type of the global namespace prints `Oops : boom` (no dot); a first message line that opens with one identifier in
// type-name form and " : " is read as a crash (fail closed). The price: an honest message that opens with a capitalised word and " : " is unknown.
test("round 3: a crash of a global-namespace type is never RED under VSTest or Microsoft.Testing.Platform; a capitalised \"Word : \" message is unknown, a lower-case one stays RED", () => {
  for (const n of ["review-v-xv-GlobalOops", "review-v-nv-GlobalOops", "review-v-xm-GlobalOops", "review-v-nm-GlobalOops"]) for (const r of both(n)) { assert.equal(r.red_valid, false, n); assert.notEqual(r.class, "assertion", n); }
  for (const n of ["review-rr-xv-XFail", "review-rr-xm-XFail"]) {
    const f = byName(n), o = { exitCode: f.header.exit_code, ecosystem: f.header.ecosystem };
    assert.equal(classify(f.output, o).red_valid, true, `${n}: "total : 3 expected 5" stays RED`);
    const capital = f.output.replace(/^( +)total : 3 expected 5$/gm, "$1Total : 3 expected 5");
    assert.notEqual(capital, f.output, n);
    const r = classify(capital, o);
    assert.equal(r.class, "unknown", `${n}: "Total : 3 expected 5" is read as a type name (the accepted price)`); assert.equal(r.red_valid, false, n);
  }
  // FailNoMsg: an empty Assert.Fail under VSTest prints no Error Message block; it stays unknown (give the assertion a message)
  for (const n of ["review-v-xv-FailNoMsg", "review-v-nv-FailNoMsg"]) assert.equal(both(n)[1].class, "unknown", n);
});

test("B6: a pattern from data that fails the check is a usage error of the classifier (exit 2, its key named, no class), never a silent drop", () => {
  const d = realpathSync(tmp("tamper"));   // the CLI runs main() only when started by its real path
  cpSync(fileURLToPath(new URL("../../skills/tdd-proof/", import.meta.url)), path.join(d, "tdd-proof"), { recursive: true });
  const ref = path.join(d, "tdd-proof/references/ecosystems.json");
  const def = JSON.parse(readFileSync(ref, "utf8"));
  def.ecosystems.find((e) => e.id === "dotnet").test_output.compile[0].pattern = "/(a|a)*error CS\\d+/";
  writeFileSync(ref, JSON.stringify(def));
  const out = byName("review-rr-mix-compile-plus-assert");
  assert.equal(classify(out.output, { ecosystem: "dotnet", exitCode: 1 }).class, "compile", "the shipped data");
  const r = spawnSync("node", [path.join(d, "tdd-proof/scripts/classify-red.mjs"), "--ecosystem", "dotnet", "--exit-code", "1"], { input: out.output, encoding: "utf8" });
  assert.equal(r.status, 2); assert.equal(r.stdout, "");
  assert.match(r.stderr, /dotnet test_output\.compile pattern .* fails the pattern check/);
});

test("B7: CRLF output (a Windows runner) gives the same classes as LF, converted here from the fixtures", () => {
  const bad = [];
  for (const f of FIXTURES) {
    const crlf = f.output.replace(/\n/g, "\r\n"), o = { exitCode: f.header.exit_code, ecosystem: f.header.ecosystem };
    if (classify(crlf, o).class !== classify(f.output, o).class) bad.push(f.name);
  }
  assert.deepEqual(bad, []);
});

test("B8: the frame scan is linear: 5 000 frame starts with 2 000-character lines (10 MB) classify within a bound (a child killed at 5 s; the quadratic scan took 10.3 s for one run; no clock read)", () => {
  const script = `import { classify } from ${JSON.stringify(pathToFileURL(CLI).href)};
    const t = ("  Error Message:\\n" + "x".repeat(2000) + "\\n").repeat(5000);
    for (const eco of [undefined, "dotnet"]) classify(t, { ecosystem: eco, exitCode: 1 });`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 5000 });
  assert.equal(r.signal, null, "the classifier ran past the bound"); assert.equal(r.status, 0, r.stderr);
});

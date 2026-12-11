#!/usr/bin/env node
// Classifies test-runner output as RED (a failing assertion) or one of the non-RED classes.
// Usage: <runner output> | node classify-red.mjs [--exit-code N] [--ecosystem ID]
//        node classify-red.mjs --file <output file> [--exit-code N] [--ecosystem ID]
// Prints {"class": ..., "evidence": "<first matching line>", "red_valid": bool} (plus "exit_code" when one was given).
// Exit: 0 when class is "assertion", 1 for any other class, 2 usage/read error.
// Precedence (first match wins): syntax, compile, import, missing_file, no_tests, setup_crash,
// timeout, assertion, crash, passed, unknown. A non-assertion signal anywhere wins: part of the run never executed.
// A456 (issue 488 C-2): "anywhere" means outside the failure message of a test whose assertion failed. The ecosystem data names the
// frames a runner prints around one failed test (`test_output.frames`: a start line and the line that ends it); a frame in which an
// assertion pattern matches is an assertion frame, and its lines are the asserted values and the test's own message ("Actual: timed out",
// "want a syntax error", "Expected: error CS0103"), so the patterns of every class but assertion and passed are not applied to them.
// A real compile error, syntax error or timeout is printed outside such a frame (the build, the runner, or a frame without an assertion)
// and still wins over an assertion elsewhere.
// The patterns of four classes (compile, no_tests, assertion, passed) are not in this file: they come from `test_output` of the
// ecosystem definition (references/ecosystems.json, a byte-identical copy of control-plane/agents/ecosystems.json, A173), the single
// source for every runner of every ecosystem. An entry may carry `unless`, a pattern that cancels it when the output also shows that
// some test ran (a multi-package `go test`, a solution with several test projects); `unless` is always read on the whole output.
// `passed` (A456, C-3) is a run whose summary says every test passed: RED was expected and the test passed, so the test does not fail for
// the reason claimed. It needs exit code 0 when one is given. The exit code is only a cross-check, never evidence of RED: exit 0 turns an
// assertion into passed (with a pass summary) or unknown (a passing run is not RED), and when no pattern matched and --ecosystem is given,
// an exit code that the definition lists for exactly one of no_tests or compile (and for no other class) names that class. An unknown
// --ecosystem is a usage error.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEcosystems, toRegExp, unsafePattern } from "./ecosystems.mjs";

// The classes whose patterns are NOT runner-specific (the same text means the same thing in every ecosystem).
const SYNTAX = [/SyntaxError/, /IndentationError/, /\bParse error\b/, /\bsyntax error\b/i];
const IMPORT = [/ModuleNotFoundError/, /\bImportError\b/, /Cannot find module/, /ERR_MODULE_NOT_FOUND/, /Failed to resolve import/, /No module named/,
  /unresolved import/, /cannot find package/, /\bLoadError\b/, /cannot load such file/, /Class "[^"]+" not found/, /NoClassDefFoundError/, /Cannot resolve module/];
const MISSING_FILE = [/\bENOENT\b/, /no such file or directory/i, /FileNotFoundError/, /file or directory not found/i, /\bNo such file\b/];
const SETUP_CRASH = [/ERROR at setup of/, /fixture '[^']+' not found/, /Test suite failed to run/, /"before (each|all)" hook/, /Error in (setUp|beforeEach|beforeAll)/i, /OneTimeSetUp/];
const TIMEOUT = [/\btimed out\b/i, /\bETIMEDOUT\b/, /exceeded timeout/i, /timeout of \d+ms exceeded/i];
const CRASH = [/\b(TypeError|ReferenceError|NameError|AttributeError|NoMethodError|NullPointerException|NullReferenceException|KeyError|IndexError|ZeroDivisionError|StackOverflowError)\b/,
  /panic: runtime error/, /Segmentation fault/, /Traceback \(most recent call last\)/];
const plain = (res) => res.map((re) => ({ re, unless: null }));

/** The longest frame read, in lines: a frame whose end line never comes stops here. */
const MAX_FRAME_LINES = 200;
/** What a passing run is told (C-3). */
const PASSED_SAYS = "the run passed: RED was expected, so the test does not fail for the reason claimed";

// A456 (T3, T6, review round 2 B6): a pattern from data is applied only when `unsafePattern` of ecosystems.mjs passes it (it compiles, cannot backtrack badly, no ^\s* under m).
// One that fails is a usage error, fail closed: the classifier stops (exit 2) naming the pattern's key and prints no class; dropping it would change the class (a compile
// pattern left out turns a build error beside an assertion into RED). `ecosystems.mjs check` refuses such a definition too.
const safe = (spec, where) => {
  const m = /^\/(.*)\/([a-z]*)$/s.exec(String(spec));
  const why = m ? unsafePattern(m[1], m[2]) : unsafePattern(String(spec));
  if (why !== "") throw new Error(`ecosystems.json ${where} ${String(spec)} fails the pattern check (${why}); no class is given (fix the definition: node ecosystems.mjs check)`);
  return true;
};

// The entries of one class from the definition: [{ re, unless }], for every ecosystem or only for `ecosystem`.
function entries(data, cls, ecosystem) {
  const out = [];
  for (const e of data.ecosystems) {
    if (ecosystem && e.id !== ecosystem) continue;
    for (const x of e.test_output?.[cls] ?? []) {
      safe(x.pattern, `${e.id} test_output.${cls} pattern`); if (x.unless) safe(x.unless, `${e.id} test_output.${cls} unless`);
      out.push({ re: toRegExp(x.pattern), unless: x.unless ? toRegExp(x.unless) : null, runner: x.runner ?? null });
    }
  }
  return out;
}

function rulesFor(ecosystem) {
  const data = loadEcosystems();
  if (ecosystem && !data.ecosystems.some((e) => e.id === ecosystem)) {
    throw new Error(`unknown ecosystem "${ecosystem}" (known: ${data.ecosystems.map((e) => e.id).join(", ")})`);
  }
  return [
    ["syntax", plain(SYNTAX)],
    ["compile", entries(data, "compile", ecosystem)],
    ["import", plain(IMPORT)],
    ["missing_file", plain(MISSING_FILE)],
    ["no_tests", entries(data, "no_tests", ecosystem)],
    ["setup_crash", plain(SETUP_CRASH)],
    ["timeout", plain(TIMEOUT)],
    ["assertion", entries(data, "assertion", ecosystem)],
    ["crash", plain(CRASH)],
    ["passed", entries(data, "passed", ecosystem)],
  ];
}

// The failure frames of the definition (`test_output.frames`): [{ start, end }], for every ecosystem or only for `ecosystem`.
function framesFor(ecosystem) {
  const out = [];
  for (const e of loadEcosystems().ecosystems) {
    if (ecosystem && e.id !== ecosystem) continue;
    for (const f of e.test_output?.frames ?? []) { safe(f.start, `${e.id} test_output.frames start`); safe(f.end, `${e.id} test_output.frames end`); out.push({ start: toRegExp(f.start), end: toRegExp(f.end) }); }
  }
  return out;
}

const hit = (re, s) => { re.lastIndex = 0; return re.test(s); };

/**
 * The output without the lines of its assertion frames (C-2): a frame starts at a line its `start` matches and runs up to the line its `end`
 * matches (or MAX_FRAME_LINES); it is an assertion frame when an assertion entry matches inside it (and the entry's `unless` does not match
 * the whole output). Returns the text unchanged when there is no such frame.
 */
export function outsideAssertionFrames(text, frames, assertions) {
  if (frames.length === 0) return text;
  // an entry whose `unless` matches the whole output is out, decided once (not per frame)
  const live = assertions.filter(({ unless }) => !(unless && hit(unless, text)));
  const lines = text.split("\n");
  const drop = new Array(lines.length).fill(false);
  let any = false;
  // A456 B8: linear in the output: a line is read once as a possible start and once inside a frame, and the scan goes on after a frame whatever it holds
  for (let i = 0; i < lines.length; i++) {
    const f = frames.find((x) => hit(x.start, lines[i]));
    if (!f) continue;
    let j = i + 1;
    while (j < lines.length && j - i < MAX_FRAME_LINES && !hit(f.end, lines[j])) j++;
    const body = lines.slice(i, j).join("\n");
    if (live.some(({ re }) => hit(re, body))) { for (let k = i; k < j; k++) drop[k] = true; any = true; }
    i = j - 1;
  }
  return any ? lines.filter((_, k) => !drop[k]).join("\n") : text;
}

const firstLine = (text, re) => {
  const m = re.exec(text);
  if (!m) return null;
  const start = text.lastIndexOf("\n", m.index) + 1;
  const end = text.indexOf("\n", m.index);
  return text.slice(start, end < 0 ? undefined : end).trim().slice(0, 200);
};

// The class an exit code names alone: listed for exactly one of the classes of the ecosystem, and that class is not an assertion.
function classOfExitCode(ecosystem, code) {
  const e = loadEcosystems().ecosystems.find((x) => x.id === ecosystem);
  const hits = ["no_tests", "compile", "assertion"].filter((c) => (e?.test_output?.exit_codes?.[c] ?? []).some((x) => String(x.code) === String(code)));
  if (hits.length !== 1 || hits[0] === "assertion") return null;
  // Several runners may share a code (pytest and unittest both exit 5): name every one, not the first listed.
  const xs = e.test_output.exit_codes[hits[0]].filter((y) => String(y.code) === String(code));
  const who = [...new Set(xs.map((y) => `${y.runner}, ${y.source}`))].join("; ");
  return { cls: hits[0], evidence: `exit code ${code} (${who})` };
}

// A signature that belongs to one runner (its entry names it) and an exit code the definition lists for that same runner and class:
// the evidence names that runner alone. A code classified from the code alone (no signature matched) keeps every runner of the code.
function agreeing(ecosystem, cls, code, runner) {
  if (code === null || !ecosystem || !runner || (cls !== "no_tests" && cls !== "compile")) return "";
  const e = loadEcosystems().ecosystems.find((x) => x.id === ecosystem);
  const xs = (e?.test_output?.exit_codes?.[cls] ?? []).filter((y) => String(y.code) === String(code) && y.runner === runner);
  return xs.length ? `; exit code ${code} (${[...new Set(xs.map((y) => y.source))].map((src) => `${runner}, ${src}`).join("; ")})` : "";
}

export function classify(output, opts = {}) {
  // A456 B7: a Windows runner prints CRLF; the patterns are written for LF, so the input is normalised once
  const text = String(output ?? "").replace(/\r\n/g, "\n");
  const code = opts.exitCode === undefined || opts.exitCode === null || opts.exitCode === "" ? null : Number(opts.exitCode);
  const done = (r) => (code === null ? r : { ...r, exit_code: code });
  if (code !== null && !Number.isInteger(code)) throw new Error(`exit code must be an integer, got "${opts.exitCode}"`);
  const rules = rulesFor(opts.ecosystem);
  if (text.trim() === "") {
    const byCode = code !== null && opts.ecosystem ? classOfExitCode(opts.ecosystem, code) : null;
    return done(byCode ? { class: byCode.cls, evidence: byCode.evidence, red_valid: false } : { class: "unknown", evidence: "empty output", red_valid: false });
  }
  const assertions = rules.find(([c]) => c === "assertion")[1];
  const passes = rules.find(([c]) => c === "passed")[1];
  const outside = outsideAssertionFrames(text, framesFor(opts.ecosystem), assertions);
  const passLine = () => {
    for (const { re, unless } of passes) if (hit(re, text) && !(unless && hit(unless, text))) return firstLine(text, re) ?? "";
    return null;
  };
  for (const [cls, list] of rules) {
    // the asserted values and a test's own message are not build or runner output: only assertion and passed read the frames
    const subject = cls === "assertion" || cls === "passed" ? text : outside;
    if (cls === "passed" && code !== null && code !== 0) continue;
    for (const { re, unless, runner } of list) {
      if (!hit(re, subject) || (unless && hit(unless, text))) continue;
      if (cls === "assertion" && code === 0) {
        const p = passLine();
        if (p !== null) return done({ class: "passed", evidence: `${p} (${PASSED_SAYS})`.slice(0, 200), red_valid: false });
        return done({ class: "unknown", evidence: `exit code 0 with an assertion message: a passing run is not RED (${firstLine(text, re) ?? ""})`.slice(0, 200), red_valid: false });
      }
      if (cls === "passed") return done({ class: "passed", evidence: `${firstLine(text, re) ?? ""} (${PASSED_SAYS})`.slice(0, 200), red_valid: false });
      return done({ class: cls, evidence: (firstLine(subject, re) ?? "") + agreeing(opts.ecosystem, cls, code, runner), red_valid: cls === "assertion" });
    }
  }
  const byCode = code !== null && opts.ecosystem ? classOfExitCode(opts.ecosystem, code) : null;
  if (byCode) return done({ class: byCode.cls, evidence: byCode.evidence, red_valid: false });
  return done({ class: "unknown", evidence: "no known runner signature", red_valid: false });
}

const USAGE = "usage: classify-red.mjs [--file <output file>] [--exit-code N] [--ecosystem ID]  (runner output on stdin without --file)";
const main = () => {
  const args = process.argv.slice(2);
  let file = null, exitCode, ecosystem;
  for (let i = 0; i < args.length; i++) {
    const v = args[i + 1];
    if (args[i] === "--file" && v) { file = v; i++; }
    else if (args[i] === "--exit-code" && v !== undefined) { exitCode = v; i++; }
    else if (args[i] === "--ecosystem" && v) { ecosystem = v; i++; }
    else { console.error(USAGE); process.exit(2); }
  }
  let text;
  try { text = readFileSync(file ?? 0, "utf8"); } catch (e) { console.error(`cannot read input: ${e.message}`); process.exit(2); }
  let r;
  try { r = classify(text, { exitCode, ecosystem }); } catch (e) { console.error(`classify-red: ${e.message}`); process.exit(2); }
  console.log(JSON.stringify(r));
  process.exit(r.red_valid ? 0 : 1);
};
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();

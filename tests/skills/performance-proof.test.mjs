import { tempDir } from '../lib/tempdir.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, chmodSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const scripts = join(root, "skills/performance-proof/scripts");
const samples = join(root, "fixtures/performance-proof/samples");
const { compare, stats, thresholds, readSamples, readEnv, worst } = await import(join(scripts, "compare-bench.mjs"));
const { validate, loadDoc } = await import(join(scripts, "validate-performance.mjs"));
const tmp = tempDir("perf-proof-");
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));

// A429: run-bench records the version of every runtime on PATH (dotnet, java, go, ...) in each run; a CI image has them all and the first start of an SDK under a fresh HOME took 15 s,
// paid by whichever run-bench test came first. These tests need only node, sh, test, true, false and git, so every run-bench of this file runs with a PATH that holds exactly those
// (POSIX; elsewhere the PATH is the caller's). The tool_version lines are not asserted by any of them.
const benchEnv = (() => {
  if (process.platform === "win32") return process.env;
  const only = join(tmp, "path-only");
  mkdirSync(only, { recursive: true });
  for (const name of ["sh", "test", "true", "false", "git"]) {
    const found = (process.env.PATH ?? "").split(":").map((d) => join(d, name)).find((f) => existsSync(f));
    if (found) symlinkSync(found, join(only, name));
  }
  return { ...process.env, PATH: only };
})();

const cli = (...args) => spawnSync(process.execPath, [join(scripts, "compare-bench.mjs"), ...args], { encoding: "utf8" });
const pair = (c) => {
  const f = (side) => { for (const ext of ["json", "csv"]) { try { return readSamples(join(samples, `${c}-${side}.${ext}`)); } catch (e) { if (e.code !== "ENOENT") throw e; } } };
  return [f("base"), f("change")];
};
const statusOf = (c, opts = {}) => { const [b, ch] = pair(c); return compare(b.samples, ch.samples, opts).status; };
const has = (e, s) => assert.ok(e.some((x) => x.includes(s)), `expected "${s}" in ${JSON.stringify(e)}`);

const ENV = ["os=Linux 6.8.0 x86_64", "cpu_count=8", "load_avg_before=0.42, 0.40, 0.38", "command=npm run bench", "warmup_runs=1",
  "runs=12", "order=interleaved", "timer=date", "timeout_s=60", "base_rev=abc123", "change_rev=def456+uncommitted",
  "tool_version.node=v22.11.0", "started_at=2026-10-13T10:00:00Z", "load_avg_after=0.45, 0.41, 0.38", "finished_at=2026-10-13T10:02:00Z"].join("\n");
writeFileSync(join(tmp, "env.txt"), ENV + "\n");
const report = (c, ...extra) => {
  const ext = c === "c3" ? "csv" : "json";
  const r = cli("--base", join(samples, `${c}-base.${ext}`), "--change", join(samples, `${c}-change.${ext}`), "--env", join(tmp, "env.txt"), "--tool-source", "package.json scripts.bench", ...extra);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

// --- known answers (fixtures/performance-proof/EXPECTED.md) -------------------------------------------------
test("planted cases give the expected status", () => {
  assert.equal(statusOf("c1"), "FAIL");
  assert.equal(statusOf("c2"), "INCONCLUSIVE");
  assert.equal(statusOf("c3"), "PASS");
  assert.equal(statusOf("c4"), "PASS");
  assert.equal(statusOf("c5"), "INCONCLUSIVE");
  assert.equal(statusOf("c6"), "INCONCLUSIVE");
  assert.equal(statusOf("c8"), "FAIL");
  assert.equal(statusOf("c8", { th: thresholds("", 20) }), "PASS");
  assert.equal(statusOf("c9", { direction: "higher" }), "FAIL");
});
test("traps: noise, tiny samples, equal medians and lower-is-better throughput are never PASS", () => {
  for (const c of ["c2", "c5", "c6"]) assert.notEqual(statusOf(c), "PASS", c);
  assert.equal(statusOf("c9"), "PASS", "read as lower-is-better the throughput drop looks like a win; --direction higher is required");
});
test("unit mismatch is refused, never compared", () => {
  const r = cli("--base", join(samples, "c7-base.json"), "--change", join(samples, "c7-change.json"));
  assert.equal(r.status, 2); assert.equal(r.stdout, ""); assert.match(r.stderr, /unit mismatch: base ms, change s/);
});

// --- statistics ---------------------------------------------------------------------------------------------
test("median, MAD, quartiles and IQR", () => {
  const s = stats([1, 2, 3, 4, 100]);
  assert.equal(s.median, 3); assert.equal(s.mad, 1); assert.equal(s.q1, 2); assert.equal(s.q3, 4); assert.equal(s.iqr, 2);
  assert.equal(s.min, 1); assert.equal(s.max, 100); assert.equal(s.n, 5);
  assert.equal(stats([4, 1, 3, 2]).median, 2.5);
});
test("the bootstrap is deterministic for a seed", () => {
  const [b, c] = pair("c2");
  assert.deepEqual(compare(b.samples, c.samples, { seed: 7 }).delta, compare(b.samples, c.samples, { seed: 7 }).delta);
  assert.notDeepEqual(compare(b.samples, c.samples, { seed: 7 }).delta, compare(b.samples, c.samples, { seed: 8 }).delta);
});
test("worst status: FAIL over INCONCLUSIVE over PASS", () => {
  assert.equal(worst(["PASS", "INCONCLUSIVE"]), "INCONCLUSIVE");
  assert.equal(worst(["INCONCLUSIVE", "FAIL", "PASS"]), "FAIL");
  assert.equal(worst([]), "PASS");
});

// --- thresholds ---------------------------------------------------------------------------------------------
test("thresholds: defaults, config, plan budget wins, invalid values and the min_runs floor", () => {
  assert.deepEqual([thresholds("").regression_pct, thresholds("").noise_pct, thresholds("").min_runs, thresholds("").source], [10, 5, 10, "default"]);
  const y = "risk:\n  x: 1\nperformance:\n  regression_pct: 15  # project budget\n  min_runs: 3\n  noise_pct: abc\nother: 1\n";
  const t = thresholds(y);
  assert.equal(t.regression_pct, 15); assert.equal(t.source, "config"); assert.equal(t.min_runs, 10); assert.equal(t.noise_pct, 5);
  assert.equal(t.notes.length, 2);
  const p = thresholds(y, 25); assert.equal(p.regression_pct, 25); assert.equal(p.source, "plan");
});

// --- sample files -------------------------------------------------------------------------------------------
test("sample files: a failed run, mixed units and non-positive values are refused", () => {
  const w = (n, s) => { writeFileSync(join(tmp, n), s); return join(tmp, n); };
  assert.throws(() => readSamples(w("f.csv", "run,side,value,unit,exit\n1,base,10,ms,0\n2,base,11,ms,1\n")), /exited 1/);
  assert.throws(() => readSamples(w("u.csv", "value,unit\n10,ms\n11,s\n")), /mixed units/);
  assert.throws(() => readSamples(w("z.json", '{"unit":"ms","samples":[1,0]}')), /positive/);
  assert.throws(() => readSamples(w("n.csv", "run,ms\n1,10\n")), /header/);
  assert.deepEqual(readSamples(w("ok.csv", "value,unit\n10,ms\n11.5,ms\n")), { unit: "ms", samples: [10, 11.5] });
});
test("environment file: numbers, tool versions", () => {
  const e = readEnv(ENV);
  assert.equal(e.cpu_count, 8); assert.equal(e.runs, 12); assert.equal(e.tool_versions.node, "v22.11.0"); assert.equal(e.order, "interleaved");
});

// --- validator ----------------------------------------------------------------------------------------------
test("compare-bench reports validate for every status", () => {
  for (const [c, want, extra] of [["c1", "FAIL", []], ["c2", "INCONCLUSIVE", []], ["c3", "PASS", []], ["c9", "FAIL", ["--direction", "higher"]], ["c8", "FAIL", []]]) {
    const r = report(c, ...extra);
    assert.equal(r.status, want, c);
    assert.deepEqual(validate(r), [], c);
  }
});
test("the environment block, tool and both sides are mandatory", () => {
  const a = report("c1"); delete a.environment; has(validate(a), "environment block is mandatory");
  const b = report("c1"); delete b.environment.load_avg_before; b.environment.order = "base-then-change"; has(validate(b), "load_avg_before"); has(validate(b), "interleaved");
  const c = report("c1"); c.tool.source = null; has(validate(c), "tool.source");
  const d = report("c1"); delete d.measurements[0].change; has(validate(d), "change samples are required");
  const e = report("c1"); e.measurements = []; has(validate(e), "at least one measurement");
});
test("status must follow from the samples: no PASS on noise, tiny samples or a tampered median", () => {
  const a = report("c2"); a.status = "PASS"; a.measurements[0].status = "PASS"; has(validate(a), "the samples and thresholds give INCONCLUSIVE");
  const b = report("c1"); b.measurements[0].change.median = 100; has(validate(b), "change.median");
  const c = report("c1"); c.measurements[0].change.samples = c.measurements[0].change.samples.slice(0, 3); has(validate(c), "give INCONCLUSIVE");
  const d = report("c1"); d.status = "INCONCLUSIVE"; has(validate(d), "give FAIL");
  const e = report("c3"); e.thresholds.min_runs = 2; has(validate(e), "min_runs >= 5");
  const f = report("c1"); f.measurements[0].change.unit = "s"; has(validate(f), "unit mismatch");
});
test("INCONCLUSIVE says it is not a FAIL and names the next step", () => {
  const a = report("c2"); a.summary = "M1 is INCONCLUSIVE."; has(validate(a), "not a FAIL");
  const b = report("c2"); delete b.next_step; has(validate(b), "next step");
});
test("no performance claim without a measurement", () => {
  const a = report("c3"); a.summary += " The change is 20% faster overall."; has(validate(a), "claim without a measurement");
  const b = report("c3"); b.summary += " M2 shows lower latency."; has(validate(b), "M2, which is not a measurement");
  const c = report("c3"); c.summary += " Nothing else was checked."; assert.deepEqual(validate(c), []);
});
test("judged findings: no numbers, and they fail only by a written criterion", () => {
  const j = { id: "J1", text: "N+1 query: listOrders loads each order's items in a loop (src/orders.js:42)", path: "src/orders.js", criterion: null, violates_criterion: false };
  const a = report("c3"); a.judged = [j]; assert.deepEqual(validate(a), [], "a judged N+1 alone does not change PASS");
  const b = report("c3"); b.judged = [{ ...j, text: "listOrders is 3x slower" }]; has(validate(b), "no measured number");
  const c = report("c3"); c.judged = [{ ...j, violates_criterion: true }]; has(validate(c), "quote the written spec or plan criterion");
  const d = report("c3"); d.judged = [{ ...j, violates_criterion: true, criterion: "PLAN.md ## Constraints: one query per page load" }]; has(validate(d), "give FAIL");
  d.status = "FAIL"; assert.deepEqual(validate(d), []);
});
test("UNSUPPORTED: no tool, no measurement, never PASS", () => {
  const u = { schema_version: 1, status: "UNSUPPORTED", unsupported_reason: "no benchmark command in package.json, Makefile or CI config", tool: null, environment: null,
    thresholds: null, measurements: [], judged: [], summary: "No benchmark tool exists in the project; nothing was measured.", next_step: "the user adds a benchmark command or waives the check" };
  assert.deepEqual(validate(u), []);
  has(validate({ ...u, measurements: report("c3").measurements }), "UNSUPPORTED has no measurements");
  has(validate({ ...u, unsupported_reason: "" }), "missing benchmark tool");
  has(validate({ ...u, summary: "Looks about 5% faster by reading the code." }), "claim without a measurement");
  has(validate({ ...u, status: "PASS", unsupported_reason: undefined }), "at least one measurement");
});
test("a REPORT.md is read through its json block", () => {
  const p = join(tmp, "REPORT.md");
  writeFileSync(p, "# Performance\n\n```json\n" + JSON.stringify(report("c3")) + "\n```\n");
  assert.deepEqual(validate(loadDoc(p)), []);
  const v = spawnSync(process.execPath, [join(scripts, "validate-performance.mjs"), p], { encoding: "utf8" });
  assert.equal(v.status, 0, v.stderr); assert.match(v.stdout, /valid: PASS/);
});

// --- run-bench.mjs smoke (Node since A234; the shell twin passed the same expectations) (a trivial command, short N; no timing is asserted) -----------------------------------
test("run-bench.mjs: interleaved samples, environment and exit codes", () => {
  const a = join(tmp, "wt-base"), b = join(tmp, "wt-change"), out = join(tmp, "bench");
  mkdirSync(a); mkdirSync(b);
  writeFileSync(join(b, "marker"), "");
  const run = (...args) => spawnSync(process.execPath, [join(scripts, "run-bench.mjs"), ...args], { encoding: "utf8", timeout: 60000, env: benchEnv });
  const r = run("--base", a, "--change", b, "--runs", "2", "--warmup", "1", "--timeout", "30", "--out", out, "--", "sh", "-c", "test -d .");
  assert.equal(r.status, 0, r.stderr);
  for (const side of ["base", "change"]) {
    const rows = readFileSync(join(out, `${side}.csv`), "utf8").trim().split("\n");
    assert.equal(rows[0], "run,side,value,unit,exit,started_at");
    assert.equal(rows.length, 3);
    for (const row of rows.slice(1)) assert.match(row, new RegExp(`^\\d,${side},\\d+\\.\\d{3},ms,0,\\d{4}-`));
    assert.equal(readSamples(join(out, `${side}.csv`)).samples.length, 2);
  }
  const env = readEnv(readFileSync(join(out, "environment.txt"), "utf8"));
  for (const k of ["os", "load_avg_before", "load_avg_after", "command", "started_at", "finished_at", "timer"]) assert.ok(env[k], k);
  assert.equal(env.runs, 2); assert.equal(env.warmup_runs, 1); assert.equal(env.order, "interleaved"); assert.ok(env.cpu_count >= 1);
  // The command really ran in each directory: a command that only passes in the change directory fails on base.
  const f = run("--base", a, "--change", b, "--runs", "1", "--warmup", "0", "--timeout", "30", "--out", join(tmp, "bench2"), "--", "test", "-f", "marker");
  assert.equal(f.status, 1);
  assert.match(readFileSync(join(tmp, "bench2/base.csv"), "utf8"), /^1,base,[\d.]+,ms,1,/m);
  assert.match(readFileSync(join(tmp, "bench2/change.csv"), "utf8"), /^1,change,[\d.]+,ms,0,/m);
  assert.throws(() => readSamples(join(tmp, "bench2/base.csv")), /not a sample/);
  assert.equal(run("--base", a, "--change", b, "--runs", "1", "--timeout", "5", "--out", out, "--", "true").status, 2);
  assert.equal(run("--base", a, "--change", join(tmp, "missing"), "--runs", "1", "--out", out, "--", "true").status, 2);
  assert.equal(run("--base", a, "--change", b, "--runs", "1", "--out", out).status, 2);
});

// The limit, the grace period and the readiness of the commands are EVENTS here, not durations (issue 266, A277): runCommand takes an injectable clock that the test steps by
// hand, and the commands are real processes that report over a local socket (a Unix socket, a named pipe on Windows): a process that has connected is up, a socket that closes
// is a process that is gone (the kernel closes it at exit, even for a zombie that nothing reaps), and a byte on it says that a signal arrived. Nothing polls `ps` or a pid and
// nothing sleeps, so the test does not depend on a reaping init: PID 1 of a container without one never reaps an orphan, which is why the old `kill(pid, 0)` check saw
// the killed grandchild as still alive there. The process of the group that has children reaps them itself (see GROUP_LEADER).
const handClock = () => {
  let t = 0; /** @type {Array<{ fn: () => void, due: number }>} */ let q = [];
  return {
    now: () => t, pending: () => q.length,
    setTimeout: (fn, ms) => { const h = { fn, due: t + ms }; q.push(h); return h; },
    clearTimeout: (h) => { q = q.filter((x) => x !== h); },
    advance(to) { t = to; for (const h of q.filter((x) => x.due <= to).sort((a, b) => a.due - b.due)) { q = q.filter((x) => x !== h); h.fn(); } },
  };
};
let socketCount = 0;
const socketPath = () => (process.platform === "win32" ? `\\\\.\\pipe\\perf-proof-${process.pid}-${++socketCount}` : join(tmp, `s${++socketCount}`));
/** A server that hands the first connection to the test; `lines(sock)` then gives the newline-terminated messages of that connection one promise at a time. */
async function listenOnce() {
  const path = socketPath(); let hand; const first = new Promise((ok) => { hand = ok; });
  const server = createServer((c) => hand(c));
  await new Promise((ok) => server.listen(path, ok));
  return { path, first, close: () => new Promise((ok) => server.close(ok)) };
}
const closed = (sock) => new Promise((ok) => sock.on("close", ok));
function lines(sock) {
  let buf = "", waiting = null; const got = [];
  sock.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (waiting) { const w = waiting; waiting = null; w(l); } else got.push(l); } });
  return () => (got.length > 0 ? Promise.resolve(got.shift()) : new Promise((ok) => { waiting = ok; }));
}
// A leader whose grandchild starts in the leader's group; the leader reaps it on TERM (its exit event), and only then dies BY the signal, as a plain process would. The grandchild
// reports the pid of its parent, the leader, so that a failed test can still stop the group it started.
const GROUP_LEADER = `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify('const s = require("node:net").connect(process.argv[1], () => s.write(process.ppid + "\\n"));')}, process.argv[1]], { stdio: "inherit" });
let gone = false, termed = false;
const end = () => { if (gone && termed) { process.removeAllListeners("SIGTERM"); process.kill(process.pid, "SIGTERM"); } };
c.on("exit", () => { gone = true; end(); });
process.on("SIGTERM", () => { termed = true; end(); });`;
// A process that reports its pid, tells over the socket that TERM arrived and ignores it: only KILL ends it.
const TERM_IGNORER = `const s = require("node:net").connect(process.argv[1], () => s.write(process.pid + "\\n")); process.on("SIGTERM", () => s.write("term\\n"));`;
/** After the test, when it failed or timed out: the groups of the leaders it reported are killed and its servers closed, so that a failure ends the test run instead of leaving processes behind. */
const afterFailure = (t, leaders, servers) => t.after(() => {
  if (t.passed !== false) return;
  for (const pid of leaders) { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } }
  for (const sv of servers) sv.close();
});

test("run-bench.mjs: a run over the limit gets its whole process group stopped and is recorded as failed (143)", { timeout: 20000 }, async (t) => {
  const { runCommand } = await import(join(scripts, "run-bench.mjs"));
  const d = join(tmp, "grp"); mkdirSync(d); const log = join(d, "log"); writeFileSync(log, "");
  const rv = await listenOnce(), rk = await listenOnce(); const leaders = [];
  afterFailure(t, leaders, [rv, rk]);
  {
    // the command starts a grandchild that would outlive it: the grandchild reports in, and only then does the limit pass
    const clock = handClock();
    const run = runCommand({ argv: [process.execPath, "-e", GROUP_LEADER, rv.path], cwd: d, logFile: log, label: "x", timeoutMs: 700, graceMs: 300, clock });
    const grandchild = await rv.first; const dead = closed(grandchild); const said = lines(grandchild);
    leaders.push(Number(await said()));
    assert.equal(clock.pending(), 1, "only the limit is armed");
    clock.advance(700);
    const r = await run;
    assert.equal(r.rc, 143); assert.equal(r.ms, 700);
    await dead; // the grandchild is gone: if the group had not been stopped this socket stays open and the test ends at its timeout
    assert.equal(clock.pending(), 0, "the finished run leaves no timer");
    await rv.close();
    // a command that ignores TERM is killed at the end of the grace period: the grace period starts at the limit and is a second event
    const clock2 = handClock();
    const k = runCommand({ argv: [process.execPath, "-e", TERM_IGNORER, rk.path], cwd: d, logFile: log, label: "y", timeoutMs: 300, graceMs: 300, clock: clock2 });
    const said2 = lines(await rk.first);
    leaders.push(Number(await said2()));
    clock2.advance(300);
    assert.equal(await said2(), "term"); // TERM was delivered and ignored; now the grace period ends
    assert.equal(clock2.pending(), 1, "the kill is armed");
    clock2.advance(600);
    assert.equal((await k).rc, 137);
    await rk.close();
  }
  const m = await runCommand({ argv: ["no-such-program-173d"], cwd: d, logFile: log, label: "z", timeoutMs: 5000 });
  assert.equal(m.rc, 127); assert.match(readFileSync(log, "utf8"), /== z\nno-such-program-173d: not found/);
});
test("run-bench.mjs: usage errors are exit 2 with a run-bench: message; --help is exit 0", () => {
  const a = join(tmp, "ub1"), run = (...args) => spawnSync(process.execPath, [join(scripts, "run-bench.mjs"), ...args], { encoding: "utf8", env: benchEnv });
  mkdirSync(a, { recursive: true });
  for (const args of [["--bogus"], ["--base"], ["--base", a, "--change", a, "--out", join(tmp, "o"), "--runs", "0", "--", "true"], ["--base", a, "--change", a, "--out", join(tmp, "o"), "--runs", "1", "--warmup", "x", "--", "true"]]) {
    const r = run(...args); assert.equal(r.status, 2, args.join(" ")); assert.match(r.stderr, /^run-bench: /);
  }
  const h = run("--help"); assert.equal(h.status, 0); assert.match(h.stdout, /Usage: node run-bench\.mjs/);
  // a warmup that fails stops the run before anything is sampled
  const w = run("--base", a, "--change", a, "--out", join(tmp, "o2"), "--runs", "1", "--warmup", "1", "--", "false");
  assert.equal(w.status, 2); assert.match(w.stderr, /warmup run 1 on base exited 1/);
});
test("run-bench.mjs: reads only its own ecosystem definition and imports nothing outside the skill", () => {
  const src = readFileSync(join(scripts, "run-bench.mjs"), "utf8");
  for (const m of src.matchAll(/from\s+["']([^"']+)["']/g)) assert.ok(m[1].startsWith("node:") || ["./ecosystems.mjs", "./winprog.mjs"].includes(m[1]), m[1]);
  assert.match(src, /references", "ecosystems\.json"/);
});

// fix round 1 (F3, F5, F6)
test("run-bench.mjs: a command that traps TERM and exits 0 after the limit is a failed run (143), not a sample", async () => {
  const { runCommand } = await import(join(scripts, "run-bench.mjs"));
  const d = join(tmp, "trap"); mkdirSync(d); const log = join(d, "log"); writeFileSync(log, "");
  const r = await runCommand({ argv: ["sh", "-c", "trap 'exit 0' TERM; sleep 10 & wait"], cwd: d, logFile: log, label: "t", timeoutMs: 400, graceMs: 2000 });
  assert.equal(r.rc, 143);
  const ok = await runCommand({ argv: ["sh", "-c", "exit 0"], cwd: d, logFile: log, label: "ok", timeoutMs: 5000 });
  assert.equal(ok.rc, 0);
});
test("run-bench.mjs: SECURITY a node planted in the project is not run for tool_version; a symlinked script path still runs", () => {
  const a = join(tmp, "pl-a"), b = join(tmp, "pl-b"), out = join(tmp, "pl-out"), marker = join(tmp, "pl-ran");
  mkdirSync(a); mkdirSync(b);
  writeFileSync(join(a, "node"), `#!/bin/sh\n: > ${marker}\necho v99\n`); chmodSync(join(a, "node"), 0o755);
  const link = join(tmp, "pl-scripts"); symlinkSync(scripts, link);
  const r = spawnSync(process.execPath, [join(link, "run-bench.mjs"), "--base", a, "--change", b, "--runs", "1", "--warmup", "0", "--out", out, "--", "true"], { cwd: a, encoding: "utf8", env: { ...process.env, PATH: `.::rel:${benchEnv.PATH}` } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /run-bench: 1 runs per side/);
  assert.equal(existsSync(marker), false, "the planted node ran");
  assert.doesNotMatch(readFileSync(join(out, "environment.txt"), "utf8"), /v99/);
});

// --- review round: verified thresholds, plan budget, direction of claims, copied data, submission text ------
const { planBudget } = await import(join(scripts, "compare-bench.mjs"));
const { submission } = await import(join(scripts, "validate-performance.mjs"));
import { parseFindingRows } from "../../control-plane/agents/scripts/core/submit.mjs";
/** A424: the FAIL rows pass the `--findings` check of `agent.sh submit` for ROLE (the same function), and without their `rule:` segment they are refused, naming the row. */
const submitsRows = (rows, role) => {
  const text = `${rows.join("\n")}\n`;
  assert.ok(rows.some((r) => /^\|? *(?:[A-Z_]+-\d+ *\| *)?blocking *\|/.test(r)), "no blocking row to submit");
  assert.equal(parseFindingRows(text, role).error, "");
  assert.match(parseFindingRows(text.replace(/; rule: [a-z-]+/g, ""), role).error, /^blocking row \d+ has no rule id from the shipped list/);
};

const vcli = (...args) => spawnSync(process.execPath, [join(scripts, "validate-performance.mjs"), ...args], { encoding: "utf8" });
const save = (name, doc) => { const p = join(tmp, name); writeFileSync(p, JSON.stringify(doc)); return p; };

test("plan budget: read from the performance_critical flag line in ## Risk only, bounded to (0, 100]", () => {
  const b = (t) => planBudget(t).budget;
  assert.equal(b("# Plan\n\n## Risk\n\nperformance_critical: yes budget_pct=5\nconcurrency: no\n"), 5);
  assert.equal(b("## Risk\n- performance_critical: yes (p50) budget_pct=7.5\n"), 7.5);
  assert.equal(b("## Risk\nperformance_critical: yes budget_pct=100\n"), 100);
  assert.equal(b("## Risk\nperformance_critical: no budget_pct=5\n"), null);
  assert.equal(b("## Notes\nperformance_critical: yes budget_pct=5\n"), null);
  assert.deepEqual(planBudget("## Risk\nperformance_critical: yes\n"), { budget: null, note: null });
  for (const v of ["0", "150", "abc", "-5", ""]) {
    const r = planBudget(`## Risk\nperformance_critical: yes budget_pct=${v}\n`);
    assert.equal(r.budget, null, v); assert.match(r.note, /not a number in \(0, 100\]/, v);
  }
});
test("--budget-pct is a what-if: source cli (unverified), refused by the validator, which has no such option", () => {
  const r = report("c8", "--budget-pct", "20");
  assert.equal(r.status, "PASS"); assert.equal(r.thresholds.source, "cli (unverified)");
  has(validate(r), "source default|config|plan");
  assert.equal(cli("--base", join(samples, "c8-base.json"), "--change", join(samples, "c8-change.json"), "--budget-pct", "150").status, 2);
  assert.equal(vcli(save("c8cli.json", r), "--budget-pct", "20").status, 2);
});
test("an unparseable plan budget is a note in the report and the validator refuses that plan", () => {
  const plan = join(tmp, "PLAN-bad.md"); writeFileSync(plan, "## Risk\n\nperformance_critical: yes budget_pct=lots\n");
  const r = report("c8", "--plan", plan);
  assert.equal(r.thresholds.source, "default"); assert.match(r.thresholds.notes[0], /budget_pct=lots is not a number/);
  assert.deepEqual(validate(r), []);
  const v = vcli(save("c8bad.json", r), "--plan", plan);
  assert.equal(v.status, 1); assert.match(v.stderr, /budget_pct=lots is not a number/);
});
test("self-declared thresholds are caught when the config or plan is given", () => {
  const a = report("c1"); a.thresholds.regression_pct = 50; a.measurements[0].status = "PASS"; a.status = "PASS";
  // recomputed with its own (forged) threshold the report is consistent, so only the project's config exposes it
  assert.equal(validate(a).length, 0);
  has(validate(a, { expected: thresholds("") }), "the project's config and plan give 10");
  const cfg = join(tmp, "config.yaml"); writeFileSync(cfg, "performance:\n  regression_pct: 20\n");
  const plan = join(tmp, "PLAN.md"); writeFileSync(plan, "## Risk\n\nperformance_critical: yes budget_pct=20\n");
  const forged = save("forged.json", a);
  assert.equal(vcli(forged, "--config", cfg).status, 1);
  assert.match(vcli(forged).stdout, /thresholds unverified/);
  const b = report("c8", "--plan", plan); assert.equal(b.thresholds.source, "plan"); assert.equal(b.status, "PASS");
  const ok = vcli(save("c8plan.json", b), "--config", cfg, "--plan", plan);
  assert.equal(ok.status, 0, ok.stderr); assert.doesNotMatch(ok.stdout, /unverified/);
  const wrong = vcli(save("c8plan2.json", b), "--config", cfg);
  assert.equal(wrong.status, 1); assert.match(wrong.stderr, /source: is plan, the project's config and plan give config/);
  assert.equal(cli("--base", join(samples, "c8-base.json"), "--change", join(samples, "c8-change.json"), "--plan", plan, "--budget-pct", "5").status, 2);
});
test("environment runs must match the samples; identical sides are copied data", () => {
  const a = report("c1"); a.environment.runs = 20; has(validate(a), "environment.runs is 20");
  const b = report("c3"); b.measurements[0].change.samples = [...b.measurements[0].base.samples]; has(validate(b), "copied data");
});
test("a cited claim must agree in direction with its measurement", () => {
  const a = report("c1"); a.summary += " M1 shows the change is faster."; has(validate(a), "claims an improvement, but M1");
  const b = report("c4"); b.summary += " M1 is a slowdown."; has(validate(b), "claims a regression, but M1");
  const c = report("c4"); c.summary += " M1 shows no regression."; assert.deepEqual(validate(c), []);
  const d = report("c4"); d.summary += " M1: the change is faster."; assert.deepEqual(validate(d), []);
  const e = report("c1"); e.summary += " M1 and again M1 say faster."; assert.equal(validate(e).filter((x) => x.includes("claims an improvement")).length, 1);
});
test("--rows: INCONCLUSIVE and UNSUPPORTED reasons carry their prefix, FAIL gives blocking rows", () => {
  const i = submission(report("c2")); assert.equal(i.result, "UNSUPPORTED"); assert.match(i.reason, /^performance INCONCLUSIVE: M1 noise .*; not a FAIL; /);
  const f = submission(report("c1")); assert.equal(f.result, "FAIL"); assert.match(f.rows[0], /^blocking\|-\|M1 wall_time: median regression 30 % > threshold 10 %/);
  const r = vcli(save("c2.json", report("c2")), "--config", join(tmp, "none.yaml"), "--rows");
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^result: UNSUPPORTED\nreason: performance INCONCLUSIVE: /m);
});
test("calibration: deterministic, and no PASS or FAIL against the truth on clean data", async () => {
  const { calibrate } = await import(join(scripts, "calibrate.mjs"));
  const o = { trials: 30, noise: [3], effects: [0, 15], runs: [10], resamples: 300 };
  const a = calibrate(o);
  assert.deepEqual(a, calibrate(o));
  assert.equal(a[0].FAIL, 0); assert.equal(a[1].PASS, 0);
});

// --- review round 2 (A93): pinned bootstrap, direction from the unit, unverified thresholds never PASS ---------
const reshop = (doc, opts) => {
  // a tamperer recomputes everything consistently with the chosen constants, so only the pinning catches it
  const m = doc.measurements[0];
  const r = compare(m.base.samples, m.change.samples, { th: doc.thresholds, direction: m.direction, ...opts });
  Object.assign(m, { delta: r.delta, status: r.status, reason: r.reason, direction: opts.direction ?? m.direction });
  doc.status = r.status;
  return doc;
};
test("H1: the bootstrap seed, resamples and confidence are pinned; any other value is invalid", () => {
  assert.deepEqual(validate(report("c3")), []);
  has(validate(reshop(report("c2"), { seed: 19 })), "needs seed 1, resamples 2000 and confidence 0.95");
  has(validate(reshop(report("c2"), { resamples: 5000 })), "needs seed 1");
  const c = report("c3"); c.measurements[0].delta.confidence = 0.9; has(validate(c), "needs seed 1");
  const d = report("c3"); d.thresholds.confidence = 0.9; has(validate(d), "confidence 0.95 (pinned)");
  const e = report("c3"); delete e.measurements[0].delta.seed; has(validate(e), "needs seed 1");
  const f = cli("--base", join(samples, "c3-base.csv"), "--change", join(samples, "c3-change.csv"), "--seed", "19");
  assert.equal(f.status, 2, "compare-bench has no --seed");
});
test("H2: direction follows the unit; higher on a time and lower on a rate are refused", () => {
  const r = cli("--base", join(samples, "c1-base.json"), "--change", join(samples, "c1-change.json"), "--direction", "higher");
  assert.equal(r.status, 2); assert.match(r.stderr, /contradicts unit ms/);
  const l = cli("--base", join(samples, "c9-base.json"), "--change", join(samples, "c9-change.json"), "--direction", "lower");
  assert.equal(l.status, 2); assert.match(l.stderr, /contradicts unit ops\/s/);
  assert.equal(report("c9").status, "FAIL", "a rate without --direction is higher-is-better");
  assert.equal(report("c9").measurements[0].direction, "higher");
  // a +30 % time regression recomputed as higher-is-better becomes PASS; the validator refuses the direction
  const t = reshop(report("c1"), { direction: "higher" }); assert.equal(t.status, "PASS");
  has(validate(t), "unit ms (metric wall_time) is lower-is-better");
  const u = reshop(report("c1"), { direction: "higher" }); u.measurements[0].unit = "points"; has(validate(u), "metric wall_time) is lower-is-better");
  for (const [unit, want] of [["ms", "lower"], ["ns/op", "lower"], ["s", "lower"], ["µs", "lower"], ["ops/s", "higher"], ["req/s", "higher"], ["MB/s", "higher"], ["score", null]])
    assert.equal(cbUnitDirection(unit), want, unit);
});
const { unitDirection: cbUnitDirection } = await import(join(scripts, "compare-bench.mjs"));
test("M1: an unverified PASS is submitted as UNSUPPORTED with a blocking INCONCLUSIVE reason; only verified thresholds can PASS", () => {
  const cfg = join(tmp, "cfg-m1.yaml"); writeFileSync(cfg, "");
  const plan = join(tmp, "PLAN-m1.md"); writeFileSync(plan, "## Risk\n\nperformance_critical: yes\n");
  const f = save("c3-m1.json", report("c3"));
  const bare = vcli(f, "--rows");
  assert.equal(bare.status, 0, bare.stderr); assert.match(bare.stdout, /thresholds unverified/);
  assert.match(bare.stdout, /^result: UNSUPPORTED\nreason: performance INCONCLUSIVE: thresholds unverified/m);
  const half = vcli(f, "--config", cfg, "--rows");
  assert.match(half.stdout, /^result: UNSUPPORTED$/m, "--config without --plan is not verified");
  const both = vcli(f, "--config", cfg, "--plan", plan, "--rows");
  assert.equal(both.status, 0, both.stderr); assert.match(both.stdout, /^result: PASS$/m); assert.doesNotMatch(both.stdout, /unverified/);
  assert.equal(submission(report("c1"), undefined, { verified: false }).result, "FAIL", "a FAIL stays blocking");
});
test("L2: percent thresholds are bounded to (0, 100] in config and report", () => {
  const t = thresholds("performance:\n  regression_pct: 1000\n  noise_pct: 101\n");
  assert.equal(t.regression_pct, 10); assert.equal(t.noise_pct, 5); assert.equal(t.source, "default"); assert.equal(t.notes.length, 2);
  assert.equal(thresholds("performance:\n  regression_pct: 100\n").regression_pct, 100);
  const r = report("c3"); r.thresholds.noise_pct = 1000; has(validate(r), "in (0, 100]");
});

// --- re-review (A93): unit aliases; a unit without a known direction needs the plan's direction ---------------
const { planDirection } = await import(join(scripts, "compare-bench.mjs"));
test("unit aliases are times or rates in any case; µ/μ read as u", () => {
  for (const u of ["milliseconds", "msec", "MS", "Ms", "seconds", "sec", "usec", "nsec", "μs", "µs", "ns/op", "ms per op", "Minutes"]) assert.equal(cbUnitDirection(u), "lower", u);
  for (const u of ["ops/sec", "req/s", "fps", "Hz", "MB/s", "ops per second"]) assert.equal(cbUnitDirection(u), "higher", u);
  for (const u of ["score", "points", "bytes", "custom"]) assert.equal(cbUnitDirection(u), null, u);
  // an alias with --direction higher is refused like ms
  const w = (n, unit, xs) => { const p = join(tmp, n); writeFileSync(p, JSON.stringify({ unit, samples: xs })); return p; };
  const base = readSamples(join(samples, "c1-base.json")).samples, change = readSamples(join(samples, "c1-change.json")).samples;
  for (const unit of ["milliseconds", "MS", "μs"]) {
    const r = cli("--base", w(`b-${unit}.json`, unit, base), "--change", w(`c-${unit}.json`, unit, change), "--metric", "value", "--direction", "higher");
    assert.equal(r.status, 2, unit); assert.match(r.stderr, /contradicts unit/, unit);
  }
  const t = reshop(report("c1"), { direction: "higher" }); t.measurements[0].unit = "MSEC"; t.measurements[0].metric = "value";
  has(validate(t), "unit MSEC (metric value) is lower-is-better");
});
test("a unit without a known direction needs direction= on the plan's flag line, in compare-bench and the validator", () => {
  assert.equal(planDirection("## Risk\n\nperformance_critical: yes budget_pct=5 direction=higher\n"), "higher");
  assert.equal(planDirection("## Notes\nperformance_critical: yes direction=higher\n"), null);
  const w = (n, xs) => { const p = join(tmp, n); writeFileSync(p, JSON.stringify({ unit: "score", samples: xs })); return p; };
  const base = readSamples(join(samples, "c9-base.json")).samples, change = readSamples(join(samples, "c9-change.json")).samples;
  const b = w("score-b.json", base), c = w("score-c.json", change);
  for (const d of [[], ["--direction", "lower"], ["--direction", "higher"]]) {
    const r = cli("--base", b, "--change", c, ...d); assert.equal(r.status, 2, d.join(" ")); assert.match(r.stderr, /has no known direction/);
  }
  const plan = join(tmp, "PLAN-dir.md"); writeFileSync(plan, "## Risk\n\nperformance_critical: yes direction=higher\n");
  const r = cli("--base", b, "--change", c, "--plan", plan, "--env", join(tmp, "env.txt"), "--tool-source", "package.json");
  assert.equal(r.status, 0, r.stderr);
  const doc = JSON.parse(r.stdout); assert.equal(doc.measurements[0].direction, "higher"); assert.equal(doc.status, "FAIL");
  assert.equal(cli("--base", b, "--change", c, "--plan", plan, "--direction", "lower").status, 2);
  has(validate(doc), "unit score has no known direction");
  assert.deepEqual(validate(doc, { planDir: "higher" }), []);
  has(validate(doc, { planDir: "lower" }), "PLAN.md declares direction=lower");
  const cfg = join(tmp, "cfg-dir.yaml"); writeFileSync(cfg, "");
  const v = vcli(save("score.json", doc), "--config", cfg, "--plan", plan);
  assert.equal(v.status, 0, v.stderr);
  const bad = join(tmp, "PLAN-ms-higher.md"); writeFileSync(bad, "## Risk\n\nperformance_critical: yes direction=higher\n");
  assert.match(cli("--base", join(samples, "c1-base.json"), "--change", join(samples, "c1-change.json"), "--plan", bad).stderr, /contradicts unit ms/);
});

test("A424: the FAIL rows of validate-performance pass the submit check of the reviewer (a rule id on every blocking row)", () => {
  const f = submission(report("c1")); assert.equal(f.result, "FAIL");
  submitsRows(f.rows, "reviewer");
});

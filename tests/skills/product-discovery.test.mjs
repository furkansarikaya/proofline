import { tempDir } from '../lib/tempdir.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SKILL = fileURLToPath(new URL("../../skills/product-discovery/", import.meta.url));
const run = (script, args) => spawnSync("node", [join(SKILL, "scripts", script), ...args], { encoding: "utf8" });
const json = (script, args) => { const r = run(script, [...args, "--json"]); return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, err: r.stderr }; };
const rules = (r) => r.out.findings.map((f) => f.rule);

const INTERVIEWS = [
  "# Interviews: orders export", "", "- INT-1 finance lead, 2026-10-01", "",
  '- C-1 Finance copies about 400 rows each month. [fact: interview INT-1 "I copy around 400 rows every month"]', "",
].join("\n");
// the profile block and the implications that a competitor table needs (all values unknown is an honest profile)
const PROFILE = "\n## Profiles\n\n### Acme\n- sells to: unknown\n- positioning: unknown\n- pricing model: unknown\n- praised: unknown\n- complained: unknown\n- switching cost: unknown\n\n## Implications for us\n\n- Acme's price page sets the number we compare with.\n";
// RESEARCH.md around a list of claim lines: a search plan before, the gaps after
const research = (claims, plan = "- SQ-1 What does Acme charge?; queries: \"acme pricing\" | \"acme per seat\"; sources: pricing, reviews", gaps = "- SQ-1 No second price source found.") =>
  `# R\n\n## Search plan\n\n${plan}\n\n## Claims\n\n${claims}\n\n## Searched, not found\n\n${gaps}\n`;
const RAW = "Interviewer: how do you export?\nFinance:   I copy around\n400 rows every month, by hand.\n";

// a project with docs/product/x/INTERVIEWS.md and the raw text of INT-1 under .agents/local
function project(files = {}) {
  const root = tempDir("product-discovery-");
  const dir = join(root, "docs/product/x");
  mkdirSync(dir, { recursive: true });
  for (const [n, t] of Object.entries({ "INTERVIEWS.md": INTERVIEWS, ...files })) writeFileSync(join(dir, n), t);
  mkdirSync(join(root, ".agents/local/product-discovery/x/interviews"), { recursive: true });
  writeFileSync(join(root, ".agents/local/.gitignore"), "*\n");
  writeFileSync(join(root, ".agents/local/product-discovery/x/interviews/INT-1.txt"), RAW);
  return root;
}
const git = (root, ...a) => { const r = spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" }); return r; };

test("a quote that occurs in the raw text (whitespace-normalised) passes; an absent quote or a missing raw text is rejected", () => {
  const root = project();
  assert.equal(run("check-quotes.mjs", ["x", "--root", root]).status, 0);
  writeFileSync(join(root, "docs/product/x/INTERVIEWS.md"), INTERVIEWS.replace("I copy around 400 rows every month", "I copy nearly 500 rows every month").replace("about 400", "about 500"));
  const bad = json("check-quotes.mjs", ["x", "--root", root]);
  assert.equal(bad.status, 1);
  assert.deepEqual(rules(bad), ["quote-not-in-raw"]);
  rmSync(join(root, ".agents/local/product-discovery/x/interviews/INT-1.txt"));
  const gone = json("check-quotes.mjs", ["x", "--root", root]);
  assert.equal(gone.status, 1);
  assert.deepEqual(rules(gone), ["unverifiable"]);
  rmSync(root, { recursive: true, force: true });
});

test("raw interview text is not tracked by git and is ignored", () => {
  const root = project();
  git(root, "init", "-q", "-b", "main");
  assert.equal(run("check-quotes.mjs", ["x", "--privacy", "--root", root]).status, 0);
  const f = ".agents/local/product-discovery/x/interviews/INT-1.txt";
  git(root, "add", "-f", f);
  const tracked = json("check-quotes.mjs", ["x", "--privacy", "--root", root]);
  assert.equal(tracked.status, 1);
  assert.match(tracked.out.findings[0].message, /tracked by git/);
  git(root, "rm", "-q", "--cached", f);
  rmSync(join(root, ".agents/local/.gitignore"));
  const open = json("check-quotes.mjs", ["x", "--privacy", "--root", root]);
  assert.equal(open.status, 1);
  assert.match(open.out.findings[0].message, /not ignored/);
  rmSync(root, { recursive: true, force: true });
});

test("a competitor cell older than product.stale_days is flagged stale; a value without its source is rejected", () => {
  const head = "| Competitor | Attribute | Value | Source | Observed | Quote |\n|---|---|---|---|---|---|\n";
  const row = (date) => `| Acme | Price | 10 USD per month | https://acme.example/pricing | ${date} | "From 10 USD per month" |\n`;
  const root = project({ "COMPETITORS.md": head + row("2026-10-01") + "| Acme | Formats | | | | |\n" + PROFILE });
  const fresh = json("check-competitors.mjs", ["x", "--root", root, "--today", "2026-10-20"]);
  assert.equal(fresh.status, 0);
  assert.deepEqual(fresh.out.stale, []);
  const old = json("check-competitors.mjs", ["x", "--root", root, "--today", "2027-01-20"]);
  assert.equal(old.status, 0);
  assert.equal(old.out.stale.length, 1);
  assert.equal(old.out.stale[0].ageDays, 111);
  assert.match(run("check-competitors.mjs", ["x", "--root", root, "--today", "2027-01-20"]).stderr, /stale: .*Acme \/ Price/);
  mkdirSync(join(root, ".agents"), { recursive: true });
  writeFileSync(join(root, ".agents/config.yaml"), "product:\n  stale_days: 200\n");
  assert.equal(json("check-competitors.mjs", ["x", "--root", root, "--today", "2027-01-20"]).out.stale.length, 0);
  writeFileSync(join(root, "docs/product/x/COMPETITORS.md"), head + "| Acme | Price | 10 USD per month | | | |\n" + PROFILE);
  const unverifiable = json("check-competitors.mjs", ["x", "--root", root, "--today", "2026-10-20"]);
  assert.equal(unverifiable.status, 1);
  assert.deepEqual(rules(unverifiable), ["unverifiable-value"]);
  rmSync(root, { recursive: true, force: true });
});

test("a number is accepted only as a sourced fact whose quote holds it", () => {
  const ok = '- C-5 The market is worth 2.4 billion USD. [fact: web https://r.example/m accessed 2026-10-01 "worth 2.4 billion USD in 2025"]';
  const root = project({ "RESEARCH.md": research(`${ok}\n- C-2 Teams export weekly. [assumption: value]`) });
  assert.equal(run("check-research.mjs", ["x", "--root", root]).status, 0);
  const w = (t) => { writeFileSync(join(root, "docs/product/x/RESEARCH.md"), research(t)); return json("check-research.mjs", ["x", "--root", root]); };
  const a = w("- C-2 The market is worth 2.4 billion USD. [assumption: viability]");
  assert.equal(a.status, 1);
  assert.deepEqual(rules(a), ["unsourced-number"]);
  assert.deepEqual(rules(w("- C-2 Churn is 40% a year.")), ["unmarked", "unsourced-number"]);
  assert.deepEqual(rules(w(ok.replace("2.4 billion", "3.1 billion"))), ["number-not-in-quote"]);
  assert.deepEqual(rules(w("- Persona: Anna, an accountant [assumption: value]")), ["persona-without-source"]);
  rmSync(root, { recursive: true, force: true });
});

test("an opportunity needs existing evidence and a place in the Mermaid tree", () => {
  const good = "# O\n\n- OP-1 Export is manual. C-1, INT-1\n- OP-2 A summary may help. [assumption: value]\n- S-1 One-click export for OP-1.\n\n```mermaid\ngraph TD\n  G --> OP-1\n  G --> OP-2\n```\n\n## Ranking\n\n- R-1 OP-1 evidence: strong; users: C-1; fit: removes the copying; effort: small; reason: two sources agree\n- R-2 OP-2 evidence: weak; users: estimate \"one interview and a guess\"; fit: indirect; effort: medium; reason: nobody asked for it\n";
  const root = project({ "OPPORTUNITIES.md": good });
  assert.equal(run("check-opportunities.mjs", ["x", "--root", root]).status, 0);
  const w = (t) => { writeFileSync(join(root, "docs/product/x/OPPORTUNITIES.md"), t); return json("check-opportunities.mjs", ["x", "--root", root]); };
  assert.deepEqual(rules(w(good.replace("C-1, INT-1", "and so on"))), ["no-evidence"]);
  assert.deepEqual(rules(w(good.replace("C-1, INT-1", "C-9"))), ["dangling-evidence"]);
  assert.deepEqual(rules(w(good.replace("  G --> OP-2\n", ""))), ["not-in-diagram"]);
  rmSync(root, { recursive: true, force: true });
});

test("a discovery claim is citable from a PRD with ref, and the validator copy is the product-spec one", () => {
  const root = project();
  const prd = join(root, "doc.md");
  writeFileSync(prd, "# P\n\n## Problem\n\nFinance exports by hand. [fact: ref x#C-1]\nAnother. [fact: ref x#C-7]\n");
  const r = spawnSync("node", [join(SKILL, "scripts/validate-product-claims.mjs"), prd, "--json", "--root", root], { encoding: "utf8" });
  const out = JSON.parse(r.stdout);
  assert.equal(out.errors.length, 1);
  assert.match(out.errors[0].message, /x#C-7 not found/);
  assert.equal(readFileSync(join(SKILL, "scripts/validate-product-claims.mjs"), "utf8"), readFileSync(join(SKILL, "../product-spec/scripts/validate-product-claims.mjs"), "utf8"));
  rmSync(root, { recursive: true, force: true });
});

test("a COMPETITORS.md without a table is no-table; a quote of only ellipses is rejected; --privacy without interviews says nothing to check", async () => {
  const root = project({ "COMPETITORS.md": "# Competitors\n\nNothing here yet.\n" });
  const nt = json("check-competitors.mjs", ["x", "--root", root]);
  assert.equal(nt.status, 1);
  assert.deepEqual(rules(nt), ["no-table"]);
  const { occurs } = await import(join(SKILL, "scripts/check-quotes.mjs"));
  assert.equal(occurs(RAW, "..."), false);
  assert.equal(occurs(RAW, "\u2026 ..."), false);
  assert.equal(occurs(RAW, "I copy ... by hand"), true);
  rmSync(join(root, ".agents/local/product-discovery"), { recursive: true });
  const pr = run("check-quotes.mjs", ["x", "--privacy", "--root", root]);
  assert.equal(pr.status, 0);
  assert.match(pr.stdout, /nothing to check/);
  rmSync(root, { recursive: true, force: true });
});

// ---- proposals, estimates, method, profiles, ranking, insights ----

test("a number in an assumption is accepted only as an estimate with a basis; a fact without a source is still rejected", () => {
  const root = project();
  const w = (t) => { writeFileSync(join(root, "docs/product/x/RESEARCH.md"), research(t)); return json("check-research.mjs", ["x", "--root", root]); };
  const est = (b) => `- C-2 About 400 rows are copied each month. [assumption: value estimate "${b}"]`;
  assert.equal(w(est("one interview says 400, the range allows a quiet month")).status, 0);
  assert.deepEqual(rules(w(est("guess"))), ["invalid-marker", "unsourced-number"]);
  assert.deepEqual(rules(w("- C-2 About 400 rows are copied each month. [assumption: value]")), ["unsourced-number"]);
  assert.deepEqual(rules(w("- C-2 The market is 40 percent smaller. [fact]")), ["invalid-marker", "unsourced-number"]);
  assert.deepEqual(rules(w('- C-2 It costs 5 USD. [decision: by owner because the budget is 5 USD]')), ["unsourced-number"]);
  rmSync(root, { recursive: true, force: true });
});

test("a pending proposal is rejected; an accepted agent proposal passes; a rejected one is listed under Rejected proposals", () => {
  const root = project();
  const w = (t, extra = "") => { writeFileSync(join(root, "docs/product/x/RESEARCH.md"), research(t).replace("## Searched, not found", `${extra}## Searched, not found`)); return json("check-research.mjs", ["x", "--root", root]); };
  assert.deepEqual(rules(w("- C-2 Teams may export by hand. [proposal: risk]")), ["pending-proposal"]);
  assert.equal(w("- C-2 Teams may export by hand. [assumption: value source agent accepted by user]").status, 0);
  assert.deepEqual(rules(w("- C-2 Teams may export by hand. [assumption: value source agent]")), ["invalid-marker"]);
  assert.equal(w("- C-2 Teams export weekly. [assumption: value]", "## Rejected proposals\n\n- RP-1 Add a mobile app rejected by user: out of scope\n\n").status, 0);
  assert.deepEqual(rules(w("- C-2 Teams export weekly. [assumption: value]", "## Rejected proposals\n\n- RP-1 Add a mobile app\n\n")), ["rejected-proposal"]);
  rmSync(root, { recursive: true, force: true });
});

test("research method: an unanswered search question, a missing plan or gap list, and a critical fact with one source are rejected", () => {
  const root = project();
  const claim = (id, host, extra = "") => `- C-${id} (SQ-1) ${extra}Acme charges 10 USD per seat. [fact: web https://${host}/p accessed 2026-10-01 "10 USD per seat"]`;
  const w = (text) => { writeFileSync(join(root, "docs/product/x/RESEARCH.md"), text); return json("check-research.mjs", ["x", "--root", root, "--today", "2026-10-20"]); };
  assert.equal(w(research(claim(3, "a.example"), undefined, "- none")).status, 0);
  assert.deepEqual(rules(w(research("- C-3 A claim that names no query. [assumption: value]", undefined, "- none"))), ["query-unanswered"]);
  assert.deepEqual(rules(w("# R\n\n## Claims\n\n- C-3 x. [assumption: value]\n")).sort(), ["no-not-found", "no-search-plan"]);
  assert.deepEqual(rules(w(research(claim(3, "a.example"), "- SQ-1 Price?; queries: acme price; sources: tarot"))), ["plan-field"]);
  const crit = (second, host2) => w(research(`${claim(3, "a.example", `(critical; second source: ${second}) `)}\n${claim(4, host2)}`, undefined, "- none"));
  assert.equal(crit("C-4", "b.example").status, 0);
  assert.deepEqual(rules(crit("C-4", "www.a.example")), ["not-independent"]);
  assert.deepEqual(rules(crit("C-9", "b.example")), ["critical-needs-second-source"]);
  crit("C-4", "b.example");
  const stale = json("check-research.mjs", ["x", "--root", root, "--today", "2027-02-01"]);
  assert.equal(stale.status, 0);
  assert.equal(stale.out.stale.length, 2);
  rmSync(root, { recursive: true, force: true });
});

test("competitor profiles: a missing profile, an unsourced review line and a missing implication are rejected", () => {
  const head = "| Competitor | Attribute | Value | Source | Observed | Quote |\n|---|---|---|---|---|---|\n| Acme | Formats | | | | |\n";
  const prof = (lines, impl = "- Acme's reviewers complain about manual export.") => `\n## Profiles\n\n### Acme\n${lines}\n\n## Implications for us\n\n${impl}\n`;
  const all = (over = {}) => ["sells to", "positioning", "pricing model", "praised", "complained", "switching cost"].map((k) => `- ${k}: ${over[k] ?? "unknown"}`).join("\n");
  const root = project();
  const w = (t) => { writeFileSync(join(root, "docs/product/x/COMPETITORS.md"), t); return json("check-competitors.mjs", ["x", "--root", root, "--today", "2026-10-20"]); };
  const sourced = '"set up in an afternoon" | https://r.example/acme | 2026-10-02 | "set up in an afternoon"';
  assert.equal(w(head + prof(all({ praised: sourced, "switching cost": "one afternoon [assumption: usability]" }))).status, 0);
  assert.deepEqual(rules(w(head)), ["no-profile", "no-implications"]);
  assert.deepEqual(rules(w(head + prof(all({ complained: "export is slow" })))), ["unverifiable-profile"]);
  assert.deepEqual(rules(w(head + prof(all({ positioning: "easy [assumption: value]" })))), ["unverifiable-profile"]);
  assert.deepEqual(rules(w(head + prof(all(), "- We should be faster."))), ["implication-without-competitor"]);
  assert.deepEqual(rules(w(head + prof(all({ "pricing model": '10 USD per seat | https://a.example/p | 2026-10-01 | "per seat"' })))), ["value-not-in-quote"]);
  rmSync(root, { recursive: true, force: true });
});

test("a ranking is a reasoned order: missing, a numeric score and a made-up user count are rejected", () => {
  const base = "# O\n\n- OP-1 Export is manual. C-1, INT-1\n- OP-2 A summary may help. [assumption: value]\n\n```mermaid\ngraph TD\n  G --> OP-1\n  G --> OP-2\n```\n";
  const row = (id, op, over = "") => `- R-${id} OP-${op} evidence: strong; users: C-1; fit: removes the copying; effort: small; reason: two sources agree${over}\n`;
  const root = project();
  const w = (t) => { writeFileSync(join(root, "docs/product/x/OPPORTUNITIES.md"), t); return json("check-opportunities.mjs", ["x", "--root", root]); };
  assert.equal(w(`${base}\n## Ranking\n\n${row(1, 1)}${row(2, 2)}`).status, 0);
  assert.deepEqual(rules(w(base)), ["ranking-missing"]);
  assert.deepEqual(rules(w(`${base}\n## Ranking\n\n${row(1, 1)}`)), ["ranking-size"]);
  assert.deepEqual(rules(w(`${base}\n## Ranking\n\n${row(1, 1).replace("evidence: strong", "evidence: 9")}${row(2, 2)}`)), ["ranking-level"]);
  assert.deepEqual(rules(w(`${base}\n## Ranking\n\n${row(1, 1).replace("users: C-1", "users: about 5000")}${row(2, 2)}`)), ["ranking-users"]);
  assert.deepEqual(rules(w(`${base}\n## Ranking\n\n${row(1, 1)}${row(2, 1)}`)).sort(), ["ranking-duplicate", "ranking-size"]);
  rmSync(root, { recursive: true, force: true });
});

test("a discovery set without insights is rejected; each insight needs evidence ids and an implication", () => {
  const root = project({ "RESEARCH.md": research("- C-2 Teams export weekly. [assumption: value]") });
  const insight = (n, over = "") => `- IN-${n} Finance copies rows by hand every month. evidence: C-1, INT-1; so what: build the export before the summary.${over}\n`;
  const w = (t) => { writeFileSync(join(root, "docs/product/x/INTERVIEWS.md"), `${INTERVIEWS}\n## So what\n\n${t}`); writeFileSync(join(root, "docs/product/x/RESEARCH.md"), research("- C-2 Teams export weekly. [assumption: value]") + `\n## So what\n\n${insight(11)}${insight(12)}${insight(13)}`); return json("check-insights.mjs", ["x", "--root", root]); };
  assert.equal(w(insight(1) + insight(2) + insight(3)).status, 0);
  assert.deepEqual(rules(w("")), ["no-insights"]);
  assert.deepEqual(rules(w(insight(1) + insight(2))), ["too-few-insights"]);
  assert.deepEqual(rules(w([1, 2, 3, 4, 5, 6, 7, 8].map((n) => insight(n)).join(""))), ["too-many-insights"]);
  assert.deepEqual(rules(w(insight(1) + insight(2) + "- IN-3 Finance copies rows by hand every month. so what: build the export first.\n")), ["insight-without-evidence"]);
  assert.deepEqual(rules(w(insight(1) + insight(2) + insight(3).replace("; so what: build the export before the summary.", "; so what: noted."))), ["insight-without-implication"]);
  assert.deepEqual(rules(w(insight(1) + insight(2) + insight(3).replace("C-1,", "C-9,"))), ["dangling-evidence"]);
  rmSync(join(root, "docs/product/x/INTERVIEWS.md"));
  rmSync(join(root, "docs/product/x/RESEARCH.md"));
  assert.deepEqual(rules(json("check-insights.mjs", ["x", "--root", root])), ["no-insights"]);
  rmSync(root, { recursive: true, force: true });
});

test("the examples sit in code fences, so no checker reads them as real claims", () => {
  for (const skill of ["product-discovery", "product-assess", "product-spec"]) {
    const text = readFileSync(join(SKILL, "..", skill, "references/EXAMPLES.md"), "utf8");
    assert.equal(text.replace(/^```[\s\S]*?^```$/gm, "").split("\n").filter((l) => /^(- (C|OP|AS|RK|IN|R|SQ)-\d+|\|)/.test(l)).length, 0, skill);
  }
});

// ---- A463 (issue 484): an absence claim from a script names a positive control ------------------------------------------------------------------------------------
const { pathToFileURL } = await import("node:url");
const { absenceWithoutControl } = await import(pathToFileURL(join(SKILL, "scripts/lib.mjs")).href);
const DATA = "[fact: data `scripts/menu-text.mjs` sha256:9f2c41d09f2c41d09f2c41d09f2c41d09f2c41d09f2c41d09f2c41d09f2c41d0]";

test("A463 AC-2, AC-4: an absence claim on a script's output without a control fails, with a control passes; a positive, quoted or judged claim is not affected", () => {
  const root = project();
  const w = (claims) => { writeFileSync(join(root, "docs/product/x/RESEARCH.md"), research(claims, undefined, "- none")); return json("check-research.mjs", ["x", "--root", root]); };
  const absent = `- C-30 (SQ-1) The current menu has no language switch. ${DATA}`;
  const r = w(absent);
  assert.equal(r.status, 1);
  assert.deepEqual(rules(r), ["absence-without-control"]);
  assert.match(r.out.findings[0].message, /says "The current menu has no language switch" \(an absence\).*control: <what the script found there>/);
  assert.equal(w(`- C-30 (SQ-1) The current menu has no language switch; control: the same script lists the five languages of the select on https://b.example/menu ${DATA}`).status, 0);
  assert.equal(w(`- C-30 (SQ-1) The current menu lists five languages. ${DATA}`).status, 0, "a positive claim");
  assert.equal(w('- C-30 (SQ-1) The menu has no language switch. [fact: web https://a.example/menu accessed 2026-10-01 "Language: none"]').status, 0, "a quoted fact");
  assert.equal(w("- C-30 (SQ-1) The menu has no language switch. [assumption: usability]").status, 0, "an assumption");
  assert.equal(w("- C-30 (SQ-1) The menu has no language switch. [decision: by product owner because the owner checked it]").status, 0, "a judgement");
  // COMPETITORS.md: a line carrying a data fact is read the same way
  const comp = (line) => { writeFileSync(join(root, "docs/product/x/COMPETITORS.md"), `| Competitor | Attribute | Value | Source | Observed | Quote |\n|---|---|---|---|---|---|\n| Acme | Formats | | | | |\n${PROFILE}\n${line}\n`); return json("check-competitors.mjs", ["x", "--root", root, "--today", "2026-10-20"]); };
  assert.deepEqual(rules(comp(`- C-31 No Acme page shows a sold-out mark. ${DATA}`)), ["absence-without-control"]);
  assert.equal(comp(`- C-31 No Acme page shows a sold-out mark. control: the script finds the mark on the fixture page sold-out.html ${DATA}`).status, 0);
  assert.equal(comp(`- C-31 Every Acme page shows a sold-out mark. ${DATA}`).status, 0);
  rmSync(root, { recursive: true, force: true });
});

test("A463 review: an absence is a construction, never a word alone; the reviewer's 40 lines and the required absences, each with its verdict and reason", () => {
  const D = "[fact: data `scripts/menu.mjs` sha256:" + "a".repeat(64) + "]";
  const line = (t) => `- C-1 (SQ-1) ${t}${t.includes("[fact") ? "" : ` ${D}`}`;
  // [claim text, flagged?, reason]
  const table = [
    ["The checkout has not changed since 2024.", false, "`not changed` is no presence verb"],
    ["Prices are shown without tax.", false, "`without` with no article is a manner, not an absence"],
    ["No fewer than 12 sites show a badge.", false, "`No fewer than` is a count"],
    ["The menu loads in no time.", false, "`in no time` has no presence verb before it"],
    ["Not all sites show allergens.", true, "a partial absence: `Not all` starts the clause"],
    ["The site is absent from the top-10 list.", true, "`is absent`: arguable (absent from a list, not from the source), kept flagged (A463)"],
    ["Kampanya yok sayılmaz.", false, "`yok` is not the last word of the clause"],
    ["Stokta yok rozeti 3 sitede var.", false, "`yok` modifies a noun; a positive claim about a badge"],
    ["3 sitede 'Stokta yok' rozeti var.", false, "single-quoted text is not read"],
    ['3 sitede "Stokta yok" rozeti var.', false, "double-quoted text is not read"],
    ["Not: fiyatlar KDV dahil, 8 sitede.", false, "`Not:` is a label"],
    ["NOT: prices include VAT.", false, "`NOT:` is a label"],
    ["The NOT gate icon appears on 4 sites.", false, "`NOT` as a name, no construction"],
    ["| No | Name | 12 sites show prices |", false, "a table row is no sentence"],
    ["| 3 | Acme | shows a sold-out badge | no |", false, "a table cell is no sentence"],
    [`Shows a badge on 4 sites. control: x ${D}`, false, "no absence"],
    [`The menu has no language switch. ${D} ${D}`, true, "two data facts: read (any data-fact marker)"],
    ["The menu has no language switch. [fact: data `s.mjs` sha256:abc]", false, "an invalid data fact is the validator's finding, not read here"],
    [`The menu has no language switch. control: ${D}`, true, "an empty control is no control"],
    ["The menu has no language switch. control: n/a", true, "`n/a` is no control"],
    ["The menu has no language switch. control: none", true, "`none` is no control"],
    ["The menu has no language switch.", true, "`has no <word>`"],
    ["No site shows a sold-out mark.", true, "the clause starts `No <word>`"],
    ["None of the 9 menus lists allergens.", true, "`None of`, no hiding verb"],
    ["Menüde dil seçeneği yok.", true, "`yok` ends the clause"],
    ["The menu lacks a language switch.", false, "not covered: `lacks` is not one of the six words (A463)"],
    ["The language switch is missing on 8 sites.", false, "not covered: `missing` (A463)"],
    ["The menu never shows prices.", false, "not covered: `never` (A463)"],
    ["Hiçbir sitede alerjen bilgisi bulunmuyor.", false, "not covered: `hiçbir ... bulunmuyor` (A463)"],
    ["0 sites show a sold-out mark.", false, "not covered: a zero count (A463)"],
    ["Menüde dil seçeneği bulunmamaktadır.", false, "not covered: `bulunmamaktadır` (A463)"],
    ["No. 5 of the list shows prices.", false, "`No.` before a number"],
    ["Not only Turkish but English too.", false, "`Not only` is no construction"],
    ["Siparişler yoksa bildirim gelir.", false, "`yoksa` is not `yok`"],
    ["The site works with or without login.", false, "`with or without`"],
    ["Ödeme kapıda; ek ücret yok değil, 5 TL.", false, "`yok değil`: `yok` does not end the clause"],
    ["All 12 sites show prices, none hide them.", false, "`none` + a hiding verb is a double negative"],
    ["Prices show; no-JS fallback exists.", false, "`no-JS` is one word"],
    ["The page says No thanks on the popup.", false, "`says` is no presence verb, and `No thanks` is excluded"],
    ["Allergens are not hidden on any site.", false, "`not hidden` is a presence claim"],
    // the absences that must stay flagged
    ["This menu has no language switch.", true, "`has no <word>`"],
    ["The page does not show allergens.", true, "`does not` + a presence verb"],
    ["The menu does NOT show a language switch.", true, "the same in capitals"],
    ["None of the 12 sites lists calories.", true, "`None of`"],
    ["The menu is offered without any language option.", true, "`without any <word>`"],
    ["Bu menüde dil seçeneği yok.", true, "`yok` ends the clause"],
    ["Dil seçeneği yoktur", true, "`yoktur` ends the clause"],
    ["Allergens are not shown on 8 sites.", true, "`not shown`"],
    ["The menu has no language switch; control: the same script lists 5 languages on b.example", false, "a control names what the script found"],
    ['The menu has no language switch. [fact: web https://a.example accessed 2026-10-01 "Language: none"]', false, "a quoted fact is never read"],
  ];
  for (const [text, flagged, why] of table) assert.equal(absenceWithoutControl(line(text)) !== null, flagged, `${text} -> ${why}`);
});

test("A463 AC-1, AC-3: the evidence model and the method name the positive control and the hash of the OUTPUT file", () => {
  const ev = readFileSync(join(SKILL, "references/EVIDENCE.md"), "utf8"), method = readFileSync(join(SKILL, "references/RESEARCH-METHOD.md"), "utf8");
  for (const t of [ev, method]) { assert.match(t, /positive control/); assert.match(t, /control: <what the script found there>/); }
  assert.match(ev, /The hash checked is the sha256 of the script's OUTPUT, the result the marker's script produced, never of the script file the marker names\./);
});

// ---- A462 (issue 485): a decision line names what it touches in an earlier document --------------------------------------------------------------------------------
const { git: hgit, cleanEnv, tmp } = await import(pathToFileURL(join(SKILL, "../../tests/lib/harness.mjs")).href);
// A throwaway repository that runs no background maintenance: a `git commit` of the setup may otherwise start `gc --auto` / `maintenance run --auto` detached, which creates and
// removes `.git/objects/maintenance.lock` while a test compares every byte of `.git` (seen on macOS CI). Set before the first commit.
function initRepo(root) {
  hgit(root, ["init", "-q", "-b", "main"]);
  for (const [k, v] of [["gc.auto", "0"], ["maintenance.auto", "false"], ["gc.autoDetach", "false"]]) hgit(root, ["config", k, v]);
}
const FRAME = "# Frame\n\n## Out of scope\n\n- C-9 Automatic translation ships in the first release. [assumption: value]\n- C-10 Orders are taken by phone. [assumption: value]\n";
const RP = '- RP-1 Automatic translation in the first release rejected by user: "too early for us" touches: FRAME.md#C-9';
const touchProject = (rp = RP) => {
  const root = tmp("touches-");
  const dir = join(root, "docs/product/x");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "FRAME.md"), FRAME);
  writeFileSync(join(dir, "RESEARCH.md"), `${research("- C-3 (SQ-1) Teams export weekly. [assumption: value]", undefined, "- none")}\n## Rejected proposals\n\n${rp}\n`);
  return { root, dir };
};
const touchRun = (root) => { const r = spawnSync(process.execPath, [join(SKILL, "scripts/check-research.mjs"), "x", "--root", root, "--json"], { cwd: root, encoding: "utf8", env: cleanEnv() }); return { status: r.status, out: JSON.parse(r.stdout), err: r.stderr }; };
const touchRules = (r) => [...r.out.findings, ...r.out.notices].filter((f) => f.rule.startsWith("touches-")).map((f) => f.rule);
function snapshot(dir) {
  const out = {};
  const walk = (d) => { for (const n of readdirSync(d, { withFileTypes: true })) { const p = join(d, n.name); if (n.isDirectory()) walk(p); else out[p] = readFileSync(p).toString("base64"); } };
  walk(dir);
  return out;
}
const { readdirSync } = await import("node:fs");

test("A462 AC-2, AC-4: touches: naming a missing id, a missing file or a path fails; a valid one passes; a line without touches: is not a finding; without git the check says it cannot tell", () => {
  const ok = touchProject();
  const r = touchRun(ok.root);
  assert.deepEqual(touchRules(r), [], JSON.stringify(r.out.findings));
  assert.equal(r.status, 0);
  assert.equal(r.out.notes.length, 1);
  assert.match(r.out.notes[0], /^RESEARCH\.md:\d+ RP-1: cannot tell whether FRAME\.md#C-9 changed since the decision: not a git repository/);
  for (const bad of ["FRAME.md#C-99", "FRAMES.md#C-9", "../x/FRAME.md#C-9", "FRAME.md", "FRAME.md#C-9, OPPORTUNITIES.md#OP-1"]) {
    const p = touchProject(RP.replace("FRAME.md#C-9", bad));
    const b = touchRun(p.root);
    assert.deepEqual(touchRules(b), ["touches-unresolved"], `${bad}: ${JSON.stringify(b.out.findings)}`);
    assert.equal(b.status, 1);
  }
  // an id defined twice is not resolved either
  const dup = touchProject();
  writeFileSync(join(dup.dir, "FRAME.md"), `${FRAME}- C-9 again [assumption: value]\n`);
  assert.deepEqual(touchRules(touchRun(dup.root)), ["touches-unresolved"]);
  // a ledger line without touches: is no finding and no note
  const plain = touchProject(RP.replace(/ touches: .*$/, ""));
  const p = touchRun(plain.root);
  assert.deepEqual(touchRules(p), []);
  assert.deepEqual(p.out.notes, []);
});

test("A462 AC-2, AC-4: touches-unchanged when the named text is the same as before the decision was recorded (git), committed or not; a later edit clears it; nothing is written", () => {
  const { root, dir } = touchProject(RP.replace(/ touches: .*$/, ""));
  initRepo(root);
  hgit(root, ["add", "-A"]); hgit(root, ["commit", "-q", "-m", "frame and research"]);
  const research = join(dir, "RESEARCH.md"), frame = join(dir, "FRAME.md");
  // the decision line is not committed yet: compared with HEAD, FRAME.md is unchanged
  writeFileSync(research, readFileSync(research, "utf8").replace(/- RP-1 .*$/m, RP));
  assert.deepEqual(touchRules(touchRun(root)), ["touches-unchanged"]);
  // committed without the edit: still unchanged, and the run writes nothing (tree and .git)
  hgit(root, ["commit", "-q", "-am", "record RP-1"]);
  const before = snapshot(root);
  const r = touchRun(root);
  assert.deepEqual(touchRules(r), ["touches-unchanged"]);
  assert.equal(r.status, 0, "touches-unchanged is a notice: the exit code does not change");
  assert.deepEqual(r.out.findings.filter((f) => f.rule.startsWith("touches-")), []);
  assert.match(r.out.notices[0].message, /FRAME\.md#C-9 still says what it said before the decision/);
  assert.deepEqual(snapshot(root), before, "the check wrote into the project");
  // the user approved the edit: FRAME.md says the new thing (working tree, then a later commit)
  writeFileSync(frame, FRAME.replace("Automatic translation ships in the first release.", "Automatic translation is out of the first release (RP-1)."));
  assert.deepEqual(touchRules(touchRun(root)), []);
  hgit(root, ["commit", "-q", "-am", "frame follows RP-1"]);
  assert.deepEqual(touchRules(touchRun(root)), []);
});

test("A462 AC-2: a decision committed together with the edit it asks for is clean, also after an unrelated later edit of the named file", () => {
  const two = touchProject(RP.replace(/ touches: .*$/, ""));
  initRepo(two.root); hgit(two.root, ["add", "-A"]); hgit(two.root, ["commit", "-q", "-m", "v1"]);
  writeFileSync(join(two.dir, "RESEARCH.md"), readFileSync(join(two.dir, "RESEARCH.md"), "utf8").replace(/- RP-1 .*$/m, RP));
  writeFileSync(join(two.dir, "FRAME.md"), FRAME.replace("ships in", "is out of"));
  hgit(two.root, ["commit", "-q", "-am", "RP-1 with its FRAME edit"]);
  writeFileSync(join(two.dir, "FRAME.md"), `${readFileSync(join(two.dir, "FRAME.md"), "utf8")}- C-11 Payment stays at the counter. [assumption: value]\n`);
  hgit(two.root, ["commit", "-q", "-am", "unrelated"]);
  assert.deepEqual(touchRules(touchRun(two.root)), []);
});

test("A462 review: the recording point is taken per entry: extending a touches: list does not report an entry fixed earlier; a quoted touches: is not read, a glued one is a finding", () => {
  const { root, dir } = touchProject(RP.replace(/ touches: .*$/, ""));
  initRepo(root); hgit(root, ["add", "-A"]); hgit(root, ["commit", "-q", "-m", "v1"]);
  const research = join(dir, "RESEARCH.md"), frame = join(dir, "FRAME.md");
  const put = (rp) => writeFileSync(research, readFileSync(research, "utf8").replace(/- RP-1 .*$/m, rp));
  put(RP); hgit(root, ["commit", "-q", "-am", "RP-1 touches C-9"]);
  writeFileSync(frame, FRAME.replace("ships in", "is out of")); hgit(root, ["commit", "-q", "-am", "C-9 fixed"]);
  put(`${RP}, FRAME.md#C-10`); hgit(root, ["commit", "-q", "-am", "RP-1 also touches C-10"]);
  const r = touchRun(root);
  assert.deepEqual(r.out.notices.map((n) => n.message.replace(/^.*?: /, "").slice(0, 13)), ["FRAME.md#C-10"], JSON.stringify(r.out.notices));
  // a reason that quotes "touches:" is not the field; a field glued to the quote is a finding that says so
  put('- RP-1 Automatic translation rejected by user: "it touches: everything"');
  assert.deepEqual(touchRules(touchRun(root)), []);
  put('- RP-1 Automatic translation rejected by user: "too early"touches: FRAME.md#C-99');
  const g = touchRun(root);
  assert.deepEqual(touchRules(g), ["touches-unresolved"]);
  assert.match(g.out.findings.find((f) => f.rule === "touches-unresolved").message, /glued/);
});

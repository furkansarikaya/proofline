import { tempDir } from '../lib/tempdir.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");
const writingPath = join(repo, "skills/docs-writer/scripts/check-writing.mjs");
const docsPath = join(repo, "skills/docs-writer/scripts/check-docs.mjs");
const { check, looksImperative, countWords, splitSentences, configStrictness } = await import(writingPath);
const { checkDocs, yamlKeys, slug } = await import(docsPath);

const rules = (src) => check(src).map((f) => f.rule);
const run = (script, args, cwd = repo) => spawnSync("node", [script, ...args], { encoding: "utf8", cwd });

function fixture() {
  const dir = tempDir("docs-writer-");
  const r = spawnSync(process.execPath, [join(repo, "fixtures/docs-writer/setup.mjs"), join(dir, "p")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return join(dir, "p");
}

test("shared copies are byte-identical to tests/shared", () => {
  for (const [a, b] of [["tests/shared/check-writing.mjs", "skills/docs-writer/scripts/check-writing.mjs"], ["tests/shared/writing-profile.md", "skills/docs-writer/references/WRITING.md"]])
    assert.equal(readFileSync(join(repo, a), "utf8"), readFileSync(join(repo, b), "utf8"), b);
});

test("word counting: code span is one word, punctuation is not a word", () => {
  assert.equal(countWords("Run `node --test tests/` now - please."), 4);
  assert.equal(countWords("a, b; c"), 3);
});

test("instruction heuristic", () => {
  for (const s of ["Run the tests.", "Back up the file first.", "Use `foo`."]) assert.ok(looksImperative(s), s);
  for (const s of ["The tests run in CI.", "It stops at the first error.", "Runs are slow.", "Using it is fine.", "If the file is missing, stop."]) assert.ok(!looksImperative(s), s);
});

test("sentence limits: instruction 20, explanatory 25", () => {
  const w = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
  assert.deepEqual(rules(`Run ${w(19)}.\n`), []);
  assert.deepEqual(rules(`Run ${w(20)}.\n`), ["instruction-length"]);
  assert.deepEqual(rules(`The ${w(24)}.\n`), []);
  assert.deepEqual(rules(`The ${w(25)}.\n`), ["explanatory-length"]);
});

test("a list item is an instruction even without a verb", () => {
  const long = Array.from({ length: 21 }, (_, i) => `x${i}`).join(" ");
  assert.deepEqual(rules(`- The ${long}\n`), ["instruction-length"]);
});

test("paragraph limit: 6 sentences pass, 7 fail, a list is not a paragraph", () => {
  const p = (n) => Array.from({ length: n }, (_, i) => `Sentence ${i + 1} is here.`).join(" ");
  assert.deepEqual(rules(p(6)), []);
  assert.deepEqual(rules(p(7)), ["paragraph-length"]);
  assert.deepEqual(rules(Array.from({ length: 9 }, (_, i) => `- Item ${i}.`).join("\n")), []);
  assert.equal(check(`\n\n${p(7)}\n`)[0].line, 3);
});

test("ignored: front matter, fences, tables, headings, comments, link targets", () => {
  const long = Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ");
  const src = `---\ndescription: ${long}.\n---\n# ${long}\n\n| a |\n|---|\n| ${long} |\n\n\`\`\`sh\n${long}.\n\`\`\`\n\n<!-- ${long}. -->\n\nSee [guide](${"http://x.test/" + "a".repeat(200)}) now.\n`;
  assert.deepEqual(check(src), []);
  assert.equal(countWords("See [guide](http://x.test/a) now.".replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")), 3);
});

test("abbreviations and code spans do not split sentences", () => {
  assert.equal(splitSentences("Use e.g. a flag. Read `a.b. c` twice.").length, 2);
});

test("strictness: flag > config > relaxed; exit codes", () => {
  const dir = tempDir("dw-cfg-");
  mkdirSync(join(dir, ".agents"));
  const doc = join(dir, "d.md");
  writeFileSync(doc, `The ${Array.from({ length: 30 }, (_, i) => `w${i}`).join(" ")}.\n`);
  assert.equal(configStrictness(dir), null);
  assert.equal(run(writingPath, ["--root", dir, doc]).status, 0);
  writeFileSync(join(dir, ".agents/config.yaml"), "metrics: on\nwriting:\n  profile: auto\n  strictness: strict\nlocal_state: on\n");
  assert.equal(configStrictness(dir), "strict");
  const strict = run(writingPath, ["--root", dir, doc]);
  assert.equal(strict.status, 1);
  assert.match(strict.stdout, /d\.md:1: error: explanatory-length/);
  const relaxed = run(writingPath, ["--root", dir, "--strictness", "relaxed", doc]);
  assert.equal(relaxed.status, 0);
  assert.match(relaxed.stdout, /warning: explanatory-length/);
  assert.match(relaxed.stdout, /judged, not checked: noun phrase/);
  assert.equal(run(writingPath, ["--strictness", "harsh", doc]).status, 2);
  assert.equal(run(writingPath, []).status, 2);
  assert.equal(run(writingPath, [join(dir, "none.md")]).status, 2);
});

test("fixture: exact writing findings", () => {
  const p = fixture();
  const r = run(writingPath, ["docs/style.md"], p);
  assert.equal(r.status, 0);
  assert.deepEqual(r.stdout.split("\n").filter((l) => l.includes(": warning:")).map((l) => l.split(": ")[0] + " " + l.split(": ")[2]),
    ["docs/style.md:3 instruction-length", "docs/style.md:5 explanatory-length", "docs/style.md:7 paragraph-length"]);
  assert.equal(run(writingPath, ["--strictness", "strict", "docs/style.md"], p).status, 1);
});

test("fixture: exact evidence findings, decoys pass", () => {
  const p = fixture();
  const r = run(docsPath, ["docs/guide.md"], p);
  assert.equal(r.status, 1);
  assert.deepEqual(r.stdout.split("\n").filter((l) => l.includes(" not found")), [
    "docs/guide.md:9: flag not found: --verbose",
    "docs/guide.md:9: config key not found: server.timeout",
    "docs/guide.md:9: path not found: docs/old-guide.md",
    "docs/guide.md:10: command not found: ./bin/acme deploy",
    "docs/guide.md:10: link not found: setup.md",
  ]);
});

test("evidence: clean doc exits 0; anchors, fences, absolute and external links", () => {
  const p = fixture();
  writeFileSync(join(p, "docs/ok.md"), [
    "# Title", "", "## Setup steps", "",
    "Run `./bin/acme build` and see [setup](#setup-steps), [site](https://example.test/x.md), [mail](mailto:a@b.test), [root](/src/server.js).", "",
    "```sh", "$ ./bin/acme serve --port 80", "```", "",
    "Not a claim: `a/b`, `and/or`, `1.2.3`, `GET /users`, `docs/<name>.md`, `src/*.js`, `x.y`.", "",
  ].join("\n"));
  const r = run(docsPath, ["docs/ok.md"], p);
  assert.equal(r.stdout.includes("not found"), false, r.stdout);
  assert.equal(r.status, 0);
  writeFileSync(join(p, "docs/bad.md"), "See [x](#nope) and [y](guide.md#nope) and `docs/gone/`.\n```sh\nacme build --nope\n./bin/acme serve --nope\n```\n");
  const b = run(docsPath, ["docs/bad.md"], p);
  assert.match(b.stdout, /bad\.md:1: anchor not found: #nope/);
  assert.match(b.stdout, /bad\.md:1: anchor not found: guide\.md#nope/);
  assert.match(b.stdout, /bad\.md:1: path not found: docs\/gone\//);
  assert.match(b.stdout, /bad\.md:4: flag not found: --nope/);
  assert.equal(run(docsPath, ["docs/missing.md"], p).status, 2);
  assert.equal(run(docsPath, [], p).status, 2);
});

test("evidence: file names are not config keys; a bare name found anywhere is not a missing path", () => {
  const dir = tempDir("dw-fp-");
  mkdirSync(join(dir, "scripts/deep"), { recursive: true });
  writeFileSync(join(dir, "config.yaml"), "dispatch:\n  timeout: 1\n");
  writeFileSync(join(dir, "scripts/deep/dispatch.sh"), "#!/bin/sh\n");
  writeFileSync(join(dir, "scripts/deep/agent.sh"), "#!/bin/sh\n");
  writeFileSync(join(dir, "d.md"), "Run `dispatch.sh` or `agent.sh`, set `dispatch.timeout`, not `gone.sh` or `dispatch.nothing` or `deep/gone.sh`.\n");
  assert.deepEqual(checkDocs(dir, ["d.md"]).findings.map((f) => `${f.kind}:${f.claim}`),
    ["path:gone.sh", "config key:dispatch.nothing", "path:deep/gone.sh"]);
});

test("evidence: proofline subcommands come from bin and the skill text", () => {
  const dir = tempDir("dw-pl-");
  mkdirSync(join(dir, "bin"), { recursive: true });
  mkdirSync(join(dir, "skills/proofline"), { recursive: true });
  writeFileSync(join(dir, "bin/proofline"), "case $1 in doctor) ;; esac\n");
  writeFileSync(join(dir, "skills/proofline/SKILL.md"), "| `docs create` | x |\n");
  writeFileSync(join(dir, "d.md"), "Use `proofline doctor` and `/proofline docs create`, not `proofline fly`.\n");
  const r = checkDocs(dir, ["d.md"]);
  assert.deepEqual(r.findings.map((f) => f.claim), ["proofline fly"]);
});

test("yaml keys and slugs", () => {
  const k = yamlKeys("# c\na:\n  b: 1\n  c:\n    d: x\ne:\n");
  assert.deepEqual([...k], ["a", "a.b", "a.c", "a.c.d", "e"]);
  assert.equal(slug("Setup `steps`: now!"), "setup-steps-now");
});

test("config: writing keys are valid, bad values and unknown keys are refused", () => {
  const agent = join(repo, "control-plane/agents/scripts/agent.sh");
  const cfg = readFileSync(join(repo, "control-plane/agents/config.yaml"), "utf8");
  assert.match(cfg, /^writing:\n  profile: auto\n  strictness: relaxed$/m);
  const dir = tempDir("dw-conf-");
  const check = (text) => { const f = join(dir, "c.yaml"); writeFileSync(f, text); return spawnSync("sh", [agent, "config-check", f], { encoding: "utf8", cwd: repo }); };
  assert.equal(check(cfg).status, 0);
  for (const p of ["auto", "ste", "plain"]) assert.equal(check(cfg.replace(/^  profile: auto$/m, `  profile: ${p}`)).status, 0);
  assert.equal(check(cfg.replace(/^  strictness: relaxed$/m, "  strictness: strict")).status, 0);
  const badProfile = check(cfg.replace(/^  profile: auto$/m, "  profile: loud"));
  assert.notEqual(badProfile.status, 0);
  assert.match(badProfile.stderr, /invalid value for writing\.profile/);
  assert.match(check(cfg.replace(/^  strictness: relaxed$/m, "  strictness: harsh")).stderr, /invalid value for writing\.strictness/);
  assert.match(check(cfg.replace(/^  strictness: relaxed$/m, "  strictness: relaxed\n  tone: nice")).stderr, /unknown writing key: writing\.tone/);
});

// ---- A432: files git ignores never satisfy a claim (the GH-72 pair, replayed) ------------------------------------------------------------------------------------------------------------------
// The 25 claims of proofline-site run GH-72 that a working tree satisfied only through ignored folders: 16 path claims of ignored folders and 9 bare names found by basename in them.
const GH72 = [
  "ADR: `dist/` (14), `dist/` (17), `.agents/local/scratch/pl-tree/` (40).",
  "Arch: `.agents/local/scratch/pl-tree/` (7), `dist/` (15), `dist/` (36), `node_modules/` (36), `.cache/` (36), `dist/` (44), `.cache/sync/` (61), `dist/` (66), `dist/` (67), `dist/pagefind/` (67), `dist/` (164), `dist/` (169), `.agents/local/scratch/pl-tree/` (225).",
  "Names: `robots.txt` (13), `robots.txt` (42), `robots.txt` (168), `404.html` (205), `PRD-CHANGES.md` (5), `PRD-CHANGES.md` (173), `PRD-CHANGES.md` (193), `gunluk-kullanim.md` (105), `prompt-katalogu.md` (105).",
];
const git = (cwd, ...args) => { const r = spawnSync("git", ["-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
// tmpdir is not inside a work tree; the ceiling makes sure of it for the runs outside git
const runIn = (p, args) => spawnSync(process.execPath, [docsPath, ...args], { encoding: "utf8", cwd: p, env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(p) } });

function gh72(withIgnored, { gitRepo = true } = {}) {
  const p = join(tempDir("dw-432-"), "site");
  const w = (f, t) => { mkdirSync(dirname(join(p, f)), { recursive: true }); writeFileSync(join(p, f), t); };
  w(".gitignore", ".agents/local/\n\nnode_modules/\ndist/\n\n.cache/\n");
  w("src/app.mjs", "export const app = 1;\n");
  w("docs/adr/0003-sync.md", `# ADR 0003\n\n${GH72.join("\n")}\n\nTracked: \`src/app.mjs\`. New in the change: \`docs/adr/0013-new.md\`. Missing: \`docs/adr/0099-gone.md\`.\n`);
  if (gitRepo) { git(p, "init", "-q"); git(p, "add", "-A"); }
  w("docs/adr/0013-new.md", "# ADR 0013\n");   // untracked, not ignored (GH-72's ADR 0013 before its commit)
  if (withIgnored) {
    for (const f of ["dist/index.html", "dist/pagefind/x.js", "node_modules/x/index.js", ".cache/sync/gunluk-kullanim.md", ".cache/determinism/first/robots.txt", ".cache/determinism/first/404.html",
      ".agents/local/scratch/robots.txt", ".agents/local/scratch/prompt-katalogu.md", ".agents/local/scratch/pl-tree/a.md", ".agents/local/system-design/site/PRD-CHANGES.md"]) w(f, "x\n");
  }
  return p;
}

test("A432 AC-1/AC-2: the GH-72 pair gives the same findings and exit code with and without the ignored folders; tracked and new untracked files pass", () => {
  const without = runIn(gh72(false), ["docs/adr/0003-sync.md"]);
  const withIgn = runIn(gh72(true), ["docs/adr/0003-sync.md"]);
  assert.equal(withIgn.stdout, without.stdout);
  assert.equal(withIgn.status, without.status);
  assert.equal(without.status, 1);
  const found = without.stdout.split("\n").filter((l) => l.includes(" not found: "));
  assert.equal(found.length, 26, without.stdout);   // the 25 GH-72 claims and the one really missing file
  assert.match(without.stdout, /docs\/adr\/0003-sync\.md:7: path not found: docs\/adr\/0099-gone\.md/);
  assert.doesNotMatch(without.stdout, /src\/app\.mjs|0013-new\.md|ignored files could not/);
  assert.equal(found.filter((l) => l.endsWith(": dist/")).length, 9);
  assert.equal(found.filter((l) => l.endsWith(": robots.txt")).length, 3);
});

test("A432 AC-3: a bare name matched only inside an ignored folder is not found; the same name as a tracked file is found", () => {
  const p = gh72(true);
  writeFileSync(join(p, "docs/names.md"), "See `robots.txt` and `404.html`.\n");
  assert.deepEqual(checkDocs(p, ["docs/names.md"]).findings.map((f) => f.claim), ["robots.txt", "404.html"]);
  mkdirSync(join(p, "public"));
  writeFileSync(join(p, "public/robots.txt"), "User-agent: *\n");
  git(p, "add", "public/robots.txt");
  assert.deepEqual(checkDocs(p, ["docs/names.md"]).findings.map((f) => f.claim), ["404.html"]);
});

test("A432 AC-1: links and flags read only what git counts too; a tracked file deleted from the work tree is missing", () => {
  const p = gh72(true);
  writeFileSync(join(p, "docs/l.md"), "# Top\n\n[a](../dist/index.html) [b](../src/app.mjs) [c](adr/0013-new.md) [self](#top) `--from-cache`\n");
  writeFileSync(join(p, ".cache/tool.js"), "--from-cache\n");
  assert.deepEqual(checkDocs(p, ["docs/l.md"]).findings.map((f) => `${f.kind}:${f.claim}`), ["flag:--from-cache", "link:../dist/index.html"]);
  rmSync(join(p, "src/app.mjs"));
  assert.deepEqual(checkDocs(p, ["docs/l.md"]).findings.map((f) => f.claim), ["--from-cache", "../dist/index.html", "../src/app.mjs"]);
});

test("A432 AC-4: outside a git work tree the folder is read as before and one line says ignored files could not be told apart", () => {
  const r = runIn(gh72(true, { gitRepo: false }), ["docs/adr/0003-sync.md"]);
  assert.equal(r.status, 1);
  const lines = r.stdout.trim().split("\n");
  assert.deepEqual(lines.filter((l) => l.includes(" not found: ")), ["docs/adr/0003-sync.md:7: path not found: docs/adr/0099-gone.md"], r.stdout);   // today's behaviour: the ignored folders satisfy the claims
  assert.equal(lines.filter((l) => /ignored files could not be told apart/.test(l)).length, 1);
  assert.match(lines.at(-1), /^evidence: \d+ claim\(s\) checked, 1 finding\(s\)$/);
});

test("A432 AC-5: EVIDENCE.md says a path claim is satisfied only by a tracked file or a new file git does not ignore", () => {
  const t = readFileSync(join(repo, "skills/docs-writer/references/EVIDENCE.md"), "utf8");
  assert.match(t, /tracked by git or a new file git does not ignore/);
});

test("A428 fix round 1: a submodule's files count (read from its folder); a root its enclosing work tree ignores is read as a folder with its own note line", () => {
  const p = gh72(false);
  const sub = join(p, "vendor/lib");
  mkdirSync(join(sub, "src"), { recursive: true });
  writeFileSync(join(sub, "src/util.mjs"), "export const u = 1;\n");
  git(sub, "init", "-q"); git(sub, "add", "-A"); git(sub, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "lib");
  git(p, "update-index", "--add", "--cacheinfo", `160000,${git(sub, "rev-parse", "HEAD").trim()},vendor/lib`);
  writeFileSync(join(p, "docs/sub.md"), "See `vendor/lib/src/util.mjs` and `vendor/lib/src/gone.mjs`.\n");
  assert.deepEqual(checkDocs(p, ["docs/sub.md"]).findings.map((f) => f.claim), ["vendor/lib/src/gone.mjs"]);
  // the project folder sits in a folder its enclosing work tree ignores: git lists nothing, the folder is read as outside git and says so
  const outer = join(tempDir("dw-432-outer-"), "repo");
  mkdirSync(join(outer, "scratch/site/docs"), { recursive: true });
  writeFileSync(join(outer, ".gitignore"), "scratch/\n");
  git(outer, "init", "-q");
  const site = join(outer, "scratch/site");
  writeFileSync(join(site, "app.mjs"), "x\n");
  writeFileSync(join(site, "docs/a.md"), "See `app.mjs` and `docs/a.md`.\n");
  const r = spawnSync(process.execPath, [docsPath, "docs/a.md"], { encoding: "utf8", cwd: site, env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(outer) } });
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /git lists no file under this folder \(its work tree ignores it\), so ignored files could not be told apart/);
});

// ui-design craft rules (A170): visitor mode, argument, the library deal and its replay in the validator.
import { tempDir } from '../lib/tempdir.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const skill = join(dirname(fileURLToPath(import.meta.url)), "../../skills/ui-design");
const { validate } = await import(join(skill, "scripts/validate-ui.mjs"));
const { deal, dealIds, loadLibrary } = await import(join(skill, "scripts/deal.mjs"));
const DEAL = join(skill, "scripts/deal.mjs");
const lib = loadLibrary();

const repo = tempDir("ui-craft-");
for (const d of ["docs/product", "docs/design", "src"]) mkdirSync(join(repo, d), { recursive: true });
writeFileSync(join(repo, "docs/product/PRODUCT.md"), "# Product\n## Menu\nThe menu changes every day.\n");
writeFileSync(join(repo, "src/menu.js"), "");
writeFileSync(join(repo, "docs/design/IMAGES.md"), "# Images\n");
writeFileSync(join(repo, "src/title.woff2"), "");
writeFileSync(join(repo, "src/LICENSE.txt"), "licence text");

const BRIEF = { mode: "persuade", sector: "restaurant", imagery: ["none"], sections: ["hook", "proof", "cta"] };
const record = (seed = 7, brief = BRIEF) => { const r = deal(brief, seed, [], lib); return { inputs: brief, seed, ...dealIds(r) }; };
const st = (c) => ({ copy: c, behavior: `shows ${c}` });
const persuade = () => {
  const d = record();
  const names = [...d.dealt.map((x) => x.direction), `standard-${d.standard.direction}`];
  return {
    schema_version: 1, mode: "task", ui_languages: ["en"],
    design_system: { file: "docs/DESIGN.md", exists: false },
    visitor_mode: { mode: "persuade", reason: "a restaurant landing page: the visitor must be persuaded to book" },
    reused: [], new: [],
    screens: [{
      id: "S1", name: "Landing", route: "/",
      states: { empty: st("No dishes today"), loading: st("Loading the menu"), error: st("The menu could not load. Retry"), success: st("Table booked"), partial: st("Showing 5 dishes"), "permission-denied": { not_applicable: "public page" } },
      keyboard: ["Tab reaches the book button first"], screen_reader: ["Sections are landmarks with headings"], responsive: ["single column below 640px"],
      first_screen: { headline: "Dinner that changes every day", subline: "A small kitchen cooking what the market sold this morning.", primary_actions: ["Book a table"] },
    }],
    flows: [{ id: "F1", name: "Book", steps: ["open", "book"], screens: ["S1"] }],
    argument: [{ screen: "S1", section: "hook", claim: "The menu changes daily", proof: { kind: "product-fact", file: "docs/product/PRODUCT.md", ref: "Menu" } },
      { screen: "S1", section: "proof", claim: "Dishes come from the live menu", proof: { kind: "code", path: "src/menu.js" } }],
    creative_direction: {
      basis: "new", visual_character: "warm printed menu", typography: "serif text", layout: "one artefact panel", hierarchy: "name, menu, book", rationale: "a menu is the object guests already know",
      avoided: ["cream serif with terracotta: a default, not this kitchen"],
      topic_inventory: ["menu card", "daily dish", "market receipt", "chalkboard", "table number", "wine list", "kitchen pass", "reservation book"],
      idea: { sentence: "On this page, the market receipt becomes the menu, which Nearby Bistro cannot say.", rival: "Nearby Bistro", rival_swap: "no_longer_true", note: "their menu is not built from a receipt" },
      deal: d, alternatives: names.map((n, i) => ({ name: n, summary: `direction ${n}`, trade_off: "needs real copy", ...(i === names.length - 1 ? { standard: true } : {}) })), chosen: names[0],
    },
    craft: {
      live_thing: { description: "type a party size and see tonight's free slots", phone_ok: true, no_script_fallback: "the slots are listed as text", does_not_block_reading: true },
      visual_plan: { real: ["none"], images: [], ledger: "docs/design/IMAGES.md" },
      motion: { thesis: "the receipt prints line by line", signature: "line print on load", stagger_ms: 70, feedback_all_controls: true, moving_visual: "the printing receipt", reduced_motion: "static receipt" },
      fonts: [{ family: "EB Garamond", file: "src/title.woff2", license: "OFL", license_ref: "library:EB Garamond" }],
    },
  };
};
const errs = (d) => validate(d, { root: repo });
const has = (e, s) => assert.ok(e.some((x) => x.includes(s)), `expected "${s}" in ${JSON.stringify(e)}`);

test("a complete persuade spec is valid", () => assert.deepEqual(errs(persuade()), []));

test("a persuade spec without visitor_mode or without argument is rejected", () => {
  const a = persuade(); delete a.visitor_mode; has(errs(a), "visitor_mode");
  const b = persuade(); delete b.argument; has(errs(b), "needs an argument");
  const c = persuade(); c.argument[0].proof = { kind: "code", path: "src/gone.js" }; has(errs(c), "does not exist");
});

test("a font without a verifiable licence is rejected by the validator", () => {
  const d = persuade(); d.craft.fonts[0].license_ref = "library:Made Up Display"; has(errs(d), "not in the bundled licence directory");
  const e = persuade(); delete e.craft.fonts[0].license_ref; has(errs(e), "unverifiable font");
});

test("the validator replays the deal and rejects a tampered dealt", () => {
  const d = persuade(); d.creative_direction.deal.dealt[0].hero = "invented-hero"; has(errs(d), "does not match the deal");
});

test("deal: same brief and seed give the same result; another seed differs somewhere", () => {
  assert.deepEqual(deal(BRIEF, 11, [], lib), deal(BRIEF, 11, [], lib));
  const sets = new Set([1, 2, 3, 4, 5, 6].map((s) => JSON.stringify(dealIds(deal(BRIEF, s, [], lib)).dealt)));
  assert.ok(sets.size > 1);
});

test("deal never picks a direction or hero whose needs the imagery lacks", () => {
  const needing = lib.directions.filter((d) => d.needs.length).map((d) => d.id);
  assert.ok(needing.length > 0, "the library should hold directions that need imagery");
  for (const sector of ["restaurant", "dev-tool", "saas"]) for (let seed = 0; seed < 25; seed++) {
    const r = deal({ ...BRIEF, sector }, seed, [], lib);
    assert.equal(r.status, "ok");
    for (const x of [...r.dealt, r.standard]) {
      assert.ok(!needing.includes(x.direction.id), `${x.direction.id} needs imagery (${sector}, seed ${seed})`);
      assert.deepEqual(lib.heroes.find((h) => h.id === x.hero.id).needs, [], `${x.hero.id} needs imagery`);
    }
  }
});

test("deal never offers a type system whose licence cannot be verified", () => {
  const r = deal(BRIEF, 7, [], lib);
  const fresh = loadLibrary();
  const id = r.dealt[0].type.id;
  fresh.fonts.systems[id].verdict = "unverifiable";
  for (const x of deal(BRIEF, 7, [], fresh).dealt) assert.notEqual(x.type.id, id);
  for (let seed = 0; seed < 20; seed++) for (const x of deal(BRIEF, seed, [], lib).dealt) assert.notEqual(lib.fonts.systems[x.type.id].verdict, "unverifiable");
});

const run = (args) => spawnSync("node", [DEAL, ...args], { encoding: "utf8" });
test("deal --redraw with a valid reason changes exactly one slot; a comfort reason is rejected", () => {
  const brief = join(repo, "brief.json");
  writeFileSync(brief, JSON.stringify(BRIEF));
  const base = JSON.parse(run(["--brief", brief, "--seed", "7"]).stdout);
  const red = run(["--brief", brief, "--seed", "7", "--redraw", "1.palette", "--reason", "brand-constraint: the brand palette is green and cream"]);
  assert.equal(red.status, 0, red.stderr);
  const out = JSON.parse(red.stdout);
  assert.equal(out.redraws.length, 1);
  const changed = [];
  base.dealt.forEach((b, i) => { for (const k of Object.keys(b.ids)) if (JSON.stringify(b.ids[k]) !== JSON.stringify(out.dealt[i].ids[k])) changed.push(`${i}.${k}`); });
  assert.deepEqual(changed, ["0.palette"]);
  assert.deepEqual(out.standard.ids, base.standard.ids);
  const bad = run(["--brief", brief, "--seed", "7", "--redraw", "1.palette", "--reason", "comfort: I prefer another look"]);
  assert.equal(bad.status, 2);
  // a recorded redraw is replayed by the validator
  const d = persuade(); d.creative_direction.deal.redraws = [{ slot: "1.palette", reason: "comfort: I prefer another look" }]; has(errs(d), "redraws[0].reason");
});

// scope-check: a focused fix mode (bolder) may change its target only.
test("scope-check: an edit inside the target is ok; a change outside, an untracked file and a move out of the target are flagged", () => {
  const r = tempDir("ui-scope-");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  const git = (...a) => { const o = spawnSync("git", ["-C", r, ...a], { encoding: "utf8", env }); assert.equal(o.status, 0, o.stderr); };
  mkdirSync(join(r, "src/hero"), { recursive: true });
  writeFileSync(join(r, "src/hero/Hero.css"), "h1{font-size:2rem}\n");
  writeFileSync(join(r, "src/hero/Hero.html"), "<h1>a</h1>\n");
  writeFileSync(join(r, "src/footer.css"), "footer{color:#111}\n");
  git("init", "-q"); git("add", "-A"); git("commit", "-q", "-m", "base");
  const check = () => { const o = spawnSync("node", [join(skill, "scripts/scope-check.mjs"), "--root", r, "--base", "HEAD", "--allow", "src/hero/"], { encoding: "utf8" }); return { status: o.status, out: JSON.parse(o.stdout) }; };
  writeFileSync(join(r, "src/hero/Hero.css"), "h1{font-size:4rem}\n");
  assert.equal(check().status, 0);
  writeFileSync(join(r, "src/footer.css"), "footer{color:red}\n");
  let c = check(); assert.equal(c.status, 1); assert.deepEqual(c.out.outside, ["src/footer.css"]);
  git("checkout", "--", "src/footer.css");
  git("mv", "src/hero/Hero.html", "src/Moved.html");
  c = check(); assert.equal(c.status, 1); assert.ok(c.out.outside.includes("src/Moved.html"), JSON.stringify(c.out));
  git("mv", "src/Moved.html", "src/hero/Hero.html");
  writeFileSync(join(r, "src/extra.css"), "x{}\n");
  c = check(); assert.equal(c.status, 1); assert.deepEqual(c.out.outside, ["src/extra.css"]);
});

// A440 (issue 458): a menu, catalogue, ordering or reservation surface is not a sector; a read page without an intro has no hero.
test("A440: a brief that names a menu, catalogue, ordering or reservation purpose as its sector is asked for the surface purpose, not dealt", () => {
  for (const sector of ["qr-menu", "menu", "catalogue", "catalog", "ordering", "reservation", "QR-Menu"]) {
    const r = deal({ ...BRIEF, sector }, 7, [], lib);
    assert.equal(r.status, "needs-input", sector);
    assert.equal(r.dealt, undefined, `${sector}: nothing is dealt`);
    assert.match(r.question, /sector/);
    assert.match(r.question, /persuade/, "a persuade brief is asked whether its mode fits");
  }
  // the brief's mode is kept: an operate or read brief is asked only the sector
  for (const mode of ["operate", "read"]) {
    const q = deal({ ...BRIEF, mode, sector: "menu" }, 7, [], lib).question;
    assert.match(q, /sector/); assert.match(q, new RegExp(`mode ${mode} stays`)); assert.doesNotMatch(q, /persuade/);
  }
  assert.equal(deal(BRIEF, 7, [], lib).status, "ok", "a business sector is still dealt");
  const brief = join(repo, "menu-brief.json");
  writeFileSync(brief, JSON.stringify({ ...BRIEF, sector: "qr-menu" }));
  const out = run(["--brief", brief, "--seed", "7"]);
  assert.equal(out.status, 3, out.stderr);
  assert.equal(JSON.parse(out.stdout).status, "needs-input");
  // a recorded deal of such a brief is not replayable
  const d = persuade(); d.creative_direction.deal.inputs = { ...BRIEF, sector: "menu" }; has(errs(d), "surface purpose");
});

const READ = { mode: "read", sector: "restaurant", imagery: ["none"], sections: ["list", "faq"] };
const heroes = (r) => [...r.dealt, r.standard].map((x) => x.ids.hero);
const readSpec = (dealRec) => {
  const a = persuade();
  a.visitor_mode = { mode: "read", reason: "the menu a guest scans at the table to choose" };
  delete a.argument; delete a.craft; delete a.screens[0].first_screen;
  const names = dealRec.dealt.map((x) => x.direction);
  Object.assign(a.creative_direction, { deal: dealRec, alternatives: names.map((n) => ({ name: n, summary: `direction ${n}`, trade_off: "plain" })), chosen: names[0] });
  return a;
};

test("A440: a read deal whose sections do not start with intro deals no hero; persuade, experience and a read intro keep it", () => {
  for (let seed = 0; seed < 10; seed++) {
    const r = deal(READ, seed, [], lib);
    assert.equal(r.status, "ok");
    assert.deepEqual(heroes(r), heroes(r).map(() => null), `seed ${seed}`);
    for (const x of [...r.dealt, r.standard]) assert.equal(x.hero, null);
    assert.equal(r.hero_rule, "read-intro");
  }
  assert.deepEqual(heroes(deal({ ...READ, sections: [] }, 7, [], lib)).filter(Boolean), [], "no sections: no intro");
  for (const b of [{ ...READ, sections: ["intro", "list"] }, { ...READ, mode: "persuade" }, { ...READ, mode: "experience" }]) {
    assert.ok(heroes(deal(b, 7, [], lib)).every((h) => typeof h === "string"), JSON.stringify(b));
  }
  assert.throws(() => deal(READ, 7, [{ slot: "1.hero", reason: "content-misfit: the menu has no opening screen" }], lib), /no hero is dealt/);
});

test("A440: the validator replays a hero-less read deal; a recorded deal without hero_rule keeps the hero it was dealt", () => {
  const r = deal(READ, 7, [], lib);
  const rec = { inputs: READ, seed: 7, hero_rule: r.hero_rule, ...dealIds(r) };
  assert.deepEqual(errs(readSpec(rec)), []);
  const forged = structuredClone(rec); forged.dealt[0].hero = "stacked-name-two-inks"; has(errs(readSpec(forged)), "does not match the deal");
  // a spec recorded before A440: the read deal had a hero, and the record has no hero_rule
  const old = deal(READ, 7, [], lib, { legacy: true });
  assert.ok(heroes(old).every((h) => typeof h === "string"), "the pre-A440 rule dealt a hero");
  const legacy = { inputs: READ, seed: 7, ...dealIds(old) };
  assert.deepEqual(errs(readSpec(legacy)), []);
  has(errs(readSpec({ ...legacy, hero_rule: "read-intro" })), "does not match the deal");
  has(errs(readSpec({ ...rec, hero_rule: "always" })), "hero_rule");
});

test("A440: a page_kinds entry may carry its own visitor_mode", () => {
  const a = persuade(); a.screens.push({ ...structuredClone(a.screens[0]), id: "S2", name: "Menu", route: "/menu", visitor_mode: { mode: "operate", reason: "the guest scans the menu to choose" } }); delete a.screens[1].first_screen;
  a.page_kinds = [{ kind: "menu", paths: ["menu/**"], visitor_mode: "operate", reason: "the menu a guest scans to choose and order" }];
  assert.deepEqual(errs(a), []);
  const b = structuredClone(a); b.page_kinds = [{ ...a.page_kinds[0], visitor_mode: "landing" }]; has(errs(b), "$.page_kinds[0].visitor_mode");
});

test("A440 review: a pre-A440 record without hero_rule replays by the rules it was dealt by (a hero redraw, the qr-menu alias)", () => {
  // the Mantia history: a read deal whose hero was redrawn
  const red = [{ slot: "3.hero", reason: "content-misfit: the menu has no opening screen" }], seed = 0; // direction 3 of seed 0 has a second read hero
  const old = deal(READ, seed, red, lib, { legacy: true });
  assert.equal(old.redraws.length, 1);
  const legacy = { inputs: READ, seed, ...dealIds(old), redraws: red };
  assert.deepEqual(errs(readSpec(legacy)), []);
  has(errs(readSpec({ ...legacy, hero_rule: "read-intro" })), "no hero is dealt");
  // a persuade record of the qr-menu alias, made before A440
  const QR = { ...BRIEF, sector: "qr-menu" };
  const qr = deal(QR, 7, [], lib, { legacy: true });
  assert.equal(qr.status, "ok");
  assert.deepEqual(dealIds(qr), dealIds(deal(BRIEF, 7, [], lib, { legacy: true })), "the alias dealt the restaurant sector");
  const a = persuade(); a.creative_direction.deal = { inputs: QR, seed: 7, ...dealIds(qr) };
  assert.deepEqual(errs(a), []);
  const b = persuade(); b.creative_direction.deal = { inputs: QR, seed: 7, hero_rule: "read-intro", ...dealIds(qr) }; has(errs(b), "surface purpose");
  assert.equal(deal(QR, 7, [], lib).status, "needs-input", "a new brief is still asked");
});

test("A440 review: a kind's visitor_mode is one of the spec's own modes, and a kind that lowers a persuade spec cannot cover every page", () => {
  const kind = (paths, visitor_mode) => [{ kind: "site", paths, visitor_mode, reason: "the pages of this kind" }];
  const a = persuade(); a.page_kinds = kind(["**"], "operate"); has(errs(a), "$.page_kinds[0].visitor_mode");
  // with an operate screen in the spec: the mode is declared, but a catch-all glob is refused
  const withMenu = () => { const x = persuade(); x.screens.push({ ...structuredClone(x.screens[0]), id: "S2", name: "Menu", route: "/menu", visitor_mode: { mode: "operate", reason: "the guest scans the menu to choose" } }); delete x.screens[1].first_screen; return x; };
  for (const g of ["**", "*", "**/*", "**/*.html", "*.html"]) { const x = withMenu(); x.page_kinds = kind([g], "operate"); has(errs(x), "$.page_kinds[0].paths"); }
  const ok = withMenu(); ok.page_kinds = kind(["menu/**"], "operate"); assert.deepEqual(errs(ok), []);
  const up = withMenu(); up.page_kinds = kind(["**"], "persuade"); assert.deepEqual(errs(up), [], "a kind that keeps the persuade mode may cover every page");
});

// A447 (issue 465): the user's comp approval is recorded in the spec (optional): {file, sha256, user_approval} or the recorded skip.
const COMP_PNG = "docs/design/comp-first-screen.png";
writeFileSync(join(repo, COMP_PNG), "comp image bytes");
const COMP_SHA = createHash("sha256").update("comp image bytes").digest("hex");
const COMP = { file: COMP_PNG, sha256: COMP_SHA, user_approval: "questions/006.answer.md (the user approved the comp)" };
const withComp = (comp) => { const d = persuade(); d.craft.comp = comp; return d; };

test("A447: an approved comp or the recorded skip is valid; a spec without comp validates as before", () => {
  assert.deepEqual(errs(persuade()), [], "absent stays valid");
  assert.deepEqual(errs(withComp(COMP)), []);
  assert.deepEqual(errs(withComp({ ...COMP, user_approval: "Q3 of the NEEDS_INPUT round, answered by the user" })), []);
  assert.deepEqual(errs(withComp("skipped: no image tool")), []);
  // a file that does not resolve in the project: shape, hash format and approval are checked, the hash is not
  assert.deepEqual(errs(withComp({ ...COMP, file: "docs/design/elsewhere.png" })), []);
  assert.deepEqual(validate(withComp(COMP), {}), [], "no root: no file check");
});

test("A447: a comp with a wrong shape, hash or approval is refused", () => {
  has(errs(withComp("skipped")), "$.craft.comp");
  has(errs(withComp("comp: skipped, no image tool")), "$.craft.comp");
  has(errs(withComp({ ...COMP, sha256: "0".repeat(64) })), "does not match");
  has(errs(withComp({ ...COMP, sha256: "abc" })), "$.craft.comp.sha256");
  has(errs(withComp({ ...COMP, sha256: COMP_SHA.toUpperCase() })), "$.craft.comp.sha256");
  has(errs(withComp({ ...COMP, file: "../outside.png" })), "$.craft.comp.file");
  has(errs(withComp({ ...COMP, file: "/abs/comp.png" })), "$.craft.comp.file");
  has(errs(withComp({ ...COMP, extra: 1 })), 'unexpected "extra"');
  const { user_approval: _drop, ...noApproval } = COMP;
  has(errs(withComp(noApproval)), "$.craft.comp.user_approval");
  for (const a of ["approved by the designer", "assumed fine", "Q3 planning review", "INTENT.md#look", "the user liked it", ""]) has(errs(withComp({ ...COMP, user_approval: a })), "$.craft.comp.user_approval");
});

test("A447: DIRECTION.md states the rival test's device and the thin-evidence rival; the schema records the comp", () => {
  const dir = readFileSync(join(skill, "references/DIRECTION.md"), "utf8");
  const s4 = dir.slice(dir.indexOf("## 4. Idea sentence"), dir.indexOf("## 5."));
  assert.match(s4, /visible design device/);
  assert.match(s4, /business rule \([^)]*\) is content for an `argument` row, not an idea/);
  assert.match(s4, /category standard/);
  const s7 = dir.slice(dir.indexOf("## 7."), dir.indexOf("## 8."));
  assert.match(s7, /craft\.comp/);
  const schema = JSON.parse(readFileSync(join(skill, "schema/ui.schema.json"), "utf8"));
  assert.ok(schema.properties.craft.properties.comp, "craft.comp in the schema");
});

test("A447 review: a comp file whose real path leaves the project is never read; the digest is never printed", () => {
  const outside = tempDir("ui-comp-out-");
  writeFileSync(join(outside, "secret.png"), "outside secret bytes");
  const secretSha = createHash("sha256").update("outside secret bytes").digest("hex");
  symlinkSync(join(outside, "secret.png"), join(repo, "docs/design/link.png"));
  symlinkSync(outside, join(repo, "docs/linked"));
  for (const file of ["docs/design/link.png", "docs/linked/secret.png"]) {
    assert.deepEqual(errs(withComp({ ...COMP, file, sha256: "0".repeat(64) })), [], `${file}: shape-only, as a missing file`);
  }
  const e = errs(withComp({ ...COMP, sha256: "1".repeat(64) }));
  has(e, "does not match");
  assert.ok(!e.join("\n").includes(COMP_SHA), "the computed digest is not echoed");
  assert.ok(!e.join("\n").includes(secretSha));
});

test("A447 review: a drive path is refused; the comp approval may not name an override's question", () => {
  for (const file of ["C:comp.png", "c:\\design\\comp.png"]) has(errs(withComp({ ...COMP, file })), "$.craft.comp.file");
  const withOverride = (compApproval) => {
    const d = withComp({ ...COMP, user_approval: compApproval });
    d.creative_direction.deal.overrides = [{ part: "hero", value: "user", reason: "the user's own hero", user_approval: "questions/006.answer.md" }];
    return errs(d).filter((x) => x.startsWith("$.craft.comp"));
  };
  has(withOverride("Q6 of the NEEDS_INPUT round, answered by the user"), "$.craft.comp.user_approval");
  has(withOverride("questions/006.answer.md"), "$.craft.comp.user_approval");
  assert.deepEqual(withOverride("questions/007.answer.md"), []);
});

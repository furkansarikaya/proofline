// User-directed deal overrides (A445, issue 463): `creative_direction.deal.overrides [{part, value, reason, user_approval}]` change one
// part of the chosen dealt alternative to a library id of that part or to "user". The validator replays the deal unchanged, then applies
// the overrides; the approval must reference the user's recorded answer (ANSWER_REF), the part must exist, the id must be a library id of
// that part the brief can carry, the reason must be written. Every other check (rival test, argument, craft, stillness) still runs.
// Pure functions; no browser.
import { tempDir } from "../lib/tempdir.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { validate, replayedMotion, deliberateStillness } from "../../skills/ui-design/scripts/validate-ui.mjs";
import { deal, dealIds, loadLibrary, applyOverrides, USER_PART_CAP } from "../../skills/ui-design/scripts/deal.mjs";

const skill = join(dirname(fileURLToPath(import.meta.url)), "../../skills/ui-design");
const lib = loadLibrary();
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const repo = tempDir("ui-override-"); dirs.push(repo);
for (const d of ["docs/product", "docs/design", "src"]) mkdirSync(join(repo, d), { recursive: true });
writeFileSync(join(repo, "docs/product/PRODUCT.md"), "# Product\n## Menu\nThe menu changes every day.\n");
writeFileSync(join(repo, "src/menu.js"), "");
writeFileSync(join(repo, "docs/design/IMAGES.md"), "# Images\n");
writeFileSync(join(repo, "src/title.woff2"), "");

const BRIEF = { mode: "persuade", sector: "restaurant", imagery: ["none"], sections: ["intro", "proof", "cta"] };
const rec = (() => { const r = deal(BRIEF, 7, [], lib); return { inputs: BRIEF, seed: 7, ...dealIds(r) }; })();
const NAMES = [...rec.dealt.map((x) => x.direction), `standard-${rec.standard.direction}`];
const STD = NAMES[NAMES.length - 1];
const ONE = rec.dealt[0], TWO = rec.dealt[1];
const APPROVAL = "questions/004.answer.md (the user asked for the hero of the second direction)";
const st = (c) => ({ copy: c, behavior: `shows ${c}` });
const LAYER = { thesis: "the receipt prints line by line", signature: "line print on load", stagger_ms: 70, feedback_all_controls: true, moving_visual: "the printing receipt", reduced_motion: "static receipt" };
const STILL = { thesis: "the page is simply there", signature: "none: a 140 ms press on the button", feedback_all_controls: true, moving_visual: "none: stillness", reduced_motion: "nothing moves either way" };
function spec(overrides, { chosen = NAMES[0], motion = LAYER } = {}) {
  const deal = structuredClone(rec);
  if (overrides !== undefined) deal.overrides = structuredClone(overrides);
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
    argument: [{ screen: "S1", section: "intro", claim: "The menu changes daily", proof: { kind: "product-fact", file: "docs/product/PRODUCT.md", ref: "Menu" } },
      { screen: "S1", section: "proof", claim: "Dishes come from the live menu", proof: { kind: "code", path: "src/menu.js" } }],
    creative_direction: {
      basis: "new", visual_character: "warm printed menu", typography: "serif text", layout: "one artefact panel", hierarchy: "name, menu, book", rationale: "a menu is the object guests already know",
      avoided: ["cream serif with terracotta: a default, not this kitchen"],
      topic_inventory: ["menu card", "daily dish", "market receipt", "chalkboard", "table number", "wine list", "kitchen pass", "reservation book"],
      idea: { sentence: "On this page, the market receipt becomes the menu, which Nearby Bistro cannot say.", rival: "Nearby Bistro", rival_swap: "no_longer_true", note: "their menu is not built from a receipt" },
      deal, alternatives: NAMES.map((n) => ({ name: n, summary: `direction ${n}`, trade_off: "needs real copy", ...(n === STD ? { standard: true } : {}) })), chosen,
    },
    craft: {
      live_thing: { description: "type a party size and see tonight's free slots", phone_ok: true, no_script_fallback: "the slots are listed as text", does_not_block_reading: true },
      visual_plan: { real: ["none"], images: [], ledger: "docs/design/IMAGES.md" },
      motion: structuredClone(motion),
      fonts: [{ family: "EB Garamond", file: "src/title.woff2", license: "OFL", license_ref: "library:EB Garamond" }],
    },
  };
}
const errs = (d) => validate(d, { root: repo }).join("\n");
// merge-with-rationale: the chosen direction takes the hero of another dealt direction
const MERGE = { part: "hero", value: TWO.hero, reason: "merge: the folder stack of the second direction carries the menu better than a cropped word", user_approval: APPROVAL };
// keep-identity-change-layout: type, palette and motion stay, the proof section takes another template of its role
const LAYOUT = { part: "section:proof", value: TWO.sections.proof, reason: "keep the identity, change the layout: the proof reads as one sentence of names", user_approval: "Q2 of the NEEDS_INPUT round, answered by the user" };

test("AC-2 back-compat: a spec without overrides is valid exactly as before", () => {
  assert.equal(errs(spec(undefined)), "");
  assert.equal(replayedMotion(spec(undefined)).motion, ONE.motion);
});

test("AC-1/AC-3: an approved override of the chosen alternative is accepted (merge and layout change) and replays deterministically", () => {
  assert.notEqual(TWO.hero, ONE.hero, "the fixture deals two different heroes");
  assert.equal(errs(spec([MERGE, LAYOUT])), "");
  const a = applyOverrides(BRIEF, ONE, [MERGE, LAYOUT], lib);
  assert.deepEqual(a.errors, []);
  assert.equal(a.ids.hero, TWO.hero);
  assert.equal(a.ids.sections.proof, TWO.sections.proof);
  assert.equal(a.ids.type, ONE.type, "the identity (type, palette, motion) stays");
  assert.deepEqual(a.log.map((x) => [x.part, x.from, x.to]), [["hero", ONE.hero, TWO.hero], ["section:proof", ONE.sections.proof, TWO.sections.proof]]);
  assert.deepEqual(applyOverrides(BRIEF, ONE, [MERGE, LAYOUT], lib), a, "same inputs, same result");
  assert.deepEqual(rec.dealt[0], ONE, "the recorded deal is never rewritten");
});

test("AC-1/AC-2: the approval must reference the user's recorded answer", () => {
  const cases = [
    [{ ...MERGE, user_approval: undefined }, /user_approval: an override needs the user's approval/],
    [{ ...MERGE, user_approval: "" }, /user_approval: an override needs the user's approval/],
    [{ ...MERGE, user_approval: "approved by the designer, questions/004.answer.md" }, /must come from the user/],
    [{ ...MERGE, user_approval: "I approve this, Q2 of the round" }, /must come from the user/],
    [{ ...MERGE, user_approval: "the user liked it" }, /answer to the override question/],
    [{ ...MERGE, user_approval: "agreed in the Q3 planning review" }, /answer to the override question/],
  ];
  for (const [o, re] of cases) {
    if (o.user_approval === undefined) delete o.user_approval;
    assert.match(errs(spec([o])), re, JSON.stringify(o.user_approval));
  }
});

test("AC-2: an unknown part, an unknown id, an id of another part, an empty reason, a duplicate or an unchosen alternative are refused", () => {
  const photoHero = lib.heroes.find((h) => (h.needs || []).includes("product-photo"));
  const cases = [
    [{ ...MERGE, part: "footer" }, /overrides\[0\]\.part: "footer" is not a part/],
    [{ ...MERGE, part: "section:gallery" }, /overrides\[0\]\.part: the deal has no section "gallery"/],
    [{ ...MERGE, part: "shell" }, /overrides\[0\]\.part: "shell" is not a part of a creative direction/],
    [{ ...MERGE, value: "no-such-hero" }, /overrides\[0\]\.value: "no-such-hero" is not a library hero id/],
    [{ ...MERGE, value: TWO.palette }, /overrides\[0\]\.value: "[^"]+" is not a library hero id/],
    [{ ...LAYOUT, value: TWO.sections.cta }, /overrides\[0\]\.value: "[^"]+" is not a library section id of role "proof"/],
    [{ ...MERGE, value: ONE.hero }, /overrides\[0\]\.value: the deal already gives/],
    [{ ...MERGE, value: photoHero.id }, /overrides\[0\]\.value: .*needs product-photo, which the brief's imagery does not provide/],
    [{ ...MERGE, reason: " " }, /overrides\[0\]\.reason: say why/],
    [{ ...MERGE, extra: 1 }, /overrides\[0\]: unexpected "extra"/],
  ];
  for (const [o, re] of cases) assert.match(errs(spec([o])), re, JSON.stringify(o));
  assert.match(errs(spec([MERGE, { ...MERGE, value: TWO.hero }])), /overrides\[1\]\.part: hero is overridden twice/);
  assert.match(errs(spec([{ ...MERGE, part: "motion", value: "stillness" }])), /stillness is dealt, never overridden to/);
  assert.match(errs(spec([])), /overrides: expected a non-empty array/);
  assert.match(errs(spec([MERGE], { chosen: "not-dealt" })), /overrides: an override changes a part of the chosen dealt alternative/);
});

test("risk: an override never skips the rival test, the argument or the craft checks", () => {
  const rival = spec([MERGE]); rival.creative_direction.idea.rival_swap = "still_true";
  assert.match(errs(rival), /rival_swap/);
  const noArg = spec([MERGE]); delete noArg.argument;
  assert.match(errs(noArg), /\$\.argument: a persuade spec needs an argument/);
  const noFonts = spec([MERGE]); delete noFonts.craft.fonts;
  assert.match(errs(noFonts), /craft\.fonts: required/);
  const forged = spec([MERGE]); forged.creative_direction.deal.dealt[0].hero = TWO.hero;
  assert.match(errs(forged), /does not match the deal of seed 7/, "the recorded deal must still be the script's own");
});

test("risk: motion overrides follow the effective motion and never buy deliberate stillness", () => {
  const away = { part: "motion", value: "ink-fill", reason: "the user wants the menu to fill in like ink", user_approval: APPROVAL };
  assert.deepEqual(replayedMotion(spec([away])), { motion: "ink-fill" });
  assert.equal(errs(spec([away])), "");
  // the standard option is dealt stillness: overriding its motion away asks for the full motion layer again
  assert.equal(errs(spec(undefined, { chosen: STD, motion: STILL })), "");
  assert.match(errs(spec([away], { chosen: STD, motion: STILL })), /craft\.motion\.moving_visual: claims stillness/);
  assert.equal(deliberateStillness(spec([away], { chosen: STD, motion: STILL })).still, false);
});

test("AC-1: a part overridden to \"user\" is declared in the existing fields, which are then checked as usual", () => {
  const userProof = { part: "section:proof", value: "user", reason: "no library proof template holds the supplier list the user wants", user_approval: APPROVAL };
  assert.equal(errs(spec([userProof])), "");
  const noRow = spec([userProof]); noRow.argument = noRow.argument.filter((r) => r.section !== "proof");
  assert.match(errs(noRow), /overrides\[0\]\.value: a section the user directs is declared in an argument row \{screen, section: "proof", claim, proof\}/);
  const userHero = { ...MERGE, value: "user" };
  // a read screen has no first_screen of its own, so the hero the user directs has nowhere to be declared
  const noFirst = spec([userHero]); delete noFirst.screens[0].first_screen; noFirst.screens[0].visitor_mode = { mode: "read", reason: "an article page" };
  assert.match(errs(noFirst), /a hero the user directs is declared in a screen's first_screen/);
  const exp = spec([{ ...MERGE, part: "type", value: "user" }]); delete exp.craft.fonts;
  assert.match(errs(exp), /a type system the user directs is declared in craft\.fonts/);
});

test("review: inherited object names are not parts; a hero:null deal and the operate parts are checked on own keys", () => {
  const user = (part) => ({ part, value: "user", reason: "the user's own block", user_approval: APPROVAL });
  for (const part of ["section:constructor", "section:__proto__", "section:toString"]) {
    assert.match(errs(spec([user(part)])), new RegExp(`overrides\\[0\\]\\.part: the deal has no section "${part.slice(8)}"`), part);
  }
  // a read deal without an intro has no hero
  const READ = { mode: "read", sector: "dev-tool", imagery: ["none"], sections: ["features", "faq"] };
  const read = dealIds(deal(READ, 3, [], lib));
  assert.equal(read.dealt[0].hero, null);
  assert.match(applyOverrides(READ, read.dealt[0], [{ ...MERGE, value: "user" }], lib).errors[0].message, /the deal has no hero/);
  // operate: shell and pattern:<screen> are parts, an inherited screen name is not, creative parts are not
  const OP = { mode: "operate", sector: "saas", imagery: ["none"], sections: ["overview", "list"] };
  const op = dealIds(deal(OP, 5, [], lib)).dealt[0];
  const shell = lib.app.shells.find((x) => x.id !== op.shell).id;
  const pattern = lib.app.patterns.find((x) => x.screen === "list" && x.id !== op.patterns.list);
  const ok = applyOverrides(OP, op, [{ part: "shell", value: shell, reason: "the user wants the lighter frame", user_approval: APPROVAL }, ...(pattern ? [{ part: "pattern:list", value: pattern.id, reason: "the user's list is a table", user_approval: APPROVAL }] : [])], lib);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.ids.shell, shell);
  const badOp = applyOverrides(OP, op, [user("pattern:toString"), user("pattern:__proto__"), user("hero")], lib);
  assert.deepEqual(badOp.errors.map((e) => e.message.slice(0, 30)), ['the deal has no screen "toStri', 'the deal has no screen "__prot', '"hero" is not a part of an ope']);
});

test("review: a type that needs a package licence is refused while a directory-verified system of its voice exists (as the deal)", () => {
  const verdict = (id) => lib.fonts.systems[id]?.verdict;
  const pkg = lib.type.find((t) => verdict(t.id) === "needs-package-licence" && lib.type.some((x) => x.class === t.class && verdict(x.id) === "directory-verified"));
  assert.ok(pkg, "the library holds such a system");
  assert.match(errs(spec([{ ...MERGE, part: "type", value: pkg.id }])), /needs a package licence while .* is directory-verified/);
  const verified = lib.type.find((t) => verdict(t.id) === "directory-verified" && t.id !== ONE.type);
  assert.equal(errs(spec([{ ...MERGE, part: "type", value: verified.id }])), "");
});

test("review: at most USER_PART_CAP parts of one deal are the user's own", () => {
  assert.equal(USER_PART_CAP, 2);
  const u = (part) => ({ part, value: "user", reason: "the user's own content", user_approval: APPROVAL });
  assert.equal(errs(spec([u("section:proof"), u("palette")])), "");
  assert.match(errs(spec([u("section:proof"), u("palette"), u("type")])), /overrides\[2\]\.value: at most 2 parts of one deal are the user's own .*change the brief honestly/);
});

test("review: the approval answers the override's own question, never an intent decision or the redesign's question", () => {
  assert.match(errs(spec([{ ...MERGE, user_approval: "INTENT.md#hero-direction" }])), /answer to the override question/);
  const red = spec([{ ...MERGE, user_approval: "Q4 of the NEEDS_INPUT round, answered by the user" }]);
  red.creative_direction.basis = "redesign";
  red.creative_direction.redesign = { task_quote: "redesign the landing page", inventory: ["the landing page"], user_approval: "questions/004.answer.md" };
  assert.match(errs(red), /the redesign approval answers another question/);
  red.creative_direction.deal.overrides[0].user_approval = "Q5 of the NEEDS_INPUT round, answered by the user";
  assert.doesNotMatch(errs(red), /user_approval/);
});

test("AC-3: DIRECTION.md, the ledger and the schema record overrides", () => {
  const dir = readFileSync(join(skill, "references/DIRECTION.md"), "utf8");
  for (const w of ["keep-identity-change-layout", "merge-with-rationale", "overrides", "user_approval"]) assert.ok(dir.includes(w), w);
  assert.match(readFileSync(join(skill, "assets/ledger-template.md"), "utf8"), /redraws \/ overrides/);
  const schema = JSON.parse(readFileSync(join(skill, "schema/ui.schema.json"), "utf8"));
  const deal = schema.properties.creative_direction.properties.deal;
  assert.deepEqual(deal.properties.overrides.items.required, ["part", "value", "reason", "user_approval"]);
});

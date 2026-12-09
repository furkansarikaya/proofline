// Deliberate stillness (A441, issue 459): the calm option of a deal is dealt the `stillness` motion ("no load animation or scroll reveals").
// When the replayed chosen motion is stillness, the UI validator takes `craft.motion` with `moving_visual: "none: stillness"` and no stagger,
// and visual-proof takes `design.motion_min` { load: 0, scroll: 0 } only with that replay (--ui); every other motion keeps 3/3, and an
// unmeasured count stays INCONCLUSIVE. Pure functions, an assembled report and the validate-visual command line; no browser.
import { tempDir } from '../lib/tempdir.mjs';
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validate, replayedMotion, deliberateStillness } from "../../skills/ui-design/scripts/validate-ui.mjs";
import { deal, dealIds, loadLibrary } from "../../skills/ui-design/scripts/deal.mjs";
import { validateReport, CORE } from "../../skills/visual-proof/scripts/validate-visual.mjs";
import { assemble } from "../../skills/visual-proof/scripts/measure.mjs";

const VALIDATE_VISUAL = join(dirname(fileURLToPath(import.meta.url)), "../../skills/visual-proof/scripts/validate-visual.mjs");
const lib = loadLibrary();
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// --- the UI spec -------------------------------------------------------------------------------------------------
const repo = tempDir("ui-still-"); dirs.push(repo);
for (const d of ["docs/product", "docs/design", "src"]) mkdirSync(join(repo, d), { recursive: true });
writeFileSync(join(repo, "docs/product/PRODUCT.md"), "# Product\n## Menu\nThe menu changes every day.\n");
writeFileSync(join(repo, "src/menu.js"), "");
writeFileSync(join(repo, "docs/design/IMAGES.md"), "# Images\n");
writeFileSync(join(repo, "src/title.woff2"), "");

const BRIEF = { mode: "persuade", sector: "restaurant", imagery: ["none"], sections: ["hook", "proof", "cta"] };
const rec = (() => { const r = deal(BRIEF, 7, [], lib); return { inputs: BRIEF, seed: 7, ...dealIds(r) }; })();
const NAMES = [...rec.dealt.map((x) => x.direction), `standard-${rec.standard.direction}`];
const STD = NAMES[NAMES.length - 1];
const MOVING = NAMES.find((n, i) => i < rec.dealt.length && rec.dealt[i].motion !== "stillness");
const st = (c) => ({ copy: c, behavior: `shows ${c}` });
const LAYER = { thesis: "the receipt prints line by line", signature: "line print on load", stagger_ms: 70, feedback_all_controls: true, moving_visual: "the printing receipt", reduced_motion: "static receipt" };
const STILL = { thesis: "the page is simply there; the discipline is the statement", signature: "none: a 140 ms press on the button", feedback_all_controls: true, moving_visual: "none: stillness", reduced_motion: "nothing moves either way; feedback stays" };
function spec(chosen, motion) {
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
      deal: structuredClone(rec), alternatives: NAMES.map((n) => ({ name: n, summary: `direction ${n}`, trade_off: "needs real copy", ...(n === STD ? { standard: true } : {}) })), chosen,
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

test("AC-1: the calm option is dealt stillness and the replay names the chosen motion", () => {
  assert.equal(rec.standard.motion, "stillness", "deal.mjs gives the calm option stillness");
  assert.ok(MOVING, "the deal holds a dealt direction with another motion");
  assert.deepEqual(replayedMotion(spec(STD, STILL)), { motion: "stillness" });
  assert.notEqual(replayedMotion(spec(MOVING, LAYER)).motion, "stillness");
  const forged = spec(STD, STILL); forged.creative_direction.deal.standard.motion = "ink-fill";
  assert.equal(replayedMotion(forged).motion, null, "a deal that does not replay gives no motion");
  const none = spec(STD, STILL); delete none.creative_direction.deal;
  assert.equal(replayedMotion(none).motion, null);
});

test("AC-1: a replayed stillness takes moving_visual \"none: stillness\" with no stagger; a half form is refused", () => {
  assert.equal(errs(spec(STD, STILL)), "");
  assert.match(errs(spec(STD, { ...STILL, stagger_ms: 70 })), /stagger_ms: .*stillness/);
  assert.match(errs(spec(STD, { ...STILL, moving_visual: "the printing receipt" })), /stagger_ms: .*none: stillness/, "a moving visual without a stagger");
  assert.match(errs(spec(STD, { ...STILL, moving_visual: "none" })), /stagger_ms: .*none: stillness/);
  assert.match(errs(spec(STD, { ...STILL, moving_visual: "None: Stillness" })), /moving_visual: write exactly "none: stillness"/);
  assert.match(errs(spec(STD, { ...STILL, feedback_all_controls: false })), /feedback_all_controls/, "feedback on every control stays");
});

test("AC-1: a spec claiming stillness the deal did not give is refused; a moving direction keeps 60-90 ms and a moving visual", () => {
  assert.equal(errs(spec(MOVING, LAYER)), "", "the control: a dealt motion layer");
  const e = errs(spec(MOVING, STILL));
  assert.match(e, /moving_visual: .*replayed/);
  assert.match(e, /stagger_ms: in-section stagger of 60-90 ms/);
  const forged = spec(STD, STILL); forged.creative_direction.deal.standard.motion = "ink-fill";
  assert.match(errs(forged), /moving_visual: .*replayed/, "a forged deal gives no stillness");
});

// --- the QA measurement ----------------------------------------------------------------------------------------
const facts = (vw) => ({ headings: [{ selector: "h1", lines: 1 }], headingSizes: [48, 16], largestHeading: "h1", bodySize: 16, paragraphs: [{ selector: "p", lines: 3, chars: 180 }], vh: 900, vw, lang: "en",
  fonts: { families: [{ family: "D", kind: "web", count: 1 }], heading: { kind: "web", family: "D" }, body: { kind: "web", family: "D" } }, edge: { left: 48, right: 48 }, edgeText: { selector: "h1", distance: 48, side: "left" },
  blocks: [{ top: 0, bottom: 500, selector: "header" }, { top: 560, bottom: 1100, selector: "section" }], sections: [{ selector: "section", height: 540, titled: true }], hero: { h1: true, action: true, visual: true, visualKind: "img" },
  media: { count: 1, selectors: ["img"] }, surfaces: [{ selector: "::selection", surface: "selection", problems: 0, note: "themed" }], textBlocks: [], markupBlocks: [],
  ux: { images: { total: 0, bad: [] }, fields: { total: 0, bad: [] }, controls: { total: 1, bad: [] }, viewportMeta: "width=device-width, initial-scale=1" } });
const OK = { viewport_overflow: [0, "<= 0"], horizontal_scroll: [360, "<= 360"], hidden_interactive: [5, "> 1"], overlapping_interactive: [0, "== 0"], contrast: [7.1, ">= 4.5"], touch_target: [40, ">= 24"], focus_order: [0, "== 0"], focus_visible: [1, "== 1"] };
const VPS = [{ name: "phone", width: 360, height: 740 }, { name: "tablet", width: 768, height: 1024 }];

// One persuade page that does not move. min: the config's motion_min; measured: false leaves the motion count unmeasured.
function build(min, { measured = true } = {}) {
  const dir = tempDir("vp-still-"); dirs.push(dir);
  mkdirSync(join(dir, "screenshots"));
  const png = (n) => { const f = `screenshots/${n.replace(/\//g, "_")}.png`; writeFileSync(join(dir, f), `png ${n}`); return f; };
  const config = { class: "STANDARD", base_url: "file:///app/", viewports: VPS, criteria: [],
    screens: [{ id: "S1", path: "index.html", states: [{ name: "default", path: "index.html", ready: "main" }] }],
    design: { visitor_mode: "persuade", screens: ["index.html"], ...(min ? { motion_min: min } : {}) } };
  const cells = VPS.map((v) => ({ screen: "S1", state: "default", viewport: v.name, screenshot: png(`S1-${v.name}`), rendered: true, not_measured: [],
    items: CORE.filter((c) => c !== "state_rendered").map((check) => ({ check, selector: check === "horizontal_scroll" ? "html" : "body", value: OK[check][0], threshold: OK[check][1], status: "pass" })) }));
  const pages = [{ path: "index.html", viewports: ["wide", "tablet", "phone390"].map((viewport) => ({ viewport, screenshot: png(`index-${viewport}`), facts: facts(viewport === "phone390" ? 390 : 1440) })) }];
  const m = { load: 3, scroll: 3, ...(min || {}) };
  const motion = { items: [
    ...(measured ? ["load", "scroll"].map((phase) => ({ check: "design_motion_count", phase, screen: "S1", viewport: "wide", selector: "html", value: 0, threshold: `>= ${m[phase]}`, status: 0 >= m[phase] ? "pass" : "fail", note: `${phase}: 0` })) : []),
    ...["design_reduced_motion", "design_no_script_visible"].map((check) => ({ check, screen: "S1", viewport: "wide", selector: "body", value: 0, threshold: "== 0", status: "pass" }))],
  scenes: [], not_measured: measured ? [] : [{ check: "design_motion_count", screen: "S1", viewport: "wide", reason: "the recorder did not start" }] };
  const report = assemble({ tool: { kind: "headless-browser", name: "chromium" }, config, cells, network: { interception: "on", blocked: [] }, design: { pages, motion } }, dir);
  writeFileSync(join(dir, "report.json"), JSON.stringify(report));
  return { dir, report, check: (opt = {}) => validateReport(report, { root: dir, ...opt }) };
}
const motionRows = (r) => r.design.items.filter((i) => i.check === "design_motion_count");
const ZERO = { load: 0, scroll: 0 };

test("AC-2: a replayed stillness requires motion_min 0/0 and a still page passes the motion count", () => {
  const { report, check } = build(ZERO);
  assert.deepEqual(report.design.motion_min, ZERO);
  assert.ok(motionRows(report).every((i) => i.status === "pass" && i.threshold === ">= 0"), JSON.stringify(motionRows(report)));
  const v = check({ motion: "stillness" });
  assert.equal(v.valid, true, v.errors.join("\n"));
  assert.ok(!v.reasons.some((x) => /design_motion_count/.test(x)), v.reasons.join("\n"));
  // a stillness deal measured with the moving thresholds is refused (0/0 is required, not optional)
  assert.match(build(null).check({ motion: "stillness" }).errors.join("\n"), /gives stillness: design.motion_min is \{ load: 0, scroll: 0 \}/);
});

test("AC-2: motion_min below 3/3 without a replayed stillness is refused; every other motion keeps the thresholds", () => {
  const { check } = build(ZERO);
  assert.match(check().errors.join("\n"), /weaker than the documented \{ load: 3, scroll: 3 \}/, "no --ui: no replay");
  assert.match(check({ motion: "ink-fill" }).errors.join("\n"), /the replayed motion is ink-fill/);
  assert.match(check({ motion: null, motionWhy: "the deal does not replay" }).errors.join("\n"), /the deal does not replay/);
  assert.match(build({ load: 1, scroll: 3 }).check().errors.join("\n"), /weaker than the documented/);
  const moving = build(null);
  const v = moving.check({ motion: "ink-fill" });
  assert.equal(v.valid, true, v.errors.join("\n"));
  assert.ok(motionRows(moving.report).every((i) => i.status === "fail" && i.threshold === ">= 3"), "a still page under a moving deal fails the count");
  assert.equal(build({ load: 4, scroll: 5 }).check().valid, true, "a stricter minimum stays allowed");
});

test("AC-2: an unmeasured motion count under a stillness deal is INCONCLUSIVE, never PASS", () => {
  const { report, check } = build(ZERO, { measured: false });
  const v = check({ motion: "stillness" });
  assert.equal(v.valid, true, v.errors.join("\n"));
  assert.equal(v.computed, "INCONCLUSIVE", v.reasons.join("\n"));
  assert.ok(v.reasons.some((x) => /design_motion_count/.test(x)), v.reasons.join("\n"));
  assert.ok(!motionRows(report).some((i) => i.status === "pass"));
});

test("AC-2: validate-visual --ui replays the deal of the UI spec; a forged or moving choice is refused", () => {
  const { dir } = build(ZERO);
  const ui = (d, n) => { const f = join(dir, n); writeFileSync(f, JSON.stringify(d)); return f; };
  const run = (f) => spawnSync(process.execPath, [VALIDATE_VISUAL, join(dir, "report.json"), "--ui", f], { encoding: "utf8" });
  const ok = run(ui(spec(STD, STILL), "still.json"));
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  const mov = run(ui(spec(MOVING, LAYER), "moving.json"));
  assert.equal(mov.status, 1);
  assert.match(mov.stderr, /weaker than the documented .*the replayed chosen motion is /);
  const forged = spec(STD, STILL); forged.creative_direction.deal.standard.motion = "ink-fill";
  const fg = run(ui(forged, "forged.json"));
  assert.equal(fg.status, 1);
  assert.match(fg.stderr, /does not match the deal/);
  const plain = spawnSync(process.execPath, [VALIDATE_VISUAL, join(dir, "report.json")], { encoding: "utf8" });
  assert.equal(plain.status, 1, "without --ui the 0/0 minimum has no replay");
});

// --- A441 review -----------------------------------------------------------------------------------------------
test("A441 review: a persuade spec recorded before A441 that chose stillness with a full motion layer stays valid, but buys no 0/0", async () => {
  assert.equal(errs(spec(STD, LAYER)), "", "the pre-A441 form of a stillness choice");
  assert.deepEqual(deliberateStillness(spec(STD, STILL)), { still: true, motion: "stillness", mode: "persuade" });
  assert.match(deliberateStillness(spec(STD, LAYER)).reason, /pre-A441 form/);
  const { dir } = build(ZERO);
  const f = join(dir, "legacy.json"); writeFileSync(f, JSON.stringify(spec(STD, LAYER)));
  const r = spawnSync(process.execPath, [VALIDATE_VISUAL, join(dir, "report.json"), "--ui", f], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /weaker than the documented .*pre-A441 form/);
});

test("A441 review: a read spec whose deal gives stillness to every option keeps its old motion layer and may use the stillness form", () => {
  const brief = { mode: "read", sector: "restaurant", imagery: ["none"], sections: ["intro", "proof", "cta"] };
  const d = { inputs: brief, seed: 7, ...dealIds(deal(brief, 7, [], lib)) };
  assert.ok(d.dealt.every((x) => x.motion === "stillness"));
  const read = (motion) => {
    const x = spec(d.dealt[0].direction, motion);
    x.visitor_mode = { mode: "read", reason: "the menu a guest reads at the table" };
    delete x.screens[0].first_screen;
    Object.assign(x.creative_direction, { deal: d, alternatives: d.dealt.slice(0, 3).map((y) => ({ name: y.direction, summary: `direction ${y.direction}`, trade_off: "plain" })), chosen: d.dealt[0].direction });
    return x;
  };
  assert.equal(errs(read(LAYER)), "", "recorded before A441");
  assert.equal(errs(read(STILL)), "");
  assert.match(errs(read({ ...STILL, stagger_ms: 70 })), /stagger_ms/);
  assert.match(deliberateStillness(read(STILL)).reason, /not run for a persuade or experience surface/, "a read deal never buys 0/0");
});

test("A441 review: --ui needs a valid UI spec; a bare deal-and-choice file does not buy 0/0", () => {
  const { dir } = build(ZERO);
  const f = join(dir, "bare.json");
  writeFileSync(f, JSON.stringify({ creative_direction: { deal: rec, chosen: STD } }));
  assert.equal(replayedMotion({ creative_direction: { deal: rec, chosen: STD } }).motion, "stillness", "the bare replay alone would say stillness");
  const r = spawnSync(process.execPath, [VALIDATE_VISUAL, join(dir, "report.json"), "--ui", f], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /weaker than the documented .*the UI spec is not valid/);
});

test("A441 review: the stillness deal's mode must be a measured mode; the base report is judged with the same replay", () => {
  const { report, check } = build(ZERO);
  assert.match(check({ motion: "stillness", motionMode: "experience" }).errors.join("\n"), /stillness deal was run for mode experience/);
  assert.equal(check({ motion: "stillness", motionMode: "persuade" }).valid, true);
  const base = { ...structuredClone(report), revision: "a".repeat(40) };
  assert.match(check({ base, baseRoot: report && build(ZERO).dir }).base.why, /weaker than the documented/, "without the replay the 0/0 base is invalid");
  assert.doesNotMatch(check({ base, baseRoot: build(ZERO).dir, motion: "stillness", motionMode: "persuade" }).base.why, /motion_min|weaker/);
});

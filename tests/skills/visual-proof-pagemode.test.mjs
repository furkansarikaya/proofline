// visual-proof page-kind visitor mode (A440, issue 458): a `page_kinds` entry may carry its own `visitor_mode`, copied from the UI spec; the
// design audit judges the pages of that kind in that mode (a menu of a persuade site is not asked for a hero or a motion layer), the motion
// audit counts motion by the page's mode, and the validator checks every item against the page's mode. Without it nothing changes.
// Pure functions and an assembled report; no browser.
import { tempDir } from '../lib/tempdir.mjs';
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { validateReport, CORE } from "../../skills/visual-proof/scripts/validate-visual.mjs";
import { assemble, checkConfig } from "../../skills/visual-proof/scripts/measure.mjs";
import { DESIGN_NA_NOTES, checkPageKinds, designPageMode, pageContentKeys } from "../../skills/visual-proof/scripts/design-audit.mjs";

const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const facts = (vw) => ({ headings: [{ selector: "h1", lines: 1 }], headingSizes: [32, 16], largestHeading: "h1", bodySize: 16, paragraphs: [{ selector: "p", lines: 3, chars: 60 }], vh: 900, vw, lang: "en",
  fonts: { families: [{ family: "D", kind: "web", count: 1 }], heading: { kind: "web", family: "D" }, body: { kind: "web", family: "D" } }, edge: { left: 48, right: 48 }, edgeText: { selector: "h1", distance: 48, side: "left" },
  blocks: [{ top: 0, bottom: 500, selector: "header" }, { top: 560, bottom: 1100, selector: "section" }], sections: [{ selector: "section", height: 540, titled: true }], hero: { h1: true, action: false, visual: false, visualKind: "none" },
  media: { count: 0, selectors: [] }, surfaces: [{ selector: "::selection", surface: "selection", problems: 0, note: "themed" }], textBlocks: [], markupBlocks: [],
  ux: { images: { total: 0, bad: [] }, fields: { total: 0, bad: [] }, controls: { total: 1, bad: [] }, viewportMeta: "width=device-width, initial-scale=1" } });
const OK = { viewport_overflow: [0, "<= 0"], horizontal_scroll: [360, "<= 360"], hidden_interactive: [5, "> 1"], overlapping_interactive: [0, "== 0"], contrast: [7.1, ">= 4.5"], touch_target: [40, ">= 24"], focus_order: [0, "== 0"], focus_visible: [1, "== 1"] };
const VPS = [{ name: "phone", width: 360, height: 740 }, { name: "tablet", width: 768, height: 1024 }, { name: "desktop", width: 1280, height: 800 }];
const MENU = [{ kind: "menu", paths: ["menu/*.html"], visitor_mode: "operate", reason: "the menu a guest scans at the table to choose and order" }];
const PAGES = [["S1", "index.html"], ["S2", "menu/index.html"]];

// A persuade site (the landing page) with a menu page; neither page has a hero visual or motion. kinds: the config's page_kinds.
function build(kinds) {
  const dir = tempDir("vp-pagemode-"); dirs.push(dir);
  mkdirSync(join(dir, "screenshots"));
  const png = (n) => { const f = `screenshots/${n.replace(/\//g, "_")}.png`; writeFileSync(join(dir, f), `png ${n}`); return f; };
  const config = { class: "STANDARD", base_url: "file:///app/", viewports: VPS, criteria: [], ...(kinds ? { page_kinds: kinds } : {}),
    screens: PAGES.map(([id, path]) => ({ id, path, states: [{ name: "default", path, ready: "main" }] })), design: { visitor_mode: "persuade", screens: PAGES.map(([, p]) => p) } };
  const cells = PAGES.flatMap(([id]) => VPS.map((v) => ({ screen: id, state: "default", viewport: v.name, screenshot: png(`${id}-${v.name}`), rendered: true, not_measured: [],
    items: CORE.filter((c) => c !== "state_rendered").map((check) => ({ check, selector: check === "horizontal_scroll" ? "html" : "body", value: OK[check][0], threshold: OK[check][1], status: "pass" })) })));
  const pages = PAGES.map(([, path]) => ({ path, viewports: ["wide", "tablet", "phone390"].map((viewport) => ({ viewport, screenshot: png(`${path}-${viewport}`), facts: facts(viewport === "phone390" ? 390 : 1440) })) }));
  // what motion-audit returns: a page outside the motion modes gets the fixed not_applicable count, the others a measured one
  const motion = { items: PAGES.flatMap(([id, path]) => [
    ...(designPageMode(config, path) === "persuade"
      ? ["load", "scroll"].map((phase) => ({ check: "design_motion_count", phase, screen: id, viewport: "wide", selector: "html", value: 0, threshold: ">= 3", status: "fail", note: `${phase}: 0` }))
      : [{ check: "design_motion_count", screen: id, viewport: "wide", selector: "html", value: "not applicable", threshold: ">= 3", status: "not_applicable", note: "design_motion_count applies to persuade and experience surfaces only" }]),
    ...["design_reduced_motion", "design_no_script_visible"].map((check) => ({ check, screen: id, viewport: "wide", selector: "body", value: 0, threshold: "== 0", status: "pass" }))]), scenes: [], not_measured: [] };
  const report = assemble({ tool: { kind: "headless-browser", name: "chromium" }, config, cells, network: { interception: "on", blocked: [] }, design: { pages, motion } }, dir);
  return { config, report, check: (r = report) => validateReport(r, { root: dir }) };
}
const items = (report, screen, check) => report.design.items.filter((i) => i.screen === screen && i.check === check);

test("a page kind with its own visitor_mode is judged in that mode; the other pages keep the config's mode", () => {
  const { report, check } = build(MENU);
  for (const c of ["design_empty_hero", "design_body_measure"]) {
    const m = items(report, "S2", c);
    assert.equal(m.length, 3, c);
    assert.ok(m.every((i) => i.status === "not_applicable" && i.note === DESIGN_NA_NOTES[c]), `${c}: ${JSON.stringify(m)}`);
  }
  assert.deepEqual(items(report, "S2", "design_motion_count").map((i) => [i.status, i.note]), [["not_applicable", DESIGN_NA_NOTES.design_motion_count]]);
  assert.ok(items(report, "S2", "design_type_scale").every((i) => i.threshold === ">= 2"), "operate type scale");
  assert.ok(items(report, "S1", "design_empty_hero").every((i) => i.status === "fail"), "the landing page is still persuade");
  assert.ok(items(report, "S1", "design_motion_count").every((i) => i.status === "fail"));
  assert.deepEqual(report.design.pages.map((p) => p.mode), [undefined, "operate"]);
  assert.equal(report.design.mode, "persuade");
  const v = check();
  assert.equal(v.valid, true, v.errors.join("\n"));
  assert.ok(!v.reasons.some((r) => /S2.*design_(empty_hero|motion_count)|design_(empty_hero|motion_count).*S2/.test(r)), v.reasons.join("\n"));
});

test("without visitor_mode on the kind, or with the config's own mode, the report is exactly as before", () => {
  const plain = build(undefined).report.design;
  assert.ok(items({ design: plain }, "S2", "design_empty_hero").every((i) => i.status === "fail"), "the control: one persuade mode for every page");
  const { visitor_mode, ...noMode } = MENU[0];
  assert.deepEqual(build([noMode]).report.design, plain);
  assert.deepEqual(build([{ ...MENU[0], visitor_mode: "persuade" }]).report.design, plain);
});

test("the validator judges each page by the mode its kind declares in the report", () => {
  const { report, check } = build(MENU);
  const err = (mut) => { const r = structuredClone(report); mut(r); return check(r).errors.join("\n"); };
  assert.match(err((r) => { delete r.page_kinds[0].visitor_mode; }), /does not require it|does not apply/, "the menu's not_applicable rows need the declared mode");
  assert.match(err((r) => { r.page_kinds[0].visitor_mode = "persuade"; }), /does not require it|weaker/);
  assert.match(err((r) => { r.design.pages[1].mode = "read"; }), /mode read is not the mode operate/);
  assert.match(err((r) => { r.design.pages[0].mode = "operate"; }), /mode operate is not the mode persuade/);
  // a persuade page can not borrow the operate threshold
  assert.match(err((r) => { const t = items(r, "S1", "design_type_scale")[0]; t.threshold = ">= 2"; }), /weaker/);
});

test("page_kinds visitor_mode is checked in the config; the content key of a page follows its mode", () => {
  assert.deepEqual(checkPageKinds(MENU), []);
  assert.match(checkPageKinds([{ ...MENU[0], visitor_mode: "landing" }]).join("\n"), /visitor_mode must be one of/);
  const { config, report } = build(MENU);
  assert.deepEqual(checkConfig(config), []);
  assert.equal(designPageMode(config, "menu/index.html"), "operate");
  assert.equal(designPageMode(config, "index.html"), "persuade");
  const keys = pageContentKeys(report.design);
  assert.match(keys.S2, /^operate\|/);
  assert.match(keys.S1, /^persuade\|/);
});

test("a kind that lowers a persuade or experience group cannot cover every page, in the config and in the report", () => {
  const all = [{ ...MENU[0], paths: ["**"] }];
  const { config, report, check } = build(MENU);
  assert.match(checkConfig({ ...config, page_kinds: all }).join("\n"), /covers every page/);
  const r = structuredClone(report); r.page_kinds = all;
  assert.match(check(r).errors.join("\n"), /covers every page/);
  assert.deepEqual(checkConfig({ ...config, page_kinds: [{ ...all[0], visitor_mode: "experience" }] }).filter((e) => /covers every page/.test(e)), [], "a kind that does not lower the mode");
});

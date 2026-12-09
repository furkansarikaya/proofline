// visual-proof byte budget (A446, issue 464): the optional `design.budget {font_bytes, image_bytes_first_screen}` (copied from the UI spec's
// craft.budget) is measured on the local build through the browser's Resource Timing: the encoded bytes of the font files and of the images
// the first screen (1440 x 900, no scroll, no cache) loads. A value the browser cannot report (a file: page, a resource without a size, an
// inline font) is not_measured and the result INCONCLUSIVE; a budget the UI spec sets that the report does not measure never passes.
// Pure tests need no browser; the browser test serves a small site from 127.0.0.1 and SKIPS when measure.mjs --detect finds no browser.
import { tempDir } from "../lib/tempdir.mjs";
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateReport, CORE } from "../../skills/visual-proof/scripts/validate-visual.mjs";
import { assemble, detect, checkConfig } from "../../skills/visual-proof/scripts/measure.mjs";
import { budgetItems } from "../../skills/visual-proof/scripts/design-audit.mjs";

const dirs = [];
const mktmp = () => { const d = tempDir("vp-budget-"); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const HTTP = (entries, over = {}) => ({ protocol: "http:", entries, inline_fonts: 0, ...over });
const font = (n, bytes) => ({ name: `http://127.0.0.1/f/${n}.woff2`, initiatorType: "css", encodedBodySize: bytes, decodedBodySize: bytes });
const img = (n, bytes, initiatorType = "img") => ({ name: `http://127.0.0.1/i/${n}`, initiatorType, encodedBodySize: bytes, decodedBodySize: bytes });
const by = (items, check) => items.find((i) => i.check === check);

test("AC-3: font and first-screen image bytes are summed from Resource Timing and compared with the user's budget", () => {
  const facts = HTTP([font("a", 30000), font("b", 20000), img("hero.jpg", 90000), img("bg.webp", 10000, "css"), img("logo", 500), { name: "http://127.0.0.1/app.js", initiatorType: "script", encodedBodySize: 99999, decodedBodySize: 99999 }]);
  const ok = budgetItems(facts, { font_bytes: 60000, image_bytes_first_screen: 120000 });
  assert.deepEqual([by(ok, "design_font_bytes").value, by(ok, "design_font_bytes").threshold, by(ok, "design_font_bytes").status], [50000, "<= 60000", "pass"]);
  assert.deepEqual([by(ok, "design_image_bytes_first_screen").value, by(ok, "design_image_bytes_first_screen").status], [100500, "pass"]);
  const over = budgetItems(facts, { font_bytes: 40000 });
  assert.equal(over.length, 1, "only the budgets that are set are measured");
  assert.equal(by(over, "design_font_bytes").status, "fail");
  assert.match(by(over, "design_font_bytes").note, /10000 bytes over the budget of 40000/);
  assert.deepEqual(budgetItems(HTTP([]), { font_bytes: 1 }).map((i) => [i.value, i.status]), [[0, "pass"]], "no web font: 0 bytes");
});

test("AC-3: a value the browser cannot report is not_measured, never 0", () => {
  const b = { font_bytes: 60000, image_bytes_first_screen: 120000 };
  for (const [facts, re] of [
    [{ ...HTTP([font("a", 100)]), protocol: "file:" }, /file: page/],
    [HTTP([font("a", 0), img("x.png", 0)]), /no size for 1 resource/],
    [HTTP([font("a", 100)], { inline_fonts: 2 }), /inline data: font/],
    [null, /no Resource Timing facts/],
  ]) {
    const items = budgetItems(facts, b);
    const f = by(items, "design_font_bytes");
    assert.equal(f.status, "not_measured");
    assert.match(f.reason, re);
    assert.equal(f.value, undefined);
  }
  assert.equal(by(budgetItems(HTTP([font("a", 100)], { inline_fonts: 2 }), b), "design_image_bytes_first_screen").status, "pass", "inline fonts leave the image count measurable");
  // review: a resource whose encoded size is 0 is unmeasurable even with a decoded size; a full buffer, a page that is not http(s) and a blocked request too
  for (const [facts, re] of [
    [HTTP([font("a", 0)].map((e) => ({ ...e, decodedBodySize: 80000 }))), /no size for 1 resource/],
    [HTTP([font("a", 100)], { buffer_full: true }), /buffer filled up/],
    [{ ...HTTP([font("a", 100)]), protocol: "about:" }, /about: page/],
    [HTTP([font("a", 100)], { blocked: [{ url: "http://cdn.example/x.woff2", type: "Font" }] }), /blocked 1 font request/],
  ]) assert.match(by(budgetItems(facts, b), "design_font_bytes").reason ?? "measured", re);
  assert.equal(by(budgetItems(HTTP([img("h.png", 10)], { blocked: [{ url: "http://cdn.example/x.woff2", type: "Font" }] }), b), "design_image_bytes_first_screen").status, "pass", "a blocked font leaves the image count measurable");
});

test("AC-3: config design.budget is optional and checked", () => {
  const cfg = (budget) => ({ class: "STANDARD", base_url: "http://127.0.0.1:1/", viewports: [{ name: "phone", width: 360, height: 740 }, { name: "tablet", width: 768, height: 1024 }, { name: "desktop", width: 1280, height: 800 }],
    screens: [{ id: "home", path: "index.html", states: [{ name: "default", ready: "main" }] }], design: { visitor_mode: "operate", ...(budget === undefined ? {} : { budget }) } });
  const msg = (b) => checkConfig(cfg(b)).filter((e) => /budget/.test(e)).join(";");
  assert.equal(msg(undefined), "");
  assert.equal(msg({ font_bytes: 120000 }), "");
  for (const bad of [{}, { font_bytes: 0 }, { font_bytes: "1mb" }, { font: 1 }]) assert.match(msg(bad), /design\.budget/);
});

// ---- reports -------------------------------------------------------------------------------------------------
const OK = { viewport_overflow: [0, "<= 0"], horizontal_scroll: [360, "<= 360"], hidden_interactive: [5, "> 1"], overlapping_interactive: [0, "== 0"],
  contrast: [7.1, ">= 4.5"], touch_target: [40, ">= 24"], focus_order: [0, "== 0"], focus_visible: [1, "== 1"] };
const VPS = [{ name: "phone", width: 360, height: 740 }, { name: "tablet", width: 768, height: 1024 }, { name: "desktop", width: 1280, height: 800 }];
const facts = {
  headings: [{ selector: "h1", lines: 1 }, { selector: "h2", lines: 2 }], headingSizes: [64, 40], largestHeading: "h1", bodySize: 16,
  paragraphs: [{ selector: "p", lines: 3, chars: 180 }], vh: 900, vw: 1440, lang: "en",
  fonts: { families: [{ family: "Display", kind: "web", count: 4 }], heading: { kind: "web", family: "Display" }, body: { kind: "web", family: "Display" } },
  edge: { left: 48, right: 48 }, edgeText: { selector: "h1", distance: 48, side: "left" },
  blocks: [{ top: 0, bottom: 500, selector: "header" }, { top: 560, bottom: 1100, selector: "section" }],
  sections: [{ selector: "section", height: 540, titled: true }], hero: { h1: true, action: true, visual: true, visualKind: "svg" },
  surfaces: [{ selector: "::selection", surface: "selection", problems: 0, note: "themed" }], textBlocks: [], markupBlocks: [],
  ux: { images: { total: 1, bad: [] }, fields: { total: 0, bad: [] }, controls: { total: 1, bad: [] }, viewportMeta: "width=device-width, initial-scale=1" } };
function build(budget, rawBudget) {
  const dir = mktmp();
  mkdirSync(join(dir, "screenshots"));
  const png = (n) => { writeFileSync(join(dir, `screenshots/${n}.png`), `png ${n}`); return `screenshots/${n}.png`; };
  const config = { class: "STANDARD", base_url: "http://127.0.0.1:1/", viewports: VPS, screens: [{ id: "home", path: "index.html", states: [{ name: "default", path: "index.html", ready: "main" }] }], criteria: [],
    design: { visitor_mode: "operate", screens: ["index.html"], ...(budget ? { budget } : {}) } };
  const cells = VPS.map((v) => ({ screen: "home", state: "default", viewport: v.name, screenshot: png(v.name), rendered: true, not_measured: [],
    items: CORE.filter((c) => c !== "state_rendered").map((check) => ({ check, selector: check === "horizontal_scroll" ? "html" : "body", value: OK[check][0], threshold: OK[check][1], status: "pass" })) }));
  const design = { pages: [{ path: "index.html", ...(rawBudget !== undefined ? { budget: rawBudget } : {}), viewports: ["wide", "tablet", "phone390"].map((viewport) => ({ viewport, screenshot: png(`d-${viewport}`), facts: { ...facts, vw: viewport === "phone390" ? 390 : 1440 } })) }],
    motion: { items: ["design_reduced_motion", "design_no_script_visible"].map((check) => ({ check, screen: "home", viewport: "wide", selector: "body", value: 0, threshold: "== 0", status: "pass" })), scenes: [], not_measured: [] } };
  const report = assemble({ tool: { kind: "headless-browser", name: "chromium" }, config, cells, network: { interception: "on", blocked: [] }, design }, dir);
  return { report, check: (r = report, opt = {}) => validateReport(r, { root: dir, ...opt }) };
}

test("AC-3: a measured budget passes or fails the report; an unmeasured one is INCONCLUSIVE, never PASS", () => {
  const B = { font_bytes: 60000, image_bytes_first_screen: 120000 };
  const within = build(B, HTTP([font("a", 50000), img("h.jpg", 100000)]));
  assert.deepEqual(within.report.design.budget, B);
  let v = within.check();
  assert.equal(v.valid, true, v.errors.join("\n"));
  assert.equal(v.computed, "PASS");
  const over = build(B, HTTP([font("a", 70000), img("h.jpg", 100000)]));
  v = over.check();
  assert.equal(v.valid, true, v.errors.join("\n"));
  assert.equal(v.computed, "FAIL");
  for (const raw of [{ ...HTTP([font("a", 50000)]), protocol: "file:" }, undefined]) {
    const nm = build(B, raw);
    v = nm.check();
    assert.equal(v.valid, true, v.errors.join("\n"));
    assert.equal(v.computed, "INCONCLUSIVE");
    assert.ok(v.reasons.some((r) => /design_font_bytes/.test(r)), v.reasons.join("; "));
  }
  // a weaker threshold, a forged value and a missing budget item are refused
  const weak = structuredClone(within.report);
  weak.design.items.find((i) => i.check === "design_font_bytes").threshold = "<= 90000";
  assert.match(within.check(weak).errors.join("\n"), /weaker/);
  const forged = structuredClone(within.report);
  Object.assign(forged.design.items.find((i) => i.check === "design_font_bytes"), { value: 90000 });
  assert.match(within.check(forged).errors.join("\n"), /contradicts value 90000/);
  const nothing = structuredClone(within.report);
  Object.assign(nothing.design.items.find((i) => i.check === "design_font_bytes"), { status: "not_measured", reason: "no visible text", value: undefined });
  nothing.result = "INCONCLUSIVE";
  v = within.check(nothing);
  assert.deepEqual([v.valid, v.computed], [true, "INCONCLUSIVE"], "an unmeasured budget item never takes a nothing-to-measure reason");
  const dropped = structuredClone(within.report);
  dropped.design.items = dropped.design.items.filter((i) => i.check !== "design_image_bytes_first_screen");
  assert.match(within.check(dropped).errors.join("\n"), /design_image_bytes_first_screen is neither measured nor listed as not_measured/);
});

test("AC-3: a budget the UI spec sets (--ui craft.budget) that the report does not measure never passes", () => {
  const none = build(undefined);
  let v = none.check({ ...none.report, result: "INCONCLUSIVE" }, { budget: { font_bytes: 60000 } });
  assert.equal(v.valid, true, v.errors.join("\n"));
  assert.equal(v.computed, "INCONCLUSIVE");
  assert.ok(v.reasons.some((r) => /craft\.budget\.font_bytes/.test(r)), v.reasons.join("; "));
  const looser = build({ font_bytes: 90000 }, HTTP([font("a", 50000)]));
  v = looser.check({ ...looser.report, result: "INCONCLUSIVE" }, { budget: { font_bytes: 60000 } });
  assert.deepEqual([v.valid, v.computed], [true, "INCONCLUSIVE"], "a looser budget than the spec's is not the spec's budget");
  const same = build({ font_bytes: 60000 }, HTTP([font("a", 50000)]));
  assert.equal(same.check(undefined, { budget: { font_bytes: 60000 } }).computed, "PASS");
  assert.equal(none.check().computed, "PASS", "without a budget nothing changes");
});

// ---- the browser test ----------------------------------------------------------------------------------------
const MEASURE = fileURLToPath(new URL("../../skills/visual-proof/scripts/measure.mjs", import.meta.url));
const BROWSER = detect({ repo: tmpdir() }).kind === "headless-browser";
const skip = !BROWSER && "no browser installed (measure.mjs --detect)";
const TINY = 300; // more than the 250 entries of the default Resource Timing buffer
const FONT = Buffer.alloc(3000, 7), HERO = Buffer.alloc(5000, 9), BELOW = Buffer.alloc(7000, 3);
const PNG1 = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");
const PAGE = `<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width"><title>b</title>
<style>@font-face{font-family:F;src:url(/f.woff2) format("woff2")}body{font-family:F,serif;margin:0}main{padding:24px}.below{margin-top:3000px}</style></head>
<body><main id=m><h1>Budget</h1><p>first screen</p><img src="/hero.png" width=10 height=10 alt="hero"><img class=below loading=lazy src="/below.png" width=10 height=10 alt="below">
${Array.from({ length: TINY }, (_, i) => `<img src="/t/${i}.png" width=1 height=1 alt="">`).join("")}</main></body></html>`;
// a font from another origin: the network guard blocks it, so its bytes cannot be counted
const BLOCKED = () => `<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width"><title>b</title>
<style>@font-face{font-family:G;src:url(${OTHER}f.woff2) format("woff2")}body{font-family:G,serif}</style></head><body><main id=m><h1>Blocked</h1><p>text</p></main></body></html>`;
let server, BASE, OTHER;
before(async () => {
  server = http.createServer((q, r) => {
    const p = new URL(q.url, "http://x").pathname;
    const body = /^\/t\/\d+\.png$/.test(p) ? [PNG1, "image/png"] : { "/index.html": [PAGE, "text/html"], "/blocked.html": [BLOCKED(), "text/html"], "/f.woff2": [FONT, "font/woff2"], "/hero.png": [Buffer.concat([PNG1, HERO]), "image/png"], "/below.png": [Buffer.concat([PNG1, BELOW]), "image/png"] }[p];
    if (!body) { r.writeHead(404).end(); return; }
    r.writeHead(200, { "content-type": body[1] }).end(body[0]);
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  BASE = `http://127.0.0.1:${server.address().port}/`; OTHER = `http://localhost:${server.address().port}/`;
});
after(() => server?.close());

test("browser: the local build's font and first-screen image bytes are measured; a lazy image below the fold is not counted", { skip, timeout: 120000 }, async () => {
  const out = mktmp();
  const IMG = PNG1.length * (TINY + 1) + HERO.length;
  const cfg = { class: "STANDARD", base_url: BASE, viewports: VPS, screens: [{ id: "home", path: "index.html", states: [{ name: "default", ready: "#m" }] }, { id: "blocked", path: "blocked.html", states: [{ name: "default", ready: "#m" }] }],
    design: { visitor_mode: "operate", screens: ["index.html", "blocked.html"], budget: { font_bytes: FONT.length, image_bytes_first_screen: IMG + 10 } } };
  writeFileSync(join(out, "visual.json"), JSON.stringify(cfg));
  const args = [MEASURE, "--config", join(out, "visual.json"), "--out", out, "--repo", out, ...(process.env.CI ? ["--no-sandbox"] : []), "--accept-time-scale"];
  const r = await new Promise((ok) => { const c = spawn(process.execPath, args, { env: { ...process.env, PROOFLINE_MOTION_TIME_SCALE: "0.25" } }); let se = ""; c.stderr.on("data", (d) => { se += d; }); c.on("close", (code) => ok({ code, se })); });
  assert.equal(r.code, 0, r.se);
  const report = JSON.parse(readFileSync(join(out, "report.json"), "utf8"));
  const at = (check, screen) => report.design.items.find((i) => i.check === check && i.screen === screen);
  const f = at("design_font_bytes", "home"), im = at("design_image_bytes_first_screen", "home");
  assert.deepEqual([f.status, f.value], ["pass", FONT.length], JSON.stringify(f));
  assert.deepEqual([im.status, im.value], ["pass", IMG], `${TINY} tiny images past the default buffer are all counted: ${JSON.stringify({ ...im, resources: undefined })}`);
  const bf = at("design_font_bytes", "blocked");
  assert.deepEqual([bf.status, /network guard blocked 1 font request/.test(bf.reason)], ["not_measured", true], JSON.stringify(bf));
  assert.ok(!report.design.items.some((i) => i.check in { design_font_bytes: 1, design_image_bytes_first_screen: 1 } && i.status === "fail"), "no budget item fails"); // other design checks of this bare page may fail
});

// Script coverage as a brief input (A446, issue 464). adapt/scripts.json maps each font family of the library to the scripts (font subsets)
// it supports, derived offline from google-fonts.csv (a pinned copy of source 2); the brief's `scripts` filters the type systems of the deal
// (a system whose known subsets lack a script is never dealt, one with unknown coverage only after every covering one, flagged); a brief
// naming a right-to-left script is asked the RTL, licence, fallback and loading questions (`rtl` answers) before anything is dealt; the
// validator replays it. A brief without `scripts` is dealt exactly as before. craft.budget {font_bytes, image_bytes_first_screen} is
// validated here and measured by visual-proof. Pure functions; no browser, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { deal, dealIds, loadLibrary, applyOverrides, checkBrief } from "../../skills/ui-design/scripts/deal.mjs";
import { validate } from "../../skills/ui-design/scripts/validate-ui.mjs";
import { buildScriptMap, parseCsv } from "../../skills/ui-design/library/adapt/build-script-map.mjs";

const skill = join(dirname(fileURLToPath(import.meta.url)), "../../skills/ui-design");
const lib = loadLibrary();
const ROLES = ["display", "text", "mono", "accent"];
const BRIEF = { mode: "persuade", sector: "restaurant", imagery: ["none"], sections: ["intro", "proof", "cta"] };
const RTL = { layout: "dir=rtl on html for ar pages; logical properties; arrows mirrored", licence: "the Arabic face's OFL file is read from its package and written to the ledger", fallback: "a system Arabic face in the stack after the web font", loading: "the Arabic subset is loaded only on ar pages (unicode-range)" };
const fam = (f) => lib.scripts.families[f];
const facesOf = (id) => { const t = lib.type.find((x) => x.id === id); return ROLES.filter((r) => t[r]).map((r) => t[r].family); };
const coverage = (id, wanted) => {
  const f = facesOf(id).map(fam);
  if (f.some((s) => s && wanted.some((w) => !s.includes(w)))) return "missing";
  return f.some((s) => s === null) ? "unknown" : "covered";
};
const types = (r) => [...r.dealt, r.standard].map((e) => e.type);

test("AC-1: scripts.json is derived from the pinned csv offline (--check) and covers every library family", () => {
  const r = spawnSync(process.execPath, [join(skill, "library/adapt/build-script-map.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const rd = (f) => readFileSync(join(skill, "library", f), "utf8");
  assert.deepEqual(buildScriptMap(rd("google-fonts.csv"), JSON.parse(rd("type.json")), JSON.parse(rd("app.json"))), JSON.parse(rd("adapt/scripts.json")));
  for (const t of lib.type) for (const r of ROLES) if (t[r]) assert.ok(Object.hasOwn(lib.scripts.families, t[r].family), `${t[r].family} is mapped`);
  assert.deepEqual(fam("EB Garamond").includes("cyrillic") && fam("EB Garamond").includes("greek"), true);
  assert.equal(fam("Switzer"), null, "a family outside the csv has unknown coverage");
  assert.ok(lib.scripts.rtl.includes("arabic") && lib.scripts.rtl.includes("hebrew") && !lib.scripts.rtl.includes("latin"));
  assert.deepEqual(parseCsv('a,b\n"x, y","1 | 2"\n'), [["a", "b"], ["x, y", "1 | 2"]]);
});

test("AC-1: a brief without scripts is dealt exactly as before (the map is never read)", () => {
  const blind = { ...lib, scripts: undefined };
  for (const b of [BRIEF, { mode: "read", sector: "culture", imagery: ["project-photos"], sections: ["intro", "story"] }, { mode: "operate", sector: "saas", imagery: ["real-ui"], sections: ["dashboard"] }]) {
    for (const seed of [1, 42]) assert.deepEqual(deal(b, seed, [], lib), deal(b, seed, [], blind));
  }
  assert.ok(!JSON.stringify(deal(BRIEF, 1, [], lib)).includes("scripts"), "no scripts field appears in an old deal");
});

test("AC-1: the brief field scripts is checked against the csv vocabulary", () => {
  assert.deepEqual(checkBrief({ ...BRIEF, scripts: ["latin-ext", "cyrillic"] }), []);
  for (const bad of [[], "cyrillic", ["cyrilic"], ["latin", "latin"]]) assert.match(checkBrief({ ...BRIEF, scripts: bad }).join(";"), /scripts/);
  assert.match(checkBrief({ ...BRIEF, scripts: ["cyrillic"], rtl: RTL }).join(";"), /rtl.*right-to-left/);
});

test("AC-1: scripts filter the type systems: a system lacking a script is never dealt; unknown coverage comes last and is flagged", () => {
  let unknownSeen = false;
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const r = deal({ ...BRIEF, scripts: ["cyrillic"] }, seed, [], lib);
    assert.equal(r.status, "ok");
    for (const t of types(r)) {
      if (!t.id) continue;
      const c = coverage(t.id, ["cyrillic"]);
      assert.notEqual(c, "missing", `${t.id} lacks cyrillic but was dealt`);
      assert.equal(t.scripts.coverage, c);
      if (c === "unknown") {
        unknownSeen = true;
        assert.match(t.scripts_flag, /^scripts-unknown:/);
        const cls = lib.type.find((x) => x.id === t.id).class;
        assert.ok(!lib.type.some((x) => x.class === cls && coverage(x.id, ["cyrillic"]) === "covered" && lib.fonts.systems[x.id].verdict !== "unverifiable"), `${t.id} dealt while a covering ${cls} system exists`);
      } else assert.equal(t.scripts_flag, undefined);
    }
  }
  // the replay of the record is deterministic and the validator accepts it only as dealt
  const a = deal({ ...BRIEF, scripts: ["cyrillic"] }, 3, [], lib), b = deal({ ...BRIEF, scripts: ["cyrillic"] }, 3, [], lib);
  assert.deepEqual(dealIds(a), dealIds(b));
});

test("AC-2: a right-to-left script asks the RTL, licence, fallback and loading questions before dealing; the answers deal it", () => {
  const q = deal({ ...BRIEF, scripts: ["latin", "arabic"] }, 1, [], lib);
  assert.equal(q.status, "needs-input");
  assert.deepEqual(q.questions.map((x) => x.id), ["layout", "licence", "fallback", "loading"]);
  assert.match(q.reason, /arabic/);
  assert.match(checkBrief({ ...BRIEF, scripts: ["arabic"], rtl: { ...RTL, loading: "" } }).join(";"), /rtl\.loading/);
  const r = deal({ ...BRIEF, scripts: ["latin", "arabic"], rtl: RTL }, 1, [], lib);
  assert.equal(r.status, "ok");
  for (const t of types(r)) {
    if (!t.id) { assert.match(t.unavailable, /arabic/); continue; }
    assert.equal(coverage(t.id, ["arabic"]), "unknown", `${t.id}: no library google family covers arabic, only unknown coverage can be dealt`);
    assert.match(t.scripts_flag, /scripts-unknown/);
  }
});

const st = (c) => ({ copy: c, behavior: `shows ${c}` });
function spec(inputs, seed = 5) {
  const r = deal(inputs, seed, [], lib);
  const ids = dealIds(r);
  const names = [...ids.dealt.map((x) => x.direction), `standard-${ids.standard.direction}`];
  return {
    schema_version: 1, mode: "task", ui_languages: ["ru"],
    design_system: { file: "docs/DESIGN.md", exists: false },
    visitor_mode: { mode: "persuade", reason: "a restaurant landing page" },
    reused: [], new: [],
    screens: [{ id: "S1", name: "Landing", states: { empty: st("No dishes"), loading: st("Loading"), error: st("Could not load"), success: st("Booked"), partial: st("Some dishes"), "permission-denied": { not_applicable: "public" } },
      keyboard: ["Tab order"], screen_reader: ["landmarks"], responsive: ["one column"], first_screen: { headline: "Dinner every day", subline: "A small kitchen.", primary_actions: ["Book"] } }],
    flows: [{ id: "F1", name: "Book", steps: ["open"], screens: ["S1"] }],
    argument: [{ screen: "S1", section: "intro", claim: "fresh", proof: { kind: "code", path: "src/menu.js" } }],
    creative_direction: {
      basis: "new", visual_character: "warm", typography: "serif", layout: "panel", hierarchy: "name", rationale: "a menu is known",
      avoided: ["cream serif: a default"],
      topic_inventory: ["menu card", "daily dish", "market receipt", "chalkboard", "table number", "wine list", "kitchen pass", "reservation book"],
      idea: { sentence: "On this page, the market receipt becomes the menu, which Nearby Bistro cannot say.", rival: "Nearby Bistro", rival_swap: "no_longer_true", note: "n" },
      deal: { inputs, seed, ...ids }, alternatives: names.map((n, i) => ({ name: n, summary: "s", trade_off: "t", ...(i === names.length - 1 ? { standard: true } : {}) })), chosen: names[0],
    },
    craft: {
      live_thing: { description: "slots", phone_ok: true, no_script_fallback: "listed", does_not_block_reading: true },
      visual_plan: { real: ["none"], images: [], ledger: "docs/design/IMAGES.md" },
      motion: { thesis: "t", signature: "s", stagger_ms: 70, feedback_all_controls: true, moving_visual: "m", reduced_motion: "r" },
      fonts: [{ family: "EB Garamond", file: "src/t.woff2", license: "OFL", license_ref: "library:EB Garamond" }],
    },
  };
}

test("AC-1/AC-2: the validator replays a scripts deal; a deal with an RTL script and no answers is refused with the questions", () => {
  const ok = spec({ ...BRIEF, scripts: ["cyrillic"] });
  assert.deepEqual(validate(ok), []);
  const forged = structuredClone(ok);
  const other = deal(BRIEF, 5, [], lib); // the same seed without scripts
  forged.creative_direction.deal.dealt = dealIds(other).dealt;
  forged.creative_direction.deal.standard = dealIds(other).standard;
  assert.notDeepEqual(dealIds(other), { dealt: ok.creative_direction.deal.dealt, standard: ok.creative_direction.deal.standard }, "the fixture's scripts change the deal");
  assert.match(validate(forged).join("\n"), /does not match the deal/);
  const rtl = spec({ ...BRIEF, scripts: ["hebrew"], rtl: RTL });
  assert.deepEqual(validate(rtl), []);
  const asked = structuredClone(rtl);
  delete asked.creative_direction.deal.inputs.rtl;
  assert.match(validate(asked).join("\n"), /right-to-left.*hebrew/);
});

test("AC-1: an override of the type to a system that lacks a brief script is refused", () => {
  const inputs = { ...BRIEF, scripts: ["cyrillic"] };
  const ids = dealIds(deal(inputs, 5, [], lib)).dealt[0];
  const lacking = lib.type.find((t) => coverage(t.id, ["cyrillic"]) === "missing" && lib.fonts.systems[t.id].verdict === "directory-verified");
  const r = applyOverrides(inputs, ids, [{ part: "type", value: lacking.id, reason: "the user wants this face", user_approval: "questions/001.answer.md" }], lib);
  assert.match(r.errors.map((e) => e.message).join(";"), /does not cover cyrillic/);
  const fine = applyOverrides(BRIEF, dealIds(deal(BRIEF, 5, [], lib)).dealt[0], [{ part: "type", value: lacking.id, reason: "the user wants this face", user_approval: "questions/001.answer.md" }], lib);
  assert.ok(!fine.errors.some((e) => /cover/.test(e.message)), "without scripts the override is checked as before");
});

test("AC-1 review: an override to a system of unknown coverage names the scripts reason; the licence rule compares only systems that cover as well", () => {
  const over = (inputs, value) => { const ids = dealIds(deal(inputs, 5, [], lib)).dealt[0]; return applyOverrides(inputs, ids, [{ part: "type", value, reason: "the user wants this face", user_approval: "questions/001.answer.md" }], lib).errors.map((e) => e.message).join(";"); };
  const unknownSys = (wanted, coveringExists) => lib.type.find((t) => coverage(t.id, wanted) === "unknown" && lib.fonts.systems[t.id].verdict === "needs-package-licence"
    && lib.type.some((x) => x.class === t.class && lib.fonts.systems[x.id].verdict === "directory-verified") && coveringExists === lib.type.some((x) => x.class === t.class && coverage(x.id, wanted) === "covered"));
  const a = unknownSys(["cyrillic"], true);
  assert.ok(a, "fixture: an unknown-coverage system whose voice has a covering one");
  assert.match(over({ ...BRIEF, scripts: ["cyrillic"] }, a.id), /scripts coverage unknown/);
  const b = unknownSys(["arabic"], false);
  assert.ok(b, "fixture: an unknown-coverage system whose voice has only directory-verified systems lacking the script");
  assert.equal(over({ ...BRIEF, scripts: ["arabic"], rtl: RTL }, b.id), "", "the deal would take it, so the override may: no licence-tier refusal");
  assert.match(over(BRIEF, b.id), /needs a package licence/, "without scripts the licence rule is as before");
});

test("AC-3: craft.budget is optional; when present it is {font_bytes?, image_bytes_first_screen?} of positive whole bytes", () => {
  const base = spec(BRIEF);
  const withB = (b) => { const d = structuredClone(base); d.craft.budget = b; return validate(d).join("\n"); };
  assert.equal(withB({ font_bytes: 120000, image_bytes_first_screen: 300000 }), "");
  assert.equal(withB({ font_bytes: 90000 }), "");
  for (const bad of [{}, { font_bytes: 0 }, { font_bytes: 1.5 }, { image_bytes_first_screen: "300kb" }, { font_bytes: 1, score: 3 }, [1]]) assert.match(withB(bad), /craft\.budget/);
});

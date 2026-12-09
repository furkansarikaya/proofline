#!/usr/bin/env node
// Builds adapt/scripts.json (A446, issue 464): the scripts (font subsets) each font family of type.json and app.json supports, read from
// the Subsets column of ../google-fonts.csv (a byte-identical copy of source 2 at its pinned commit, see THIRD_PARTY_NOTICES.md).
// Deterministic, no network, no clock. deal.mjs reads the result at run time to filter type systems by the brief's `scripts`.
//   families[name] = [subsets]   the family's row in the csv lists these subsets
//   families[name] = null        no row (a source the csv does not cover, such as a foundry's own catalogue) or an empty Subsets cell:
//                                coverage unknown; the deal takes such a system only after every covering one and flags it
//   vocabulary                   every subset name of the csv (a brief's `scripts` must use these names)
//   rtl                          the vocabulary's right-to-left scripts (a brief naming one is asked the RTL questions)
// Usage: node build-script-map.mjs            write scripts.json next to this script
//        node build-script-map.mjs --check    exit 1 when scripts.json is not what the inputs produce
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, "..");
// Right-to-left scripts by their subset names (Unicode script direction); only the names the csv uses are written.
const RTL = ["adlam", "arabic", "avestan", "chorasmian", "cypriot", "elymaic", "hanifi-rohingya", "hatran", "hebrew", "imperial-aramaic",
  "indic-siyaq-numbers", "inscriptional-pahlavi", "inscriptional-parthian", "kharoshthi", "lydian", "mandaic", "manichaean", "mende-kikakui",
  "nabataean", "nko", "old-hungarian", "old-north-arabian", "old-sogdian", "old-south-arabian", "old-turkic", "old-uyghur",
  "ottoman-siyaq-numbers", "palmyrene", "phoenician", "psalter-pahlavi", "samaritan", "sogdian", "syriac", "thaana", "yezidi"];
const ROLES = ["display", "text", "mono", "accent"];

// RFC 4180 rows: quoted fields may hold commas, quotes ("") and line breaks.
export function parseCsv(text) {
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== "");
}

export function buildScriptMap(csvText, types, app) {
  const [head, ...rows] = parseCsv(csvText);
  const fi = head.indexOf("Family"), si = head.indexOf("Subsets");
  if (fi < 0 || si < 0) throw new Error("google-fonts.csv has no Family or Subsets column");
  const subsets = (cell) => [...new Set(String(cell).split("|").map((x) => x.trim()).filter(Boolean))].sort();
  const byName = new Map(rows.map((r) => [String(r[fi]).trim().toLowerCase(), subsets(r[si] ?? "")]));
  const vocabulary = [...new Set([...byName.values()].flat())].sort();
  const names = new Set();
  for (const t of types) for (const role of ROLES) if (t[role]?.family) names.add(t[role].family);
  for (const s of app.styles || []) if (s.tokens?.font?.family) names.add(s.tokens.font.family);
  const families = {};
  for (const n of [...names].sort()) { const hit = byName.get(n.toLowerCase()); families[n] = hit && hit.length ? hit : null; }
  return {
    schemaVersion: 1,
    basis: "derived from the Subsets column of google-fonts.csv for the families of type.json and app.json by build-script-map.mjs; null: no subset data, coverage unknown",
    vocabulary,
    rtl: RTL.filter((x) => vocabulary.includes(x)),
    families,
  };
}

const main = () => {
  const rd = (f) => readFileSync(join(lib, f), "utf8");
  const out = buildScriptMap(rd("google-fonts.csv"), JSON.parse(rd("type.json")), JSON.parse(rd("app.json")));
  const text = `${JSON.stringify(out, null, 2)}\n`;
  const target = join(here, "scripts.json");
  if (process.argv[2] === "--check") {
    let cur = "";
    try { cur = readFileSync(target, "utf8"); } catch { /* missing counts as stale */ }
    if (cur !== text) { console.error("scripts.json is stale: run node build-script-map.mjs"); process.exit(1); }
  } else writeFileSync(target, text);
};
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();

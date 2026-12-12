// Helpers shared by the scripts of this skill (read-only): config, slug resolution, line parsing, output.
// No dependencies. The evidence validator is the byte-identical copy next to it.
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { MARKER, parseMarker } from "./validate-product-claims.mjs";

export const read = (f) => { try { return readFileSync(f, "utf8"); } catch { return null; } };
export const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ""));

// Value of `<block>.<key>` from <root>/.agents/config.yaml (top-level block, one level of keys), or null.
export function configValue(root, block, key) {
  const t = read(join(root, ".agents", "config.yaml"));
  if (t === null) return null;
  let inBlock = false;
  for (const l of t.split(/\r?\n/)) {
    if (/^\S/.test(l)) { inBlock = new RegExp(`^${block}:\\s*(#.*)?$`).test(l); continue; }
    const m = inBlock && new RegExp(`^  ${key}:\\s*(.*?)\\s*$`).exec(l);
    if (m) { const v = m[1].replace(/\s+#.*$/, "").replace(/^"(.*)"$/, "$1"); return v === "" ? null : v; }
  }
  return null;
}
export const productDir = (root) => configValue(root, "product", "dir") || "docs/product";
// product.stale_days: a positive integer, default 90.
export function staleDays(root) {
  const v = configValue(root, "product", "stale_days");
  return v !== null && /^[1-9][0-9]*$/.test(v) ? Number(v) : 90;
}

// `arg` is a path to a directory or file, or a slug resolved under <root>/<product.dir>/.
export function resolveTarget(arg, root) {
  if (existsSync(arg)) return resolve(arg);
  return join(root, productDir(root), arg);
}
export const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
export const slugOf = (arg) => arg.split(/[\\/]/).filter(Boolean).pop();
export const mdFiles = (dir) => { try { return readdirSync(dir).filter((n) => n.endsWith(".md")).sort(); } catch { return []; } };

// Flags with a value, boolean flags, positionals. `bad` names an unknown flag.
export function parseArgs(argv, valued = [], bools = []) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (valued.includes(a)) o[a.slice(2)] = argv[++i];
    else if (bools.includes(a)) o[a.slice(2)] = true;
    else if (a.startsWith("--")) o.bad = a;
    else o._.push(a);
  }
  return o;
}

// `- <ID> text` lines (ID like C-3, OP-2) outside code fences and comments, with the markers each one carries.
export function idLines(text, idPattern = "[A-Z]{1,3}-\\d+") {
  const re = new RegExp(`^- (${idPattern})\\s`);
  const out = [];
  let fence = false;
  stripComments(text).split(/\r?\n/).forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; return; }
    if (fence) return;
    const m = re.exec(raw);
    if (m) out.push({ line: i + 1, id: m[1], text: raw, markers: [...raw.matchAll(MARKER)].map((x) => ({ raw: x[0], ...parseMarker(x[1], x[2]) })) });
  });
  return out;
}

// Every marker of a text outside code fences and comments, with its line: [{ line, kind, ...parsed }].
export function parseMarkers(text) {
  const out = [];
  let fence = false;
  stripComments(text).split(/\r?\n/).forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; return; }
    if (fence) return;
    for (const m of raw.matchAll(MARKER)) out.push({ line: i + 1, ...parseMarker(m[1], m[2]) });
  });
  return out;
}
// Lines of the `## <name>` section (case-insensitive, outside fences and comments) as [{ line, text }], or null when the
// heading is missing. A `### ` subsection belongs to its section.
export function section(text, name) {
  const out = [];
  let on = false, fence = false, found = false;
  stripComments(text).split(/\r?\n/).forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; if (on) out.push({ line: i + 1, text: raw }); return; }
    const h = !fence && /^##\s+(.+?)\s*$/.exec(raw);
    if (h) { on = h[1].toLowerCase() === name.toLowerCase(); if (on) found = true; return; }
    if (on) out.push({ line: i + 1, text: raw });
  });
  return found ? out : null;
}
// `- <ID> text` items of a section's lines.
export const sectionItems = (lines, idPattern) => (lines || []).map((l) => { const m = new RegExp(`^- (${idPattern})\\s+(.*)$`).exec(l.text); return m && { line: l.line, id: m[1], body: m[2] }; }).filter(Boolean);
// Items the agent proposed and the user accepted or changed (marker suffix `source agent accepted by user`).
export const agentSourced = (lines) => lines.filter((l) => l.markers.some((m) => m.origin === "agent" && !m.errors.length));

// Prints findings (and stale cells) as text or JSON; returns the exit code.
export function report(findings, extra, json, label) {
  if (json) console.log(JSON.stringify({ ok: findings.length === 0, findings, ...extra }, null, 2));
  else {
    for (const f of findings) console.error(`error: ${f.file}:${f.line}: [${f.rule}] ${f.message}`);
    for (const s of extra.stale || []) console.error(`stale: ${s.file}:${s.line}: ${s.competitor} / ${s.attribute} observed ${s.observed} (${s.ageDays} days old)`);
    for (const n of extra.notices || []) console.log(`notice: [${n.rule}] ${n.message}`);
    for (const n of extra.notes || []) console.log(`note: ${n}`);
    console.log(`${label}: ${findings.length} finding(s)${extra.stale ? `, ${extra.stale.length} stale` : ""}`);
  }
  return findings.length ? 1 : 0;
}

// Absence claims from a script (A463, issue 484). A claim that rests on a script's output (a data fact) and says something is NOT in the source names a positive control:
// `control: <what the same script found where the thing exists>` (a page known to have it, or a fixture). A word alone is never enough: the claim's own prose must hold one of the
// ABSENCE CONSTRUCTIONS below, built on the issue's six words.
//   Prose read: the line without its id and tags, markers, `control:` part, text in "double", curly, angle or 'single' quotes and in `code`; split into clauses at . ; : ! ? , and |
//   (a table cell is never a sentence). English words compare in ASCII case only (explicit letters, no Unicode folding, nothing lower-cases Turkish).
//   no      a presence verb or `with` / `there is|are|was|were` + `no <word>` ("has no language switch"), or a clause that starts `No <word>` ("No site shows ..."), except
//           `No fewer|less|more|later|sooner|longer|thanks|doubt`; `No. 5` and `no-code` are never the word.
//   none    a clause that starts `None` or holds `none of`, unless a hiding verb follows in the clause (hide, omit, lack, conceal, remove: a double negative is a presence claim).
//   not     `is|are|was|were|does|do|did|has|have|had not` + a presence verb (show, have, offer, list, include, support, display, provide, mention, exist, appear, contain,
//           any form), `not` + found, shown, present, available, listed, offered, supported, visible, displayed, provided, included, mentioned, or a clause that starts
//           `Not all|every|any` (a partial absence). A `Not:` label, `NOT gate`, `has not changed`, `are not hidden` are none of these.
//   without `without a|an|any <word>`, not after `with or`.
//   absent  `is|are|was|were absent` (also "absent from the top-10 list": arguable, kept).
//   yok     the predicate: the last word of a clause, `yok` or `yoktur` (also capitalised); `yok değil`, `yok sayılmaz`, `Stokta yok rozeti`, `yoksa` are not.
// Not covered (out of the issue's list): lacks, missing, never, `0 sites show`, `hiçbir ... bulunmuyor`, `bulunmamaktadır`.
// Which claims: one with at least one VALID data-fact marker and no web or interview fact (a quote) and no ref among its markers. A `control:` whose value is empty or only
// none, n/a, na, -, yok, nothing, unknown or tbd is no control.
const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
const PRESENCE = "(?:show|have|has|had|offer|list|include|support|display|provide|mention|exist|appear|contain)(?:s|es|ed|ing)?";
const NOT_STATE = "(?:found|shown|present|available|listed|offered|supported|visible|displayed|provided|included|mentioned)";
const W = "(?![a-z0-9_'’-])";   // the end of an ASCII word (after asciiLower)
const B = "(?<![a-z0-9_'’-])";  // its start
const CONSTRUCTIONS = [
  new RegExp(`${B}(?:${PRESENCE}|with|there (?:is|are|was|were))\\s+no\\s+(?!(?:fewer|less|more|later|sooner|longer|thanks|doubt)${W})[a-z]`),
  new RegExp(`^no\\s+(?!(?:fewer|less|more|later|sooner|longer|thanks|doubt)${W})[a-z]`),
  new RegExp(`${B}(?:is|are|was|were|does|do|did|has|have|had)\\s+not\\s+${PRESENCE}${W}`),
  new RegExp(`${B}not\\s+${NOT_STATE}${W}`),
  new RegExp(`^not\\s+(?:all|every|any)${W}`),
  new RegExp(`(?<!with or )${B}without\\s+(?:a|an|any)\\s+[a-z]`),
  new RegExp(`${B}(?:is|are|was|were)\\s+absent${W}`),
];
const NONE = new RegExp(`(?:^none${W}|${B}none\\s+of${W})`);
const HIDING = new RegExp(`${B}(?:hid(?:e|es|den|ing)|omit(?:s|ted|ting)?|lack(?:s|ed|ing)?|conceal(?:s|ed|ing)?|remov(?:e|es|ed|ing))${W}`);
const YOK = /(?<![\p{L}\p{M}\p{N}_'’-])(?:yok|Yok|yoktur|Yoktur)$/u;
const NO_CONTROL = /^(?:none|n\/a|na|-+|yok|nothing|unknown|tbd)?$/;

/** The clauses of a claim's own prose (see above). @param {string} raw */
export function claimClauses(raw) {
  const own = raw.replace(/^\s*[-*]\s+[A-Z]{1,4}-\d+\s*/, "").replace(MARKER, " ").replace(/(?<![\p{L}\p{N}_-])[Cc]ontrol:.*$/u, " ")
    .replace(/\((?:SQ-\d+|critical[^)]*)\)/g, " ").replace(/`[^`]*`/g, " ").replace(/"[^"]*"/g, " ").replace(/“[^”]*”/g, " ").replace(/«[^»]*»/g, " ")
    .replace(/(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])/gu, " ");
  return own.split(/[.;:!?,|](?=\s|$|\|)|\|/).map((c) => c.trim().replace(/\s+/g, " ")).filter(Boolean);
}
/** The absence construction of a claim's own prose, or null. @param {string} raw */
export function absenceOf(raw) {
  for (const clause of claimClauses(raw)) {
    const c = asciiLower(clause);
    const hit = CONSTRUCTIONS.find((re) => re.test(c));
    if (hit) return clause;
    const none = NONE.exec(c);
    if (none && !HIDING.test(c.slice(none.index))) return clause;
    if (YOK.test(clause)) return clause;
  }
  return null;
}
/** `absence-without-control` for one line: the message, or null. @param {string} raw */
export function absenceWithoutControl(raw) {
  const ms = [...raw.matchAll(MARKER)].map((x) => parseMarker(x[1], x[2]));
  if (!ms.some((m) => m.kind === "fact" && m.source === "data" && !m.errors.length)) return null;
  if (ms.some((m) => m.kind === "fact" && ["web", "interview", "ref"].includes(m.source) && !m.errors.length)) return null;
  const clause = absenceOf(raw);
  if (clause === null) return null;
  const ctl = /(?<![\p{L}\p{N}_-])[Cc]ontrol:([^\[]*)/u.exec(raw.replace(MARKER, " "));
  const value = ctl ? asciiLower(ctl[1].trim().replace(/[.;,]+$/, "").trim()) : null;
  const what = "a positive control names what the same script FOUND where the thing exists (a page known to have it, or a fixture): `control: <what the script found there>` on the line (references/EVIDENCE.md)";
  if (value === null) return `the claim says "${clause}" (an absence) and rests on a script's output with no control: ${what}`;
  if (NO_CONTROL.test(value)) return `"control: ${ctl[1].trim()}" is no control: ${what}`;
  return null;
}

#!/usr/bin/env node
// Validates a canonical proofline TASK.md and handles per-target templates (D17, D25).
// No dependencies. Exit codes: 0 valid, 1 invalid, 2 usage or read error.
//   node validate-task.mjs TASK.md [--json] [--tasks-dir DIR]   (DIR: where depends_on ids are looked up; A427: without DIR, a project whose tasks.adapter is
//                                                                github, gitlab, jira, linear or mcp also looks them up among its tracker's issues)
//   node validate-task.mjs --resolve-template <target> [--root DIR]
//   node validate-task.mjs --import ISSUE.md --template T.md       (JSON: fields, custom, missing)
//   node validate-task.mjs --check-export ISSUE.md --template T.md (every template section filled)

import { readFileSync, existsSync, readdirSync, realpathSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { programOf } from "./winprog.mjs";
import { gitArgs, gitEnv } from "./safegit.mjs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const CLASSES = ["TRIVIAL", "STANDARD", "COMPLEX", "CRITICAL"];
export const REQUIRED = ["Goal", "Context", "Acceptance criteria", "Out of scope", "Constraints", "Risks", "Suggested class", "Verification commands"];

const BASES = "return display show reject respond redirect create delete update persist emit log send render print exit fail block allow deny store contain list output save remove raise throw appear hide disable enable equal produce report retain preserve increment decrement expire retry complete start stop become accept open close load validate match include exclude change remain stay keep receive charge refund notify call hold get set reset reload refresh rename move copy sort filter lock unlock grant revoke mask hash skip ignore exceed reach cap limit trigger run execute pass publish import export resume pause cancel expose hide".split(" ");
export const OBSERVABLE = new RegExp(`\\b(${BASES.join("|")})(s|es|ed|d|ing)?\\b`, "i");
export const VAGUE = /\b(properly|correctly|appropriately|appropriate|nice(ly)?|good|great|better|sensible|reasonable|smooth(ly)?|as expected|user[- ]friendly|intuitive|robust|seamless(ly)?|fast|quickly|efficient(ly)?|etc\.?|and so on|works? well|should work)\b/i;
const IMPL = /\b(implemented (with|via|using)|refactor|add(s|ed)? an? (class|function|method|column|index|table|interface)|use(s|d)? (the )?\w+ (library|framework|pattern))\b/i;
const PLACEHOLDER = /(<[A-Za-z][A-Za-z -]*>|\bTBD\b|\bTODO\b|\?\?\?|\bQUESTION-\d+\b)/;

const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, "");

export function sections(text) {
  const out = new Map();
  let cur = null;
  for (const line of stripComments(text).split(/\r?\n/)) {
    const m = /^## (.+?)\s*$/.exec(line);
    if (m) { cur = m[1]; if (!out.has(cur)) out.set(cur, []); continue; }
    if (cur) out.get(cur).push(line);
  }
  return out;
}

export function parseTask(text) {
  const secs = sections(text);
  const h1 = /^# Task: (\S+) (?:—|--|-) (.+?)\s*$/m.exec(stripComments(text));
  const acs = [];
  for (const line of (secs.get("Acceptance criteria") || [])) {
    const m = /^(?:[-*]\s+)?AC-(\d+):\s*(.*)$/.exec(line);
    if (m) acs.push({ n: Number(m[1]), raw: m[1], text: m[2].trim(), lines: [m[2].trim()] });
    else if (acs.length && /^\s+\S/.test(line)) { acs[acs.length - 1].text += " " + line.trim(); acs[acs.length - 1].lines.push(line.trim()); }
  }
  const first = (secs.get("Suggested class") || []).map((l) => l.trim()).find(Boolean) || "";
  const cls = /^(TRIVIAL|STANDARD|COMPLEX|CRITICAL)\b\s*(?:[—–:-]+\s*(\S.*))?$/.exec(first);
  return { id: h1?.[1], title: h1?.[2], acs, cls: cls?.[1], indicator: cls?.[2], secs };
}

// A105: in a COMPLEX or CRITICAL task a defect the work runs into is declared, not folded into the task. The
// request (title, Goal, the user's `>` quotes, the Suggested class line) decides whether the task itself is a
// defect fix; the control plane applies the same rule at freeze (agent.sh task_defect_errors).
const REQUEST_DEFECT = /\b(bugs?|defects?|regression|broken|fix|fixes|fixed|wrong|incorrect|crash(es)?|disappears?|disappeared|unreachable)\b|hata|bozuk|kaybol|yanlış|düzelt/i;
const MENTION = /\b(defects?|bugs?|regression|fix|fixes|fixing)\b|kusur|düzelt/i;
const SCANNED = ["Context", "Acceptance criteria", "Constraints", "Risks"];
const isDefectHeading = (l) => /^#{2,3}\s+Pre-existing defects\s*$/i.test(l);

export function defectEntries(text) {
  const out = [];
  let i = false;
  for (const l of stripComments(text).split(/\r?\n/)) {
    if (/^#{1,3}\s/.test(l)) { i = isDefectHeading(l); continue; }
    if (i && /^\s*[-*]\s+\S/.test(l)) out.push(l.trim());
  }
  return out;
}

export function defectErrors(text) {
  const src = stripComments(text);
  const errors = [];
  const entries = defectEntries(src);
  for (const e of entries) if (!/decision:\s*(report|fix)\b/i.test(e)) errors.push(`"## Pre-existing defects" entry without \`decision: report\` or \`decision: fix\`: ${e}`);
  const lines = src.split(/\r?\n/);
  let sec = "", sub = false;
  const request = [], mentions = [];
  for (const l of lines) {
    const h2 = /^##\s+(.+?)\s*$/.exec(l);
    if (h2) { sec = h2[1]; sub = isDefectHeading(l); continue; }
    if (/^###\s/.test(l)) { sub = isDefectHeading(l); continue; }
    if (/^\s*>/.test(l) || /^# Task:/.test(l) || sec === "Goal" || sec === "Suggested class") { request.push(l); continue; }
    if (!sub && SCANNED.includes(sec) && MENTION.test(l)) mentions.push(l.trim());
  }
  const big = /^(COMPLEX|CRITICAL)\b/.test((sections(src).get("Suggested class") || []).map((l) => l.trim()).find(Boolean) || "");
  if (big && !REQUEST_DEFECT.test(request.join("\n")) && mentions.length && !entries.length) {
    errors.push(`the task mentions a defect or a fix the request does not ask for (${mentions[0].slice(0, 120)}): list it under "## Pre-existing defects" as \`- <path:symbol>: <what> -- decision: report\` (left unchanged, named in the completion report); \`decision: fix\` only when the user asked in their own words, and the freeze then needs the user's \`scope\` approval`);
  }
  return errors;
}

export const SIZES = ["S", "M", "L"];
// A202: the task type (front matter `type:`); a task without one is a feature. Proposed by the task author, changed only by the user.
export const TYPES = ["feature", "bug", "refactor", "content", "docs", "chore"];
// required sections per type (a bug without reproduction steps, expected and actual behaviour and environment is not a bug report)
export const TYPE_SECTIONS = {
  bug: ["Reproduction steps", "Expected and actual behaviour", "Environment"],
  refactor: ["Behaviour unchanged"],
};
const EXISTING_TESTS_PASS = /\bexisting\s+tests?\b[^\n]*\b(pass|passes|passing|stay|stays|remain|remains|green)\b|\b(pass|passes|passing|green)\b[^\n]*\bexisting\s+tests?\b/i;

// ASCII slug of a title, the same rules as control-plane/agents/scripts/core/slug.mjs (Turkish and other Latin letters first, max 48)
const SPECIAL = { "ı": "i", "İ": "i", "ß": "ss", "æ": "ae", "Æ": "ae", "œ": "oe", "Œ": "oe", "ø": "o", "Ø": "o", "đ": "d", "Đ": "d", "ł": "l", "Ł": "l" };
export function slugify(title) {
  const ascii = String(title).replace(/[ıİßæÆœŒøØđĐłŁ]/g, (c) => SPECIAL[c]).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return ascii.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-$/, "");
}
// A task file is named <ID>-<slug>.md. Returns a warning (with the proposed name) for a file named only by its ID or only by a slug.
export function fileNameWarning(id, title, fileName) {
  if (!id || !fileName || !fileName.endsWith(".md") || fileName === "TASK.md") return null;
  const stem = fileName.slice(0, -3);
  if (new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-FU\\d+$`).test(stem)) return null;
  const slug = stem.startsWith(`${id}-`) ? stem.slice(id.length + 1) : null;
  if (slug && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) && slug !== slugify(id)) return null;
  const want = slugify(title);
  return `file name "${fileName}" is not <ID>-<slug>.md${want ? ` (propose "${id}-${want}.md"; a queued task is renamed only on the user's approval, a started or reported task never)` : ""}`;
}
// Optional link from a criterion to the PRD requirements it satisfies (product-spec): the criterion ends with
// `Covers: FR-1, NFR-2` (usually on its own indented line under it); the task names the PRD with front matter `prd: <slug>`.
export const COVERS = /\bCovers:\s*(.*?)\s*\.?\s*$/;
// A427 (issue #427): the ids are read only from a criterion's OWN marker line: a continuation line that starts with `Covers:` (its list must be ids), or a line that ENDS
// with `Covers: <id>, <id>` (the inline form). A sentence that only mentions the marker word is prose: no ids, no error.
const OWN_COVERS = /^Covers:\s*(.*?)\s*\.?\s*$/;
const INLINE_COVERS = /(^|\s)Covers:\s*(N?FR-\d+(?:\s*,\s*N?FR-\d+)*)\s*\.?\s*$/i;
/** The requirement ids of a criterion's lines (first line, then its continuation lines), the malformed marker lines, and the criterion text without the marker. @param {string[]} lines */
export function coversOf(lines) {
  const ids = [], bad = [], keep = [];
  let marker = false;
  lines.forEach((l, i) => {
    const own = i > 0 ? OWN_COVERS.exec(l) : null;
    if (own) {
      marker = true;
      const xs = own[1].split(/\s*,\s*/).filter(Boolean);
      const wrong = xs.filter((x) => !REQ_ID.test(x));
      if (!xs.length || wrong.length) bad.push(wrong.length ? wrong.join(", ") : "");
      else ids.push(...xs);
      return;
    }
    const inline = INLINE_COVERS.exec(l);
    if (inline) { marker = true; ids.push(...inline[2].split(/\s*,\s*/)); keep.push(l.slice(0, inline.index).trim()); return; }
    keep.push(l);
  });
  return { ids, bad, marker, text: keep.filter(Boolean).join(" ") };
}
// A366 (issue 338 U4): a `Feasibility:` continuation line under a criterion (what was checked against the pinned library or tool); it ends at a `Covers:` or at the end of the criterion.
export const FEASIBILITY = /\bFeasibility:\s*(.*?)(?=\s*\bCovers:|$)/;
// a criterion that rests on a library, a version or a limit; it should carry a Feasibility line (warning only)
export const RESTS_ON_TOOL = /\b(version|library|package|plugin|limit|limits|maximum|minimum|selector|operator|pinned|timeout|quota)\b|@\d|\bv?\d+\.\d+\.\d+\b/i;
export const AC_MIN = 3, AC_MAX = 6;
const REQ_ID = /^N?FR-\d+$/i;   // A172: ids are compared by key (case-insensitive); the task keeps the spelling its author wrote

// Optional YAML front matter (size, sprint, assignee, depends_on, prd, prd_sha256); flat `key: value` lines only.
export function frontMatter(text) {
  // the block sits right after the `# Task:` line (line 1 stays the H1); a leading block is still accepted
  let m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text), pre = "";
  if (!m) {
    const h = /^(# Task:[^\n]*\r?\n)(?:[ \t]*\r?\n)*(?:\*\*Status:\*\*[^\n]*\r?\n(?:[ \t]*\r?\n)*)?---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    if (!h) return { meta: {}, body: text };
    m = [h[0], h[2]]; pre = h[1];
  }
  const meta = {};
  let key = null, types = 0, shas = 0, open = false;
  for (const l of m[1].split(/\r?\n/)) {
    // a flow list (`[A,` on one line, `B]` on the next) ends at `]` or at the next `key:` line, as batch-plan's depsOf reads it (A366)
    if (open) {
      if (/^[A-Za-z_][\w-]*:/.test(l)) open = false;
      else { meta[key] = `${meta[key]},${l.replace(/\]\s*$/, "").trim()}`; if (l.includes("]")) open = false; continue; }
    }
    const item = /^\s+-\s+(.*?)\s*$/.exec(l);
    if (item && key) { meta[key] = [meta[key], item[1]].filter(Boolean).join(","); continue; }
    const kv = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*$/.exec(l);
    if (kv) { key = kv[1]; if (key === "type") types++; open = /^\[/.test(kv[2]) && !kv[2].includes("]"); meta[key] = kv[2].replace(/^\[(.*?)\]?$/, "$1").replace(/^(["'])(.*)\1$/, "$2"); if (key === "prd_sha256") { shas++; meta[key] = kv[2]; } }
  }
  if (types > 1) meta.type = "duplicate";
  if (shas > 1) meta.prd_sha256 = "duplicate";   // A461 review: two lines are refused, as product-spec's check-coverage.mjs says; the value is kept as written (quotes are refused)   // two `type:` lines: never guess which one counts (the freeze reads it the same way)
  return { meta, body: pre + text.slice(m[0].length) };
}

// Task ids found next to a task: `<dir>/*.md` (file name and H1) and `<dir>/*/TASK.md` (H1).
function knownIds(dirs) {
  const ids = new Set(), names = [];
  ids.has2 = (d) => ids.has(d) || names.some((c) => c.startsWith(`${d}-`));
  // A202: only the first line (the title) of a sibling task is read, never its body: a finished task's completion report is not loaded.
  const h1 = (f) => { try { const fd = openSync(f, "r"); const b = Buffer.alloc(1024); const n = readSync(fd, b, 0, 1024, 0); closeSync(fd); const m = /^# Task: (\S+)/m.exec(b.toString("utf8", 0, n).split(/\n## /)[0]); if (m) ids.add(m[1]); } catch {} };
  for (const d of dirs) {
    let entries = [];
    try { entries = readdirSync(d); } catch { continue; }
    for (const n of entries) {
      const f = join(d, n);
      if (n.endsWith(".md")) { ids.add(basename(n, ".md")); h1(f); }
      else { try { if (statSync(f).isDirectory()) {
        ids.add(n); h1(join(f, "TASK.md"));
        // lifecycle folders (<dir>/{todo,done,...}/<ID>.md or <ID>-*.md)
        for (const c of readdirSync(f)) if (c.endsWith(".md")) { ids.add(basename(c, ".md")); names.push(c); h1(join(f, c)); }
      } } catch {} }
    }
  }
  return ids;
}

// A366 (issue 338 U4b): the `depends_on` ids of a set of task files (a split's drafts, or `tasks.dir`) all exist and form no cycle. The words none, null and na say there is none. A skill is installable
// alone and cannot import the control plane, so this is the same reading as batch-plan's `depsOf` for the inline and block forms (tests/skills/task-author.test.mjs holds both on one corpus).
export function depIds(value) {
  const v = String(value ?? "").replace(/#.*$/, "").replace(/\([^)]*\)/g, " ").replace(/\bn\/a\b/gi, " ");
  return [...new Set((v.match(/[A-Za-z0-9][A-Za-z0-9_-]*/g) || []).filter((w) => !/^(none|null|na)$/i.test(w)))];
}
// A443 (issue 461 AC-1): an Out of scope item that promises later work names where it went on its own line, `Deferred to: <id>[, <id>]` (optionally after `- ` or `* `): a
// task id of the batch, or an `FR-<n>`/`NFR-<n>` that the task's PRD (front matter `prd:`) lists under `## Deferred`. Only that line form is read, as `Covers:` (A427): a
// trailing `.` or `,` and backticks around an id are tolerated; the marker inside a sentence is prose, and no wording of an item is judged. A line of the section that STARTS
// with the phrase in another shape (bold, other case, numbered, quoted, no colon) is refused with the form, never skipped. A deferral is no edge.
const OWN_DEFERRED = /^\s*(?:[-*]\s+)?Deferred to:(.*)$/;
const LEAD_MARKS = /^(?:\s+|>|[-*+](?=\s)|\d+[.)](?=\s)|\*\*|__|\*|_)+/;
export const DEFERRED_FORM = "`Deferred to: <id>[, <id>]` on its own line (optionally after `- `)";
export function deferredTo(lines) {
  const out = [];
  for (const l of lines) {
    const m = OWN_DEFERRED.exec(l);
    if (!m) {
      if (/^deferred to\b/i.test(l.replace(LEAD_MARKS, ""))) out.push({ error: `is not in the form ${DEFERRED_FORM}: "${l.trim()}"` });
      continue;
    }
    const rest = m[1].trim().replace(/[.,]$/, "").trim();
    if (!rest) { out.push({ error: "names no id" }); continue; }
    const ids = rest.split(/\s*,\s*/).map((x) => x.replace(/^`([^`]*)`$/, "$1").trim());
    if (!ids.every((x) => /^[A-Za-z0-9][\w-]*$/.test(x))) { out.push({ error: `is not a list of ids: "${rest}"` }); continue; }
    for (const id of ids) out.push({ id });
  }
  return out;
}
// A459 (issue 482 AC-2): criteria moved to another task keep their numbers. In `## Out of scope` the task they left names them on its own line `Moved to: <id> (AC-3, AC-4)` and
// the task that took them over `Moved from: <id> (AC-3, AC-4)` (optionally after `- ` or `* `). The numbering check then accepts a missing number that a `Moved to:` line names,
// and, in a task with `Moved from:` lines and no criterion of its own below the lowest number taken over, the numbers below it (they stayed in the source task). Everything else
// is strict: the numbers ascend without repeats, a number is named once over all these lines, a `Moved to:` number is absent, a `Moved from:` number present, the id is not
// the task's own; the id is not looked up. A line that starts with the phrase in another shape (other case, bold, numbered, no colon) is refused with the form, never skipped.
const OWN_MOVED = /^\s*(?:[-*]\s+)?Moved (to|from):(.*)$/;
export const MOVED_FORM = "`Moved to: <id> (AC-<n>[, AC-<n>])` or `Moved from: <id> (AC-<n>[, AC-<n>])` on its own line (optionally after `- `)";
export function movedLines(lines) {
  const out = [];
  let fence = false;
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue; }
    if (fence) continue;   // a line inside a code block is an example, not a line of the rule
    const m = OWN_MOVED.exec(l);
    if (!m) {
      if (/^moved (to|from)\b/i.test(l.replace(LEAD_MARKS, ""))) out.push({ error: `Out of scope line "${l.trim()}" is not in the form ${MOVED_FORM}` });
      continue;
    }
    const v = /^ ([A-Za-z0-9][\w-]*) \((AC-\d+(?:, AC-\d+)*)\)\s*$/.exec(m[2]);
    if (!v) { out.push({ error: `Out of scope "Moved ${m[1]}:" line is not in the form \`Moved ${m[1]}: <id> (AC-<n>[, AC-<n>])\`: "${l.trim()}"` }); continue; }
    const raws = v[2].split(", ").map((x) => x.slice(3));
    const badNum = raws.find((x) => !/^[1-9]\d*$/.test(x));
    if (badNum !== undefined) { out.push({ error: `Out of scope "Moved ${m[1]}:" line names AC-${badNum}: ${acNumberProblem(badNum)}` }); continue; }
    out.push({ kind: m[1], id: v[1], nums: raws.map(Number) });
  }
  return out;
}
// Why a written criterion number is not canonical (A459): AC-0 and below are no criterion, a leading zero is another spelling of the id other readers compare as text.
export function acNumberProblem(raw) {
  return Number(raw) < 1 ? "criterion numbers start at AC-1" : `a leading zero is not allowed; write AC-${Number(raw)}`;
}
// The numbering errors of a task's criteria NUMS (in their order) given its `## Out of scope` lines and its own id (A459; before it: sequential from AC-1, no gap at all).
export function numberingErrors(nums, outOfScope, ownId) {
  const errors = [], to = new Set(), from = new Set(), named = new Set();
  for (const p of movedLines(outOfScope)) {
    if (p.error) { errors.push(p.error); continue; }
    if (ownId && p.id === ownId) errors.push(`Out of scope "Moved ${p.kind}:" line names the task itself (${p.id})`);
    for (const n of p.nums) {
      if (named.has(n)) { errors.push(`AC-${n} is named by more than one "Moved to:" or "Moved from:" line`); continue; }
      named.add(n); (p.kind === "to" ? to : from).add(n);
    }
  }
  const present = new Set(nums);
  for (const n of to) if (present.has(n)) errors.push(`"Moved to:" names AC-${n}, which the task still has`);
  for (const n of from) if (!present.has(n)) errors.push(`"Moved from:" names AC-${n}, which the task does not have`);
  if (!nums.length) return errors;
  for (let i = 1; i < nums.length; i++) if (nums[i] <= nums[i - 1]) errors.push(`AC numbering must be sequential from AC-1: AC-${nums[i]} follows AC-${nums[i - 1]}`);
  const low = from.size ? Math.min(...from) : 0;
  const sourceKept = low > 0 && !nums.some((n) => n < low);
  // the walk starts above the kept-in-source numbers and stops after 20 missing numbers, so a huge AC number costs nothing
  for (let g = sourceKept ? low : 1, missing = 0, top = Math.max(...nums); g < top && missing < 20; g++) {
    if (present.has(g) || to.has(g)) continue;
    missing++;
    errors.push(`AC numbering must be sequential from AC-1: AC-${g} is missing (a criterion moved to another task is named in "## Out of scope" as \`Moved to: <id> (AC-${g})\`)`);
  }
  return errors;
}
// The FR/NFR ids the PRD `slug` lists under `## Deferred` (A443), read from <project>/<product.dir, default docs/product>/<slug>/PRD.md. The project is the nearest folder
// above FROM (then above the working directory) that holds `.agents/config.yaml`, as product.vague_words is found. { ids } or { error } naming the cause; read only.
export function prdDeferred(from, slug) {
  const p = prdText(from, slug);
  if (p.error) return p;
  const { text, file } = p;
  const ids = new Set();
  let inside = false, fence = false;
  for (const l of stripComments(text).split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue; }
    if (fence) continue;
    const h = /^## (.+?)\s*$/.exec(l);
    if (h) { inside = h[1] === "Deferred"; continue; }
    const it = inside && /^\s*[-*]\s+(N?FR-\d+)\s*:/i.exec(l);
    if (it) ids.add(it[1].toUpperCase());
  }
  return { ids, file };
}
// The text of PRD `slug` as prdDeferred finds it (A461: link-origin.mjs hashes it): { text, file } or { error } naming the cause; read only.
export function prdText(from, slug) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(String(slug || ""))) return { error: "the task names no PRD (front matter `prd: <slug>`)" };
  const root = [from, process.cwd()].map(projectRoot).find(Boolean);
  if (!root) return { error: `no .agents/config.yaml above ${from}, so PRD "${slug}" cannot be found` };
  let dir = "docs/product", inBlock = false;
  for (const l of readFileSync(join(root, ".agents", "config.yaml"), "utf8").split(/\r?\n/)) {
    if (/^\S/.test(l)) { inBlock = /^product:\s*(#.*)?$/.test(l); continue; }
    const m = inBlock && /^  dir:\s*(.*?)\s*$/.exec(l);
    if (m) { const v = m[1].replace(/\s+#.*$/, "").replace(/^"(.*)"$/, "$1"); if (v) dir = v; break; }
  }
  const file = join(root, dir, slug, "PRD.md");
  try { return { text: readFileSync(file, "utf8"), file }; } catch { return { error: `PRD "${slug}" not found at ${file}` }; }
}
function projectRoot(from) {
  for (let d = resolve(from), i = 0; i < 12; d = dirname(d), i++) { if (existsSync(join(d, ".agents", "config.yaml"))) return d; if (dirname(d) === d) break; }
  return null;
}
// The problems of a task's `Deferred to:` lines (A443). hasTask(id) -> true | false | string (an error naming why the id cannot be checked); prd(slug) -> prdDeferred result.
export function deferralErrors(outOfScope, slug, hasTask, prd) {
  const errors = [];
  let deferred;
  for (const p of deferredTo(outOfScope)) {
    if (p.error) { errors.push(`Out of scope "Deferred to:" line ${p.error}`); continue; }
    if (REQ_ID.test(p.id)) {
      deferred ??= prd(slug);
      if (deferred.error) errors.push(`Out of scope "Deferred to:" id "${p.id}" cannot be checked: ${deferred.error}`);
      else if (!deferred.ids.has(p.id.toUpperCase())) errors.push(`Out of scope "Deferred to:" id "${p.id}" is not listed under "## Deferred" of PRD "${slug}" (${deferred.file})`);
      continue;
    }
    const ok = hasTask(p.id);
    if (typeof ok === "string") errors.push(`Out of scope "Deferred to:" id "${p.id}" ${ok}`);
    else if (!ok) errors.push(`Out of scope "Deferred to:" id "${p.id}" matches no task`);
  }
  return errors;
}
export function checkDeps(dir) {
  const files = [];
  const add = (d) => { try { for (const n of readdirSync(d)) { const f = join(d, n); if (n.endsWith(".md")) files.push(f); } } catch {} };
  add(dir);
  try { for (const n of readdirSync(dir)) { try { if (statSync(join(dir, n)).isDirectory()) add(join(dir, n)); } catch {} } } catch {}
  const errors = [], edges = [], graph = new Map();
  const known = knownIds([dir]);
  for (const f of files) {
    let text; try { text = readFileSync(f, "utf8"); } catch { continue; }
    const id = /^# Task: (\S+)/m.exec(text)?.[1];
    if (!id) continue;
    const deps = depIds(frontMatter(text).meta.depends_on);
    graph.set(id, deps);
    for (const d of deps) {
      edges.push([id, d]);
      if (d === id) errors.push(`${id} depends on itself`);
      else if (!known.has2(d)) errors.push(`${id}: depends_on id "${d}" matches no task in ${dir}`);
    }
    const fm = frontMatter(text);
    for (const e of deferralErrors(sections(fm.body).get("Out of scope") || [], fm.meta.prd, (d) => known.has2(d) || `matches no task in ${dir}`, (slug) => prdDeferred(dir, slug))) errors.push(`${id}: ${e}`);
  }
  const state = new Map();
  const walk = (n, stack) => {
    if (state.get(n) === 2 || !graph.has(n)) return;
    if (state.get(n) === 1) { errors.push(`dependency cycle: ${[...stack.slice(stack.indexOf(n)), n].join(" -> ")}`); return; }
    state.set(n, 1);
    for (const d of graph.get(n)) if (d !== n) walk(d, [...stack, n]);
    state.set(n, 2);
  };
  for (const n of graph.keys()) walk(n, []);
  return { ok: errors.length === 0, errors: [...new Set(errors)], edges, tasks: graph.size };
}

// A294: `## Test exceptions` is OPTIONAL in a task file. The task author PROPOSES a line there when it can foresee that the plan will need a real wait, a budget or a measurement;
// the night batch lists it with the sha256 of its exact bytes and only the user's approval of the batch accepts it. The batch (core/batchplan.mjs) reads the section with
// testreview.mjs `exceptionLines` + `parseException` over the file's BYTES and silently drops a line that does not parse, so a malformed line would be a proposal that
// never reaches the user. A skill is installable alone and cannot import the control plane: this is the same cut and the same grammar as testreview.mjs (and as
// validate-plan.mjs `testExceptionProblems`); tests/core/task-author-exceptions.test.mjs compares it with `parseException` over a corpus. Nothing is trimmed: the
// section is cut from the raw text (comments are not stripped: the batch would list a line inside a comment too), one trailing CR per line is the only normalisation.
// `bytes` is the file read as latin1 (what the batch reads); without it the text is encoded as UTF-8 first.
// The batch lists at most 50 lines per task and none longer than 1000 BYTES (exceptionsapproval.mjs BATCH_EXC_MAX_LINES / BATCH_EXC_MAX_LINE; the line is a latin1 string there, so
// its length is its bytes); beyond that it lists none of the task's lines. The test compares these two numbers with the batch's.
export const BATCH_LIMITS = { lines: 50, bytes: 1000 };
export function testExceptionErrors(full, bytes) {
  const text = bytes ?? Buffer.from(full, "utf8").toString("latin1");
  const errors = [];
  let inside = false, valid = 0;
  const raw = text.split("\n");
  if (raw[raw.length - 1] === "") raw.pop();
  for (const l0 of raw) {
    if (l0.startsWith("## ")) { inside = l0.slice(3).trim() === "Test exceptions"; continue; }
    if (!inside) continue;
    const l = l0.endsWith("\r") ? l0.slice(0, -1) : l0;
    if (l === "") continue;
    if (l.length > 4096) { errors.push('section "## Test exceptions": a line is longer than 4096 characters, so it is no exception and the batch would not list it'); continue; }
    const head = /^[ \t]*[-*][ \t]*(wait|budget|measure):/.exec(l);
    const rest = head ? l.slice(head[0].length) : "";
    const sep = rest.search(/[ \t](?:--|—)[ \t]/);
    const target = sep < 0 ? "" : rest.slice(0, sep).trim();
    const reason = sep < 0 ? "" : rest.slice(sep).replace(/^[ \t](?:--|—)[ \t]/, "").trim();
    if (!head || sep < 0 || target === "" || reason.length < 20) errors.push(`section "## Test exceptions": expected "- wait|budget|measure: <test file or \\"test name\\"> -- <reason of at least 20 characters>", got "${l.trim().slice(0, 60)}" (the batch would not list this line${l.includes("\u00e2\u0080\u0094") ? "; it reads bytes, so use \`--\` as the separator, not an em dash" : ""})`);
    else { valid++; if (l.length > BATCH_LIMITS.bytes) { errors.push(`section "## Test exceptions": a line is ${l.length} bytes; the batch would not list it (limit ${BATCH_LIMITS.bytes} bytes per line): "${l.slice(0, 40)}"`); } }
  }
  if (valid > BATCH_LIMITS.lines) errors.push(`section "## Test exceptions": ${valid} lines; the batch would not list any of them (limit ${BATCH_LIMITS.lines} lines per task)`);
  return errors;
}

export function validate(full, opts = {}) {
  const errors = [], warnings = [];
  const { meta, body: text } = frontMatter(full);
  if ("size" in meta && !SIZES.includes(meta.size)) errors.push(`front matter size must be one of ${SIZES.join("|")}`);
  if ("sprint" in meta && !meta.sprint) errors.push("front matter sprint is empty (positive integer or label)");
  if ("assignee" in meta && !meta.assignee) errors.push("front matter assignee is empty");
  let type = String(meta.type ?? "feature").toLowerCase();
  if (type === "defect") { warnings.push("front matter type `defect` is the old spelling of `bug`; use `type: bug`"); type = "feature"; }   // still triggers debug-proof in agent.sh, but has no new sections
  else if ("type" in meta && !TYPES.includes(type)) errors.push(`front matter type must be one of ${TYPES.join("|")}`);
  if ("prd" in meta && !/^[a-z0-9][a-z0-9-]*$/.test(meta.prd)) errors.push("front matter prd must be the PRD's slug (lowercase letters, digits, -)");
  // A461: the hash of the PRD text the task was split from (link-origin.mjs writes it); product-spec's check-coverage.mjs and trace.mjs compare it, as a notice
  if ("prd_sha256" in meta && !/^[0-9a-f]{64}$/.test(meta.prd_sha256)) errors.push(`front matter prd_sha256 must be one line of exactly the 64 lower-case hex digits link-origin.mjs writes (the PRD's sha256), no quotes${meta.prd_sha256 === "duplicate" ? "; it is given twice" : ""}`);
  if ("depends_on" in meta) {
    const deps = meta.depends_on.split(/[\s,]+/).filter(Boolean);
    if (opts.tasksDirs?.length) {
      // the task folders first; the tracker (opts.tracker: a function, A427) is asked only for the ids they do not have, and its failure is an error for those ids only
      const known = knownIds(opts.tasksDirs);
      const missing = deps.filter((d) => !known.has2(d));
      const tr = missing.length && typeof opts.tracker === "function" ? opts.tracker() : null;
      const where = `${opts.tasksDirs.join(", ")}${tr ? ` or the ${tr.name} tracker` : ""}`;
      for (const d of missing) {
        if (tr?.error) errors.push(`depends_on id "${d}" matches no task in ${opts.tasksDirs.join(", ")} and cannot be checked on the tracker: ${tr.error}`);
        else if (!tr?.ids.has(d)) errors.push(`depends_on id "${d}" matches no task in ${where}`);
      }
    }
  }
  const t = parseTask(text);
  // A443: the Out of scope `Deferred to:` lines; a task id is looked up as depends_on is (only with tasksDirs, then the tracker), an FR id in the PRD when opts.prdDeferred is given
  {
    const known = opts.tasksDirs?.length ? knownIds(opts.tasksDirs) : null;
    let tr;
    const hasTask = (d) => {
      if (!known || known.has2(d)) return true;
      tr ??= typeof opts.tracker === "function" ? opts.tracker() : null;
      if (tr?.error) return `matches no task in ${opts.tasksDirs.join(", ")} and cannot be checked on the tracker: ${tr.error}`;
      return tr?.ids.has(d) || `matches no task in ${opts.tasksDirs.join(", ")}${tr ? ` or the ${tr.name} tracker` : ""}`;
    };
    const prd = typeof opts.prdDeferred === "function" ? opts.prdDeferred : () => ({ ids: { has: () => true } });
    errors.push(...deferralErrors(t.secs.get("Out of scope") || [], meta.prd, hasTask, prd));
  }
  validateOptionalFields(meta, t, errors, warnings, opts);   // A202
  if (!t.id) errors.push("H1 must be `# Task: <ID> — <title>`");
  for (const name of REQUIRED) {
    const body = t.secs.get(name);
    if (!body) errors.push(`missing section "## ${name}"`);
    else if (!body.some((l) => l.trim())) errors.push(`section "## ${name}" is empty`);
  }
  for (const name of TYPE_SECTIONS[type] || []) {
    const body = t.secs.get(name);
    if (!body) errors.push(`a ${type} task needs the section "## ${name}"`);
    else if (!body.some((l) => l.trim())) errors.push(`section "## ${name}" is empty`);
  }
  if (type === "refactor" && !t.acs.some((ac) => EXISTING_TESTS_PASS.test(ac.text))) errors.push("a refactor task needs an acceptance criterion that the existing tests pass unchanged (the safety net), for example `AC-2: the existing tests pass without changes`");
  if (t.acs.length === 0 && (t.secs.get("Acceptance criteria") || []).some((l) => l.trim())) errors.push("no acceptance criteria in the form `AC-<n>: <text>`");
  const covers = {};
  // A366 (issue 338 U4): 3 to 6 outcome-focused criteria; a warning that names the count, never a refusal
  if (t.acs.length > 0 && (t.acs.length < AC_MIN || t.acs.length > AC_MAX)) warnings.push(`the task has ${t.acs.length} acceptance criteri${t.acs.length === 1 ? "on" : "a"}; 3 to 6 outcome-focused criteria are expected (${t.acs.length > AC_MAX ? "group them by outcome or split the task" : "state each observable outcome with a number, a path or an exact message"})`);
  for (const ac of t.acs) if (!/^[1-9]\d*$/.test(ac.raw)) errors.push(`AC-${ac.raw}: ${acNumberProblem(ac.raw)}`);   // A459
  errors.push(...numberingErrors(t.acs.map((ac) => ac.n), t.secs.get("Out of scope") || [], t.id));   // A459: a gap only with its `Moved to:` / `Moved from:` line
  t.acs.forEach((ac) => {
    const cv = coversOf(ac.lines);
    const fe = FEASIBILITY.exec(cv.text);
    const text = fe ? cv.text.replace(FEASIBILITY, "").replace(/\s+/g, " ").trim() : cv.text;
    if (fe && !fe[1].trim()) warnings.push(`AC-${ac.n} has an empty Feasibility line: say what was checked against the pinned library or tool`);
    else if (!fe && RESTS_ON_TOOL.test(text)) warnings.push(`AC-${ac.n} rests on a library, version or limit but has no \`Feasibility:\` line (an indented line saying what you checked in the pinned manifest or docs)`);
    for (const b of cv.bad) errors.push(`AC-${ac.n} Covers must list requirement ids such as \`Covers: FR-1, NFR-2\`${b ? ` (not an id: ${b})` : ""}`);
    if (!cv.bad.length && cv.ids.length) covers[`AC-${ac.n}`] = cv.ids;
    if (!text) errors.push(`AC-${ac.n} is empty`);
    else {
      if (!OBSERVABLE.test(text)) errors.push(`AC-${ac.n} names no observable behaviour (no verb such as returns, shows, rejects, persists)`);
      const v = VAGUE.exec(text);
      if (v) errors.push(`AC-${ac.n} is not testable: vague term "${v[0]}"`);
      else if (!meta.prd) { const w = ambiguousRegex(opts.vagueWords).exec(text); if (w) errors.push(`AC-${ac.n} cannot be measured: ambiguous word "${w[0]}" (a number, a path or an observable result instead; A202)`); }
      if (IMPL.test(text)) warnings.push(`AC-${ac.n} may dictate implementation; keep only if the user stated it as a constraint`);
    }
  });
  if (Object.keys(covers).length && !meta.prd) warnings.push("criteria name Covers ids but the task names no PRD: add front matter `prd: <slug>`");
  if (t.secs.has("Suggested class")) {
    if (!t.cls) errors.push("Suggested class must start with one of " + CLASSES.join("|"));
    else if (!t.indicator) errors.push("Suggested class must name the indicator that placed it: `<CLASS> — <indicator>`");
  }
  if (PLACEHOLDER.test(stripComments(text).replace(/^# Task:.*$/m, ""))) errors.push("unfilled placeholder (<...>, TBD, TODO or ???) remains");
  errors.push(...defectErrors(text));
  errors.push(...testExceptionErrors(full, opts.bytes));
  if (defectEntries(text).some((e) => /decision:\s*fix\b/i.test(e))) warnings.push("a pre-existing defect with `decision: fix` needs the user's own `scope` approval at freeze; an answer such as \"use your recommended option\" is not one");
  const nameWarn = fileNameWarning(t.id, t.title, opts.fileName);
  if (nameWarn) warnings.push(nameWarn);
  return { valid: errors.length === 0, errors, warnings, task: { id: t.id, title: t.title, acs: t.acs.length, class: t.cls, type: TYPES.includes(type) ? type : "feature", ...(Object.keys(meta).length ? { meta } : {}), ...(Object.keys(covers).length ? { covers } : {}) } };
}

// ---- A202 optional task fields: priority, origin, Allowed/Forbidden scope, Existing pattern references, Completion response ----
export const PRIORITIES = ["high", "medium", "low"];
export const SCOPE_SECTIONS = ["Allowed scope", "Forbidden scope", "Existing pattern references"];
// Words an acceptance criterion cannot be measured by. Kept in step with product-spec's check-prd.mjs VAGUE_WORDS (a test compares them);
// a skill is installable alone, so the list is copied, not imported. Extended by config product.vague_words.
export const AMBIGUOUS_WORDS = [
  "robust", "seamless", "seamlessly", "etc.", "etc", "and so on", "user-friendly", "user friendly", "fast", "faster", "quick", "quickly",
  "intuitive", "easy", "easily", "simple", "simply", "scalable", "flexible", "efficient", "efficiently", "modern", "powerful", "smooth",
  "smoothly", "properly", "appropriate", "appropriately", "as needed", "optimal", "reasonable",
  "kullanıcı dostu", "hızlı", "hızlıca", "çabuk", "sağlam", "kolay", "kolayca", "sezgisel", "basit", "esnek", "ölçeklenebilir",
  "verimli", "sorunsuz", "kusursuz", "güçlü", "uygun", "makul", "vb.", "vs.", "gibi şeyler",
];
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const ambiguousRegex = (extra = []) => new RegExp(`(?<![\\p{L}\\p{N}])(${[...new Set([...AMBIGUOUS_WORDS, ...extra])].sort((a, b) => b.length - a.length).map(escRe).join("|")})(?![\\p{L}\\p{N}])`, "iu");
// scopeParse: every entry of a scope section (the shell freeze reads it the same way). A bullet with backticks gives each backticked token (commas split),
// without backticks every word; each word must look like a path or glob. What cannot be read is returned in `bad` (never dropped silently).
const TOKEN_BAD = /[\s()<>|;{}"'$&\\]/, PATH_LIKE = /[\]\[/*?]|\.[A-Za-z0-9]/;
export function scopeParse(lines) {
  const entries = [], bad = [], prose = [];
  const emit = (t0, ticked) => {
    const t = t0.trim().replace(/[,;:]+$/, "");
    if (!t) return;
    if (TOKEN_BAD.test(t) || /^[./]+$/.test(t) || (!ticked && !PATH_LIKE.test(t))) { bad.push(t); return; }
    entries.push(t.replace(/^\.\//, "").replace(/^\//, ""));
  };
  for (const raw of lines || []) {
    const line = raw.replace(/\r/g, "");
    if (!line.trim()) continue;
    const m = /^\s*(?:[-*]|\d+[.)])\s+(.*?)\s*$/.exec(line);
    const text = m ? m[1] : line.trim();
    if (text.toLowerCase() === "none") continue;
    if (!m) { prose.push(text.slice(0, 60)); continue; }
    if (text.includes("`")) { for (const b of text.matchAll(/`([^`]*)`/g)) for (const part of b[1].split(",")) emit(part, true); }
    else for (const w of text.split(/[\s,]+/)) emit(w, false);
  }
  return { entries, bad, prose };
}
export const scopeEntries = (lines) => scopeParse(lines).entries;
// a heading with trailing text ("Forbidden scope (do not touch)") and any letter case is the section too
export function scopeBody(secs, name) {
  const want = name.toLowerCase(), out = [];
  for (const [h, body] of secs) { const lh = h.trim().toLowerCase(); if (lh === want || (lh.startsWith(want) && !/[a-z0-9]/.test(lh[want.length] || ""))) out.push(...body); }
  return out;
}
export function validateOptionalFields(meta, t, errors, warnings, opts = {}) {
  if ("priority" in meta && !PRIORITIES.includes(meta.priority)) errors.push(`front matter priority must be one of ${PRIORITIES.join("|")}`);
  if ("origin" in meta) {
    if (!/^(prd:[a-z0-9][a-z0-9-]*|[A-Za-z0-9][A-Za-z0-9._-]*)$/.test(meta.origin)) errors.push("front matter origin must be the source task's id or `prd:<slug>`");
    else if (!meta.origin.startsWith("prd:") && opts.tasksDirs?.length) {
      if (!knownIds(opts.tasksDirs).has2(meta.origin)) errors.push(`origin "${meta.origin}" matches no task in ${opts.tasksDirs.join(", ")}`);
      else if (!opts.tasksDirs.some((d) => { try { return readFileSync(join(d, "links.tsv"), "utf8").split("\n").some((r) => r.split("\t")[0] === meta.origin && r.split("\t")[1] === t.id); } catch { return false; } }))
        warnings.push(`origin ${meta.origin} has no back link to ${t.id} in links.tsv (link-origin.mjs writes both directions)`);
    }
  }
  for (const name of SCOPE_SECTIONS) {
    const body = scopeBody(t.secs, name);
    if (!body.some((l) => l.trim())) continue;
    const { entries, bad, prose } = scopeParse(body);
    if (bad.length || (entries.length && prose.length)) errors.push(`section "## ${name}" has an entry that is not a path or glob: "${bad[0] ?? prose[0]}". Write one path, folder or glob per bullet, each in backticks, e.g. - \`src/billing/\` or - \`**/*.sql\` (several per bullet are fine)`);
    else if (entries.length === 0) errors.push(`section "## ${name}" lists no path (one bullet per file, folder or glob, or remove the section)`);
  }
  if (t.secs.get("Completion response") && !t.secs.get("Completion response").some((l) => l.trim())) errors.push('section "## Completion response" is empty (describe the final summary you want, or remove the section)');
}

// ---- templates (D25) ----
const FIELDS = ["title", "goal", "context", "acceptance_criteria", "out_of_scope", "constraints", "risks", "suggested_class", "verification_commands", "test_exceptions", "labels", "components"];
const ALWAYS_REQUIRED = ["goal", "acceptance_criteria", "out_of_scope", "constraints", "risks"];
// Optional section (A294): a template may carry it, an export or an import without it is complete (unless the template lists it under required:).
const OPTIONAL_FIELDS = ["test_exceptions"];
// The template's own one-line `<!-- Optional ... -->` comment is not a line of the section.
const dropComments = (body) => body.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l)).filter((l) => !/^[ \t]*<!--.*-->[ \t]*$/.test(l)).join("\n").trim();

export function parseTemplate(text) {
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  const required = [];
  let body = text;
  if (fm) {
    body = text.slice(fm[0].length);
    for (const l of fm[1].split("\n")) {
      const m = /^required:\s*(.*)$/.exec(l);
      if (m) required.push(...m[1].split(/[\s,]+/).filter(Boolean));
    }
  }
  const out = [];
  let cur = null;
  for (const line of body.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) { cur = { heading: h[1], field: null }; out.push(cur); continue; }
    const p = /\{\{(\w+)\}\}/.exec(line);
    if (p && cur && !cur.field) cur.field = p[1];
  }
  const unknown = out.filter((s) => s.field && !FIELDS.includes(s.field) && !s.field.startsWith("x_")).map((s) => s.field);
  return { sections: out.filter((s) => s.field), required, unknown };
}

const norm = (s) => s.toLowerCase().replace(/^h[1-6]\.\s*/, "").replace(/[#*_:`]/g, "").replace(/\s+/g, " ").trim();

// Splits external text into heading -> body, tolerating `#`, `h2.` and `*bold*` headings.
function splitExternal(text) {
  const map = new Map();
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const h = /^(?:#{1,6}\s+(.+)|h[1-6]\.\s*(.+)|\*\*?([^*]+)\*\*?:?)$/.exec(line.trim());
    if (h) { cur = norm(h[1] || h[2] || h[3]); if (!map.has(cur)) map.set(cur, []); continue; }
    if (cur) map.get(cur).push(line);
  }
  return map;
}

export function importIssue(text, template) {
  const ext = splitExternal(text);
  const fields = {}, custom = {}, missing = [];
  for (const s of template.sections) {
    let body = (ext.get(norm(s.heading)) || []).join("\n").trim();
    if (s.field === "test_exceptions") body = dropComments(body);
    const isCustom = s.field.startsWith("x_");
    const req = template.required.includes(s.field) || ALWAYS_REQUIRED.includes(s.field);
    if (body) (isCustom ? custom : fields)[s.field] = body;
    else if (req) missing.push(s.field);
  }
  return { fields, custom, missing };
}

export function checkExport(text, template) {
  const ext = splitExternal(text);
  return template.sections.filter((s) => !(OPTIONAL_FIELDS.includes(s.field) && !template.required.includes(s.field)) && !(ext.get(norm(s.heading)) || []).join("").trim()).map((s) => `section "${s.heading}" is missing or empty`);
}

export function resolveTemplate(target, root) {
  const user = join(root, ".agents", "templates", "tasks", `${target}.md`);
  if (existsSync(user)) return user;
  return join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "templates", `${target}.md`);
}

// product.vague_words from the nearest .agents/config.yaml above the task (the same key product-spec reads).
function configVagueWords(from) {
  for (let d = dirname(from), i = 0; i < 8; d = dirname(d), i++) {
    const c = join(d, ".agents", "config.yaml");
    if (!existsSync(c)) continue;
    let inBlock = false;
    for (const l of readFileSync(c, "utf8").split(/\r?\n/)) {
      if (/^\S/.test(l)) { inBlock = /^product:\s*(#.*)?$/.test(l); continue; }
      const m = inBlock && /^  vague_words:\s*(.*?)\s*$/.exec(l);
      if (m) return m[1].replace(/\s+#.*$/, "").replace(/^"(.*)"$/, "$1").split(",").map((w) => w.trim()).filter(Boolean);
    }
    return [];
  }
  return [];
}

// A427 (issue #427): the tracker of the project that holds FROM, when its tasks.adapter is one: its issue ids, read through the project's control plane (`cli task-adapter
// <adapter> list`, read only). The project is the git top level of FROM's folder, never a folder above it (fix round 1: a planted `/tmp/.agents` is never run); outside a
// git checkout there is no tracker lookup. An unreadable tracker is an error that names the cause, never an empty list.
const TRACKERS = ["github", "gitlab", "jira", "linear", "mcp"];
/** The first of PATHS owned by another user or writable by everyone ('' none); not judged on Windows, where the uid means nothing. @param {string[]} paths */
function foreignOrWritable(paths) {
  if (process.platform === "win32" || typeof process.getuid !== "function") return "";
  const me = process.getuid();
  for (const p of paths) {
    let st;
    try { st = statSync(p); } catch { return p; }
    if (st.uid !== me || (st.mode & 0o002) !== 0) return p;
  }
  return "";
}
export function trackerOf(from0) {
  let from;
  try { from = realpathSync(from0); } catch { return null; }
  // the git top level of the file's folder, as git itself finds it: git rejects a planted empty `.git` folder or a `.git` file naming no repository, and (by default) a
  // repository another user owns (security round 2). No top level: no tracker lookup.
  const here = dirname(from);
  let d = "";
  try {
    const g = spawnSync(programOf("git", here), gitArgs(here, ["rev-parse", "--show-toplevel"]), { env: gitEnv(), cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30000 });
    d = g.status === 0 ? g.stdout.replace(/\r?\n$/, "") : "";
  } catch { d = ""; }
  if (d === "") return null;
  try { d = realpathSync(d); } catch { return null; }
  if (from !== d && !from.startsWith(d.endsWith(sep) ? d : d + sep)) return null;
  const c = join(d, ".agents", "config.yaml");
  if (!existsSync(c)) return null;
  let inBlock = false, adapter = null;
  for (const l of readFileSync(c, "utf8").split(/\r?\n/)) {
    if (/^\S/.test(l)) { inBlock = /^tasks:\s*(#.*)?$/.test(l); continue; }
    const m = inBlock && /^  adapter:\s*(.*?)\s*$/.exec(l);
    if (m) adapter = m[1].replace(/\s+#.*$/, "").replace(/^"(.*)"$/, "$1");
  }
  if (!TRACKERS.includes(adapter)) return null;
  if (adapter !== "github") return { name: adapter, ids: new Set(), error: `the ${adapter} adapter has no \`list\` operation (limits A427.1)` };
  const core = join(d, ".agents", "scripts", "proofline-core.mjs");
  if (!existsSync(core)) return { name: adapter, ids: new Set(), error: `the ${adapter} tracker cannot be read: proofline's control plane is not installed (no .agents/scripts/proofline-core.mjs)` };
  const unsafe = foreignOrWritable([d, core]);
  if (unsafe) return { name: adapter, ids: new Set(), error: `the ${adapter} tracker is not read: ${unsafe} is owned by another user or writable by everyone, so its control plane is not run` };
  const r = spawnSync(programOf(process.execPath, d), [core, "cli", "task-adapter", adapter, "list"], { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30, timeout: 300000 });
  let list = null;
  try { list = r.status === 0 ? JSON.parse(r.stdout) : null; } catch { list = null; }
  if (!Array.isArray(list)) return { name: adapter, ids: new Set(), error: `the ${adapter} tracker could not be read: ${(r.stderr || "").trim().split(/\r?\n/).filter(Boolean).pop() || "its issue list is not readable data"}` };
  return { name: adapter, ids: new Set(list.map((x) => String(x?.id ?? ""))), error: "" };
}

function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const read = (p) => { try { return readFileSync(p, "utf8"); } catch (e) { console.error(`cannot read ${p}: ${e.message}`); process.exit(2); } };
  if (argv.includes("--resolve-template")) {
    const p = resolveTemplate(opt("--resolve-template"), resolve(opt("--root") || "."));
    if (!existsSync(p)) { console.error("no template for target"); return 2; }
    console.log(p); return 0;
  }
  if (argv.includes("--check-deps")) {
    const dir = opt("--check-deps");
    if (!dir) { console.error("usage: validate-task.mjs --check-deps DIR [--json]"); return 2; }
    const r = checkDeps(resolve(dir));
    if (argv.includes("--json")) console.log(JSON.stringify(r, null, 2));
    else { r.edges.forEach(([a, b]) => console.log(`${a} -> ${b}`)); r.errors.forEach((e) => console.error(`error: ${e}`)); }
    return r.ok ? 0 : 1;
  }
  if (argv.includes("--import") || argv.includes("--check-export")) {
    if (!opt("--template")) { console.error("--template required"); return 2; }
    const tpl = parseTemplate(read(opt("--template")));
    if (argv.includes("--import")) {
      const r = importIssue(read(opt("--import")), tpl);
      console.log(JSON.stringify(r, null, 2));
      return r.missing.length ? 1 : 0;
    }
    const errs = checkExport(read(opt("--check-export")), tpl);
    errs.forEach((e) => console.error(e));
    return errs.length ? 1 : 0;
  }
  const file = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--tasks-dir");
  if (!file) { console.error("usage: validate-task.mjs TASK.md [--json]"); return 2; }
  const td = opt("--tasks-dir");
  const own = dirname(resolve(file));
  const tasksDirs = td ? [resolve(td)] : [own, dirname(own)];
  const text = read(file);
  // the tracker is asked only when no DIR is given and the task names depends_on ids (A427)
  const tracker = td ? null : () => trackerOf(resolve(file));
  const r = validate(text, { bytes: (() => { try { return readFileSync(file, "latin1"); } catch { return undefined; } })(), tasksDirs, tracker, vagueWords: configVagueWords(resolve(file)), fileName: basename(file), prdDeferred: (slug) => prdDeferred(own, slug) });
  if (argv.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else { r.errors.forEach((e) => console.error(`error: ${e}`)); r.warnings.forEach((w) => console.error(`warning: ${w}`)); }
  return r.valid ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));

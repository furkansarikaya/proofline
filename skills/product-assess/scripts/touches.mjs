// `touches:` on a decision line (A462, issue 485): an answered proposal or a decision that changes what an EARLIER document of the same slug says names the lines it changes,
// and the check says when one of them does not exist (a finding) or was not edited after the decision (a notice). One copy per product skill that checks decision lines
// (product-discovery, product-assess), byte-identical (tests/shared/check-shared.mjs): a skill is installed alone and shares no file.
//
// Syntax. A list line `- RP-<n> ...` or `- DEC-<n> ...` ends with the field `touches: <FILE>#<ID>[, <FILE>#<ID> ...]`: the LAST `touches:` of the line that stands after a blank
//   and outside "double", curly or angle quotes and `code`; the rest of the line is the list (so a quoted reason "it touches: everything" is not read). A `touches:` glued to the
//   token before it (`"x"touches:`) is a `touches-unresolved` finding that says so.
//   <FILE> is a file name of the slug's folder, never a path: `[A-Za-z0-9][A-Za-z0-9._-]*.md`, no `/` or `\`, so no name leaves the folder; the file is a regular file there (not a link).
//   <ID> is an id the way the product documents define one: a line `- <ID>` or `### <ID>` (leading blanks allowed) followed by a blank, `:` or the end of the line, outside code
//   fences and comments, `<ID>` being 1 to 4 capitals, `-`, digits and an optional `.<digits>` (C-9, SQ-2, INT-1, AS-3, DEC-1, FR-2, NFR-1, US-1, AC-1.2). The id resolves when exactly
//   one line of the file defines it; its TEXT is that line and its indented continuation lines (blank lines and the next definition end it), trailing blanks and line ends ignored.
// Rules. `touches-unresolved` (a finding, exit 1): an entry that is not `<FILE>#<ID>`, a file that is not in the folder, an id the file does not define, or defines twice, a glued field.
//   `touches-unchanged` (a NOTICE: printed and listed, the exit code does not change; the earlier document may belong to another skill and its edit is the user's decision): the id's
//   text now equals its text BEFORE the entry was recorded. Recorded, per ENTRY = the oldest commit (`git log --reverse` of the decision's own file) whose version of that file has a
//   line with the same RP-n/DEC-n id whose `touches:` list names that entry; "before" = that commit's first parent (a root commit has none: the text was written with the decision,
//   so it counts as changed). An entry no commit holds yet is compared with HEAD. Without git (no repository, no git, no commit) the check cannot tell: a note. A line without
//   `touches:` is not read. Git is only read (rev-parse, log, cat-file --batch: one log and one batch per file and run), through safegit.mjs.
import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { programOf } from "./winprog.mjs";
import { gitArgs, gitEnv } from "./safegit.mjs";

export const TOUCH_ENTRY = /^([A-Za-z0-9][A-Za-z0-9._-]*\.md)#([A-Z]{1,4}-\d+(?:\.\d+)?)$/;
const DECISION_LINE = /^[ \t]*[-*][ \t]+((?:RP|DEC)-\d+)(?=[ \t:]|$)/;
const DEFINES = /^[ \t]*(?:[-*][ \t]+|###[ \t]+)([A-Z]{1,4}-\d+(?:\.\d+)?)(?=[ \t:]|$)/;
const noComments = (s) => s.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ""));

// The lines of TEXT outside code fences and comments: [{ line, text }] (the others are blank, so line numbers stay).
function codeFree(text) {
  let fence = false;
  return noComments(text).split(/\r?\n/).map((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; return { line: i + 1, text: "" }; }
    return { line: i + 1, text: fence ? "" : raw };
  });
}

// The line with quoted parts and code blanked to NUL (same length), so a field inside them is not seen.
const masked = (line) => line.replace(/"[^"]*"|\u201c[^\u201d]*\u201d|\u00ab[^\u00bb]*\u00bb|`[^`]*`/g, (m) => "\0".repeat(m.length));

/** The `touches:` field of a line: null without one, `{ glued: true }` for a field glued to the token before it, else `{ list: [{ raw, file, id }] }` (file and id null for an
 * entry that is not `<FILE>#<ID>`). @param {string} line */
export function touchesOf(line) {
  const m = masked(line);
  if (/[^\s\p{L}\p{N}]touches:/iu.test(m)) return { glued: true };
  const at = [...m.matchAll(/(?<=\s)touches:/gi)].pop();
  if (!at) return null;
  const value = line.slice(at.index + "touches:".length).trim();
  return { list: value.split(",").map((raw) => { const e = TOUCH_ENTRY.exec(raw.trim()); return { raw: raw.trim(), file: e ? e[1] : null, id: e ? e[2] : null }; }) };
}

/** The decision lines of TEXT that carry `touches:`: [{ line, id, list, glued }]. @param {string} text */
export function decisionLines(text) {
  const out = [];
  for (const { line, text: t } of codeFree(text)) {
    const d = DECISION_LINE.exec(t);
    const f = d ? touchesOf(t) : null;
    if (d && f) out.push({ line, id: d[1], list: f.list ?? [], glued: !!f.glued });
  }
  return out;
}

/** The text of ID in TEXT, or null when no line or more than one line defines it. @param {string | null} text @param {string} id */
export function idText(text, id) {
  if (text === null) return null;
  const lines = codeFree(text);
  const at = lines.filter((l) => DEFINES.exec(l.text)?.[1] === id);
  if (at.length !== 1) return null;
  const out = [lines[at[0].line - 1].text.replace(/[ \t]+$/, "")];
  for (let i = at[0].line; i < lines.length && /^[ \t]+\S/.test(lines[i].text) && !DEFINES.test(lines[i].text); i++) out.push(lines[i].text.replace(/[ \t]+$/, ""));
  return out.join("\n");
}

// One read-only git call in DIR: stdout (a Buffer with INPUT, else text), or null when git fails or cannot start.
function git(dir, args, input) {
  try {
    const r = spawnSync(programOf("git", dir), gitArgs(dir, args), { encoding: input === undefined ? "utf8" : "buffer", input, env: gitEnv(), stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"], maxBuffer: 1 << 28 });
    return r.status === 0 ? r.stdout : null;
  } catch { return null; }
}

// `cat-file --batch` output: Map spec -> text (null for a missing object).
function parseBatch(specs, buf) {
  const out = new Map();
  let p = 0;
  for (const spec of specs) {
    const nl = buf.indexOf(10, p);
    if (nl < 0) break;
    const head = buf.toString("utf8", p, nl).split(" ");
    p = nl + 1;
    if (head.length !== 3 || !/^\d+$/.test(head[2])) { out.set(spec, null); continue; }
    const size = Number(head[2]);
    out.set(spec, head[1] === "blob" ? buf.toString("utf8", p, p + size) : null);
    p += size + 1;
  }
  return out;
}

// The git history of the folder DIR, or { why } when there is none to read. Each file's log and versions are read once per run.
function history(dir) {
  if (git(dir, ["rev-parse", "--is-inside-work-tree"])?.trim() !== "true") return { why: "not a git repository, or git cannot be started" };
  if (git(dir, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]) === null) return { why: "the repository has no commit yet" };
  const prefix = (git(dir, ["rev-parse", "--show-prefix"]) ?? "").replace(/\r?\n$/, "");
  const blobs = new Map(), logs = new Map(), parsed = new Map();
  const fetch = (pairs) => {
    const specs = [...new Set(pairs.map(([rev, name]) => `${rev}:${prefix}${name}`))].filter((x) => !blobs.has(x));
    if (!specs.length) return;
    const raw = git(dir, ["cat-file", "--batch"], Buffer.from(`${specs.join("\n")}\n`, "utf8"));
    const got = raw === null ? new Map() : parseBatch(specs, raw);
    for (const x of specs) blobs.set(x, got.get(x) ?? null);
  };
  const blob = (rev, name) => { fetch([[rev, name]]); return blobs.get(`${rev}:${prefix}${name}`); };
  const revs = (name) => {
    if (!logs.has(name)) {
      const list = (git(dir, ["log", "--reverse", "--format=%H", "--", name]) || "").split(/\r?\n/).filter(Boolean);
      fetch(list.map((rev) => [rev, name]));
      logs.set(name, list);
    }
    return logs.get(name);
  };
  const linesAt = (rev, name) => { const k = `${rev}:${name}`; if (!parsed.has(k)) { const t = blob(rev, name); parsed.set(k, t === null ? [] : decisionLines(t)); } return parsed.get(k); };
  // the revision an ENTRY of the decision line ID of SRC is compared against: the parent of the oldest commit whose line ID names the entry, HEAD when none does, null for a root commit
  const baseOf = (src, id, raw) => {
    for (const rev of revs(src)) {
      if (linesAt(rev, src).some((d) => d.id === id && d.list.some((e) => e.raw === raw))) return git(dir, ["rev-parse", "--verify", "-q", `${rev}^1`])?.trim() || null;
    }
    return "HEAD";
  };
  return { blob, baseOf };
}

/**
 * The `touches:` results of the decision lines in SOURCES (files of the slug folder DIR): findings (touches-unresolved), notices (touches-unchanged, never a failure) and notes
 * (git cannot tell), each finding and notice `{ file, line, id, rule, message }`. @param {string} dir @param {{ name: string, text: string }[]} sources
 */
export function checkTouches(dir, sources) {
  const findings = [], notices = [], notes = [];
  let names = [];
  try { names = readdirSync(dir); } catch { /* no folder: every file is missing */ }
  const isFile = (n) => { try { return lstatSync(join(dir, n)).isFile(); } catch { return false; } };
  const current = new Map();
  const textOf = (n) => { if (!current.has(n)) current.set(n, sources.find((s) => s.name === n)?.text ?? readText(dir, n)); return current.get(n); };
  let hist;
  for (const src of sources) {
    for (const d of decisionLines(src.text)) {
      const item = (rule, message) => ({ file: src.name, line: d.line, id: d.id, rule, message: `${src.name}:${d.line} ${d.id}: ${message}` });
      const add = (rule, message) => findings.push(item(rule, message));
      if (d.glued) { add("touches-unresolved", "`touches:` is glued to the text before it; the field is the last part of the line, after a blank: `... touches: <FILE>.md#<ID>`"); continue; }
      const ok = [];
      for (const e of d.list) {
        if (!e.file) { add("touches-unresolved", `"${e.raw}" is not \`<FILE>.md#<ID>\` (a file name of the slug's folder, no path, and an id it defines)`); continue; }
        if (!names.includes(e.file) || !isFile(e.file)) { add("touches-unresolved", `${e.raw}: ${e.file} is not a file of the slug's folder`); continue; }
        if (idText(textOf(e.file), e.id) === null) { add("touches-unresolved", `${e.raw}: ${e.file} has no line \`- ${e.id} \` (or \`### ${e.id}\`), or more than one`); continue; }
        ok.push(e);
      }
      if (!ok.length) continue;
      hist ??= history(dir);
      if ("why" in hist) { notes.push(`${src.name}:${d.line} ${d.id}: cannot tell whether ${ok.map((e) => e.raw).join(", ")} changed since the decision: ${hist.why}`); continue; }
      for (const e of ok) {
        const base = hist.baseOf(src.name, d.id, e.raw);
        const before = base === null ? null : idText(hist.blob(base, e.file), e.id);
        if (before !== null && before === idText(textOf(e.file), e.id)) notices.push(item("touches-unchanged", `${e.raw} still says what it said before the decision was recorded: show the user the line and the change the answer asks for; the skill that owns ${e.file} edits it after the user agrees (or remove ${e.raw} from touches:)`));
      }
    }
  }
  return { findings, notices, notes };
}

// The text of NAME in DIR, or null when it is not a regular file there.
function readText(dir, name) {
  try { return lstatSync(join(dir, name)).isFile() ? readFileSync(join(dir, name), "utf8") : null; } catch { return null; }
}

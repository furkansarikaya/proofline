#!/usr/bin/env node
// Coverage of a PRD by tasks (references/PRD-FORMAT.md#coverage): every FR-n and NFR-n is covered by an acceptance
// criterion of a task (`Covers:` marker, task front matter `prd: <slug>`) or listed under `## Deferred` with a reason.
//   node check-coverage.mjs <PRD.md|slug> [--tasks-dir DIR] [--diff] [--json] [--root DIR]
// DIR defaults to config tasks.dir (.agents/tasks); its lifecycle folders are read too. Read-only.
// A427: with config tasks.adapter github, gitlab, jira, linear or mcp and no --tasks-dir, the tasks are the tracker's issues, read through the project's control plane
// (`node .agents/scripts/proofline-core.mjs cli task-adapter <adapter> list`); an issue belongs to the PRD when a `PRD: <slug>` or `prd: <slug>` line, or a `Source:` line
// that names `PRD <slug>`, names it. A tracker that cannot be read is exit 2 with the cause, and no requirement is judged. Nothing is written in the project.
// A461: an open task whose `prd_sha256:` (written by task-author's split) differs from the PRD now is a notice, `task <id> was split from an older PRD`; with --diff it
// names the FR/NFR/story criterion ids whose text changed since, from the PRD file's git history (git is only read: log and cat-file). The notice never changes the exit code.
// Exit 0: every requirement covered or deferred. 1: a gap or a Covers id the PRD does not have. 2: usage error or an unreadable tracker.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configValue, idKey, parsePrd, resolvePrd, tasksDir } from "./check-prd.mjs";
import { programOf } from "./winprog.mjs";
import { gitArgs, gitEnv } from "./safegit.mjs";

export const COVERS = /\bCovers:\s*([A-Za-z]+-\d+(?:\s*,\s*[A-Za-z]+-\d+)*)\s*\.?\s*$/;
/** The tracker adapters whose tasks live in issues (A427). */
export const TRACKERS = ["github", "gitlab", "jira", "linear", "mcp"];

// A461: what a split records of the PRD it split. The text is normalised before it is hashed, so a checkout's line endings (CRLF on Windows), a byte order mark,
// trailing blanks of a line and blank lines at the end do not make a task look stale; every other character counts. A copy of task-author's link-origin.mjs function,
// equal to it (tests/skills/product-spec.test.mjs compares the two): a skill is installed alone.
export function prdSha256(text) {
  const norm = String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, "")).join("\n").replace(/\n*$/, "\n");
  return createHash("sha256").update(norm, "utf8").digest("hex");
}
const SHA = /^[0-9a-f]{64}$/;
/**
 * A461 review: the recorded hash of a task from the raw values of its `prd_sha256` lines: { hash } (one line, exactly 64 lower-case hex digits, no quotes), { hash: null }
 * (no line) or { hash: null, bad: true } (a value of another form, or the key twice): a malformed hash is said, never read as "no hash". @param {string[]} values
 */
export function recordedHash(values) {
  if (!values.length) return { hash: null, bad: false };
  return values.length === 1 && SHA.test(values[0]) ? { hash: values[0], bad: false } : { hash: null, bad: true };
}

// Front matter right after the `# Task:` line (or leading), flat `key: value` lines; `raw` holds every value of each key as written (quotes kept).
function frontMatter(text) {
  const m = /^(?:# Task:[^\n]*\r?\n(?:[ \t]*\r?\n)*(?:\*\*Status:\*\*[^\n]*\r?\n(?:[ \t]*\r?\n)*)?)?---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  const meta = {}, raw = {};
  for (const l of (m?.[1] || "").split(/\r?\n/)) { const kv = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*$/.exec(l); if (kv) { meta[kv[1]] = kv[2].replace(/^(["'])(.*)\1$/, "$2"); (raw[kv[1]] ??= []).push(kv[2]); } }
  return { meta, raw };
}

// The acceptance criteria of a task text with the requirement ids each covers. A427: the ids come only from a line of the criterion (its first line or a continuation
// line) that ENDS with `Covers: <id>, <id>`; a sentence that only mentions the marker is prose.
export function criteria(text) {
  const acs = [];
  let inAc = false, fence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const h = /^#{2,3} (.+?)\s*$/.exec(line);
    if (h) { inAc = h[1] === "Acceptance criteria"; continue; }
    if (!inAc) continue;
    const m = /^(?:[-*]\s+)?(?:\[[ xX]\]\s+)?AC-(\d+):\s*(.*)$/.exec(line);
    if (m) acs.push({ ac: `AC-${m[1]}`, text: m[2].trim(), lines: [m[2].trim()] });
    else if (acs.length && /^\s+\S/.test(line)) { acs[acs.length - 1].text += " " + line.trim(); acs[acs.length - 1].lines.push(line.trim()); }
  }
  for (const a of acs) { a.covers = a.lines.flatMap((l) => { const c = COVERS.exec(l); return c ? c[1].split(/\s*,\s*/) : []; }); delete a.lines; }
  return acs;
}

// One task file: id, prd slug, the recorded PRD hash (A461), whether it is done (in the `done` lifecycle folder or `**Status:** done`), and its acceptance criteria
// with the requirement ids each covers.
export function parseTaskFile(file) {
  const text = readFileSync(file, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const id = /^# Task: (\S+)/m.exec(text)?.[1] || basename(file, ".md");
  const { meta, raw } = frontMatter(text);
  const h = recordedHash(raw.prd_sha256 || []);
  return { id, file, prd: meta.prd || null, prdSha256: h.hash, badHash: h.bad, done: basename(dirname(file)) === "done" || /^\*\*Status:\*\*\s*done\s*$/m.test(text), acs: criteria(text) };
}

// A427: the PRDs an issue names (the user's three forms): a `PRD: <slug>` line, a `prd: <slug>` field, a `Source:` line in which `PRD <slug>` appears. Code fences
// and HTML comments are not read.
export function prdsOfIssue(body) {
  const out = new Set();
  let fence = false;
  for (const line of String(body).replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const field = /^\s*(?:[-*]\s+)?(?:\*\*)?prd:(?:\*\*)?\s*`?([a-z0-9][a-z0-9-]*)`?\s*\.?\s*$/i.exec(line);
    if (field) out.add(field[1].toLowerCase());
    if (/^\s*(?:[-*]\s+)?(?:\*\*)?Source:/i.test(line)) for (const m of line.matchAll(/\bPRD\s+`?([a-z0-9][a-z0-9-]*)`?/gi)) out.add(m[1].toLowerCase());
  }
  return [...out];
}

/** The project's tracker adapter (A427) or null (markdown, a project's own adapter). @param {string} root */
export function trackerAdapter(root) {
  const a = configValue(root, "tasks", "adapter");
  return a !== null && TRACKERS.includes(a) ? a : null;
}

/**
 * Every issue of the project's tracker, through its control plane (A427): [{ id, title, state, url, body }]. Throws an Error naming the cause when the tracker cannot be
 * read (no control plane, the adapter failed, unreadable data): the caller judges nothing then. @param {string} root @param {string} adapter
 */
export function readTracker(root, adapter) {
  if (adapter !== "github") throw new Error(`the ${adapter} tracker cannot be read: the ${adapter} adapter has no \`list\` operation (limits A427.1)`);
  const core = join(root, ".agents", "scripts", "proofline-core.mjs");
  if (!existsSync(core)) throw new Error(`the ${adapter} tracker cannot be read: proofline's control plane is not installed here (no .agents/scripts/proofline-core.mjs)`);
  const r = spawnSync(programOf(process.execPath, root), [core, "cli", "task-adapter", adapter, "list"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30, timeout: 300000 });
  const why = () => (r.stderr || "").trim().split(/\r?\n/).filter(Boolean).pop() || (r.error ? r.error.message : `exit ${r.status}`);
  if (r.status !== 0) throw new Error(`the ${adapter} tracker could not be read: ${why()}`);
  let list;
  try { list = JSON.parse(r.stdout); } catch { list = null; }
  if (!Array.isArray(list) || list.some((x) => !x || typeof x.id !== "string" || typeof x.body !== "string")) throw new Error(`the ${adapter} tracker could not be read: its issue list is not readable data`);
  return list;
}

// A461: the `prd_sha256: <hex>` line of an issue body (the split writes it as a plain line beside the `prd:` line), outside code fences and comments, read as recordedHash
// reads the front matter: one line with exactly the hex value, else a malformed hash. { hash, bad }
export function hashOfIssue(body) {
  let fence = false;
  const values = [];
  for (const line of String(body).replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    const m = !fence && /^\s*(?:[-*]\s+)?(?:\*\*)?prd_sha256:(?:\*\*)?\s*(.*?)\s*$/.exec(line);
    if (m) values.push(m[1]);
  }
  return recordedHash(values);
}

// One issue of the tracker as a task: its PRDs from the three forms, the recorded PRD hash, done when the tracker says closed or done, its criteria from the body (A427).
export function issueTask(x) {
  const prds = prdsOfIssue(x.body);
  const h = hashOfIssue(x.body);
  return { id: x.id, file: null, source: x.url || x.id, prd: prds[0] || null, prds, prdSha256: h.hash, badHash: h.bad, done: /^(closed|done)$/i.test(String(x.state || "")), acs: criteria(x.body.replace(/<!--[\s\S]*?-->/g, "")) };
}

// The tasks of the tracker: one per issue (A427).
export function trackerTasks(root, adapter) {
  return readTracker(root, adapter).map(issueTask);
}

/** Does the task belong to the PRD of SLUG? @param {{ prd: string | null, prds?: string[] }} t @param {string} slug */
export const belongs = (t, slug) => (t.prds ? t.prds.includes(slug) : t.prd === slug);

// Task files under DIR: DIR/*.md, DIR/<lifecycle or id>/*.md (TASK.md included).
export function taskFiles(dir) {
  const out = [];
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names.sort()) {
    const f = join(dir, n);
    let st; try { st = statSync(f); } catch { continue; }
    if (st.isFile() && n.endsWith(".md")) out.push(f);
    else if (st.isDirectory()) for (const c of readdirSync(f).sort()) if (c.endsWith(".md") && statSync(join(f, c)).isFile()) out.push(join(f, c));
  }
  return out;
}

export function coverage(prdFile, dirs, extra = []) {
  const slug = basename(dirname(prdFile));
  const p = parsePrd(readFileSync(prdFile, "utf8"));
  const ids = p.reqs.filter((r) => r.id).map((r) => r.id);
  const tasks = [...dirs.flatMap(taskFiles).map(parseTaskFile), ...extra].filter((t) => belongs(t, slug));
  const links = new Map(ids.map((id) => [idKey(id), []]));
  const unknown = [];
  for (const t of tasks) for (const a of t.acs) for (const c of a.covers) {
    if (links.has(idKey(c))) links.get(idKey(c)).push({ task: t.id, ac: a.ac, file: t.file });
    else unknown.push({ task: t.id, ac: a.ac, id: c });
  }
  const deferred = new Map(p.deferred.filter((d) => d.id && d.reason).map((d) => [idKey(d.id), d.reason]));
  const requirements = ids.map((id) => ({ id, tasks: links.get(idKey(id)), deferred: deferred.get(idKey(id)) || null }));
  const gaps = requirements.filter((r) => !r.tasks.length && !r.deferred).map((r) => r.id);
  return { slug, complete: gaps.length === 0 && unknown.length === 0, gaps, unknown, requirements, tasks: tasks.map((t) => t.id), stale: staleTasks(prdFile, tasks) };
}

// ---- A461 (issue 483): a PRD edited after the split ----------------------------------------------------------------------------------------------------------------

/**
 * The open tasks of the PRD whose recorded hash differs from its text now: [{ task, recorded, current }], and those whose `prd_sha256` is malformed or twice: [{ task,
 * malformed: true }], in the given order, a task once. A task without a hash (split before A461, or by hand), a done one, and one whose hash belongs to another PRD (the first
 * it names) are left out. Read only. @param {string} prdFile @param {any[]} tasks
 */
export function staleTasks(prdFile, tasks) {
  const slug = basename(dirname(prdFile));
  const current = prdSha256(readFileSync(prdFile, "utf8"));
  const seen = new Set();
  const out = [];
  for (const t of tasks) {
    if (!(t.prdSha256 || t.badHash) || t.done || seen.has(t.id) || (t.prds ? t.prds[0] : t.prd) !== slug || t.prdSha256 === current) continue;
    seen.add(t.id);
    out.push(t.badHash ? { task: t.id, malformed: true } : { task: t.id, recorded: t.prdSha256, current });
  }
  return out;
}

/** The notice line of one staleTasks entry (without the --diff part). @param {{ task: string, malformed?: boolean }} s */
export const noticeOf = (s) => (s.malformed ? `task ${s.task}: prd_sha256 is not a sha256 (64 lower-case hex digits)` : `task ${s.task} was split from an older PRD`);

// git, read only, started through programOf of winprog.mjs (A270) with the hardened settings and environment of safegit.mjs (the repository's configuration starts no program). null when it cannot run.
const gitRead = (dir, args) => {
  try {
    const r = spawnSync(programOf("git", dir), gitArgs(dir, args), { env: gitEnv(), encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"], timeout: 60000 });
    return r.status === 0 && !r.error ? r.stdout : null;
  } catch { return null; }
};
/** How far back the PRD's history is searched for the recorded version (commits that changed the file). */
export const HISTORY = 200;

/** The text of the PRD version whose hash is RECORDED, from the last HISTORY commits that changed the file: { text } or { text: null }. @param {string} prdFile @param {string} recorded */
export function recordedText(prdFile, recorded) {
  const dir = dirname(prdFile), name = basename(prdFile);
  const log = gitRead(dir, ["log", "-n", String(HISTORY), "--format=%H", "--", name]);
  for (const sha of (log || "").split(/\r?\n/).filter((x) => /^[0-9a-f]{40,64}$/.test(x))) {
    const text = gitRead(dir, ["cat-file", "blob", `${sha}:./${name}`]);
    if (text !== null && prdSha256(text) === recorded) return { text };
  }
  return { text: null };
}

// The ids of a PRD with their text: FR-n and NFR-n (by key), and each user story's criteria as `US-n AC-m`.
function idTexts(text) {
  const p = parsePrd(text);
  const m = new Map();
  for (const r of p.reqs) if (r.id) m.set(idKey(r.id), { id: r.id, text: r.text.trim() });
  for (const s of p.stories) for (const a of s.acs) if (a.id) m.set(`${s.id || s.title} ${a.id}`, { id: `${s.id || s.title} ${a.id}`, text: a.text.trim() });
  return m;
}

/** The ids whose text differs between OLD and NOW, in the order of NOW and then the removed ones, each with ` (added)` or ` (removed)` when it is one. */
export function changedIds(old, now) {
  const a = idTexts(old), b = idTexts(now);
  const out = [];
  for (const [k, v] of b) if (!a.has(k)) out.push(`${v.id} (added)`); else if (a.get(k).text !== v.text) out.push(v.id);
  for (const [k, v] of a) if (!b.has(k)) out.push(`${v.id} (removed)`);
  return out;
}

function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const root = resolve(opt("--root") || ".");
  const arg = argv.find((a, i) => !a.startsWith("--") && !["--root", "--tasks-dir"].includes(argv[i - 1]));
  if (!arg) { console.error("usage: check-coverage.mjs <PRD.md|slug> [--tasks-dir DIR] [--diff] [--json] [--root DIR]"); return 2; }
  const file = resolvePrd(arg, root);
  if (!existsSync(file)) { console.error(`cannot read ${file}`); return 2; }
  const adapter = opt("--tasks-dir") ? null : trackerAdapter(root);
  const dir = resolve(root, opt("--tasks-dir") || tasksDir(root));
  let r;
  if (adapter) {
    let tasks;
    try { tasks = trackerTasks(root, adapter); } catch (e) { console.error(`check-coverage: ${e.message}; no requirement was judged`); return 2; }
    r = coverage(file, [], tasks);
  } else r = coverage(file, [dir]);
  if (argv.includes("--diff")) {
    const now = readFileSync(file, "utf8"), found = new Map();
    for (const s of r.stale) {
      if (s.malformed) continue;
      if (!found.has(s.recorded)) found.set(s.recorded, recordedText(file, s.recorded).text);
      const old = found.get(s.recorded);
      s.changed = old === null ? null : changedIds(old, now);
    }
  }
  if (argv.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else {
    for (const q of r.requirements) {
      const how = q.tasks.length ? q.tasks.map((t) => `${t.task} ${t.ac}`).join(", ") : q.deferred ? `deferred: ${q.deferred}` : "NOT COVERED: no task criterion covers it and it is not deferred";
      console.log(`${q.id}: ${how}`);
    }
    for (const u of r.unknown) console.log(`${u.task} ${u.ac}: Covers ${u.id}, which ${relative(root, file)} does not define`);
    const where = relative(root, file).split("\\").join("/");
    for (const s of r.stale) {
      const more = s.malformed || !("changed" in s) ? "" : s.changed === null ? `; the changed requirements cannot be named: the recorded version is not in the git history of ${where}`
        : `; changed since: ${s.changed.length ? s.changed.join(", ") : "no requirement text (other lines of the PRD)"}`;
      console.log(`${noticeOf(s)}${more}`);
    }
    if (!r.tasks.length) console.log(adapter ? `no issue of the ${adapter} tracker names the PRD ${r.slug} (a PRD: ${r.slug} or prd: ${r.slug} line, or a Source: line naming PRD ${r.slug})` : `no task in ${relative(root, dir).startsWith("..") ? dir : relative(root, dir) || "."} has front matter prd: ${r.slug}`);
  }
  return r.complete ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));

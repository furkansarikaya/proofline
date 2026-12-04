#!/usr/bin/env node
// Coverage of a PRD by tasks (references/PRD-FORMAT.md#coverage): every FR-n and NFR-n is covered by an acceptance
// criterion of a task (`Covers:` marker, task front matter `prd: <slug>`) or listed under `## Deferred` with a reason.
//   node check-coverage.mjs <PRD.md|slug> [--tasks-dir DIR] [--json] [--root DIR]
// DIR defaults to config tasks.dir (.agents/tasks); its lifecycle folders are read too. Read-only.
// A427: with config tasks.adapter github, gitlab, jira, linear or mcp and no --tasks-dir, the tasks are the tracker's issues, read through the project's control plane
// (`node .agents/scripts/proofline-core.mjs cli task-adapter <adapter> list`); an issue belongs to the PRD when a `PRD: <slug>` or `prd: <slug>` line, or a `Source:` line
// that names `PRD <slug>`, names it. A tracker that cannot be read is exit 2 with the cause, and no requirement is judged. Nothing is written in the project.
// Exit 0: every requirement covered or deferred. 1: a gap or a Covers id the PRD does not have. 2: usage error or an unreadable tracker.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configValue, idKey, parsePrd, resolvePrd, tasksDir } from "./check-prd.mjs";
import { programOf } from "./winprog.mjs";

export const COVERS = /\bCovers:\s*([A-Za-z]+-\d+(?:\s*,\s*[A-Za-z]+-\d+)*)\s*\.?\s*$/;
/** The tracker adapters whose tasks live in issues (A427). */
export const TRACKERS = ["github", "gitlab", "jira", "linear", "mcp"];

// Front matter right after the `# Task:` line (or leading), flat `key: value` lines.
function frontMatter(text) {
  const m = /^(?:# Task:[^\n]*\r?\n(?:[ \t]*\r?\n)*(?:\*\*Status:\*\*[^\n]*\r?\n(?:[ \t]*\r?\n)*)?)?---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  const meta = {};
  for (const l of (m?.[1] || "").split(/\r?\n/)) { const kv = /^([A-Za-z_]+):\s*(.*?)\s*$/.exec(l); if (kv) meta[kv[1]] = kv[2].replace(/^(["'])(.*)\1$/, "$2"); }
  return meta;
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

// One task file: id, prd slug, and its acceptance criteria with the requirement ids each covers.
export function parseTaskFile(file) {
  const text = readFileSync(file, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const id = /^# Task: (\S+)/m.exec(text)?.[1] || basename(file, ".md");
  return { id, file, prd: frontMatter(text).prd || null, acs: criteria(text) };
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

// The tasks of the tracker: one per issue, its PRDs from the three forms, its criteria from the body (A427).
export function trackerTasks(root, adapter) {
  return readTracker(root, adapter).map((x) => {
    const prds = prdsOfIssue(x.body);
    return { id: x.id, file: null, source: x.url || x.id, prd: prds[0] || null, prds, acs: criteria(x.body.replace(/<!--[\s\S]*?-->/g, "")) };
  });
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
  return { slug, complete: gaps.length === 0 && unknown.length === 0, gaps, unknown, requirements, tasks: tasks.map((t) => t.id) };
}

function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const root = resolve(opt("--root") || ".");
  const arg = argv.find((a, i) => !a.startsWith("--") && !["--root", "--tasks-dir"].includes(argv[i - 1]));
  if (!arg) { console.error("usage: check-coverage.mjs <PRD.md|slug> [--tasks-dir DIR] [--json] [--root DIR]"); return 2; }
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
  if (argv.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else {
    for (const q of r.requirements) {
      const how = q.tasks.length ? q.tasks.map((t) => `${t.task} ${t.ac}`).join(", ") : q.deferred ? `deferred: ${q.deferred}` : "NOT COVERED: no task criterion covers it and it is not deferred";
      console.log(`${q.id}: ${how}`);
    }
    for (const u of r.unknown) console.log(`${u.task} ${u.ac}: Covers ${u.id}, which ${relative(root, file)} does not define`);
    if (!r.tasks.length) console.log(adapter ? `no issue of the ${adapter} tracker names the PRD ${r.slug} (a PRD: ${r.slug} or prd: ${r.slug} line, or a Source: line naming PRD ${r.slug})` : `no task in ${relative(root, dir).startsWith("..") ? dir : relative(root, dir) || "."} has front matter prd: ${r.slug}`);
  }
  return r.complete ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));

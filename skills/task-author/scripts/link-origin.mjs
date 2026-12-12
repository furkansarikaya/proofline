#!/usr/bin/env node
// Writes a task's origin and the way back (A202). No dependencies. Exit codes: 0 done, 1 refused, 2 usage or read error.
//   node link-origin.mjs <task.md> --from <TASK-ID>      the task was born from another task's observation or exemption
//   node link-origin.mjs <task.md> --prd <slug>          the task was born from a PRD requirement (split mode)
//   [--tasks-dir DIR]                                    where links.tsv lives (default: the task's own folder)
// The new task gets `origin: <TASK-ID>` or `origin: prd:<slug>` in its front matter; `<tasks-dir>/links.tsv` gets one row
// `source<TAB>new-task<TAB>kind` (kind: followup | prd). The source task file is never edited: that would change its hash.
// A461: with --prd the task also gets `prd_sha256: <hex>`, the hash of the PRD text it is split from (found as validate-task.mjs finds a PRD: <project>/<product.dir>/<slug>/PRD.md);
// product-spec's check-coverage.mjs and trace.mjs print a notice for an open task whose PRD changed since. A PRD that cannot be read: origin and back link without a hash, and a warning.
import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prdText } from "./validate-task.mjs";

// A461: what a split records of the PRD it split. The text is normalised before it is hashed, so a checkout's line endings (CRLF on Windows), a byte order mark,
// trailing blanks of a line and blank lines at the end do not make a task look stale; every other character counts. A copy of product-spec's check-coverage.mjs function,
// equal to it (tests/skills/product-spec.test.mjs compares the two): a skill is installed alone.
export function prdSha256(text) {
  const norm = String(text).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, "")).join("\n").replace(/\n*$/, "\n");
  return createHash("sha256").update(norm, "utf8").digest("hex");
}

// Sets the front matter key KEY of a task text to VALUE (replaced when present, else added), creating the block after the H1 when there is none.
export function setKey(text, key, value) {
  const line = `${key}: ${value}`;
  const lines = text.split("\n");
  const h1 = lines.findIndex((l) => /^# Task:/.test(l));
  if (h1 < 0) throw new Error("no `# Task:` line");
  // an existing block right after the H1 (and an optional Status line): replace or add the key
  let i = h1 + 1;
  while (i < lines.length && lines[i].trim() === "") i++;
  if (/^\*\*Status:\*\*/.test(lines[i] || "")) { i++; while (i < lines.length && lines[i].trim() === "") i++; }
  if (lines[i] === "---") {
    const end = lines.indexOf("---", i + 1);
    if (end < 0) throw new Error("unterminated front matter");
    const k = lines.slice(i + 1, end).findIndex((l) => l.startsWith(`${key}:`));
    if (k >= 0) lines[i + 1 + k] = line; else lines.splice(i + 1, 0, line);
    return lines.join("\n");
  }
  const at = h1 + 1;
  lines.splice(at, 0, "", "---", line, "", "---");
  return lines.join("\n");
}
export const setOrigin = (text, origin) => setKey(text, "origin", origin);

export function linkOrigin(file, { from, prd, tasksDir }) {
  const text = readFileSync(file, "utf8");
  const id = /^# Task:\s+(\S+)/m.exec(text)?.[1];
  if (!id) throw new Error("the task has no `# Task: <ID>` line");
  const source = prd ? `prd:${prd}` : from;
  if (!source || (prd && from)) throw new Error("exactly one of --from and --prd");
  if (!prd && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(from)) throw new Error(`not a task id: ${from}`);
  if (prd && !/^[a-z0-9][a-z0-9-]*$/.test(prd)) throw new Error(`not a PRD slug: ${prd}`);
  let prdHash = null, warning = null;
  if (prd) {
    const p = prdText(dirname(file), prd);
    // A461 review: a PRD that cannot be read still gets the origin and the back link (as before A461), without a hash: the task then gets no notice later
    if ("error" in p) warning = `${p.error}, so no prd_sha256 was recorded (the task will get no notice when the PRD changes)`;
    else prdHash = prdSha256(p.text);
  }
  writeFileSync(file, prdHash ? setKey(setOrigin(text, source), "prd_sha256", prdHash) : setOrigin(text, source));
  const links = join(tasksDir, "links.tsv");
  const row = [source, id, prd ? "prd" : "followup"].join("\t");
  const have = existsSync(links) ? readFileSync(links, "utf8").split("\n") : [];
  if (!have.includes(row)) appendFileSync(links, `${row}\n`);
  return { id, origin: source, links, prdSha256: prdHash, warning };
}

function main(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const file = argv.find((a, i) => !a.startsWith("--") && !["--from", "--prd", "--tasks-dir"].includes(argv[i - 1]));
  if (!file) { console.error("usage: link-origin.mjs <task.md> (--from <TASK-ID> | --prd <slug>) [--tasks-dir DIR]"); return 2; }
  try {
    const r = linkOrigin(resolve(file), { from: opt("--from"), prd: opt("--prd"), tasksDir: resolve(opt("--tasks-dir") || dirname(resolve(file))) });
    if (r.warning) console.error(`link-origin: warning: ${r.warning}`);
    console.log(`${r.id}: origin ${r.origin}${r.prdSha256 ? `, prd_sha256 ${r.prdSha256}` : ""}; back link in ${r.links}`);
    return 0;
  } catch (e) { console.error(`link-origin: ${e.message}`); return 1; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));

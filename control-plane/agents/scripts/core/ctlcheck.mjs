// @ts-check
// A472 (issue 507, fix round 1): are the control-plane files of a run worktree untouched? One answer from the BYTES ON DISK, never from git's view of the worktree (an index
// flag such as skip-worktree or assume-unchanged, an untracked file, an ignored or info/exclude'd file, a commit on the task branch and an edited baseline all leave the disk as
// it is). Used before every dispatch, at handoff IMPLEMENTED, CODE_DONE and DONE, at deliver-plan and the commit and push steps, and by the hand-delivery check.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { git } from './git.mjs';
import { inside, realpathPosix, samePath } from './pathin.mjs';
import { authorizedPath, fileLines, planScope } from './records.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** The files a run worktree's control plane or runtime reads at the project root. */
const ROOT_FILES = ['.mcp.json', 'CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md'];
/** The parts of `.claude/` a Claude runtime loads (settings, hooks, agents, rules, commands, skills, output styles, its own memory file); other folders there are not configuration. */
const CLAUDE_PARTS = ['.claude/settings.json', '.claude/settings.local.json', '.claude/CLAUDE.md', '.claude/agents', '.claude/rules', '.claude/commands', '.claude/skills', '.claude/hooks', '.claude/output-styles'];
/** More entries than this in the control folders: no answer is given (fail closed). */
const MAX_ENTRIES = 20000;

/**
 * Does the RUNTIME (Claude or Codex, started in the worktree) load this path itself from the folder it runs in, so a session runs under it whatever the control plane reads? The
 * hook files, the runtime settings, rules, skills, commands, output styles and memory files, `.mcp.json`, and Codex's `config.toml` and `hooks.json`. Not listed: what the control
 * plane reads from the main tree or hands to the session itself (role files, `.claude/agents/` and `.codex/agents/` through `--agents` or the inlined text, `tools.conf`,
 * `roles.conf`, `owns.conf`, the modes, the config): a task may change those in its scope and still be reviewed in its worktree (fix round 2, AC-3).
 * @param {string} p a path relative to the root, POSIX form
 */
export function runtimeLoaded(p) {
  return RUNTIME_FILES.includes(p) || RUNTIME_DIRS.some((d) => p.startsWith(d));
}
/** The single files of `runtimeLoaded`. */
const RUNTIME_FILES = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.mcp.json', '.claude/settings.json', '.claude/settings.local.json', '.claude/CLAUDE.md', '.codex/config.toml', '.codex/hooks.json'];
/** The folders of `runtimeLoaded`. */
const RUNTIME_DIRS = ['.agents/hooks/', '.agents/skills/', '.claude/rules/', '.claude/skills/', '.claude/commands/', '.claude/hooks/', '.claude/output-styles/'];

/**
 * The untracked runtime settings the control plane itself copies into a run worktree when it prepares it (worktree.mjs rwPrepare): its copies, refreshed from the main tree
 * before every dispatch (`refreshCopies`) and never the task's change, as long as the canonical branch does not track the path (a tracked one is compared like any file).
 */
export const COPIED = ['.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json', '.codex/config.toml'];

/**
 * A plan scope that names a file the runtime loads (`runtimeLoaded`), in a run worktree: no reviewer could ever be started for that task there (fix round 2, AC-3), so the
 * freeze stops it before any work. Returns the paths ([] outside a run worktree). @param {Context} ctx @param {string[]} scope the plan scope's paths
 */
export function runtimeScope(ctx, scope) {
  if (ctx.controlRoot === ctx.root) return [];
  // fix round 3: a folder is named with or without its trailing slash and with a leading `./` (`.claude`, `.codex`, `./`, `./.claude/`)
  return scope.filter((p) => {
    const n = p.replace(/^(\.\/)+/, '').replace(/\/+$/, '');
    return n === '' || n === '.' || runtimeLoaded(n) || [...RUNTIME_FILES, ...RUNTIME_DIRS].some((r) => r.startsWith(`${n}/`));
  });
}

/**
 * The relative paths under ROOT of the control set: `.agents/` except `local/`, `runs/` and the task files; the runtime parts of `.claude/`; `.codex/`; the root files. Symbolic
 * links and other non-regular entries are listed with `kind` so the caller can count them as changes. @param {string} root @param {string} tasks
 * @returns {Map<string, 'file' | 'other'>}
 */
function controlSet(root, tasks) {
  /** @type {Map<string, 'file' | 'other'>} */ const out = new Map();
  /** @param {string} rel */
  const skip = (rel) => rel === '.agents/local' || rel === '.agents/runs' || rel === tasks || rel.startsWith('.agents/local/') || rel.startsWith('.agents/runs/') || rel.startsWith(`${tasks}/`);
  /** @param {string} rel */
  const visit = (rel) => {
    if (skip(rel)) return;
    let st; try { st = lstatSync(`${root}/${rel}`); } catch { return; }
    if (out.size > MAX_ENTRIES) throw new Error(`more than ${MAX_ENTRIES} entries in the control folders of ${root}`);
    if (st.isDirectory()) { for (const n of readdirSync(`${root}/${rel}`).sort()) visit(`${rel}/${n}`); return; }
    out.set(rel, st.isFile() ? 'file' : 'other');
  };
  for (const top of ['.agents', '.codex', ...CLAUDE_PARTS, ...ROOT_FILES]) visit(top);
  return out;
}

/**
 * The commit `worktree-add` started the run worktree NAME on, as it recorded it in the MAIN tree's local state (`.agents/local/worktree-starts/<name>`), or '' (a worktree made
 * before fix round 2 of A472, or by hand: the merge base is then taken as computed). @param {string} main @param {string} name
 */
export function startCommit(main, name) {
  try { const t = readFileSync(`${main}/.agents/local/worktree-starts/${name}`, 'latin1').trim(); return /^[0-9a-f]{40,64}$/.test(t) ? t : ''; } catch { return ''; }
}

/**
 * Fix round 3: may the control plane write or remove ROOT/REL without leaving ROOT? Every folder of REL below ROOT must be a plain folder (never a symbolic link or junction, never
 * a file) and its real path must lie in ROOT's real path; a link anywhere would carry a write or a delete out of the worktree (the user's `$HOME/.claude`, product files, the main
 * tree). Returns null when it may, else the relative path of the first part that is not a plain folder in ROOT. With CREATE a missing folder is made, one at a time, and checked
 * again; without it a missing folder ends the check (nothing below it exists to write or remove). @param {string} root @param {string} rel POSIX form @param {boolean} create
 * @returns {string | null}
 */
export function parentsInside(root, rel, create) {
  const parts = rel.split('/').slice(0, -1);
  let cur = root; let r = '';
  for (const part of parts) {
    cur = `${cur}/${part}`; r = r === '' ? part : `${r}/${part}`;
    let st; try { st = lstatSync(cur); } catch { if (!create) return null; try { mkdirSync(cur); st = lstatSync(cur); } catch { return r; } }
    if (st.isSymbolicLink() || !st.isDirectory()) return r;
  }
  try {
    const base = realpathPosix(root); const real = realpathPosix(cur);
    return parts.length === 0 ? (samePath(real, base) ? null : '.') : (inside(base, real) !== null ? null : r);
  } catch { return parts.length === 0 ? '.' : r; }
}

/**
 * Fix round 3: write BYTES to ROOT/REL without following a link: the folders are checked (`parentsInside`), the bytes go to a fresh temporary file in that folder, which is
 * renamed over the target (a link there is replaced, never followed; a folder there is removed first). Returns null, or the part that refused it (nothing written).
 * @param {string} root @param {string} rel @param {Buffer} bytes @returns {string | null}
 */
export function writeInside(root, rel, bytes) {
  const bad = parentsInside(root, rel, true);
  if (bad !== null) return bad;
  const f = `${root}/${rel}`; const tmp = `${f.slice(0, f.lastIndexOf('/'))}/.proofline-${process.pid}-${f.slice(f.lastIndexOf('/') + 1)}.tmp`;
  try {
    rmSync(tmp, { force: true });
    writeFileSync(tmp, bytes, { flag: 'wx' });
    let dir = false; try { dir = lstatSync(f).isDirectory(); } catch { /* absent */ }
    if (dir) rmSync(f, { recursive: true, force: true });
    renameSync(tmp, f);
  } catch (e) { rmSync(tmp, { force: true }); throw e; }
  return null;
}

/** Fix round 3: remove ROOT/REL (a link itself, never what it points at) once its folders are checked (`parentsInside`); null, or the part that refused it. @param {string} root @param {string} rel @returns {string | null} */
export function removeInside(root, rel) {
  const bad = parentsInside(root, rel, false);
  if (bad !== null) return bad;
  rmSync(`${root}/${rel}`, { force: true, recursive: true });
  return null;
}

/**
 * Before a dispatch in a run worktree: the control plane's copies (`COPIED`) get the main tree's bytes again, or are removed when the main tree has none, so a role's edit of a
 * copy (or a permission granted only inside the worktree) is undone before any session starts. A path the canonical branch tracks is not touched (it is compared like any file).
 * Asks git (one `cat-file`, in the main tree) only when a copy differs. Fix round 3: nothing is written or removed while a folder above a copy is a link, a file or leads out of
 * the worktree (`parentsInside`); those parts are returned and the dispatch is refused (`controlLinkMessage`). @param {Context} ctx @returns {string[]} the refused parts, or []
 */
export function refreshCopies(ctx) {
  const main = ctx.controlRoot;
  if (main === ctx.root) return [];
  /** @type {Set<string>} */ const bad = new Set();
  for (const p of COPIED) { const b = parentsInside(ctx.root, p, false); if (b !== null) bad.add(b); }
  if (bad.size > 0) return [...bad].sort();
  const differ = COPIED.filter((p) => { const w = bytesOf(`${ctx.root}/${p}`); const m = bytesOf(`${main}/${p}`); let l = false; try { l = !lstatSync(`${ctx.root}/${p}`).isFile(); } catch { /* absent */ } return l || (w === null ? m !== null : m === null || !w.equals(m)); });
  if (differ.length === 0) return [];
  const ref = `refs/heads/${ctx.config().get('canonical_branch', 'main')}`;
  const r = git(ctx, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: Buffer.from(differ.map((p) => `${ref}:${p}\n`).join(''), 'latin1'), tree: main });
  const rows = r.status === 0 ? r.out.split('\n') : [];
  differ.forEach((p, k) => {
    if (!/ missing$/.test(rows[k] ?? '')) return;   // tracked: the task's file, compared like any other
    const m = bytesOf(`${main}/${p}`);
    const b = m === null ? removeInside(ctx.root, p) : writeInside(ctx.root, p, m);
    if (b !== null) bad.add(b);
  });
  return [...bad].sort();
}

/**
 * The refusal of fix round 3 for WHAT: PATHS of the run worktree are links, files or lead out of it where the control plane's copies of the runtime settings live.
 * @param {string} what @param {string[]} paths
 */
export function controlLinkMessage(what, paths) {
  return `${what}: in this run worktree ${paths.join(' ')} is a symbolic link, a file or leads outside the worktree where the control plane keeps its copies of the runtime settings (${COPIED.join(' ')}), so it neither writes nor removes them there and no session starts under them. Replace it with a plain folder in the worktree (the main tree's copies are put back at the next dispatch) (A472)`;
}

/**
 * A config text without its `commands:` block. Two configs equal in this differ in the approved commands at most (A200): `worktree-add` carries such a change into the run
 * worktree, and the delivery commit carries it to the canonical branch (commitpaths.mjs, A498). @param {string} text
 */
export function blocksButCommands(text) {
  let k = false;
  return text.split('\n').filter((l) => { if (l.startsWith('commands:')) { k = true; return false; } if (k && /^[^ #]/.test(l)) k = false; return !k; }).join('\n');
}

/** The bytes of a regular file, or null (absent, not a file). @param {string} f */
function bytesOf(f) { try { return lstatSync(f).isFile() ? readFileSync(f) : null; } catch { return null; } }

/** The git object id of BYTES as a blob, in the hash of LEN hex digits (40: sha1, 64: sha256). @param {Buffer} bytes @param {number} len */
function blobId(bytes, len) {
  return createHash(len === 64 ? 'sha256' : 'sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest('hex');
}

/**
 * The control-plane paths of the run worktree at `ctx.root` whose bytes on disk are not those of the main tree; [] outside a run worktree. A path is untouched when its bytes (or
 * its absence) equal (i) the main tree's file on disk, (ii) the blob at `refs/heads/<canonical>` (the full ref name: a tag or another ref named like the branch is never read),
 * or (iii) the blob at the merge base of HEAD and that branch, computed now; or (v) when DIR's frozen plan scope names it, unless `strict` asks for the runtime-loaded files too
 * (a dispatch of any role but the implementer: no session runs under a file the runtime loads that differs from the main tree's). A symbolic link or other non-regular entry is
 * always a change. Git is asked only when some path differs from the main tree's disk: `merge-base` and one `cat-file --batch-check` (two read-only processes, hermetic env).
 * @param {Context} ctx @param {string | null} dir the run folder whose plan scope counts, or null @param {{ strict?: boolean }} [opt] @returns {string[]}
 */
export function controlChanges(ctx, dir, opt = {}) {
  const main = ctx.controlRoot;
  if (main === ctx.root) return [];
  const tasks = ctx.config().get('tasks.dir', '.agents/tasks').replace(/\/+$/, '');
  const wt = controlSet(ctx.root, tasks); const mt = controlSet(main, tasks);
  /** @type {Set<string>} */ const all = new Set([...wt.keys(), ...mt.keys()]);
  // the files the main tree's install manifest names (outside the folders above too)
  for (const l of fileLines(ctx, `${main}/.agents/.proofline-manifest`)) { const f = l.split(/\s+/).filter((x) => x !== ''); if (!l.startsWith('#') && f.length >= 2 && !f[1].startsWith('/') && !f[1].split('/').includes('..')) all.add(f[1]); }
  const maps = dir === null ? [] : (() => { const s = planScope(ctx, dir); return s.ok ? s.rows : []; })();
  /** @type {string[]} */ const changed = [];
  /** @type {Array<[string, Buffer | null]>} */ const pending = [];
  for (const p of [...all].sort()) {
    if (wt.get(p) === 'other') { changed.push(p); continue; }
    const w = bytesOf(`${ctx.root}/${p}`); const m = bytesOf(`${main}/${p}`);
    if (w === null ? m === null : m !== null && w.equals(m)) continue;
    if (authorizedPath(maps, p) && !(opt.strict && runtimeLoaded(p))) continue;
    pending.push([p, w]);
  }
  if (pending.length > 0) {
    const ref = `refs/heads/${ctx.config().get('canonical_branch', 'main')}`;
    // git runs in the MAIN tree (its refs, never those of the worktree's `.git` file, which a role can rewrite); the worktree's HEAD is named as git names it from there
    // (`worktrees/<name>/HEAD`): whatever it points at, a merge base with the main tree's branch lies in that branch's own history
    const name = ctx.root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
    const mb = git(ctx, ['merge-base', `worktrees/${name}/HEAD`, ref], { tree: main });
    const revs = [ref, ...(mb.status === 0 && /^[0-9a-f]{40,64}$/.test(mb.out.trim()) ? [mb.out.trim()] : [])];
    // one cat-file for every (revision, path): `<id> blob <size>` or `<name> missing`; a path with a newline cannot be asked and counts as a change
    // fix round 2: a merge base older than the commit worktree-add started the worktree on (a rewound task branch) is not accepted: the main tree's record names it
    const start = startCommit(main, name);
    // fix round 3: when the canonical branch itself no longer holds the start (its history was rewritten: the hook denies that to roles), the merge base is accepted as long as
    // it does not lie before the point where the branch left the start (a branch rewound past that point is still refused); with no common history at all, as computed
    if (start !== '' && revs.length > 1 && revs[1] !== start && git(ctx, ['merge-base', '--is-ancestor', start, revs[1]], { tree: main }).status !== 0 && !rewrittenBase(ctx, main, start, ref, revs[1])) revs.length = 1;
    const asked = pending.filter(([p]) => !/[\n\r]/.test(p));
    for (const [p] of pending) if (/[\n\r]/.test(p)) changed.push(p);
    const input = asked.flatMap(([p]) => revs.map((rev) => `${rev}:${Buffer.from(p, 'utf8').toString('latin1')}\n`)).join('');
    const r = asked.length === 0 ? { status: 0, out: '' } : git(ctx, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: Buffer.from(input, 'latin1'), tree: main });
    const rows = r.status === 0 ? r.out.split('\n') : [];
    asked.forEach(([p, w], k) => {
      const same = revs.some((_, n) => {
        const row = rows[k * revs.length + n] ?? '';
        const m = /^([0-9a-f]{40,64}) blob$/.exec(row);
        return w === null ? / missing$/.test(row) : m !== null && blobId(w, m[1].length) === m[1];
      }) || (COPIED.includes(p) && / missing$/.test(rows[k * revs.length] ?? ''));   // the control plane's own copy of an untracked runtime settings file

      if (!same) changed.push(p);
    });
  }
  return changed.sort();
}

/**
 * Fix round 3: is the merge base MB acceptable although it is older than the recorded START, because the canonical branch REF dropped START (a history rewrite of the branch)?
 * Only when START is not an ancestor of REF and MB is not older than the fork point of START and REF (their merge base; none: any MB of REF's history).
 * @param {Context} ctx @param {string} main @param {string} start @param {string} ref @param {string} mb
 */
function rewrittenBase(ctx, main, start, ref, mb) {
  if (git(ctx, ['merge-base', '--is-ancestor', start, ref], { tree: main }).status === 0) return false;
  const fork = git(ctx, ['merge-base', start, ref], { tree: main });
  if (fork.status !== 0 || fork.out.trim() === '') return true;
  return git(ctx, ['merge-base', '--is-ancestor', fork.out.trim(), mb], { tree: main }).status === 0;
}

/**
 * The refusal of A472 for WHAT (`CODE_DONE blocked`, `dispatch refused`, ...): the paths and the ways out. STRICT: the dispatch of a role other than the implementer.
 * @param {string} what @param {string[]} paths @param {boolean} [strict]
 */
export function controlChangeMessage(what, paths, strict = false) {
  const shown = paths.slice(0, 5).join(' ') + (paths.length > 5 ? ` (and ${paths.length - 5} more)` : '');
  const base = `${what}: in this run worktree these control-plane files differ from the main tree's (on disk, whatever git's index or ignore rules say)${strict ? ' and a session of this role would run under them' : ' and the plan scope does not name them'}: ${shown}. The control plane reads the main tree's copies; a change to them takes effect after its merge (A472).`;
  return strict
    ? `${base} A reviewer, QA or verifier is never started under a changed hook, settings, agent, rule, skill or memory file of the task: revert them in the worktree (git checkout -- <path>; remove a file the run created) before this step, or run such a task in the main tree`
    : `${base} Either revert them (git checkout -- <path>; remove a file the run created), or amend the plan scope to name them (an amendment and a refreeze): then they are in the task diff and every gate reviews them`;
}

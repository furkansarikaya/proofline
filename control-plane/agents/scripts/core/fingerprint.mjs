// @ts-check
// Baseline and path fingerprints, the content fingerprint and the fingerprint cache (agent.sh lines 622-910). One baseline map per
// invocation (no paths-times-entries loop); path fingerprints use fs and node:crypto; the content fingerprint builds the git tree of the
// working tree in a private index exactly as `content_fingerprint` does, with batched git calls. The cache has the same file, key and
// line format as the shell, so the shell and Node hit the same entries.
import { createHash } from 'node:crypto';
import { closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { fail } from './errors.mjs';
import { git, gitPaths } from './git.mjs';
import { isFile } from './paths.mjs';
import { scratchRoot } from './pathin.mjs';
import { fileLines, fileText, ledgerRows, planScope, scopePaths, sectionValue } from './records.mjs';
import { blockOnlyText, hasBlockMarkers, inKnowledgeScope, installedControlPath, installedControlPaths, knowledgeScopeEntries, stripProoflineBlock, words } from './scope.mjs';
import { latin1Buf, fsAt } from './wirebytes.mjs';
import { scopeWords } from './shellglob.mjs';

/** @typedef {import('./context.mjs').Context} Context */

/** SHA-256 hex of a file, read in chunks; '' when it cannot be read (the shell's hash_file prints nothing). @param {string | Buffer} file a Buffer: a path from `fsAt` (A475) */
export function hashFile(file) {
  let fd;
  try { fd = openSync(file, 'r'); } catch { return ''; }
  try {
    const h = createHash('sha256');
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
    return h.digest('hex');
  } catch { return ''; } finally { closeSync(fd); }
}

// ---- the fingerprint cache ------------------------------------------------------------------------------------------------------

/** `fp_cache_file` @param {Context} ctx */
export function cacheFile(ctx) { return `${ctx.sharedMain()}/.agents/local/fp-cache`; }

/** Seconds.nanoseconds with nine digits, the form `stat -c %.9Y` and `stat -f %Fm` print. @param {bigint} ns */
function secNs(ns) { return `${ns / 1000000000n}.${String(ns % 1000000000n).padStart(9, '0')}`; }

/**
 * `fp_cache_key FILE PATH`: "path|size|mtime_ns|inode|ctime_ns" of a file of at least fingerprint.cache_min_bytes (default 262144), else null.
 * @param {Context} ctx @param {string | Buffer} target @param {string} rel
 */
export function cacheKey(ctx, target, rel) {
  let min = ctx.config().get('fingerprint.cache_min_bytes', '262144');
  if (!/^[0-9]+$/.test(min)) min = '262144';
  let st;
  try { st = statSync(target, { bigint: true }); } catch { return null; }
  if (st.size < BigInt(min)) return null;
  return `${rel}|${st.size}|${secNs(st.mtimeNs)}|${st.ino}|${secNs(st.ctimeNs)}`;
}

/**
 * The cache file is usable only when neither .agents nor .agents/local is a link and the file itself is a regular file or absent: a
 * repository can commit a link there, and the cache must never be written (or read) through it. An unusable cache is no cache.
 * @param {Context} ctx
 */
function cacheUsable(ctx) {
  const main = ctx.sharedMain();
  for (const p of [`${main}/.agents`, `${main}/.agents/local`]) {
    try { if (lstatSync(p).isSymbolicLink()) return false; } catch { /* absent: made on a write */ }
  }
  try { return lstatSync(cacheFile(ctx)).isFile(); } catch (e) { return /** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT'; }
}

/** `fp_cache_get KEY`: the last entry of that key, when it is a 64 hex digest. @param {Context} ctx @param {string} key */
export function cacheGet(ctx, key) {
  if (!cacheUsable(ctx)) return '';
  const lines = fileLines(ctx, cacheFile(ctx));
  let h = '';
  for (const l of lines) {
    const t = l.indexOf('\t');
    if (t < 0) { if (l === key) h = ''; continue; }
    if (l.slice(0, t) === key) h = l.slice(t + 1).split('\t')[0];
  }
  return /^[0-9a-f]{64}$/.test(h) ? h : '';
}

/**
 * `fp_cache_put KEY HASH`: append, and cut the file to its last 1000 lines when it passed 4000. Never through a link, never a key with a
 * control character (a file name is data: it is written between a bar and a tab and read back by line, nothing evaluates it).
 * @param {Context} ctx @param {string} key @param {string} hash
 */
export function cachePut(ctx, key, hash) {
  if (/[\x00-\x1f\x7f]/.test(key) || !/^[0-9a-f]{64}$/.test(hash) || !cacheUsable(ctx)) return;
  const file = cacheFile(ctx);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    if (!cacheUsable(ctx)) return;
    if (isFile(file)) {
      const lines = readFileSync(file, 'latin1').split('\n');
      if (lines.length - 1 > 4000) {
        const keep = lines.slice(0, -1).slice(-1000).join('\n') + '\n';
        rmSync(`${file}.t`, { force: true });
        writeFileSync(`${file}.t`, latin1Buf(keep), { flag: 'wx' });
        renameSync(`${file}.t`, file);
      }
    }
    const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o666);
    try { writeSync(fd, latin1Buf(`${key}\t${hash}\n`)); } finally { closeSync(fd); }
  } catch { /* a speed-up only */ }
  ctx.forget(`file:${file}`); ctx.forget(`file:lines:${file}`);
}

// ---- path fingerprints ----------------------------------------------------------------------------------------------------------

/**
 * `fingerprint_path PATH`: the SHA-256 of a regular file, `missing` for no file; a symlink or a non-regular file fails.
 * fp_fast: ctx.fpMode 'yes' reads the cache, 'refresh' hashes and stores, 'no' always hashes.
 * @param {Context} ctx @param {string} rel
 */
export function pathFingerprint(ctx, rel) {
  const target = fsAt(ctx.root, rel);
  let l;
  try { l = lstatSync(target); } catch { return 'missing'; }
  if (l.isSymbolicLink()) {
    if (rel === 'AGENTS.md' || rel === 'CLAUDE.md') {
      fail(`cannot baseline symlink: ${rel}. A symlinked ${rel} is a product change (project rules every agent reads): replace the symlink with a regular file holding only the proofline block, or name ${rel} in the plan scope (amendment and refreeze).`);
    }
    fail(`cannot baseline symlink: ${rel}`);
  }
  if (l.isFile()) {
    if (ctx.fpMode === 'yes' || ctx.fpMode === 'refresh') {
      const k = cacheKey(ctx, target, rel);
      if (k !== null) {
        if (ctx.fpMode === 'yes') { const c = cacheGet(ctx, k); if (c !== '') return c; }
        const h = hashFile(target);
        cachePut(ctx, k, h);
        return h;
      }
    }
    return hashFile(target);
  }
  return fail(`cannot baseline non-regular file: ${rel}`);
}

// ---- the baseline ---------------------------------------------------------------------------------------------------------------

/**
 * `baseline_entries`: [type, path, hash] of the `baseline:` block of RUN.yaml, in order, up to the first malformed entry.
 * @param {Context} ctx @param {string} dir @returns {Array<[string, string, string]>}
 */
export function baselineEntries(ctx, dir) {
  const lines = fileLines(ctx, `${dir}/RUN.yaml`);
  /** @type {Array<[string, string, string]>} */ const out = [];
  let inside = false;
  let type = '';
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!inside) { if (l === 'baseline:') inside = true; continue; }
    if (/^[^ \t\n\v\f\r]/.test(l)) break;
    const t = /^ {2}(tracked|untracked):$/.exec(l);
    if (t) { type = t[1]; continue; }
    if (l.startsWith('    - path: ')) {
      const p = l.slice('    - path: '.length);
      const next = lines[i + 1];
      if (next === undefined || !next.startsWith('      sha256: ')) break;
      i++;
      out.push([type, p, next.slice('      sha256: '.length).replace(/"/g, '')]);
    }
  }
  return out;
}

/**
 * ONE map of the baseline per invocation: "type|path" -> hash (the first entry of a pair wins). `read` with IFS='|' splits at the first
 * two bars, so the key is built the same way.
 * @param {Context} ctx @param {string} dir @returns {Map<string, string>}
 */
export function baselineMap(ctx, dir) {
  return ctx.once(`baseline:${dir}`, () => {
    /** @type {Map<string, string>} */ const m = new Map();
    for (const [type, p, hash] of baselineEntries(ctx, dir)) {
      const row = `${type}|${p}|${hash}`;
      const a = row.indexOf('|');
      const b = row.indexOf('|', a + 1);
      const key = `${row.slice(0, a)}|${row.slice(a + 1, b)}`;
      if (!m.has(key)) m.set(key, row.slice(b + 1));
    }
    return m;
  });
}

/** `baseline_fingerprint TYPE PATH DIR`: the recorded hash or ''. @param {Context} ctx @param {string} type @param {string} p @param {string} dir */
export function baselineFingerprint(ctx, type, p, dir) { return baselineMap(ctx, dir).get(`${type}|${p}`) ?? ''; }

// ---- the content fingerprint ----------------------------------------------------------------------------------------------------

/**
 * The paths a run's plan scope names, over every run's PLAN.md: all of them (cf_named) and the ones kept in the tree (cf_keep).
 * @param {Context} ctx
 */
function namedPaths(ctx) {
  const td = ctx.config().get('tasks.dir', '.agents/tasks');
  /** @type {string[]} */ const named = [];
  /** @type {string[]} */ const keep = [];
  let runs = [];
  try { runs = readdirSync(`${ctx.root}/.agents/runs`).sort(); } catch { /* none */ }
  for (const r of runs) {
    const dir = `${ctx.root}/.agents/runs/${r}`;
    if (!isFile(`${dir}/PLAN.md`)) continue;
    for (const p of scopeWords(scopePaths(planScope(ctx, dir).rows), ctx.cwd, false)) {   // A475: a path with a blank is one path (the one rule, no expansion here)
      named.push(p);
      if (p.startsWith('.agents/runs/') || p.startsWith('.agents/local/')) continue;
      if (!p.startsWith('.agents/')) continue;
      if (p === td || p.startsWith(`${td}/`)) continue;
      if (isFile(fsAt(ctx.root, p))) keep.push(p);
    }
  }
  return { named, keep, td };
}

// ---- the knowledge step's additions (A424, issue 429 AC-3, AC-4) ---------------------------------------------------------------------

/** The documents the knowledge step may add to: markdown only (review round 1: an appended JSON, YAML or text line can change what a program reads, e.g. a later duplicate key). */
const KNOWLEDGE_DOC = /\.md$/i;

/**
 * The plan scope paths whose content the gates are bound to and the knowledge step may only add to: knowledge-scope documents (`knowledge_scope_root`, KNOWLEDGE_DOC) of the plan
 * scope that are regular files. `handoff CODE_DONE` records each with its length, sha256 and whether it was a task-owned (changed) path then, in a sealed `knowledge-base` ledger row.
 * @param {Context} ctx @param {string} dir @returns {Array<[string, number, string]>} path, byte length, sha256
 */
export function knowledgeBaseNow(ctx, dir) {
  /** @type {Array<[string, number, string]>} */ const out = [];
  for (const p of scopePaths(planScope(ctx, dir).rows)) {
    if (!KNOWLEDGE_DOC.test(p) || /[\s@=]/.test(p) || !inKnowledgeScope(ctx, p)) continue;
    let st; try { st = lstatSync(fsAt(ctx.root, p)); } catch { continue; }
    if (!st.isFile()) continue;
    out.push([p, st.size, hashFile(fsAt(ctx.root, p))]);
  }
  return out;
}

/**
 * The base of each knowledge document of a run at the knowledge step: the latest sealed `knowledge-base` row, only while the handoff is CODE_DONE or DONE (a reopen sends it back
 * to IMPLEMENTING, and then the whole file counts again). path -> [length, sha256]. @param {Context} ctx @param {string} dir @returns {Map<string, [number, string, boolean]>}
 */
function knowledgeBase(ctx, dir) {
  /** @type {Map<string, [number, string, boolean]>} */ const m = new Map();
  if (!['CODE_DONE', 'DONE'].includes(sectionValue(ctx, dir, 'handoff', 'state'))) return m;
  const row = ledgerRows(ctx, dir, 'knowledge-base').pop();
  if (row === undefined) return m;
  for (const t of row.detail.split(' ')) {
    const x = /^([^@=\s]+)@([0-9]+):([0-9a-f]{64})(:owned)?$/.exec(t);
    if (x) m.set(x[1], [Number(x[2]), x[3], x[4] !== undefined]);
  }
  return m;
}

/**
 * The gated content of a knowledge document REL of the run DIR: the recorded base when the file now holds it unchanged as its first bytes (the knowledge step only ADDED to it),
 * else null (the file was changed or shortened, or is not a recorded base: the whole file counts, so a gate that read the old text is stale). Never for code or test files.
 * @param {Context} ctx @param {string} dir @param {string} rel @returns {Buffer | null}
 */
export function knowledgeGatedPrefix(ctx, dir, rel) { return knowledgeGated(ctx, dir, rel)?.pre ?? null; }

/**
 * `knowledgeGatedPrefix` and whether the document was a task-owned (changed) path when CODE_DONE recorded it. NEXT is the content to judge in place of the file's own (A497: a write
 * that is not made yet). @param {Context} ctx @param {string} dir @param {string} rel @param {Buffer} [next] @returns {{ pre: Buffer, owned: boolean } | null}
 */
export function knowledgeGated(ctx, dir, rel, next) {
  const b = knowledgeBase(ctx, dir).get(rel);
  if (b === undefined || !KNOWLEDGE_DOC.test(rel)) return null;
  let buf = next;
  if (buf === undefined) { try { if (!lstatSync(fsAt(ctx.root, rel)).isFile()) return null; buf = readFileSync(fsAt(ctx.root, rel)); } catch { return null; } }
  if (buf.length < b[0]) return null;
  const pre = buf.subarray(0, b[0]);
  // review round 1: the recorded text ends a line, so an addition starts a new line and cannot extend the last reviewed one
  if (pre.length > 0 && pre[pre.length - 1] !== 0x0a) return null;
  return createHash('sha256').update(pre).digest('hex') === b[1] ? { pre, owned: b[2] } : null;
}

/**
 * The gated content of the knowledge document REL for the project-wide gate fingerprint (review round 1): only the run that judges REL may exempt its additions, so the prefix counts
 * when exactly one run recorded a knowledge base for REL and no other open run (not DONE, FAILED or BLOCKED) names REL in its plan scope; else null (the whole file counts).
 * @param {Context} ctx @param {string} rel @returns {Buffer | null}
 */
function judgedKnowledgePrefix(ctx, rel) {
  let runs = [];
  try { runs = readdirSync(`${ctx.root}/.agents/runs`).sort(); } catch { return null; }
  /** @type {string[]} */ const withBase = [];
  for (const r of runs) {
    const d = `${ctx.root}/.agents/runs/${r}`;
    if (!isFile(`${d}/RUN.yaml`) || !isFile(`${d}/PLAN.md`) || !scopePaths(planScope(ctx, d).rows).includes(rel)) continue;
    if (knowledgeBase(ctx, d).has(rel)) { withBase.push(d); continue; }
    if (['FAILED', 'BLOCKED'].includes(sectionValue(ctx, d, 'execution', 'state')) || sectionValue(ctx, d, 'handoff', 'state') === 'DONE') continue;
    return null;
  }
  return withBase.length === 1 ? knowledgeGatedPrefix(ctx, withBase[0], rel) : null;
}

/** A path exists in the working tree (a link counts). @param {Context} ctx @param {string} rel */
function onDisk(ctx, rel) { try { lstatSync(fsAt(ctx.root, rel)); return true; } catch { return false; } }

/** The files `upgrade` installs that are in the working tree: the agent files by pattern and the manifest-listed ones. @param {Context} ctx */
function installedOnDisk(ctx) {
  /** @type {string[]} */ const out = [];
  for (const [d, re] of /** @type {Array<[string, RegExp]>} */ ([['.claude/agents', /^proofline-.*\.md$/], ['.codex/agents', /^proofline-.*\.toml$/]])) {
    try { for (const n of readdirSync(`${ctx.root}/${d}`)) if (re.test(n)) out.push(`${d}/${n}`); } catch { /* none */ }
  }
  for (const p of installedControlPaths(ctx)) if (onDisk(ctx, p)) out.push(p);
  return out;
}

/**
 * The index and objects folders of a plain repository (a .git folder, no environment override): what `rev-parse --git-path` prints, with
 * no process. null for a linked worktree or any override.
 * @param {Context} ctx
 */
function plainGitPaths(ctx) {
  for (const k of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_WORK_TREE']) if (ctx.env[k] !== undefined) return null;
  const g = `${ctx.root}/.git`;
  try { if (!statSync(g).isDirectory()) return null; } catch { return null; }
  if (existsSync(`${g}/commondir`)) return null;
  return { index: `${g}/index`, objects: `${g}/objects` };
}

/** @param {string[]} a @param {number} n */
function chunks(a, n) { /** @type {string[][]} */ const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; }

/**
 * `content_fingerprint [MODE]`: the git tree id of the working tree including untracked files, without .agents/ (a path a plan scope
 * names stays), without the files upgrade installs and the proofline block of AGENTS.md/CLAUDE.md. MODE `gate` leaves out the knowledge
 * step's documents; `legacy` computes the value 0.0.12 and 0.0.13 recorded. Built in a private index; the real one is never touched.
 * @param {Context} ctx @param {string} [mode]
 */
export function contentFingerprint(ctx, mode = '') {
  const tmp = mkdtempSync(path.join(scratchRoot(process.env.TMPDIR), 'proofline-fp.'));
  try {
    const { index, objects } = plainGitPaths(ctx) ?? gitPaths(ctx);
    const { named, keep, td } = namedPaths(ctx);
    const kn = mode === 'gate' ? knowledgeScopeEntries(ctx) : [];
    /** @param {string} objDir @returns {string} */
    const attempt = (objDir) => {
      const idx = `${tmp}/index`;
      if (isFile(index)) copyFileSync(index, idx);
      /** @type {Record<string, string>} */ const env = { GIT_INDEX_FILE: idx };
      if (objDir !== '') { env.GIT_OBJECT_DIRECTORY = objDir; env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects; }
      /** @param {string[]} a @param {string | Buffer} [input] */
      const g = (a, input) => git(ctx, a, { env, input });
      if (!isFile(idx)) g(['read-tree', 'HEAD']);
      if (g(['add', '-A', '--', '.', ':(exclude).agents']).status !== 0) return '';
      g(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', '.agents', td]);
      if (mode === 'gate') {
        const entries = kn.map((x) => x.replace(/\/$/, ''));
        // the private index mirrors the working tree (add -A): an entry that is not on disk has nothing to remove
        if (entries.some((e) => /[*?[]/.test(e) || onDisk(ctx, e))) {
          const ls = g(['ls-files', '-z', '--', ...words(entries.join('\n'))]);
          const list = ls.out.split('\0').filter((x) => x !== '' && /\.(md|json|ya?ml|txt)$/i.test(x));
          for (const c of chunks(list, 500)) g(['rm', '-q', '--cached', '--ignore-unmatch', '--', ...c]);
        }
        const add = named.filter((n) => inKnowledgeScope(ctx, n) && isFile(fsAt(ctx.root, n)));
        // A424 (issue 429 AC-3): a knowledge document of a plan scope whose recorded base is unchanged at its start counts with that base only (the knowledge step's additions are
        // not what the gates checked); a changed or shortened one counts whole
        /** @type {Array<[string, Buffer]>} */ const pre = [];
        for (const n of add) { const p = judgedKnowledgePrefix(ctx, n); if (p !== null) pre.push([n, p]); }
        const whole = add.filter((n) => !pre.some(([x]) => x === n));
        if (whole.length > 0 && g(['add', '-f', '--', ...whole]).status !== 0) return '';
        for (const [n, p] of pre) {
          const h = g(['hash-object', '-w', '--stdin'], p);
          const blob = h.out.replace(/\n+$/, '');
          if (h.status !== 0 || blob === '' || g(['update-index', '--add', '--cacheinfo', `100644,${blob},${n}`]).status !== 0) return '';
        }
      }
      if (keep.length > 0 && g(['add', '-f', '--', ...keep]).status !== 0) return '';
      const inst = installedOnDisk(ctx);
      if (inst.length > 0) g(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', '.claude/agents/proofline-*.md', '.codex/agents/proofline-*.toml', ...installedControlPaths(ctx)]);
      const back = named.filter((n) => installedControlPath(ctx, n) && isFile(fsAt(ctx.root, n)));
      if (back.length > 0 && g(['add', '-f', '--', ...back]).status !== 0) return '';
      for (const b of ['AGENTS.md', 'CLAUDE.md']) {
        if (named.includes(b)) continue;
        const f = `${ctx.root}/${b}`;
        let l; try { l = lstatSync(f); } catch { continue; }
        if (!l.isFile()) continue;
        const text = fileText(ctx, f);
        if (text === null || !hasBlockMarkers(text)) continue;
        if (blockOnlyText(text)) { g(['rm', '-q', '--cached', '--ignore-unmatch', '--', b]); continue; }
        const h = g(['hash-object', '-w', '--stdin'], Buffer.from(stripProoflineBlock(text), 'latin1'));
        const blob = h.out.replace(/\n+$/, '');
        if (h.status !== 0 || blob === '') return '';
        if (g(['update-index', '--add', '--cacheinfo', `100644,${blob},${b}`]).status !== 0) return '';
      }
      return g(['write-tree']).out.replace(/\n+$/, '');
    };
    let out = attempt('');
    if (out === '') {
      mkdirSync(`${tmp}/objects`, { recursive: true });
      out = attempt(`${tmp}/objects`);
    }
    if (out === '') fail('could not compute the content fingerprint');
    return out;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * `gate_fingerprint`: the fingerprint gates, results and waivers bind (the knowledge step's files left out). Computed once per invocation;
 * a command that changes the tree calls ctx.forget('fp:') first.
 * @param {Context} ctx
 */
export function gateFingerprint(ctx) { return ctx.once('fp:gate', () => contentFingerprint(ctx, 'gate')); }

/** The content fingerprint without a mode, once per invocation. @param {Context} ctx */
export function fullFingerprint(ctx) { return ctx.once('fp:full', () => contentFingerprint(ctx, '')); }

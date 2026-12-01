// @ts-check
// A413: what a gate re-run after a fix round has to look at. Read-only.
//   - readSetDelta: the files of a gate's read-set (A353, derived by the control plane from the patch manifests, never from an agent's statement) whose path or content hash
//     differs between the gate's latest record and the current patch: the FILES_CHANGED of the re-run, so a re-review looks at the changed lines only.
//   - visualRerunScope: the widths a fix round can have changed for the QA visual focus, from the stylesheet hunks between the latest visual record's tree and the current one.
//     A changed line inside `@media` blocks with px width bounds changes only those widths; anything else (a line outside such a block, a non-stylesheet UI file, a media
//     query that is not a plain px width bound, trees that cannot be compared) is `all` (Core invariant 6). Pages are never narrowed: no mechanical page mapping exists.
//   - visualCellLines / visualReuseRefusal: a visual record keeps one digest per measured cell; a visual PASS that reuses the cells of a viewport is accepted only when the
//     viewport's width is outside the changed widths and every reused cell is byte-identical (measurements, screenshot hash) to a cell of the earlier record.
import { createHash } from 'node:crypto';
import { catFile, git, objectExists, sortUnique } from './git.mjs';
import { gateLatestFile, gateReadSetLines, patchManifest, treeDiff, validGateFile } from './gates.mjs';
import { fileLines, fileText, gateField, textLines } from './records.mjs';
import { strictTestPath } from './signals.mjs';
import { asciiLower } from './shellglob.mjs';

/** @typedef {import('./context.mjs').Context} Context */
/** @typedef {[number, number]} Range inclusive viewport widths in px */
/** @typedef {{ all: string } | { ranges: Range[] }} WidthScope */

/** The manifest beside a gate record. @param {string} rec */
const manifestOf = (rec) => `${rec.replace(/\.yaml$/, '')}.manifest`;

/**
 * The paths of a gate's read-set that changed since a record (added, removed, or another content hash), sorted; null when the record has no manifest.
 * @param {Context} ctx @param {string} dir @param {string} rec @param {string} gate @returns {string[] | null}
 */
export function readSetDelta(ctx, dir, rec, gate) {
  const mt = fileText(ctx, manifestOf(rec));
  if (mt === null) return null;
  const before = new Set(gateReadSetLines(ctx, dir, gate, textLines(mt).filter((l) => l !== '')));
  const after = new Set(gateReadSetLines(ctx, dir, gate, patchManifest(ctx, dir)));
  const path = (/** @type {string} */ l) => (l.includes('|') ? l.slice(0, l.indexOf('|')) : l);
  return sortUnique([...before].filter((l) => !after.has(l)).concat([...after].filter((l) => !before.has(l))).map(path));
}

// ---- stylesheet widths ----------------------------------------------------------------------------------------------------------

const STYLE = /\.(css|scss|sass|less)$/i;

/**
 * The px width range of one `@media` header, or null when it is anything but `[only] [type and] (min-width: Npx) [and (max-width: Npx)]` with at least one width bound
 * (a comma list, `not`, another unit, the range syntax, a variable or a feature other than a width bound makes it unknown).
 * @param {string} header @returns {Range | null}
 */
export function mediaWidthRange(header) {
  const m = /^@media\s+([^{]*)$/i.exec(header.trim());
  if (m === null || m[1].includes(',')) return null;
  const parts = m[1].trim().split(/\s+and\s+/i);
  let lo = 0; let hi = Infinity; let bound = false;
  for (const [i, part] of parts.entries()) {
    const p = part.trim();
    if (i === 0 && /^(only\s+)?(screen|all)$/i.test(p)) continue;
    const f = /^\(\s*(min|max)-width\s*:\s*([0-9]+(?:\.[0-9]+)?)px\s*\)$/i.exec(p);
    if (f === null) return null;
    bound = true;
    const v = Number(f[2]);
    if (asciiLower(f[1]) === 'min') lo = Math.max(lo, v); else hi = Math.min(hi, v);
  }
  return bound ? [lo, hi] : null;
}

/**
 * Per line of a stylesheet (1-based): the block headers open at its start, the headers it opens, and whether it closes a block and then has more content.
 * Comments are skipped; braces inside strings are rare in stylesheets and not modelled (a miscount closes or opens a block wrongly, which at worst makes a line look outside
 * every `@media` and so `all`, or, for a quote that holds a brace inside a width block, keeps the block open: the known limit).
 * `content` is false for a line that holds only blanks and comments (it renders nothing, so it changes no width).
 * @param {string} text @returns {Array<{ start: string[], opened: string[], closedThenContent: boolean, content: boolean }>}
 */
function blockContext(text) {
  const fresh = (/** @type {string[]} */ start) => ({ start, opened: /** @type {string[]} */ ([]), closedThenContent: false, content: false });
  const out = [fresh([])];
  /** @type {string[]} */ const stack = [];
  let header = ''; let comment = false; let closedOnLine = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const line = out[out.length - 1];
    if (c === '\n') { out.push(fresh([...stack])); closedOnLine = false; header += ' '; continue; }
    if (comment) { if (c === '*' && text[i + 1] === '/') { comment = false; i++; } continue; }
    if (c === '/' && text[i + 1] === '*') { comment = true; i++; continue; }
    if (/\s/.test(c)) { header += c; continue; }
    line.content = true;
    if (c === '{') { const h = header.trim(); stack.push(h); line.opened.push(h); header = ''; continue; }
    if (c === '}') { if (closedOnLine && !stack.some((h) => /^@media\b/i.test(h))) line.closedThenContent = true; stack.pop(); header = ''; closedOnLine = true; continue; }
    if (c === ';') { header = ''; continue; }
    // content after a closing brace on the same line, at a depth outside every @media: it is not covered by the block the line started in
    if (closedOnLine && !stack.some((h) => /^@media\b/i.test(h))) line.closedThenContent = true;
    header += c;
  }
  return out;
}

/**
 * The width range of the changed lines of one side of a stylesheet diff, or the reason it is unknown.
 * @param {string} text @param {number[]} lines 1-based @returns {WidthScope}
 */
function linesWidths(text, lines) {
  const ctxs = blockContext(text);
  const raw = text.split('\n');
  /** @type {Range[]} */ const ranges = [];
  for (const n of lines) {
    const c = ctxs[n - 1];
    if (c === undefined) return { all: `line ${n} is past the end of the file` };
    // a changed line that opens or closes a block or a comment changes the structure every other line is read in: no narrowing (a whole `/* ... */` on one line is fine)
    if (/[{}]|\/\*|\*\//.test((raw[n - 1] ?? '').replace(/\/\*.*?\*\//g, ''))) return { all: `line ${n} adds or removes a brace or a comment boundary` };
    if (!c.content) continue;
    if (c.closedThenContent) return { all: `line ${n} closes a block and goes on outside every @media` };
    const media = [...c.start, ...c.opened].filter((h) => /^@media\b/i.test(h));
    if (media.length === 0) return { all: `line ${n} is outside every @media width block` };
    let lo = 0; let hi = Infinity;
    for (const h of media) {
      const r = mediaWidthRange(h);
      if (r === null) return { all: `line ${n} is under '${h.slice(0, 60)}', which is not a plain px width bound` };
      lo = Math.max(lo, r[0]); hi = Math.min(hi, r[1]);
    }
    if (lo <= hi) ranges.push([lo, hi]);
  }
  return { ranges };
}

/**
 * The widths a `git diff -U0` of one stylesheet changes: every hunk line, old side against the old text, new side against the new text.
 * @param {string} oldText @param {string} newText @param {string} diff @returns {WidthScope}
 */
export function cssChangedWidths(oldText, newText, diff) {
  /** @type {number[]} */ const oldLines = []; /** @type {number[]} */ const newLines = [];
  for (const m of diff.matchAll(/^@@ -([0-9]+)(?:,([0-9]+))? \+([0-9]+)(?:,([0-9]+))? @@/gm)) {
    const ob = Number(m[1]); const oc = m[2] === undefined ? 1 : Number(m[2]);
    const nb = Number(m[3]); const nc = m[4] === undefined ? 1 : Number(m[4]);
    for (let i = 0; i < oc; i++) oldLines.push(ob + i);
    for (let i = 0; i < nc; i++) newLines.push(nb + i);
  }
  if (oldLines.length + newLines.length === 0) return { all: 'the diff names no changed line' };
  const a = linesWidths(oldText, oldLines);
  if ('all' in a) return { all: `old side: ${a.all}` };
  const b = linesWidths(newText, newLines);
  if ('all' in b) return b;
  return { ranges: [...a.ranges, ...b.ranges] };
}

/** True when a width lies in one of the ranges. @param {number} w @param {Range[]} ranges */
export function inRanges(w, ranges) { return ranges.some(([lo, hi]) => w >= lo && w <= hi); }

/**
 * The changed widths between the tree of a visual record and the tree NOW (a gate fingerprint). Test files and run files never render; every other changed path must be a
 * stylesheet whose changed lines all sit in px width `@media` blocks, else the scope is `all`.
 * @param {Context} ctx @param {string} rec @param {string} now @returns {WidthScope & { files: string[] }}
 */
export function visualRerunScope(ctx, rec, now) {
  const from = gateField(ctx, rec, 'fingerprint');
  if (!/^[0-9a-f]{40,64}$/.test(from) || !objectExists(ctx, `${from}^{tree}`) || !objectExists(ctx, `${now}^{tree}`)) return { all: 'the record tree and the current tree cannot be compared', files: [] };
  const changed = treeDiff(ctx, from, now);
  if (changed === null) return { all: 'git could not compare the trees', files: [] };
  const files = changed.filter((p) => !p.startsWith('.agents/') && !strictTestPath(ctx, p));
  /** @type {Range[]} */ const ranges = [];
  for (const p of files) {
    if (!STYLE.test(p)) return { all: `${p} is not a stylesheet: the pages and widths it reaches are unknown`, files };
    const d = git(ctx, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U0', from, now, '--', p]);
    if (d.status !== 0) return { all: `git could not diff ${p}`, files };
    const w = cssChangedWidths(catFile(ctx, `${from}:${p}`) ?? '', catFile(ctx, `${now}:${p}`) ?? '', d.out);
    if ('all' in w) return { all: `${p}: ${w.all}`, files };
    ranges.push(...w.ranges);
  }
  return { ranges: mergeRanges(ranges), files };
}

/** Overlapping or touching ranges merged, in order. @param {Range[]} ranges @returns {Range[]} */
export function mergeRanges(ranges) {
  /** @type {Range[]} */ const out = [];
  for (const [lo, hi] of [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = out[out.length - 1];
    if (last !== undefined && lo <= last[1] + 1) last[1] = Math.max(last[1], hi); else out.push([lo, hi]);
  }
  return out;
}

// ---- cell digests and reuse -----------------------------------------------------------------------------------------------------

/** JSON with sorted keys, so a digest does not depend on key order. @param {unknown} v @returns {string} */
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v !== null && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(/** @type {Record<string, unknown>} */ (v)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/** A viewport name a digest line carries unambiguously (visual-proof refuses any other in its config and its report). */
export const VIEWPORT_NAME = /^[A-Za-z0-9_-]+$/;

/**
 * One line per measured cell of a visual-proof report: `<screen>|<state>|<viewport>@<width>|<sha256>`, the digest of the cell, its measured and not-measured items (their running
 * ids left out: they are renumbered on every assembly) and their evidence hashes. [] for a report without cells.
 * @param {any} report @returns {string[]}
 */
export function visualCellLines(report) {
  if (report === null || typeof report !== 'object' || !Array.isArray(report.cells)) return [];
  /** @type {Map<string, number>} */ const width = new Map();
  for (const v of Array.isArray(report.viewports) ? report.viewports : []) if (v && typeof v.name === 'string') width.set(v.name, Number(v.width));
  const same = (/** @type {any} */ a, /** @type {any} */ c) => a && a.screen === c.screen && a.state === c.state && a.viewport === c.viewport;
  const strip = (/** @type {any} */ m) => { const { id, ...rest } = m; void id; return rest; };
  /** @type {string[]} */ const out = [];
  for (const c of report.cells) {
    if (!c || typeof c.screen !== 'string' || typeof c.state !== 'string' || typeof c.viewport !== 'string' || !VIEWPORT_NAME.test(c.viewport) || /[|\n]/.test(`${c.screen}${c.state}`)) continue;
    const body = canon({ cell: c, measured: (report.measured || []).filter((m) => same(m, c)).map(strip), not_measured: (report.not_measured || []).filter((m) => same(m, c)).map(strip) });
    out.push(`${c.screen}|${c.state}|${c.viewport}@${width.get(c.viewport) ?? 'unknown'}|${createHash('sha256').update(body).digest('hex')}`);
  }
  return out;
}

/** The `visual_cell:` lines of a gate record. @param {Context} ctx @param {string} rec */
export function recordCellLines(ctx, rec) { return fileLines(ctx, rec).filter((l) => l.startsWith('visual_cell: ')).map((l) => l.slice('visual_cell: '.length)); }

/**
 * Why a visual report may NOT reuse the cells it says it reused ('' when it may). The earlier visual record must be valid for the frozen contract and hold cell digests; the
 * changed widths since its tree must be known; every reused viewport's width must be outside them; every reused cell must equal a cell of that record, and no cell of a reused
 * viewport may be dropped.
 * @param {Context} ctx @param {string} dir @param {string} id @param {any} report @param {string} now
 */
export function visualReuseRefusal(ctx, dir, id, report, now) {
  const names = report?.reused?.viewports;
  if (!Array.isArray(names) || names.length === 0 || !names.every((n) => typeof n === 'string' && VIEWPORT_NAME.test(n))) return 'reused.viewports is not a list of viewport names (letters, digits, _ and - only)';
  const prev = gateLatestFile(ctx, dir, 'QA', 'visual');
  if (prev === '') return 'there is no earlier visual record to reuse cells from';
  if (!validGateFile(ctx, dir, id, prev)) return 'the earlier visual record is not valid for the frozen contract (refreeze or edited record): measure every cell';
  const old = recordCellLines(ctx, prev);
  if (old.length === 0) return 'the earlier visual record holds no cell digests';
  const scope = visualRerunScope(ctx, prev, now);
  if ('all' in scope) return `every width must be measured again: ${scope.all}`;
  const vps = new Map((Array.isArray(report.viewports) ? report.viewports : []).map((/** @type {any} */ v) => [v?.name, Number(v?.width)]));
  for (const n of names) {
    const w = vps.get(n);
    if (w === undefined || !Number.isFinite(w)) return `viewport ${n} is not in the report`;
    if (inRanges(w, scope.ranges)) return `viewport ${n} (${w}px) is inside a width the fix round changed (${scope.ranges.map(([a, b]) => `${a}-${b === Infinity ? '' : b}`).join(', ')})`;
  }
  const mine = new Set(visualCellLines(report));
  const inReused = (/** @type {string} */ l) => names.includes(l.split('|')[2].replace(/@[^@]*$/, ''));
  const oldSet = new Set(old);
  for (const l of mine) if (inReused(l) && !oldSet.has(l)) return `cell ${l.split('|').slice(0, 3).join(' ')} is not the cell the earlier record measured`;
  for (const l of old) if (inReused(l) && !mine.has(l)) return `cell ${l.split('|').slice(0, 3).join(' ')} of the earlier record is missing`;
  return '';
}

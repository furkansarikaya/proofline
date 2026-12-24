// @ts-check
// A495 (issue 546): the packages PLAN.md `## Dependencies` names are restored BY THE CONTROL PLANE, inside `freeze` / `refreeze`, after the user's `scope` approval of exactly that PLAN.md and
// before the run can reach IMPLEMENTING. The approval is always the user's own `scope` approval: a night batch covers a plan approval, never a scope approval, so nothing is downloaded at night
// without the user (the open request parks the task).
//
// Everything specific to an ecosystem is the `restore` entry of ecosystems.json (the trusted definition): the program and its arguments, the throwaway project file, the grammar of a package name
// and of an EXACT version, and the patterns that read a vulnerability or a failure from the output. Plan text reaches the throwaway file only as a name and a version that match those grammars
// (and SAFE below); the arguments hold no plan text at all. The project file is written to a new folder under the system's temp folder and removed; the project's own files are only read.
// The state lives in the run's sealed ledger (event `dependency-restore`), which no role can write.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { projectCommandEnv } from './commandenv.mjs';
import { ecosystemRowsOwn } from './ecodata.mjs';
import { fail } from './errors.mjs';
import { sha256 } from './hash.mjs';
import * as proc from './proc.mjs';
import { ledgerRows, planScope, readBytes, scopePaths } from './records.mjs';
import { runDir } from './runs.mjs';
import { asciiLower, pathMatches } from './shellglob.mjs';
import { sectionLines } from './taskfile.mjs';
import { fsAt } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */
/** @typedef {{ name: string, version: string }} Package */
/** @typedef {{ one: (key: string) => string, all: (key: string) => string[], env: Array<[string, string]>, projectFiles: string }} Def the `restore` entry of one ecosystem */
/**
 * What the plan's `## Dependencies` asks for: `unsupported` (why nothing is restored) or the packages with their set hash.
 * @typedef {{ eco: string, unsupported: string, packages: Package[], set: string, def: Def }} Need
 */

const TIMEOUT_MS = 300000;
const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_FINDINGS = 20;
/** The control plane's own bound on a name or a version, whatever the data says: no character with a meaning in a shell, in XML or in a project file. */
const SAFE = /^[A-Za-z0-9@_][A-Za-z0-9@/_.+-]{0,199}$/;

/** `/source/flags` as a RegExp. @param {string} s @param {string} [flags] */
function rx(s, flags = '') {
  const m = /^\/(.*)\/([a-z]*)$/s.exec(s);
  return new RegExp(m ? m[1] : s, `${m ? m[2].replace('g', '') : ''}${flags}`);
}

/** The items of `## Dependencies` ([] for `none`). @param {string} plan */
function items(plan) {
  const lines = sectionLines(plan, 'Dependencies', false).map((l) => l.trim()).filter((l) => l !== '');
  const bullets = lines.map((l) => /^[-*][ \t]+(.*)$/.exec(l)?.[1] ?? '').filter((l) => l !== '');
  return (bullets.length > 0 ? bullets : lines.slice(0, 1)).filter((l) => !/^`?none\b/i.test(l));
}

/**
 * The need of the run's current PLAN.md, or null when it names no dependency. The ecosystem is the one whose manifests the plan's scope names: none or more than one is `unsupported`, because
 * a package asked from the wrong registry could be another package. Throws when a supported ecosystem's item is not `<package>@<exact version>`.
 * @param {Context} ctx @param {string} id @returns {Need | null}
 */
export function dependencyNeed(ctx, id) {
  const dir = runDir(ctx, id);
  const found = items(readBytes(`${dir}/PLAN.md`) ?? '');
  if (found.length === 0) return null;
  const rows = ecosystemRowsOwn(ctx) ?? [];
  const scope = scopePaths(planScope(ctx, dir).rows);
  const ecos = [...new Set(rows.filter(([, k, v]) => (k === 'manifests' || k === 'project_files') && scope.some((p) => pathMatches(p, v))).map((r) => r[0]))].sort();
  const eco = ecos.join('+');
  const all = (/** @type {string} */ key) => rows.filter((r) => r[0] === eco && r[1] === `restore.${key}`).map((r) => r[2]);
  const mine = rows.filter((r) => r[0] === eco);
  /** @type {Def} */ const def = {
    all, one: (key) => all(key)[0] ?? '', projectFiles: mine.filter((r) => r[1] === 'project_files').map((r) => r[2]).join(' '),
    env: mine.filter((r) => r[1].startsWith('restore.env.')).map((r) => [r[1].slice('restore.env.'.length), r[2]]),
  };
  const no = (/** @type {string} */ unsupported) => ({ eco, unsupported, packages: [], set: '', def });
  if (ecos.length === 0) return no('the plan scope names no dependency manifest, so the ecosystem is not known');
  if (ecos.length > 1) return no(`the plan scope names manifests of more than one ecosystem (${ecos.join(', ')}), so the source of a package is not known`);
  if (def.one('program') === '') return no(`the ecosystem ${eco} has no restore definition`);
  /** @type {Map<string, Package>} */ const packages = new Map();
  for (const item of found) {
    const token = /^`([^`]+)`|^([^\s`]+)/.exec(item);
    const text = token?.[1] ?? token?.[2] ?? '';
    const at = text.lastIndexOf('@');
    const p = { name: text.slice(0, Math.max(at, 0)), version: text.slice(at + 1) };
    if (at <= 0 || !SAFE.test(p.name) || !SAFE.test(p.version) || !rx(def.one('package_name')).test(p.name) || !rx(def.one('package_version')).test(p.version)) {
      fail(`PLAN.md ## Dependencies: \`${text.replace(/[^\x21-\x7e]/g, '?').slice(0, 80)}\` is not <package>@<exact version> of ${eco}: the freeze restores exactly the packages you approve, so write each one as '- <package>@<exact version> — <criterion>' (no range, no floating version; 'none' when there is none) (A495)`);
    }
    const key = asciiLower(p.name);
    if (packages.has(key) && packages.get(key)?.version !== p.version) fail(`PLAN.md ## Dependencies names ${p.name} in two versions; keep one (A495)`);
    packages.set(key, p);
  }
  const list = [...packages.keys()].sort().map((k) => /** @type {Package} */ (packages.get(k)));
  return { eco, unsupported: '', packages: list, set: sha256([eco, ...list.map((p) => `${asciiLower(p.name)}@${asciiLower(p.version)}`)].join('\n')), def };
}

/** The `dependency-restore` rows of this package set, oldest first. @param {Context} ctx @param {string} id @param {Need} need */
function rowsOf(ctx, id, need) {
  return ledgerRows(ctx, runDir(ctx, id), 'dependency-restore').map((r) => /^set=([0-9a-f]{64}) status=([a-z]+) after=([0-9]+) found=(\S+)$/.exec(r.detail))
    .filter((m) => m !== null && m[1] === need.set).map((m) => /** @type {RegExpExecArray} */ (m)).map((m) => ({ status: m[2], after: Number(m[3]), found: m[4] }));
}

/**
 * What still stands between this package set and the freeze: `settled` (nothing to ask), else the last result (null before the first restore). A reported vulnerability is accepted by the
 * approval that follows it; a failed restore is tried once more under that approval, and the run goes on when it fails in the same way (freeze.mjs `restoreDependencies`).
 * @param {Context} ctx @param {string} id @param {Need} need
 */
export function restoreState(ctx, id, need) {
  const rows = rowsOf(ctx, id, need);
  const last = rows.at(-1) ?? null;
  return { settled: need.unsupported !== '' || last?.status === 'ok' || last?.status === 'accepted', last };
}

/** Does the freeze of this PLAN.md need the user's scope approval for a download? @param {Context} ctx @param {string} id */
export function restoreApprovalNeeded(ctx, id) {
  const need = dependencyNeed(ctx, id);
  return need !== null && !restoreState(ctx, id, need).settled;
}

/** What the approval request says: the packages, that approving downloads them with what they depend on, and the last result (English and Turkish), or null. @param {Context} ctx @param {string} id @returns {[string, string] | null} */
export function restoreAsk(ctx, id) {
  /** @type {Need | null} */ let need;
  try { need = dependencyNeed(ctx, id); } catch { return null; }   // the freeze names a malformed item
  if (need === null) return null;
  const { settled, last } = restoreState(ctx, id, need);
  if (settled) return null;
  const list = need.packages.map((p) => `${p.name}@${p.version}`).join(' ');
  const what = `approving also DOWNLOADS the ${need.eco} packages ${list} AND EVERY PACKAGE THEY DEPEND ON (transitive packages, not listed here) from the package sources configured for this project into the local package cache, and checks them for known vulnerabilities; nothing is downloaded without this approval`;
  const ne = `onay ayrıca şu ${need.eco} paketlerini VE BUNLARIN BAĞLI OLDUĞU BÜTÜN PAKETLERİ (burada listelenmeyen dolaylı paketler) bu proje için ayarlı paket kaynaklarından yerel paket önbelleğine İNDİRİR ve bilinen açıklara karşı denetler: ${list}; bu onay olmadan hiçbir şey indirilmez`;
  if (last === null) return [what, ne];
  const found = last.found.replace(/,/g, ', ');
  if (last.status === 'failed') {
    return [`the restore of the approved packages FAILED (${found}); approving runs it once more, and if it fails in the same way the run goes on without a proven restore; ${what}`,
      `onaylı paketlerin indirilmesi BAŞARISIZ oldu (${found}); onay bir kez daha dener, aynı biçimde başarısız olursa koşu kanıtlanmış indirme olmadan sürer; ${ne}`];
  }
  return [`the restore of ${list} reported KNOWN VULNERABILITIES or an incomplete check: ${found}; a build that treats warnings as errors fails on them; approving goes on with exactly these packages, or reject and have the plan changed (another version or package, never chosen automatically)`,
    `${list} indirilirken BİLİNEN AÇIK ya da eksik denetim bildirildi: ${found}; uyarıları hata sayan bir derleme bunlarda durur; onay tam olarak bu paketlerle sürer, ya da reddedip planı değiştirtin (başka sürüm ya da paket; hiçbir zaman kendiliğinden seçilmez)`];
}

/** The line for a plan whose packages proofline cannot restore, or ''. @param {Context} ctx @param {string} id */
export function restoreUnsupported(ctx, id) {
  /** @type {Need | null} */ let need;
  try { need = dependencyNeed(ctx, id); } catch { return ''; }
  if (need === null || need.unsupported === '') return '';
  return `dependency restore UNSUPPORTED: ${need.unsupported}; the packages of PLAN.md ## Dependencies are neither downloaded nor checked for known vulnerabilities, so make them available offline before the implementer starts (A495)`;
}

/** The target tokens of the scope's project files: the file's own, else the nearest inherited file above it; the default when none is stated. @param {Context} ctx @param {string} id @param {Need} need */
function targets(ctx, id, need) {
  const { def } = need;
  /** @type {Set<string>} */ const out = new Set();
  const read = (/** @type {string} */ p) => {
    const m = rx(def.one('target_line')).exec(readBytes(fsAt(ctx.root, p)) ?? '');
    const t = (m?.[1] ?? '').split(';').map((x) => x.trim()).filter((x) => SAFE.test(x) && rx(def.one('target')).test(x));
    for (const x of t) out.add(x);
    return t.length > 0;
  };
  for (const p of scopePaths(planScope(ctx, runDir(ctx, id)).rows).filter((x) => pathMatches(x, def.projectFiles))) {
    let done = read(p);
    for (let d = path.posix.dirname(p); !done; d = path.posix.dirname(d)) {
      done = def.all('target_inherited').some((f) => read(d === '.' ? f : `${d}/${f}`));
      if (d === '.' || d === '/') break;
    }
  }
  return out.size > 0 ? [...out].sort().join(';') : def.one('target_default');
}

/**
 * The one download: the throwaway project with exactly the approved packages, restored by the program of the data. Returns `ok`, `attention` (a vulnerability was reported, or the check was
 * incomplete) or `failed`, with what the output named. Called by the freeze only, with the user's approval in hand.
 * @param {Context} ctx @param {string} id @param {Need} need @returns {{ status: 'ok' | 'attention' | 'failed', found: string }}
 */
export function runRestore(ctx, id, need) {
  const { def } = need;
  const dir = mkdtempSync(path.join(tmpdir(), 'proofline-restore-'));
  try {
    const file = path.join(dir, def.one('file'));
    const lines = need.packages.map((p) => def.one('package_line').replace('{name}', () => p.name).replace('{version}', () => p.version));
    const to = targets(ctx, id, need);
    writeFileSync(file, `${def.all('template').flatMap((l) => (l === '{packages}' ? lines : [l.replace('{targets}', () => to)])).join('\n')}\n`);
    const env = { ...projectCommandEnv(ctx) };
    for (const [k, v] of def.env) env[k] = v.replace('{root}', () => ctx.root);
    const run = ctx.io.restore ?? proc.run;
    const r = run(def.one('program'), def.all('args').map((a) => a.replace('{file}', () => file)), { cwd: ctx.root, env, input: '', timeoutMs: TIMEOUT_MS, killSignal: 'SIGKILL', group: true, maxBuffer: MAX_OUTPUT });
    if (r.timedOut) return { status: 'failed', found: 'timeout' };
    if (!r.started) return { status: 'failed', found: 'program-not-available' };
    const text = Buffer.concat([r.stdout, Buffer.from('\n'), r.stderr]).toString('latin1');
    const tokens = (/** @type {string} */ key) => {
      const all = [...new Set([...text.matchAll(rx(def.one(key), 'g'))].map((m) => m.slice(1).filter((x) => x !== undefined && x !== '').join(':').replace(/[^A-Za-z0-9@/_.:+-]/g, '')))].sort();
      return all.length > MAX_FINDINGS ? [...all.slice(0, MAX_FINDINGS), `and-${all.length - MAX_FINDINGS}-more`] : all;
    };
    const vulnerable = tokens('vulnerable');
    if (r.status !== 0) return { status: 'failed', found: [...new Set([...tokens('failure'), ...vulnerable])].join(',') || `exit-${r.status}` };
    if (vulnerable.length > 0) return { status: 'attention', found: vulnerable.join(',') };
    return { status: 'ok', found: '-' };
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

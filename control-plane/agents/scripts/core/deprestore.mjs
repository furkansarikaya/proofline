// @ts-check
// A495/A499: the trusted ecosystem definition drives a throwaway restore project.
// Probes use local sources only. Audit sources and package sources are independent for a local audit.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { safeStateFile } from './approvals.mjs';
import { now } from './clock.mjs';
import { projectCommandEnv } from './commandenv.mjs';
import { ecosystemRowsOwn } from './ecodata.mjs';
import { fail } from './errors.mjs';
import { git } from './git.mjs';
import { takeCommandLocks } from './lock.mjs';
import { sha256, sha256File } from './hash.mjs';
import { dependenciesStated, dependencyItems, namesDependencies, SAFE_TOKEN } from './plan-lint-rules.mjs';
import * as proc from './proc.mjs';
import { gateField, ledgerRows, planScope, readBytes, scopePaths } from './records.mjs';
import { runDir } from './runs.mjs';
import { asciiLower, pathMatches } from './shellglob.mjs';
import { fsAt } from './wirebytes.mjs';

/** @typedef {import('./context.mjs').Context} Context */
/** @typedef {{ name: string, version: string }} Package */
/** @typedef {{ one: (key: string) => string, all: (key: string) => string[], env: Array<[string, string]>, projectFiles: string }} Def the `restore` entry of one ecosystem */
/**
 * What the plan's `## Dependencies` asks for: `unsupported` (why nothing is restored) or the packages with their set hash.
 * @typedef {{ eco: string, unsupported: string, packages: Package[], set: string, config: string, def: Def }} Need `set` hashes the packages, `config` the package-source configuration
 */

const PROBE_MS = 60000;
const TIMEOUT_MS = 300000;
const MAX_OUTPUT = 8 * 1024 * 1024;
const MAX_FINDINGS = 20;

/** `/source/flags` as a RegExp. @param {string} s @param {string} [flags] */
function rx(s, flags = '') {
  const m = /^\/(.*)\/([a-z]*)$/s.exec(s);
  return new RegExp(m ? m[1] : s, `${m ? m[2].replace('g', '') : ''}${flags}`);
}

/**
 * The need of the run's current PLAN.md, or null when it names no dependency. The ecosystem is the one whose manifests the plan's scope names: none or more than one is `unsupported`, because
 * a package asked from the wrong registry could be another package, and so is an item without a version (A492). Throws when a supported ecosystem has any other line that is not `<package>@<exact version>`.
 * @param {Context} ctx @param {string} id @returns {Need | null}
 */
export function dependencyNeed(ctx, id) {
  const dir = runDir(ctx, id);
  const plan = readBytes(`${dir}/PLAN.md`) ?? '';
  if (!dependenciesStated(plan)) return null;
  const rows = ecosystemRowsOwn(ctx) ?? [];
  const scope = scopePaths(planScope(ctx, dir).rows);
  const ecos = scopeEcosystems(rows, scope);
  const eco = ecos.join('+');
  const def = restoreDef(rows, eco);
  const no = (/** @type {string} */ unsupported) => ({ eco, unsupported, packages: [], set: '', config: '', def });
  // free text such as `none added` names nothing where nothing is restored; a restoring ecosystem takes only exact items or exactly `none`
  if (def.one('program') === '' && !namesDependencies(plan)) return null;
  if (ecos.length === 0) return no('the plan scope names no dependency manifest, so the ecosystem is not known');
  if (ecos.length > 1) return no(`the plan scope names manifests of more than one ecosystem (${ecos.join(', ')}), so the source of a package is not known`);
  if (def.one('program') === '') return no(`the ecosystem ${eco} has no restore definition`);
  const { packages, unversioned, problem } = dependencyItems(plan, { eco, name: rx(def.one('package_name')), version: rx(def.one('package_version')) });
  if (problem !== '') fail(problem);
  if (unversioned.length > 0) return no(`no exact version is stated for ${unversioned.slice(0, 5).join(', ')}${unversioned.length > 5 ? ', ...' : ''} (write <package>@<exact version> to have the packages restored)`);
  if (packages.length === 0) return null;
  return { eco, unsupported: '', packages, set: sha256([eco, ...packages.map((p) => `${asciiLower(p.name)}@${asciiLower(p.version)}`)].join('\n')), config: configDigest(ctx, def), def };
}

/** @param {string[][]} rows @param {string[]} scope */
export function scopeEcosystems(rows, scope) {
  return [...new Set(rows.filter(([, k, v]) => (k === 'manifests' || k === 'project_files') &&
    scope.some((p) => pathMatches(p, v))).map(([eco]) => eco))].sort();
}

/** @param {string[][]} rows @param {string} eco @returns {Def} */
function restoreDef(rows, eco) {
  const all = (/** @type {string} */ key) => rows.filter((r) => r[0] === eco && r[1] === `restore.${key}`).map((r) => r[2]);
  const mine = rows.filter((r) => r[0] === eco);
  /** @type {Def} */ const def = {
    all, one: (key) => all(key)[0] ?? '', projectFiles: mine.filter((r) => r[1] === 'project_files').map((r) => r[2]).join(' '),
    env: mine.filter((r) => r[1].startsWith('restore.env.')).map((r) => [r[1].slice('restore.env.'.length), r[2]]),
  };
  return def;
}

/** Restoring ecosystems whose manifests are present, including untracked project files. @param {Context} ctx */
export function projectRestoreDefs(ctx) {
  const rows = ecosystemRowsOwn(ctx) ?? [];
  const restoring = rows.filter(([, k]) => k === 'restore.program').map(([eco]) => eco).sort();
  if (restoring.length === 0) return [];
  const manifests = rows.filter(([eco, k]) => restoring.includes(eco) && (k === 'manifests' || k === 'project_files'));
  const files = git(ctx, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (files.status !== 0) return [];
  const paths = files.out.split('\0').filter(Boolean);
  return restoring.filter((eco) => manifests.some(([e, , glob]) => e === eco && paths.some((p) => pathMatches(p, glob))))
    .map((eco) => ({ eco, def: restoreDef(rows, eco) }));
}

/**
 * The package-source configuration files the program reads for this project (`config_files` of the data): in the root and in every folder above it (a run worktree lies inside the main tree), named
 * relative to the root. The name is compared without case. @param {Context} ctx @param {Def} def @returns {Array<{ name: string, text: string }>}
 */
function configFiles(ctx, def) {
  const wanted = def.all('config_files').map(asciiLower);
  /** @type {Array<{ name: string, text: string }>} */ const out = [];
  for (let d = ctx.root, up = ''; ; d = path.dirname(d), up += '../') {
    /** @type {string[]} */ let names = [];
    try { names = readdirSync(d).filter((n) => wanted.includes(asciiLower(n))).sort(); } catch { out.push({ name: up || '.', text: '(unreadable)' }); }
    for (const n of names) out.push({ name: `${up}${n}`, text: readBytes(path.join(d, n)) ?? '(unreadable)' });
    if (path.dirname(d) === d) return out;
  }
}

/** @param {Context} ctx @param {Def} def */
export function configDigest(ctx, def) { return digestFiles(configFiles(ctx, def)); }

/** @param {Array<{ text: string }>} files */
function digestFiles(files) { return sha256([...new Set(files.map((f) => sha256(f.text)))].sort().join('\n')); }

/**
 * One package source for the question: scheme and host only. A user name, a password, a path or a query can hold a secret. The program expands `%NAME%`
 * from the environment, so a value with a `%` has no host that can be shown. @param {string} v
 */
function sourceHost(v) {
  const unread = 'an address that CANNOT BE READ here, open the file';
  if (v === '' || /[%&]/.test(v)) return unread;
  let u = null; try { u = new URL(v); } catch { /* a plain path, or no address at all */ }
  if (u !== null && /^https?:$/.test(u.protocol)) return `${u.protocol}//${u.host}`;
  // a share of another machine: two slashes of either kind first, or a file: address with a host (`file:////host/share` holds it in the path)
  if (/^[\\/]{2}/.test(v.trim()) || (u?.protocol === 'file:' && (u.host !== '' || u.pathname.startsWith('//')))) return 'a NETWORK SHARE, open the file';
  return v.includes('://') && u?.protocol !== 'file:' ? unread : 'a local path';
}

/**
 * The sources one configuration file names, or null when any part of it that could name a source is not understood: a partial list would hide the source that matters.
 * @param {string} text @param {Def} def @param {boolean} strict @returns {Array<{ name: string, value: string }> | null}
 */
function sourcesOf(text, def, strict = false) {
  if (text.includes('\0')) return null;
  /** @type {string[]} */ const blocks = [];
  /** @type {Array<{ name: string, value: string }>} */ const out = [];
  const decoded = Buffer.from(text, 'latin1').toString('utf8');
  if (strict && decoded.includes('\uFFFD')) return null;
  const rest = decoded.replace(rx(def.one('config_comment'), 'g'), ' ').replace(rx(def.one(strict ? 'config_strict_block' : 'config_block'), 'g'), (_, /** @type {string} */ inner) => { blocks.push(inner); return ' '; });
  const left = rx(def.one('config_left'), 'i');
  if (left.test(rest) || (strict && (blocks.length > 1 || !rx(def.one('config_wrapper')).test(rest.replace(rx(def.one('config_declaration')), ''))))) return null;
  for (const block of blocks) {
    let whole = true;
    const other = block.replace(rx(def.one(strict ? 'config_strict_entry' : 'config_entry'), 'g'), (_, first, second) => {
      if (strict && first !== undefined) { out.push({ name: '', value: '' }); return ' '; }
      const attributes = /** @type {string} */ (strict ? second : first);
      /** @type {Map<string, string>} */ const at = new Map();
      const junk = attributes.replace(rx(def.one('config_attribute'), 'g'), (_all, /** @type {string} */ k, /** @type {string} */ v) => { if (strict && at.has(k)) whole = false; at.set(k, v.slice(1, -1)); return ''; });
      const name = at.get(def.one('config_name')); const value = at.get(def.one('config_value'));
      if (name === undefined || value === undefined || (strict ? name === '' || !/^\s*\/$/.test(junk) || at.size !== 2 : !/^\s*\/?$/.test(junk))) whole = false;
      else out.push({ name, value });
      return ' ';
    });
    if (strict && other.trim() !== '') return null;
    if (!whole || left.test(other) || rx(def.one('config_entry_left'), 'i').test(other)) return null;
  }
  return out.length > MAX_FINDINGS ? null : out;
}

/** The configuration files and the sources they name, for the question. @param {Context} ctx @param {Def} def */
function sourcesText(ctx, def) {
  const plain = (/** @type {string} */ s) => s.replace(/[^A-Za-z0-9 ./_-]/g, '?').slice(0, 80);
  const files = configFiles(ctx, def).map((f) => {
    const list = sourcesOf(f.text, def);
    return `${plain(f.name)}: ${list === null ? 'COULD NOT BE READ FULLY, open the file before you approve' : list.length === 0 ? 'names no source' : list.map(({ name, value }) => `${plain(name)} = ${sourceHost(value)}`).join(', ')}`;
  });
  return files.length === 0 ? `default: ${sourceHost(def.one('default_source'))}` : files.join('; ');
}

/** Project sources that can be passed explicitly without ambiguity. @param {Context} ctx @param {Def} def */
export function packageSourceConfig(ctx, def) {
  const files = configFiles(ctx, def);
  const lists = files.map((f) => sourcesOf(f.text, def, true));
  const digest = digestFiles(files);
  const enabled = new Map();
  const configured = lists.some((list) => (list?.length ?? 0) > 0);
  for (const list of lists.slice().reverse()) for (const { name, value } of list ?? []) {
    if (name === '') enabled.clear();
    else enabled.set(asciiLower(name), value);
  }
  const raw = [...enabled.values()];
  const dirs = files.map(({ name }) => path.posix.dirname(name));
  if (new Set(dirs).size !== dirs.length || lists.some((list) => list === null) ||
      raw.some((v) => v !== v.trim() || /[\u0000-\u001f\u007f%$;&<>"'|]/.test(v) || /^[\\/]{2}/.test(v) ||
        !(path.isAbsolute(v) || /^https?:\/\//i.test(v)) || sourceHost(v).startsWith('an address'))) return { sources: null, digest };
  return { digest, sources: [...new Set(configured ? raw : [def.one('default_source')])].sort() };
}

/** @param {string[]} sources */
export function sourceList(sources) { return sources.map(sourceHost).join(', '); }

/** The `dependency-restore` rows of this package set, oldest first. @param {Context} ctx @param {string} id @param {Need} need */
function rowsOf(ctx, id, need) {
  return ledgerRows(ctx, runDir(ctx, id), 'dependency-restore').map((r) => /^set=([0-9a-f]{64}) status=([a-z]+) after=([0-9]+) config=([0-9a-f]{64}) found=(\S+)$/.exec(r.detail))
    .filter((m) => m !== null && m[1] === need.set).map((m) => /** @type {RegExpExecArray} */ (m)).map((m) => ({ status: m[2], after: Number(m[3]), config: m[4], found: m[5] }));
}

/** @param {{ status: string }} row */
function blocked(row) { return ['attention', 'failed', 'batchfailed'].includes(row.status); }

/** @param {Context} ctx @param {string} id @param {Need} need */
export function restoreState(ctx, id, need) {
  const rows = rowsOf(ctx, id, need);
  const newest = rows.at(-1) ?? null;
  const resolvedAt = rows.findLastIndex((r) => r.status === 'ok' || r.status === 'accepted');
  const unresolved = rows.slice(resolvedAt + 1).filter(blocked).reduce(
    (prior, row) => ({ ...row, found: withEarlierAdvisories(need, row.found, prior?.found) }),
    /** @type {typeof newest} */ (null),
  );
  const settled = need.unsupported !== '' || (unresolved === null && newest?.config === need.config && ['ok', 'accepted', 'unchecked'].includes(newest.status));
  const lastBlock = unresolved ?? rows.findLast(blocked);
  return { settled, last: unresolved ?? (newest?.config === need.config ? newest : null),
    unresolved, batchBlocked: lastBlock !== undefined, lastBlock,
    recheck: unresolved !== null && unresolved.config !== need.config && newest?.config !== need.config };
}

/** @param {{ status: string, found: string }} row */
export function restoreBlockReason(row) {
  return `dependency restore ${row.status}: ${row.found.replace(/,/g, ', ')}; needs individual approval`;
}

/** Carry reported advisories through a blocking retry whose output may omit them. @param {Need} need @param {string} found @param {string} [earlier] */
export function withEarlierAdvisories(need, found, earlier = '') {
  if (earlier === '' || earlier === found) return found;
  const advisory = rx(need.def.one('advisory_code'));
  return [...new Set([...found.split(','), ...earlier.split(',').filter((v) => advisory.test(v.split(':')[0]))])].join(',');
}

/** What a download approval request is bound to besides the PLAN.md hash while a download waits for it, or '' (no download is needed). @param {Context} ctx @param {string} id */
export function restoreBinding(ctx, id) {
  const need = dependencyNeed(ctx, id);
  if (need === null) return '';
  const { settled, last } = restoreState(ctx, id, need);
  return settled || (last === null && !approvalNeeded(ctx, id, need)) ? '' : `restore_set=${need.set} restore_config=${need.config}`;
}

/**
 * Was the request behind FILE (a request, or the approval that names it) asked for the download that is needed now? Read from the sealed ledger row of the request, never from the file:
 * true also when no download is needed. @param {Context} ctx @param {string} id @param {string} file @param {string} plan the PLAN.md hash
 */
export function restoreAsked(ctx, id, kind, file, plan, binding = restoreBinding(ctx, id)) {
  if (binding === '') return true;
  const name = gateField(ctx, file, 'request') || file.slice(file.lastIndexOf('/') + 1);
  return ledgerRows(ctx, runDir(ctx, id), 'approval-request').some((r) => r.detail === `${kind} bound=${plan}${kind === 'plan' ? ' covers=sibling-tests' : ''} request=${name.slice(0, 3)} ${binding}`);
}

/** Does the freeze of this PLAN.md need the user's approval for a download? @param {Context} ctx @param {string} id */
export function restoreApprovalNeeded(ctx, id) {
  const need = dependencyNeed(ctx, id);
  return approvalNeeded(ctx, id, need);
}

/** A display hint only. The cache can change independently of PLAN.md and the package sources. @param {Context} ctx @param {string} id @param {Need} need @param {string} plan */
export function displayRestoreProbe(ctx, id, need, plan) {
  const dir = `${ctx.agents}/local`;
  const file = `${dir}/dependency-probe-${id}.tsv`;
  const key = sha256(`${plan}:${probeKey(ctx, id, need)}`);
  const epoch = now().epoch;
  const [saved, at, download] = (safeStateFile(ctx, file) ? readBytes(file) ?? '' : '').trim().split('\t');
  if (saved === key && /^[01]$/.test(download) && epoch >= Number(at) && epoch - Number(at) < PROBE_MS / 1000) return download === '1';
  const needed = probeRestore(ctx, id, need).status !== 'ok';
  try {
    const temp = mkdtempSync(`${dir}/.dependency-probe-`);
    try {
      writeFileSync(`${temp}/hint`, `${key}\t${now().epoch}\t${Number(needed)}\n`);
      renameSync(`${temp}/hint`, file);
    } finally { rmSync(temp, { recursive: true, force: true }); }
  } catch { /* a status command still reports the result in a read-only tree */ }
  return needed;
}

/** Prime a real probe without command locks. Approval checks run after re-locking. @param {Context} ctx @param {string} id @param {string} command @param {string[]} args */
export function probeWithoutLocks(ctx, id, command, args) {
  const need = dependencyNeed(ctx, id);
  if (need === null || need.unsupported !== '') return;
  const state = restoreState(ctx, id, need);
  if (state.settled || (state.last !== null && !state.recheck)) return;
  const file = `${runDir(ctx, id)}/PLAN.md`;
  const plan = sha256File(file);
  const key = probeKey(ctx, id, need);
  const locks = ctx.locks;
  locks?.releaseAll();
  probeRestore(ctx, id, need);
  if (locks) takeCommandLocks(/** @type {import('./lock.mjs').LockSet} */ (locks), ctx, command, args);
  ctx.forget('file:');
  const current = dependencyNeed(ctx, id);
  if (sha256File(file) !== plan || current === null || current.unsupported !== '' || probeKey(ctx, id, current) !== key) {
    fail('PLAN.md, restore targets or package sources changed during the offline probe; run the command again (A499)');
  }
}

/** @param {Context} ctx @param {string} id @param {Need | null} need */
function approvalNeeded(ctx, id, need) {
  if (need === null) return false;
  const { settled, last, recheck } = restoreState(ctx, id, need);
  return !settled && ((last !== null && !recheck) || probeRestore(ctx, id, need).status !== 'ok');
}

/** What the approval request says: the packages, that approving downloads them with what they depend on, and the last result (English and Turkish), or null. @param {Context} ctx @param {string} id @returns {[string, string] | null} */
export function restoreAsk(ctx, id) {
  const need = dependencyNeed(ctx, id);
  if (need === null) return null;
  const { settled, last } = restoreState(ctx, id, need);
  if (settled || (last === null && !approvalNeeded(ctx, id, need))) return null;
  const list = need.packages.map((p) => `${p.name}@${p.version}`).join(' ');
  const sources = sourcesText(ctx, need.def);
  const what = `approving also DOWNLOADS the ${need.eco} packages ${list} AND EVERY PACKAGE THEY DEPEND ON (transitive packages, not listed here) into the local package cache, from the package sources of these configuration files (your own user and machine settings apply too): ${sources}; it also checks them for known vulnerabilities; nothing is downloaded without this approval`;
  const ne = `onay ayrıca şu ${need.eco} paketlerini VE BUNLARIN BAĞLI OLDUĞU BÜTÜN PAKETLERİ (burada listelenmeyen dolaylı paketler) yerel paket önbelleğine İNDİRİR ve bilinen açıklara karşı denetler: ${list}; paket kaynakları şu ayar dosyalarından (kendi kullanıcı ve makine ayarlarınız da geçerlidir): ${sources}; bu onay olmadan hiçbir şey indirilmez`;
  if (last === null || last.status === 'download') return [what, ne];
  const found = last.found.replace(/,/g, ', ');
  if (last.status === 'batchfailed') return [`the staged batch restore stopped (${found}); ${what}`, `batch için geçici paket indirme durdu (${found}); ${ne}`];
  if (last.status === 'failed') {
    return [`the restore of the approved packages FAILED (${found}); approving runs it once more, and if it fails in the same way the run goes on without a proven restore; ${what}`,
      `onaylı paketlerin indirilmesi BAŞARISIZ oldu (${found}); onay bir kez daha dener, aynı biçimde başarısız olursa koşu kanıtlanmış indirme olmadan sürer; ${ne}`];
  }
  if (last.status === 'attention' && last.config !== need.config) {
    return [`the earlier restore reported KNOWN VULNERABILITIES or an incomplete check: ${found}; the package-source configuration changed and the earlier result still needs a decision; ${what}`,
      `önceki indirme BİLİNEN AÇIK ya da eksik denetim bildirdi: ${found}; paket kaynağı ayarları değişti ve önceki sonuç hâlâ karar gerektiriyor; ${ne}`];
  }
  return [`the restore of ${list} reported KNOWN VULNERABILITIES or an incomplete check: ${found}; a build that treats warnings as errors fails on them; approving goes on with exactly these packages, or reject and have the plan changed (another version or package, never chosen automatically)`,
    `${list} indirilirken BİLİNEN AÇIK ya da eksik denetim bildirildi: ${found}; uyarıları hata sayan bir derleme bunlarda durur; onay tam olarak bu paketlerle sürer, ya da reddedip planı değiştirtin (başka sürüm ya da paket; hiçbir zaman kendiliğinden seçilmez)`];
}

/** The line for a plan whose packages proofline cannot restore, or ''. @param {Context} ctx @param {string} id */
export function restoreUnsupported(ctx, id) {
  const need = dependencyNeed(ctx, id);
  if (need === null || need.unsupported === '') return '';
  return `dependency restore UNSUPPORTED: ${need.unsupported}; the packages of PLAN.md ## Dependencies are neither downloaded nor checked for known vulnerabilities, so make them available offline before the implementer starts (A495)`;
}

/** The target tokens of the scope's project files: the file's own, else the nearest inherited file above it; the default when none is stated. @param {Context} ctx @param {string} id @param {Need} need */
function targets(ctx, id, need) {
  const { def } = need;
  /** @type {Set<string>} */ const out = new Set();
  const read = (/** @type {string} */ p) => {
    const m = rx(def.one('target_line')).exec(readBytes(fsAt(ctx.root, p)) ?? '');
    const t = (m?.[1] ?? '').split(';').map((x) => x.trim()).filter((x) => SAFE_TOKEN.test(x) && rx(def.one('target')).test(x));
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

/** @typedef {{ name: string, version: string, source: string }} Download */
/** @typedef {{ status: 'ok' | 'attention' | 'failed' | 'unchecked' | 'download', found: string, downloads?: Download[], incomplete?: boolean, cacheOutcome?: 'installed' | 'cache-failed', folders?: string[] }} Result */

/** @param {string} root @param {Def} def */
function cacheFolders(root, def) {
  try {
    const folders = JSON.parse(readFileSync(path.join(root, def.one('assets_file')), 'utf8'))[def.one('assets_folders')];
    if (folders === null || typeof folders !== 'object' || Array.isArray(folders)) return [];
    const paths = Object.keys(folders);
    return paths.every((p) => path.isAbsolute(p) && !/[;,%$"\r\n]/.test(p)) ? paths : [];
  } catch { return []; }
}

/** Read each available entry even when the stage is incomplete. @param {string} stage @param {Def} def @param {string[]} sources */
function stagedPackages(stage, def, sources) {
  const canonical = (/** @type {string} */ s) => path.isAbsolute(s) ? path.normalize(s) : new URL(s).href;
  const allowed = new Set(sources.map(canonical));
  /** @type {Download[]} */ const downloads = [];
  let incomplete = false;
  const names = (/** @type {string} */ dir) => {
    try { return readdirSync(dir).sort(); } catch { incomplete = true; return []; }
  };
  for (const name of names(stage)) {
    if (!rx(def.one('package_name')).test(name)) { incomplete = true; continue; }
    const versions = names(path.join(stage, name));
    if (versions.length === 0) incomplete = true;
    for (const version of versions) {
      if (!rx(def.one('package_version')).test(version)) { incomplete = true; continue; }
      try {
        const info = JSON.parse(readFileSync(path.join(stage, name, version, def.one('metadata_file')), 'utf8'));
        const source = info[def.one('metadata_source')];
        if (typeof source !== 'string' || sourceHost(source).startsWith('an address')) { incomplete = true; continue; }
        downloads.push({ name, version, source: sourceHost(source) });
        if (!allowed.has(canonical(source))) incomplete = true;
      } catch { incomplete = true; }
    }
  }
  return { downloads, incomplete };
}

/** @param {string[]} tokens */
function tokenList(tokens) {
  return [...tokens.slice(0, MAX_FINDINGS), ...(tokens.length > MAX_FINDINGS ? [`and-${tokens.length - MAX_FINDINGS}-more`] : [])].join(',');
}

/** @param {Def} def @param {ReturnType<typeof proc.run>} r @param {boolean} offline @param {boolean} local @returns {Result} */
function restoreResult(def, r, offline, local) {
  const problem = r.timedOut ? 'timeout' : r.overflow ? 'output-too-large' : !r.started || r.status === 127 ? 'program-not-available' : '';
  /** @type {Result} */ const failed = { status: 'failed', found: problem };
  if (problem !== '' && !local) return failed;
  const text = Buffer.concat([r.stdout, Buffer.from('\n'), r.stderr]).toString('latin1');
  const tokens = (/** @type {string} */ key) => [...new Set([...text.matchAll(rx(def.one(key), 'g'))]
    .map((m) => m.slice(1).filter(Boolean).join(':').replace(/[^A-Za-z0-9@/_.:+-]/g, '')))].sort();
  const vulnerable = tokens('vulnerable');
  const advisory = rx(def.one('advisory_code'));
  const findings = vulnerable.filter((v) => advisory.test(v.split(':')[0]));
  if (local && findings.length > 0) return { status: 'attention', found: tokenList(vulnerable) };
  if (problem !== '') return failed;
  const errors = tokens('failure');
  const resolution = tokens('resolution');
  if (local && resolution.length > 0) return { status: 'download', found: tokenList(resolution) };
  if (r.status !== 0 && (offline || findings.length === 0 || errors.length === 0 || errors.some((e) => !advisory.test(e)))) {
    const detailed = new Set(findings.map((v) => v.split(':')[0]));
    const combined = [...new Set([...errors.filter((e) => !detailed.has(e)), ...vulnerable])];
    return { ...failed, found: tokenList(combined) || `exit-${r.status}` };
  }
  if (offline && resolution.length > 0) return { ...failed, found: tokenList(resolution) };
  if (!offline && findings.length > 0) return { status: 'attention', found: tokenList(vulnerable) };
  const unchecked = tokens('unchecked');
  if (!offline && unchecked.length > 0) return { status: 'unchecked', found: tokenList(unchecked) };
  return { status: 'ok', found: '-' };
}

/** @param {Context} ctx @param {string} id @param {Need} need */
function probeKey(ctx, id, need) {
  return `dependency-probe:${id}:${need.set}:${need.config}:${targets(ctx, id, need)}`;
}

/** @param {Context} ctx @param {string} id @param {Need} need */
export function probeRestore(ctx, id, need) {
  return ctx.once(probeKey(ctx, id, need), () => {
    try { return runRestore(ctx, id, need, 'probe'); }
    catch { return /** @type {Result} */ ({ status: 'download', found: 'probe-unavailable' }); }
  });
}

/** @param {Def} def @param {(args: string[], offline: boolean) => ReturnType<typeof proc.run>} run */
function auditVersionProblem(def, run) {
  const min = def.one('audit_version_min');
  const got = run(def.all('version_args'), true);
  const version = got.stdout.toString('utf8').trim();
  const triple = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;
  const v = triple.exec(version);
  if (!got.started || got.status !== 0 || got.timedOut || got.overflow || v === null) return 'audit-sdk-version-unavailable';
  const diff = min.split('.').map((n, i) => Number(v[i + 1]) - Number(n)).find((n) => n !== 0) ?? 0;
  return diff < 0 || (diff === 0 && version !== min) ? `audit-requires-sdk-${min}` : '';
}

/** @param {string} s @param {Record<string, string>} vars */
const fill = (s, vars) => s.replace(/\{([a-z_]+)\}/g, (match, name) => vars[name] ?? match);

/**
 * A batch's second restore is offline and reads the audited stage as a package source.
 * A local audit uses online advisory sources but an empty package source, even if the cache changes after the probe.
 * @param {Context} ctx @param {string} id @param {Need} need @param {'probe' | 'local' | 'interactive' | 'batch'} mode
 * @param {string[]} [sources] @param {(downloads: Download[]) => void} [beforeCache]
 * @returns {Result}
 */
export function runRestore(ctx, id, need, mode, sources = [], beforeCache = () => {}) {
  const { def } = need;
  const dir = mkdtempSync(path.join(tmpdir(), 'proofline-restore-'));
  try {
    const file = path.join(dir, def.one('file'));
    const empty = path.join(dir, 'empty');
    const stage = path.join(dir, 'stage');
    const config = path.join(dir, def.all('config_files')[0]);
    const packages = need.packages.map((p) => fill(def.one('package_line'), p));
    const template = def.all('template').flatMap((l) => l === '{packages}' ? packages : [fill(l, { targets: targets(ctx, id, need) })]);
    writeFileSync(file, `${template.join('\n')}\n`);
    writeFileSync(path.join(dir, def.one('neutral_file')), `${def.one('neutral_text')}\n`);
    const env = { ...projectCommandEnv(ctx) };
    for (const [k, v] of def.env) env[k] = fill(v, { root: ctx.root });
    const program = def.one('program');
    const execute = (/** @type {string[]} */ args, /** @type {boolean} */ offline) => {
      /** @type {proc.ProcOptions} */
      const options = { cwd: dir, env, input: '', timeoutMs: offline ? PROBE_MS : TIMEOUT_MS, killSignal: 'SIGKILL', group: true, guard: true, maxBuffer: MAX_OUTPUT };
      return ctx.io.restore ? ctx.io.restore(program, args, options) : proc.run(program, args, options);
    };
    /** @returns {Result} */
    const run = (/** @type {string[]} */ args, /** @type {boolean} */ offline) =>
      restoreResult(def, execute([...def.all('args').map((a) => fill(a, { file })), ...args], offline), offline, mode === 'local');
    if (mode === 'interactive') {
      const r = run([], false);
      return r.status === 'unchecked' ? { ...r, status: 'attention' } : r;
    }
    mkdirSync(empty);
    if (mode === 'probe') {
      const probe = run(def.all('probe_args').map((a) => fill(a, { empty })), true);
      const folders = cacheFolders(dir, def);
      return probe.status === 'ok' && folders.length > 0 ? { ...probe, folders } : { status: 'download', found: probe.found, folders };
    }
    const probe = probeRestore(ctx, id, need);
    if (mode === 'local' && probe.status !== 'ok') return { status: 'download', found: probe.found };
    const why = auditVersionProblem(def, execute);
    if (why !== '') return { status: 'unchecked', found: why };
    return stageRestore(ctx, def, mode, { empty, stage, config }, probe.folders ?? [], sources, run, beforeCache);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

/**
 * @param {Context} ctx @param {Def} def @param {'local' | 'batch'} mode
 * @param {{ empty: string, stage: string, config: string }} dirs @param {string[]} folders @param {string[]} sources
 * @param {(args: string[], offline: boolean) => Result} run @param {(downloads: Download[]) => void} beforeCache
 * @returns {Result}
 */
function stageRestore(ctx, def, mode, { empty, stage, config }, folders, sources, run, beforeCache) {
  const audit = mode === 'batch' ? sources : packageSourceConfig(ctx, def).sources;
  if (audit === null || audit.length === 0) return { status: 'unchecked', found: 'audit-sources-unavailable' };
  mkdirSync(stage);
  const entries = audit.filter((source) => /^https?:/i.test(source))
    .map((source, i) => fill(def.one('audit_source_line'), { source, index: String(i) }));
  const configText = def.all('config_template').flatMap((l) => l === '{audit_sources}' ? entries : [l]);
  writeFileSync(config, `${configText.join('\n')}\n`);
  const isolated = def.all('isolated_args').map((a) => fill(a, { config }));
  const sourceArgs = (/** @type {string[]} */ from) => from.flatMap((source) => def.all('source_args').map((a) => fill(a, { source })));
  const staged = def.all('stage_args').filter((a) => folders.length > 0 || !a.includes('{fallback}'))
    .map((a) => fill(a, { stage, fallback: folders.join(def.one('fallback_separator')) }));
  const r = run([...isolated, ...staged, ...sourceArgs(mode === 'local' ? [empty] : sources), ...(mode === 'batch' ? def.all('lock_args') : [])], false);
  if (mode === 'local') {
    if (r.status === 'attention') return r;
    if (readdirSync(stage).length > 0) return { status: 'download', found: 'stage-not-empty' };
    if (r.status === 'failed') return { ...r, status: 'unchecked' };
    if (r.status === 'ok' && entries.length === 0) return { ...r, status: 'unchecked', found: 'audit-sources-unavailable' };
    return r;
  }
  const { downloads, incomplete } = stagedPackages(stage, def, sources);
  if (incomplete) return { status: 'failed', found: r.status === 'ok' ? 'stage-source-or-metadata-invalid' : `stage-source-or-metadata-invalid,${r.found}`, downloads, incomplete };
  if (r.status !== 'ok') return { ...r, downloads };
  if (entries.length === 0) return { status: 'unchecked', found: 'audit-sources-unavailable', downloads };
  beforeCache(downloads);
  const cache = run([...def.all('probe_args').map((a) => fill(a, { empty: stage })), ...def.all('cache_args')], true);
  return { ...cache, downloads, cacheOutcome: cache.status === 'ok' ? 'installed' : 'cache-failed' };
}

// @ts-check
// A495 (issue 546): the packages PLAN.md `## Dependencies` names are restored BY THE CONTROL PLANE, inside `freeze` / `refreeze`, after the user's `scope` approval of exactly that PLAN.md and
// before the run can reach IMPLEMENTING. The approval is always the user's own `scope` approval: a night batch covers a plan approval, never a scope approval, so nothing is downloaded at night
// without the user (the open request parks the task).
//
// Everything specific to an ecosystem is the `restore` entry of ecosystems.json (the trusted definition): the program and its arguments, the throwaway project file, the grammar of a package name
// and of an EXACT version, and the patterns that read a vulnerability or a failure from the output. Plan text reaches the throwaway file only as a name and a version that match those grammars
// (and SAFE below); the arguments hold no plan text at all. The project file is written to a new folder under the system's temp folder and removed; the project's own files are only read.
// The approval is bound to more than the PLAN.md hash: the request's sealed ledger row holds the hash of the package set and of the package-source configuration files the program reads (root and
// every folder above it), so a source that changed after the question is asked again. The program runs in the throwaway folder, so no file of the project chooses which program code runs.
// The state lives in the run's sealed ledger (event `dependency-restore`), which no role can write.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { projectCommandEnv } from './commandenv.mjs';
import { ecosystemRowsOwn } from './ecodata.mjs';
import { fail } from './errors.mjs';
import { sha256 } from './hash.mjs';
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
  const ecos = [...new Set(rows.filter(([, k, v]) => (k === 'manifests' || k === 'project_files') && scope.some((p) => pathMatches(p, v))).map((r) => r[0]))].sort();
  const eco = ecos.join('+');
  const all = (/** @type {string} */ key) => rows.filter((r) => r[0] === eco && r[1] === `restore.${key}`).map((r) => r[2]);
  const mine = rows.filter((r) => r[0] === eco);
  /** @type {Def} */ const def = {
    all, one: (key) => all(key)[0] ?? '', projectFiles: mine.filter((r) => r[1] === 'project_files').map((r) => r[2]).join(' '),
    env: mine.filter((r) => r[1].startsWith('restore.env.')).map((r) => [r[1].slice('restore.env.'.length), r[2]]),
  };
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

/**
 * The package-source configuration files the program reads for this project (`config_files` of the data): in the root and in every folder above it (a run worktree lies inside the main tree), named
 * relative to the root. The name is compared without case. @param {Context} ctx @param {Def} def @returns {Array<{ name: string, text: string }>}
 */
function configFiles(ctx, def) {
  const wanted = def.all('config_files').map(asciiLower);
  /** @type {Array<{ name: string, text: string }>} */ const out = [];
  for (let d = ctx.root, up = ''; ; d = path.dirname(d), up += '../') {
    /** @type {string[]} */ let names = [];
    try { names = readdirSync(d).filter((n) => wanted.includes(asciiLower(n))).sort(); } catch { /* a folder above the project that may not be listed */ }
    for (const n of names) out.push({ name: `${up}${n}`, text: readBytes(path.join(d, n)) ?? '(unreadable)' });
    if (path.dirname(d) === d) return out;
  }
}

/** @param {Context} ctx @param {Def} def */
export function configDigest(ctx, def) { return sha256(configFiles(ctx, def).map((f) => `${f.name} ${sha256(f.text)}`).join('\n')); }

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
 * @param {string} text @param {Def} def @param {(s: string) => string} plain @returns {string[] | null}
 */
function sourcesOf(text, def, plain) {
  if (text.includes('\0')) return null;
  /** @type {string[]} */ const blocks = [];
  /** @type {string[]} */ const out = [];
  const rest = text.replace(rx(def.one('config_comment'), 'g'), ' ').replace(rx(def.one('config_block'), 'g'), (_, /** @type {string} */ inner) => { blocks.push(inner); return ' '; });
  const left = rx(def.one('config_left'), 'i');
  if (left.test(rest)) return null;
  for (const block of blocks) {
    let whole = true;
    const other = block.replace(rx(def.one('config_entry'), 'g'), (_, /** @type {string} */ attributes) => {
      /** @type {Map<string, string>} */ const at = new Map();
      const junk = attributes.replace(rx(def.one('config_attribute'), 'g'), (_all, /** @type {string} */ k, /** @type {string} */ v) => { at.set(k, v.slice(1, -1)); return ''; });
      const name = at.get(def.one('config_name')); const value = at.get(def.one('config_value'));
      if (name === undefined || value === undefined || !/^\s*\/?$/.test(junk)) whole = false;
      else out.push(`${plain(name)} = ${sourceHost(value)}`);
      return ' ';
    });
    if (!whole || left.test(other) || rx(def.one('config_entry_left'), 'i').test(other)) return null;
  }
  return out.length > MAX_FINDINGS ? null : out;
}

/** The configuration files and the sources they name, for the question. @param {Context} ctx @param {Def} def */
function sourcesText(ctx, def) {
  const plain = (/** @type {string} */ s) => s.replace(/[^A-Za-z0-9 ./_-]/g, '?').slice(0, 80);
  const files = configFiles(ctx, def).map((f) => {
    const list = sourcesOf(f.text, def, plain);
    return `${plain(f.name)}: ${list === null ? 'COULD NOT BE READ FULLY, open the file before you approve' : list.length === 0 ? 'names no source' : list.join(', ')}`;
  });
  return files.length === 0 ? '-' : files.join('; ');
}

/** The `dependency-restore` rows of this package set, oldest first. @param {Context} ctx @param {string} id @param {Need} need */
function rowsOf(ctx, id, need) {
  return ledgerRows(ctx, runDir(ctx, id), 'dependency-restore').map((r) => /^set=([0-9a-f]{64}) status=([a-z]+) after=([0-9]+) config=([0-9a-f]{64}) found=(\S+)$/.exec(r.detail))
    .filter((m) => m !== null && m[1] === need.set).map((m) => /** @type {RegExpExecArray} */ (m)).map((m) => ({ status: m[2], after: Number(m[3]), config: m[4], found: m[5] }));
}

/**
 * What still stands between this package set and the freeze: `settled` (nothing to ask), else the last result (null before the first restore). A reported vulnerability is accepted by the
 * approval that follows it, unless the package sources changed since (then it is restored anew); a failed restore is tried once more under that approval, and the run goes on when it fails in the same way (freeze.mjs `restoreDependencies`).
 * @param {Context} ctx @param {string} id @param {Need} need
 */
export function restoreState(ctx, id, need) {
  const rows = rowsOf(ctx, id, need);
  const newest = rows.at(-1) ?? null;
  const settled = need.unsupported !== '' || newest?.status === 'ok' || newest?.status === 'accepted';
  return { settled, last: settled || newest?.config === need.config ? newest : null };
}

/** What a scope request is bound to besides the PLAN.md hash while a download waits for it, or '' (no download is needed). @param {Context} ctx @param {string} id */
export function restoreBinding(ctx, id) {
  const need = dependencyNeed(ctx, id);
  return need === null || restoreState(ctx, id, need).settled ? '' : `restore_set=${need.set} restore_config=${need.config}`;
}

/**
 * Was the scope request behind FILE (a request, or the approval that names it) asked for the download that is needed now? Read from the sealed ledger row of the request, never from the file:
 * true also when no download is needed. @param {Context} ctx @param {string} id @param {string} file @param {string} plan the PLAN.md hash
 */
export function restoreAsked(ctx, id, file, plan) {
  const binding = restoreBinding(ctx, id);
  if (binding === '') return true;
  const name = gateField(ctx, file, 'request') || file.slice(file.lastIndexOf('/') + 1);
  return ledgerRows(ctx, runDir(ctx, id), 'approval-request').some((r) => r.detail === `scope bound=${plan} request=${name.slice(0, 3)} ${binding}`);
}

/** Does the freeze of this PLAN.md need the user's scope approval for a download? @param {Context} ctx @param {string} id */
export function restoreApprovalNeeded(ctx, id) {
  const need = dependencyNeed(ctx, id);
  return need !== null && !restoreState(ctx, id, need).settled;
}

/** What the approval request says: the packages, that approving downloads them with what they depend on, and the last result (English and Turkish), or null. @param {Context} ctx @param {string} id @returns {[string, string] | null} */
export function restoreAsk(ctx, id) {
  const need = dependencyNeed(ctx, id);
  if (need === null) return null;
  const { settled, last } = restoreState(ctx, id, need);
  if (settled) return null;
  const list = need.packages.map((p) => `${p.name}@${p.version}`).join(' ');
  const sources = sourcesText(ctx, need.def);
  const what = `approving also DOWNLOADS the ${need.eco} packages ${list} AND EVERY PACKAGE THEY DEPEND ON (transitive packages, not listed here) into the local package cache, from the package sources of these configuration files (your own user and machine settings apply too): ${sources}; it also checks them for known vulnerabilities; nothing is downloaded without this approval`;
  const ne = `onay ayrıca şu ${need.eco} paketlerini VE BUNLARIN BAĞLI OLDUĞU BÜTÜN PAKETLERİ (burada listelenmeyen dolaylı paketler) yerel paket önbelleğine İNDİRİR ve bilinen açıklara karşı denetler: ${list}; paket kaynakları şu ayar dosyalarından (kendi kullanıcı ve makine ayarlarınız da geçerlidir): ${sources}; bu onay olmadan hiçbir şey indirilmez`;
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

/**
 * The one download: the throwaway project with exactly the approved packages, restored by the program of the data. Returns `ok`, `attention` (a vulnerability was reported, or the check was
 * incomplete) or `failed`, with what the output named. Called by the freeze only, with the user's approval in hand and without the command locks (it can take minutes). The working folder is the
 * throwaway one, with the `neutral_file` of the data in it, so no file of the project or of a folder above chooses another SDK. The guardian ends the program when this process dies.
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
    writeFileSync(path.join(dir, def.one('neutral_file')), `${def.one('neutral_text')}\n`);
    const env = { ...projectCommandEnv(ctx) };
    for (const [k, v] of def.env) env[k] = v.replace('{root}', () => ctx.root);
    const program = def.one('program');
    const args = def.all('args').map((a) => a.replace('{file}', () => file));
    /** @type {proc.ProcOptions} */ const options = { cwd: dir, env, input: '', timeoutMs: TIMEOUT_MS, killSignal: 'SIGKILL', group: true, guard: true, maxBuffer: MAX_OUTPUT };
    const r = ctx.io.restore ? ctx.io.restore(program, args, options) : proc.run(program, args, options);
    if (r.timedOut) return { status: 'failed', found: 'timeout' };
    if (r.overflow) return { status: 'failed', found: 'output-too-large' };
    if (!r.started || r.status === 127) return { status: 'failed', found: 'program-not-available' };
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

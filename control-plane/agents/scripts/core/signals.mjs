// @ts-check
// Pipeline, tier and risk signals (agent.sh lines 941-1440): what a run's class requires, which tier its changes put it in, which risk
// signals its diff, its plan scope and its plan flags raise, and the focuses and gates they add. Read-only. Values that depend on the
// working tree (changed paths, tier, signals) are computed once per invocation (ctx.once keys `changed:`, `tier:`, `risk:`); a command
// that changes the tree or RUN.yaml calls ctx.forget('changed:'), ctx.forget('tier:'), ctx.forget('risk:') first.
import { accessSync, constants, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { ereToRegExp } from './ere.mjs';
import { grepTextLines, grepTextStatus } from './grepfile.mjs';
import { unsupported } from './errors.mjs';
import { samePath } from './pathin.mjs';
import { baselineFingerprint, pathFingerprint } from './fingerprint.mjs';
import { git, addedLines, cQuote, catBatch, diffNames, numstat, objectExists, show, untrackedPaths, sortUnique } from './git.mjs';
import { ecosystemRows, ecosystemRowsUnion, trustedDefinitionData, trustedDefinitionRows } from './ecodata.mjs';
import { presentEcosystems } from './discover.mjs';
import { unsafePattern } from './regexsafe.mjs';
import { sha256 } from './hash.mjs';
import { asciiLower } from './shellglob.mjs';
import { isFile } from './paths.mjs';
import * as proc from './proc.mjs';
import { COPIED } from './ctlcheck.mjs';
import { WS, authorizedPath, fileText, gatesEnforced, planDestructive, planScope, planSectionPresent, scopePaths, sectionKeyPresent, sectionValue, textLines } from './records.mjs';
import { blockOnlyText, designSurfaceNames, firstGlob, inKnowledgeScope, installedControlPath, isBlockFile, pathMatches, stripProoflineBlock, words } from './scope.mjs';
import { fsAt, utf8Text } from './wirebytes.mjs';
import { RISK_PLAN_FLAGS } from './plan-lint-rules.mjs';

export { RISK_PLAN_FLAGS };

/** @typedef {import('./context.mjs').Context} Context */

// ---- ecosystem data (A173): the risky and dependency globs, read from ecosystems.json as data ----------------------------------------

/**
 * The rows `ecosystemSets` reads (A455 review round 2). In the main tree: the project's definition, as before. In a run worktree, whose `.agents/ecosystems.json` is tracked content a
 * role can rewrite: `add` is the UNION of the trusted main-tree definition (commandenv.mjs `trustedDefinition`) and the worktree's copy, so a copy can add a glob and never remove one;
 * `trusted` is the main-tree definition alone, for the sets whose entries REMOVE a demand. @param {Context} ctx @returns {{ add: string[][] | null, trusted: string[][] | null }}
 */
function ecoRowSets(ctx) {
  return { add: ecosystemRowsUnion(ctx), trusted: ecosystemRows(ctx) };   // A458: the two readers of ecodata.mjs, safe by default and the union asked for by name
}

/**
 * `eco_sets`: the risky set and the dependency set, space-joined, from the flat ecosystem definition. `loaded` is false when the definition is not readable (the config globs alone
 * apply, and `pipeline` prints a warning). Every set here ADDS a review (risky: never tier small; dependency: the dependencies focus; ui, uiAmbiguous, uiDirs, uiConfig: the visual
 * signal and its staleness; A455 `migration`, global and per-ecosystem `migration_paths`, also part of the risky set: the signal, REVIEW_DATA, the tier), so in a run worktree it is
 * the union of the trusted main-tree definition and the worktree's copy (`ecoRowSets`): a copy can add and never remove. Two sets REMOVE something and come from the trusted
 * definition only: `uiExclude` (a backend folder whose scripts raise no visual signal) and `dependencyTrusted` (the manifests the sibling-test lookup skips). The narrow sets of A455
 * that exempt from tests are `trustedMigrationSets`.
 * A458 (fix round 1, S1): `uiTrusted`, `uiAmbiguousTrusted`, `uiDirsTrusted` are the UI sets of the trusted definition alone, for `uiPathHitTrusted`.
 * @param {Context} ctx @returns {{ loaded: boolean, risky: string, dependency: string, dependencyTrusted: string, ui: string, uiAmbiguous: string, uiDirs: string, uiConfig: string, uiExclude: string, migration: string, uiTrusted: string, uiAmbiguousTrusted: string, uiDirsTrusted: string }}
 */
export function ecosystemSets(ctx) {
  return ctx.once('eco-sets', () => {
    const { add: rows, trusted } = ecoRowSets(ctx);
    if (!rows) return { loaded: false, risky: '', dependency: '', dependencyTrusted: '', ui: '', uiAmbiguous: '', uiDirs: '', uiConfig: '', uiExclude: '', migration: '', uiTrusted: '', uiAmbiguousTrusted: '', uiDirsTrusted: '' };
    /** @param {string[][]} src @param {(id: string, key: string) => boolean} want */
    const set = (src, want) => { /** @type {string[]} */ const out = []; for (const [id, key, val] of src) if (want(id ?? '', key ?? '') && val !== undefined && !out.includes(val)) out.push(val); return out.join(' '); };
    const isDep = (/** @type {string} */ id, /** @type {string} */ key) => id !== '*' && (key === 'manifests' || key === 'locks' || key === 'settings');
    return {
      loaded: true,
      risky: set(rows, (id, key) => (id === '*' && key === 'risky_paths') || (id !== '*' && (key === 'risky_paths' || key === 'manifests' || key === 'locks' || key === 'settings')) || key === 'migration_paths'),
      dependency: set(rows, isDep),
      dependencyTrusted: set(trusted ?? [], isDep),
      ui: set(rows, (id, key) => id === '*' && key === 'ui_paths.always'),
      uiAmbiguous: set(rows, (id, key) => id === '*' && key === 'ui_paths.ambiguous'),
      uiDirs: set(rows, (id, key) => id === '*' && key === 'ui_dirs'),
      uiConfig: set(rows, (id, key) => id === '*' && key === 'ui_config'),
      uiExclude: set(trusted ?? [], (id, key) => id === '*' && key === 'ui_exclude'),
      migration: set(rows, (_id, key) => key === 'migration_paths'),
      // A458 (fix round 1, S1): the same three UI sets from the trusted definition alone, for a use of a UI path match as an EXCEPTION (a path that explains a change away)
      uiTrusted: set(trusted ?? [], (id, key) => id === '*' && key === 'ui_paths.always'),
      uiAmbiguousTrusted: set(trusted ?? [], (id, key) => id === '*' && key === 'ui_paths.ambiguous'),
      uiDirsTrusted: set(trusted ?? [], (id, key) => id === '*' && key === 'ui_dirs'),
    };
  });
}

/** `eco_warning`: the line `pipeline` prints without the "warning: " head. */
export const ECO_WARNING = '.agents/ecosystems.json is missing or empty, so the risky-path and dependency sets are empty and only the config.yaml globs apply: run proofline upgrade (proofline doctor shows it)';

// ---- pipeline -------------------------------------------------------------------------------------------------------------------

/** `pipeline_value CLASS KEY` @param {Context} ctx @param {string} cls @param {string} key */
export function pipelineValue(ctx, cls, key) { return ctx.config().get(`pipelines.${cls}.${key}`, ''); }
/** @param {string} c */
export function pipelineClassValid(c) { return c === 'TRIVIAL' || c === 'STANDARD' || c === 'COMPLEX' || c === 'CRITICAL'; }
/** @param {Context} ctx @param {string} dir */
export function pipelineClass(ctx, dir) { return sectionValue(ctx, dir, 'pipeline', 'classification'); }
/** @param {Context} ctx @param {string} dir */
export function pipelineDeclared(ctx, dir) { return gatesEnforced(ctx, dir) && sectionKeyPresent(ctx, dir, 'pipeline', 'classification'); }

/** `pipeline_needs ID evidence|qa|architect` @param {Context} ctx @param {string} dir @param {string} what */
export function pipelineNeeds(ctx, dir, what) {
  const cls = pipelineClass(ctx, dir);
  if (pipelineDeclared(ctx, dir) && pipelineClassValid(cls)) return pipelineValue(ctx, cls, what);
  return what === 'evidence' ? 'yes' : 'no';
}

/** `pipeline_review ID` @param {Context} ctx @param {string} dir */
export function pipelineReview(ctx, dir) {
  const cls = pipelineClass(ctx, dir);
  const v = pipelineValue(ctx, cls, 'review');
  if (v === 'yes' || v === 'no') return v;
  if (v === 'optional') return sectionValue(ctx, dir, 'pipeline', 'review') === 'yes' ? 'yes' : 'no';
  return 'no';
}

/** `run_autonomy ID` @param {Context} ctx @param {string} dir */
export function runAutonomy(ctx, dir) {
  const a = sectionValue(ctx, dir, 'execution', 'autonomy');
  if (a === 'supervised' || a === 'autonomous') return a;
  return ctx.config().get(`autonomy.${pipelineClass(ctx, dir)}`, 'supervised');
}

// ---- changed paths and the tier -------------------------------------------------------------------------------------------------

/** `repository_base_sha`, HEAD when pending. @param {Context} ctx @param {string} dir */
function baseOrHead(ctx, dir) {
  const b = sectionValue(ctx, dir, 'repository', 'base_sha');
  return b === '' || b === 'PENDING' ? 'HEAD' : b;
}

/** `control_plane_only PATH`: an installed file, or AGENTS.md/CLAUDE.md whose text outside the proofline block equals HEAD's. @param {Context} ctx @param {string} p */
export function controlPlaneOnly(ctx, p) {
  if (installedControlPath(ctx, p)) return true;
  if (!isBlockFile(p)) return false;
  const f = fsAt(ctx.root, p);
  let l; try { l = lstatSync(f); } catch { return false; }
  if (!l.isFile()) return false;
  const head = show(ctx, `HEAD:${p}`);
  const cur = fileText(ctx, f) ?? '';
  if (head === null) {
    if (objectExists(ctx, `HEAD:${p}`)) return false;
    return blockOnlyText(cur);
  }
  return sha256(stripProoflineBlock(head)) === sha256(stripProoflineBlock(cur));
}

/**
 * Windows rule of `hasExecuteBit`, fail CLOSED (true = counts as executable, so the page is NOT treated as a plain doc). The path is literal (`--literal-pathspecs`: `[`, `*`, `?`, `\` and a
 * leading `:` are legal in NTFS names and pathspec magic otherwise, so a decoy `x1.md` could answer for `x[1].md`), the output is NUL separated and EVERY entry is read: any entry whose
 * path equals PATH exactly with mode 100755, at any stage (an unmerged file has stages 1 to 3), makes it executable. A git that fails, or output that is not index entries, is "executable".
 * @param {Context} ctx @param {string} p
 */
export function indexHoldsExecutable(ctx, p) {
  const r = git(ctx, ['--literal-pathspecs', 'ls-files', '-s', '-z', '--', p]);
  if (r.status !== 0) return true;
  const want = Buffer.from(p, 'utf8').toString('latin1');   // git() decodes the bytes as latin1
  for (const e of r.out.split('\0')) {
    if (e === '') continue;
    const m = /^(\d{6}) [0-9a-f]{40,64} ([0-3])\t([^]*)$/.exec(e);
    if (m === null) return true;
    if (m[3] === want && m[1] === '100755') return true;
  }
  return false;
}

/**
 * Is PATH executable by the file system's own rule? POSIX: the execute bit. Windows (A266): NTFS has none and `accessSync(X_OK)` answers yes for every file, so every page would
 * count as an executable doc; the only execute bit a Windows tree can carry is git's own (`update-index --chmod=+x`, mode 100755), so the index decides there (a file that is not
 * tracked cannot hold one). The check is not weaker than the POSIX one: a page that is committed or staged as 100755 still counts.
 * @param {Context} ctx @param {string | Buffer} f @param {string} p @param {string} platform
 */
function hasExecuteBit(ctx, f, p, platform) {
  if (platform === 'win32') return indexHoldsExecutable(ctx, p);
  try { accessSync(f, constants.X_OK); return true; } catch { return false; }
}

/**
 * `knowledge_doc_file PATH`: a regular, non-executable, non-symlink file with a documentation extension, with no linked folder on the way.
 * @param {Context} ctx @param {string} p @param {string} [platform] the host platform (a seam for tests) @param {(x: string) => string} [real] the real-path function (a seam for tests)
 */
export function knowledgeDocFile(ctx, p, platform = process.platform, real = realpathSync) {
  const f = fsAt(ctx.root, p);
  try {
    const l = lstatSync(f);
    if (!l.isFile()) return false;
    if (hasExecuteBit(ctx, f, p, platform)) return false;
  } catch { return false; }
  if (!/\.(md|mdx|rst|adoc|html|txt|png|jpg|jpeg|gif|svg|webp)$/.test(p)) return false;
  // the folder must be the one the path names (no link on the way); `realpathSync` answers backslashes on Windows, so both sides are compared in the core's one path form
  // A475: both sides as text (the folder the path names, its bytes decoded), so a non-ASCII folder is compared as itself; fix round 1: a path that is not valid UTF-8 has no
  // text spelling that names the same folder as the bytes checked above, so it is no documentation file (false), never compared in another spelling
  const dirText = utf8Text(path.posix.dirname(p));
  if (dirText === null || utf8Text(p) === null) return false;
  try { return samePath(real(dirText === '.' ? ctx.root : `${ctx.root}/${dirText}`), `${real(ctx.root)}/${dirText}`.replace(/\/\.$/, ''), platform); } catch { return false; }
}

/** `fingerprint_path` where a failure is printed and read as empty (a `$(...)` inside a test). @param {Context} ctx @param {string} p */
function fpOrEmpty(ctx, p) {
  try { return pathFingerprint(ctx, p); } catch (e) {
    if (e instanceof Error && e.name === 'ProoflineError') { ctx.err(`${e.message}\n`); return ''; }
    throw e;
  }
}

/**
 * `task_changed_paths ID`: the paths the task changed against repository.base_sha (tracked, staged or not, plus untracked), minus the run
 * directory, .agents/local/, the task files directory, control-plane files the plan does not name, the knowledge step's documents after
 * CODE_DONE and baseline files whose content is unchanged.
 * @param {Context} ctx @param {string} dir @returns {string[]}
 */
export function taskChangedPaths(ctx, dir) { return changedInfo(ctx, dir).paths; }

/**
 * `taskChangedPaths` with where each path came from: `diff` holds the ones `git diff BASE` lists (tracked, or present at the base), the
 * others are untracked and so new. This replaces a `ls-files --error-unmatch` and a `cat-file -e` per path.
 * @param {Context} ctx @param {string} dir @returns {{ paths: string[], diff: Set<string> }}
 */
export function changedInfo(ctx, dir) {
  return ctx.once(`changed:${dir}`, () => {
    const base = baseOrHead(ctx, dir);
    const tasks = ctx.config().get('tasks.dir', '.agents/tasks');
    const sc = planScope(ctx, dir);
    const maps = sc.ok ? sc.rows : [];
    const hs = sectionValue(ctx, dir, 'handoff', 'state');
    const ks = hs === 'CODE_DONE' || hs === 'DONE';
    const diffList = diffNames(ctx, base);
    const list = sortUnique([...diffList, ...untrackedPaths(ctx)]);
    const tracked = new Set(diffList);
    /** @type {string[]} */ const out = [];
    for (const p of list) {
      if (p === '') continue;
      if (p.startsWith('.agents/runs/') || p.startsWith('.agents/local/') || p.startsWith(`${tasks}/`)) continue;
      // A472 fix round 2: in a run worktree the untracked runtime settings the control plane copied in are its copies (refreshed before every dispatch), never the task's change
      if (COPIED.includes(p) && !tracked.has(p) && ctx.controlRoot !== ctx.root) continue;
      const named = authorizedPath(maps, p);
      if (ks && inKnowledgeScope(ctx, p) && !named && knowledgeDocFile(ctx, p)) continue;
      if (p.startsWith('.agents/') && !named) continue;
      if (!named && controlPlaneOnly(ctx, p)) continue;
      let prior = baselineFingerprint(ctx, 'tracked', p, dir);
      if (prior === '') prior = baselineFingerprint(ctx, 'untracked', p, dir);
      if (prior !== '' && prior === fpOrEmpty(ctx, p)) continue;
      out.push(p);
    }
    return { paths: out, diff: new Set(diffList) };
  });
}

/**
 * The changed line count (added + deleted) of each path against the base; a binary file counts as large. Batched: the same numbers as
 * `path_changed_lines` for every path, with one git call in all.
 * @param {Context} ctx @param {string} dir @param {string[]} paths @returns {Map<string, number>}
 */
export function pathChangedLines(ctx, dir, paths) {
  const base = baseOrHead(ctx, dir);
  const { diff } = changedInfo(ctx, dir);
  /** @type {Map<string, number>} */ const out = new Map();
  if (paths.length === 0) return out;
  const stats = numstat(ctx, base, paths.filter((p) => diff.has(p)));
  for (const p of paths) {
    if (diff.has(p)) { out.set(p, stats.get(p) ?? 0); continue; }
    const f = fsAt(ctx.root, p);
    if (isFile(f)) {
      const buf = readFileSync(f);
      if (buf.length === 0) { out.set(p, 0); continue; }
      const text = !buf.includes(0) && buf.some((b) => b !== 0x0a);
      out.set(p, text ? buf.filter((b) => b === 0x0a).length : 100000);
    } else out.set(p, 0);
  }
  return out;
}

/** @param {string} t */
export function tierRank(t) { return t === 'docs' ? 0 : t === 'small' ? 1 : t === 'full' ? 2 : -1; }
/** @param {string} a @param {string} b */
export function tierMax(a, b) { return tierRank(a) >= tierRank(b) ? a : b; }

/** `risk_names`: the signal names that have a paths or content key with a value, sorted. @param {Context} ctx @returns {string[]} */
export function riskNames(ctx) {
  return ctx.once('risk-names', () => {
    const s = new Set();
    for (const l of riskConfigLines(ctx)) {
      const key = l.split('=')[0];
      const val = l.split('=')[1] ?? '';
      const m = /^risk\.([a-z_]+)\.(paths|content)$/.exec(key);
      if (m && val !== '') s.add(m[1]);
    }
    return [...s].sort();
  });
}

/** A config number that feeds a comparison; a value the shell's `[` would reject leaves the command to the shell. @param {string} v */
function numberOrBridge(v) {
  if (!/^[0-9]+$/.test(v) || v.length > 15) throw unsupported(`not a number: ${v}`);
  return Number(v);
}

/**
 * `tier_compute ID`: docs | small | full from the changed paths.
 * @param {Context} ctx @param {string} dir
 */
export function tierCompute(ctx, dir) {
  return ctx.once(`tier:compute:${dir}`, () => {
    const cfg = ctx.config();
    if (pipelineClass(ctx, dir) === 'CRITICAL') return 'full';
    const eco = ecosystemSets(ctx);
    const cl = cfg.get('review.code_like_markdown', '.agents/** skills/** roles/** adapters/** .claude/** .codex/** AGENTS.md CLAUDE.md **/SKILL.md **/*.prompt.md');
    let rp = `${cfg.get('review.risky_paths', '')} ${eco.risky}`;
    if (rp.startsWith(' ')) rp = rp.slice(1);
    const mg = ` ${migrationGlobs(ctx)}`;   // A455: the config's migration paths and the ecosystem migration set
    const changed = taskChangedPaths(ctx, dir);
    const lines = pathChangedLines(ctx, dir, changed);
    let docs = true; let risky = false; let files = 0; let total = 0;
    for (const p of changed) {
      files++; total += lines.get(p) ?? 0;
      if (rp !== '' && pathMatches(p, rp)) { risky = true; docs = false; }
      else if (mg.slice(1) !== '' && pathMatches(p, mg) && !pathMatches(p, '*.md *.mdx *.rst *.adoc')) { risky = true; docs = false; }
      else if (pathMatches(p, cl) || !pathMatches(p, '*.md *.mdx *.rst *.adoc *.txt')) docs = false;
    }
    let t;
    if (docs) t = 'docs';
    else if (files <= numberOrBridge(cfg.get('review.small_max_files', '2')) && total <= numberOrBridge(cfg.get('review.small_max_lines', '30')) && !risky) t = 'small';
    else t = 'full';
    if (pipelineReview(ctx, dir) === 'yes') t = tierMax(t, 'small');
    return t;
  });
}

/** `tier_effective ID`: the recorded tier or the computed one, whichever is higher. @param {Context} ctx @param {string} dir */
export function tierEffective(ctx, dir) {
  const rec = sectionValue(ctx, dir, 'pipeline', 'tier');
  const now = tierCompute(ctx, dir);
  return rec === 'docs' || rec === 'small' || rec === 'full' ? tierMax(rec, now) : now;
}

// ---- risk signals (A78) ---------------------------------------------------------------------------------------------------------

const RISK_FLAGS = `${RISK_PLAN_FLAGS} data_change destructive ui`;

/** `risk_focus_role FOCUS` @param {string} f */
export function riskFocusRole(f) {
  switch (f) {
    case 'contract': case 'concurrency': case 'performance': case 'config': case 'migration': return 'reviewer';
    case 'visual': return 'qa';
    case 'dependencies': case 'logging': return 'security_reviewer';
    default: return '';
  }
}

/** `risk_focus_on_gate FOCUS GATE` @param {string} f @param {string} g */
export function riskFocusOnGate(f, g) {
  switch (`${f}:${g}`) {
    case 'contract:REVIEW_RULES': case 'concurrency:REVIEW_RULES': case 'performance:REVIEW_RULES': case 'config:REVIEW_RULES':
    case 'contract:REVIEW_SMALL': case 'concurrency:REVIEW_SMALL': case 'performance:REVIEW_SMALL': case 'config:REVIEW_SMALL':
    case 'migration:REVIEW_DATA': case 'visual:QA': case 'dependencies:SECURITY': case 'logging:SECURITY': return true;
    default: return false;
  }
}

/** `plan_flag PLAN FLAG` -> yes | no. @param {string | null} plan @param {string} flag */
export function planFlag(plan, flag) {
  if (plan === null) return 'no';
  if (flag === 'data_change') return planSectionPresent(plan, 'Data') ? 'yes' : 'no';
  if (flag === 'ui') return planSectionPresent(plan, 'UI') ? 'yes' : 'no';
  if (flag === 'destructive') return planDestructive(plan) === 'yes' ? 'yes' : 'no';
  let inRisk = false;
  const yes = new RegExp(`^${flag}:${WS}*yes(${WS}|$)`);
  for (const line of textLines(plan)) {
    if (line.startsWith('## ')) { inRisk = new RegExp(`^## Risk${WS}*$`).test(line); continue; }
    if (inRisk && yes.test(line.replace(new RegExp(`^[-*]${WS}*`), ''))) return 'yes';
  }
  return 'no';
}

/** The `risk_config` block: the lines the freeze binds (risk., performance., non-empty security. and contract. keys, the ecosystem set). @param {Context} ctx @returns {string[]} */
export function riskConfigLines(ctx) {
  return ctx.once('risk-config', () => {
    const lines = ctx.config().lines.filter((l) => /^(risk\.|performance\.|security\..*=.|contract\..*=.)/.test(l));
    const dep = ecosystemSets(ctx).dependency;
    if (dep !== '') lines.push(`risk.ecosystems.dependencies=${dep}`);
    return lines;
  });
}

/** @param {string[]} lines */
const hashLines = (lines) => sha256(lines.length === 0 ? '' : `${lines.join('\n')}\n`);

/** The digest the freeze binds: `risk_config | sha256`. @param {Context} ctx */
export function riskConfigHash(ctx) { return hashLines(riskConfigLines(ctx)); }

/** `risk_freeze_ok RECORDED` -> the hash is the current block or one of the bounded legacy forms. @param {Context} ctx @param {string} h */
export function riskFreezeOk(ctx, h) {
  const all = riskConfigLines(ctx);
  const noeco = all.filter((l) => !l.startsWith('risk.ecosystems.'));
  const legacy = all.filter((l) => !/^risk\.log_sensitive[.=]/.test(l));
  const legacyNoeco = legacy.filter((l) => !l.startsWith('risk.ecosystems.'));
  return [all, noeco, legacy, legacyNoeco].some((x) => hashLines(x) === h);
}

/** `risk_eco_unbound ID`: the run was frozen on a block without the ecosystem set (it keeps its own paths). @param {Context} ctx @param {string} dir */
function riskEcoUnbound(ctx, dir) {
  const h = sectionValue(ctx, dir, 'freeze', 'risk_sha256');
  if (h === '') return false;
  const all = riskConfigLines(ctx);
  const noeco = all.filter((l) => !l.startsWith('risk.ecosystems.'));
  const legacyNoeco = all.filter((l) => !/^risk\.log_sensitive[.=]/.test(l)).filter((l) => !l.startsWith('risk.ecosystems.'));
  return h !== hashLines(all) && (h === hashLines(noeco) || h === hashLines(legacyNoeco));
}

/** `risk_legacy_frozen ID`: frozen on the block without risk.log_sensitive. @param {Context} ctx @param {string} dir */
export function riskLegacyFrozen(ctx, dir) {
  const h = sectionValue(ctx, dir, 'freeze', 'risk_sha256');
  if (h === '') return false;
  const all = riskConfigLines(ctx);
  const noeco = all.filter((l) => !l.startsWith('risk.ecosystems.'));
  const legacy = all.filter((l) => !/^risk\.log_sensitive[.=]/.test(l));
  const legacyNoeco = legacy.filter((l) => !l.startsWith('risk.ecosystems.'));
  return h !== hashLines(all) && h !== hashLines(noeco) && (h === hashLines(legacy) || h === hashLines(legacyNoeco));
}

/**
 * A340: a path that is test code for the visual decisions. Deliberately STRICTER than `testCodePath` (which also reads `*Test.*` and any `test/` folder): `ABTest.tsx`, `HearingTest.vue` and
 * `src/app/test/page.tsx` are product UI. Test code is a file named `*.test.*` or `*.spec.*`, a file named `*_test.*` unless it is an unambiguous UI type (`speed_test.tsx`, `hearing_test.vue`
 * are UI), a path under a root-level `tests/`, `test/`, `__tests__/`, `spec/`, `e2e/` or `cypress/` folder, or one with a `__tests__/` segment. The comparison ignores case. A456 (issue 488 C-5):
 * the generic part stays this deliberately stricter copy (the UI names above are product), and the per-ecosystem test layouts of `trustedTestPaths` (the data the ONE test-path rule of
 * testpaths.mjs reads) count here too; tests/core/tdd-paths-488.test.mjs keeps the two in step.
 * @param {Context} ctx @param {string} p
 */
export function strictTestPath(ctx, p) {
  return strictTestWith(uiData(ctx), p);
}

/**
 * The UI data of ecosystems.json and the surface paths as lists and lower-cased strings, built once per invocation (`ctx.once`): `uiPathHit` runs for every changed path, and the
 * surface lookup walks the whole config. TRUSTED (A458 fix round 1, S1): the sets of the trusted definition alone. @param {Context} ctx @param {boolean} [trusted]
 */
function uiData(ctx, trusted = false) {
  return ctx.once(trusted ? 'ui-data-trusted' : 'ui-data', () => {
    const eco = ecosystemSets(ctx);
    if (trusted) return { always: words(eco.uiTrusted), ambiguous: words(eco.uiAmbiguousTrusted), front: asciiLower(`${eco.uiDirsTrusted} ${designSurfacePaths(ctx)}`), exclude: eco.uiExclude, tests: trustedTestPaths(ctx) };
    return { always: words(eco.ui), ambiguous: words(eco.uiAmbiguous), front: asciiLower(`${eco.uiDirs} ${designSurfacePaths(ctx)}`), exclude: eco.uiExclude, tests: trustedTestPaths(ctx) };
  });
}

/** @param {{ always: string[], tests?: string }} d @param {string} p */
function strictTestWith(d, p) {
  // A456: a test layout of an ecosystem (`*.Tests/`, `spec/**/*.rb`, `tests.py`, SwiftPM `Tests/`: per-ecosystem `test_paths`, the same data testpaths.mjs reads) is test code here too
  if (d.tests && pathMatches(p, d.tests)) return true;
  const l = asciiLower(p);
  const b = l.slice(l.lastIndexOf('/') + 1);
  if (/\.(test|spec)\.[^/]*$/.test(b)) return true;
  if (/_test\.[^/]*$/.test(b) && firstGlob(l, d.always) === null) return true;
  return /^(tests|test|__tests__|spec|e2e|cypress)\//.test(l) || l.includes('/__tests__/');
}

/**
 * A340, the ONE predicate behind the `ui_path` signal and the stale decision of the visual focus: the glob that makes PATH a UI file, or null. An unambiguous frontend type
 * (`global.ui_paths.always`) always; a script type (`ui_paths.ambiguous`) only under a `global.ui_dirs` directory or a design-surface path and not under a `global.ui_exclude` backend route folder (`pages/api`); never a strict test path. Case is ignored.
 * @param {Context} ctx @param {string} p @returns {string | null}
 */
export function uiPathHit(ctx, p) { return uiHitWith(uiData(ctx), p); }

/**
 * A458 (fix round 1, S1): `uiPathHit` over the TRUSTED UI sets only, for every use where a UI match is an EXCEPTION that explains a change away or skips a branch (a run worktree's
 * copy of ecosystems.json can add `ui_paths` or `ui_dirs`, which must never remove a demand). In the main tree it gives what `uiPathHit` gives. @param {Context} ctx @param {string} p @returns {string | null}
 */
export function uiPathHitTrusted(ctx, p) { return uiHitWith(uiData(ctx, true), p); }

/** @param {{ always: string[], ambiguous: string[], front: string, exclude: string }} d @param {string} p @returns {string | null} */
function uiHitWith(d, p) {
  if (strictTestWith(d, p)) return null;
  const l = asciiLower(p);
  const hit = firstGlob(l, d.always);
  if (hit !== null) return hit;
  if (d.front.trim() === '' || !pathMatches(l, d.front)) return null;
  return d.exclude !== '' && pathMatches(l, d.exclude) ? null : firstGlob(l, d.ambiguous);
}

/** The `paths` globs of every design surface of the config, space-joined (A340). @param {Context} ctx */
export function designSurfacePaths(ctx) {
  let out = '';
  for (const s of designSurfaceNames(ctx)) out += ` ${ctx.config().get(`design_docs.design.surfaces.${s}.paths`, '')}`;
  return out.trim();
}

/**
 * `risk_paths ID NAME`: the globs of one signal, plus the ecosystem set when its check is `dependencies`, plus the ecosystem migration set when its check is `migration` (A455).
 * The migration set is not bound into `freeze.risk_sha256` (like the risky and UI sets). In a run worktree it is the union of the trusted main-tree definition and the worktree's
 * copy (`ecosystemSets`), so a role editing that copy can add a migration glob and never remove one; the main tree's definition changes only through `proofline upgrade` or the
 * user, and such a change while a run is open can change the set for a frozen run (docs/limits.md A455.1). @param {Context} ctx @param {string} dir @param {string} name
 */
export function riskPaths(ctx, dir, name) {
  const cfg = ctx.config();
  let g = cfg.get(`risk.${name}.paths`, '');
  const eco = ecosystemSets(ctx);
  const check = cfg.get(`risk.${name}.check`, '');
  if (check === 'dependencies' && eco.dependency !== '' && !riskEcoUnbound(ctx, dir)) g = `${g} ${eco.dependency}`;
  if (check === 'migration' && eco.migration !== '') g = `${g} ${eco.migration}`;
  return g.startsWith(' ') ? g.slice(1) : g;
}

/**
 * A455: the globs of every signal whose check is `migration` (the config's paths and the ecosystem migration set): the WIDE set, which raises the signal, REVIEW_DATA and
 * the tier. It never exempts a file from a test (`migrationFile` does, from the narrow set). @param {Context} ctx @returns {string}
 */
export function migrationGlobs(ctx) {
  return ctx.once('migration-globs', () => {
    let g = '';
    for (const n of riskNames(ctx)) if (ctx.config().get(`risk.${n}.check`, '') === 'migration') g += ` ${riskPaths(ctx, '', n)}`;
    return g.trim();
  });
}

/**
 * A455: the NARROW sets that remove a demand, read from the TRUSTED definition only (commandenv.mjs `trustedDefinition`: the main tree's `.agents/ecosystems.json` beside the
 * trusted scripts, else the running core's own copy; never a run worktree's copy, which a role can rewrite). `files`: `migration_files` of every ecosystem and of `global`, the
 * file shapes a migration tool writes into its own folder (a `/source/flags` entry is a regular expression on the whole path, anything else a glob); `generated`: per-ecosystem
 * `generated_paths`, the files the tool writes beside a migration that nobody edits by hand. @param {Context} ctx @returns {{ files: Array<RegExp | string>, generated: string }}
 */
export function trustedMigrationSets(ctx) {
  return ctx.once('eco-trusted-migration', () => {
    const rows = trustedDefinitionRows(ctx);   // A458: through the one resolver (the trusted definition, or the core's own copy for a stand-in context)
    /** @type {Array<RegExp | string>} */ const files = []; /** @type {string[]} */ const gen = [];
    if (!rows) return { files, generated: '' };
    for (const [id, key, val] of rows) {
      if (key === 'migration_files' && val !== '') {
        const m = /^\/(.*)\/([a-z]*)$/s.exec(val);
        // A456 T6: a pattern that does not compile or can backtrack badly exempts nothing (regexsafe.mjs, the check the validator applies)
        if (m) { if (unsafePattern(m[1] ?? '', m[2] ?? '') === '') files.push(new RegExp(m[1] ?? '', m[2])); } else files.push(val);
      }
      if (id !== '*' && key === 'generated_paths' && val !== '' && !gen.includes(val)) gen.push(val);
    }
    return { files, generated: gen.join(' ') };
  });
}

/**
 * The ids of the ecosystems the project has (discover.mjs `presentEcosystems` on the project root over the TRUSTED definition), walked once per command and shared by the readers
 * whose entries remove a demand (`trustedTestPaths`, A456; `trustedManifestGlobs`, A473); null when the walk fails. @param {Context} ctx @param {any} data the trusted definition (both callers read it through the one resolver) @returns {string[] | null}
 */
function trustedPresentIds(ctx, data) {
  return ctx.once('eco-trusted-present', () => { try { return presentEcosystems(ctx.root, data); } catch { return null; } });
}

/**
 * A456 (issue 488 C-5, T10): the `test_paths` of the ecosystems the project has (discover.mjs `presentEcosystems` on the project root, the reader `command_env` uses), from the TRUSTED
 * definition, space-joined: the test layouts of an ecosystem by its own convention. They REMOVE a demand (a test path has no TDD demand, no scope count, no sibling lookup, and most
 * review gates skip it), so a run worktree's copy, which a role can edit, is never read, and a layout of an ecosystem the project does not have (`tests.py` in a Go project) never
 * applies. @param {Context} ctx @returns {string}
 */
export function trustedTestPaths(ctx) {
  return ctx.once('eco-trusted-test-paths', () => {
    const data = trustedDefinitionData(ctx);   // A458: through the one resolver of ecodata.mjs
    if (!data || !Array.isArray(data.ecosystems)) return '';
    const ids = trustedPresentIds(ctx, data);
    if (ids === null) return '';
    /** @type {string[]} */ const out = [];
    for (const e of data.ecosystems) {
      if (!ids.includes(e?.id) || !Array.isArray(e.test_paths)) continue;
      for (const val of e.test_paths) if (typeof val === 'string' && val !== '' && !/\s/.test(val) && !out.includes(val)) out.push(val);
    }
    return out.join(' ');
  });
}

/** A455: the path kind `generated` (`generated_paths` of the trusted definition): a file a migration tool writes beside a migration and nobody edits by hand. @param {Context} ctx @param {string} p */
export function generatedPath(ctx, p) {
  const g = trustedMigrationSets(ctx).generated;
  return g !== '' && pathMatches(p, g);
}

/**
 * A455 (issue 488 B-5): a migration file, the NARROW set: a path a `migration_files` entry of the trusted definition matches, or a generated path; never a document. No RED or
 * GREEN is asked for it, no sibling test is looked up, it is not the implementation file a GREEN must change and it is not mutated: the data-design migration validation of
 * REVIEW_DATA proves it. The callers print the paths they exempt (`migrationExemptNote`). @param {Context} ctx @param {string} p
 */
export function migrationFile(ctx, p) {
  if (p.includes('\n') || pathMatches(p, '*.md *.mdx *.rst *.adoc *.txt')) return false;
  if (generatedPath(ctx, p)) return true;
  return trustedMigrationSets(ctx).files.some((f) => (typeof f === 'string' ? pathMatches(p, f) : f.test(p)));
}

/** A455: the one line that names the paths exempted from the test demand as migration files ('' when none). @param {string[]} paths */
export function migrationExemptNote(paths) {
  const u = [...new Set(paths)].sort();
  return u.length === 0 ? '' : `note: no test asked for these migration files (ecosystems.json migration_files and generated_paths; REVIEW_DATA's migration focus proves them, A455): ${u.map(cQuote).join(' ')}\n`;   // c-quoted: a path prints no raw control character
}

/**
 * A473 (issue 517): the `manifests` and `solution_files` of the ecosystems the project has (discover.mjs `presentEcosystems` on the project root, as `trustedTestPaths`), from the
 * TRUSTED definition, space-joined. They REMOVE the test demand (`manifestFile`), so a run worktree's copy, which a role can edit, is never read, and a manifest name of an ecosystem
 * the project does not have (`package.json` in a .NET project) never applies. @param {Context} ctx @returns {string}
 */
export function trustedManifestGlobs(ctx) {
  return ctx.once('eco-trusted-manifests', () => {
    const data = trustedDefinitionData(ctx);   // A458: through the one resolver of ecodata.mjs
    if (!data || !Array.isArray(data.ecosystems)) return '';
    const ids = trustedPresentIds(ctx, data);
    if (ids === null) return '';
    /** @type {string[]} */ const out = [];
    for (const e of data.ecosystems) {
      if (!ids.includes(e?.id)) continue;
      for (const key of ['manifests', 'solution_files']) {
        if (!Array.isArray(e[key])) continue;
        for (const val of e[key]) if (typeof val === 'string' && val !== '' && !/\s/.test(val) && !out.includes(val)) out.push(val);
      }
    }
    return out.join(' ');
  });
}

/**
 * A473 (issue 517): a build manifest, a path the trusted `manifests` or `solution_files` of a present ecosystem match (`trustedManifestGlobs`): a project file, a central package
 * version file, a solution file. No assertion can fail for it (reverting it breaks the build, and a compile error is no RED), so no RED or GREEN is asked for it and it is not the
 * implementation file a GREEN must change; the review focuses, the risk signals, SECURITY and the plan's verification commands (the build) still read it. The callers print the
 * paths they exempt (`manifestExemptNote`). @param {Context} ctx @param {string} p
 */
export function manifestFile(ctx, p) {
  if (p.includes('\n')) return false;
  const g = trustedManifestGlobs(ctx);
  return g !== '' && pathMatches(p, g);
}

/** A473 (issue 517): the one line that names the scope's manifests exempted from the test demand ('' when none). @param {string[]} paths */
export function manifestExemptNote(paths) {
  const u = [...new Set(paths)].sort();
  return u.length === 0 ? '' : `note: no test asked for these manifests: ${u.map(cQuote).join(' ')}\n`;
}

/** A473 (issue 516): the one line that names the scope's test code exempted from the test demand ('' when none). @param {string[]} paths */
export function testCodeExemptNote(paths) {
  const u = [...new Set(paths)].sort();
  return u.length === 0 ? '' : `note: no test asked for these test files (test code is proved through the RED and GREEN of the product path it covers): ${u.map(cQuote).join(' ')}\n`;
}

/** @typedef {{ migration: string[], test: string[], manifest: string[] }} EvidenceExempt the scope paths the worker-evidence check asked no test for, by kind (A455, A473) */

/** A473: the note lines of the paths the worker-evidence check exempted: migration files (A455), test code and manifests, in that order ('' when none). @param {EvidenceExempt} x */
export function evidenceExemptNotes(x) {
  return migrationExemptNote(x.migration) + testCodeExemptNote(x.test) + manifestExemptNote(x.manifest);
}

/** Verbatim copy of contract-proof's NOT_A_CONTRACT (risk-test asserts equality, A92). */
export const RISK_NOT_CONTRACT = '(^|\\/)(package(-lock)?\\.json|npm-shrinkwrap\\.json|composer\\.json|(ts|js)config[^/]*\\.json|openapitools\\.json|openapi-generator-config\\.ya?ml|\\.eslintrc[^/]*|\\.prettierrc[^/]*|\\.babelrc[^/]*|babel\\.config\\.json|\\.stylelintrc[^/]*|\\.markdownlint[^/]*|lerna\\.json|nx\\.json|turbo\\.json|renovate\\.json|deno\\.jsonc?|bower\\.json|pnpm-(lock|workspace)\\.yaml|\\.pre-commit-config\\.yaml|\\.gitlab-ci\\.yml|docker-compose[^/]*\\.ya?ml|compose\\.ya?ml|mkdocs\\.ya?ml|\\.readthedocs\\.ya?ml|codecov\\.ya?ml|dependabot\\.ya?ml)$|^\\.github\\/(workflows|actions|ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE|DISCUSSION_TEMPLATE)\\/|^\\.github\\/(dependabot|labeler|release|stale|FUNDING|config)\\.ya?ml$|^(\\.vscode|\\.idea|\\.agents|\\.devcontainer)\\/';

/** @param {string} c */
const isAlpha = (c) => /[A-Za-z]/.test(c);
/** ASCII-only lower case (awk's tolower in the C locale). @param {string} s */
const lower = (s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

/**
 * One line against the words rule of `risk_words_match`: the line names one of the words as a whole identifier part (case-insensitive,
 * not inside a longer lowercase run: `password`, `user_password`, `userPassword`, `passwords` match; `classname` has no `ssn`).
 * @param {string} line @param {string[]} ws lower-case words
 */
function lineNamesWord(line, ws) {
  const l = lower(line);
  for (const w of ws) {
    let s = 0;
    for (;;) {
      const j = l.indexOf(w, s);
      if (j < 0) break;
      const e = j + w.length;
      const pc = j > 0 ? line[j - 1] : '';
      const c = line[j];
      const okb = pc === '' || !isAlpha(pc) || (/[A-Z]/.test(c) && /[a-z]/.test(pc));
      const n1 = line[e] ?? '';
      const n2 = /[sS]/.test(n1) ? (line[e + 1] ?? '') : 'x';
      const oka = !/[a-z]/.test(n1) || (/[sS]/.test(n1) && !/[a-z]/.test(n2));
      if (okb && oka) return true;
      s = j + 1;
    }
  }
  return false;
}

/**
 * `risk_words_match CONTENT WORDS` over lines: some line matches CONTENT (an extended regular expression) and names one of WORDS.
 * A pattern the translator does not cover is matched by the platform's grep -E (the lines), then the word test (A251; the shell used awk).
 * @param {Context} ctx @param {string} content @param {string} wordList @param {string[]} lines
 */
export function riskWordsMatch(ctx, content, wordList, lines) {
  const ws = words(lower(wordList));
  const re = ereToRegExp(content);
  if (re !== null) return lines.some((l) => re.test(l) && lineNamesWord(l, ws));
  // a pattern the translator does not cover: the platform's grep selects the lines (no awk is started, A251), the word test is the one above
  return grepTextLines(ctx.childEnv(), content, `${lines.join('\n')}\n`).some((l) => lineNamesWord(l, ws));
}

/**
 * `grep -Eq PATTERN` over a text (some line matches). A pattern the platform grep cannot use (exit 2 or more) is reported on stderr and counts as
 * "no match": the callers are detections (risk signals, entry points, probes), and `config-check` / `doctor` reject such a pattern up front; the
 * deny-style pattern (git.forbidden_identities) fails closed in githooks.mjs instead (A250). @param {Context} ctx @param {string} pattern @param {string} text @param {boolean} [ci] */
export function grepEq(ctx, pattern, text, ci = false) {
  const re = ereToRegExp(pattern, ci);
  if (re !== null) { const ls = text.split('\n'); if (ls[ls.length - 1] === '') ls.pop(); return ls.some((l) => re.test(l)); } // grep has no line after a final line end
  const st = grepTextStatus(ctx.childEnv(), pattern, text, ci); // the pattern goes in a file, never as an argument (A250)
  if (st >= 2) ctx.err('proofline: a configured pattern is not a valid extended regular expression for this platform\'s grep and matches nothing; run: agent.sh config-check\n');
  return st === 0;
}

/**
 * @typedef {object} RiskSignal
 * @property {string} name @property {string} source diff | scope | plan @property {string} path @property {string} why
 */

/**
 * `risk_compute ID`: the signals of a run: from the changed paths (diff), the plan scope paths (scope) and the plan flags (plan).
 * Plain documentation never carries a path or content signal.
 * @param {Context} ctx @param {string} dir @returns {RiskSignal[]}
 */
function riskCompute(ctx, dir) {
  const cfg = ctx.config();
  const base = baseOrHead(ctx, dir);
  const doc = /\.(md|mdx|rst|adoc)$/;
  const diffSet = changedInfo(ctx, dir).diff;
  const changed = taskChangedPaths(ctx, dir).filter((p) => !doc.test(p) && !p.startsWith('.agents/'));
  const scope = scopePaths(planScope(ctx, dir).rows).filter((p) => !doc.test(p));
  /** @type {Array<[string, string]>} */ const tagged = [...changed.map((p) => /** @type {[string, string]} */ (['diff', p])), ...scope.map((p) => /** @type {[string, string]} */ (['scope', p]))];
  const legacy = riskLegacyFrozen(ctx, dir);
  /** @type {RiskSignal[]} */ const out = [];
  /** @type {Map<string, string | null> | null} */ let blobs = null;
  /** @type {Map<string, string[]> | null} */ let added = null;
  const old = changed.filter((x) => diffSet.has(x));
  const baseBlobs = () => (blobs ??= catBatch(ctx, old.map((x) => `${base}:${x}`)));
  /** the lines each changed path adds against the base (the whole file when it is new), computed once */
  const addedOf = () => {
    if (added !== null) return added;
    added = addedLines(ctx, base, old);
    for (const x of changed) {
      if (old.includes(x)) { if (!added.has(x)) added.set(x, /[^\x21-\x7e]|["\\]/.test(x) ? addedLines(ctx, base, [x]).get(x) ?? [] : []); }
      else { const t = fileText(ctx, fsAt(ctx.root, x)); added.set(x, t === null ? [] : textLines(t)); }
    }
    return added;
  };
  for (const n of riskNames(ctx)) {
    if (n === 'log_sensitive' && legacy) continue;
    const g = riskPaths(ctx, dir, n);
    if (g !== '') {
      const globs = words(g);
      for (const [src, p] of tagged) {
        const hit = firstGlob(p, globs);
        if (hit !== null) out.push({ name: n, source: src, path: p, why: hit });
      }
    }
    // A340: the frontend file types of ecosystems.json raise the visual signal (uiPathHit: script types only in a frontend directory or a design surface; a strict test path never)
    if (cfg.get(`risk.${n}.check`, '') === 'visual') {
      for (const [src, p] of tagged) {
        if (g !== '' && pathMatches(p, g)) continue;
        const hit = uiPathHit(ctx, p);
        if (hit !== null) out.push({ name: n, source: src, path: p, why: hit });
      }
    }
    const c = cfg.get(`risk.${n}.content`, '');
    const w = cfg.get(`risk.${n}.words`, '');
    if (c === '' || changed.length === 0) continue;
    for (const p of changed) {
      if (g !== '' && pathMatches(p, g)) continue;
      if (w !== '') {
        if (riskWordsMatch(ctx, c, w, addedOf().get(p) ?? [])) out.push({ name: n, source: 'diff', path: p, why: `added line matching risk.${n}.content with a word of risk.${n}.words` });
        continue;
      }
      if (n === 'contract_file') {
        if (grepEq(ctx, RISK_NOT_CONTRACT, p, true)) continue;
        const ig = cfg.get('contract.ignore', '');
        if (ig !== '' && pathMatches(p, ig)) continue;
      }
      const cur = fileText(ctx, fsAt(ctx.root, p));
      const text = (baseBlobs().get(`${base}:${p}`) ?? '') + (cur ?? '');
      if (grepEq(ctx, c, text)) out.push({ name: n, source: 'diff', path: p, why: `content /${c.replace(/\|/g, '/')}/` });
    }
  }
  const plan = fileText(ctx, `${dir}/PLAN.md`);
  for (const f of RISK_FLAGS.split(' ')) {
    if (cfg.get(`risk.${f}.check`, '') === '' || planFlag(plan, f) !== 'yes') continue;
    const why = f === 'data_change' ? '## Data section' : f === 'destructive' ? '## Data destructive: yes' : f === 'ui' ? '## UI section' : `## Risk ${f}: yes`;
    out.push({ name: f, source: 'plan', path: 'PLAN.md', why });
  }
  return out;
}

/** `risk_signals ID`, computed once per invocation. @param {Context} ctx @param {string} dir @returns {RiskSignal[]} */
export function riskSignals(ctx, dir) { return ctx.once(`risk:signals:${dir}`, () => riskCompute(ctx, dir)); }

/**
 * `risk_focuses_of ID`: the focuses of the signals, sorted. A path that only the plan scope names (source `scope`) does not require the `contract` focus (A362, issue 338 C2):
 * the focus is required when a recognised contract file is in the task-owned diff (source `diff`) or the plan declares `contract_change: yes` (source `plan`). It is
 * recomputed from the manifest at every call, so a later round that adds a contract file adds the focus. @param {Context} ctx @param {string} dir @returns {string[]}
 */
export function riskFocusesOf(ctx, dir) {
  return ctx.once(`risk:focuses:${dir}`, () => {
    const check = (/** @type {string} */ n) => ctx.config().get(`risk.${n}.check`, '');
    let sigs = riskSignals(ctx, dir).filter((s) => !(s.source === 'scope' && check(s.name) === 'contract'));
    if (sigs.some((s) => check(s.name) === 'visual') && planVisualProofNone(fileText(ctx, `${dir}/PLAN.md`)) && !diffTouchesStyle(ctx, dir, sigs.filter((s) => check(s.name) === 'visual'))) sigs = sigs.filter((s) => check(s.name) !== 'visual');
    const names = [...new Set(sigs.map((s) => s.name))].sort();
    return [...new Set(names.map(check).filter((x) => x !== ''))].sort();
  });
}

// ---- A391 (issue 379 AC-11): a `visual_proof: none` plan whose diff touches no style or layout rule needs no visual focus ------------

/** The `visual_proof:` line of the plan-contract validator (A81), the one form it accepts. */
const VISUAL_PROOF_LINE = /^\s*(?:[-*]\s+)?`?visual_proof:\s*([^`]*?)\s*`?\s*$/;
/** A stylesheet: any change of it touches a style rule. */
const STYLESHEET = /\.(css|scss|sass|less|styl|stylus|pcss|postcss)$/;
/** An image or font asset: any change of it keeps the visual check (an SVG or PNG under `public/` is what the page shows). */
const VISUAL_ASSET = /\.(svg|png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot)$/;
/** A UI file whose base or current text holds any of these holds style: a style block or attribute, a class attribute of any framework, a CSS-in-JS template or call, a class-list helper. Decided on the whole file, so a multi-line template, object or class list is never cut by a hunk border. */
const STYLE_FILE = /<style[\s>]|styled|css\s*`|css\s*\(|style\s*=|class(name)?\s*=|class:|:class|\[class|\[style|classlist|ngclass|ngstyle|\bsx\s*=|\btw\s*`|\bcn\s*\(|clsx\s*\(|cva\s*\(|twmerge\s*\(|classnames\s*\(/i;
/** A changed or context line (diff `-U3`) that may state a style or layout rule. Broad on purpose: a match keeps the gate. */
const STYLE_LINE = /class|style|css|layout|grid|flex|\bsx\b|\btw\b/i;

/** True when the plan's `## UI` section holds exactly one `visual_proof:` line and its value is `none`. @param {string | null} plan */
export function planVisualProofNone(plan) {
  if (plan === null) return false;
  /** @type {string[]} */ const vals = [];
  let inUi = false;
  for (const line of textLines(plan)) {
    if (line.startsWith('## ')) { inUi = new RegExp(`^## UI${WS}*$`).test(line); continue; }
    const m = inUi ? VISUAL_PROOF_LINE.exec(line) : null;
    if (m) vals.push(m[1] ?? '');
  }
  return vals.length === 1 && asciiLower(vals[0] ?? '') === 'none';
}

/**
 * True when the task-owned diff touches a style or layout rule, decided per changed path, and true in any doubt (Core invariant 6). A path touches when it is a stylesheet, an image or font asset
 * (VISUAL_ASSET), a UI configuration file (`global.ui_config`) or a dependency manifest or lock; when a visual signal came from its content (`risk.<n>.content`); and, for a UI file or a visual-glob path,
 * when its base or current text matches STYLE_FILE anywhere (the whole file decides, so a multi-line styled template, `style={{ ... }}` object or class list counts wherever the hunk is); when it cannot
 * be read, or its diff cannot be computed or shows no text hunk (binary, mode only); or when a changed or context line of the `-U3` diff matches STYLE_LINE. The signals of the plan (`## UI`) and of the
 * scope alone touch nothing: the diff decides. @param {Context} ctx @param {string} dir @param {RiskSignal[]} visual the visual-check signals
 */
function diffTouchesStyle(ctx, dir, visual) {
  const eco = ecosystemSets(ctx);
  if (!eco.loaded) return true;
  // a content signal; A458 (fix round 1, S1): a path explained by a UI glob is an EXCEPTION, so the trusted UI sets decide it (a worktree's added `ui_paths` entry dropped the visual focus)
  if (visual.some((s) => s.source === 'diff' && !pathMatches(s.path, riskPaths(ctx, dir, s.name)) && uiPathHitTrusted(ctx, s.path) === null)) return true;
  const { paths, diff } = changedInfo(ctx, dir);
  const base = baseOrHead(ctx, dir);
  const doc = /\.(md|rst|adoc|txt)$/;
  for (const p of paths) {
    if (p.startsWith('.agents/') || strictTestPath(ctx, p)) continue;
    const l = asciiLower(p);
    if (STYLESHEET.test(l) || VISUAL_ASSET.test(l) || pathMatches(l, asciiLower(eco.uiConfig)) || pathMatches(l, asciiLower(eco.dependency))) return true;
    if (!visual.some((s) => s.source === 'diff' && s.path === p)) { if (doc.test(l)) continue; if (uiPathHit(ctx, p) === null && !pathMatches(p, visualGlobs(ctx, dir))) continue; }
    const cur = fileText(ctx, fsAt(ctx.root, p));
    const old = diff.has(p) ? catBatch(ctx, [`${base}:${p}`]).get(`${base}:${p}`) ?? '' : '';
    if (STYLE_FILE.test(old) || STYLE_FILE.test(cur ?? '')) return true;
    /** @type {string[]} */ let lines;
    if (diff.has(p)) {
      const r = git(ctx, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U3', base, '--', p]);
      if (r.status !== 0) return true;
      let hunk = false; lines = [];
      for (const x of r.out.split('\n')) { if (x.startsWith('@@')) { hunk = true; continue; } if (hunk && /^[-+ ]/.test(x)) lines.push(x.slice(1)); }
    } else {
      if (cur === null) return true;
      lines = textLines(cur);
    }
    if (lines.length === 0 || lines.some((x) => STYLE_LINE.test(x))) return true;
  }
  return false;
}

/** The path globs of every visual-check signal. @param {Context} ctx @param {string} dir */
function visualGlobs(ctx, dir) {
  let g = '';
  for (const n of riskNames(ctx)) if (ctx.config().get(`risk.${n}.check`, '') === 'visual') g += ` ${riskPaths(ctx, dir, n)}`;
  return g.trim();
}

/** `risk_gate_focuses ID GATE`: the risk focuses the gate carries for this run. @param {Context} ctx @param {string} dir @param {string} gate */
export function riskGateFocuses(ctx, dir, gate) { return riskFocusesOf(ctx, dir).filter((f) => riskFocusOnGate(f, gate)); }

/** `risk_ui_exempt ID SIGNAL`: a UI signal of a class without a design phase. @param {Context} ctx @param {string} dir @param {string} name */
export function riskUiExempt(ctx, dir, name) { return ctx.config().get(`risk.${name}.check`, '') === 'visual' && pipelineClass(ctx, dir) === 'TRIVIAL'; }

/**
 * `risk_missing_flags ID [FOCUS]`: for each path signal (of FOCUS) whose flag is not yes: name, source, path, flag.
 * @param {Context} ctx @param {string} dir @param {string} [focus] @returns {Array<[string, string, string, string]>}
 */
export function riskMissingFlags(ctx, dir, focus = '') {
  const plan = fileText(ctx, `${dir}/PLAN.md`);
  /** @type {Array<[string, string, string, string]>} */ const out = [];
  for (const s of riskSignals(ctx, dir)) {
    if (s.source === 'plan' || riskUiExempt(ctx, dir, s.name)) continue;
    if (focus !== '' && ctx.config().get(`risk.${s.name}.check`, '') !== focus) continue;
    const fl = ctx.config().get(`risk.${s.name}.flag`, '');
    if (fl === '' || planFlag(plan, fl) === 'yes') continue;
    out.push([s.name, s.source, s.path, fl]);
  }
  return out;
}

// ---- input validation at entry points (A162) ------------------------------------------------------------------------------------

const VALIDATION_REMOVED = '^[ `*_]*(remove[sd]?|drop(s|ped)?|deprecate[sd]?|retire[sd]?)([^A-Za-z0-9_]|$)|(is|are|was|will be|has been|gets?) +(now +)?(removed|dropped|deprecated|retired)([^A-Za-z0-9_]|$)|[(:`] *(removed|dropped|deprecated|retired)([^A-Za-z0-9_]|$)|no +longer +(exists?|available|supported|served|routed)|/[^ ]*`? +(removed|dropped|deprecated|retired)([^A-Za-z0-9_]|$)';
const VALIDATION_BL = '(^|[^A-Za-z0-9_.-])';
const VALIDATION_BR = '($|[^A-Za-z0-9_.-]|[.]([^A-Za-z0-9_]|$))';

/** `grep -Eiq PATTERN` over a text. @param {Context} ctx @param {string} pattern @param {string} text */
function grepEi(ctx, pattern, text) { return grepEq(ctx, pattern, text, true); }

/** `entry_has KEY TEXT`: the key's words occur in TEXT as whole words. @param {Context} ctx @param {string} key @param {string} text */
function entryHas(ctx, key, text) {
  const w = ctx.config().get(`validation.${key}`, '');
  return w !== '' && grepEi(ctx, `${VALIDATION_BL}(${w})${VALIDATION_BR}`, text);
}

/** `entry_tier BULLET`: mandatory | information | '' (nothing). @param {Context} ctx @param {string} text */
export function entryTier(ctx, text) {
  if (entryHas(ctx, 'entry_words', text)) {
    if (grepEi(ctx, VALIDATION_REMOVED, text)) return '';
    if (entryHas(ctx, 'entry_skip', text)) return 'information';
    return entryHas(ctx, 'entry_input', text) || (entryHas(ctx, 'entry_new', text) && !entryHas(ctx, 'entry_output', text)) ? 'mandatory' : 'information';
  }
  if (entryHas(ctx, 'entry_candidates', text) && !grepEi(ctx, VALIDATION_REMOVED, text)) return 'information';
  return '';
}

/** `entry_name BULLET`: the entry point's name. @param {string} b */
function entryName(b) {
  const q = b.indexOf('`');
  const n = q >= 0 && b.indexOf('`', q + 1) >= 0 ? b.slice(q + 1).replace(/`[^]*$/, '') : b.replace(/:[^]*$/, '');
  return n.replace(/^[ \t\n\v\f\r]*/, '').replace(/[ \t\n\v\f\r]*$/, '');
}

/** `plan_entries PLAN TIER`: one entry point name per line, deduplicated. @param {Context} ctx @param {string | null} plan @param {string} tier */
export function planEntries(ctx, plan, tier) {
  if (plan === null) return [];
  let inC = false;
  /** @type {string[]} */ const out = [];
  for (const l of textLines(plan)) {
    if (l.startsWith('## ')) { inC = new RegExp(`^## Contracts${WS}*$`).test(l); continue; }
    if (!inC || !new RegExp(`^${WS}*[-*]${WS}+[^ \\t\\n\\v\\f\\r]`).test(l)) continue;
    const b = l.replace(new RegExp(`^${WS}*[-*]${WS}*`), '');
    if (entryTier(ctx, b) !== tier) continue;
    const n = entryName(b);
    if (n !== '' && !out.includes(n)) out.push(n);
  }
  return out;
}

/** `plan_validation_missing PLAN`: the mandatory entry points without a complete `## Validation` line. @param {Context} ctx @param {string | null} plan */
export function planValidationMissing(ctx, plan) {
  if (plan === null) return [];
  let inV = false;
  /** @type {string[]} */ const vl = [];
  for (const l of textLines(plan)) {
    if (l.startsWith('## ')) { inV = new RegExp(`^## Validation${WS}*$`).test(l); continue; }
    if (inV && new RegExp(`^${WS}*[-*]${WS}`).test(l)) vl.push(l);
  }
  return planEntries(ctx, plan, 'mandatory').filter((n) => !vl.some((l) => l.includes(n) && /accepts/i.test(l) && /limits/i.test(l) && /rejected at/i.test(l)));
}

/** @param {string[]} a */
const commaJoin = (a) => a.join(',').replace(/,$/, '').replace(/,/g, ', ');

/** `validation_candidates ID`: "scope|path" or "diff|path" for code that looks like an entry point (information only). @param {Context} ctx @param {string} dir @returns {string[]} */
export function validationCandidates(ctx, dir) {
  const pat = ctx.config().get('validation.code_patterns', '');
  if (pat === '') return [];
  const base = baseOrHead(ctx, dir);
  /** @type {string[]} */ const out = [];
  const doc = /\.(md|mdx|rst|adoc)$/;
  for (const x of scopePaths(planScope(ctx, dir).rows).filter((p) => !doc.test(p))) {
    const t = isFile(fsAt(ctx.root, x)) ? fileText(ctx, fsAt(ctx.root, x)) : null;
    if (t !== null && grepEq(ctx, pat, t)) out.push(`scope|${x}`);
  }
  const changed = taskChangedPaths(ctx, dir).filter((p) => !doc.test(p) && !p.startsWith('.agents/'));
  const diffSet = changedInfo(ctx, dir).diff;
  const old = changed.filter((p) => diffSet.has(p));
  const added = addedLines(ctx, base, old);
  for (const x of changed) {
    if (old.includes(x)) {
      const ls = (added.get(x) ?? (/[^\x21-\x7e]|["\\]/.test(x) ? addedLines(ctx, base, [x]).get(x) : undefined) ?? []).filter((l) => !l.startsWith('++'));
      if (grepEq(ctx, pat, ls.join('\n'))) out.push(`diff|${x}`);
    } else if (isFile(fsAt(ctx.root, x))) {
      const t = fileText(ctx, fsAt(ctx.root, x));
      if (t !== null && grepEq(ctx, pat, t)) out.push(`diff|${x}`);
    }
  }
  return [...new Set(out)];
}

/** `validation_show ID`: the lines `pipeline` prints only when there is something to say. @param {Context} ctx @param {string} dir */
export function validationShow(ctx, dir) {
  const plan = fileText(ctx, `${dir}/PLAN.md`);
  const n = commaJoin(planEntries(ctx, plan, 'mandatory'));
  const m = commaJoin(planValidationMissing(ctx, plan));
  const c = commaJoin(validationCandidates(ctx, dir).map((x) => x.replace('|', ':')));
  let out = '';
  if (n !== '') out += `validation.entry_points=${n} (PLAN.md ## Contracts; each needs a ## Validation line and an [invalid-input] QA scenario)\n`;
  if (m !== '') out += `validation.missing=${m} (no complete ## Validation line: the freeze refuses)\n`;
  const i = commaJoin(planEntries(ctx, plan, 'information').map((x) => x.slice(0, 60)));
  if (i !== '') out += `validation.possible=${i} (information only: ## Contracts bullets that mention an entry point without new input; if one takes new or changed external input, say so in the bullet and give it a ## Validation line)\n`;
  if (c !== '') out += `validation.candidates=${c} (information only: code that looks like an entry point; declare it in ## Contracts when it takes external input)\n`;
  return out;
}

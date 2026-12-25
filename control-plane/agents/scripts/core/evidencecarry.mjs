// @ts-check
import { lstatSync } from 'node:fs';
import { hashFile } from './fingerprint.mjs';
import { sha256 } from './hash.mjs';
import { git, zNames } from './git.mjs';
import { led } from './lifeutil.mjs';
import { listNames, verifySeal } from './ledger.mjs';
import { evidenceTargets, fieldOf, fileLines, fileText, ledgerRows, scopeMappings, sectionValue, siblingTestPaths, textLines } from './records.mjs';
import { testCodePath, testSidePath } from './testpaths.mjs';
import { parseDurations, reTestBullet } from './testmeasure.mjs';
import { acceptedPlanHashes, siblingTestLine } from './siblingscope.mjs';
import { dependenciesDeclaredInDiff } from './qarebind.mjs';
import { testTitles } from './greenrun.mjs';
import { fsAt } from './wirebytes.mjs';
import { attributedPaths, criterionEdits, criterionId, criterionIds, htmlComment, namesCode, uncertainCitation } from './evidenceimpact.mjs';

/** @typedef {import('./context.mjs').Context} Context */
/** @typedef {import('./evidenceimpact.mjs').ContractEdit} ContractEdit */
/** @typedef {{ scope: Map<string, string[]>, sections: Map<string, string[]>, headings: string[] }} PlanParts */
/** @typedef {(key: string) => string} EvidenceField */
/** @typedef {{ name: string, field: EvidenceField, targets: string[], names: string[] }} EvidenceRecord */
/** @typedef {[string, string]} FileSnapshot */
/** @typedef {{ records: Array<[string, string, FileSnapshot[]]>, helpers: FileSnapshot[],
 * knownTests?: FileSnapshot[], reasons: Map<string, string> }} Selection */
/** @typedef {{ version: number, to: string, task?: string, files: Record<string, string>,
 * records: Array<[string, string, string[]]>, helpers: string[], knownTests: string[] }} Carry */

const encode = (/** @type {unknown} */ value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
const decode = (/** @type {string} */ value) => JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));

/** @param {string} plan @returns {PlanParts} */
function planParts(plan) {
  const sections = new Map();
  /** @type {string[]} */
  const headings = [];
  let name = '';
  for (const line of textLines(plan)) {
    if (line.startsWith('## ')) { name = line.slice(3).trim(); headings.push(line); }
    if (!sections.has(name)) sections.set(name, []);
    sections.get(name).push(line);
  }
  const scope = new Map();
  const preamble = sections.get('') ?? [];
  let row;
  let inScope = false;
  sections.set('', preamble.filter((line) => {
    if (line === 'scope:') { inScope = true; return true; }
    if (!inScope || !line.startsWith(' ')) { inScope = false; return true; }
    const match = /^  - path: (.+)$/.exec(line);
    if (match) { row = []; scope.set(match[1], row); }
    if (!row) return true;
    row.push(line);
    return false;
  }));
  for (const sibling of siblingTestPaths(plan)) {
    const bullets = (sections.get('Sibling tests') ?? []).filter((line) => /^\s*[-*]\s+`([^`]+)`/.exec(line)?.[1] === sibling);
    scope.set(sibling, [...(scope.get(sibling) ?? []), ...bullets]);
  }
  return { scope, sections, headings };
}

/** @param {Context} ctx @param {string} id @param {string} dir */
export function recordEvidenceBaseline(ctx, id, dir) {
  const plan = fileText(ctx, `${dir}/PLAN.md`) ?? '';
  const task = fileText(ctx, `${dir}/TASK.md`) ?? '';
  led(ctx, id, 'evidence-plan-base', '-', '-', `plan=${hashFile(`${dir}/PLAN.md`)} data=${encode(plan)} task=${hashFile(`${dir}/TASK.md`)} taskData=${encode(task)}`);
}

/** @param {Context} ctx @param {string} path */
function filenameHash(ctx, path) {
  return ctx.once(`evidence-path-hash:${path}`, () => {
    try {
      const file = fsAt(ctx.root, path);
      return lstatSync(file).isFile() ? hashFile(file) : '';
    } catch { return ''; }
  });
}

/** @param {string[]} before @param {string[]} after */
function changedLines(before, after) {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  const left = [...before];
  const added = after.filter((line) => {
    const index = left.indexOf(line);
    if (index < 0) return true;
    left.splice(index, 1);
    return false;
  });
  return [...left, ...added].length ? [...left, ...added] : [...before, ...after];
}

const localSections = new Set(['Test review budget', 'Test exceptions', 'Sibling tests']);
const trimEnd = (/** @type {string[]} */ lines) => lines.slice(0, lines.findLastIndex((line) => line.trim()) + 1);
const elsewhere = (/** @type {PlanParts} */ plan, /** @type {string} */ section, /** @type {string} */ line) => [...plan.sections].some(([name, body]) => name !== section && body.includes(line));

const testsLine = /^[-*][ \t]+(?:AC-\d+|regression):[ \t]*\S/i;
const topLevelBullet = /^[-+*][ \t]+\S/;
const dataLayout = /<!--|\||^\s*(?:(?:[-+*]\s+)?(?:#{1,6}(?:\s|$)|`{3,}|~{3,}|[<>]|\d+[.)]\s)|[-+*]\s+[-+*]\s|(?:={2,}|-{3,})\s*$)/;

/** @param {string[]} oldLines @param {string[]} newLines @returns {import('./evidenceimpact.mjs').EditResult} */
function dataEdits(oldLines, newLines) {
  const lines = changedLines(oldLines, newLines);
  const moved = oldLines.some((line, i) => line.trim() && newLines.includes(line) && line !== newLines[i]);
  if (moved || lines.some((line) => !line.trim() || (oldLines.includes(line) && newLines.includes(line)))) {
    return { reason: 'PLAN.md ## Data layout changed or a line moved' };
  }
  for (const body of [oldLines, newLines]) {
    // A sentence or a line ending in a colon can give the bullets below it their meaning.
    if (body.some((line) => /:\s*$/.test(line) || (/^\S/.test(line) && !topLevelBullet.test(line)
      && !/^(?:destructive|single_step): (?:yes|no)\s*$/.test(line)))) return { reason: 'PLAN.md ## Data has text that can govern its bullets' };
    if (body.some((line) => dataLayout.test(line))) return { reason: 'PLAN.md ## Data has ambiguous section structure' };
    if (body.some((line, i) => {
      if (!lines.includes(line)) return false;
      const next = body.slice(i + 1).find((candidate) => candidate.trim());
      return !topLevelBullet.test(line) || (next !== undefined && !topLevelBullet.test(next));
    })) return { reason: 'PLAN.md ## Data edit is not a top-level one-line bullet' };
  }
  return { section: 'PLAN.md ## Data', lines, criteria: new Set(lines.flatMap(criterionIds)) };
}

/** @param {Context} ctx @param {string} dir @param {PlanParts} before @param {PlanParts} after */
function planImpacts(ctx, dir, before, after) {
  const protectedSections = (/** @type {PlanParts} */ { sections }) => [...sections.keys()].filter((section) =>
    !localSections.has(section) && !['Tests', 'Verification commands', 'Dependencies'].includes(section));
  if (JSON.stringify(protectedSections(before)) !== JSON.stringify(protectedSections(after))) {
    return { reason: 'PLAN.md behaviour section layout changed' };
  }
  /** @type {Set<string>} */ const criteria = new Set();
  /** @type {string[]} */ const bullets = [];
  /** @type {ContractEdit[]} */ const textEdits = [];
  for (const section of new Set([...before.sections.keys(), ...after.sections.keys()])) {
    const oldLines = before.sections.get(section) ?? [];
    const newLines = after.sections.get(section) ?? [];
    if (section === 'Sibling tests') {
      if (changedLines(oldLines.slice(1), newLines.slice(1)).some((line) => !siblingTestLine(line))) {
        return { reason: 'unrecognized line changed in PLAN.md ## Sibling tests' };
      }
      continue;
    }
    if (localSections.has(section)) continue;
    if (section === 'Verification commands' || section === 'Dependencies') {
      const body = (/** @type {string[]} */ lines) => lines.slice(1).filter((line) => line.trim());
      const old = body(oldLines);
      const next = body(newLines);
      if (section === 'Dependencies' && old.length === 1 && old[0] === 'none' && next.length && !next.includes('none')) old.shift();
      const additions = [];
      for (const line of next) {
        if (line === old[0]) old.shift();
        else additions.push(line);
      }
      if (old.length || (oldLines.length && oldLines[0] !== newLines[0])) return { reason: `PLAN.md ## ${section} removed or changed an entry` };
      if (section === 'Dependencies' && !dependenciesDeclaredInDiff(ctx, dir, additions.map((line) => line.replace(/\r$/, '')))) return { reason: 'dependency declarations are not proven by the task diff' };
      if (section === 'Verification commands' && additions.some((line) => !/^- +`[^`]+`[ \t\r]*$/.test(line))) return { reason: 'unrecognized verification command addition' };
      continue;
    }
    const lines = changedLines(trimEnd(oldLines), trimEnd(newLines));
    if (lines.length === 0) continue;
    if (section === 'Behavior' || section === 'Data') {
      if (oldLines[0] !== newLines[0]) return { reason: `PLAN.md ## ${section} heading changed` };
      const oldBody = trimEnd(oldLines).slice(1);
      const newBody = trimEnd(newLines).slice(1);
      const edits = section === 'Behavior' ? criterionEdits(oldBody, newBody) : dataEdits(oldBody, newBody);
      if (edits.reason) return { reason: edits.reason };
      if (edits.lines.some((line) => elsewhere(before, section, line) || elsewhere(after, section, line))) {
        return { reason: `PLAN.md ## ${section} changed on a line also found in another section` };
      }
      textEdits.push(/** @type {ContractEdit} */ (edits));
      continue;
    }
    if (section !== 'Tests') return { reason: `PLAN.md ${section ? `## ${section}` : 'preamble'} changed` };
    // A continuation, a subheading, a sentence or a lead-in can give a bullet its meaning, and moving a bullet below one changes no line of it.
    if ([oldLines, newLines].some((body) => body.slice(1).some((line) => (line.trim() && !testsLine.test(line)) || /:\s*$/.test(line) || htmlComment(line)))) {
      return { reason: 'PLAN.md ## Tests changed and holds more than one-line `AC-n:` and `regression:` bullets' };
    }
    for (const line of lines) {
      if (!line.trim() || line === '## Tests') continue;
      const criterion = reTestBullet.exec(line)?.[0].match(/AC-\d+/i)?.[0];
      if (!criterion) return { reason: 'changed test bullet has no criterion' };
      if (uncertainCitation(line)) return { reason: 'a criterion citation in a changed test bullet cannot be read' };
      for (const id of line.match(/AC-\d+/gi) ?? []) criteria.add(criterionId(id));
      bullets.push(line);
    }
  }
  return { criteria, bullets, textEdits };
}

// Runners sometimes report a qualified identifier while the source declares
// its final component. Look for both the declaring type and member tokens.
/** @param {string} name @param {string | null} text */
function testNameMatches(name, text) {
  if (text === null) return false;
  if (text.includes(name)) return true;
  if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(name)) return false;
  const [type, member] = name.split('.').slice(-2);
  return new RegExp(`\\b${type}\\b`).test(text) && new RegExp(`\\b${member}\\s*\\(`).test(text);
}

/** @param {Context} ctx @param {string} dir */
function testInventory(ctx, dir) {
  /** @type {Map<string, string>} */ const testFiles = new Map();
  const listing = git(ctx, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (listing.status !== 0) return null;
  for (const path of new Set(listing.out.split('\0'))) {
    if (path && !path.startsWith('.agents/') && testSidePath(ctx, path)) testFiles.set(path, filenameHash(ctx, path));
  }
  const folder = `${dir}/worker-evidence`;
  const records = listNames(folder, /^(RED|GREEN)-\d+.*\.yaml$/).map((name) => {
    const lines = fileLines(ctx, `${folder}/${name}`);
    const field = (/** @type {string} */ key) => fieldOf(lines, key);
    return {
      name, field,
      targets: evidenceTargets(lines.find((line) => line.startsWith('target:')) ?? ''),
      names: parseDurations(field('test_durations')).map(({ name }) => name),
    };
  });
  return { testFiles, folder, records };
}

/** @param {Context} ctx @param {string} dir @param {EvidenceRecord} record */
function boundGreen(ctx, dir, record) {
  const { field } = record;
  return field('phase') === 'GREEN' && field('result') === 'pass'
    && field('task_id') === dir.split(/[\\/]/).at(-1)
    && field('evidence_sha256') === sectionValue(ctx, dir, 'freeze', 'evidence_sha256');
}

// A direct plan link always requires the current task hash. The sealed row is the
// only route across a task amendment, including one with identical PLAN.md bytes.
/** @param {Context} ctx @param {string} dir @param {string} file @param {string} path
 * @param {EvidenceField} field @param {Set<string>} [plans] */
export function workerEvidenceBound(ctx, dir, file, path, field, plans = acceptedPlanHashes(ctx, dir)) {
  return (field('task_sha256') === sectionValue(ctx, dir, 'freeze', 'task_sha256') &&
    plans.has(field('plan_sha256')) && !revisitedEvidence(ctx, dir, file)) || carriedEvidence(ctx, dir, file, path);
}

/** @param {Context} ctx @param {string} dir @param {Array<[string, string]>} mappings */
function evidenceInventory(ctx, dir, mappings) {
  const inventory = testInventory(ctx, dir);
  if (!inventory) return null;
  const { testFiles, folder, records } = inventory;
  const plans = acceptedPlanHashes(ctx, dir);
  const eligible = (/** @type {EvidenceRecord} */ entry, /** @type {string} */ path) => workerEvidenceBound(ctx, dir, `${folder}/${entry.name}`, path, entry.field, plans);
  /** @type {Map<string, FileSnapshot[]>} */ const tests = new Map();
  for (const record of records) {
    for (const name of record.names) {
      if (tests.has(name)) continue;
      const matches = [...testFiles].filter(([path, hash]) => hash && testNameMatches(name, fileText(ctx, fsAt(ctx.root, path))));
      tests.set(name, matches);
    }
  }
  const currentNames = records.filter((record) => boundGreen(ctx, dir, record)
    && record.targets.some((path) => eligible(record, path))).flatMap((record) => record.names);
  const named = new Set(currentNames.flatMap((name) => (tests.get(name) ?? []).map(([path]) => path)));
  const scoped = new Set(mappings.map(([path]) => path));
  const helpers = [...testFiles].filter(([path]) => !named.has(path) && !(scoped.has(path) && declaresTests(ctx, path)));
  const helperPaths = new Set(helpers.map(([path]) => path));
  const knownTests = [...testFiles].filter(([path]) => !helperPaths.has(path));
  return { records, eligible, folder, tests, helpers, knownTests, testFiles };
}

/** @param {Context} ctx @param {string} path */
function declaresTests(ctx, path) {
  if (!testCodePath(ctx, path)) return false;
  const text = fileText(ctx, fsAt(ctx.root, path));
  return text !== null && (testTitles(text)?.size ?? 0) > 0;
}

/** @param {string} line @param {string} token */
function bulletMentionsTest(line, token) {
  if (!token) return false;
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\w])${escaped}(?:$|[^\\w])`).test(line);
}

/** @param {string} line @param {string} file */
function testFileMention(line, file) {
  const basename = file.split('/').at(-1) ?? '';
  return [file, basename, basename.replace(/\.[^.]+$/, '')].some((token) => bulletMentionsTest(line, token));
}

/** @param {Context} ctx @param {string} dir @param {Carry} carry @param {(name: string) => boolean} unchanged */
function helpersUnchanged(ctx, dir, carry, unchanged) {
  if (!carry.helpers.every(unchanged)) return false;
  const inventory = testInventory(ctx, dir);
  if (!inventory) return false;
  const scoped = new Set(scopeMappings(fileText(ctx, `${dir}/PLAN.md`)).rows.map(([path]) => path));
  const helpers = new Set(carry.helpers);
  const knownTests = new Set(carry.knownTests);
  const plan = sectionValue(ctx, dir, 'freeze', 'plan_sha256');
  const current = inventory.records.filter((record) => boundGreen(ctx, dir, record)
    && record.field('task_sha256') === sectionValue(ctx, dir, 'freeze', 'task_sha256')
    && record.field('plan_sha256') === plan && !revisitedEvidence(ctx, dir, `${inventory.folder}/${record.name}`));
  return [...inventory.testFiles.keys()].every((path) => helpers.has(path) || (knownTests.has(path) && unchanged(path))
    || (scoped.has(path) && declaresTests(ctx, path))
    || current.some((record) => record.names.some((name) => testNameMatches(name, fileText(ctx, fsAt(ctx.root, path))))));
}

/** @param {Context} ctx @param {string} dir @param {Map<string, string[]>} scope */
function changedTestSideOutsideScope(ctx, dir, scope) {
  const base = sectionValue(ctx, dir, 'repository', 'base_sha');
  if (!/^[0-9a-f]{40,64}$/.test(base)) return true;
  const diff = git(ctx, ['diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', base, '--']);
  const untracked = git(ctx, ['ls-files', '--others', '--exclude-standard', '-z']);
  return diff.status !== 0 || untracked.status !== 0 ||
    zNames(diff.out + untracked.out).some((path) => !path.startsWith('.agents/') && !scope.has(path) && testSidePath(ctx, path));
}

/** @param {string} ids */
function mappedCriteria(ids) {
  return /^AC-\d+(?:[ \t]*,[ \t]*AC-\d+)*$/.test(ids.trim()) ? criterionIds(ids) : [];
}

/** @param {string[]} lines @param {RegExp} start */
function referenceGroups(lines, start) {
  const groups = [];
  let group = '';
  for (const line of lines) {
    if (start.test(line) && group) {
      groups.push(group);
      group = '';
    }
    group += group ? `\n${line}` : line;
  }
  if (group) groups.push(group);
  return groups;
}

// Sections that list criteria beside commands or files and state nothing about them (A492).
const listSections = new Set([...localSections, 'Verification commands', 'Dependencies']);

/** Adds the criteria that cite a changed one to `changed` and returns the entries that cite them, or null when a citation cannot be read.
 * @param {PlanParts[]} documents @param {Set<string>} changed @returns {string[] | null} */
function criterionReferences(documents, changed) {
  /** @type {string[]} */ const groups = [];
  for (const { sections } of documents) {
    for (const [name, body] of sections) {
      if (listSections.has(name)) continue;
      const lines = body.filter((line) => !/^visual_proof:/.test(line));
      const start = name === 'Acceptance criteria' ? /^\s*(?:(?:[-+*]|\d+[.)])\s*)?AC-\d+:/i : topLevelBullet;
      // Keep continuation lines with the criterion or bullet that owns them.
      const owned = referenceGroups(lines, start);
      // A numbered list below a heading such as `## Exit criteria` is no citation, so headings are read on their own.
      if (lines.some((line) => /^#/.test(line) && uncertainCitation(line))
        || owned.some((entry) => uncertainCitation(entry.replace(/^#.*$/gm, '')))) return null;
      const entries = owned.map((entry) => entry.replace(/\n[ \t]*/g, ' '));
      groups.push(...entries);
    }
  }

  let size = -1;
  while (size !== changed.size) {
    size = changed.size;
    for (const ids of groups.map(criterionIds)) {
      if (ids.some((id) => changed.has(id))) for (const id of ids) changed.add(id);
    }
  }
  return groups.filter((entry) => criterionIds(entry).some((id) => changed.has(id)));
}

/** @param {Context} ctx @param {string} dir @param {PlanParts} before @param {PlanParts} after
 * @param {ContractEdit[]} edits @param {NonNullable<ReturnType<typeof evidenceInventory>>} inventory */
function textEditImpacts(ctx, dir, before, after, edits, inventory) {
  /** @type {Map<string, string>} */ const byPath = new Map();
  /** @type {Set<string>} */ const criteria = new Set();
  if (!edits.length) return { byPath, criteria };
  const sameLayout = JSON.stringify(before.headings) === JSON.stringify(after.headings)
    && new Set(before.headings.map((line) => line.trim())).size === before.headings.length
    && JSON.stringify([...before.scope]) === JSON.stringify([...after.scope])
    && JSON.stringify(before.sections.get('')) === JSON.stringify(after.sections.get(''))
    && [...before.sections].every(([section, lines]) => {
      const next = after.sections.get(section) ?? [];
      return lines.length - trimEnd(lines).length === next.length - trimEnd(next).length;
    });
  if (!sameLayout) return { reason: 'PLAN.md layout or scope entries changed alongside a contract edit' };
  if (new Set(edits.flatMap((edit) => [...(edit.primary ?? [])])).size > 1) return { reason: 'multiple criteria changed across PLAN.md and TASK.md' };
  if (changedTestSideOutsideScope(ctx, dir, after.scope)) return { reason: 'test-side files outside the scope changed or could not be checked' };
  const unavailable = new Set([...new Set([...after.scope.keys(), ...inventory.testFiles.keys()])].filter((path) => !filenameHash(ctx, path)));
  for (const edit of edits) {
    const impact = attributedPaths(ctx, edit, [...after.scope.keys()], inventory.testFiles.keys(), inventory.knownTests.map(([path]) => path), unavailable);
    if (impact.reason) return impact;
    if (inventory.helpers.some(([file]) => impact.paths.has(file))) return { reason: `${edit.section} refers to shared test support` };
    for (const path of impact.paths) byPath.set(path, `${edit.section} affects this path`);
    for (const id of edit.criteria) criteria.add(id);
  }
  return { byPath, criteria };
}

/** @param {Context} ctx @param {string} dir @param {string} oldPlan @returns {Selection} */
export function selectiveEvidence(ctx, dir, oldPlan) {
  const plan = fileText(ctx, `${dir}/PLAN.md`) ?? '';
  const mappings = scopeMappings(plan).rows;
  const reasons = new Map(mappings.map(([path]) => [path, 'no eligible RED/GREEN pair']));
  const reset = (/** @type {string} */ reason) => {
    for (const [path] of reasons) reasons.set(path, reason);
    return { records: [], helpers: [], knownTests: [], reasons };
  };
  const baseline = ledgerRows(ctx, dir, 'evidence-plan-base').at(-1);
  if (!baseline?.detail.startsWith(`plan=${oldPlan} data=`)) return reset('previous plan baseline unavailable');
  const fields = Object.fromEntries(baseline.detail.split(' ').map((kv) => kv.split('=')));
  const originalPlan = decode(fields.data);
  if (typeof originalPlan !== 'string' || sha256(originalPlan) !== oldPlan) return reset('previous plan baseline does not match the frozen plan');
  const before = planParts(originalPlan);
  const after = planParts(plan);
  const scopeExpanded = [...after.scope.keys()].some((path) => !before.scope.has(path));
  if (scopeExpanded && [...before.scope].some(([path, entry]) => JSON.stringify(entry) !== JSON.stringify(after.scope.get(path)))) {
    return reset('scope expansion also changes an existing entry');
  }
  const impacts = planImpacts(ctx, dir, before, after);
  if (impacts.reason) return reset(impacts.reason);
  const { criteria, bullets, textEdits } = impacts;
  const oldTask = sectionValue(ctx, dir, 'freeze', 'task_sha256');
  const taskFile = `${dir}/TASK.md`;
  const task = fileText(ctx, taskFile) ?? '';
  let originalTask = task;
  if (hashFile(taskFile) !== oldTask) {
    if (fields.task !== oldTask || !fields.taskData) return reset('previous TASK.md baseline unavailable');
    originalTask = decode(fields.taskData);
    if (typeof originalTask !== 'string' || sha256(originalTask) !== oldTask) return reset('previous TASK.md baseline does not match the frozen task');
    if (originalTask.endsWith('\n') !== task.endsWith('\n')) return reset('TASK.md line layout changed');
    const edits = criterionEdits(textLines(originalTask), textLines(task), true);
    if (edits.reason) return reset(edits.reason);
    textEdits.push(/** @type {ContractEdit} */ (edits));
  }
  if (textEdits.length && originalPlan.endsWith('\n') !== plan.endsWith('\n')) return reset('PLAN.md line layout changed');

  const inventory = evidenceInventory(ctx, dir, mappings);
  if (!inventory) return reset('test inventory unavailable');
  const { records, eligible, folder, tests, helpers, knownTests } = inventory;
  // A scope file the plan creates may be missing, so no path counts as unavailable here. A bullet may name shared test support (A492).
  const testEdit = { section: 'PLAN.md ## Tests', lines: [...bullets], criteria };
  const testImpact = !bullets.length ? { paths: new Set() } : attributedPaths(ctx, testEdit, [...new Set([...before.scope.keys(), ...after.scope.keys()])],
    inventory.testFiles.keys(), knownTests.map(([path]) => path), new Set());
  if (testImpact.reason) return reset(testImpact.reason);
  const textImpact = textEditImpacts(ctx, dir, before, after, textEdits, inventory);
  if (textImpact.reason) return reset(textImpact.reason);
  const { byPath, criteria: changedCriteria } = textImpact;
  for (const path of testImpact.paths) if (!byPath.has(path)) byPath.set(path, 'named by a changed test bullet');
  const scopeCriteria = new Map(mappings.map(([path]) => {
    const entries = after.scope.get(path)?.filter((line) => /^ {4}criteria:/.test(line)) ?? [];
    const ids = entries.length === 1 ? /^ {4}criteria: \[(.*)\][ \t\r]*$/.exec(entries[0])?.[1] ?? '' : '';
    return [path, mappedCriteria(ids)];
  }));
  // A Tests edit needs readable scope mappings as much as a criterion edit does.
  const mapped = new Set([...scopeCriteria.values()].flat());
  if ([...criteria].some((id) => !mapped.has(id))) return reset('criterion of a changed test bullet has no scope mapping');
  /** @type {string[]} */ let citing = [];
  if (changedCriteria.size) {
    const references = criterionReferences([before, after, planParts(originalTask), planParts(task)], changedCriteria);
    if (!references) return reset('a criterion citation cannot be read');
    bullets.push(...references);
    citing = references;
    if ([...changedCriteria].some((id) => !mapped.has(id))) return reset('changed criterion has no scope mapping');
  }
  bullets.push(...textEdits.flatMap((edit) => edit.lines));
  const touched = new Set([...changedCriteria, ...criteria]);
  const scopedHelpers = helpers.filter(([file]) => before.scope.has(file) || after.scope.has(file));
  /** @type {Array<[string, string, Array<[string, string]>]>} */
  const retained = [];
  for (const [path, ids] of mappings) {
    const previous = before.scope.get(path);
    if (!previous || JSON.stringify(previous) !== JSON.stringify(after.scope.get(path))) {
      reasons.set(path, 'scope entry changed');
      continue;
    }
    if (byPath.has(path) || (changedCriteria.size > 0 && (!scopeCriteria.get(path)?.length
      || scopeCriteria.get(path)?.some((id) => changedCriteria.has(id))))) {
      reasons.set(path, byPath.get(path) ?? `criterion changed (${[...changedCriteria].sort().join(', ')}) or path has no criterion mapping`);
      continue;
    }
    if (citing.some((entry) => testFileMention(entry, path) || namesCode(ctx, entry, path))) {
      reasons.set(path, 'named by an entry that cites a changed criterion');
      continue;
    }
    if (criteria.size > 0 && !scopeCriteria.get(path)?.length) {
      reasons.set(path, 'criterion test bullet changed and path has no criterion mapping');
      continue;
    }
    if (criterionIds(ids).some((id) => criteria.has(id))) {
      reasons.set(path, 'criterion test bullet changed');
      continue;
    }
    const hash = filenameHash(ctx, path);
    if (!hash) { reasons.set(path, 'scope file could not be hashed'); continue; }
    const bound = (/** @type {EvidenceRecord} */ entry) => entry.field('task_id') === dir.split(/[\\/]/).at(-1)
      && entry.field('evidence_sha256') === sectionValue(ctx, dir, 'freeze', 'evidence_sha256');
    const candidates = records.filter((green) => boundGreen(ctx, dir, green) && eligible(green, path) && green.targets.includes(path));
    // A later GREEN can add a test that an earlier one does not name, so every GREEN of the path is checked.
    const affected = candidates.map((green) => {
      const namedFiles = green.names.flatMap((name) => tests.get(name) ?? []);
      if (namedFiles.some(([file]) => {
        const mapping = scopeCriteria.get(file);
        return byPath.has(file) || (touched.size > 0 && mapping !== undefined && (!mapping.length || mapping.some((id) => touched.has(id))));
      })) return 'recorded test file is affected by a changed contract line';
      const testNames = green.names.flatMap((name) => [name, name.split('.').at(-1)]);
      return bullets.some((line) => testNames.some((name) => bulletMentionsTest(line, name))
        || namedFiles.some(([file]) => testFileMention(line, file))) ? 'recorded test appears in a changed bullet' : '';
    }).find(Boolean);
    if (affected) { reasons.set(path, affected); continue; }
    for (const green of candidates) {
      if (!green.field('scope_snapshot').split(';').includes(`${path}=${hash}`)) {
        if (reasons.has(path)) reasons.set(path, 'product file differs from its GREEN snapshot');
        continue;
      }
      if (!green.names.length || !green.names.every((name) => tests.get(name)?.length)) {
        if (reasons.has(path)) reasons.set(path, 'GREEN test names could not all be located');
        continue;
      }
      const red = records.find((entry) => entry.field('phase') === 'RED' && entry.field('result') === 'fail'
        && entry.targets.includes(path) && bound(entry) && eligible(entry, path)
        && entry.field('timestamp') !== '' && entry.field('timestamp') <= green.field('timestamp')
        && entry.field('task_sha256') === green.field('task_sha256')
        && entry.field('plan_sha256') === green.field('plan_sha256') && entry.field('role') === green.field('role'));
      if (!red) continue;
      const namedFiles = green.names.flatMap((name) => tests.get(name) ?? []);
      const timestamp = green.field('timestamp');
      const witnesses = records.filter((record) => boundGreen(ctx, dir, record)
        && record.field('role') === green.field('role') && record.field('timestamp') >= timestamp
        && (record === green || record.targets.some((target) => eligible(record, target))));
      if (!timestamp || !green.names.every((name) => tests.get(name).every(([file, hash]) =>
        witnesses.some((record) => record.names.includes(name) && record.field('scope_snapshot').split(';').includes(`${file}=${hash}`))))) {
        if (reasons.has(path)) reasons.set(path, 'named test bytes lack a matching GREEN snapshot');
        continue;
      }
      if (!scopedHelpers.every(([file, hash]) => hash && witnesses.some((record) =>
        green.names.every((name) => record.names.includes(name))
          && record.field('scope_snapshot').split(';').includes(`${file}=${hash}`)))) {
        if (reasons.has(path)) reasons.set(path, 'scoped helper bytes lack a matching GREEN snapshot');
        continue;
      }
      if (namedFiles.some(([file]) => JSON.stringify(before.scope.get(file)) !== JSON.stringify(after.scope.get(file)))) {
        if (reasons.has(path)) reasons.set(path, 'test file scope entry changed');
        continue;
      }
      /** @type {Array<[string, string]>} */
      const snapshots = [...new Map([[path, hash], ...namedFiles])];
      for (const entry of [red, green]) retained.push([path, hashFile(`${folder}/${entry.name}`), snapshots]);
      reasons.delete(path);
    }
  }
  return { records: retained, helpers, knownTests, reasons };
}

// Reusing old plan bytes never makes records from a previous freeze current.
/** @param {Context} ctx @param {string} id @param {string} dir @param {string} plan */
export function recordRevisitedEvidence(ctx, id, dir, plan) {
  const folder = `${dir}/worker-evidence`;
  const stale = listNames(folder, /\.yaml$/).filter((name) => fieldOf(fileLines(ctx, `${folder}/${name}`), 'plan_sha256') === plan);
  if (stale.length) {
    led(ctx, id, 'evidence-plan-revisit', '-', '-', encode(stale));
    ctx.forget('evidence-revisit:');
  }
}

/** @param {Context} ctx @param {string} dir @param {string} file */
export function revisitedEvidence(ctx, dir, file) {
  const rejected = ctx.once(`evidence-revisit:${dir}`, () => new Set(ledgerRows(ctx, dir, 'evidence-plan-revisit').flatMap((row) => decode(row.detail))));
  return rejected.has(file.split('/').at(-1));
}

/** @param {Context} ctx @param {string} dir @param {string} file @param {string} path */
export function carriedEvidence(ctx, dir, file, path) {
  const row = ledgerRows(ctx, dir, 'evidence-path-carry').at(-1);
  if (row?.event !== 'evidence-path-carry') return false;
  /** @type {Carry} */
  const carry = ctx.once(`evidence-carry:${dir}:${row.seq}`, () => decode(row.detail));
  const currentTask = sectionValue(ctx, dir, 'freeze', 'task_sha256');
  const bound = carry.version === 4 ? carry.task === currentTask
    : carry.version === 3 && fieldOf(fileLines(ctx, file), 'task_sha256') === currentTask && !revisitedEvidence(ctx, dir, file);
  if (!bound || !carry.files || !acceptedPlanHashes(ctx, dir).has(carry.to)) return false;
  const unchanged = (/** @type {string} */ name) => Object.hasOwn(carry.files, name) && filenameHash(ctx, name) === carry.files[name];
  if (!ctx.once(`evidence-helpers:${dir}:${row.seq}`, () => helpersUnchanged(ctx, dir, carry, unchanged))) return false;
  const digest = hashFile(file);
  if (!carry.records.some(([name, hash, snapshots]) => name === path && hash === digest && snapshots.every(unchanged))) return false;
  if (carry.version === 4) ctx.once(`file:evidence-carry-seal:${dir}`, () => {
    verifySeal(ctx, dir.split(/[\\/]/).at(-1), dir);
    return true;
  });
  return true;
}

/** @param {Context} ctx @param {string} id @param {string} dir @param {Selection} carry */
export function recordSelectiveEvidence(ctx, id, dir, carry) {
  const to = sectionValue(ctx, dir, 'freeze', 'plan_sha256');
  const task = sectionValue(ctx, dir, 'freeze', 'task_sha256');
  const knownTests = carry.knownTests ?? [];
  const files = Object.fromEntries([...carry.helpers, ...knownTests, ...carry.records.flatMap(([, , snapshots]) => snapshots)]);
  const records = carry.records.map(([path, hash, snapshots]) => [path, hash, snapshots.map(([file]) => file)]);
  const helpers = carry.helpers.map(([file]) => file);
  led(ctx, id, 'evidence-path-carry', '-', '-', encode({ version: 4, to, task, files, records, helpers, knownTests: knownTests.map(([file]) => file) }));
}

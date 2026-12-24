import { lstatSync } from 'node:fs';
import { hashFile } from './fingerprint.mjs';
import { git } from './git.mjs';
import { led } from './lifeutil.mjs';
import { listNames } from './ledger.mjs';
import { evidenceTargets, fieldOf, fileLines, fileText, ledgerRows, scopeMappings, sectionValue, siblingTestPaths, textLines } from './records.mjs';
import { testCodePath, testSidePath } from './testpaths.mjs';
import { parseDurations, reTestBullet } from './testmeasure.mjs';
import { acceptedPlanHashes } from './siblingscope.mjs';
import { dependenciesDeclaredInDiff } from './qarebind.mjs';
import { fsAt } from './wirebytes.mjs';

const encode = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
const decode = (value) => JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));

function planParts(plan) {
  const sections = new Map();
  let name = '';
  for (const line of textLines(plan)) {
    if (line.startsWith('## ')) name = line.slice(3).trim();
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
  return { scope, sections };
}

export function recordEvidenceBaseline(ctx, id, dir) {
  const plan = fileText(ctx, `${dir}/PLAN.md`) ?? '';
  led(ctx, id, 'evidence-plan-base', '-', '-', `plan=${hashFile(`${dir}/PLAN.md`)} data=${encode(plan)}`);
}

function filenameHash(ctx, path) {
  return ctx.once(`evidence-path-hash:${path}`, () => {
    try {
      const file = fsAt(ctx.root, path);
      return lstatSync(file).isFile() ? hashFile(file) : '';
    } catch { return ''; }
  });
}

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

const criterionId = (value) => value.toUpperCase().replace(/^AC-0+(?=\d)/, 'AC-');

const localSections = new Set(['Test review budget', 'Test exceptions', 'Sibling tests']);

function planImpacts(ctx, dir, before, after) {
  const protectedSections = ({ sections }) => [...sections.keys()].filter((section) =>
    !localSections.has(section) && !['Tests', 'Verification commands', 'Dependencies'].includes(section));
  if (JSON.stringify(protectedSections(before)) !== JSON.stringify(protectedSections(after))) {
    return { reason: 'PLAN.md behaviour section layout changed' };
  }
  const criteria = new Set();
  const bullets = [];
  for (const section of new Set([...before.sections.keys(), ...after.sections.keys()])) {
    const oldLines = before.sections.get(section) ?? [];
    const newLines = after.sections.get(section) ?? [];
    if (localSections.has(section)) continue;
    if (section === 'Verification commands' || section === 'Dependencies') {
      const body = (lines) => lines.slice(1).filter((line) => line.trim());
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
    const trimEnd = (lines) => lines.slice(0, lines.findLastIndex((line) => line.trim()) + 1);
    const lines = changedLines(trimEnd(oldLines), trimEnd(newLines));
    if (lines.length === 0) continue;
    if (section !== 'Tests') return { reason: `PLAN.md ${section ? `## ${section}` : 'preamble'} changed` };
    for (const line of lines) {
      if (!line.trim() || line === '## Tests') continue;
      const criterion = reTestBullet.exec(line)?.[0].match(/AC-\d+/i)?.[0];
      if (!criterion) return { reason: 'changed test bullet has no criterion' };
      criteria.add(criterionId(criterion));
      bullets.push(line);
    }
  }
  return { criteria, bullets };
}

// Runners sometimes report a qualified identifier while the source declares
// its final component. Look for both the declaring type and member tokens.
function testNameMatches(name, text) {
  if (text === null) return false;
  if (text.includes(name)) return true;
  if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(name)) return false;
  const [type, member] = name.split('.').slice(-2);
  return new RegExp(`\\b${type}\\b`).test(text) && new RegExp(`\\b${member}\\s*\\(`).test(text);
}

function evidenceInventory(ctx, dir, bullets) {
  const testFiles = new Map();
  const listing = git(ctx, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (listing.status !== 0) return null;
  for (const path of new Set(listing.out.split('\0'))) {
    if (path && !path.startsWith('.agents/') && testSidePath(ctx, path)) testFiles.set(path, filenameHash(ctx, path));
  }
  const folder = `${dir}/worker-evidence`;
  const records = listNames(folder, /^(RED|GREEN)-\d+.*\.yaml$/).map((name) => {
    const lines = fileLines(ctx, `${folder}/${name}`);
    const field = (key) => fieldOf(lines, key);
    return {
      name, field,
      targets: evidenceTargets(lines.find((line) => line.startsWith('target:')) ?? ''),
      names: parseDurations(field('test_durations')).map(({ name }) => name),
    };
  });
  const plans = acceptedPlanHashes(ctx, dir);
  const eligible = (entry, path) => {
    const file = `${folder}/${entry.name}`;
    return !revisitedEvidence(ctx, dir, file) && (plans.has(entry.field('plan_sha256')) || carriedEvidence(ctx, dir, file, path));
  };
  const tests = new Map();
  for (const record of records) {
    for (const name of record.names) {
      if (tests.has(name)) continue;
      const matches = [...testFiles].filter(([path, hash]) => hash && testNameMatches(name, fileText(ctx, fsAt(ctx.root, path))));
      tests.set(name, matches);
    }
  }
  const named = new Set([...tests.values()].flatMap((matches) => matches.map(([path]) => path)));
  const helpers = [...testFiles].filter(([path]) => !named.has(path) && !bullets.some((line) => mentionsFile(line, path))
    && (!testCodePath(ctx, path) || /(?:^|\/)(?:helpers?|fixtures?|(?:global[-_.])?setup|support|conftest)(?:[./]|$)/i.test(path)));
  return { records, eligible, folder, tests, helpers };
}

function mentionsFile(line, path) {
  return line.includes(path) || line.includes(path.split('/').at(-1));
}

export function selectiveEvidence(ctx, dir, oldPlan) {
  const plan = fileText(ctx, `${dir}/PLAN.md`) ?? '';
  const mappings = scopeMappings(plan).rows;
  const reasons = new Map(mappings.map(([path]) => [path, 'no eligible RED/GREEN pair']));
  const reset = (reason) => {
    for (const [path] of reasons) reasons.set(path, reason);
    return { records: [], helpers: [], reasons };
  };
  const baseline = ledgerRows(ctx, dir, 'evidence-plan-base').at(-1);
  if (!baseline?.detail.startsWith(`plan=${oldPlan} data=`)) return reset('previous plan baseline unavailable');
  const before = planParts(decode(baseline.detail.split(' data=')[1]));
  const after = planParts(plan);
  const scopeExpanded = [...after.scope.keys()].some((path) => !before.scope.has(path));
  if (scopeExpanded && [...before.scope].some(([path, entry]) => JSON.stringify(entry) !== JSON.stringify(after.scope.get(path)))) {
    return reset('scope expansion also changes an existing entry');
  }
  const impacts = planImpacts(ctx, dir, before, after);
  if (impacts.reason) return reset(impacts.reason);
  const { criteria, bullets } = impacts;

  const inventory = evidenceInventory(ctx, dir, bullets);
  if (!inventory) return reset('test inventory unavailable');
  const { records, eligible, folder, tests, helpers } = inventory;
  /** @type {Array<[string, string, Array<[string, string]>]>} */
  const retained = [];
  for (const [path, ids] of mappings) {
    const previous = before.scope.get(path);
    if (!previous || JSON.stringify(previous) !== JSON.stringify(after.scope.get(path))) {
      reasons.set(path, 'scope entry changed');
      continue;
    }
    if (ids.split(/[,\s]+/).some((id) => criteria.has(criterionId(id)))) {
      reasons.set(path, 'criterion test bullet changed');
      continue;
    }
    const hash = filenameHash(ctx, path);
    if (!hash) { reasons.set(path, 'scope file could not be hashed'); continue; }
    const bound = (entry) => entry.field('task_sha256') === sectionValue(ctx, dir, 'freeze', 'task_sha256')
      && entry.field('evidence_sha256') === sectionValue(ctx, dir, 'freeze', 'evidence_sha256');
    const candidates = records.filter((green) => green.field('phase') === 'GREEN' && green.field('result') === 'pass'
      && bound(green) && eligible(green, path) && green.targets.includes(path));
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
        && entry.field('plan_sha256') === green.field('plan_sha256') && entry.field('role') === green.field('role'));
      if (!red) continue;
      const namedFiles = green.names.flatMap((name) => tests.get(name));
      if (bullets.some((line) => green.names.some((name) => testNameMatches(name, line))
        || namedFiles.some(([file]) => mentionsFile(line, file)))) {
        if (reasons.has(path)) reasons.set(path, 'recorded test appears in a changed bullet');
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
  return { records: retained, helpers, reasons };
}

// Reusing old plan bytes never makes records from a previous freeze current.
export function recordRevisitedEvidence(ctx, id, dir, plan) {
  const folder = `${dir}/worker-evidence`;
  const stale = listNames(folder, /\.yaml$/).filter((name) => fieldOf(fileLines(ctx, `${folder}/${name}`), 'plan_sha256') === plan);
  if (stale.length) {
    led(ctx, id, 'evidence-plan-revisit', '-', '-', encode(stale));
    ctx.forget('evidence-revisit:');
  }
}

export function revisitedEvidence(ctx, dir, file) {
  const rejected = ctx.once(`evidence-revisit:${dir}`, () => new Set(ledgerRows(ctx, dir, 'evidence-plan-revisit').flatMap((row) => decode(row.detail))));
  return rejected.has(file.split('/').at(-1));
}

export function carriedEvidence(ctx, dir, file, path) {
  const row = ledgerRows(ctx, dir, 'evidence-path-carry').at(-1);
  if (row?.event !== 'evidence-path-carry') return false;
  const carry = ctx.once(`evidence-carry:${dir}:${row.seq}`, () => decode(row.detail));
  // Rows written under the retired declaration rule cannot establish mechanical carry.
  if (!carry.files || !acceptedPlanHashes(ctx, dir).has(carry.to)) return false;
  const unchanged = (name) => Object.hasOwn(carry.files, name) && filenameHash(ctx, name) === carry.files[name];
  if (!ctx.once(`evidence-helpers:${dir}:${row.seq}`, () => carry.helpers.every(unchanged))) return false;
  const digest = hashFile(file);
  return carry.records.some(([name, hash, snapshots]) => name === path && hash === digest && snapshots.every(unchanged));
}

export function recordSelectiveEvidence(ctx, id, dir, carry) {
  const to = sectionValue(ctx, dir, 'freeze', 'plan_sha256');
  const files = Object.fromEntries([...carry.helpers, ...carry.records.flatMap(([, , snapshots]) => snapshots)]);
  const records = carry.records.map(([path, hash, snapshots]) => [path, hash, snapshots.map(([file]) => file)]);
  const helpers = carry.helpers.map(([file]) => file);
  led(ctx, id, 'evidence-path-carry', '-', '-', encode({ to, files, records, helpers }));
}

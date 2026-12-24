import { lstatSync } from 'node:fs';
import { hashFile } from './fingerprint.mjs';
import { git } from './git.mjs';
import { led } from './lifeutil.mjs';
import { listNames } from './ledger.mjs';
import { evidenceTargets, fieldOf, fileLines, fileText, ledgerRows, scopeMappings, sectionValue, textLines } from './records.mjs';
import { testSidePath } from './testpaths.mjs';
import { parseDurations, reTestBullet } from './testmeasure.mjs';
import { acceptedPlanHashes } from './siblingscope.mjs';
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

function planImpacts(before, after, scopePaths, amendment) {
  const sections = new Set([...before.sections.keys(), ...after.sections.keys()]);
  const affected = new Set();
  const criteria = new Set();
  const changed = [...new Set([...before.scope.keys(), ...after.scope.keys()])]
    .flatMap((path) => changedLines(before.scope.get(path) ?? [], after.scope.get(path) ?? []));
  let behaviour = false;
  for (const section of sections) {
    const lines = changedLines(before.sections.get(section) ?? [], after.sections.get(section) ?? []).filter((line) => line.trim() !== '');
    if (lines.length === 0) continue;
    changed.push(...lines);
    if (section === 'Tests') {
      for (const line of lines) {
        const criterion = reTestBullet.exec(line)?.[0].match(/AC-\d+/i)?.[0];
        if (criterion) criteria.add(criterionId(criterion));
        else if (line !== '## Tests') behaviour = true;
      }
    // The review budget limits reviewer work. It does not define the implementation or what its tests assert.
    } else if (section !== 'Verification commands' && section !== 'Test review budget') behaviour = true;
  }
  if (behaviour) {
    const declarations = textLines(amendment).filter((line) => /^\s*Affected paths\s*:/i.test(line));
    const paths = declarations.length === 1 && declarations[0].startsWith('Affected paths: ')
      ? declarations[0].slice('Affected paths: '.length).split(',').map((path) => path.trim()) : [];
    if (!paths.length || paths.some((path) => path === 'none' || !scopePaths.has(path))) return null;
    for (const path of paths) affected.add(path);
  }

  return { affected, criteria, changed };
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

function evidenceInventory(ctx, dir) {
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
  return { records, eligible, folder, tests, testFiles };
}

export function selectiveEvidence(ctx, dir, oldPlan, amendment) {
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
  const impacts = planImpacts(before, after, new Set(reasons.keys()), fileText(ctx, `${dir}/amendments/${amendment}`) ?? '');
  if (!impacts) return reset('missing or invalid Affected paths declaration');
  const { affected, criteria, changed } = impacts;

  const inventory = evidenceInventory(ctx, dir);
  if (!inventory) return reset('test inventory unavailable');
  const { records, eligible, folder, tests, testFiles } = inventory;
  /** @type {Array<[string, string, Array<[string, string]>]>} */
  const retained = [];
  for (const [path, ids] of mappings) {
    const previous = before.scope.get(path);
    if (!previous || JSON.stringify(previous) !== JSON.stringify(after.scope.get(path))) {
      reasons.set(path, 'scope entry changed');
      continue;
    }
    const basename = path.split('/').at(-1);
    if (affected.has(path) || changed.some((line) => line.includes(path) || line.includes(basename))) {
      reasons.set(path, 'named by the amendment');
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
    const pairs = records.filter((green) => green.field('phase') === 'GREEN' && green.field('result') === 'pass'
      && bound(green) && eligible(green, path) && green.targets.includes(path) && green.names.length && green.names.every((name) => tests.get(name)?.length)
      && green.field('scope_snapshot').split(';').includes(`${path}=${hash}`));
    for (const green of pairs) {
      const red = records.find((entry) => entry.field('phase') === 'RED' && entry.field('result') === 'fail'
        && entry.targets.includes(path) && bound(entry) && eligible(entry, path)
        && entry.field('timestamp') !== '' && entry.field('timestamp') <= green.field('timestamp')
        && entry.field('plan_sha256') === green.field('plan_sha256') && entry.field('role') === green.field('role')
        && entry.field('command') === green.field('command'));
      if (!red) continue;
      /** @type {Array<[string, string]>} */
      const snapshots = [[path, hash], ...green.names.flatMap((name) => tests.get(name))];
      if (!snapshots.slice(1).every(([file, digest]) => green.field('scope_snapshot').split(';').includes(`${file}=${digest}`))) {
        if (reasons.has(path)) reasons.set(path, 'named test file differs from the GREEN snapshot');
        continue;
      }
      for (const entry of [red, green]) retained.push([path, hashFile(`${folder}/${entry.name}`), snapshots]);
      reasons.delete(path);
    }
  }
  const named = new Set(retained.flatMap(([, , snapshots]) => snapshots.slice(1).map(([path]) => path)));
  const helpers = [...testFiles].filter(([path]) => !named.has(path));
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
  if (!acceptedPlanHashes(ctx, dir).has(carry.to)) return false;
  const unchanged = ([name, hash]) => filenameHash(ctx, name) === hash;
  if (!ctx.once(`evidence-helpers:${dir}:${row.seq}`, () => carry.helpers.every(unchanged))) return false;
  const digest = hashFile(file);
  return carry.records.some(([name, hash, snapshots]) => name === path && hash === digest && snapshots.every(unchanged));
}

export function recordSelectiveEvidence(ctx, id, dir, carry) {
  const to = sectionValue(ctx, dir, 'freeze', 'plan_sha256');
  led(ctx, id, 'evidence-path-carry', '-', '-', encode({ to, records: carry.records, helpers: carry.helpers }));
}

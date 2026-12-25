// @ts-check
// A500: amendments whose affected paths are named indirectly (plurals, joined names, ranges, lead-in text) keep no stale record.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { copyOf, useCoreRun } from '../lib/harness.mjs';
import { twoPathEvidenceRun } from './evidence-carry-fixture.mjs';

useCoreRun(runCore);

const data = '- Add a nullable column to the model table.';
const index = '- Add a nullable index to the model table.';
const behavior = '- AC-1: returns the original result';
const otherBehavior = '- AC-2: completes the calculation';
const reviseBehavior = (/** @type {string} */ plan) => plan.replace(behavior, '- AC-1: returns the revised result');

/** @param {string} output @param {string} reason */
function resetAll(output, reason) {
  assert.doesNotMatch(output, /  keep:/, reason);
  assert.match(output, /refreeze: 0 scope path\(s\) keep RED\/GREEN/, reason);
}

for (const [second, line] of [
  ['cache.js', '- AC-1: refreshes the caches'],
  ['cookie.js', '- AC-1: clears the cookies'],
  ['status.js', '- AC-1: lists the statuses'],
  ['menus.js', '- AC-1: opens the menu'],
  ['index.js', '- AC-1: refreshes the indices'],
  ['userprofile.js', '- AC-1: returns the user profile'],
]) {
  test(`A500: "${line}" resets ${second}`, () => {
    const { d, old, amend } = twoPathEvidenceRun(true, { second });
    resetAll(amend(d, old.replace(behavior, line)), second);
  });
}

test('A500: a file name with non-ASCII letters is reset by every contract edit', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, { second: 'sipari\u015f.js' });
  resetAll(amend(d, reviseBehavior(old)), 'the words of the line cannot be compared with the name');
});

test('A500: a storage edit resets storage code with a joined lowercase name', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, { second: 'orderrepository.js' });
  resetAll(amend(d, old.replace(data, index)), 'orderrepository.js');
});

test('A500: an ordinary word that only contains "test" or "spec" does not name every test file', () => {
  const { d, old, amend } = twoPathEvidenceRun(true);
  assert.match(amend(d, old.replace(behavior, '- AC-1: returns the latest specific result')), /keep: OrderProcessor\.js/);
});

test('A500: comparison signs and capitalized prose words are no storage wording', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, { firstText: '// Reject an empty Purchase\n' });
  for (const line of ['- Add a model constraint: text length > 0.', '- Add a nullable column to the model table. Reject.', '- Add a nullable column to the model table and Reject a Purchase.']) {
    resetAll(amend(copyOf(d), old.replace(data, line)), line);
  }
});

for (const [label, oldLine, newLine] of [
  ['an indented continuation', '- Export rules\n  Add a nullable column to the model table.', '- Export rules\n  Add a nullable index to the model table.'],
  ['a nested bullet', '- Export rules\n  - Add a nullable column to the model table.', '- Export rules\n  - Add a nullable index to the model table.'],
  ['a bullet with a continuation', '- Add a nullable column to the model table.\n  export rules', '- Add a nullable index to the model table.\n  export rules'],
  ['a subheading', '### Export rules\n- Add a nullable column to the model table.', '### Export rules\n- Add a nullable index to the model table.'],
  ['a removed subheading', '### Export rules\n- Add a nullable column to the model table.', '- Add a nullable index to the model table.'],
]) {
  test(`A500: a Data change under ${label} resets all evidence`, () => {
    const { d, old, amend } = twoPathEvidenceRun(true, { plan: (plan) => plan.replace(data, oldLine) });
    resetAll(amend(d, old.replace(oldLine, newLine)), oldLine);
  });
}

for (const [label, structure] of [
  ['fence', '```\ntable\n```'],
  ['table', '| table |\n| --- |'],
  ['comment', '<!-- export rules -->'],
  ['comment inside a bullet', '- table <!-- export rules -->'],
  ['quote', '> export rules'],
  ['numbered list', '1. export rules'],
]) {
  test(`A500: an unchanged Data ${label} makes a storage edit ambiguous`, () => {
    const { d, old, amend } = twoPathEvidenceRun(true, { plan: (plan) => plan.replace(data, structure + '\n' + data) });
    resetAll(amend(d, old.replace(data, '- Add a nullable index to the model table.')), label);
  });
}

for (const [label, lead] of [['paragraph', 'The export skips these.\n'], ['bullet ending in a colon', '- Skipped by the export:\n']]) {
  test(`A500: a lead-in ${label} above a Data bullet resets all evidence`, () => {
    const { d, old, amend } = twoPathEvidenceRun(true, { plan: (plan) => plan.replace(data, lead + data) });
    resetAll(amend(d, old.replace(data, index)), label);
  });
}

for (const cited of ['AC-1..AC-3', 'AC-1 to AC-3', 'AC-1, 2', 'AC-1\u2013AC-3', 'AC 1']) {
  test(`A500: a criterion range or shorthand (${cited}) in an unchanged line resets all evidence`, () => {
    const { d, old, amend } = twoPathEvidenceRun(true, {
      plan: (plan) => plan.replace('criteria: [AC-1, AC-2]', 'criteria: [AC-1, AC-2, AC-3]') + `\n## Tests\n- AC-3: exercises ${cited}\n`,
    });
    resetAll(amend(d, reviseBehavior(old)), cited);
  });
}

test('A500: an unchanged entry of a changed criterion that names a file resets that file', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, { plan: (plan) => plan + '\n## Tests\n- AC-1: exercises `OrderProcessor.js`\n' });
  resetAll(amend(d, reviseBehavior(old)), 'the Tests bullet of AC-1 names OrderProcessor.js');
});

test('A500: a TASK.md criterion nested under another one resets all evidence', () => {
  const { d, old, amend, file } = twoPathEvidenceRun(true, { taskExtra: '- AC-2: second behavior\n  - AC-3: nested behavior',
    plan: (plan) => plan.replace('criteria: [AC-1, AC-2]', 'criteria: [AC-1, AC-2, AC-3]').replace(otherBehavior, otherBehavior + '\n- AC-3: completes the nested step') });
  const task = file(d, 'TASK.md');
  writeFileSync(task, readFileSync(task, 'utf8').replace('nested behavior', 'revised nested behavior'));
  resetAll(amend(d, old), 'AC-3 is part of AC-2');
});

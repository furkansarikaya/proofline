// @ts-check
// A500: amendments whose affected paths are named indirectly (plurals, joined names, ranges, lead-in text) keep no stale record, and every changed line must name its file.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { namedPaths, uncertainCitation } from '../../control-plane/agents/scripts/core/evidenceimpact.mjs';
import { A, accepted, copyOf, useCoreRun, wclose, wopen } from '../lib/harness.mjs';
import { resetAll, resetUnnamed, twoPathEvidenceRun } from './evidence-carry-fixture.mjs';

useCoreRun(runCore);

const data = '- Add a nullable column to the model table in db/model.js.';
const index = '- Add a nullable index to the model table in db/model.js.';
const behavior = '- AC-1: db/model.js returns the original result';
const otherBehavior = '- AC-2: OrderProcessor.js completes the calculation';
const reviseBehavior = (/** @type {string} */ plan) => plan.replace(behavior, '- AC-1: db/model.js returns the revised result');

for (const [second, line] of [
  ['cache.js', '- AC-1: db/model.js refreshes the caches'],
  ['cookie.js', '- AC-1: db/model.js clears the cookies'],
  ['status.js', '- AC-1: db/model.js lists the statuses'],
  ['menus.js', '- AC-1: db/model.js opens the menu'],
  ['index.js', '- AC-1: db/model.js refreshes the indices'],
  ['userprofile.js', '- AC-1: db/model.js returns the user profile'],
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
  assert.match(amend(d, old.replace(behavior, '- AC-1: db/model.js returns the latest specific result')), /keep: OrderProcessor\.js/);
});

test('A500: comparison signs and capitalized prose words are no storage wording', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, { firstText: '// Reject an empty Purchase\n' });
  for (const line of ['- Add a model constraint in db/model.js: text length > 0.', '- Add a nullable column to the model table in db/model.js. Reject.', '- Add a nullable column to the model table in db/model.js and Reject a Purchase.']) {
    resetAll(amend(copyOf(d), old.replace(data, line)), line);
  }
});

for (const [label, oldLine, newLine] of [
  ['an indented continuation', '- Export rules\n  Add a nullable column to the model table in db/model.js.', '- Export rules\n  Add a nullable index to the model table in db/model.js.'],
  ['a nested bullet', '- Export rules\n  - Add a nullable column to the model table in db/model.js.', '- Export rules\n  - Add a nullable index to the model table in db/model.js.'],
  ['a bullet with a continuation', '- Add a nullable column to the model table in db/model.js.\n  export rules', '- Add a nullable index to the model table in db/model.js.\n  export rules'],
  ['a subheading', '### Export rules\n- Add a nullable column to the model table in db/model.js.', '### Export rules\n- Add a nullable index to the model table in db/model.js.'],
  ['a removed subheading', '### Export rules\n- Add a nullable column to the model table in db/model.js.', '- Add a nullable index to the model table in db/model.js.'],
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
    // Indented, because only the layout check sees such a line; at the margin it is already text beside the bullets (the lead-in test).
    const block = structure.replace(/^(?!- )/gm, '  ');
    const { d, old, amend } = twoPathEvidenceRun(true, { plan: (plan) => plan.replace(data, block + '\n' + data) });
    const output = amend(d, old.replace(data, index));
    resetAll(output, block);
    assert.match(output, /has ambiguous section structure/, block);
  });
}

for (const [label, lead] of [['paragraph', 'The export skips these.\n'], ['bullet ending in a colon', '- Skipped by the export:\n']]) {
  test(`A500: a lead-in ${label} above a Data bullet resets all evidence`, () => {
    const { d, old, amend } = twoPathEvidenceRun(true, { plan: (plan) => plan.replace(data, lead + data) });
    resetAll(amend(d, old.replace(data, index)), label);
  });
}

for (const cited of ['AC-1..AC-3', 'AC-1 to AC-3', 'AC-1, 2', 'AC-1\u2013AC-3', 'AC 1', 'ACs 1-2', 'AC#1', 'criteria 1 and 2', '`AC-1` to `AC-3`', 'AC-1 up to AC-3']) {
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

// The owner's rule: a record is kept only when every changed line names its target as `path` or `path:symbol`.
const files = ['db/model.js', 'src/orders/OrderService.cs', 'app/[id]/page.tsx', 'tests/second.test.js', 'Makefile', 'index.js'];

test('A500: only a full repository-relative path, with or without a symbol, is a reference', () => {
  for (const [line, expected] of /** @type {Array<[string, string[]]>} */ ([
    ['- AC-1: `db/model.js` returns it', ['db/model.js']],
    ['- AC-1: db/model.js:OrderTable.total, returns it\r', ['db/model.js']],
    ['- AC-1: (see ./db/model.js) and `.\\src\\orders\\OrderService.cs:Total`.', ['db/model.js', 'src/orders/OrderService.cs']],
    ['- AC-1: `app/[id]/page.tsx` and index.js and `./Makefile`', ['app/[id]/page.tsx', 'Makefile', 'index.js']],
  ])) assert.deepEqual(namedPaths(line, files), expected, line);
  for (const line of [
    '- AC-1: model.js returns it', '- AC-1: `model` returns it', '- AC-1: `db/model` returns it', '- AC-1: `db.model.js` returns it',
    '- AC-1: `Orders.OrderService` returns it', '- AC-1: `OrderService.cs:Total` returns it', '- AC-1: `orders/OrderService.cs` returns it',
    '- AC-1: `DB/Model.js` returns it', '- AC-1: `../db/model.js` returns it', '- AC-1: `/db/model.js` returns it', '- AC-1: lib/db/model.js returns it',
    '- AC-1: https://host/db/model.js returns it', '- AC-1: `db/model.js:12` returns it', '- AC-1: `db/model.js:a:b` returns it', '- AC-1: `db/model.js returns it',
    '- AC-1: "shows db/model.js now"', '- AC-1: x\u00e0db/model.js returns it', '- AC-1: x\u00a0db/model.js returns it', '- AC-1: the Makefile and `Makefile` build it',
  ]) assert.deepEqual(namedPaths(line, files), [], line);
});

const names = { second: 'src/InvoicePrinter.js' };
/** @type {ReturnType<typeof twoPathEvidenceRun> | undefined} */ let built;
const shared = () => (built ??= twoPathEvidenceRun(true, names));

for (const [label, section, from, lines] of /** @type {Array<[string, string, string, string[]]>} */ ([
  ['a Data line that names only a table in prose', 'PLAN.md ## Data', data, ['- Add a nullable index to the model table.']],
  ['a Behavior bullet with a bare symbol', 'PLAN.md ## Behavior', behavior, ['- AC-1: `OrderTable` returns the revised result', '- AC-1: OrderTable returns the revised result']],
  ['a bare basename or stem in Behavior', 'PLAN.md ## Behavior', behavior, ['- AC-1: `model.js` returns the revised result', '- AC-1: `model` returns the revised result', '- AC-1: `db/model` returns the revised result']],
  ['a bare basename in Data', 'PLAN.md ## Data', data, ['- Add a nullable index in `model.js`.']],
  ['a synonym or a translated word', 'PLAN.md ## Behavior', behavior, ['- AC-1: the purchase store returns the revised result', '- AC-1: siparis tablosu yeni sonucu verir']],
  ['a dependency described in words', 'PLAN.md ## Behavior', behavior, ['- AC-1: the registered handler returns the revised result']],
])) {
  test(`A500: ${label} resets all evidence`, () => {
    const { d, old, amend } = shared();
    assert.ok(old.includes(from));
    for (const line of lines) resetUnnamed(amend(copyOf(d), old.replace(from, line)), section, line);
  });
}

/** @param {ReturnType<typeof twoPathEvidenceRun>} run @param {string} line */
function amendTask({ d, old, file, amend }, line, plan = old) {
  const dir = copyOf(d);
  const task = readFileSync(file(dir, 'TASK.md'), 'utf8');
  assert.match(task, /^- AC-1: .*$/m);
  writeFileSync(file(dir, 'TASK.md'), task.replace(/^- AC-1: .*$/m, () => line));
  return amend(dir, plan);
}

test('A500: a TASK.md criterion changed without a reference resets all evidence, also when PLAN.md names the file', () => {
  const run = shared();
  const line = '- AC-1: revised lookup behavior';
  resetUnnamed(amendTask(run, line), 'TASK.md ## Acceptance criteria', 'TASK.md alone');
  resetUnnamed(amendTask(run, line, reviseBehavior(run.old)), 'TASK.md ## Acceptance criteria', 'with a Behavior line that has a reference');
});

test('A500: a Tests bullet added or removed without a test path resets all evidence', () => {
  const { d, old, amend } = shared();
  const tests = (/** @type {string} */ line) => `${old}\n## Tests\n- AC-1: \`tests/model.test.js\` checks the result\n${line}`;
  for (const line of ['- AC-1: checks the rounded result\n', '- AC-1: "model works" checks the result\n', '- AC-1: `model.test.js` checks the rounded result\n']) {
    resetUnnamed(amend(copyOf(d), tests(line)), 'PLAN.md ## Tests', line);
  }
  assert.match(amend(copyOf(d), tests('')), /keep: src\/InvoicePrinter\.js/, 'the same bullet with a test path');
  const removed = twoPathEvidenceRun(true, { ...names, plan: (plan) => plan + '\n## Tests\n- AC-1: checks the rounded result\n' });
  resetUnnamed(removed.amend(removed.d, removed.old.replace('- AC-1: checks the rounded', '- AC-1: `tests/model.test.js` checks the rounded')), 'PLAN.md ## Tests', 'the old bullet names no test');
});

test('A500: an old line without a reference resets all evidence although the new line has one', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, { ...names, plan: (plan) => plan.replace(behavior, '- AC-1: returns the original result').replace(data, '- Add a nullable column to the model table.') });
  resetUnnamed(amend(copyOf(d), old.replace('- AC-1: returns the original result', '- AC-1: db/model.js returns the revised result')), 'PLAN.md ## Behavior', 'old criterion');
  resetUnnamed(amend(d, old.replace('- Add a nullable column to the model table.', index)), 'PLAN.md ## Data', 'old storage line');
});

test('A500: a changed Tests bullet resets the scope file it names, whatever its criterion', () => {
  const { d, old, amend } = shared();
  const output = amend(copyOf(d), old + '\n## Tests\n- AC-1: `tests/model.test.js` replaces the check of `src/InvoicePrinter.js`\n');
  resetAll(output, 'src/InvoicePrinter.js belongs to AC-2');
  assert.match(output, /ask again: src\/InvoicePrinter\.js \(named by a changed test bullet\)/);
});

test('A500: storage and criterion amendments that name `path:symbol` keep unrelated evidence', () => {
  const run = shared();
  const { d, old, amend } = run;
  const criterion = '- AC-1: `db/model.js:OrderTable` returns the revised result';
  for (const [label, output] of [
    ['Data', amend(copyOf(d), old.replace(data, '- Add a nullable index to `db/model.js:OrderTable`.'))],
    ['Behavior', amend(copyOf(d), old.replace(behavior, criterion))],
    ['TASK.md', amendTask(run, criterion)],
    ['Behavior and TASK.md', amendTask(run, criterion, old.replace(behavior, criterion))],
  ]) {
    assert.match(output, /keep: src\/InvoicePrinter\.js/, label);
    assert.match(output, /ask again: db\/model\.js/, label);
  }
});

test('A500: a symbol that its file does not hold resets all evidence', () => {
  const { d, old, amend } = shared();
  for (const [section, plan] of [
    ['Behavior', old.replace(behavior, '- AC-1: `db/model.js:OrdreTable` returns the revised result')],
    ['Data', old.replace(data, '- Add a nullable index to `db/model.js:OrderTable.total`.')],
    ['Tests', old + '\n## Tests\n- AC-1: `tests/model.test.js` checks `db/model.js:OrdreTable`\n'],
  ]) {
    const output = amend(copyOf(d), plan);
    resetAll(output, section);
    assert.match(output, new RegExp(`## ${section} changed with a symbol that its file does not hold`), section);
  }
});

test('A500: a changed Tests bullet resets a second file that it names by symbol, basename or word, and an unknown name resets all', () => {
  const { d, old, amend } = shared();
  const bullet = (/** @type {string} */ text) => amend(copyOf(d), `${old}\n## Tests\n- AC-1: \`tests/model.test.js\` ${text}\n`);
  for (const text of ['exercises prepareBatch', 'exercises InvoicePrinter.js', 'exercises the invoice', '"model works with prepareBatch" - checks the result', '"model works for the invoice" - checks the result']) {
    const output = bullet(text);
    resetAll(output, text);
    assert.match(output, /ask again: src\/InvoicePrinter\.js \(named by a changed test bullet\)/, text);
  }
  const unknown = bullet('exercises MissingPrinter');
  resetAll(unknown, 'unknown name');
  assert.match(unknown, /PLAN\.md ## Tests changed with an unresolved code reference/);
  // Test files share the word test, and an ordinary word that only the text of a file holds names no file.
  assert.match(bullet('checks how the test exports a batch'), /keep: src\/InvoicePrinter\.js/, 'shared words');
  assert.match(bullet('"model rounds TotalAmount" \u2014 asserts the rounded result (test_kind: unit)'), /keep: src\/InvoicePrinter\.js/, 'a bullet in the plan format; a title may hold a new name');
});

test('A500: a criterion range or shorthand in a changed Tests bullet resets all evidence', () => {
  const { d, old, amend } = shared();
  for (const cited of ['AC-1 to 2', 'AC-1, 2', 'AC-1..AC-2', 'ACs 1-2']) {
    const output = amend(copyOf(d), old + '\n## Tests\n- AC-1: `tests/model.test.js` covers ' + cited + '\n');
    resetAll(output, cited);
    assert.match(output, /a criterion citation in a changed test bullet cannot be read/, cited);
  }
});

test('A500: a Tests change resets all evidence when the section holds more than one-line bullets', () => {
  const first = '- AC-1: `tests/model.test.js` checks the result';
  const second = '- AC-2: `tests/second.test.js` checks the result';
  for (const [label, before, after] of [
    ['edited first line of a wrapped bullet', first + '\n  and src/InvoicePrinter.js', first.replace('the result', 'the revised result') + '\n  and src/InvoicePrinter.js'],
    ['bullet inserted above a continuation', second + '\n  of the print', second + '\n' + first + '\n  of the print'],
    ['deleted bullet that leaves its continuation', second + '\n' + first + '\n  only for an empty batch', second + '\n  only for an empty batch'],
    ['nested bullet', second + '\n  ' + first, second + '\n  ' + first.replace('the result', 'the revised result')],
    ['bullet moved below another subheading beside an edit', `### Run\n${second}\n### Skipped\n${first}`, `### Run\n### Skipped\n${second}\n${first.replace('the result', 'the revised result')}`],
    ['bullet moved into a comment beside an edit', `${second}\n- <!-- later\n${first}`, `- <!-- later\n${second}\n${first.replace('the result', 'the revised result')}`],
  ]) {
    const { d, old, amend } = twoPathEvidenceRun(true, { ...names, plan: (plan) => plan + '\n## Tests\n' + before + '\n' });
    assert.ok(old.includes(before));
    const output = amend(d, old.replace(before, after));
    resetAll(output, label);
    assert.match(output, /## Tests changed and holds more than one-line `AC-n:` and `regression:` bullets/, label);
  }
});

test('A500: a bullet of another kind or a lead-in beside the Tests bullets resets all evidence', () => {
  const first = '- AC-1: `tests/model.test.js` checks the result';
  const second = '- AC-2: `tests/second.test.js` checks the result';
  for (const lead of ['- Skipped until the release:', '- Skipped until the release', '- regression: `tests/model.test.js` and the bullets below:']) {
    const before = `${second}\n${lead}\n${first}`;
    const { d, old, amend } = twoPathEvidenceRun(true, { ...names, plan: (plan) => plan + '\n## Tests\n' + before + '\n' });
    const output = amend(d, old.replace(before, `${lead}\n${second}\n${first.replace('the result', 'the revised result')}`));
    resetAll(output, lead);
    assert.match(output, /## Tests changed and holds more than one-line/, lead);
  }
  const kept = twoPathEvidenceRun(true, { ...names, plan: (plan) => plan + `\n## Tests\n${first}\n- regression: \`tests/second.test.js\`\n` });
  assert.match(kept.amend(kept.d, kept.old.replace('checks the result', 'checks the revised result')), /keep: src\/InvoicePrinter\.js/, 'an unchanged regression bullet');
});

test('A500: a changed Tests criterion resets a record whose test file is mapped to it', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, { ...names,
    plan: (plan) => plan.replace('  - path: tests/second.test.js\n    criteria: [AC-2]', '  - path: tests/second.test.js\n    criteria: [AC-1]') });
  const output = amend(d, old + '\n## Tests\n- AC-1: `tests/model.test.js` checks the rounded result\n');
  resetAll(output, 'tests/second.test.js serves AC-1');
  assert.match(output, /ask again: src\/InvoicePrinter\.js \(recorded test file is affected by a changed contract line\)/);
});

test('A500: marked-up and worded criterion ranges are uncertain, plain lists and separate statements are not', () => {
  const byte = (/** @type {string} */ text) => Buffer.from(text).toString('latin1'); // run text is latin1
  for (const text of ['`AC-1` to `AC-3`', '**AC-1** to **AC-3**', '`AC-1`..`AC-3`', '(AC-1) - (AC-3)', 'AC-1 (to AC-3)', 'AC-1 up to AC-3', 'AC-1 thru AC-3', 'AC-1 till AC-3',
    'AC-1 to and including AC-3', 'AC-1 ile AC-3 aras\u0131', 'AC-1:AC-3', 'AC-1 \u2026 AC-3', 'AC-1 thru 3', 'AC-1, -2', 'AC-**1**', 'AC number 2', 'AC no. 1', 'crit. 1', 'AC-1\n  up to AC-3',
  ]) assert.equal(uncertainCitation(byte(`- AC-2: covers ${text}`)), true, text);
  for (const text of ['- AC-1: `tests/a.test.js` "keeps 2 rows" \u2014 asserts 5000 (AC-1, AC-2) (test_kind: unit)', '- `npm test` (AC-1, AC-2)', '- AC-2: completes with the AC-1 result', '- the store (`AC-1` and `AC-2`)',
    '- AC-1, AC-2 and/or AC-3', '- AC-1/AC-2 & AC-3', '- AC-1 returns 404. AC-2 returns 5', '| AS-1 | x | AC-1 |\n| AS-2 | y | AC-2 |', '- steps\n  - AC-1 loads it\n  - AC-2 prints it', '- AC-1 stores what AC-1 reads', 'visual_proof: AC-1, AC-3',
  ]) assert.equal(uncertainCitation(byte(text)), false, text);
});

test('A500: a test_kind group that holds more than the kind hides nothing', () => {
  const { d, old, amend } = shared();
  for (const kind of ['unit, replaces the check of InvoicePrinter.js', 'InvoicePrinter']) {
    resetAll(amend(copyOf(d), `${old}\n## Tests\n- AC-1: \`tests/model.test.js\` checks (test_kind: ${kind})\n`), kind);
  }
});

for (const [second, line] of [
  ['src/JsonWriter.js', '- AC-1: db/model.js returns JSON null'],
  ['src/http.js', '- AC-1: db/model.js returns HTTP 404'],
  ['src/Error404.js', '- AC-1: db/model.js returns 404'],
  ['src/http/client.js', '- AC-1: db/model.js returns HTTP 404'],
]) {
  test(`A500: a literal in "${line}" resets ${second}`, () => {
    const { d, old, amend } = twoPathEvidenceRun(true, { second });
    resetAll(amend(d, old.replace(behavior, line)), second);
  });
}

test('A500: a Tests change needs readable scope mappings', () => {
  const bullet = '\n## Tests\n- AC-2: `tests/second.test.js` checks the rounded result\n';
  for (const ids of ['AC-1..AC-3', 'unmapped']) {
    const { d, old, amend } = twoPathEvidenceRun(true, { ...names, plan: (plan) => plan.replace('criteria: [AC-1, AC-2]', `criteria: [${ids}]`) });
    const output = amend(d, old + bullet);
    resetAll(output, ids);
    assert.match(output, /ask again: db\/model\.js \(criterion test bullet changed and path has no criterion mapping\)/, ids);
  }
  const { d, old, amend } = twoPathEvidenceRun(true, { ...names, plan: (plan) => plan.replace('criteria: [AC-1, AC-2]', 'criteria: [AC-2]').replace(/criteria: \[AC-1\]/g, 'criteria: [AC-2]') });
  const output = amend(d, old + bullet.replace('AC-2', 'AC-1').replace('second', 'model'));
  resetAll(output, 'AC-1 has no scope row');
  assert.match(output, /criterion of a changed test bullet has no scope mapping/);
});

test('A500: a reference inside an HTML comment does not count', () => {
  const run = shared();
  const { d, old, amend } = run;
  const line = '- AC-1: the total is rounded <!-- db/model.js -->';
  for (const output of [amend(copyOf(d), old.replace(behavior, line)), amendTask(run, line)]) {
    resetAll(output, line);
    assert.match(output, /has an HTML comment/);
  }
  const output = amend(copyOf(d), old + '\n## Tests\n- AC-1: checks the total <!-- tests/model.test.js -->\n');
  resetAll(output, 'Tests');
});

test('A500: a later GREEN that names an affected test resets the path although an earlier GREEN does not', () => {
  const { d, old, amend, second } = twoPathEvidenceRun(true, names);
  const window = wopen(d);
  accepted(A(d, ['worker-evidence', 'LC', 'GREEN', 'pass'], { role: 'implementer',
    input: `command: npm test\ntarget: ${second}\ntest_durations: second works=1; model works=1\n` }), 'second GREEN');
  wclose(d, window);
  const output = amend(d, reviseBehavior(old));
  resetAll(output, 'model works belongs to AC-1');
  assert.match(output, /ask again: src\/InvoicePrinter\.js \(recorded test file is affected by a changed contract line\)/);
});

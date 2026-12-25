// @ts-check
// A500: a contract edit resets every path that uses the changed name in its text or folder, and every section of PLAN.md and TASK.md is read for citations.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { run as runCore } from '../../control-plane/agents/scripts/proofline-core.mjs';
import { copyOf, useCoreRun } from '../lib/harness.mjs';
import { resetAll, resetUnnamed, twoPathEvidenceRun } from './evidence-carry-fixture.mjs';

useCoreRun(runCore);

const data = '- Add a nullable column to the model table in db/model.js.';
const behavior = '- AC-1: db/model.js returns the original result';
const revised = '- AC-1: db/model.js returns the revised result';

/** @param {string} label @param {Parameters<typeof twoPathEvidenceRun>[1]} options @param {Array<[string, string]>} edits [old line, new line], with db/model.js standing for the first path */
function resets(label, options, edits) {
  test(`A500: ${label}`, () => {
    const { d, old, amend } = twoPathEvidenceRun(true, options);
    for (const [from, to] of edits.map((lines) => lines.map((line) => line.replaceAll('db/model.js', options?.first ?? 'db/model.js')))) {
      assert.ok(old.includes(from), from);
      resetAll(amend(copyOf(d), old.replace(from, to)), to);
    }
  });
}

resets('a name in another case or spelling resets its reader', {
  second: 'InvoicePrinter.js', firstText: '// order_total currency_code orders.total\n',
  secondText: 'export const print = (row) => row.orderTotal + row.currencyCode;\n',
}, [
  [data, '- Add a nullable `order_total` column in db/model.js.'], [data, '- Add an integer order_total column in db/model.js.'],
  [data, '- Drop the `currency_code` column in db/model.js.'], [behavior, '- AC-1: db/model.js returns the rounded `order_total`'],
]);
resets('the last part of a dotted name resets its reader', {
  second: 'InvoicePrinter.js', firstText: '// orders.total\n', secondText: 'export const print = (row) => row.total;\n',
}, [[data, '- Add a nullable `orders.total` column in db/model.js.'], [behavior, '- AC-1: db/model.js returns the rounded `orders.total`']]);
resets('a quoted lowercase column resets a PascalCase reader', {
  first: 'db/orders.sql', second: 'src/InvoicePrinter.cs', firstText: '-- currency total_amount\n', secondText: '// o.Currency + o.TotalAmount\n',
}, [[data, '- Drop the `currency` column in db/model.js.'], [data, '- Add a nullable `total_amount` column in db/model.js.']]);
resets('a longer identifier that holds the changed name resets its file', {
  second: 'InvoicePrinter.js', firstText: '// order_total\n', secondText: 'export const setOrderTotalCents = () => {};\n',
}, [[data, '- Add a nullable `order_total` column in db/model.js.']]);
resets('a table name resets files in a folder of that name', { first: 'db/orders.js', second: 'src/orders/handler.js' }, [
  [data, '- Drop the orders table in db/model.js.'], [data, '- Add a nullable index to the order table in db/model.js.'], [behavior, '- AC-1: db/model.js returns the archived orders'],
]);
resets('a table name resets files that hold it in their text', {
  first: 'db/orders.js', second: 'src/reportExport.js', secondText: 'export const run = (db) => db.query("SELECT * FROM orders");\n',
}, [[data, '- Drop the orders table in db/model.js.'], [data, '- Add a nullable index to the order table in db/model.js.'], [behavior, '- AC-1: db/model.js returns the archived orders']]);
resets('a table name resets files with a joined identifier', {
  first: 'db/orders.js', second: 'src/reportExport.js', secondText: 'export const run = (db) => db.fetchOrders();\n',
}, [[data, '- Drop the orders table in db/model.js.']]);
resets('two plain criterion words name a joined identifier', {
  second: 'InvoicePrinter.js', secondText: 'export const print = (row) => row.grandSum;\n',
}, [[behavior, '- AC-1: db/model.js returns the grand sum']]);
resets('UTF-16 file text is read', {
  second: 'InvoicePrinter.js', secondText: [...'row.archived;'].join('\0') + '\n',
}, [[behavior, '- AC-1: db/model.js returns the archived result']]);

test('A500: a Data line with only storage words resets all evidence, before or after the edit', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, { secondText: "import { rows } from './db/model.js';\n" });
  for (const line of ['- Add a nullable column.', '- Drop the foreign key and the index.', '- Add a constraint (AC-1).']) {
    const output = amend(copyOf(d), old.replace(data, line));
    resetUnnamed(output, 'PLAN.md ## Data', line);
  }
  const unnamed = twoPathEvidenceRun(true, { plan: (plan) => plan.replace(data, '- Add a nullable column.') });
  resetUnnamed(unnamed.amend(unnamed.d, unnamed.old.replace('- Add a nullable column.', '- Add a nullable index to the model table in db/model.js.')), 'PLAN.md ## Data', 'the old line names no target');
});

test('A500: a storage word that is also a file name is no storage target', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, { first: 'db/table.js' });
  resetUnnamed(amend(d, old.replace(data.replace('db/model.js', 'db/table.js'), '- Add a nullable column to the table.')), 'PLAN.md ## Data', 'which table is not said');
});

const second = 'InvoicePrinter.js';
const architecture = (/** @type {string} */ text) => (/** @type {string} */ plan) => plan.replace('one storage map; no new module', text);
resets('an Architecture citation links criteria', { second, plan: architecture('- AC-2: completes with the AC-1 result') }, [[behavior, revised]]);
resets('an Architecture line that cites the criterion names a file', { second, plan: architecture('- AC-1 is computed in InvoicePrinter.js') }, [[behavior, revised]]);
resets('an Architecture line that cites the criterion names an identifier', { second, plan: architecture('- AC-1 is computed by `prepare_batch`') }, [[behavior, revised]]);
resets('a Changed outputs line that cites the criterion names a file', {
  second, plan: (plan) => plan + '\n## Changed outputs\n- `Total`: AC-1, printed by `InvoicePrinter.js`\n',
}, [[behavior, revised]]);
resets('a TASK.md section outside the criteria links criteria', { second, taskExtra: '- AC-2: second behavior\n\n## Edge cases\n- AC-2: prints the AC-1 result' }, [[behavior, revised]]);

test('A500: a TASK.md edit follows a citation in PLAN.md Architecture', () => {
  const { d, old, amend, file } = twoPathEvidenceRun(true, { second, plan: architecture('- AC-2: completes with the AC-1 result') });
  const task = file(d, 'TASK.md');
  writeFileSync(task, readFileSync(task, 'utf8').replace('lookup behavior', 'revised lookup behavior'));
  resetAll(amend(d, old), 'AC-2 depends on AC-1');
});

test('A500: lines that only list criteria keep unrelated evidence', () => {
  const { d, old, amend } = twoPathEvidenceRun(true, { second,
    plan: (plan) => plan.replace('- `npm test`', '- `npm test` (AC-1, AC-2)') + '\n## UI\nvisual_proof: AC-1, AC-2\nvisual_writes: none, read only\n' });
  assert.match(amend(copyOf(d), old.replace(behavior, revised)), /keep: InvoicePrinter\.js/);
  assert.match(amend(d, old.replace(data, '- Add a nullable index to the model table in db/model.js.')), /keep: InvoicePrinter\.js/);
});

// @ts-check
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { A, accepted, approveAsUser, buildState, newRepo, refused, scaffold, tsha, wclose, wopen } from '../lib/harness.mjs';

/** Every record is reset, and not only because a changed line lacks a reference: a guard tested with this must do its own work. @param {string} output @param {string} reason */
export function resetAll(output, reason) {
  assert.doesNotMatch(output, /  keep:/, reason);
  assert.match(output, /refreeze: 0 scope path\(s\) keep RED\/GREEN/, reason);
  assert.doesNotMatch(output, /names no scope or test file/, reason);
}

/** Every record is reset because a changed line of the section names no file. @param {string} output @param {string} section @param {string} reason */
export function resetUnnamed(output, section, reason) {
  assert.doesNotMatch(output, /  keep:/, reason);
  assert.ok(output.includes(`${section} changed on a line that names no scope or test file as \`path\` or \`path:symbol\``), `${reason}\n${output}`);
}

const RUN = '.agents/runs/LC';
const read = (/** @type {string} */ d, /** @type {string} */ f) => readFileSync(path.join(d, RUN, f), 'utf8');

/**
 * @param {boolean} attribution
 * @param {{ first?: string, second?: string, firstText?: string, secondText?: string, plan?: (text: string) => string, taskExtra?: string }} [options]
 */
export function twoPathEvidenceRun(attribution = false, options = {}) {
  const root = newRepo();
  const first = attribution ? (options.first ?? 'db/model.js') : 'impl.txt';
  const second = attribution ? (options.second ?? 'OrderProcessor.js') : 'second.js';
  const firstTest = attribution ? 'tests/model.test.js' : 'tests/OrderTests.cs';
  if (attribution) {
    mkdirSync(path.dirname(path.join(root, first)), { recursive: true });
    mkdirSync(path.dirname(path.join(root, second)), { recursive: true });
    writeFileSync(path.join(root, first), (options.firstText ?? '') + 'export const OrderTable = {};\n');
    writeFileSync(path.join(root, second), (options.secondText ?? '') + 'export const prepareBatch = () => {};\n');
  }
  writeFileSync(path.join(root, 'second.js'), '// initial implementation\n');
  mkdirSync(path.join(root, 'tests'));
  writeFileSync(path.join(root, firstTest), '');
  writeFileSync(path.join(root, 'tests/second.test.js'), '');
  writeFileSync(path.join(root, 'tests/common.js'), '// shared setup\n');
  const d = scaffold({ dir: root, cls: 'STANDARD', autonomy: 'supervised', testCrit: 'AC-2', taskExtra: options.taskExtra ?? '- AC-2: second behavior',
    planExtra: '\n## Verification commands\n- `npm test`' });
  const file = (/** @type {string} */ dir, /** @type {string} */ name) => path.join(dir, RUN, name);
  // A500: a changed criterion line keeps unrelated records only when it names its file.
  if (attribution) writeFileSync(file(d, 'TASK.md'), read(d, 'TASK.md').replace('lookup behavior', `lookup behavior in ${first}`));
  const base = read(d, 'PLAN.md').replace('  - path: impl.txt\n    criteria: [AC-1]', `  - path: ${first}\n    criteria: ${attribution ? '[AC-1, AC-2]' : '[AC-1]'}`).replace('  - path: impl_test.txt', [
    `  - path: ${second}`, '    criteria: [AC-2]',
    `  - path: ${firstTest}`, '    criteria: [AC-1]',
    '  - path: tests/second.test.js', '    criteria: [AC-2]',
    '  - path: tests/common.js', '    criteria: [AC-2]',
    '  - path: impl_test.txt',
  ].join('\n')).replace('## Verification commands', attribution
    ? `## Behavior\n- AC-1: ${first} returns the original result\n- AC-2: ${second} completes the calculation\n\n## Data\ndestructive: no\n- Add a nullable column to the model table in ${first}.\n\n## Verification commands`
    : '## Behavior\n- AC-1: returns the original result\n\n## Verification commands');
  const old = options.plan?.(base) ?? base;
  writeFileSync(file(d, 'PLAN.md'), old);
  for (const id of [3, 4]) {
    if (new RegExp(`\\bAC-${id}\\b`).test(old)) appendFileSync(file(d, 'QA_PLAN.md'), `- QA-${id} (AC-${id}): the planned result is correct\n`);
  }
  buildState(() => {
    refused(A(d, ['freeze', 'LC'], { bind: true }), 'plan approval required', /plan approval/);
    approveAsUser(d, 'plan', 'I approve the plan for LC');
    accepted(A(d, ['freeze', 'LC']), 'freeze both product paths');
    accepted(A(d, ['handoff', 'LC', 'IMPLEMENTING']), 'start implementation');
    const window = wopen(d);
    writeFileSync(path.join(d, firstTest), attribution ? "import { test } from 'node:test';\ntest('model works', () => {});\n" : '// Billing.OrderTests.Total_is_rounded\n');
    writeFileSync(path.join(d, 'tests/second.test.js'), "import { test } from 'node:test';\ntest('second works', () => {});\n");
    writeFileSync(path.join(d, 'tests/common.js'), '// shared setup\n');
    for (const [target, name] of [[first, attribution ? 'model works' : 'Billing.OrderTests.Total_is_rounded'], [second, 'second works']]) {
      accepted(A(d, ['worker-evidence', 'LC', 'RED', 'fail'], { role: 'implementer',
        input: `command: npm test -- --filter=${target}\ntarget: ${target}\nexpected_failure: The new behavior is absent\n` }), 'filtered RED');
      appendFileSync(path.join(d, target), '// implemented\n');
      accepted(A(d, ['worker-evidence', 'LC', 'GREEN', 'pass'], { role: 'implementer',
        input: `command: npm test\ntarget: ${target}\ntest_durations: ${name}=1\n` }), 'full GREEN');
    }
    wclose(d, window);
  });
  mkdirSync(file(d, 'amendments'), { recursive: true });
  const amend = (/** @type {string} */ dir, /** @type {string} */ text, number = '001.md', addScope = false) => {
    writeFileSync(file(dir, 'PLAN.md'), text);
    writeFileSync(file(dir, `amendments/${number}`), 'Amend the plan.\n');
    const qa = read(dir, 'QA_PLAN.md').replace(/^Plan sha256: .*$/m, `Plan sha256: ${tsha(file(dir, 'PLAN.md'))}`);
    writeFileSync(file(dir, 'QA_PLAN.md'), attribution ? qa.replace(/^(- QA-1 .*?)$/m, '$1 (check the amended result)') : qa);
    buildState(() => approveAsUser(dir, 'plan', 'approve plan LC'));
    if (addScope) {
      refused(A(dir, ['refreeze', 'LC', number]), 'approval required', /scope approval/);
      approveAsUser(dir, 'scope', 'approve scope LC');
    }
    return accepted(A(dir, ['refreeze', 'LC', number]), 'refreeze').text;
  };
  return { d, old, file, amend, first, second };
}

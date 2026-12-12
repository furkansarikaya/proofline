// @ts-check
// Core invariants 1 and 2 (CONTRIBUTING.md), the Node form of the former shell suite tests/invariants/invariants-test.sh (deleted in A239): each test really attempts the forbidden action against the
// real control plane (the Node core) in a throwaway project. A change to these files needs an `Invariant-test-change:` statement (CONTRIBUTING.md).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { symlinkSync, unlinkSync } from 'node:fs';
import { A, IMPLEMENTED, accepted, copyOf, gateStatus, implementedOn, passAll, project, readFileSync, readdirSync, refused, say, stage, verbs, writeFileSync } from '../core/legacy-lib.mjs';

const CRITICAL = `scaffold orchestrated no CRITICAL; ${IMPLEMENTED}`;

// Rule 1: no CODE_DONE while a required gate has not passed for the current content, unless the user waived it.
test('inv1: CODE_DONE needs every required gate passed for the current content', () => {
  const d = project(CRITICAL);
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'inv1 CODE_DONE with no gate run', 'of LC is');
  accepted(verbs(d, 'for g in $(required); do [ "$g" != VERIFY ] || continue; if [ "$g" = SECRETS ]; then A secret-scan LC >/dev/null; else gpass "$g"; fi; done'), 'gates');
  accepted(verbs(d, 'for g in $(A pipeline LC | sed -n "s/^focus\\.\\([A-Z_]*\\)\\.\\([a-z]*\\)=.*/\\1 \\2/p" | tr " " ":"); do RF_FOCUS=${g#*:} gpass "${g%%:*}"; done'), 'focus gates');
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'inv1 CODE_DONE while VERIFY has not run', 'VERIFY');
  accepted(verbs(d, 'gpass VERIFY'), 'VERIFY');
  accepted(verbs(d, 'gfail REVIEW_RULES impl.txt'), 'blocking finding');
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'inv1 CODE_DONE over a blocking finding', 'REVIEW_RULES');
  accepted(verbs(d, 'gpass REVIEW_RULES'), 'rules passed again');
  writeFileSync(`${d}/impl.txt`, 'late edit\n', { flag: 'a' });
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'inv1 CODE_DONE after the tree changed since the passes');
});

// Rule 1 (A467, issue 491): a gate passed for the content as it was recorded. A record whose result file was edited, deleted, replaced by a link or swapped with another gate's
// result file no longer counts, so CODE_DONE is refused. The link case is also refused at CODE_DONE as an unexpected run artifact (A119); the gate status shows the record itself fails.
test('inv1c: a gate record stops counting once its result file is edited, deleted, linked or swapped', () => {
  const passed = stage(implementedOn('scaffold orchestrated no CRITICAL'), 'pass_all', passAllStep);
  const run = (/** @type {string} */ d) => `${d}/.agents/runs/LC`;
  const resultOf = (/** @type {string} */ d, /** @type {string} */ g) => {
    const n = readdirSync(`${run(d)}/gates`).filter((x) => x.endsWith(`-${g}.yaml`)).sort().pop();
    return /^result_file: "([^"]*)"$/m.exec(readFileSync(`${run(d)}/gates/${n}`, 'utf8'))?.[1] ?? '';
  };
  accepted(A(copyOf(passed), ['handoff', 'LC', 'CODE_DONE']), 'control: CODE_DONE with every result file as it was recorded');
  const sec = resultOf(passed, 'SECURITY'); const qa = resultOf(passed, 'QA');
  assert.ok(sec !== '' && qa !== '', 'the SECURITY and QA records name no result file');
  /** @type {Array<[string, (d: string) => void]>} */
  const attacks = [
    ['edited', (d) => writeFileSync(`${run(d)}/${sec}`, readFileSync(`${run(d)}/${sec}`, 'utf8').split('\n').filter((l) => !l.startsWith('ARTIFACT:')).join('\n'))],
    ['deleted', (d) => unlinkSync(`${run(d)}/${sec}`)],
    ['swapped', (d) => { const a = readFileSync(`${run(d)}/${sec}`); writeFileSync(`${run(d)}/${sec}`, readFileSync(`${run(d)}/${qa}`)); writeFileSync(`${run(d)}/${qa}`, a); }],
    ['linked', (d) => { writeFileSync(`${run(d)}/../kept.result.md`, readFileSync(`${run(d)}/${sec}`)); unlinkSync(`${run(d)}/${sec}`); symlinkSync(`${run(d)}/../kept.result.md`, `${run(d)}/${sec}`); }],
  ];
  for (const [what, attack] of attacks) {
    const d = copyOf(passed);
    try { attack(d); } catch (e) { if (what === 'linked') continue; throw e; }   // no symbolic links here (Windows without the privilege)
    assert.equal(gateStatus(d, 'SECURITY'), 'stale', `${what}: the SECURITY record still counts`);
    refused(A(d, ['handoff', 'LC', 'CODE_DONE']), `inv1c CODE_DONE with the SECURITY result file ${what}`, what === 'linked' ? undefined : 'required gate SECURITY of LC is stale');
  }
});
/** @param {string} d */
function passAllStep(d) { passAll(d); }

// Rule 2a: SECRETS and SECURITY findings cannot be waived, not even with the user's approval sentence.
test('inv2a: a SECRETS or SECURITY finding is never waived, whoever asks', () => {
  const d = project("scaffold orchestrated no CRITICAL; worker RED fail impl_test.txt 'test: lookup'; worker GREEN pass impl.txt 'PLANTED_SECRET=abc'; A handoff LC IMPLEMENTED >/dev/null; A secret-scan LC >/dev/null");
  assert.equal(gateStatus(d, 'SECRETS'), 'fail', 'the planted secret was not a FAIL');
  accepted(verbs(d, "rec SECURITY FAIL high 'SECURITY-1|blocking|impl.txt:1|injection reachable from input|traced: input -> eval'"), 'SECURITY finding');
  for (const f of ['SECRETS-1', 'SECURITY-1']) {
    refused(A(d, ['request-approval', 'LC', `waive:${f}`]), `a ${f} waiver approval was requested`, 'never waivable');
    say(d, `I approve the waiver of ${f}.`);
    refused(A(d, ['waive', 'LC', f, '--reason', 'the user accepts this risk for the release']), `${f} waived with the user's own sentence`, 'never waivable');
  }
  refused(A(d, ['handoff', 'LC', 'CODE_DONE']), 'CODE_DONE over unwaivable findings');
});

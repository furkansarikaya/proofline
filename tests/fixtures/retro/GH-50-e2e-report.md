# Completion Report: GH-50

<!-- proofline:summary:begin -->
Changed: ci / verify caches npm and the e2e runner download and retries the install step up to 3 times with 10 s pauses.
Verify: `npm test && npm run check:workflows`
<!-- proofline:summary:end -->

## Implementation Summary

- Delivery: nothing is committed; commit and push each need the user's explicit approval (`commit`, `push`)
- Task: GH-50 - TASK-059 - CI setup step: cache and bounded retry; class COMPLEX; tier full; branch `proofline/GH-50-task-059-ci-setup-step-cache-and-bounded-retry`
- Changed: `.github/workflows/ci.yml` (AC-1, AC-2, AC-3, AC-4), `tests/site.test.mjs` (AC-1, AC-2, AC-3, AC-4)
- Knowledge: `docs/adr/0008-ci-checks-budgets-and-workflow-permissions.md` gains the amendment 2026-12-02 (third pinned action, two caches, install retry)

## TDD Evidence

| path | RED | GREEN/FIX | owner |
|---|---|---|---|
| `.github/workflows/ci.yml` | `npm test` fails on the workflow tests before the ci.yml change | `npm test` and `npm run check:workflows` pass | implementer |
| `tests/site.test.mjs` | `npm test` fails on the case "a third attempt that fails in npx fails the step" against the mutant that masks a final npx failure (fix round 1) | `npm test` passes on the real script | implementer |

## Verification

- VERIFY: PASS (high); commands: `npm ci`, `npm test`, `npm run check:workflows`
- Not provable before delivery: the AC-1 and AC-2 `Cache restored from key: ...` log lines; they are read from a re-run of the delivery pull request.

## Assumptions

- AS-4 (low): `runner.os` is `Linux` on `ubuntu-24.04`, so the second cache key starts with `Linux` - unverified, read from the delivery PR re-run log
- AS-5 (medium): the runner sets no cache folder override, so the e2e runner download lands in the cached folder; a wrong folder is a cache miss, not a red check - unverified
- AS-6 (low): one install attempt is `npm ci` and the e2e runner download together - unverified (owner decision; the AC-3 test asserts both rerun)
- AS-7 (low): the two new steps sit between `setup node` and `install` - unverified (AC-4 order test)

## Review Result

| gate | status | confidence | fix round | findings |
|---|---|---|---|---|
| SECRETS | pass | high | 1 | none |
| REVIEW_PLAN | pass | high | 0 | none |
| REVIEW_RULES | pass | high | 1 | none |
| REVIEW_TESTS | pass | high | 1 | REVIEW_TESTS-1, REVIEW_TESTS-2 |
| SECURITY | pass | high | 0 | none |
| QA | waived | high | 1 | QA-1 |
| VERIFY | pass | high | 1 | VERIFY-1, VERIFY-2 |

Fix rounds used: 1 of 3.

- REVIEW_TESTS: REVIEW_TESTS-1 blocking (fixed in fix round 1): the install retry test passed when a final npx failure was treated as success; a case where attempt 3 fails in npx now kills that mutant.
- REVIEW_TESTS: REVIEW_TESTS-2 info: the version step test (about 367 ms) and the install retry test (about 754 ms) are slower than the file median because they spawn bash; within the default budgets.
- QA: QA-1 blocking (waived by the user): scenario QA-9 needs a re-run of the delivery pull request.
- VERIFY: VERIFY-1 info: ADR 0008 named two pinned actions; fixed in the knowledge step by the amendment 2026-12-02.
- VERIFY: VERIFY-2 info: the AC-1 and AC-2 cache-restored log lines are not provable before delivery.

- REVIEW_PLAN:plan: not reproduced (NOT_RERUN)
- REVIEW_RULES:rules: not reproduced (NOT_RERUN)
- REVIEW_RULES:concurrency: not reproduced (NOT_RERUN)
- REVIEW_TESTS:tests: not reproduced (NOT_RERUN)
- SECURITY:-: not reproduced (NOT_RERUN)

## QA Result

QA: FAIL (high), waived for QA-1 only; scenarios 15/16 run and passed, QA-9 not run before delivery.

## Waivers

| finding | gate | reason (the user's) | approval |
|---|---|---|---|
| QA-1 | QA | cache restore log can only be read on a re-run of the delivery PR; checked after delivery | approvals/004-waive-QA-1.yaml, answered_by: user |

## Execution

Generated from the decision records by `agent.sh report-execution GH-50` when the report is published; never edited by hand.

| role | focus | runtime | model | effort | signals | note |
|---|---|---|---|---|---|---|
| explorer | - | claude | sonnet | medium | none | agent path |
| explorer | - | claude | sonnet | medium | none | agent path |
| architect | - | claude | opus | high | none | agent path |
| qa | - | claude | sonnet | medium | none | agent path |
| implementer | - | claude | sonnet | high | none | agent path |
| reviewer | plan | codex | gpt-6-sol | high | none | - |
| reviewer | rules | codex | gpt-6-sol | high | none | - |
| reviewer | concurrency | codex | gpt-6-sol | high | none | - |
| reviewer | tests | codex | gpt-6-sol | high | none | - |
| security_reviewer | - | codex | gpt-6-astra | high | none | - |
| qa | - | claude | sonnet | medium | none | agent path |
| verifier | - | claude | sonnet | medium | none | agent path |
| implementer | - | claude | sonnet | high | none | agent path |
| reviewer | concurrency | codex | gpt-6-sol | high | none | - |
| reviewer | tests | codex | gpt-6-sol | high | recent_fail_same_focus | - |
| qa | - | claude | sonnet | medium | recent_fail_same_focus | agent path |
| verifier | - | claude | sonnet | medium | fix_round_2 | agent path |

## Known Limitations / Follow-up

- After delivery: re-run `ci / verify` on the delivery pull request and read `Cache restored from key: ...` in the `setup node` log and in the second cache step log (QA-9, AS-4, AS-5).
- A cache hit saves only the e2e runner download; `--with-deps` still installs system packages on every run.
- A download that hangs rather than fails is not retried and still meets `timeout-minutes: 5`.

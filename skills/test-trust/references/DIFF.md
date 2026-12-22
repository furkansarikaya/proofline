# Diff mode: the review gate's tests focus

Question answered: **"Can the tests this change added, edited or relies on be trusted?"** It replaces steps 3 to 8 of the full flow in `SKILL.md`; the probe (step 2) and the report step still apply. Nothing here widens the audit beyond the diff.

Flaky, hollow and slow keep the definitions and evidence criteria of [FLAKY.md](FLAKY.md), [HOLLOW.md](HOLLOW.md) and [SLOW.md](SLOW.md). What changes is the scope, the number of runs and the gate.

## 1. Inputs

- **Base.** Inside a run: `base_sha` from the assignment (also `repository.base_sha` in `.agents/runs/<TASK-ID>/RUN.yaml`). It must match `^[0-9a-f]{7,40}$` and pass `git rev-parse --verify '<sha>^{commit}'`; otherwise `BLOCKED`. Outside a run: `diff <base>` from the user; without one, `HEAD` when uncommitted changes exist, else the merge-base of the current branch with the main branch.
- **The task diff** is `<base>` against the working tree including untracked files, excluding `.agents/runs/` and `.agents/local/`: `git diff --name-status -M -z <base>` plus `git ls-files --others --exclude-standard -z` (paths come from `-z` output and are passed through NUL-delimited stdin, never typed into a command). Unchanged files are never examined.
- **Thresholds**: `repeat`, `mutation_budget`, `slow_ratio` as in `SKILL.md` "Thresholds". Record them in the ledger and in `scope.diff.thresholds`.
- **Fingerprint** at the start ([SKILL.md](../SKILL.md#fingerprint)).

## 2. Find the scope (read-only)

1. Split the changed paths into **test files** (the project's own test layout: naming convention, test directories, what the runner discovers) and **production files**. Documentation, config and generated files are neither; ignore them. A database migration (a file of the control plane's narrow `migration_files` shapes, and the files its tool generates beside it) is neither too: the data-design migration validation proves it, no test is asked for it, and the control plane's `mutation-order:` list leaves it out (A455).
2. **Changed tests**: tests added or edited in the changed test files (read the hunks; a test whose body did not change is not a changed test, even in a changed file).
3. **Changed units**: production functions, methods or types with an added or modified line in the changed production files (hunk headers plus reading). Deleted-only units are not mutated. Record each as `file:name`.
4. **Covering tests**: tests that exercise a changed unit (imports, calls, names, fixtures; one level of indirection through a direct caller is enough). Tests already in the changed-tests set count once.
   **Impact report (A85), when one is provided** (an evidence-map `impact` report, JSON `version: 1`, validated by `validate-impact.mjs <report> --repo <repo>` exiting 0; otherwise ignore it): its `symbols[].tests[]` and top-level `tests[]` are candidate covering tests. Take `relation: references-symbol` with `kind: exact` as covering tests after a quick check; `imports-defining-module` and `covers-affected-file` are hints that still need the check above, and `textual` entries (a test title mentioning the name) are not coverage. Its `unknown` and `limits` (tests that reach a unit through dynamic dispatch, reflection or another repository) mean the covering set can be incomplete: a missing test in the report is never a reason to record "no test covers it".
5. The **diff scope** is changed tests plus covering tests. Record it in the ledger (`Hollow targets` table and Candidates) and in `scope.diff.tests`.

If the diff scope is empty (no test changed and none covers a changed unit) there is nothing to measure: `PASS`, `findings` empty, `CONFIDENCE: medium`, and say in the report "no test changed or covers a changed unit". Missing tests are not a test-trust finding; the plan, verify and QA gates own that question.

## 2a. Order of the stages (A402)

Inside a run the stages run in this order, and the ledger's `Progress` lists them in this order:

1. **Claim mutants** (section 5a): the first work of the review, before anything is repeated or timed.
2. **Unit mutants** (section 5) on the changed units.
3. **Isolated repeats** (section 4). A mutant whose only killing tests are then confirmed flaky is judged again with the other tests (a claim killed only by such a test is not proven).
4. **Timing runs**: only the tests with no recorded duration, once each, last.
5. **Diff reading**: the speed and determinism findings (section 6a) and slow (section 6).

The minutes cap counts only the mutant work of your own dispatches (A402): from the dispatch to your last `mutant-record` of it, by the control plane's clock (`agent.sh build-record <TASK-ID> mutant-summary` prints it as a `TIME:` line). Repeats, timing runs and diff reading after the last mutant, and everything between your dispatches, are not counted; that is why the mutants come first.

## 3. Baseline of the diff scope

Inside a run, the per-test durations and outcomes come from the records the control plane already holds (the GREEN records and the build record: `agent.sh build-record <TASK-ID> scan` prints the durations): a test whose duration is recorded is **not run again to be timed** (the ledger shows `timing runs: 0` for it); a test with no recorded duration is timed once, at stage 4. The unmutated verification run of the worktree ([HOLLOW.md](HOLLOW.md#2-prepare-the-worktree)) is the run red-at-baseline is read from. Outside a run (no records), run the diff scope once, unmutated, in place, as below.

Run the diff scope once, unmutated, in place. Record per-test durations (reporter output, never process wall time), outcomes and total duration. The timeout rule of `SKILL.md` hard rule 6 applies; the first run has no baseline to derive from, so use the 15-minute ceiling and stop if it is exceeded.

A test that fails here goes to **red at baseline**. Re-run it once in a clean worktree at `<base>` ([HOLLOW.md](HOLLOW.md#2-prepare-the-worktree)): if it also fails there it is **pre-existing**, informational, never a finding. If it passes at `<base>` it fails because of the change: it is not test-trust's finding either (the verify gate owns failing tests), it is listed under "red at baseline" in the report and is excluded from mutation. Flaky candidates are not treated this way: see section 4.

## 4. Flaky: isolated repeats

For every test in the diff scope run it **alone, `repeat` times**, sequentially, result caches disabled (single-test selection proven in the probe). Save `evidence/flaky-<test-slug>.*`. Timeout: 3× that test's own baseline duration, minimum 30 seconds; a timeout is a **fail**.

| Outcome over the runs | Verdict |
|---|---|
| at least one pass and at least one fail | `flaky_nondeterministic`, `confirmed` (the recorded pass and fail are the evidence; stop early, no need to complete the remaining runs) |
| all pass | not flaky |
| all fail | red (section 3), not flaky |

- **No single-test selection:** run the smallest selection the runner supports (file, class, package) `repeat` times. A test whose outcome changes between those runs is `flaky_unclassified`, `confirmed`, `missing`: "single-test selection unsupported, so nondeterministic vs. order-dependent could not be determined". Note the narrowing in the report and lower `CONFIDENCE` to `medium`.
- **Order dependence is not checked in diff mode** (it needs the whole suite shuffled). Say so in the report notes; the full-mode audit covers it.
- A flaky test is flaky whether the change introduced it or it was already there: a `confirmed` flaky finding in a changed **or covering** test fails the gate. Refute before reporting as in [FLAKY.md](FLAKY.md#refuting-a-candidate) (an environment change between runs is not the test's fault).
- Tests with a `confirmed` flaky finding are removed from the covering sets ([HOLLOW.md](HOLLOW.md#3-run-the-mutants)). The repeats run after the mutants (section 2a), so a mutant whose only killing tests are confirmed flaky is judged again with the remaining tests; a changed unit left with no non-flaky covering test is `hollow`, `needs_validation`, `missing`: "covering tests are flaky".

## 5. Hollow: mutate changed units only

Only the **changed units** from section 2 are mutated, never other code, even when a changed test exercises it.

0. **First round: sweep every unit at once (A433).** The first REVIEW_TESTS round of a run (no earlier REVIEW_TESTS record since the last reopen) sweeps every changed unit of the task's validator and guard code that the tests scan, not 3 to 5 mutants of a few: one single-point operator mutant per comparison (`<`, `<=`, `>`, `>=`, `===`, `!==` and their spellings), per literal (a limit, a size, a signature byte, a string the code matches), per regex alternative and character class member, per boolean branch, and both directions of every limit (`3` to `4` AND `3` to `2`; `>` to `>=` AND `>` to `<`). Name each mutant `L<line>.<operator>` (`L42.gt-ge`, `L42.lit-down`, `L17.re-alt2`) and record each with `agent.sh build-record <TASK-ID> mutant-record <file> <mutant-id> killed|survived --unit <file>:<function>`, so `mutant-list` shows the implementer the same list and kill table. The plan's `## Test review budget` `per_unit:` caps the mutants of ONE unit (the control plane refuses one more; a unit left over goes to `not_examined`, reason `per-unit budget`); `mutation_budget` and the minutes cap still hold. Report every survivor of the sweep in this one result, grouped by unit (`unit <file>:<function>: N mutants, K killed, S survived` in REPORT.md, one blocking row per hollow test), so a fix round closes them together; a later round re-runs the recorded survivors and the units the fix changed, it does not open a new unit the first round could have swept. Equivalent mutants stay listed with a reason, once.
1. **Budget.** The assignment gives the effective `test_trust.mutation_budget` and the slots already consumed by this run (including interrupted attempts). Reserve slots for any required claim mutants before the optional sweep. At the cap, stop immediately and submit PASS or FAIL from the evidence, with `info|reviews/test-trust/tests/mutants.count|not measured: budget|<what was left unmeasured>`. The submit command also adds this row if the counter is at the cap and the row is absent. The cap alone is no reason for BLOCKED. Required claims, blocking findings and validation still apply. A larger budget needs the user's `mutation_budget` approval. Rank the changed units with the priority list of [HOLLOW.md](HOLLOW.md#1-choose-targets-read-only-before-the-cost-estimate) (units reached by tests with no assertions first), take 3 to 5 single-point mutations per unit round-robin by priority until the budget is spent (in the first round, the whole-unit sweep of step 0 instead, within `per_unit`). A unit that received no mutant goes to `scope.diff.not_examined` with reason `mutation budget`, and the result's `CONFIDENCE` is at most `medium`.
2. **Worktree.** Prepare and verify it exactly as in [HOLLOW.md](HOLLOW.md#2-prepare-the-worktree): path recorded in the ledger first, uncommitted changes copied in, dependency folders linked, build folders never, one unmutated verification run whose result must match the baseline. A first-build failure is `BLOCKED` inside a run (`BLOCKED_REASON: worktree build fails: <command>; decide: stop the hollow stage or fix the build`), never a question, never linking or installing on your own.
3. **Run** each mutant against the covering tests only (non-flaky ones once the repeats have run; section 2a), sequentially, timeout 3× the covering tests' summed baseline durations. Killed, survived and the verdict follow [HOLLOW.md](HOLLOW.md#3-run-the-mutants) and [HOLLOW.md](HOLLOW.md#4-verdict): a surviving mutant makes every covering test that stayed green `hollow`, `confirmed`, one finding per test, each pointing at the same surviving diff. Save every surviving diff under `evidence/` before removing the worktree, and pass each mutant's diff to `mutant-record --diff` (A438; make it with `git -C <worktree> diff --no-ext-diff --src-prefix=a/ --dst-prefix=b/ -- <source file>`, so no diff setting of the user changes the paths, [HOLLOW.md](HOLLOW.md#3-run-the-mutants) step 4): the implementer replays exactly that diff with `git apply` in its `scratch/mutant-copy/`.
4. A mutant killed only by the compiler proves nothing; choose another mutation (it still counts against the budget).
5. Ask `gate.mjs mutant <run-dir>/reviews/test-trust/<focus>/mutants.count ...` (inside the run folder) before EVERY NEW mutant, after `agent.sh build-record <TASK-ID> mutant-known <source> <mutant id>` (a `KNOWN` answer is the control plane's own result for the same product file and no change anywhere in the task's files, and costs nothing) ([HOLLOW.md](HOLLOW.md#6-the-loop-is-bounded-and-it-ends-with-an-adequacy-line-a359) for the whole-unit rule, the plan's caps and the adequacy line) ([HOLLOW.md](HOLLOW.md#3-run-the-mutants), step 0): the budget is a cap enforced by that counter, and a `REFUSED` answer ends the mutant loop. `scope.diff.mutants_run` equals the count file. Count the mutants actually run in `scope.diff.mutants_run`. Stay within the budget: the validator refuses (INVALID, non-zero) findings whose `mutants_run` exceeds `mutation_budget`, so an overrun cannot be reported, only avoided with the counter.

### 5a. Claim mutants: does the named test observe its criterion?

Inside a run, PLAN `## Tests` names a test for each acceptance criterion (`- AC-n: <file> "<test name>"`). For **each** such criterion write one *claim mutant*: it removes the criterion's stated effect **while the operation still succeeds** (same status code, no exception), for example a cascade that deletes nothing without breaking the foreign key, a filter that returns everything, a value that is not stored. Run **only the test files the plan maps to that criterion** against it (the named test alone when the runner can select it), never the project's whole test command.

- It must fail **on an assertion**, in one of those files. A failure by an error (exception, 5xx, constraint violation, timeout) proves only that the operation broke; it is not a kill of the claim, exactly like a compiler kill.
- A claim that survives, or dies only by error, is a `hollow` finding on the criterion's changed unit (`confirmed`), and the gate fails: the test does not observe what the plan says it proves.
- Record each claim in `scope.diff.claims` (`ac`, `test`, `mutant`, `outcome`, `failure`, `killed_by`), with `files` (the files the plan maps to the criterion), `command` (the exact command, naming each of those files) and each killing test written `<file>: <test name>`; the validator refuses a file the plan does not map to the criterion and a kill by a test outside those files. **Every claim** carries `files` and `command` (or the whole-suite form below), never a claim with neither: in a proofline run `submit` refuses a review the control plane dispatched when any claim lacks them (A407; the fieldless form is read only for records written before it). Check with `validate-findings.mjs <findings.json> --plan <PLAN.md> --narrow-claims`. A test file that needs a build first (a browser test against the built site) is built once per review, not once per mutant.
- **Unresolved mapping.** When the file the plan names for a criterion does not exist or cannot be selected, run the whole test command for that claim and record `scope: "full-suite"` with a `reason` saying why; a whole-suite claim with no reason is refused, naming the criterion.
- **Time cap.** When `mutant-summary` says the minutes cap is used, start no more claim mutants: list each criterion left in `scope.diff.not_mutated` (`{"ac": "AC-n", "reason": "time cap"}`). The validator accepts that list; the gate is FAIL and shows `N of M criteria not mutated` until the user accepts the list once (the control plane adds one blocking row for it, and the user's waiver of that row records them `not mutated, accepted by the user`). The acceptance never covers a claim that survived or died by error (each stays its own confirmed finding, and `submit` refuses the list unless every id of `gate.failing` has its own blocking row whose finding text starts with that id, and no row of yours may say "not mutated"), nor SECRETS or SECURITY; a result with 0 claims is refused, and `submit` refuses the list while the control plane's clock is under the cap.
- **Mutation budget.** At the slot limit, claim valid results that `mutant-known` returns as KNOWN. List the rest in `scope.diff.not_mutated` with reason `budget`. A re-review can record zero claims when every entry says `budget` and the control plane confirms that the run has used every slot. A mixed list needs both limits and at least one claim. The same blocking row and waiver rules apply. The user can approve a budget raise and the reviewer can run again.
- Claim mutants count against `mutation_budget`; when the budget cannot cover every criterion, say so as `needs_validation` and `CONFIDENCE: low`.
- Outside a run (no PLAN), claims are optional.

## 6. Slow: informational

Slow uses the per-test durations of the baseline run and the isolated runs, and the `slow_ratio` threshold instead of the full-mode rule:

- a test's duration is the mean of its completed isolated runs (timed-out runs left out, fewer than 3 completed runs means `needs_validation`);
- the reference median is the median of the per-test durations of the **enclosing test files** (the smallest selection the runner can report per-test durations for, run once, unmutated, in place), so a small diff scope still has peers;
- below the reporter's resolution, use the resolution as the median;
- a test is slow when its mean duration is more than `slow_ratio` times that median. `observed` follows [SLOW.md](SLOW.md#criterion) (`ratio_to_median` is checked against the threshold by the validator; `share_of_total` is the share of the diff scope's total).

Without the per-test duration capability slow is unsupported and nothing is guessed. A slow finding never changes the result; it is listed with severity `info`.

## 6a. Fast and deterministic tests

In a run, [FAST.md](FAST.md) adds four kinds to the findings: `real_wait`, `clock_not_injected`, `over_budget`, `not_measured`. They are read from `agent.sh build-record <TASK-ID> scan`, not measured by test-trust itself.

## 7. Result

1. Write `findings.json` with `mode: "diff"`, `fingerprint`, `scope.diff` (base, thresholds, changed units, tests, `mutants_run`, `not_examined`, `claims`, `not_mutated`) and the findings, then compute the gate with the rule of `SKILL.md` (`node <skill-dir>/scripts/gate.mjs gate` or by hand) and write `gate: {result, failing}`. The scope `slug` is `diff`; `paths` are the changed paths.
2. Write `REPORT.md` ([REPORTING.md](REPORTING.md#reportmd)) with the gate result first, then the blocking findings, then everything else.
3. Validate, prune evidence, take the closing fingerprint, send the result message (`SKILL.md` "Result in a run").

`CONFIDENCE`: `high` when every changed unit was examined and single test, repeat and per-test duration were proven; `medium` when a unit was left out for the budget, a capability was unsupported, or the diff scope was empty; `low` when a refutation attempt was inconclusive for a finding that decides the result.

## 8. Re-runs (fix rounds)

Diff mode keeps no findings between runs: every run measures the diff scope from scratch against the same `<base>` and writes a fresh `findings.json`. A fix round therefore proves the fix by re-measuring, and a finding that no longer reproduces simply does not appear. Ids restart at `F001`.

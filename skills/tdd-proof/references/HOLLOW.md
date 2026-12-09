# Hollow-test check

Goal: prove the new test fails when the behaviour it claims to guard is absent. Run once per cycle after GREEN is observed and before GREEN is recorded.

1. **Worktree.** Create a separate worktree from HEAD at a fresh path (`mktemp -d`); record the path in the ledger before creating it. Copy the cycle's uncommitted changes in (the test file and the production change). Symlink git-ignored dependency folders (for example `node_modules`); never link or copy build output folders. All path checks use `realpath`. Never run this in the user's working directory.
2. **Break the behaviour**, choosing one:
   - `revert`: restore the production file(s) of this cycle to their pre-change content (the stub, or HEAD). Keep the test file.
   - `mutate`: keep the production file and change the behaviour minimally (flip a condition, return the neutral value, drop the added branch) when a revert would also remove code the test needs to compile.
3. **Run the same command** as RED/GREEN with a timeout (3x measured duration, at least 30 seconds).
4. **Judge.** Expected: the test fails and the output classifies as `assertion` (`scripts/classify-red.mjs`). Outcomes:
   - fails with `assertion`: not hollow. Record `hollow_check` (method, worktree, command, exit code, excerpt, `failed_for_expected_reason: true`).
   - passes: hollow. The test does not depend on the change (asserts a constant, mocks the unit itself, asserts nothing reachable, wrong test selected). Strengthen the test, restart the cycle from RED.
   - fails with another class (compile/import/crash): the check is inconclusive; use `mutate` instead of `revert`, or fix the stub, and re-run.
5. **Clean up.** Remove the worktree and prune; verify the user's tree shows no change from this check. A leftover worktree path in the ledger is removed on resume before anything else.

Never skip the check because the test "obviously" fails: the check is the evidence.

## A fix round of surviving mutants (team, A433)

When the findings of a REVIEW_TESTS round are surviving mutants (hollow tests), check the fix before it is submitted, with the reviewer's own mutants:

1. `AGENT_ROLE=implementer .agents/scripts/agent.sh build-record <TASK-ID> mutant-list` prints every mutant the reviewer recorded: `<file> <unit> <mutant-id> <killed|survived> <class> <current|changed> diff=<path> sha=<sha12>` (`diff missing` when the reviewer recorded no diff, A438). A mutant id `L<line>.<operator>` names the line and the operator (`gt-ge`, `lit-up`, `lit-down`, `re-alt2`, `bool-true`).
2. `AGENT_ROLE=implementer .agents/scripts/agent.sh build-record <TASK-ID> mutant-copy` writes a fresh copy of the content under review (your uncommitted changes included, dependency folders copied) to `.agents/runs/<TASK-ID>/scratch/mutant-copy/`. The runtime hook lets you edit and run tests there; nothing there reaches the project or a gate. Do not build your own copy under `$TMPDIR` or copy `node_modules` by hand.
3. In the copy, apply each `survived` mutant (and the `killed` ones of the unit you changed) one at a time, run the covering tests from the copy's root, restore the file. A mutant with a recorded diff is applied exactly as the reviewer made it, with plain git: `git -C .agents/runs/<TASK-ID>/scratch/mutant-copy apply ../../<the diff path after .agents/runs/<TASK-ID>/>` (undo it with `apply -R`; that exact form, with no other option, is the one git writer the runtime hook allows inside the project, A439); a `diff missing` one you rebuild from its id. Every survivor must now fail a test; repeat `mutant-copy` after you change a test.
4. Sweep the whole unit the finding names, both directions of every limit, not only the one mutant: the reviewer's next round does.

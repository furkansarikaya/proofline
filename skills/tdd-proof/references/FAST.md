# Fast, deterministic tests

The rule statement is Hard rule 10 in `SKILL.md`. This page is the detail behind it. A test that is slow or time-dependent is not finished, even when RED and GREEN are valid.

## 1. The rules, with the reason

1. **Fast, and the same time on every run.** A new test finishes in milliseconds to a few seconds, whatever its kind. A test whose time varies is waiting for something it should be told about.
2. **No real waiting.** `sleep`, a delay, a timeout used as a pause, a loop that polls until a duration has passed. The calls for each ecosystem are the `fast_tests.sleep` list of `ecosystems.json`. A wait for a real signal (a process exit, a socket) waits on that event, never on a time.
3. **Time is injected.** Code that depends on time receives a clock (a parameter, a constructor argument, an interface). The test gives it a fake clock and moves time forward by calling the fake. If the code under test reads the clock itself, change it to take one; that change is in scope when the criterion needs the test.
4. **No direct system-clock read** in the code you write or change, and **no wall-clock assertion** in a test (`elapsed < 100 ms`, a timestamp equal to "now"). The reads for each ecosystem are the `fast_tests.clock_reads` list. A test fixes the time it needs.
5. **Randomness uses a fixed seed**, written in the test. A test never depends on an unseeded generator, on the order of a hash map, or on the machine's locale or time zone unless the test sets it.
6. **External calls are faked**: network, other services, the real clock, the real file system outside a unique temporary folder. The project's own fakes come first; write a small fake inside the test when none exists. Never install a mocking library.
7. **A concurrency test waits on an event** (a latch, a channel, a promise, a barrier, a condition that the code under test signals), not on a duration.
8. **Parallelism is not a fix for a slow test.** Running tests in parallel hides the cost and adds interference. Find why the test is slow (a real wait, a real service, a heavy fixture) and remove that.

## 2. The facility of an ecosystem

`references/ecosystems.json` holds, per ecosystem, `fast_tests`:

- `fake_clock.status`: `supported` when the ecosystem has a standard or common fake-time facility, `unsupported` when it has none.
- `fake_clock.facility`: the facility, or what to do without one.
- `sleep`, `clock_reads`: the names of the real-wait calls and the direct clock reads (a scan reads these).

Use only a facility the project already has or the standard library provides (shared rule 2: nothing is installed). `unsupported`, or a library the project does not have: inject a small clock value (an object with a `now` method, or a function) and write the fake inside the test file. Do not branch on the ecosystem in your own reasoning beyond reading this data; the data is the single place for those facts.

## 3. The duration of each new test (GREEN)

GREEN records the duration of each new test (issue 265, AC-2).

- The number comes from the **GREEN run's own output**: the line the runner prints for that test (`ok 1 - name # duration_ms 0.4`, `PASSED [ 3ms]`, `--- PASS: TestX (0.00s)`, `Passed TestX [2 ms]`). Convert to whole or fractional milliseconds. Never estimate, never take a mean of guesses, never time the whole suite and divide.
- Make the runner print one result line per test where it can: the option is `test_output.per_test_hint` of `references/ecosystems.json` (`dotnet test --logger "console;verbosity=normal"` for VSTest, `dotnet test --output Detailed` for Microsoft.Testing.Platform, `-v` for Minitest, `python -m unittest -v --durations 0`, `pytest -vv --durations=0`, `go test -v`). Put that option in the command the plan lists under `## Verification commands`: the control plane reads the same lines (`test_output.result_lines`) when it runs that command itself for the A325 rerun below and for the base measurement, and a plain `dotnet test` or `pytest` prints none, so the rerun is refused with that option named. The control plane's own GREEN at IMPLEMENTED (A358) is another matter: it stands only for node:test files, because it records a test only when it can read it declared in the files the command runs; for every other runner your GREEN record is the evidence (A456.1).
- If the runner prints no per-test duration, run the single-test command once more and measure that command with the shell's own timing (`time`), and say so in `duration_source`.
- A duration below the runner's resolution (`0.00s`) is recorded as `0`.

In `tdd.json`, each cycle's `green` carries:

| field | meaning |
|---|---|
| `duration_ms` | the test's duration in milliseconds, a number of 0 or more |
| `duration_source` | `runner_output` (read from the per-test line) or `command_wall_time` (the single-test command was timed) |
| `duration_excerpt` | the runner line (or the timing line) the number was read from |

`tdd.json` is written with `schema_version: 2`, which requires the three fields. `schema_version: 1` (a recording made before the test measurement) keeps them optional; both are checked when present. The validator cannot check that the number matches the output: the control plane stores the durations in the build record, applies the budgets of `config.yaml` (`test_budgets`, a plan `## Test budgets` line wins) and runs the new tests twice on the same commit (`test_stability`); a different outcome or a duration outside the tolerance stops the handoff.

In a run, the same durations go to the recorder: `test_durations: <test name>=<ms>[; <test name>=<ms>]` on stdin of `worker-evidence ... GREEN pass`. For a plan-named opt-in test, list its separate invocation under `## Verification commands` and record a separate GREEN under that exact command with only the durations it actually produced. Plan validation warns when a known command needs a per-test reporter option. In measured runs, implementer DONE refuses missing durations outside automatic handoff recovery. Every test the plan names under `## Tests` needs a duration in some GREEN record: `handoff IMPLEMENTED` refuses the run otherwise (A325), and so does the REVIEW_TESTS gate (`no_recorded_duration`).

A GREEN record that lacks the duration of a plan-named test is re-recorded, not argued: run a plan-listed `## Verification commands` entry (or the project test command) and record GREEN again with the duration of EVERY plan-named test, read from that real output. When the review already failed on exactly that (the only open finding is `no_recorded_duration`) and nothing in the tree needs to change, `agent.sh worker-evidence <ID> GREEN rerun` (after the lead's `handoff IMPLEMENTING`) does it for you: the control plane runs the plan-listed commands itself, reads the per-test durations from their output and records them; you supply nothing (a form on stdin is refused), it counts as a fix round, it passes no gate and the reviewer judges the evidence again. It is refused when any other finding is open, when the application or test tree differs from the reviewed one, or when the plan lists no command; those rounds need a tree change as before. It is refused too when the output of the plan-listed commands shows no per-test line for a plan-named test; the refusal names the option of the project's ecosystems that prints one (A456).

## 4. What the control plane measures, and which command

In a measured run, record the project test command pinned at the start, a full entry of the plan's `## Verification commands`, or the exact test segment of a simple `&&` chain listed there. The test segment must be the first non-install step, and each preceding step must be a recognized install.

Only your latest GREEN record decides (an earlier one that you re-recorded is a note). A configured build or lint command, and any other command, is refused when you record it (`worker-evidence GREEN pass` names the rule, A392, and records nothing), and a record that still carries one blocks `handoff IMPLEMENTED`; both messages tell you to re-record GREEN with the project test command or a plan-listed command, which needs no plan amendment. The control plane runs that command twice; a different outcome or a duration outside the tolerance stops the handoff and the block stays until the content changes (a second try on the same tree does not clear it). The `test_durations` you record are compared with the time the whole command took: matching parallel commands use the measured wall time plus tolerance for each test and the measured wall time multiplied by the larger of available CPUs and the stability ratio, plus tolerance, for the sum. Parallel suite budgets cap each kind's recorded sum at measured command wall time when available. Other commands use the serial sum check. `tdd.json` of such a run must have `schema_version: 2`; `validate-tdd.mjs` refuses version 1 there.

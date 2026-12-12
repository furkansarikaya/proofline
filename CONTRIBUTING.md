# Contributing to proofline

Thank you for helping. proofline is small on purpose: scripts decide, models propose. A contribution is judged
on whether it keeps that property.

## Set up

Requirements: Git, Node.js 22.13 or newer (a runtime requirement of proofline itself, not only of the skill tests) and a POSIX `sh` for the four launchers (`agent.sh`, `dispatch.sh` and the two git hooks; no other shell file exists, A251). `agent.sh` also asks `git` where the main tree is, to choose the core it starts; the rest is Node. The hooks run in Node too: with Node missing or older, the PreToolUse hook blocks (fail closed). Nothing is installed into
the project; there is no build step.

Locally you run only the new and changed test files (`node --test <files>`, twice), the Core invariants suite and the static checks listed below; the full test run is GitHub CI's job and a pull request is merged when CI is green (A356). `node tests/affected.mjs` exists for CI and the owner; it takes about an hour and is never run locally by an agent or a contributor.

```sh
git clone https://github.com/furkansarikaya/proofline
cd proofline
node --test <your new and changed test files>  # run each twice; `node tests/ci/test-durations.mjs --twice -- <files>` does exactly that
node --test tests/skills/                    # skill validators and fixtures' known answers (1078 tests when last counted)
node tests/fixtures/check-fixtures.mjs        # builds every fixtures/*/setup.mjs and runs its selfcheck.mjs (42 passed, 1 skipped without vitest)
node --test tests/benchmark/benchmark.test.mjs            # benchmark report known-answer test (seconds)
node --test "tests/core/*.test.mjs"            # the Node tests of the control plane core (slow: CI runs them as parallel legs, see the node-tests job)
node --test "tests/invariants-node/*.test.mjs" # the Core invariant suite (see Core invariants)
node tests/ci/no-shell-logic.mjs              # the strict no-shell-logic check (A251): shell files are the four launchers, byte-equal to tests/ci/launcher-templates.txt; hook strings equal their templates; one-line CI steps; no sh or awk started from Node outside core/proc.mjs
node tests/ci/shell-census.mjs REF [REF...]    # shell and awk counts of a git ref (the before/after table of the migration, A251)
node adapters/generate.mjs --check            # generated agent files match roles/
node docs/reference/generate-skills.mjs --check # docs/reference/skills.md matches the skills
node tests/shared/check-shared.mjs            # shared skill sections have not drifted
node tests/shared/check-static.mjs            # shortcut labels in code comments, README size bound, third-party names
node tests/ci/sync-design-library.mjs --check # design library copies are byte-identical to their pins (network; DESIGN_LIBRARY_MIRROR=<dir> uses a local mirror)
node --test tests/skills/frontmatter.test.mjs # front matter, YAML/TOML and Markdown links (also run alone by CI)
```

CI runs the strict no-shell-logic check (there is no shellcheck any more: only the four launchers are shell, and the check pins their text). The check is a tripwire against honest mistakes with named gaps (header of `tests/ci/no-shell-logic.mjs`: a one-line `bash -c '...'` step, a program name built at run time, a script without shebang and extension); a change of a launcher or of `tests/ci/launcher-templates.txt` needs a `Launcher-change:` line in the pull request description (read live when the job runs: edit the body, then re-run the job; the line is a reason on record, not an approval) and the owner's review (CODEOWNERS names one owner, so on the owner's own pull request that is a self-review; branch protection with Code Owner review is a setting the repository cannot prove). A pull request that changes only plain
documentation (the root README, CHANGELOG, CONTRIBUTING, SECURITY; `.md`, `.png` and `.svg` files under `docs/` except `docs/reference/`) skips the
test jobs but still runs the strict no-shell-logic check, the sync checks and the core-invariant tests (`node --test "tests/invariants-node/*.test.mjs"`, see Core invariants); Markdown under `skills/`, `roles/`, `control-plane/`
and `adapters/` counts as code. Pushes to `main` and pull requests run the same Linux jobs, the fixtures and the skill tests included (A246: there is no fast mode any more); macOS and Windows run nightly and on manual runs (A164). proofline is supported on macOS and Linux. Windows is tested on `windows-latest` by the nightly and manual runs, and never on a pull request except the `hook-windows` leg (`hook-windows` took about 2 to 3 minutes (119 to 161 s in five runs) and has a 60-minute timeout; the longest `windows-core` leg took about 26 to 36 minutes (1545 s and 2175 s in two runs) of Windows runner time, the reason those legs are not run on every pull request): `hook-windows` (hook tests) runs on pull requests that touch path, hook or guard code, selected by the path list of `tests/ci/windows-hook-paths.mjs` through `tests/ci/ci-steps.mjs classify` (A295), and there a red leg fails the pull request. The `windows-core` legs (the core's Node tests in four shards and the Node invariants) stay nightly and manual; in those runs a red leg fails the run (A250, A272). Run them before a Windows-sensitive change merges with `gh workflow run ci.yml --ref <branch>`; the `tests` input (`-f tests='tests/core/x.test.mjs tests/invariants-node'`) runs only those files, an empty one runs every leg in full, and every leg prints a `PROBE-RESULT` line (A260). What is not verified on Windows (Codex workers, `.cmd` shims, `taskkill /T`, WSL, Git Bash, real services) is listed in `docs/concepts/workflow.md` (Not tried).
A pull request that changes hooks, skills, roles or the control plane also runs the real-session smoke test (A195) and pastes its table:
`node tests/real-session/smoke.mjs` drives a real Claude Code session with a cheap model (`SMOKE_MODEL`, default `haiku`) through `/proofline run`, `deliver` and a two-task
`batch` in a throwaway repository and prints a PASS/FAIL table (a few minutes of model time; it calls a model, so it is not part of CI; it exits 1 on any FAIL, 127 when `claude` is not installed, and a SKIP row does not count as PASS). The header of the script lists the `SMOKE_*` switches (`SMOKE_ONLY=codex`, `a200`, `a202`, `a196` run one part). Do not merge on a table
that is not all PASS. The smoke is a spot check of a few paths with a cheap model, not an end-to-end evaluation. A row that fails now and then is a defect to fix at its cause, not a reason to re-run until it passes (A291: the batch rows failed in 4 of about 8 smoke runs). The table counts for the LAST commit that will be merged: if a commit that changes product code (hooks, skills, roles, control plane, adapters) arrives after the smoke, re-run the affected smoke steps and write the result in the pull request description. A change to the Codex sandbox profile also runs `node tests/real-session/codex-sandbox.mjs` (no model; needs the Codex CLI) and `SMOKE_ONLY=codex node tests/real-session/smoke.mjs`.
End-to-end team runs are described in
[tests/e2e/README.md](tests/e2e/README.md); they use real agents and are not required for a pull request.
The benchmark report (`node tests/benchmark/benchmark.mjs`, see [tests/benchmark/README.md](tests/benchmark/README.md))
scores recorded fixture and e2e results per skill; pull requests run only its own test.

## Rules

- **GitHub's closing words are never used for an issue that must stay open.** In a pull request description or a commit message, `close`, `fix`, `resolve` and their derivatives (closes, closed, fixes, fixed, resolves, resolved) next to an issue reference close that issue when the pull request merges, also in a negative sentence (a sentence that denies closing it still closes it). Use `Part of #N` or no reference.
- **Every behaviour change is a decision.** Add an entry to [docs/decisions.md](docs/decisions.md) (next free
  `A<n>`): what changed, why, and the alternatives rejected.
- **Markdown under `skills/**`, `roles/**`, `control-plane/**` and `adapters/**` is reviewed like code.** It is
  what the agents execute. Regenerate derived files (`node adapters/generate.mjs`,
  `node docs/reference/generate-skills.mjs`) and commit them.
- **Every new user-visible command, option or rule updates the documentation before merge** (A153): `proofline help` (`control-plane/agents/scripts/core/cliusage.mjs`), the entry skill (`skills/proofline/SKILL.md`: argument-hint and routing), the lead Commands table (`skills/proofline-lead/SKILL.md`), the README (command list, and a short explanation of a new rule) and the relevant `docs/concepts` page. The README says what proofline is and how to use it; detail goes to `docs/concepts` (`tests/shared/check-static.mjs` bounds the README size). `tests/core/cli-help.test.mjs` compares `proofline help` with the entry skill, the lead table and the README command list.
- **EXPECTED files are never loosened to fit a result.** If an expectation contradicts the design, say so in the
  pull request and let the maintainer decide; fix the product, not the answer key.
- **Read `.out-of-scope/README.md` before proposing or implementing a feature.** A request that matches a Rejected entry is not implemented and the user is told which entry it matches; a Deferred entry is not built as a side effect of other work. Changing an entry needs a user decision recorded in [docs/decisions.md](docs/decisions.md).
- **No file sharing between skills.** A skill is installable alone; shared rules are copied into each skill
  and checked by `tests/shared/check-shared.mjs`.
- **No organisation-specific names, rules or paths** anywhere in the repository, and no third-party project
  names (see D33). The single exception is a notice file that a licence requires
  (`skills/ui-design/library/THIRD_PARTY_NOTICES.md`) and the byte-identical data copies it lists, which carry the
  sources' own strings. `tests/shared/check-static.mjs` reads the names from the notices file and fails when one
  (in any case or hyphenation) appears in any other file; it skips exactly the files listed there. Everywhere else refer to "source 1" and "source 2".
- **Everything in the repository is English**, including comments, fixtures and test names; the only
  exception is the Turkish translation of the user guides under `docs/guides/tr/`. Each translation has, after its title, a header line `<!-- translated-from: <English file>; blob: <git blob id of that file> -->` (within 6 lines after the title, outside a code fence; no commit id, because a branch commit does not survive a squash merge) and a Turkish sentence naming the English page it follows (the English page is authoritative). Translation file names are limited to `[A-Za-z0-9._-]+.md`. `tests/ci/translation-stale.mjs` compares the blob id with the English file: a stale translation only warns in CI (it never fails a pull request), a missing or malformed header is an error. After you update a translation, put the new blob id (`git hash-object <English file>`) in its header.
- The repository's own `.gitignore` ignores `.claude/` entirely (local agent state, progress notes, evaluations,
  worktrees). `proofline init` never adds `.claude/` to the `.gitignore` of an installed project; a CLI test checks it.
- Enforcement lives in the control plane (Node code, started through the launcher `agent.sh`) and the git hooks; runtime hooks only block earlier. A new rule starts in the
  control plane, with a test that really attempts the forbidden action (`tests/enforcement/`, `tests/invariants-node/`).
- **Merge only with `bin/proofline merge <PR>`** (A136). It merges only when every check of the pull request is green on its current head; `gh pr merge`, `--admin`, `--auto`, the merge endpoints of `gh api` and a `git push` to `main` are denied by the runtime hook for the lead's session. GitHub branch protection with required checks stays on as the backstop.
- **A change to a guarded file carries a reason line in the pull request description** (`tests/ci/change-reason.mjs`, at least 12 characters, read live when the job runs): `Invariant-test-change:` for anything under `tests/invariants-node/`, `Launcher-change:` for the four launchers and `tests/ci/launcher-templates.txt`, `Context-budget-change:` for `tests/context/budget.tsv`. The line is a reason on record, not an approval; the review decides.
- **Review and security agents never push, create branches or tags, or commit** (A293; see Development process). The lead alone pushes.

## Core invariants

These six rules are the boundary of every patch. No speed-up, convenience or refactoring may loosen them. A patch that seems to need an
exception does not make it: it stops and asks the maintainer.

1. A run is never CODE_DONE until every required gate has passed for the current content, or the user has explicitly waived it.
2. SECRETS and SECURITY are never waived, and they run on every round that changes product code, dependencies or configuration.
3. Approvals and waivers are recorded only from the user's message. No agent can produce an approval, a waiver, or a rationale that overrides a finding.
4. Evidence is reproduced independently. An agent's claim is not evidence.
5. The agent that wrote a change never reviews it.
6. In doubt, the safe side wins: the gate runs, the question is asked, the finding stays blocking.

Each rule has at least one test in [tests/invariants-node/](tests/invariants-node/) (Node, since A239; the shell suite `tests/invariants/invariants-test.sh` is gone) that really attempts the forbidden action against the real
control plane (through the launcher `agent.sh`). CI runs the suite on every pull request, documentation-only ones included. A rule that cannot yet be tested mechanically is
named in the header of the matching `tests/invariants-node/` test file (its "Not yet mechanical" notes, copied from the former shell header) instead of being faked.
A patch that changes anything under `tests/invariants-node/` must say why in the pull request description, on a line that starts with
`Invariant-test-change:`, and the review approves that change separately from the rest of the patch. `node tests/ci/change-reason.mjs invariants`
fails the pull request otherwise. Locally: `node --test "tests/invariants-node/*.test.mjs"`, and `PR_BODY="..." node tests/ci/change-reason.mjs invariants < changed-paths.txt`.

The text proofline loads into every session (the AGENTS.md and CLAUDE.md blocks, the SessionStart text, the entry skill, each role's agent
file and first skill) has a size budget (A202): `node control-plane/agents/scripts/proofline-core.mjs cli context-size repo .` measures it, `tests/context/budget.tsv` holds the limits and
`tests/core/contextsize.test.mjs` fails a patch that grows an item above its limit. A patch that changes the budget file says why on a line
that starts with `Context-budget-change:` (`node tests/ci/change-reason.mjs context-budget`). A rule that leaves the AGENTS.md block gets a row in
`tests/context/rule-map.tsv` with its new place.

## New runtime support

Follow [writing an adapter](docs/guides/writing-an-adapter.md) and [adapters/README.md](adapters/README.md).
Support that you did not run end to end is labelled **not tested** in `tests/e2e/README.md`; do not
claim more than the tests show.

## Development process

How work is split between agents in this repository.

- The lead plans, dispatches, merges results and decides. The lead does not write code, docs or tests.
- Every change goes to a separate implementer sub-agent. A separate test sub-agent writes self-tests, skill
  tests and fixtures. A separate review sub-agent checks the diff against `docs/decisions.md` and the task.
  The author never reviews its own work; the reviewer never fixes.
- Review and security agents never push, never create branches or tags and do not commit: they only read and report, and the lead alone pushes. The roles' hooks refuse it (`adapters/claude/hooks/guards/readonly-git.mjs`, the git `pre-push`; A293). It is a tripwire that blocks the common spellings (the matrix `tests/hook/readonly-git-cases.mjs` has 663 rows, 481 deny and 182 allow), not a boundary: the boundary is branch protection, see [enforcement layers](docs/concepts/enforcement-layers.md). The reason for the rule: a review agent once pushed from the wrong directory and created a `Main` branch on origin (A293).
- An e2e evaluator is always a different agent from the one that ran the scenario and from the one that
  wrote the fix.
- Models: lead Opus; implementer, test and review Sonnet; Opus advises on hard design decisions.
  Sub-agents return a compact result only: findings and file paths.
- Agents work in their own worktrees, never in the main checkout.
- For test work the lead follows the `tdd-proof` and `test-trust` skills of this plugin, and the rules of the Test policy below apply to this repository's own tests (A277, issue 266).
- Leads and sub-agents never read `docs/decisions.md` end to end (it is about 1.5 MB): `grep -n "^- \*\*A<n>\." docs/decisions.md` (or a keyword) for the relevant entries and read only those.
- A review FAIL returns its findings to the same implementer, at most 2 rounds. Then that job stops, is
  reported, and other jobs continue.
- One branch and one pull request per job. Merge when CI is green; no direct push to `main`. Green is checked by
  script, not only asked for (A136): the merge path is `bin/proofline merge <PR>` (see Rules), which merges only when every check of the
  pull request is SUCCESS on its current head. The runtime hook denies `gh pr merge` (always `--admin` and `--auto`), merge
  endpoints of `gh api`, and `git merge` on or `git push` to `main`, for the common spellings (A136 lists what it cannot
  see). GitHub branch protection with required status checks is the fail-closed backstop and stays on. The hook must be
  wired in the lead's session (the plugin hook does it).
- Progress is kept in `.claude/progress.md`, so an interrupted session resumes from it.
- Codex integration checks never run full scenarios and never run in parallel. A Codex lead uses the base model
  (`gpt-6-sol`, A135); the cheapest model applies to workers only. They use the lowest reasoning effort (A100),
  a hard call cap, and stop on the first quota error.

## Working agreement

How the lead works with sub-agents. Later releases cite this section.

- The lead plans, hands work to sub-agents and merges their results. Code is written by implementers, and the
  agent that wrote a change never reviews it.
- Review: a FAIL goes back to the same implementer for at most 2 rounds. The 3rd round is done by a new
  implementer. After that, only findings that break default usage stop a merge. A re-review looks only at the
  lines changed since the last review.
- Agent hygiene: close a finished sub-agent at once; run at most 3 sub-agents at the same time; start no new
  agents while waiting for CI; close only processes you started yourself.
- Commits use the identity `furkansarikaya@users.noreply.github.com`.
- A cheap model does mechanical work; a strong model does design and review.
- A sub-agent reply is at most 15 lines.
- Test work (writing, changing or reviewing a test) is planned and reviewed with `tdd-proof` and `test-trust`; the speed and determinism rules of the Test policy are part of the acceptance criteria, not a later clean-up.

## Test policy

- Agents run locally only the new and changed test files of their change, directly with `node --test`, twice (results and durations must agree), plus the Core invariants suite (`node --test "tests/invariants-node/*.test.mjs"`) and the static checks. They never run `node tests/affected.mjs` or the full suite (about an hour; A356). The full test run is CI's job, and a pull request is merged when CI is green. A failed CI job is fixed at its cause, never re-run hoping it passes: first classify the cause (code, a flaky test, the infrastructure); a flaky test stops the work until it is analysed and fixed; only a proven infrastructure cause (the log shows it, for example a runner calibration outside its limit) allows one single re-run, with its reason written in a pull request comment and in the completion report given to the maintainer at the end (the pull request description is already written when CI runs) (A406).
- The Core invariants suite, the Node tests and the static checks are never skipped. There is no CI fast mode any more (A246): a pull request runs what a push runs, the legacy shell self-test shards that made it necessary are gone.
- A new test is a Node test (`node --test`). Its helpers are in `tests/lib/harness.mjs` (A236, issue #176): the hardened environment of every child (no real HOME, gh, git configuration or network, fixed identity), `A`/`AS` (a call of `agent.sh`), `expectFail`/`expectMsg`/`refused`, `newRepo` (the control plane installed in a throwaway repository, built once per content hash and copied), `scaffold`/`project`/`toCodeDone` and the gate and evidence verbs (`rec`, `gpass`, `gfail`, `passAll`, `worker`, `solo`, `approveAsUser`); do not write a second helper. The project is a real install (A244): agent.sh as shipped (a launcher since A245: it only finds the project's core and starts it; there is no shell body) with the Node core beside it, so every command runs in the core. A project built from a few lines of sh text over the fixture verbs (`scaffold orchestrated no COMPLEX; worker RED fail ...`) is `project(recipe)` of `tests/core/legacy-lib.mjs` (`tests/lib/recipe.mjs` over `tests/lib/verbs.mjs`). No shell suite is left.
- The Node hook has a process-count budget per event (`tests/bench/hook-budgets.tsv`); raise one only with a decision that says why. The dispatcher and the execution decision have a process budget too (`tests/bench/dispatch-budgets.tsv`, A226), checked by `tests/bench/dispatch-budgets.test.mjs`. The helper commands (`build-record`, `friction report`, `calibrate`, `lessons`, `rules`) have one too (`tests/bench/helper-budgets.tsv`, A229), checked by `tests/bench/helper-budgets.test.mjs`. `next` and `digest` have one too (`tests/bench/next-digest-budgets.tsv`, A243), checked by `tests/core/perf.test.mjs`. The commands of the Node core are tested by absolute golden recordings (`tests/fixtures/port-t3`, `tests/core/golden`), not by comparison with a shell engine (A210).
- Tests run quiet: they print failures and one summary line.
- Fast and deterministic tests (A273, A277): the rules of the plugin's `tdd-proof` and `test-trust` skills apply to proofline's own tests. A test never waits for real time (no `setTimeout`, sleep or waiting loop; time-dependent code takes an injectable clock and the test steps a fake one by hand); code and tests do not read `Date.now()`, `new Date()` or an uptime directly and assert no wall-clock time; randomness is seeded; each test uses its own `tmp()` folder, which is cleaned; no network and no state shared with another test, so the order and the parallelism do not matter. Where a real process is the point (signals, process groups), the test waits for an event (a ready line, an exit event, a byte on a socket), never for a duration, and reaps the children it started (a container without an init never reaps an orphan; do not poll `ps` or `kill(pid, 0)`). Durations are measured: a new or changed test is run twice and must agree in result and duration. A flaky test is fixed or deleted, never retried automatically and never skipped as flaky. A slow test is fixed at its cause; splitting a file or adding a CI shard or parallelism is not a fix for it.
- Tools: `node control-plane/agents/scripts/proofline-core.mjs cli test-scan <path>...` (the scan of A276) lists real waits and direct clock reads in a path; an entry that must stay is listed in an allowlist file (`<path glob><TAB><pattern><TAB><reason>`, a written reason per entry). `node tests/ci/test-durations.mjs [--twice] [--top N] [--json] [--out FILE] -- <node --test arguments>` runs files or globs and prints the slowest tests, the total per file (suite) and the grand total, and with `--twice` the tests whose outcome or duration differs between two runs (same tolerance as the control plane's double run, `--ratio` and `--floor` change it). `tests/ci/baseline-266.md` is the measured starting point (A277).
- CI and the test rules (A277, issue 266 package P3a). (1) The scan gate: the `static` job runs `node control-plane/agents/scripts/proofline-core.mjs cli test-scan --kind wait --allowlist tests/ci/test-scan-allowlist.tsv tests` and fails on a wait that is not listed or on an allowlist entry that matches nothing; there is ONE allowlist file, `tests/ci/test-scan-allowlist.tsv` (path glob, pattern, written reason; sorted). (2) No retry: CI never re-runs a failed test (no retry action, no `--retries` or rerun option, no `continue-on-error: true` on a test step); `tests/ci/no-retry.test.mjs` fails on any of them in `.github/workflows/`. (3) Durations: every Linux test step runs through `node tests/ci/test-durations-ci.mjs <leg> -- <node --test arguments>`, which runs exactly that `node --test` (the log is the usual spec output; the exit status is node's), writes `test-durations-<leg>.json` (every test and file with Node's milliseconds, the slowest tests, the exceeded budgets) and adds a table (10 slowest tests, per-file totals, grand total, `OVER BUDGET:` lines) to the job summary; the JSON files are uploaded as the artifact `test-durations-<job>` (14 days). (4) Budgets live in `tests/ci/test-budgets.json` (test and suite milliseconds per kind and per test directory, scaled by `timeouts_scale` like `timeouts.scale`; the A275 numbers are the fallback) and are ENFORCED (P3b, below). (5) A manual run (`workflow_dispatch`) has the boolean input `twice`: when true every Linux leg runs twice and the summary says `UNSTABLE TESTS: <n>`.
- Time budgets are enforced (A277, issue 266 package P3b). `"enforce": true` in `tests/ci/test-budgets.json`: when `node --test` of a leg passes, a test over its per-test budget or a file over its per-suite budget makes the step exit 1 and prints `OVER BUDGET: <file> :: <test> took X ms over Y` (a failing test keeps node's exit status; the wrapper never retries). The verdict is made from the reporter events the wrapper reads over a PIPE from `node --test` in memory, never from a file a test could replace; an empty stream, or a requested test file without an event, fails closed (exit 1); a missing, invalid, duplicate-key or out-of-range budgets file exits 2 and runs nothing (`enforce` must be a boolean, a budget a whole number up to 3600000 ms, `timeouts_scale` a number from 0.5 to 10). The numbers are measured, not guessed: `node tests/ci/derive-budgets.mjs <dir>... > tests/ci/test-budgets.json` over all the `gh run download <run id> -D <dir> -p 'test-durations-*'` folders you have (runs of main and of pull requests, the manual `twice` run) writes a `files` row per test file = the maximum over all samples (both Node versions, all legs) x 3 for a test, x 2.5 for a suite of 20 s or more and x 3 for a smaller suite, rounded up, never below 2000 ms per test and 10000 ms per suite; every budget is scaled by `timeouts_scale` (CI uses 1) and by the RUNNER-SPEED factor `clamp(max(before, after) / calibration.nominal_ms, 1, 5)` of a fixed reference workload the wrapper times in its own process before node starts and again after node exits (A354: the slower of the two counts, so a stall during the run is seen) (a degraded runner does not fail an unrelated pull request; a faster one is never stricter than the table; above 5 times the nominal a violation reports `runner too slow to judge budgets` and, on a pull request or push, the verdict is INCONCLUSIVE (A360, issue 338 C11): the line `BUDGET INCONCLUSIVE: runner too slow to judge (calibration N x nominal, cap 5): <n> over-budget test(s) not judged; the nightly run judges again` (also as a `::warning` annotation), `budget_verdict: "inconclusive"` in the JSON and the summary, exit status node's own; a failing test, an empty or unreadable stream and an unreadable calibration still fail, and the nightly and manual runs set `BUDGET_STRICT=1` and judge as before, so a regression that shows only on a degraded runner is judged by the nightly, not at merge); the job summary prints the factor and the effective budgets of the slowest files, and `derive-budgets.mjs` writes the nominal as the median of the `calibration_ms` of the reports. STALL SAMPLES (A471, issue 511): a runner can stall for seconds in the middle of a leg while both calibrations read normal. The wrapper runs the leg's files one at a time (`--test-concurrency=1`, set by the wrapper and refused in the arguments; the `concurrency` option of a test or `describe` inside a file works as before; a file's `suite_ms` is the sum of its tests' times, not wall time, so it can only get faster), so node reports each file's events as they happen, and the reporter writes a start line when a file starts. node is started and its pipe read by a worker thread of the wrapper, out of reach of the tests, which marks every line with the number of samples started and completed. Meanwhile the wrapper takes a sample every 2 s in its own thread: it times the wait before the sample (a freeze of the host makes it wake late) and a short pure computation (24 sha256 rounds over 1 MiB, no file and no process), and reads the busy share of the processors over each of the two (`os.cpus()`: user + nice + sys + irq time over wall time x processors; idle, iowait and steal are not busy). A part is a STALL when it is 4 times its baseline or more (the computation against the larger of three paused samples timed before node starts and the run's median sample; the wait against 2 s) AND the busy share over it is below 0.5. The tests' own load cannot produce one: their disk, memory and process waiting does not slow a computation while a processor is free, and their processor load slows it only when every processor is taken, which reads as busy. A test or file over budget is excused only by a stall sample that started after its file's start line and completed before the test's own line (for the file total, before its last line), and only when every over-budget sample of it has one; a file shorter than one sample gets no excuse. On a pull request or push it is reported as `BUDGET INCONCLUSIVE: runner stall measured (a sample took N x its baseline, stall from 4): <file> :: <test> took X ms over Y; the nightly run judges again` (also as a `::warning`; `budget_verdict: "inconclusive"` and `unjudged_over_budget` in the JSON when nothing else is over); with `BUDGET_STRICT=1` its budget is scaled by the local factor clamp(max(runner raw, before raw x stall), 1, 5) (`BUDGET STALL: ... within|over the stall-scaled budget`), and over that budget it fails, as `runner too slow to judge budgets` when the local factor is above 5. A sampler that fails or returns nothing, processor times that cannot be read, and a test of a file without a start line excuse nothing; a pipe reader that shows no sign of life for 60 s ends the step with exit 1. Not seen (the test stays OVER BUDGET): a disk stall of the runner, a stall shorter than the gap between samples, one that shows as busy processors (`docs/limits.md` A471.1). The JSON's `stall` object holds every sample of each run with its ratio and busy share (the summary prints the worst), and every test and file sample taken in a stall window (`stall.samples`); `derive-budgets.mjs` leaves those out of a row's maximum, and `tests/ci/stalled-samples.json` (`--stalled FILE`) names the stalled samples of reports older than A471 by run id, leg, file (optionally one test), ms, reason and decision: validated (an unknown key, a duplicate, or an entry whose run is among the samples but that matches none of them fails with 2), an entry of a run that is not among the samples does not apply. Add an entry only for a stall you can show in the artifacts (the same tests at their usual time in the runs before and after), never for a slow test. WHEN A BUDGET FAILS: fix the slow test at its cause (a budget is not raised to make a job green). Raising a number or regenerating after a deliberate change of the suite needs the reason in the pull request description; never mark the test skipped or flaky. A row measured only locally is a starting point: CI is often twice as slow for a process-heavy file (2 cores, other files of the leg running), so re-derive the row of a NEW or changed file from CI artifacts (`gh run download <id> -R <repo> -p 'test-durations-*'`, then `derive-budgets.mjs`) before it sits on a knife edge, and say which runs were used. What the budget gate is and is not: it is a regression guard against accidental slowdowns, measured from the events the runner reports, not a sandbox against malicious test code. It does not defend against a test that deliberately forges the runner's output stream (frame injection through its own stdout, PoC `swallow.test.mjs`), resets `process.exitCode` (`failhide2.test.mjs`) or hides time outside any test (a module-level top-level `await`); these are accepted limits. The control for that is the visible diff under CODEOWNERS (`/tests/`, `/tests/ci/`, `/.github/`) and code review, not the gate. The in-memory stream, the fail-closed checks and the strict budgets file stay as described. A CPU burner left by an earlier test step of the same job can raise the calibration factor of a later wrapper step (bounded by x5). The after-run calibration (A354) runs in the same process once node and its children have exited, so a process a test of the same leg leaves running (for example a detached busy loop) can raise the factor too (bounded by x5; the gate is a regression guard, not a sandbox).
- Direct clock reads are gated (A296, issue 266 package 3c). `node tests/ci/clock-read-gate.mjs [--base REF]` runs in the `static` job: a clock read (`Date.now`, `new Date()` with no argument, `performance.now`, `process.hrtime`, plus `hrtime.bigint`, bracket access and an aliased or destructured clock) on a line that a pull request adds or changes in a test fails, naming the line; the reads that exist today are a ratchet in `tests/ci/clock-read-baseline.tsv` that only shrinks (a count above its baseline fails, a count below fails with "lower the baseline", a file not listed that has a read fails; `--update` is local, after you removed a read). The fix is an injected or fake clock; to assert an elapsed bound on an async test, use the `node:test` `timeout` option (it cannot interrupt a synchronous test body). Known gaps are listed in the header of the script (an alias built at run time, `Reflect.apply`, a clock read in a helper outside `tests/`); a reviewer still looks. Do not allowlist by directory and do not regenerate the baseline in CI (both rejected in A296).
- The speed rules are also checked on the code under review, not only on this repository's tests: the control plane runs new and changed tests twice at the IMPLEMENTED handoff and stops on a result or duration that differs (`test_stability`, `test_budgets` in `control-plane/agents/config.yaml`, A275), and the REVIEW_TESTS gate fails a real wait, a direct clock read, an over-budget or an unmeasured test unless the plan carries a `## Test exceptions` line that the user approved (A276, A284, A285).
- Disk (A253): a test makes its folders with `tmp()` of `tests/lib/harness.mjs` or a `proofline-*` name, and they go at exit and on SIGINT/SIGTERM; the template cache (`$TMPDIR/proofline-harness-<uid>`) prunes itself (idle for 6 hours, over 2 GB, killed builds). After killed runs: `node tests/lib/clean-temp.mjs --dry-run`, then without `--dry-run` (folders older than 2 hours, `--hours N`).
- A new validator gets one valid example and one or two invalid examples.
- No test calls a model and there is no end-to-end test in CI.
- Windows (A457): a test that overwrites a file git created (a worktree's `.git` file is hidden on Windows and cannot be opened for writing in place) removes it first, and a test helper's cache never points into a per-test folder that a cleanup removes. The Windows core legs run only at night and on manual runs, so a pull request that adds a test file under `tests/core` touching git worktrees, links, file attributes or fake executables is verified on the Windows leg before merge by a manual run limited to its files (`gh workflow run ci.yml --ref <branch> -f tests='<files>'`).
- A test never reaches a real gh or glab (A401): it puts its fake on the child's PATH (a Node script behind a `#!/bin/sh` launcher, a `fakeExe` on Windows) or passes the in-process tool door, and it passes on a machine without them.
- The number of tests is not a goal.

## Commits and pull requests

- [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): subject`, with the decision
  number in the subject or body, for example `fix(hooks): deny agent.sh approve to every model (A41)`.
- Optional trailers (`Constraint`, `Rejected`, `Confidence`, `Scope-risk`, `Not-tested`) record the reasoning
  when it is not obvious from the diff.
- One concern per pull request, on its own branch.

Pull request checklist:

- [ ] CI is green (the full test run, skill tests and fixtures are CI's job; locally only the new and changed test files twice, the invariants suite and the static checks)
- [ ] generated files are in sync (`--check` commands above)
- [ ] a decision entry in `docs/decisions.md` for every behaviour change
- [ ] a test that fails without the change
- [ ] the smoke table ran on the last commit that will be merged; a later commit that changes product code had the affected smoke steps re-run, and the result is in the description
- [ ] help, entry skill, lead Commands table, README and `docs/concepts` updated for every new user-visible command, option or rule
- [ ] documentation updated, in English; any test count, CI time or end-to-end result you quote is current, and an end-to-end result carries its date and `main` commit
- [ ] `tests/e2e/README.md` holds every end-to-end result, and the README "Status" section claims no more than those tests show
- [ ] no core invariant loosened; a change under `tests/invariants-node/` carries an `Invariant-test-change:` line in the description and was approved separately in review
- [ ] a new or changed test reads no clock directly, waits for no real time and was run twice with the same result and duration (`node tests/ci/test-durations.mjs --twice -- <node --test arguments>`)
- [ ] a change to a launcher, the context budget or an invariant test carries its reason line (`Launcher-change:`, `Context-budget-change:`, `Invariant-test-change:`)
- [ ] no EXPECTED file loosened; no organisation-specific or third-party project name added

## Versions

Every fix round that reaches users raises the patch version (0.0.3 to 0.0.4, and so on) in the same pull request; 0.x.0 is for new features or behaviour changes, and 1.0.0 is not planned yet. A release pull request runs `node tests/ci/bump-version.mjs <new-version>` (A168), never a global search-and-replace: that rewrote history comments in 0.0.25. `node tests/ci/bump-version.mjs --check` fails when a site disagrees with `.claude-plugin/plugin.json`. The script:

- changes the version everywhere it appears, and nothing else: `control-plane/agents/scripts/core/proflinecli.mjs` (`PROOFLINE_VERSION`), `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `control-plane/agents/config.yaml`, `playground/package.json`, every `skills/*/SKILL.md` (`metadata.version`), the `SKILL_VERSION` constants in `skills/exploit-proof/scripts/diff-manifests.mjs` and `skills/proof-review/scripts/check-config.mjs`, the README status lines, the heading in `adapters/README.md`, `docs/reference/skills.md` (regenerate: `node docs/reference/generate-skills.mjs`), the version example in `skills/proof-review/references/REPORTING.md`, the fixtures `fixtures/concurrency-proof/selfcheck.mjs` and `fixtures/insights/setup.mjs`, and the pinned versions in `tests/skills` (concurrency-proof, proof-review, data-design, proofline-lead). It never touches comments, prose or code that say when something was introduced;
- moves the `Unreleased` entries of `CHANGELOG.md` under a new `## <version> — <date>` heading.

The release tag is this repository's own step (A427; `proofline merge` never reads or changes a version or a tag of any project). After each pull request that changes the version is merged (`bin/proofline merge <PR>`), run in this checkout:

```bash
node tests/ci/release-tag.mjs            # add --base <branch> when the base is not main
```

It reads the tip of the base branch on origin, finds each first-parent commit that changed the `.claude-plugin/plugin.json` version since the last release whose tag `v<version>` is on origin at its commit, and tags each one (oldest first, a lightweight tag) and pushes it without force. It is safe to run again: a tag already on origin at that commit is left alone. A tag at another commit is refused and never moved; after 20 version changes without a tagged one it tags nothing and says so; a failed tag or push prints the commands that finish the job. Exit 0 means every release is tagged.

Check with `git grep -n "<old version>"`: only history (`CHANGELOG.md`, `docs/decisions.md`, `docs/skills/`, dated results in `tests/e2e/README.md`) may still name it.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

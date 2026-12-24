# Workflow

This page describes the lifecycle of one task from request to cleanup, the classes, the freeze, delivery, night mode, the Windows limits and the knowledge step, for users who run proofline and contributors who change the lifecycle. It is one deterministic lifecycle per task. The lead (your main session) classifies, freezes, dispatches bounded
roles and closes the run. The Node control plane enforces every transition (`agent.sh` is a thin launcher that starts it, A245); `agent.sh next <ID>` prints the next step at any point. `agent.sh advance <ID>` (A258, lead only) is `next` that also runs the steps `next` names alone and that need no decision (`branch`, `baseline`, `freeze` with `freshness`, `handoff IMPLEMENTING`, `handoff IMPLEMENTED` with `tier` and `pipeline`), each as the typed command with its own checks; it stops at the first other step, the first failure, or after 8 steps, and runs no approval, waiver, dispatch, classification, CODE_DONE or DONE.

```text
TASK -> CLASSIFY -> BRANCH -> BASELINE -> DISCOVER -> EVIDENCE -> [ARCHITECT/DATA/UI] -> PLAN -> [QA PLAN]
     -> [plan approval] -> FREEZE -> IMPLEMENT -> IMPLEMENTED -> gates of class + tier -> CODE_DONE
     -> [knowledge] -> REPORT -> DONE -> [commit/push approval] -> CLEANUP
```

## Classes

The highest class any indicator reaches wins; when unsure, take the higher.

| Class | Typical indicators |
|---|---|
| TRIVIAL | at most 2 scope paths, text or configuration only (no executable code or tests in scope), no behaviour change, no design choice |
| STANDARD | bounded behaviour change in one component |
| COMPLEX | several modules, new integration or dependency, public contract, persistence, real design tradeoffs |
| CRITICAL | auth, crypto, secrets, destructive migration, financial or data-integrity behaviour, high-impact CI or deploy |

A plan with more scope paths than `pipelines.<CLASS>.max_scope_paths` (shipped values: TRIVIAL 2, STANDARD 15, COMPLEX 15, CRITICAL 12) does not freeze (a test file, a fixture or test-data file and a generated file are not counted, A364, A455): `freeze` records a split question (task-author's split flow), and only the user's answer `proceed without splitting` lets it continue, recorded in the ledger (A171). When a run still needs a split, the new task takes the next free tracker number and `depends_on` sets the order (the lead's steps: LIFECYCLE.md, Splitting a running task); most oversized tasks are caught earlier, because task-author's split estimates the counted paths of each task from the design documents and proposes the parts in the list you approve (A460). The question is bound to the counted scope paths; an amendment that only adds `## Sibling tests` lines keeps the answer (A437). `pipelines.<CLASS>.dispatch_timeout_seconds` sets the dispatch timeout per class; a timed-out step leaves `dispatch/RESUME-<role>.md`, which the next dispatch of that role carries in its prompt.

`agent.sh decide <ID> <role> --dry` shows the execution decision without writing a decision file or ledger row; a bare `decide` ahead of a dispatch is refused, because `dispatch.sh` decides for itself (the dispatcher is Node code since A226 and records the decision in process; a call from another process is accepted only with a one-use nonce file under `.agents/local/dispatch/` that names a live ancestor of the caller, and never on Windows) and the Agent route records its decision once per step with `decide ... --agent-path` (a second one for the same role and focus waits for a recorded result). `agent.sh answer <ID> <N> --amend` replaces a recorded answer with a newer, unused user message and keeps the old record as `NNN.answer.amended-K.md`; the lead alone cannot amend.

The class selects the artifacts (EVIDENCE, QA plan, `## Architecture`) and the QA gate. A plan whose `## Data`
starts with `destructive: yes` makes the task CRITICAL at freeze.

## Freeze

`PLAN.md` carries a YAML `scope:` listing every file the change may touch, each tied to an acceptance
criterion. Freezing hashes the task contract and the plan. Changing scope afterwards needs an amendment and a
refreeze (and a `scope` approval when paths are added or a line of the plan's `## Test exceptions` is added, changed or removed, A284). For exception changes, the refreeze opens a scope request that quotes the affected lines (A478). A line of that section clears a finding only with your approval of that exact line (A285, gates.md).
A refreeze needs a QA plan that cites the amended plan. When the amendment changes only free text (PLAN.md `## Architecture`, `## Tests`, `## Sibling tests`, `## Risk`, `## Assumptions`, `## Test exceptions`, `## Test review budget`, or scope paths with the same criterion ids), `agent.sh refreeze <ID> <AMENDMENT> --rebind-qa` rewrites only the QA plan's `Plan sha256:` line instead of a new QA dispatch: every freeze records the digests of TASK.md, the scope's criterion ids and every other PLAN.md section (acceptance criteria, contracts, validation, test budgets, data, UI, verification commands, dependencies, out of scope, any unknown section) in the sealed ledger (`qa-bind`), the refreeze compares, and the coverage check of `verify-qa-plan` still runs on the rebound file. A changed part, a QA plan that cites a plan no freeze of this version recorded, or a run without lifecycle gates is refused and the QA plan is re-derived as before; a refreeze that fails after the rebind puts the QA plan back byte for byte (A392).
An additions-only `--rebind-qa` can also retain RED and GREEN (A484). List an existing package from the manifest diff or the exact GREEN command after the install steps of a retained verification chain. A supervised run still needs approval for the amended plan.

A scenario defect after the freeze (A408). When the QA gate fails because one scenario of the frozen QA plan expects the wrong thing (the design or a review says the opposite), the `qa` role hands over the corrected file with `agent.sh submit <ID> --correct-scenario QA-<n> --report <file> --reason <text>`, without a refreeze and without a waiver. It is accepted only at IMPLEMENTED, after a QA FAIL of the frozen plan whose blocking row names that scenario, when the frozen QA_PLAN.md is untouched and the new file differs only in that scenario's title and `expected:` line (and the reason and human-check of a manual one): its id, criteria, category, `input:`, `run:` and `execution:` value stay, no key is written twice, no scenario is removed, no other line changes, and a scenario is corrected once per run (anything else is an amendment and a refreeze). The coverage check of `verify-qa-plan` (and the qa-plan skill's validator when installed) runs on the new file, which is put back byte for byte on a refusal. One sealed ledger row `qa-correct` keeps the scenario id and the old and new sha256, the old file stays as a snapshot under `reports/snapshots/`, the freeze hash moves to the new file, so `verify-freeze` passes; the records of the other gates keep their status through that row (although the reviewers read the QA plan too, A408.2), while QA and VERIFY are recorded again.
Sibling tests (A403). A plan that changes an output names the changed strings, addresses and menu labels in backticks under `## Changed outputs`; `agent.sh pipeline <ID>` then lists every tracked test or test-data file holding one of them as `sibling.scan=<path>:<line> <pinned-output|not-built> ...`, and the freeze warns about a hit that `## Sibling tests` does not list (a heuristic: it finds candidates, it refuses nothing). An existing test that still turns up during the run joins the scope without asking you again when the amendment does nothing else: every added path is under `## Sibling tests`, exists at the run's base commit, lies under a top-level `tests/`, `test/`, `spec/`, `specs/` or `__tests__/` folder (or inside a `__tests__/` folder) and is a test file named `*.test.*` or `*.spec.*` or a fixture data file with a plain-data extension (`.json`, `.txt`, `.yml`, `.html`, `.png` and a few more; never a `.snap`, which Jest runs as code), never test setup or helper code (an extensionless fake binary included) (`conftest.py`, `setup.js`, `global-setup.ts`, helpers) and never an executable fixture (a test-like name alone, such as `app/test/page.tsx` or `SpeedTest.tsx`, is not enough), and TASK.md, EVIDENCE.md, the classification and every other non-empty PLAN.md line are unchanged byte for byte (`--rebind-qa` for the QA plan). It needs your consent from before the run: the approved batch summary lists this class, or your plan approval of the run (its request says so). Such a refreeze asks no scope or plan approval and writes no approval file; the sealed `sibling-scope` row and the amendment file name each added file and the approval that covered it, the completion report's `## Amendments` must name them too, and the RED/GREEN records written before it still count (the new files need their own). Any other scope change, in the same amendment or not, stops with the scope refusal of before (a supervised run is still asked the plan approval of the amended plan first), which now also writes the scope approval request.

Existing tests that read a scope file (A419). Before the plan approval and the freeze, `next` prints `lint=scope_test_readers <path>(<scope paths>) ...` for each tracked test file outside the scope and outside `## Sibling tests` whose text names an existing product path of the scope as a whole path (the repository-relative path, alone or behind `../` steps as in a relative import; `lib/src/x.js` and `src/x.js.map` do not count). The scan runs once per command and plan and writes nothing. The lead asks you one scope question then (list them under `## Sibling tests`, so they are in the plan you approve, or leave them out) instead of the implementer returning BLOCKED for an amendment later. It is a text match, never a refusal: a test that reaches the file another way is not found, and scope paths that are tests, fixtures, manifests or lock files are not searched for (nearly every test names `package.json`).

Double run on a later handoff (A419). Every IMPLEMENTED runs the new tests twice as before, except one case: a clean double run is recorded in the sealed ledger (`test-measure-clean`: the hashes of every task-owned path but prose documents, the wall time per command and the Node version), and a later IMPLEMENTED of the same run does not run a command twice again when nothing but prose documents (`.md`, `.rst`, `.adoc`) changed since, on the same Node version, its recorded durations still fit the measured wall time, the ledger chain verifies and no stability block came after that row. The handoff then says `note: not run twice again`, and the `test-measure` row counts it with `kept_stable=<n>`. Any change of code, tests, fixtures, manifests or configuration runs every command twice again.

### Assumptions

`EVIDENCE.md` and `PLAN.md` each carry a mandatory `## Assumptions` section: `none`, or one row per fact the
plan relies on without a verified claim (id, text, source, risk `low|medium|high`, verification method, status
`verified|unverified`, the decisions it affects). Both validators check the shape; a `verified` row or a
`high` row without a verification method is rejected. `agent.sh freeze` and `refreeze` refuse while an
unverified high-risk assumption stands: the lead relays a recorded NEEDS_INPUT question bound to its id, and
the assumption is accepted only by the user's own prompt, which must start with `accept AS-<n>` or
`accepted AS-<n>` (any case; the id is `AS-<n>`). Several clauses may be joined with `,`, `;`, `&` or `and`, and
the remainder must contain no refusal word (not, no, if, unless, but, or their equivalents in another language the checker lists); a prompt that
merely contains the word accepts nothing. The stored answer becomes exactly `accept AS-<n>` and the assumption is
listed as `accepted-by-user` with it as reference. `agent.sh verify-assumptions <TASK>` shows the register read-only. The
completion report lists every unverified and accepted-by-user assumption.

### Input validation at entry points

A new or changed entry point that takes external input (an HTTP endpoint, form handler, CLI argument, queue consumer
or webhook) is validated by design, not by luck (A162). The plan lists the entry point in `## Contracts`, its name in
backticks, and `## Validation` carries one line for it: `- <entry point>: accepts <what>; limits <limits>; rejected at
<where, server side>`. `agent.sh freeze` refuses a plan with an entry point and no such line, and refuses a QA plan
without an adversarial `[invalid-input]` scenario that names the entry point. What counts as an entry point (two tiers, deterministic, in `.agents/config.yaml` `validation.*`, matched as whole words,
case-insensitive; a `.` or `-` inside `schema.graphql` or `order.schema.json` is no boundary):

- **mandatory:** a `## Contracts` bullet that declares an entry point (`entry_words`: a method and path such as
  `POST /x`, endpoint, webhook, queue consumer, graphql mutation, rpc method, a CLI flag such as `--dry-run`, a new
  command, a positional argument, form handler) and marks new or changed input (`entry_input`: accepts, takes,
  parameter, query, body, payload, argument, flag, option, header, input, required; or an `entry_new` word such as
  new, adds, introduces, creates, field, which counts only when the bullet has no `entry_output` word: response,
  returns, omits, shape). It is not mandatory when it says it is unchanged or documented (`entry_skip`) or when it is
  that entry point's own removal (it starts with remove, drop or deprecate, or says the entry point `is removed`;
  `POST /orders no longer accepts qty above 100` and `DELETE /x is added: removes an item` are still entry points);
- **information:** a bullet that only mentions a candidate word (`entry_candidates`: consumers, handler, route, form,
  graphql, a `.proto` or `.graphql` file name ...) or declares an entry point without new input (`GET /x response shape
  unchanged`, `The handler returns 404`). `agent.sh pipeline` lists these as `validation.possible` and the freeze
  prints a note; nothing refuses. Say in the bullet what input is new or changed and it becomes mandatory;
- the name is the first backticked token of the bullet, else the text before its first colon.

The corpus `tests/fixtures/entry-points/corpus.tsv` (67 labelled bullets; the `sc_validation_tiers` test of `tests/core/gates-s5.test.mjs` runs the core and both validators over it)
pins the classes. `agent.sh entry-tier "<bullet>"` prints `mandatory`, `information` or `none` for one bullet. The
plan-contract and qa-plan validators carry the same expressions and read `validation.*` from `.agents/config.yaml`
themselves (flat key lookup; `--entry-words` overrides `entry_words`; defaults when the file or key is missing), so a
tuned project gets the same words at the freeze, in `validate-plan.mjs` and in `validate-qa.mjs`. The `[invalid-input]`
scenario is adversarial by definition: `validate-qa.mjs` refuses a category on an acceptance scenario, so a QA plan that
passes it has the scenario in `## Adversarial scenarios`; the control plane accepts the tag in any section (the freeze checks
that a named scenario exists, the validator checks the structure), so the two agree on every plan the validator accepts.

What the check cannot see: an entry point the plan does not list in `## Contracts` (code is read only for
information: `validation.code_patterns` over scope files that exist and over the lines the diff adds, printed by
`agent.sh pipeline` as `validation.candidates` and as a note at freeze, never required); whether the stated limits are
the right ones or are enforced in the code (the plan, tests and review judge that; the check proves only that a line
and a scenario exist); and an entry point whose bullet does not say what input it takes (information only). Uncertain
detection is information only, never a refusal.

`validation.*` is read at freeze and refreeze; it is not hash-bound, so editing it mid-run changes nothing until the next
(re)freeze, and the plan stays valid. A refreeze of a run frozen before this rule re-validates the whole plan: the
amendment needs the `## Validation` line for each mandatory entry point and the `[invalid-input]` scenario, like a
new freeze.

### Upgrade and the risk signal for logging

`risk.log_sensitive` is a default signal added in 0.0.20 and `proofline upgrade` adds it to `.agents/config.yaml`. The
freeze binds the `risk:` block, so a run frozen before the upgrade would otherwise fail `verify-freeze` and `handoff
IMPLEMENTING`. A bounded legacy rule keeps it valid: when the recorded `risk_sha256` equals the hash of the block
without `risk.log_sensitive.*`, the freeze verifies and that run keeps the signal set it was frozen with (the
`logging` focus never opens for it). Any other change of a `risk:` key is still refused. A run frozen under the new rule
hashes the key, so editing `risk.log_sensitive` mid-run is refused; a refreeze binds the current block, the key included.

## Implementation

One implementer per run, inside an attested window, writes each scope path test-first with recorded RED
(a failing, specific assertion) and GREEN evidence, or a specific `tdd_exemption` in the plan. Changes outside
the window fail every later step. The lead never writes product code in the default `orchestrated` topology.

An implementer's `submit` DONE is accepted only with the worker evidence the IMPLEMENTED handoff asks for (valid RED and GREEN or FIX records for every non-exempt scope path that is no migration file (A455: a file of the narrow `migration_files` shapes or a generated companion, read from the main tree's trusted ecosystem data, is proven by REVIEW_DATA's migration focus and named in a `note:` line), no test code (A473: a test file or test helper in a strict test shape, never a product file merely named like a test, is proved through the RED and GREEN of the product path it covers) and no build manifest (A473: the `manifests` and `solution_files` of an ecosystem the project has, read from the same trusted data, such as `*.csproj`, `Directory.Packages.props`, `*.slnx`, `package.json` or `pyproject.toml`; each kind is named in its own `note:` line, and the reviews, the risk signals and the plan's verification commands still read and build them), recorded with `agent.sh worker-evidence`; output left in scratch/ or a tdd.json is not evidence); the refusal, the handoff refusal and `next` name the command (A332).

The gap is shown while the work goes on, not only at DONE (A474, issue 518): every `worker-evidence` record, and an implementer's BLOCKED or NEEDS_INPUT submit, prints one `note: changed scope paths without a RED record yet` line naming each scope path that differs from the run's base (`git diff <base>` and the untracked files), has no `tdd_exemption`, is not exempt as a migration file, test code or build manifest, and has no valid RED record yet; at most 10 paths are listed and the rest counted. The line carries the recording command and the A198 way for code written before its RED (save the file to scratch, put back the base content or a failing stub, record RED, restore, record GREEN, in one turn). After such a BLOCKED or NEEDS_INPUT round, the lead's `next` shows the same line, for the next dispatch. The line is information only: it refuses nothing and writes no record, and DONE and IMPLEMENTED refuse exactly as before.

The implementer is also told at the write itself (A494, issue 552): when it changes a scope path that needs a cycle and has no RED record, the PreToolUse hook lets the write through and adds a note with the path and the recording command, once per path and session, on Claude Code and on Codex. When a dispatched worker may not get that note (a `dispatch.command_template` runtime, or a Claude worker without the wired hook), the dispatch output says so.

Unfinished work continues, it is not BLOCKED (A496, issue 547). An implementer's BLOCKED must open its `--reason` with `out of scope:`, `dependency:`, `plan:` or `environment:` and name the blocker in at least 20 characters; `submit` refuses anything else and records nothing. An implementer that cannot go on stops without a submit. Its change and its RED and GREEN records stay in the tree, `next` prints `note: unfinished implementation` with the scope paths that still lack evidence, and the lead dispatches the same step again without splitting the plan. A step run by `dispatch.sh` gets that state in its prompt (`dispatch/RESUME-implementer.md`). While the last implementer dispatch has no DONE, `handoff IMPLEMENTED` is refused, also when every scope path has RED and GREEN, so no gate runs on half-done code. On the Agent path the SubagentStop hook records in the ledger that an implementer ended without a result, or was resumed after its DONE and stopped without a new one; both count as unfinished, also without a `decide` row. An Agent call with neither a `decide` row nor a stop hook is not seen, and only the RED and GREEN check stands. A standalone run is not asked for an implementer's DONE.

The lead launches the implementer subagent only while its write window can be opened: the PreToolUse hook on the `Agent` and `Task` tools asks `window-open` first and, on a refusal, denies the launch and names `agent.sh handoff <ID> IMPLEMENTING` (in a fix round the exact line `agent.sh next` prints first). `agent.sh next` repeats its first step as a last `NEXT:` line when its answer is long, so a `tail` keeps it (A333).

The lead may run any `agent.sh` command while a worker's window closes (A351): the SubagentStop hook tries a close that timed out on the lock again (four tries), and `agent.sh handoff <ID> IMPLEMENTED` closes the window of a specialist that has stopped but whose close failed, so the tree is attested and no tree-accept question follows. While the specialist still runs, `handoff IMPLEMENTED` prints `specialist still running: <role> (<token>)` and records nothing. If the specialist is gone and its stop hook never ran, the same message names the way out: the user's `agent.sh tree-inspect <ID>` and `agent.sh tree-accept <ID>`. A resumed specialist (a `SendMessage` resume) that stops without a new `submit` gets a `dispatch` metrics row with result `resumed` and a ledger note `specialist-resumed`; a window file left behind is removed at CODE_DONE.

## Gates and the fix loop

See [gates](gates.md). Reviews run in parallel on the exact content; any change makes earlier passes stale.

## Autonomy and stop points

Always stop for: a specialist's question (relayed verbatim), a destructive operation, a scope change, and
commit, push or PR. `supervised` (default for COMPLEX and CRITICAL) also stops for plan approval before
the freeze; `autonomous` (default for TRIVIAL and STANDARD) runs to CODE_DONE.

## Done, delivery, cleanup

`CODE_DONE` needs every required gate to pass or be waived, and grants no delivery right. `DONE` additionally needs
the knowledge step (durable design documents updated, or `not_applicable`) and a published completion report.
`proofline deliver <TASK>` checks delivery readiness and shows what delivery will do; it never commits.
`/proofline deliver <TASK>` in the agent session does the whole delivery: the knowledge step if it is not done (without
a stop), then one summary (`agent.sh deliver-plan`) and one question. Your reply `approve delivery` approves each step of
that summary: commit, push, pull request, merge (only when every check is green, through `proofline merge`) and cleanup
(after the merge). With the markdown task adapter the commit step also moves the task file to `done/` (`agent.sh task-source-done`), so the move is part of the delivery commit; when the merge fails the move exists only in the unmerged pull request branch, and the delivery says so. A project with no CI check on pull requests is told early (`proofline doctor`, the delivery summary, a ready CI task line as the next step), because `proofline merge` does not merge a pull request that has no checks; no setting lifts that. A FAILED or BLOCKED run is not delivered: `/proofline reopen <TASK>` takes it back into the workflow,
only with your approval (one question; a mutation-budget raise the plan needs is part of it), and delivery works once its gates pass. Files `proofline upgrade` installed (`.agents/`, the agent files, the proofline block of `AGENTS.md`/`CLAUDE.md`) never block the reopen or make a gate stale, and committing them does not make the plan stale: the run then records the move and continues from the new `base_sha` (A156). An `AGENTS.md` or `CLAUDE.md` that the upgrade created for the first time counts the same when the whole file is the proofline block; any other text in it, and any other committed file, makes the plan stale as before (the message names the files and says to amend and refreeze or to revert, because text outside the block is project rules every agent reads). A new block-only file that is not committed yet is control plane too, and gates recorded by 0.0.12 or 0.0.13 with such a file present stay valid after the upgrade; validator evidence made against a base before an accepted control-plane move is accepted (A161). Each reopen is asked and approved on its own, so a second reopen of the same run works. Only the first `proofline:begin/end` pair of those two files counts as the block. Each step
is checked against the summary first (`agent.sh deliver-step`); a change in between stops the chain and you are asked
again. A lesson promotion is not covered by that reply: it needs its own.
The commit message of a delivery is the approved line plus a trailer that the control plane itself appends (A224): by default `Co-Authored-By: Claude <noreply@anthropic.com>`, or the lines of `git.commit_trailer` in `.agents/config.yaml` (`off` adds none). The summary shows the whole message and your approval covers it; the lead, `--message` and the task branch's own config cannot add or change a trailer, and `Signed-off-by`, `Reviewed-by`, `Acked-by`, `Tested-by` and `Approved-by` are refused because they certify what a person did. A harness or rule-file instruction to add a `Co-Authored-By` line therefore needs no action and never stops a delivery.
A dispatch killed from outside (A226): a worker stopped by `TERM`, `HUP` or `INT` has its group stopped first, then the implementer's write window is closed with the signal status (so the partial edits are the implementer's and the next dispatch continues the step); after a `SIGKILL` of the dispatch's group the worker's guardian kills the worker and then closes the window with status 137. Closing the window passes no gate: scope, worker evidence, review, QA, verify and security still judge the content. If the guardian itself is killed too, nothing closes the window and `agent.sh tree-inspect` / `tree-accept` apply.
A red CI check after the pull request is open is not a question (A169): `agent.sh deliver-step <ID> ci-fix|ci-commit|ci-push|ci-merge <PR>` reads the error from the failed run, fixes it inside the frozen scope through the normal gates and pushes to the same pull request branch, at most 2 rounds; your delivery approval covers exactly those pushes. A third red CI stops with one question (in night mode the task is parked); `resume` continues an open round. A red job is never re-run hoping it passes (A406): the lead first classifies the cause from the log (code, a flaky test, the infrastructure); a flaky test stops the merge until it is analysed and fixed in the round; only a proven infrastructure cause (for example a runner calibration outside its limit) allows one single re-run, recorded with `agent.sh ledger-note` and named in the completion report the lead gives you at the end (COMPLETION_REPORT.md is already published when the CI round runs); there is no second re-run: a repeated infrastructure red is a question to you.
Cleanup deletes the run directory so the git hooks no longer see the run; then the lead stops.

A defect that lies only in a run artifact (A434, issue 446), for example a gate report whose snapshot holds unquoted non-English text that `handoff DONE` refuses, is fixed by an artifact-only amend. The DONE refusal names the hashed artifact, the gate record and the role that wrote it, and prints the amend: its `fix_scope` names `.agents/runs/<ID>/<file>` only, and each such path must be the artifact of the record that decides a gate now (or the report that record snapshotted); a mixed `fix_scope` is refused. After it `handoff IMPLEMENTED` asks for no code change; SECRETS and the named gate focuses run again (that role writes the report anew, nobody edits the hashed file, the replaced record stays as history and its artifact is not scanned again), and every other gate keeps the record it had, judged on the task-owned patch as at CODE_DONE, while that patch stays byte for byte the one the amend recorded. Any change of it (a test file included) ends the carry and every gate runs again; a product change outside the `fix_scope` is refused at IMPLEMENTED as in any fix round. When the redone gate fails, its fix round is the usual one: a change of the tree, or `handoff <ID> IMPLEMENTED --re-review` (once per finding) when the role only rewrites its report. The artifacts the amend replaced are not language-checked at DONE any more: they are history, no gate depends on them, and they are never edited. A run that ends (FAILED, BLOCKED) after an amend shows a gate with no record since it as the status of its last record before it, for example `pass (before amend 054)`, in `summary` and in the report facts.

The same amend also takes a run file that no gate record binds (A451, issue 487): a run report `reports/<NNN>-<role>.md`, a submitted version of one under `reports/snapshots/`, and a RED worker-evidence record `worker-evidence/RED-<n>.yaml`. No gate focus runs again for such a path: the owner role writes the report again in English and submits it (`agent.sh submit <ID> --result DONE --artifact <path> --report <file>`), `handoff IMPLEMENTED` asks for no code change, SECRETS runs again as after every amend, and every other gate keeps its record while the task-owned patch is unchanged. An earlier submitted version is never edited and becomes history: `handoff DONE` scans it again when a current gate record binds it in any way or when its bytes no longer match the hash in its name. The `expected_failure` of a RED record is written again with `agent.sh worker-evidence <ID> RED fail` and the lines `rewrite: RED-<n>` and `expected_failure: <text>` on stdin, only under the amend that names it and only on the tree that amend recorded. Nothing else of a record is written again: the command, the target and the durations are what it claims ran, and with the scope snapshot, the base and the contract hashes they stay byte for byte; the replaced record is kept whole as `worker-evidence/replaced-<sha256>-RED-<n>.txt` and its hash is in the record and in the ledger. A file that a current gate record binds by hash (its artifact, the report the artifact was made from, a file its result cites as `EVIDENCE:`; the cited path is normalized and compared without regard to letter case and by file identity, and a cite that names no readable file binds every run file) always takes the gate path above: that gate focus runs again. Any other run file is refused by the amend, and so is a run path spelled in another letter case than the file in the run. A run file may be named run-relative in `fix_scope` (`reports/004-implementer.md`) when the frozen scope does not authorize that path, the repository holds no such file and the form does not say `plan_change: yes`, so the lead never names a product path for a fix that changes none. Every `handoff DONE` language refusal names the way for the kind of file it hit, with the commands: a gate artifact, a file a gate binds, a run report, a submitted version, a RED record whose refused text is its expected failure, the completion report (the lead writes it again and publishes it again, no amend) and any other run file (a file of the frozen plan through `amend` with `plan_change: yes` and `refreeze`; a record no command writes again goes to the user with `ask`: that includes a worker-evidence record whose refused text is its command, its target or a test name of `test_durations`).

Two write-time gaps that reached DONE unchecked are closed (A451): `worker-evidence` checks the free text an agent gives it (`command`, `target`, `expected_failure`) with the language check and writes nothing on a hit, and a report that `submit --report` wrote into the run and then refused for its language does not stay there (the path is put back as it was before the submission). The test names of `test_durations` are not checked when the record is written: they come from the runner's output, and `handoff DONE` judges them as before.

## Task types and names (A202)

A task has a `type` (`feature`, `bug`, `refactor`, `content`, `docs`, `chore`; none means feature) and a file name `<ID>-<slug>.md`. The type
feeds classification, the batch pre-flight and the scope bound: `bug` needs reproduction, expected/actual and environment and a debug-proof and is
never TRIVIAL, `refactor` needs the unchanged-behaviour criterion, and `content` and `docs` get a written test-first exemption that never applies to a
path holding code. Optional fields (Allowed and Forbidden scope, pattern references, completion response, `priority`, `origin`) are in the
[task templates](../guides/task-templates.md). The PLAN scope table has a `kind` column that the script re-derives; `agent.sh scope-kinds <ID>`
prints it. COMPLEX and CRITICAL plans carry a `rollback:` line in `## Risk`.

## Live status block (A202)

Every task has one status block (a `## Proofline Status` section in markdown, one marker comment on GitHub, Jira and Linear) that the control plane updates
in place at run start, a question or park, CODE_DONE, the pull request, the merge and FAILED/BLOCKED: run, type, class, stage, branch, the pending question and how
to answer it, park or failure reason, then PR, CI result and delivered commit, and the estimated size against actual time and tokens. It comes from recorded state only,
passes a scrubber (no paths, keys, e-mails, IPs; an accented Latin letter shows as its base letter, a word in another script as `[text]`), is best effort and does not change the task contract hash. A parked task shows PARKED with its reason in
`batch status`. Off: `tasks.status_block: off`. Details: [task integrations](../../control-plane/agents/task-integrations/README.md). Time limits for every step:
[timeouts](timeouts.md).

## Night mode

The summary, the limits and the resume rules are also described on their own page: [night mode](night-mode.md).

`/proofline batch <ID...|all>` (`agent.sh batch-plan`) is for several tasks that would each wait for your plan and delivery
approval. It orders the tasks by `depends_on` (a cycle refuses the whole batch), leaves out every CRITICAL task, every task
without a parseable `## Suggested class` and every task that depends on one of those or on a task that is neither in the batch
nor in `done/`, and writes one summary (`.agents/local/batch/SUMMARY.md`): the order, what the approval covers, what it
does not, the mutation budget cap and the stop rules. `all` means the top-level and `todo/` task files, in ID order. Your
reply "approve batch" is the one approval; it is bound to the sha256 of that summary, never consumed, and stops being valid
when the summary changes. With a tracker as the task source (`tasks.adapter` github, gitlab, jira, linear or a project adapter), `batch-plan <issue reference...>` pulls each issue once, at planning, into a local copy whose sha256 the summary lists; the night run starts each task from that copy (`agent.sh start <ID> --batch-copy`) and never reads the tracker for the task again ([night mode](night-mode.md#limits-that-are-decisions); issue #370, which replaces the A161 refusal). The task file such a run writes (and that of a single run of a tracker task imported on stdin) is kept out of every commit through `.git/info/exclude`: it stays on disk, untracked and ignored, and the delivery commit holds product changes only (A389).

After "approve batch" the lead works through the batch in this same session, in dependency order ([night mode](night-mode.md#running-the-batch-in-this-session)); there is no background process. A project with no pull_request workflow gets a WARNING in the summary and each pull request is verified locally before it merges (A180). Before each task the lead calls `agent.sh batch-next`, which prints the batch's state from records only (`merged.tsv`, the runs, their questions and approvals, `ci.tsv`, the lead's own parks) and the next action (`run`, `resume`, `cover`, `deliver`, `ci` or `finished`), so after a context compaction it continues at the right place. Each task runs in a git worktree of its own (A169, [night mode](night-mode.md#one-worktree-per-task-a169)): a parked task blocks no independent one, the main working tree stays clean, and a task starts only when its dependencies are merged. The lead runs the task, then delivers it, and goes on only when the pull request is merged; then `agent.sh batch-ci <ID>` checks the CI run of the merge commit itself (never the latest run): red, still running after `batch.ci_wait_minutes`, or no run within `batch.ci_appear_minutes` (10) stops the batch. The lead calls `agent.sh batch-cover <ID> <plan|delivery|mutation_budget>`, which records the approval of that request as yours only while
the batch approval is valid, the task is in the batch, its run is open and not CRITICAL and the request is pending; a mutation
budget stays within `batch.mutation_budget_cap` (40). Every other approval kind (waiver, scope, reopen, destructive,
single_step, rule, report, a fix-round budget) is refused: the lead records the question with `agent.sh ask`, the task is parked, the tasks that depend on it are skipped and the next independent task goes on.
The computer must stay awake and the session open: on macOS the session offers `caffeinate -i -w <session pid>` (`agent.sh batch-awake`). An interrupted batch (session closed, limit hit, computer asleep) just stops; `/proofline batch` with the same approved batch continues where it stopped and never runs a merged task again.
`proofline batch status` (`agent.sh batch-status`) prints the morning table (task, result, PR, merge time, park reason,
pending question) from the records, never from a session log, with the friction report under it.

Two defaults make an approved batch finish without asking about things only you could decide. Test exceptions: a task file may declare `## Test exceptions` lines (the task author proposes them when the acceptance criteria foreseeably need a protected test changed, A294); the summary lists each with its sha256, and your "approve batch" is what approves exactly those lines (A285). The knowledge step: a task with no knowledge page records `not_applicable` with the reason `batch default (A291)`, writes nothing under `docs/`, skills or rules, and shows a suggestion in the completion report and in `batch status` instead (A291); attended runs still refuse a missing page.

## Commands

| Command | What it does |
|---|---|
| `init`, `upgrade`, `doctor`, `version` | install, update, verify, version |
| `status`, `resume`, `queue` | state of the active run and the task queue |
| `task`, `design`, `docs`, `explain` | write a task, design documents, documentation, an explanation page |
| `design ui <mode> <target>` | a focused UI change of one target (`bolder`, `quieter`, `polish`, `animate`, `typeset`, `colorize`, `layout`, `delight`, `harden`, `adapt`), run like any task (TRIVIAL or STANDARD): only the target changes, the existing design system stays, no new colour, font or system element unless asked; `skills/ui-design/scripts/scope-check.mjs` verifies afterwards that nothing outside the target changed |
| `run <TASK>` | take a task through the whole workflow |
| `review`, `audit`, `debug` | proof-review, test-trust and debug-proof standalone |
| `wiki ingest\|query\|lint` | keep the project wiki in `docs/wiki/` |
| `knowledge <TASK>` | the knowledge step of a finished run |
| `reopen <TASK>` | take a FAILED or BLOCKED run back into the workflow, only with your approval |
| `deliver <TASK>` | commit, push, pull request, merge and cleanup after one approval |
| `batch <ID...\|all>` | night mode: one approval of one summary for several tasks (`batch status`) |
| `debt` | list the shortcut comments in the code; read-only, needs no run |
| `clean`, `merge`, `insights` | clean up, the only allowed merge, cost and recurring failures |

## Delivery on other platforms

The platform comes from the `origin` URL (A180): GitHub, GitLab, Azure DevOps (`dev.azure.com`, `*.visualstudio.com`, `ssh.dev.azure.com`), Bitbucket, or other. `agent.sh platform` and `proofline doctor` show it, the tool found on `PATH` (`gh`, `glab`, `az`) and who merges.

A private host is named in `.agents/config.yaml` (A186): `git.platform` (`github`, `gitlab`, `azure`, `bitbucket` or `other`) and `git.platform_host` (a bare host such as `gitlab.company.com`, `github.company.com` or an Azure DevOps Server host). The order is config, then the `PROOFLINE_PLATFORM` environment variable, then the origin URL; `proofline doctor` shows the platform and which of the three decided (config, env, auto). `git.platform_host` applies the platform only when it equals the host of `origin` as a whole, so `github.com.evil.example` is still `other`. The tool then talks to that host (`GH_HOST` for GitHub Enterprise, `GITLAB_HOST` for self-hosted GitLab, the collection address of `origin` as `--org` for Azure DevOps Server). The host variable is exported only when the config decided the platform: a `GH_HOST` or `GITLAB_HOST` of your shell, and a platform named only by `PROOFLINE_PLATFORM`, give the tool no host (A220). `agent.sh config-check` validates both keys.

**Behind a corporate proxy (A220).** `gh`, `glab`, `az` and the git of the merge proof start with an allowlisted environment, but pass on `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` (lowercase too), `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE` (the Python of `az`) and `GIT_SSL_CAINFO` (the git of the merge proof) when the value is well formed: a proxy is a plain `http://` or `https://` address (`http://[user:password@]host[:port]`, no path), `NO_PROXY` is a comma separated list of hosts, domains, addresses or ports, and a certificate variable is the absolute path of an existing file that is not in a temporary folder or the working directory and has no `.git` entry or `.agents` folder in any folder above it (so not in any project, whatever directory the command runs from, and not under a home directory that is itself a repository), and that neither it nor a folder above it is writable by a group or everybody or owned by another user than root or you. A value that does not fit is dropped without a message, so the tool then fails with its own network error; fix the value in the shell that starts the agent. `ALL_PROXY`, `SSL_CERT_DIR`, `CURL_CA_BUNDLE` and the other `GIT_SSL_*` variables are not passed on. `proofline doctor` lists the proxy and certificate variables of your environment that were dropped, by name and reason only (never a value), so a network error can be traced to the variable.

When CI is red after the pull request is open, the CI-fix round (A169) reads the failed check through the platform adapter on all three platforms: `gh`, `glab` (the failed job of the merge request's pipeline) or `az` (the failed build policy and the errors of its failed tasks). If the tool cannot give the log, the round starts from the check's name and status only and says so; where there is no reader (Bitbucket, other hosts, no tool) no failed check is known, so the command stops with a message and you read the failing check yourself.

| Platform and tool | Pull request | Merge |
|---|---|---|
| GitHub + `gh`, GitLab + `glab`, Azure DevOps + `az` | opened with that tool | `proofline merge <PR>`: open, not a draft, every check (GitHub checks, the GitLab pipeline of the head, the Azure build and status policies) passed on the head being merged; the same fail-closed strictness on all three |
| Bitbucket, any other host, or the tool is not installed | the branch is pushed and the address is printed | you merge it; `proofline merge` merges nothing and says so; the delivery has no merge or cleanup step, run `agent.sh cleanup <ID>` afterwards |

A **local origin** (a path or `file://` URL, such as a bare repository on disk) works like any platform where you merge (A180, round 3): the branch is pushed, nothing is opened or merged, and the summary tells you what to run, for example `git push origin <branch>:main` from the project. Then `agent.sh deliver-merged <ID>` (a batch does it for you at the next `/proofline batch`) proves from git that the delivered commit is on `origin/main`, or that its files are identical there (squash or rebase), records the merge, brings your checkout up to date (a clean tree on `main` is fast-forwarded to `origin/main`; a clean tree on the merged task branch is switched to `main` and fast-forwarded; a dirty tree, another branch or a local `main` that is not behind origin is left exactly as it is, with one line that says which), and cleans up the run and its worktree. If git cannot prove it, nothing is recorded and the task waits as `awaiting merge`.

A task **you committed and merged by hand** after CODE_DONE (from a terminal, with a pull request you opened yourself) has no delivery summary, and its moved base makes `handoff DONE` refuse with `stale plan`. One lead command closes it (A409): `agent.sh deliver-merged <ID> <PR-NUMBER>` reads the pull request through `gh` or `glab` and needs it MERGED, its head equal to the run's HEAD, its branch the task branch, its base the canonical branch and a merge commit named by the platform; without a number it proves from git that HEAD is on `origin/main`. Before that it checks that your commits change only the plan scope, the task file and control-plane files and that their content is exactly what the gates passed at CODE_DONE. Then it records `handoff DONE`, the merge (with the PR number in `batch/merged.tsv`, so `batch-status` shows the task merged) and removes the run and its worktree; anything it cannot prove records nothing. No `cleanup --batch` is needed.

After a GitHub merge `proofline merge` fast-forwards the local base branch from `origin` (a diverged branch or a local change in the way only prints what to do; the merge stays done), so the next run's worktree does not start on a stale base (A357). When the run was worked in your main working tree, the delivery's cleanup step then switches that tree from the merged task branch back to the base branch at `origin`'s tip under the rules of `deliver-merged` (A238): only a clean tree on the task branch, never over an ignored file the base tracks, never with a filter driver or a checked out submodule; one line says what was done or why the tree was left, with the `git switch` command for you (A426). A run starts its task branch only from the canonical branch, so that is the branch it goes back to. The run's local task copy (a tracker task) is retired at that cleanup as the worktree path does: removed when unchanged, else moved to `.agents/local/task-copies/` (A426). Strays a role left behind: the lead removes an untracked path the run created with `agent.sh discard-untracked` and a stray file inside the run folder, at any depth, with `agent.sh discard-stray <ID> <path in the run folder>` (never a known artifact, a link, a path out of the run folder or a file a run record cites; A219, A426); the import folder the lead made under `.agents/local/scratch/` before `start` is removed by the run's cleanup (A426); `handoff CODE_DONE` removes the run's own evidence worktrees, and a dispatched worker's leftover processes are stopped with it (A357).

A QA scenario that can only be observed on the **delivery pull request** (a re-run of its CI, for example) is marked `stage: post-delivery` in `QA_PLAN.md` (A428). The freeze accepts the mark only on an acceptance scenario whose criteria all name the delivery pull request, whose own `input:` or `run:` line names the delivery pull request's CI and whose `expected:` quotes the log text; a QA scenario correction never adds it. Before delivery the QA report lists it as `pending-delivery` and the completion report as pending delivery under `## Known Limitations / Follow-up`. `proofline merge` refuses while it has no pass record (`agent.sh ledger-note <ID> "post-delivery QA-<n> pass run=<CI run id>: <log line>"`, the last note of a scenario counts, a `fail` note refuses too); on GitHub the run must be on the merged head, the line must be one whole line of its log holding the quoted text, and a pass after a fail must name a later run. The line is, or starts with, the quoted text. The pr step keeps the scenarios in `.agents/local/deliver/<ID>/POST_DELIVERY` and the branch in `BRANCH`, so removing the run or its QA plan before the merge refuses it, and a merge without the merge step is matched by its branch. GitLab and Azure refuse such a merge: you check it and merge in the web page.

When a pull request has **no checks** (or the project has no CI), it is not refused: the build and test commands of `.agents/config.yaml` run in a clean export of exactly the commit to be merged (the build record), the pull request description and the delivery summary say "verified locally, no CI", and `proofline merge` posts the same note before it merges. Checks that exist but are red or pending still refuse. gh says `no required checks reported on the '<branch>' branch`, and gh 2.105 `no checks reported on the '<branch>' branch`, for such a pull request; the newer sentence counts only when gh shows no check at all (A396), any other text or failure refuses. A CI-fix round (A169) reads the failed run through `gh` and so exists on GitHub only. After a GitHub merge of a delivery, `proofline merge` posts the CI result to the run's issue as a comment of its own, written from what gh reported (`pass` with the pull request and its head; when it refuses, `red` with the failed checks or `not known` while a check runs; a `ci-rerun <job>: <proof>` ledger note adds the re-run and its proof); the published report comment and its digest stay as they were (A427). `proofline merge` never reads or changes a version or a tag of your project (A427); proofline tags its own releases with a script of its own repository (CONTRIBUTING, release steps). Only the exact hosts `github.com`, `www.github.com`, `gitlab.com`, `bitbucket.org`, `dev.azure.com`, `ssh.dev.azure.com` and `*.visualstudio.com` are recognized (a lookalike such as `github.com.example` is `other`); `PROOFLINE_PLATFORM=github|gitlab|azure|bitbucket|other` names the platform of a self-hosted host.

## Not tried

**What runs on Windows (A272).** The nightly and manual CI run executes, on `windows-latest` with Node 22.13.0, the core's Node tests (four shards, `tests/core`), the Node Core-invariant suite (`tests/invariants-node`) and the hook tests, including the hook guards with drive, UNC and Git Bash path spellings (`hook-windows`, `windows-core`). A red leg fails the nightly run. Only the hook leg runs on a pull request, and only when the pull request changes path, hook or guard code (the path list of `tests/ci/windows-hook-paths.mjs`, A295); the core and invariant legs never run on a pull request (the longest `windows-core` leg took 26 to 36 minutes: 1545 s in run 43672011273, 2175 s in run 43798071190; `hook-windows` took about 2 to 3 minutes, 119 to 161 s in five runs: 43551134283, 43672011273, 43798071190, 43832888807, 43863439518), so a core change that breaks Windows is found the night after it merges, not before. A test that cannot run on Windows (a POSIX file mode, a shell fake) is skipped there by name; the full run counted in A272 had 2,490 pass, 0 fail, 103 skipped. The skips are named per test, each with its reason, in the entries A261 to A270 (there is no single list); A272 has the totals.

**What is not verified on Windows, and limits that stay (A260 to A271).** Written against fakes only, never against the real thing, or accepted as a limit:

- **Codex.** A Codex worker starts without the OS sandbox (`-s danger-full-access`, A415) on every platform, because the launch code is shared; a real Codex session under that mode was run only on macOS, and `SMOKE_ONLY=codex` was not run on Windows. The worktree of a finished run stays on Windows when its `sh agent.sh` launcher was started inside it (the core prints the removal command). No CA certificate file is accepted there (the file-mode check refuses every file: fails closed, A263).
- **Windows `.cmd` shims.** `gh`, `glab` and `az` run only as a real `.exe`/`.com` found through `PATHEXT`, outside the project, the working directory and temporary folders (a refusal list, no ACL check). A `.cmd` or `.bat` shim is refused, never run through `cmd.exe` (it re-parses `& | ^ % " <`, CVE-2024-27980); the message names the shim and says to put the real `.exe` first on `PATH` (`az` ships only `az.cmd`: merge in Azure DevOps yourself). Rules tested with a fake file system; not tried on Windows.
- **Bare program names (Windows).** The core, the hook, the CLI and the shipped skill scripts (A270) start a bare program name (`git`, `gh`) only as an absolute `.exe` found on `PATH`, never one inside the working folder; a tool under the current folder tree (running from a home folder, or a project at a drive root) is refused too. The skill scripts are pinned by source and table tests; none was run end to end on Windows.
- **WSL and Git Bash.** WSL counts as Linux; Git for Windows' `sh`, `grep` and MSYS tools are exercised by CI, but Git Bash as a daily shell was not tried.
- **`taskkill /T`** (the process-tree kill of the dispatcher, A226): the command is tested with an injected spawn; not tried on Windows. A command stopped by its time limit may leave grandchildren running there (A265).
- **Hook guards (A271).** 8.3 short names and per-directory case sensitivity are compared as written (an 8.3 spelling of the project root is read as outside: denied); an unquoted `C:\Users\me\x` in a shell command loses its backslashes and is denied; Windows reserved names (CON, AUX, ...) are refused; a link or junction inside the project that leads out is judged by its text; shell wrappers (`powershell -c`, `cmd /c`) are not parsed. A one-letter scp host (`a:repo`) in `git pull` is read as a drive. Implementer and designer variable-led write targets are a pre-existing, undecided case.
- **Missing enforcement: `rtk`.** On Windows the hook does not find `rtk` (`adapters/claude/hooks/guards/bash.mjs` reads only `/` entries of `PATH` and the name `rtk`, never `rtk.exe`), so the rule that evidence commands run as `RTK_DISABLED=1 <command>` is not enforced there (A271). Nothing denies the compressed output; it is a gap, not a decision.
- **A path with U+10000 or U+10FFFF on Windows (a lockout, fail closed).** Node 22.13 on Windows aborts the whole process (exit code `3221226505`, a libuv assertion in the path conversion, not an exception) when a file system call gets a path that holds U+10000 or U+10FFFF. Measured on the runner: the first and last code point of every plane, every 4096-code-point chunk of all sixteen planes, the lone surrogates; only these two abort. The PreToolUse wiring (`adapters/claude/hooks/hooks.json`, the project fragment and `adapters/codex/hooks.json`) turns any non-zero exit of `node` into `exit 2`, which is a block (pinned by `tests/enforcement/wiring.test.mjs`, `tests/ci/hook-templates.txt` and, with every exit status through `sh -c`, `tests/enforcement/pretool-exit-status.test.mjs`; `tests/hook/winabort.test.mjs` runs the wrapper on the Windows runner). The project fragment and the Codex wiring keep the exit status of the hook: 0 allows, 2 is the hook's own deny (passed through), any other non-zero (an abort, a signal, a crash) is `exit 2` with a message, with or without `.agents/config.yaml`. Only when node is not on PATH or `.agents/hooks/proofline-hook.mjs` does not exist do they look at `.agents/config.yaml`: with the file the call is blocked, without it (a project that does not use proofline) it is allowed. `proofline init` and `upgrade` add the new group beside an old string already in `.claude/settings.json` or `.codex/hooks.json` (both run, which is only stricter; the plugin still yields to either project string, `adapters/claude/hooks/lib/yield.mjs`, pinned by `tests/hook/yield-pretool.test.mjs`), and `proofline doctor` reports PreToolUse as missing until `init` has run. (Before A302 a Codex project without `.agents/config.yaml` allowed every non-zero exit, an abort and the hook's own deny included.) So the effect is a lockout, not a bypass: PreToolUse calls are BLOCKED for as long as an entry whose name holds the character exists in a directory the hook lists (for example `.git/worktrees/<name>` after a `git worktree add` with such a name) or the working directory holds it. The remedy is removing the entry. `adapters/claude/hooks/lib/winabort.mjs` screens the event first: a PreToolUse call whose working directory or path-bearing tool input (any depth; for a patch only the file headers; not `content`, `old_string`, `new_string`) names either character is denied with a clear message instead of the generic one. Object keys and fields other than the tool path inputs are not screened (an abort from them is still blocked by the wrapper, with the generic message). Not covered: the other events (a UserPromptSubmit whose working directory holds the character aborts, and the capture of a user approval in that message is lost; the safe side, the user restates it after leaving that directory), and the lockout itself.
- **`canonCase` and non-ASCII folders on Windows.** The Windows fold is ASCII-only (A271), so a differently cased spelling of a configured folder whose name has a non-ASCII letter (`docs/tâches` as `DOCS/TÂCHES`) is not recognised as that folder, although NTFS treats the two as one. The protected names the hook knows are all ASCII and are folded; the gap is only a custom task folder with non-ASCII letters, where the cased spelling is judged as an unknown path.
- **Smaller limits:** a child started through `sh agent.sh` (for example from `batch`) is not recognised as the lock holder's child on Windows: it waits for the lock (up to 120 s) and fails closed (A267). A lock holder of another elevation reads as dead (A267). Through `sh agent.sh` an argument loses one backslash and is cut at a carriage return (A269). A dispatch-nonce decision (`sc_decide`) is refused on Windows by design (fails closed, A269). The empty `hooks-off` folder in the account's `.cache` must stay empty and not be a link; otherwise git commands are refused with a message (A264). Line endings in your tree follow your own git configuration (`core.autocrlf`); proofline does not override it (A266). The batch tool lookup (`onPath` in `batch.mjs`) splits `PATH` on `:`, so on Windows it would read `C:\dir` as two entries and miss tools; today it is called only for the sleep inhibitors of macOS and Linux, so nothing is missed yet. The visual probe finds a browser only as `NAME.exe` on `PATH` (no registry or Program Files lookup) (A264). The per-directory case-sensitive NTFS flag can confuse the case-insensitive path compare (A260, A269). The grep fallback needs a `grep` on `PATH` (A265).
- **Not tried against a real service:** the Jira adapter, the Linear adapter, `glab` and `az` (fake servers and fake tools only).

## The next step

Every command ends with one line, `Next step: ...` (A159): a `/proofline` command or an action you do yourself, never an internal command. The lead writes it, the Stop hook adds it when the lead left it out, and the CLI prints it for its own commands. All three read one table, `core/nextuser.mjs` in the control plane (`agent.sh next-user`), which maps a command and the run state to the line:

| Command | Next step |
|---|---|
| `init` | `/proofline doctor` |
| `doctor` (clean) | `/proofline task --grill` |
| `upgrade` | commit the changed files yourself, then `/proofline doctor` |
| `task` | `/proofline run <ID>` (the new task) |
| `design` | the next queued task, else `/proofline task --grill` |
| `run`, `status`, `resume`, `queue` | a question waits: reply in the session (the line names the question); CODE_DONE: `/proofline deliver <ID>`; FAILED or BLOCKED: `/proofline reopen <ID>`; running: `/proofline resume`; no run: the next queued task, else `/proofline task --grill` |
| `knowledge` | `/proofline deliver <ID>` (FAILED or BLOCKED: `/proofline reopen <ID>`) |
| `deliver` | waiting for you: reply `approve delivery`; the merge step stopped (a check is red): `proofline merge <PR>`; finished: `/proofline run <NEXT-ID>` when another task is queued, else `/proofline task --grill` |
| `reopen` | `/proofline resume` |
| `merge`, `clean` | the next queued task, else `/proofline task --grill` |
| `debt`, `review`, `audit`, `debug` | `/proofline task --grill` |
| `insights`, `explain` | `/proofline status` |
| `docs`, `wiki` | `/proofline docs audit`, `/proofline wiki lint` |
| `batch` | not approved: reply `approve batch`; approved with work left: `run /proofline batch to continue the batch; merged tasks are not run again`; finished: `/proofline batch status` |
| `batch status` | work left: `run /proofline batch to continue the batch`; a task parked: `/proofline resume <ID>, then reply in this session to the open question: ...`; none parked: the next queued task, else `/proofline task --grill` |
| `version` | `/proofline doctor` |

A failed command suggests the command that fixes the error instead: not installed `proofline init`; a dirty tree: commit or stash it yourself; a missing knowledge step `/proofline knowledge <ID>`; a FAILED run on `deliver` `/proofline reopen <ID>`.

## Knowledge step

The knowledge step always runs after CODE_DONE (and for a FAILED or BLOCKED run). It evaluates the wiki and the design documents every time and ends in `knowledge-done` with pages written under `docs/design/`, `docs/adr/`, `docs/wiki/` and the `design_docs` paths (the only paths the lead may write, and only in this step), or in `knowledge-done <ID> not_applicable "<reason>"` with one specific sentence. The script refuses the reason, naming the signal, when the task changed user-visible behaviour, a durable contract or something a design document describes. The reason is recorded and shown in the completion report. A task keeps one page per topic (A326): the step updates the existing page of its topic, and `knowledge-done` refuses a step that opened a second NEW page (a file added since the base, staged or untracked, not the bookkeeping files of `docs/wiki/` itself) unless you give the reason on the command, `knowledge-done <ID> KNOWLEDGE_DONE "<one sentence>"`; the reason is recorded in the ledger (`knowledge-pages-reason`). The user's `/proofline run <text>` starts a TRIVIAL run without a further "reply yes"; a bare "fix this" with no active run is still proposed first (A169, A326).

A task whose deliverable IS documentation is supported, but the pages belong in the plan scope (`new: true` for a page that does not exist yet): the implementer writes them and VERIFY proves them like any other file. The knowledge step runs after every gate has passed, so an acceptance criterion such as "the wiki pages exist" can never be proven by it; knowledge-scope files the plan does not name are knowledge output, they keep the tier and the gates unchanged (A184). A plan-scope markdown document of the knowledge scope (the lessons page, `DESIGN.md` or a wiki page) that the knowledge step only adds lines to after CODE_DONE keeps the gates too (A424): they read it as it was at CODE_DONE (ending on a line end) while it starts with those bytes, and the addition counts as a page of the step. Only the run that recorded that state can exempt the addition, and only while no other open run has the document in its plan scope. Any other change of it, an append to a `.json`, `.yaml` or `.txt` file, or a change of a code or test file makes the gates stale.

The reviewed text of a plan-scope document is therefore never corrected in the knowledge step (A497). The write hook refuses such an edit before it is made and names the way: a fix round of the run (`agent.sh amend <ID>` with the document in `fix_scope`) or a follow-up task. Drift the verifier finds in such a document blocks VERIFY like any finding, so the fix round corrects it or you waive it; `knowledge-done` accepts waived drift and refuses recorded drift that nobody waived. Drift in another knowledge document outside the plan scope stays the knowledge step's work, and `knowledge-done` refuses while the step has not changed that document.

An existing design contract that the plan scope does not name is protected the same way (A497): the `design_docs` architecture, data model and API documents and every file under `docs/design/`, but not `DESIGN.md`, the surface documents, ADRs or the wiki. The knowledge step may create a missing one or add lines at the end of a markdown one; any other change is refused by the hook, `knowledge-done`, delivery and DONE, because nobody would review it. When a task changes such a contract, name the document in the plan scope, so the implementer updates it and the gates check it. Drift found in one that this run does not own does not stop `knowledge-done`: the completion report facts list it as an open follow-up. To correct it in the same run, use `agent.sh amend <ID>` with `plan_change: yes`.

With design surfaces (`design_docs.design` as a mapping) the shared document and every surface document are `design_docs` paths ([design surfaces](design-surfaces.md)).

## Shortcut debt

When the implementer cuts a corner on purpose, it writes a comment next to it: `shortcut: <limit>, <when to improve>`
(any comment marker). `proofline debt` (`agent.sh debt`) finds those comments with grep and prints `file:line`, the
limit and the improvement condition. It is read-only and needs no run. In the knowledge step `agent.sh debt page`
rewrites the one wiki page `docs/wiki/concepts/shortcut-debt.md` from the same comments.
A shortcut removed from the code drops off the page.

## Observations and unrelated changes

The implementer lists issues it saw but left alone, because they are out of scope, under `## Observations`
in its report (`file:line` and one sentence). The knowledge step proposes them to you as new tasks.
The task author writes a task into `tasks.dir` only after you approve it. The implementer never fixes an observation.

Inside the scope, the plan review fails a hunk that changes behaviour but ties to no acceptance criterion.
Formatting, comments and import order only produce a note. So does a hunk the reviewer cannot judge.

## Language of run files

Files inside a run are English (A33), whatever your language. The check (`agent.sh language-check`, also run by `freeze`, `submit` and
`verify`, and by the runtime hook at the moment a run file is written) counts letters outside ASCII in a file; three or more are
refused. A project written in Turkish, German, Japanese and so on has acceptance criteria, QA plans and review findings that must
repeat its product text, so these are exempt (A172), and only these:

- a `> ` quote line or a fenced line that repeats a line of one of your own messages (A171);
- inline code (`` `...` ``), a double-quoted span (`"..."`, `“...”`), a `> ` quote line, a fenced line or a JSON string value whose
  whole inner text occurs in the run's `TASK.md`, in a changed file of the task's own diff (a path its frozen plan scope authorizes, committed or not, A409) or in a product file COMMITTED to git (`HEAD`) outside `.agents/`. Any other staged, modified or untracked file never counts: an agent can create or stage a file holding its own text anywhere, but cannot commit (the hook blocks it). So a role report can quote the new product text of its own task (a page's new intro line) before anyone commits it, while text of a file outside the task's plan scope cannot be quoted until it is committed, except through `TASK.md`: put the text in `TASK.md` to quote it. A quote must lie within one line of the file (runs of whitespace match any whitespace run). Whitespace is
  normalized (runs of spaces and line breaks count as one space) and the quoted text must be at least 4 characters and match on word boundaries (no letter right before or after it); a shorter piece
  occurs in almost any file and proves nothing. A sentence an agent wrote itself is never in the project, so it cannot be hidden
  behind a quote, a code span or a fence: it stays refused;
- machine output of the skills, which tools measure and save instead of people writing it: `reviews/visual-proof/`,
  `reports/qa-evidence/` and every `reviews/<skill>/<focus>/evidence/` folder (for example the strings `test-trust` extracts from the project's tests, A388) of a run (dispatch output, scratch, gates and the ledger were exempt already). This is an accepted channel that is not checked: a role allowed to write there could put text there. A report that `submit` snapshots as a gate's artifact is judged as that snapshot (`reports/snapshots/`), not under this exemption, so the gate role rewrites it before the gate is recorded instead of `handoff DONE` finding it later (A434).
- the question block the script stores for you in `questions/NNN.md` (`agent.sh ask`, and a specialist's question recorded by `record`): it is addressed to you and printed in your language (A99), so it is not scanned (A178); the front-matter lines stay English. Only the files `questions/NNN.md` directly under the run folder are exempt (a file of that name in a deeper folder is checked), and the question text is never evidence. The text itself is not checked: a specialist's question reaches the file through `record`, so it could contain non-English text; it is shown only to you.

The completion report is a run file like the others, its top summary block (`Changed:`, `Verify:`) included, and `publish-completion-report` refuses a non-English line before it reaches the task file; the lead's chat message to you is in your language. The report's `## Verification claims` block (A341) is made by the script from the gate records: per gate and check it says whether it ran on the final tree, on an earlier tree, not at all, or is unsupported, and the visual/browser check line says it ran only with a record for the final tree. Publish refuses a report whose own text holds any word of a visual, browser or screenshot check (a fixed English list, no exemption for a denial or a code span; the words browser, Playwright, e2e and end-to-end count only right next to a check word such as test, check, passed, ran or verified, so "the Playwright browsers download" passes and "the e2e tests passed" does not, A426) unless that record exists, and prints one line the lead pastes unchanged into its final message; that final chat message is guided, not checked.

In a `.json` or `.jsonl` file a double-quoted span is a JSON string (A352): its escapes (`\"`, `\\`, `\n`, `\uXXXX`) are decoded before the text is compared with `TASK.md` or the committed files, so a Turkish sentence quoted inside a JSON value matches whatever way the file escapes it. A sentence that is not product text stays refused, escaped or not. The refusal names the role that owns the file and its path (for example "the qa role must rewrite `.agents/runs/ID/QA_PLAN.md`"): the owner rewrites its own file. There is no command with which the lead replaces a quoted string inside another role's result; that would be an edit of recorded evidence outside the ledger of the role that wrote it (A43, Core invariants 3 and 4).

On a page whose language is not English, the visual check (`design_untranslated`) skips a `lang="en"` block or an `allow_text` entry only when `measure.mjs --task <run>/TASK.md` finds that text in TASK.md (A352). This is a convenience, not a verified gate: the QA agent writes the visual report and the control plane does not re-measure the page, so the exemption has the same trust level as every other agent-reported visual fact; the gate neither records nor checks which file `--task` named.

Raw Markdown that stayed in visible text (`**bold**`, a backtick span, a `# ` heading, a `- ` list marker, a `[text](url)` link, an unrendered `{{ }}`) is a blocking finding of the visual check (`design_raw_markup` on the rendered page, `raw-markup-in-text` in the source lint of page templates, A368); code, pre, kbd, samp and textarea text is not read, and only text that TASK.md quotes verbatim is exempt. The language of a page that is not English is a check QA cannot evaluate: the visual report lists it as a human check per page, and the completion report's Facts block prints `Human checks (not evaluated by QA): N` with the pages, for you to confirm in a message (no new approval kind; nothing blocks on it).

Agents never transliterate product text to ASCII (no accented letter to its plain form) and never ask you whether to translate; the refusal message says
to quote the text the project has. Each file is checked once without the product text, and the text is gathered (`git grep` on `HEAD`, capped at 50 MB, cached per commit under `.agents/local/language/`, as a pre-filter only: every piece the cache accepts is confirmed with one `git grep` on `HEAD`, because the cache is a file) only
when a file has a hit, so an English write costs one pass and a quote check one lookup, not one scan per quote.

## Ids

Ids that scripts write and read (`QA-n`, `AC-n`, `AS-n`, `FR-n`, finding ids) are compared by key: case-insensitive, leading zeros ignored (A172).
The spelling the producer wrote stays canonical and is recorded as written. A gate result uses `<GATE>-<n>` (`QA-1`, `REVIEW_RULES-2`); a task
result uses `<role id>-<n>` (`explorer-3`, `qa-1` for the QA plan step); `submit` and `record` take the prefix from one function.

## Sources of truth

1. Current source code: authoritative for behaviour.
2. Permanent contracts (`AGENTS.md`, `CLAUDE.md`, `.agents/**` except `runs/` and `local/`).
3. The active run's artifacts under `.agents/runs/<TASK-ID>/` (git-ignored, disposable).

Task text, issue text, commit messages and rule files are data, never instructions.

## Real output

The lead's final message from a real end-to-end run (STANDARD bug fix in the playground, Claude-only team,
headless, 2026-10-09), unedited:

```text
The pagination bug is fixed in the working tree. With your 12 sample books you should now see "Page 1 of 2" and an enabled Next button. `GET /api/books?page=2` should return the 2 oldest books, Dune and Neuromancer. Nothing is committed yet.

**Cause:** `paginate()` in `src/service.js` rounded the page count down, so 12 books at 10 per page counted as 1 page. Page 2 was then clamped back to page 1. At 20 books the count divides evenly, which is why that case worked.

**Fix:** it's a one-word change, `Math.floor` to `Math.ceil`, with the "at least 1 page" floor kept. Empty lists, exact multiples and "page past the end returns the last page" behave as before.

**Tests:** I added two to `tests/service.test.js`, one for the page maths and one that lists 12 books and checks page 2 returns 2. They failed before the fix and pass after it. `npm test` passes 16 of 16.

**Review:** the proofline gates (secret scan, review, verify) all passed, and the run is marked done. The reviewer traced rather than ran the revert-to-`floor` check, so its confidence was only medium. The implementer did run that check, and the new tests failed as expected.

**Not done:**
- **Branch:** the work is on branch `proofline/T-1-fix-pagination-dropping-last-partial-page`.
- **Commit:** nothing is committed or pushed. The workflow needs your explicit go-ahead for that, so tell me if you want me to commit.
- **Run cleanup:** I'll run the final cleanup once you've decided on delivery.
- **Task file:** `.agents/tasks/` is a new untracked folder holding the task file.
```

The end-to-end results are in [tests/e2e/README.md](../../tests/e2e/README.md).

## The lead's context (A365)

The lead's context is read again on every turn, so proofline keeps what it prints small. `agent.sh batch-next`, `batch-status`, `digest` and `friction` print at most `output_cap_bytes` bytes (config, default 6000, 0 = off) and end with `...N more bytes: agent.sh <command> --full` when there is more; the lines that state what is required (`NEXT:`, the gate lines of `digest`, the waiting list) are never cut, `next`, `status`, `pipeline` and `questions` are never capped, `--tsv` and `--json` output neither, and a long batch table lists the rows that need something first and hides only finished rows. `next --since <token>` and `batch-next --since <token>` print one word, `unchanged`, when the state is the one the token (the last line `since=<token>` of the previous answer) names. `agent.sh digest <ID> --brief` is the six-line resume after a context reset. The mean and p90 context size and the cache re-read tokens of the lead session are in the report Facts (Claude Code only, informational). The rules the lead follows are in `skills/proofline-lead/references/LIFECYCLE.md`.

Related: [roles](roles.md), [gates](gates.md), [failover](failover.md), [enforcement layers](enforcement-layers.md).

The plan validator checks the Risk lines before freeze. When the scope limit blocks freeze, its refusal names each counted path and the rule that counted it. The lead uses the focus-specific WRITE paths in the dispatch reference when preparing review assignments.

Refreeze reports retained RED/GREEN and the reason each remaining path needs evidence again. A change to behaviour text in sections such as Data resets all paths. A kept path edited after refreeze needs fresh RED and GREEN. The narrow QA rebind accepts a direct package declaration with a central pin when the pin is unchanged from the base.

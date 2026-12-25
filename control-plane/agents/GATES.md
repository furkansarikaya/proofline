# Gates, tiers, fix loop, waivers, approvals

For commands marked parallel in trusted ecosystem data, the control plane bounds individual and aggregate test durations using measured wall time and available CPUs. Parallel suite budgets cap each kind's recorded sum at the measured command wall time when available. Plan validation and freeze name missing per-test reporter options for recognized commands. In measured runs, implementer DONE requires durations for plan-named tests outside automatic handoff recovery.

## Tier (D14)

`agent.sh tier <ID>` computes the tier from the task-owned diff (`repository.base_sha` → working tree,
untracked files included; excluded: the run directory, `.agents/local/`, `tasks.dir`, and baseline files
whose content is unchanged).

| Tier | Condition |
|---|---|
| `docs` | Every changed path is plain documentation by extension (`.md .mdx .rst .adoc .txt`) and matches neither `review.risky_paths` (e.g. `requirements.txt`) nor `review.code_like_markdown`; a directory never makes a file documentation (`docs/conf.py` is code) |
| `small` | ≤ `review.small_max_files` files, ≤ `review.small_max_lines` added+deleted lines, no path matches `review.risky_paths`; a binary file counts as large |
| `full` | Everything else |

- CRITICAL is always `full`. A class with `review: yes` (or STANDARD with `classify ... review`) is at least `small`.
- The effective tier is the maximum of the computed tier and the recorded `pipeline.tier`. The lead records
  it with `tier`, at `handoff IMPLEMENTED` and at `CODE_DONE`. It never decreases within a run.
- Globs: `**` spans directories, `*` and `?` stay in one segment, a pattern without `/` matches at any depth.

## Gate set

| Gate | Required when | Recorded by |
|---|---|---|
| `SECRETS` | always | `agent.sh secret-scan <ID>` (script; never waivable) |
| `REVIEW_SMALL` | tier small | reviewer, FOCUS `rules+tests` |
| `REVIEW_PLAN`, `REVIEW_RULES`, `REVIEW_TESTS` | tier full | reviewer, FOCUS `plan`, `rules`, `tests` |
| `REVIEW_DATA` | tier full and PLAN.md has `## Data`, or a `migration` risk signal | reviewer, FOCUS `data` |
| `SECURITY` | tier full | security_reviewer (never waivable) |
| `QA` | class STANDARD and up | qa (RESULT PASS/FAIL) |
| `VERIFY` | always | verifier |

`agent.sh pipeline <ID>` prints class artifacts, the tier, the required gates and `gate.<GATE>=<status>`:

| Status | Meaning |
|---|---|
| `pass` | the latest record passes for the exact current content (fingerprint) and its artifact is unchanged |
| `pass_low` | the latest record is a PASS with `CONFIDENCE: low`: it does not count; re-run with escalation |
| `waived` | the latest record is a FAIL whose every blocking finding is waived: it counts |
| `fail` | the latest record is a FAIL on the current content |
| `stale` | the latest record is for other content, an edited artifact, another frozen contract or a forged role |
| `missing` | no record since the last reopen |

### Gate dependencies (A171)

Gates run in parallel unless a gate reads the output of another. That dependency is written here, and the script
enforces it:

| Gate | Needs first | Why |
|---|---|---|
| `VERIFY` | `QA` focus `visual` (only when the run carries the `visual` risk focus) | the verifier reads `reviews/visual-proof/report.json`, which the QA visual focus produces |

`agent.sh next` offers the dependent gate only after its dependency is satisfied for the current content (it prints
`note=VERIFY waits for QA:visual`), `agent.sh decide` (so `dispatch.sh`) refuses to start it, and `record` rejects
its result, all with `VERIFY needs QA:visual first`. `agent.sh pipeline` prints `gate.VERIFY.needs=QA:visual`.

### Build record (A171)

When `commands.build` or `commands.test` is configured, the build record (`agent.sh build-record <ID>`, A148) is made
by the lead at `handoff IMPLEMENTING -> IMPLEMENTED`, before the review gate wave, so no reviewer has to lower its
confidence for a missing record. A tree without a record (a changed tree, a failed automatic run) shows
`agent.sh build-record <ID> run` as the first step of `agent.sh next`; `dispatch.sh` still makes it before a reviewer
or verifier starts. A failing build is recorded and shown, it never blocks the handoff. The record also holds the duration of each new test (from the GREEN evidence) and any budget finding (A275, `test_budgets`).

A key may hold several commands (a block list under `commands.build`, `commands.test` or `commands.lint`, A173, for a
project with more than one stack). The record runs every command of a key, even when an earlier one failed, and shows each
as `build[2/3]: <command>` with its own `exit:` and `output-tail:` plus a `failed: build[2/3] (exit 7)` line for each that
broke; a failed key stops the next key (a build that failed is not tested). A key with one command is recorded as before.

### Blocking or info (A171)

Blocking rule version: 1

A finding is `blocking` exactly when one of these holds, and `info` otherwise. The version above is recorded in every
gate record (`blocking_rule`); change the rule text only together with the version in `agent.sh`
(`blocking_rule_version`).

1. it contradicts an acceptance criterion of the frozen plan, or a written, checkable project rule (quoted verbatim);
2. it is a defect reproduced or traced with a concrete input to a wrong result;
3. a required command (plan `## Verification commands`, `commands.build|test|lint`) fails on the task-owned tree;
4. the gate's own rule below names it (for example an unplanned dependency or a confirmed flaky test).

Everything else is `info`: a suspicion without proof, a style preference, an observation about code the diff did not
change, a failure that also happens at the base (pre-existing), a slow test. The same observation keeps its
classification from round to round: `record` rejects a row whose observation (the cited line's text, or the
normalised finding text when the line does not resolve) an earlier record of the same gate and focus under the same
rule version classified the other way. A blocking finding the user accepts is waived, never downgraded.

### Rules reviews scan once (A171)

A blocking row of a `rules` or `rules+tests` review carries `scan: <the grep or script that found every instance>`
and `instances: single` or `instances: <path:line>, <path:line>, ...` (its own location included) in its evidence.
`record` rejects it without them. The review audits the whole class in one pass, so the examples are fixed in one fix
round instead of one per round.

### Finding rule ids (A424)

Every `blocking` row of a reviewer, security reviewer or QA result names what it is with one id of the shipped
list (`core/findingrules.mjs`) in its evidence, `rule: <id>`, beside `scan:` and the A423 marks; `submit` refuses a
blocking row without one, naming the row. Ids: `criterion-missing`, `plan-deviation`, `project-rule`,
`design-mismatch`, `docs-mismatch`, `wrong-result`, `error-handling`, `data-loss`, `contract-break`, `concurrency`,
`performance`, `config`, `test-missing`, `test-weak`, `test-slow`, `test-flaky`, `accessibility`, `visual`,
`security`, `other`. The id is the stable part of the waiver key, narrowed by the finding's A414 code when it has
one: a reworded finding with the same gate, focus, file, cited line content, rule id and code keeps an earlier
waiver; another id or code on the line is a new finding; `other` carries nothing (the words decide, as before); a
`security` row is never carried, never waived by a reasoned message and never covered by an accepted deviation or
design line (asked by name every round); SECRETS and SECURITY are never carried. The shipped validators (concurrency,
performance, contract, visual, config, and exploit-proof's findings and dependency tables) write the id on the rows
they print.

For REVIEW_TESTS (A480), lead with the category after any sequential id and parenthesized remark.
The key uses the category with the rule id and ignores the sequential number. Without a category
or recognized code, a shipped rule id stands alone. The wording decides for `other` or when
both the rule id and recognized code are absent.

### Narrower edge cases and sufficiency lines (A423)

In a fix round a reviewer may mark a blocking row in its evidence with `edge_of: <ID>; data_loss: no` (a narrower
case of the previous failing round's finding `<ID>`) or `beyond_sufficiency: <name>; data_loss: no` (a case past the
plan's `## Sufficiency lines` entry `- <name>: <path>: <cases>`). `record` refuses a malformed mark, a mark on a
SECRETS or SECURITY row, an `edge_of` id that is no blocking finding of the previous round or a location outside the
fix round's diff, and a sufficiency name the plan lacks or a row on another path; the gate record keeps an
`edge_case:` or `beyond_sufficiency:` line per accepted mark. A mark without `data_loss: no` counts as data loss.
When the review rounds are spent and every open finding is so marked (no data loss, no SECRETS or SECURITY gate
failing), `next` prints `agent.sh ask <ID> --followups`: ONE question, options "accept as follow-up notes" |
"one more fix round" | "stop". Only the user's own answer counts; after "accept as follow-up notes" `waive <ID>
<FINDING-ID>` needs no reason and no approval for exactly the listed findings, and the completion report lists them.
A433: a REVIEW_TESTS round whose only open findings are surviving mutants (`survivor:` and `survivor_unit:` lines of the
record, from findings.json) on product files whose bytes the fix round did not change, with no other gate failing on
that content, is a stale round. After the second stale round since the last reopen `next` prints `agent.sh ask <ID>
--survivors` instead of the fix round, and `handoff IMPLEMENTING` refuses the round until the user's own answer:
"one more fix round" (the next round; it raises `max_fix_rounds` by one only when the question was asked with the review rounds spent; the next stale round asks again), "accept as follow-up notes" (`waive <ID>
<FINDING-ID>` for exactly the listed survivors, no new approval) or "stop". A finding the user waived is printed
`waived (waivers/NNN)` in a later result file of the gate (`submit` computes it with the A414 key); the record keeps
the row blocking and the waiver decides there as before.

Gate records (`gates/NNN-<GATE>.yaml` + `.manifest`) bind the content fingerprint, the task-owned patch,
the frozen hashes, the pipeline, the author role, the artifact sha256 and the raw result sha256. Gates have
no order and run in parallel; several gates may record on the same content.

Provenance: a gate record, waiver or approval counts only when the command that writes it (`record`, `gate`,
`secret-scan`, `amend`, `reopen`, `waive`, `approve`) bound `<dir>/<file>@<sha256>` in a ledger entry of its own event.
A hand-written or later edited file is ignored by every evaluation; `validate` names unbound gate records and
waivers.

## Risk signals and focuses (A78)

Deterministic risk signals add focuses inside the gates above; they never add a gate type. Config `risk:`
(`.agents/config.yaml`) maps each signal to one focus:

| Signal | Source | Declared by (PLAN.md) | Focus | Gate |
|---|---|---|---|---|
| `contract_file` | changed or planned path (OpenAPI, AsyncAPI, Swagger, proto, GraphQL, Avro, JSON Schema files), or added text `^(openapi\|asyncapi\|swagger):`, `"$schema"`, `^syntax = "proto` | `## Risk` `contract_change: yes` | `contract` | REVIEW_RULES (REVIEW_SMALL on tier small) |
| `migration` | path under `migrations/`, `migration/`, `db/migrate/`, `alembic/versions/`, or `*.sql` | a `## Data` section | `migration` | REVIEW_DATA |
| `ui_path` | `*.html *.css *.scss *.jsx *.tsx *.vue *.svelte` plus the frontend types of `ecosystems.json` `global.ui_paths.always` (`.astro .styl` and the rest) and the scripts `.js .mjs .cjs .ts` under a `global.ui_dirs` directory (`public`, `assets`, `pages`, `components`, ...) or a mapped design surface; a strict test path never counts and extensions ignore case, A340 | a `## UI` section | `visual` | QA |
| `dependency_manifest` | a dependency manifest or lock file | none (`## Dependencies` is checked by the focus) | `dependencies` | SECURITY |
| `log_sensitive` | text the diff adds: a log call line naming a word of `risk.log_sensitive.words` (password, token, secret, authorization, cookie, email, phone, card, iban, ssn, tckn; extensible); opens a review, no finding | none | `logging` | SECURITY |
| `config_env` | `.env*`, `config/*.yaml`, `*.ini`, `*.properties`, `appsettings*.json` | none | `config` | REVIEW_RULES / REVIEW_SMALL |
| `concurrency_hint`, `performance_hint` | text the diff adds (`content`, off by default) | `concurrency: yes`, `performance_critical: yes` | `concurrency`, `performance` | REVIEW_RULES / REVIEW_SMALL |
| flags `contract_change`, `concurrency`, `performance_critical`, `destructive`, `ui` | PLAN.md | itself | as above (`destructive` adds `migration`) | as above |

Plain documentation (`.md .mdx .rst .adoc`) and `.agents/` never carry a path or content signal. A check runs
only when its gate is required for the class and tier (TRIVIAL has no QA gate, so no `visual` check). A TRIVIAL run has no design phase either: its UI signals print `check=- (class TRIVIAL: no design phase / no QA gate)` and `design_role=-`, and ask for no `ui` flag, no `## UI` section and no designer (A96). A
migration path signal is a risky path, so the tier is full and REVIEW_DATA exists to carry it. A flag set to
`yes` requires its check whether or not the diff carries the signal.

- **Pipeline.** `agent.sh pipeline <ID>` prints `signals=`, one `signal.<name>=source=<diff|scope|plan>:<what>(<why>)
  check=<GATE>:<focus> flag=<flag>:<yes|no> design_role=<role>` per signal, `missing_flag.<name>=` lines,
  `focus.<GATE>.<focus>=<status>` per risk focus, `design_role.<role>=` and `unsupported.<GATE>:<focus>=` lines.
  Signals are computed from the PLAN.md scope before FREEZE, so `next` dispatches the design role
  (architect, data_architect, designer) that must declare a flag.
- **Gate status.** A gate is the worst status over its own focus and every risk focus it carries; it cannot
  be `pass` while a required focus result is missing, stale or failing. A focus recorded `unsupported` (A98)
  does not hold its gate open, is never `pass`, and its gate record carries `unsupported: "<focus>"`.
- **Missing flag.** A diff signal whose flag PLAN.md does not set to `yes` makes `record` add a blocking finding
  (`risk signal <name> without PLAN.md flag <flag>`) to that focus's result, whatever the reviewer found; the
  check still runs. Fix: amend PLAN.md (the design role declares the flag) and refreeze, or the user waives it.
- **UNSUPPORTED.** A risk focus whose skill or tool is missing is submitted with `--result UNSUPPORTED --reason
  "<what is missing>"`. It is never a PASS (A98): with `risk.unsupported: report` (default) it is recorded as an
  `info` row `UNSUPPORTED <focus>: <reason>`, the focus is `unsupported` (unproven, reported), the gate closes
  when its other focuses pass, and `pipeline`/`next` print `UNSUPPORTED (unproven, reported)`. It is a blocking
  finding only the user can waive (never for SECURITY) under `risk.unsupported: block` (the A78 rule) and, in
  both modes, when the reason is an INCONCLUSIVE measurement (`performance INCONCLUSIVE: ...`,
  `visual INCONCLUSIVE: ...`). A defect found by the part that could be checked is a FAIL; UNSUPPORTED rows in a
  FAIL stay blocking. The completion report needs `## Unsupported Checks` with one line per `<GATE>:<focus>`
  that names it and says `not proven: <what>` (three words at least). The reason must be concrete (at least 12
  characters with a path, an `INCONCLUSIVE:` measurement or a tool/capability word; `n/a` is refused). A gate that
  closes with an unsupported focus shows `gate.<GATE>.unsupported=<focus,...>` in `pipeline` and
  `<GATE>: pass (unsupported: <focus,...>)` in `summary`; `next` tells the lead to surface them to the user. The `dependencies` and `logging` focuses always have a tool-free check and refuse UNSUPPORTED; so do `concurrency` and `config` (A102).
  **Evidence (A102).** A reason alone is refused: UNSUPPORTED also needs `--evidence <file>`, the skill
  validator's own output saved in the focus's report folder or `reports/` (`submit` snapshots it like the
  report, A43). `record` refuses it unless the file holds the validator's `RESULT: UNSUPPORTED` line (visual:
  or `INCONCLUSIVE`) and its sha256 is the one cited; a printed `BASE:` must be the run's base. Cross-checks on
  the script's own signals: every contract file `risk_compute` found in the diff must appear in contract-proof's
  `FILE: compared|unsupported <path>` lines with at least one unsupported, and every changed migration (any path of the
  `migration` signal, config and ecosystem paths, generated companions included, A455) must appear as `FILE: unsupported <path>` in `validate-migration.mjs --repo` output. The gate record keeps
  `unsupported_evidence: <path>@<sha12>` (the record turns stale if the file changes), and `pipeline` and `next`
  print it. The evidence must be the submitting role's own file (its focus folder, its
  `reports/snapshots/<sha12>-<role>-...` snapshot or `reports/<NNN>-<role>...`). An INCONCLUSIVE in the evidence
  (visual `RESULT: INCONCLUSIVE`, performance `reason: performance INCONCLUSIVE:`) needs a reason starting
  `<focus> INCONCLUSIVE:` (it stays blocking), and an UNSUPPORTED evidence refuses an INCONCLUSIVE-prefixed
  reason. Capability probes that only refuse: `visual` UNSUPPORTED is refused when a Chromium-family browser is on
  PATH or in the standard macOS application folders, or a project browser-test dependency is installed (the lists
  of visual-proof's `measure.mjs --detect`); `performance` UNSUPPORTED when the project has a benchmark command (a
  package.json script `bench`/`benchmark`/`perf*`, a Makefile or justfile `bench`/`benchmark` target, cargo
  `benches/`, a Go `func Benchmark`, asv or pytest-benchmark, JMH, BenchmarkDotNet); a benchmark that cannot
  reach the change is then BLOCKED for the user. The probes read the PATH of the process and the real
  application folders; there is no test switch (A214), and the hook still refuses a model command naming the retired ones. Residual: non-SQL migrations (`.py`, `.js`, `.rb`) have no
  `FILE:` cross-check, and a deliberately fabricated evidence file is caught only by reading it. The
  `contract` focus has contract-proof (A83): UNSUPPORTED only for a changed contract file it cannot parse that no
  compatibility tool already present covers, or when node is missing.
- **Required only on evidence (A362).** The `contract` focus is required by a `contract_file` signal of the task-owned diff or by `contract_change: yes`; a path that only the plan scope names raises the signal before the freeze (the design role declares the flag) but does not require the focus. Finding ids stay `<GATE>-<n>` and are unique across the focuses of a gate (`record` refuses a duplicate of another focus; `submit` numbers above them); a report file handed over without `--report` that is byte-identical to the report of an earlier record of another gate or focus is refused as stale.
- **Frozen.** PLAN.md flags are frozen with `plan_sha256`; the `risk:` block, the performance thresholds (`performance:`, A87) the non-empty `security.*` keys (A88) and the `contract:` globs (A83) with `freeze.risk_sha256`. A
  change of either after FREEZE fails `verify-freeze` until an amendment and refreeze. The lead never writes
  `.agents/config.yaml` during a run (runtime hook).

## CODE_DONE and after

`handoff CODE_DONE` needs every required gate `pass` or `waived` for the current content fingerprint.
After CODE_DONE the knowledge step and the report publication change the tree, so DONE, `delivery-check`,
`validate` and `verify-handoff` check the gates against the task-owned patch instead.

## Fix loop (D15)

- A fix round is one content that collected an unwaived blocking FAIL (under the current frozen contract,
  since the last reopen). `handoff <ID> IMPLEMENTING` from IMPLEMENTED (lead only) opens it while
  rounds used ≤ `review.max_fix_rounds` (default 2).
- Carry-over (A171): a failing record does not count as a round when every blocking row cites a line that is
  byte-identical in the revision the same gate and focus reviewed before, and no blocking row of that earlier record
  cited that line's text (the reviewer missed this example of the class; the implementer did not leave a cited one
  unfixed). Deterministic: the script compares the trees of the two records' fingerprints. A new or changed line,
  or one already cited, counts as before.
- A fix for an open finding must change the tree and stay inside the union `fix_scope` of the failing content's records
  (finding paths; a finding without a path allows any frozen scope path). An entry `path:line`, `path:line-line`
  or `path:symbol` scopes to its path part; comparison uses the path. The fix may also touch any path of the frozen
  plan `## Scope` that shares an acceptance criterion (`criteria:`) with a plan-scope path of a failing finding (A123); a path outside the plan scope, or sharing no criterion, needs the user's scope approval, a PLAN.md amendment and `refreeze` (`amend` works from CODE_DONE only). `next` and the refusal print the allowed paths, never a control artifact (A127). A failing gate whose blocking rows are all about the plan (row path PLAN.md or another control artifact of the run) gets no fix round: `next` prints the amendment route (amendment file, edit PLAN.md, `refreeze`; a `scope` approval only if the amendment adds scope paths). The new plan hash voids worker evidence and every gate: the implementer re-records RED and GREEN (a path with a `tdd_exemption` needs none), then `handoff IMPLEMENTED` and every gate again; a commands-only amendment on a non-exempt path has no honest RED, so complete `## Verification commands` before freeze. A107 rows (a cited command that cannot be re-run) get a verifier re-dispatch hint instead. A plan whose scope entries all list one criterion makes every plan path fixable.
- A485: On the unchanged patch, the latest finding must be a FAIL. Use the latest record per gate and focus. At least one must be a FAIL on that patch, and all such failures must be fully waived to record IMPLEMENTED without spending a round. This includes findings from before a terminal reopen.
- Round 2 sets `escalation=yes` in `pipeline` and the `fix_round_2` signal in `decide`.
- After the last round with open findings: only `terminate <ID> FAILED` (stdin `reason`, `evidence`).
  Commit and push stay locked because the gates never pass. Nothing resets the budget on the lead's
  word: a refreeze of a run whose budget is exhausted requires a `budget` approval (the user's explicit
  instruction) bound to the amended PLAN.md.
- Any change makes every earlier pass `stale` unless the gate's read-set is unchanged (A353): every record carries the read-set the control plane derived from the task-owned patch (`readset_sha256`, `<record>.readset`; REVIEW_PLAN, RULES, DATA and SECURITY read the task-owned paths except test code, every other gate the whole patch). A forged or edited read-set is not believed and the gate runs again; SECRETS and SECURITY are never waived and run whenever product code, dependencies or configuration changed. `next` lists exactly the gates that are not `pass`/`waived`.
- For a gate that runs again after an earlier record, `next` prints `changed_since=<GATE>[:<focus>] <paths>` (the files of its read-set that changed since that record; `unknown` re-runs it): the `FILES_CHANGED` of the assignment (A413). For the QA `visual` focus it prints `visual_rerun=`: the widths the changed stylesheet declaration lines inside px-width `@media` blocks reach (a line that adds or removes a brace or a comment boundary: `all`) and the viewports whose cells may be reused, or `all` (any other change). `record` accepts a visual PASS whose `report.json` says `reused` only for viewports outside those widths whose cells equal the `visual_cell:` digests of the earlier valid visual record.
- A run reopened with `reopen` opens its fix round from the findings recorded before the reopen (they still describe unchanged content); no gate is dispatched only to say the content is unchanged. `handoff <ID> IMPLEMENTED --re-review` (lead, `reason:` on stdin) sends the same tree to review again, once per finding record (A353).
- An amendment that changes a frozen artifact starts a fresh budget (after exhaustion only with the
  `budget` approval above).

## Waivers (D16)

`agent.sh waive <ID> <FINDING-ID> --reason TEXT` (lead only) succeeds only when:
1. the finding is a blocking finding of a `fail` gate on the current content;
2. its gate is not `SECRETS` or `SECURITY` (`request-approval` refuses those too);
3. the reason is specific (≥ 20 characters);
4. an unconsumed `waive:<FINDING-ID>` approval exists, bound to that failing gate record (file name and
   sha256) and finding id, granted by a user prompt newer than the gate record; a later round's finding
   with the same id is another record and needs a new approval.

The user's own message `waive <FINDING-ID>[, <FINDING-ID>...] [for <RUN>]: <reason>` is that approval (A424) when
the hook-captured prompt holds nothing but such lines at column 0 (blank lines and filler words aside; a pasted
report, a fence, an indented or quoted line or any other sentence makes it no waiver), and while another run is
open the line names the run (`for <RUN>`): the prompt hook's approval step writes it with no request
(`request: "none: a reasoned waive message"`, single-use per message) and runs `waive` with the user's reason,
for each named open blocking finding of the run, when the reason is specific and the message is newer than the
failing record. A SECRETS or SECURITY finding, a row filed as `rule: security`, an id the run does not have or a
reason that is too short records nothing (the finding is asked or refused as before); text the lead pipes into `waive` is no approval.
The waive lines may stand below lines of approval phrases (A435): `approve qa-1, approve qa-2` and then `waive QA-1: <reason>` lines record each approval and each reason once, as if sent separately (a reason line for a finding whose request the line above approved is that waiver's reason, with no second approval). The lines above must be plain lines whose every segment is exactly one approval of an open request of the run, and no reason may name the kind word of another of them; anything else (a sentence, a quote, an indented line, a hedge, an unknown id, another waiting run) makes the whole message record nothing, said in one line. A reason line is never read as an approval.

At evaluation a FAIL counts as `waived` only through ledger-bound waivers naming the record, its sha256 and
each blocking finding; waivers of SECRETS or SECURITY findings never count.

The waiver is written to `waivers/NNN-<FINDING-ID>.yaml`, ledgered, consumes the approval and must appear
in the completion report `## Waivers`. With `review.waiver_followup: task` a follow-up task file is written
next to it and passed to `proofline-core.mjs cli task-adapter <tasks.adapter> followup <ID> <file>` when the adapter
exists (receipt recorded; `pending` otherwise).

## Known issues (A202)

A blocking finding that was already there and that the task does not touch is `waived` through the user's known-issues list, never through
an agent's claim. A waiver binds the finding's persistent key (gate, focus, cited line text, number of identical lines above, text), so a gate re-run keeps it and the same rule at a new place asks again; `waive --group` waives all open blocking findings of one rule in the same record on one approval. `tree-inspect` / `tree-accept` (approval kind `tree`) recover a tree changed outside the worker windows: the accepted tree is attested and every gate runs again. `agent.sh known-issue-propose <RUN> <FINDING-ID> --followup <TASK>` (lead) writes one proposed record (gate, place,
text, follow-up) and asks `known-issue` (no run; bound to the proposal's sha256); the reply "approve known issue" and then
`agent.sh known-issue-apply` write `.agents/local/known-issues/LIST.tsv` (read only by scripts and the user; never in a context). A record
counts only while its approval file is the user's for exactly its content, its follow-up is an open markdown task, the gate is not
SECRETS or SECURITY, gate, place (`path[:line]` of a tracked file) and text match exactly, and the frozen scope and the actual diff of the
run do not contain the place. Anything else, a new finding included, stays blocking. A listed finding stays in the gate record and is
named in the Facts block, the gate label and the status block with its record id and follow-up task; a done follow-up closes the record
(`CLOSED.tsv`). `agent.sh known-issue-list` shows the records and `known-issue-candidates` the recorded findings of earlier runs that no
run covered (what the batch pre-flight asks about; findings no run recorded are not detected).

## Approvals (D3)

Approvals are recorded with `agent.sh request-approval`; the runtime's prompt hook records the approval from the user's own reply (a terminal user may run `approve` themselves); no model runs `approve`, nothing is approved on the user's behalf.

Kinds: `plan`, `destructive`, `scope`, `budget`, `mutation_budget` (bound to the PLAN.md sha256), `commit`, `push`,
`pr`, `merge`, `cleanup` (bound to the content fingerprint), `reopen:<ID>` (bound to the PLAN.md sha256), `batch` (no run: `agent.sh batch-plan` requests it; bound to the sha256 of `.agents/local/batch/SUMMARY.md`; never consumed; `agent.sh batch-cover` answers a pending `plan`, `delivery` or `mutation_budget` request as the user's while it is valid, A157), `report` (no run: `request-approval - report`; bound to the sha256 of `.agents/local/friction/latest.md`; consumed by `agent.sh friction send`, which files the anonymous friction report as a GitHub issue; see docs/concepts/metrics.md), `waive:<FINDING-ID>` (bound to `<gate record>@<sha256>#<FINDING-ID>`).

- `mutation_budget`: `test_trust.mutation_budget` is never below one mutant per criterion of PLAN `## Tests`. Freeze
  records one request when the criteria exceed the budget; after the user approves, `agent.sh raise-budget <ID> <N>`
  writes the per-run override (`.agents/runs/<ID>/mutation_budget`; `.agents/config.yaml` is not edited). The same
  command lets REVIEW_TESTS run again after a spent budget. List criteria without a claim in `scope.diff.not_mutated` with reason `budget`. The gate stays FAIL until the user waives that row once or approves a raise and the reviewer records a new result.
- `batch` (A157): one approval of one summary (`approve batch`) for the tasks in `.agents/local/batch/order.tsv`. It is valid only
  while SUMMARY.md has the hash it is bound to. `agent.sh batch-cover <ID> <KIND>` (lead only) writes an approval file marked
  `source: "batch"` and `via_batch: "<summary hash>"` for a pending request of kind `plan`, a `mutation_budget` within the cap
  (the file stores `cap:`; `raise-budget` refuses a larger N for it) or the pending step requests of the current delivery
  summary (commit, push, pr, merge, cleanup, each with its `delivery:` hash). It refuses every other kind, a task outside the
  batch (the task must be in the Order table of the approved SUMMARY.md and carry the same row, class and depends_on, in order.tsv:
  order.tsv is not part of the approved bytes), a task the approved summary shows as CRITICAL, a run classified CRITICAL (or not classified) and a FAILED or BLOCKED run, and writes nothing then.
- `reopen:<ID>` (bound to the PLAN.md sha256, accepted on a FAILED or BLOCKED run, named for that run only): the
  user's approval for `agent.sh reopen <ID>` (A152), which consumes it. `mutation_budget` is accepted on such a run
  too; when PLAN `## Tests` has more criteria than the budget, `reopen` asks both in one summary and one question
  ("raise the budget to N and reopen the run?"): the two requests carry `joint: reopen:<ID>`, so the user's one reply
  approving the reopen records both approvals, and `reopen` applies the budget itself (A154).
  After a reopen a gate that had failed reads `stale`, not `fail`: it runs again first. A fix round starts only if it
  fails again (handoff `IMPLEMENTING` is not offered before that).
- A FAILED or BLOCKED run is never delivered (no draft pull request): `deliver-plan` and `proofline deliver` refuse in
  one line, `to reopen: /proofline reopen <ID>`.
- One-command delivery: `agent.sh deliver-plan <ID>` writes `.agents/local/deliver/<ID>/SUMMARY.md` and one request
  per step (`commit`, `push`, `pr`, `merge`, `cleanup`), each carrying
  `delivery: <sha256 of the summary>`. Such a request is approved only by the delivery words (`approve delivery`,
  `I approve the delivery`, `teslimatı onaylıyorum`), never by a kind word, and the approval keeps the summary hash.
  `agent.sh deliver-step <ID> <step> [PR]` refuses unless the content fingerprint, branch, commit message, body
  and HEAD still match the summary and an unconsumed approval of that step carries its hash. The commit is exactly the
  paths the summary lists (A498): a control-plane change the plan scope does not name is left out, stays in the working
  tree and stands under the separate decisions. The commit step prints literal pathspec commands for deletions first and then
  the remaining changes. For a carried commands-only config change, the hook checks the index blob against the summary
  bound to the commit approval, and the push step checks the committed blob. The git hooks
  consume `commit` and `push`; `deliver-step` consumes the others. A `rule:<ID>`
  request is never approved by the delivery reply.

1. `agent.sh request-approval <ID> <KIND>` records the request time and binding and prints the D13 question.
   The lead relays it verbatim.
2. `agent.sh approve <ID> <KIND>` accepts the user's answer from (a model never runs it: the runtime hook denies
   it for the lead and every subagent; the runtime's prompt hook runs `agent.sh approve-pending` right after it
   stores the capture, which attempts `approve` for every open request in one process (`approve <ID> <KIND>...`: the locks and the content fingerprint once, the delivery steps in the order commit, push, pr, merge, cleanup, a refused kind does not stop the next); a terminal user may run it themselves):
   - an interactive terminal (stdin and stdout are TTYs): the typed line; or
   - the newest prompt capture `.agents/local/prompts/<session>.json`, written by a runtime hook on every
     user prompt, exactly one JSON object:
     `{"session":"<id>","time":<epoch seconds>,"sha256":"<hex sha256 of text>","text":"<prompt>"}`.
     It is accepted only when `time` is later than the request, `sha256` matches the unescaped `text`, the
     text contains an `approval.phrases` entry and a kind word, and every word of it is a phrase word, a kind word or a filler (a positive grammar, English and Turkish; A108): any other word makes the answer ambiguous, it approves nothing, the request stays pending and `next` says to ask again (`plan`, `scope`, `commit`, `push`,
     `destructive|migration|delete|drop`, `budget|round|rounds`, or the finding id), and that prompt has not
     granted the same kind before. The capture, and every approval request and approval file, must be a
     regular file (not a symlink) with one hard link, and no directory between the project root and it may
     be a symlink; otherwise `approve` and `answer` refuse every capture and the approval is not found.
   The prompt hook is transparent (A171): it records the capture first, then runs the approval step with a time budget; the output goes to `.agents/local/approve.log`; a refusal that is not simply "this reply approves nothing" is shown as one line to the lead and the user; `.approving-` markers left by a cut-off hook are cleaned on the next call. A step that meets a busy lock did nothing and is tried again: the first attempt always runs, a further one (at most three in all) only while the hook's budget leaves room for one as long as the last; each attempt waits half the lock wait for each lock it takes, one after the other (two in the main tree, up to five in a worktree); when the approval still could not be recorded (cut off, lock busy) the user is told in one line that it was NOT recorded and to send it again: nothing records it later, `next` only reports it (A210, A435). A refusal or a busy lock is shown only for a request the message meant: a kind word or a full approval sentence of the kind (`planı onaylıyorum`). An answer to a question that meets a busy lock is said in one line too (no retry), and the questions of that message that need the same busy lock are not tried (a busy lock costs one lock wait, not one per question; another worktree whose locks are free is still tried). An open request that a record made unanswerable is closed once with one line and a record `NNN-closed-<kind>.yaml` (`closed: "inapplicable"`, `because:` names the record): the run is FAILED or BLOCKED (any kind but `reopen:<ID>` and `mutation_budget`), or for `waive:<ID>` a ledger-bound waiver of that finding or a newer record of the same gate and focus that no longer holds it (a newer record that holds the id again closes nothing); it is not tried with later messages and `request-approval` no longer lists it. The closing is written only under the run's locks and decided again there (a request the lead's `request-approval` wrote meanwhile is kept); the lock is tried once, never waited for, and a busy lock leaves it to the next message (A435). The user never runs `approve` in a terminal. Every hook run's duration and every timeout reaches the run's `HOOKS.log` (never the ledger) and the friction report. The user's reply is kept in the approval file as a quote block.
3. Approvals are single-use: `freeze`/`refreeze` (plan, scope, budget), `handoff IMPLEMENTING` from PLANNED (destructive, single_step), `waive`, and the git hooks
   through `agent.sh approval-consume <ID|-> <commit|push> [FINGERPRINT [REF...]]` (exit 0 = consumed) consume them. A push approval that
   names a ref (the delivery's, and the one a CI-fix round records from it, A169) is consumed only by a push to exactly that ref.
   `-` is the no-run scope (commit, push, pr, merge, cleanup and report only, kept in `.agents/local/approvals/`).

Where approvals are required: supervised freeze (`plan`), a `destructive: yes` plan after the freeze, before
IMPLEMENT (`destructive`, any autonomy; `single_step` for a one-step migration; both bound to the frozen PLAN.md hash,
so a refreeze that changes PLAN.md returns the run to PLANNED and they are asked again), a refreeze adding scope paths (`scope`), a refreeze after the fix budget is
exhausted (`budget`), each waiver, each commit and push.
Every approval is ledgered with `answered_by: user`.

Before IMPLEMENT, `freeze` probes the packages in PLAN.md `## Dependencies` and their transitive dependencies offline (A499). A complete cache needs no download approval. The staged advisory check reports a finding before implementation or says it could not check. When a download is needed, the supervised `plan` approval or autonomous `scope` approval names and binds the packages and sources. A batch's explicit download yes allows its `plan` coverage from the listed sources only. Batch restores park on a finding, failure or unavailable audit. An ecosystem without a `restore` definition is reported as unsupported.

Refreeze lists each path that needs fresh RED/GREEN and why. A500 carries worker evidence for unaffected paths after a mechanically attributable storage edit or a single criterion edit, only when every changed Behavior, Data, Tests and criterion line names its target as `path` or `path:symbol` and the file holds the symbol. Criterion references and their Tests bullets can extend the reset. Any doubt resets every path. The QA rebind and gate bindings still apply to the amended contract.

An additions-only `## Dependencies` refreeze that proves every declaration against the task's manifest diff can retain SECRETS (A492). The old scan fingerprint, the refreeze fingerprint and the current tree must agree, and the other freeze bindings and scope must agree. The scanner reads changed file bytes. SECURITY, dependency focuses, QA, VERIFY and the plan and review gates require results bound to the amended contract.

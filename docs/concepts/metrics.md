# Metrics and cost

This page explains what proofline records about the cost of a run (time, runtime-reported tokens, turns, retries, tool calls), the exact record format, and how `proofline insights` reads it. It is for users who want to see what a run cost and for contributors who read or extend the records.

The control plane records what each run and each specialist step cost, locally and best effort.
Everything lives in `.agents/local/metrics/` (git-ignored); `metrics: off` in `.agents/config.yaml`
disables all of it. A metrics failure never blocks a command.

Three files:

- `tools.jsonl` — one record per recorded specialist step: how many tool calls the step made and how many bytes of
  tool results entered its context (A235, see "Tool calls and result bytes" below).
- `history.tsv` — one flat line per recorded specialist step and per finished run
  (`time task role runtime model duration_s outcome`). Kept for simple readers.
- `records.jsonl` — versioned records, one JSON object per line. This is the schema consumed by
  `proofline insights` (see below).

## Who writes a record

The control plane, from its own state and the runtime's structured output; no model-written text is copied into a
record. `dispatch` records come from the lead's `dispatch.sh` call by convention: `agent.sh metrics-dispatch` is a
lead-only command, but `AGENT_ROLE` is a declared claim, so the trust is the same as for `ledger-note`.

| `kind` | Written by | When |
|---|---|---|
| `dispatch` | `dispatch.sh` through `agent.sh metrics-dispatch`; the SubagentStop hook for a resumed specialist (A351) | one per `dispatch.sh` call once its first attempt has started (submitted, failed, timeout, blocked, needs_input), and one with result `resumed` (duration only, no tokens) for a resumed specialist that stopped without a new `submit`; a call that exits on a usage error before any attempt writes none |
| `step` | `agent.sh` (`submit` / `record`) | one per recorded specialist result |
| `run` | `agent.sh` (`handoff DONE`, `terminate`) | once when the run ends |
| `lead` | `agent.sh` (`handoff DONE`, `terminate`) | once when the run ends, when the lead's Claude Code session log is found and holds message usage (A363): `role` is `lead`, the tokens are what the session spent since the previous record of that log; a Codex lead and a log without usage write none |

## Record schema (`proofline.metrics/1`)

Every record has exactly these keys, in this order. A key that does not apply to the record kind, or whose value
the control plane did not observe, is `null`. The `schema` value changes when a key is renamed, removed or changes
meaning; adding a key keeps the version number only if existing keys are untouched and the new key is last.

| Key | Type | Meaning |
|---|---|---|
| `schema` | string | always `proofline.metrics/1` |
| `kind` | string | `dispatch`, `step`, `run` or `lead` |
| `time` | string | UTC ISO-8601 time the record was written |
| `task` | string | run id (`[A-Za-z0-9_-]+`) |
| `role` | string or null | role (`reviewer`, `implementer`, ...); `lead` for `run` |
| `focus` | string or null | focus of the step (`rules`, `rules+tests`, ...) |
| `gate` | string or null | gate the role/focus belongs to (`REVIEW_RULES`, `SECURITY`, ...); null when none |
| `runtime` | string or null | `claude`, `codex` or a configured command-template runtime; for a failed-over dispatch, the runtime of the last attempt |
| `model` | string or null | model of the (last) decision |
| `duration_s` | integer or null | wall-clock seconds: `dispatch` = the whole `dispatch.sh` call including retries (after a failover: from the failover on, the failed attempt has its own `failover` record, A392); `step` = decision to recorded result; `run` = first ledger entry to end |
| `tokens_in` | integer, `"unavailable"` or null | `"unavailable"` (A411): a Codex `dispatch` record, whose runtime reports no input and output split; the reason is in `tokens_unavailable`. Otherwise `input_tokens` plus `cache_creation_input_tokens` of the run's own `usage` (not one turn of its `iterations`). Excludes cache-read tokens. A `step` record of a Claude subagent gets it from the subagent's session log (one count per message id) |
| `tokens_out` | integer, `"unavailable"` or null | `output_tokens` the runtime reported (Claude: the run's own `usage`; a subagent step: its session log); `"unavailable"` as for `tokens_in` |
| `tokens_total` | integer or null | total the runtime reported (Codex; the number after its `tokens used` line, in any local format such as 285.242 or 285,242), or `tokens_in + tokens_out` when both were reported |
| `turns` | integer or null | `num_turns` the runtime reported, summed over attempts |
| `retries` | integer or null | `dispatch` only: extra attempts of this dispatch (resubmission after no valid submission, or a failover re-run). `0` = first attempt succeeded or failed outright |
| `delegations` | integer or null | `run` only: number of specialist decisions (`decisions/NNN-*.decision`) in the run, i.e. delegated steps including repeats |
| `tokens_unavailable` | string | added by A411, the very last key, present only when `tokens_in` or `tokens_out` is `"unavailable"`: `codex_exec_reports_only_a_total` (the `tokens used` total is in `tokens_total`), `codex_log_reports_no_token_count` (the attempt stopped before any count, for example at the usage limit) or `command_template_output_not_read` |
| `class` | string or null | after `scope_paths` (the last key before A411's `tokens_unavailable`), added in 0.0.186: the classification of a `run` record (`TRIVIAL` to `CRITICAL`); present only on `run` records (absent on `dispatch` and `step` records and on older ones); the plan approval forecast reads it |
| `fix_rounds` | integer or null | `run` only: failing fix rounds used (`fix_rounds_used`) |
| `result` | string or null | `dispatch`: `submitted`, `failed`, `timeout`, `needs_input` or `blocked`, or `failover` for the attempt an automatic failover replaced (A392: its runtime, model, duration and the tokens and turns it reported; the step's own record follows); `step`: the recorded result lowercased (`pass`, `fail`, `done`, `blocked`, `needs_input`, ...) with the gate in `gate`; `run`: `done`, `failed` or `blocked` |

Example (one line each, wrapped here):

```json
{"schema":"proofline.metrics/1","kind":"dispatch","time":"2026-10-13T16:23:43Z","task":"ABC-1","role":"reviewer","focus":"rules","gate":"REVIEW_RULES","runtime":"claude","model":"sonnet","duration_s":212,"tokens_in":18420,"tokens_out":3105,"tokens_total":21525,"turns":6,"retries":0,"delegations":null,"fix_rounds":null,"result":"submitted"}
{"schema":"proofline.metrics/1","kind":"step","time":"2026-10-13T16:23:44Z","task":"ABC-1","role":"reviewer","focus":"rules","gate":"REVIEW_RULES","runtime":"claude","model":"sonnet","duration_s":215,"tokens_in":null,"tokens_out":null,"tokens_total":null,"turns":null,"retries":null,"delegations":null,"fix_rounds":null,"result":"pass"}
{"schema":"proofline.metrics/1","kind":"run","time":"2026-10-13T16:40:02Z","task":"ABC-1","role":"lead","focus":null,"gate":null,"runtime":"claude","model":null,"duration_s":1810,"tokens_in":null,"tokens_out":null,"tokens_total":null,"turns":null,"retries":null,"delegations":7,"fix_rounds":1,"result":"done"}
```

Join `dispatch` and `step` records of the same `task`, `role` and `focus` by order and time; the `dispatch`
record carries cost, the `step` record carries the gate verdict.

## Rules

- **Tokens and turns are never estimated.** Claude's `--output-format json` result (`usage`, `num_turns`) and Codex's
  `tokens used` trailer (the last non-empty lines of the log, after the final message when the log ends with it) are read when present. Numbers are never carried across runtimes: after a failover the record holds the last runtime's own, and the attempt that failed (a Codex reviewer at `reason=limit`, for example) gets a `dispatch` record of its own with `result: failover` and its own numbers; the ledger's `failover` note names the same cost (`failed_duration_s`, `failed_tokens_in`, `failed_tokens_out`, `failed_tokens_total`, `failed_turns`, `null` when the runtime reported none) (A392); a Codex attempt has `failed_tokens_in=unavailable failed_tokens_out=unavailable failed_tokens_unavailable=<reason>` (A411). Readers sum only integers: `"unavailable"` counts as not reported. A runtime that reports nothing (a command-template runtime, a
  crashed process, a runtime version without the field) leaves the keys `null`, except a Codex record's `tokens_in` and `tokens_out`, which say `"unavailable"` and why (A411). `null` is not zero: sum only the
  non-null values and report how many records had none.
- **No free text.** Findings, prompts, results and file paths are never written. Identifier strings (task, role,
  focus, gate, runtime, model, result) are reduced to the characters `[A-Za-z0-9._+:-]`, so a record holds short
  identifiers and numbers only. This limits what can leak; it is not a secret scanner. The directory is
  git-ignored (`.agents/local/`) and `proofline clean` removes it.
- **Time and runtime are real (A200).** A step's duration is its working time (`PROOFLINE_DISPATCH_START`, set by `dispatch.sh`), so a resumed agent does not
  inflate it, the runtime label is the runtime the step ran on, and Codex tokens are read from the log whatever the final message looked like.
- **Evidence archive (A200).** `cleanup` and `worktree-remove` put a compressed copy of a run's records under `.agents/local/archive/<ID>/` (git-ignored) before
  they delete them; `archive.keep` in `config.yaml` (default 10, 0 turns it off) is the number of runs kept, and the deletion is refused when archiving fails. The archive leaves out `scratch/` (build copies and working files of the roles) and images and videos under `reviews/` (screenshots) (A417): `ARCHIVE_LIST` of `core/tarlite.mjs` is the one list the writer and the `retro` reader agree on, and the ledger is never left out. On Windows the kept entries are first copied into a private folder that `tar` archives whole, because the Windows `tar` cannot open a non-ASCII file name given in a list (A422); a failed archive names what `tar` said. Gates read the live run folder, never the archive.
- **`metrics: off`** writes neither file, from the control plane or the dispatcher. Existing files are left alone.
- **Metrics never change a decision.** The execution policy (`cli exec-policy` of the Node core) does not read them (A80):
  routing stays a pure function of class, tier, profile, role and signals, and quality and security rules cannot be
  traded for cost.

## Tool calls and result bytes (`tools.jsonl`, A235)

`records.jsonl` has no tool data and its format does not change (ADR D3). The control plane writes one more file,
`.agents/local/metrics/tools.jsonl`, with one `kind: step` record per recorded specialist result (the same moment as the
`step` record of `records.jsonl`: `submit` / `record`). It is built from the runtime's own session log, the transcript whose path is
line 1 of `.agents/local/submissions/<token>.started` (the file the token counts already come from); for a Codex worker, its rollout log (see "Codex" below). No model-written text is copied, except the start of a shell command the hook refused (`refused`, A416).

| Key | Type | Meaning |
|---|---|---|
| `schema` | string | always `proofline.tools/1` |
| `kind` | string | `step`, or `lead` (the lead's own session, A258, below) |
| `time` | string | UTC ISO-8601 time the record was written |
| `task`, `role`, `focus`, `gate`, `runtime` | string or null | as in `records.jsonl` (reduced to `[A-Za-z0-9._+:-]`) |
| `log` | string | `ok`, or why the counts are null: `no-log` (the runtime keeps no log the control plane reads: a command-template runtime, a path that is not a `.jsonl` file), `unreadable`, `malformed` (a line that is not JSON) |
| `calls` | integer or null | tool calls in the log at the time of the record (a `tool_use` of an assistant entry; a repeated id counts once) |
| `result_bytes` | integer or null | UTF-8 bytes of the text of the tool results that came back (images and other non-text blocks count 0) |
| `denied` | integer or null | calls whose result is the hook's refusal (`PreToolUse:<Tool> hook error ...`): a call spent and answered with a rule, so a wasted round trip |
| `denials` | object or null | A363: the refused calls (`denied`) counted by the class of the refusal text, `{"<class>": n}`: at most 8 classes (keys in byte order), the rest summed as `other`. A class is the fixed prose of the hook's reason (at most 8 plain lower-case words and a decision number, at most 64 characters); the bracketed command, anything in quotes, back ticks or parentheses and every word that is not plain lower-case letters are dropped, so no tool input, path or secret is recorded. A refusal with no text left is `no-reason` |
| `refused` | array or null | A416 (issue 410 AC-4): the shell commands the hook refused (Claude `Bash`, Codex `exec`/`local_shell`), the last 16 of the log, each cut to its first 120 characters, so a later change of a rule can be replayed against real refusals. Only a refused call's command is kept (never an allowed one, a tool result or another tool's input); before the cut, the value of an assignment, option or header whose name holds token, secret, password, auth, key, cookie or credential, the word after `Bearer`/`Basic`/`Digest`, URL userinfo (`://user:pw@`), the value of `-u user:pass`, `sshpass -p x` and an attached `-p<value>`, and every run of 32 or more letters, digits and `+/=_-` are replaced by `***`, and control characters become spaces. The file stays under `.agents/local/` (never committed); a credential the masking does not recognise can still land there. `[]` when nothing was refused |
| `by_tool` | object or null | per tool name (reduced; at most 40 names, the rest summed as `other`; keys in byte order): `{"calls": n, "bytes": n}` |
| `reason` | string or null | last key (A255); null when `log` is `ok` or `no-log`. Why a log is `unreadable` or `malformed`: `read-error`, `too-large`, `not-a-file`, `line-too-long`, `bad-line`, `no-events`; for Codex also `no-session-id`, `no-codex-home`, `no-rollout` (the log was not found) |

A session log is cumulative: a subagent that is resumed goes on writing into the same file, and the lead's log holds every run of the session. The tokens of a `step` record of `records.jsonl` (and of the `lead` record) are therefore what the log gained since the previous record of the same log (A363; two numbers per log in `.agents/local/metrics/cumulative/`), so one resumed agent is counted once.

Read the limits before using it: the log is read while the session still runs, so the record counts up to the call that submitted (that call's own result
is not in it), a last half-written line is ignored, and a worker that submits twice (the first was rejected) is counted at its recorded submission only.
A Claude subagent's log holds that subagent only; the lead's own session is a record of its own (below, A258). Counts are never estimated: a log that
cannot be read gives `null` and a `log` value that says so, never `0`; a log over 128 MiB is not read (`unreadable`), and `submit` still succeeds. Every string is cut to 64 characters after the reduction (a tool name included), so one line stays under about 5 KB. `metrics: off` writes nothing.

### Codex (A255)

A Codex worker has no hook that writes a `.started` file, and the dispatcher does not record the rollout path, but the command a Codex model runs (`agent.sh submit`) has `CODEX_THREAD_ID`
(the session id, A211). `submit` therefore looks for `rollout-<local time>-<session id>.jsonl` under `$CODEX_HOME/sessions` (else `$HOME/.codex/sessions`, which is where the dispatcher puts a Codex worker's
home), in the day folders of today and the 3 days before (local and UTC day). The id must be a UUID and the name is matched exactly in a listing, so nothing from a file or an
argument is ever used as a path; a symbolic link is not followed. The log is read line by line (a line over 32 MiB or a log over 128 MiB is `unreadable`). Counted: a `response_item` of type
`function_call`, `custom_tool_call`, `local_shell_call` or `tool_search_call` with a `call_id` is a call (once per id); the first `*_output` item with that id is its result, in UTF-8 bytes of its text. A result that
holds `blocked by PreToolUse hook` in its first 300 characters is a refused call. Limits: Codex runs nearly every command as the tool `exec` (or `wait`), so `by_tool` says little about what the commands were; a
call of another kind without a `call_id` (a web search) is not counted; a session older than 3 days at `submit`, a missing session id (a Codex lead started some other way) or a moved `CODEX_HOME`
gives `unreadable` with the `reason`, never a count; the format was checked on codex-cli 0.163 to 0.167 logs (163 logs on the maintainer's machine, all read, none malformed).

### The lead's own session (A258)

When a run ends (`handoff <ID> DONE`, `terminate`), the control plane appends ONE more record to `tools.jsonl`: `kind: lead`, `role: lead`, the same keys as a step record plus a last key `session` (the session id, a UUID or null). It is a snapshot of the lead's own session log taken at that moment: for Claude, `<CLAUDE_CONFIG_DIR or $HOME/.claude>/projects/<project folder>/<CLAUDE_CODE_SESSION_ID>.jsonl` (the project folder is the working directory with every character outside `[A-Za-z0-9]` replaced by `-`; this tree, the main tree and the working directory are tried); for Codex, the rollout found by `CODEX_THREAD_ID` as above. The session id must be a UUID (so it cannot carry a path), a symbolic link or a non-regular file is refused, nothing outside the runtime's own folder is read, a log over 128 MiB is not read, and nothing of the log is copied. If the log cannot be found or read the record says `unreadable` (or `malformed`) with a `reason` (`no-session-id`, `no-claude-home`, `no-transcript`, `not-a-file`, `too-large`, `bad-line`, ...) and null counts, never zero. `proofline insights` counts one session once (its best snapshot, under the task of that snapshot) and shows it as the role `lead`. Limits: calls after `handoff DONE` (delivery, CI) are in no snapshot; a session that runs several tasks (night mode) is counted once, under the task of its last snapshot; a lead session that started in another working directory than this tree or the main tree is not found (`no-transcript`).

### One COMPLEX end-to-end measurement (A259)

The tool-call economy work (A235, A255 to A258) was measured once end to end: the repository's COMPLEX e2e task run with real agents on v0.0.68 and on v0.0.91, the transcripts read with the same `core/toolstats.mjs` for both. It is n = 1 per version with different final states, so it reports numbers and caveats, not a saving; see A259 in `docs/decisions.md`. To repeat it: `node tests/e2e/run.mjs COMPLEX claude --keep` on each checkout, then `proofline insights` in the kept project (AFTER only: `tools.jsonl` exists since 0.0.69 (A235), but `insights` reads it only since 0.0.88 (A255); the before run was read from its transcripts instead).

## Reading it: `proofline insights`

`proofline insights [--run <ID>] [--json]` prints a report from `records.jsonl` and, per run, `LEDGER.log`, the
gate records and the recorded results the ledger binds. It is read-only: it never changes a rule, skill, config
file, ledger or metrics file, and it never applies its own suggestions (A89). It works from a read-only checkout.

**Cost.** One row per run, one per role and model, one per model, and totals: duration, runtime-reported tokens,
retries, and (from the `run` record) delegations and fix rounds. Tokens are shown as in, out and total, because a
Codex-style record carries only `tokens_total` (in and out null) while a Claude-style record carries all three; the
total is never derived from in and out here. A token cell is the sum of the recorded values only.
`n/a` means none was recorded; `6000 (2/3)` means two of three dispatches reported. A null is never shown as zero and
nothing is estimated. Durations of `dispatch` records (cost of a call, retries included) and of `run` records (the
whole run) are different measures and are reported separately, never added together. If a task has more than one
`run` record (a retried write), only the first counts and the report says how many were ignored. Blank lines are
skipped silently; a non-JSON line and a record of another `schema` are counted and named separately.

**Recurring failures.** A pattern needs at least two occurrences; each is printed with its count, the run ids and a
plain-language suggestion:

| Pattern | Source | Counted when |
|---|---|---|
| `repeated-finding` | gate records bound in the ledger | the same blocking finding (same gate, same file, identical text after whitespace is collapsed) appears in two or more gate records, across fix rounds or runs. Line numbers are ignored; similar but different text is a different finding; `info` findings are not counted |
| `gate-fail` | ledger `gate:<GATE>:fail` | the same gate failed two or more times |
| `scope` | gate findings | blocking findings whose text names a scope violation (out of scope, outside the frozen scope, unmapped path), two or more |
| `unsupported` | recorded results | the same line naming `UNSUPPORTED` appears in two or more recorded results |
| `approval` | ledger `approval-request` and `approval` | per run and kind, a request was made at least twice and was granted fewer times than asked |

Limits, stated in the report: a refused command (a blocked scope check, a rejected approval phrase) leaves no
ledger entry, so scope and approval patterns come from what findings and request/grant rows state, not from every
attempt. `scope` is a text match on findings, a judged signal, not a measurement. Gate records and results count
only when a ledger row binds them, as in the control plane itself. `metrics: off` writes no records, so the cost
part reports "no metrics recorded"; the failure part still reads the ledgers.

`--json` prints the same data as one object, `proofline.insights/1`.

**Tool calls (A255).** The TOOL CALLS section reads `.agents/local/metrics/tools.jsonl` (only what the control plane wrote; no model text) and shows, per role, per run and overall: jobs, calls per job,
result bytes per job, the sums, calls refused by a hook, and the top tools (the role table is the measurement table of A235). Jobs whose log was not readable are counted apart and their counts
are `n/a` (`12 (2/3)` = two of three jobs had a log); a record of another schema, a corrupt line, a line over 64 KiB and a file over 200000 lines are counted and named, never fatal, and the file is read in chunks
(line count and line size are bounded; the report itself grows with the number of distinct roles, runs and tools, and a file that is not a regular file is not opened). `--run` limits it to one run; `--json` has the same rows under `tools` (`null` when there is no file).

**Estimate calibration (A202).** `proofline insights` ends with a CALIBRATION section: for each size S/M/L with at least 3 finished tasks, the median minutes,
tokens and scope paths from the metrics records (which now carry `size` and `scope_paths`). It is a suggestion for the task-author's size estimate and changes nothing.

**Context size and archives (A202).** `core/contextsize.mjs` (`proofline-core.mjs cli context-size`, shown by `doctor` and `insights`) measures the bytes that load automatically (AGENTS.md block, SessionStart text,
entry skill, each role's skill and agent). `tests/context/budget.tsv` bounds them and `tests/core/contextsize.test.mjs` runs on every pull request; raising a bound needs a
`Context-budget-change:` line. `agent.sh rules list|report|tally` proposes merging duplicate or contradicting rules and removing rules no review cited, against `rules.budget_bytes`;
nothing changes without your approval. `validate-wiki.mjs --archive-log` moves old wiki log entries to `log-archive.md` (nothing is deleted), and finished tasks are read by title and
status only. Every `docs/decisions.md` lookup is a grep, not a full read.

## Reading many runs: `proofline retro` (A370)

`proofline retro [<batch-id|run-id>] [--since YYYY-MM-DD] [--json] [--full]` is the report a retro analyst used to build by hand from run archives, ledgers, `records.jsonl`, `tools.jsonl` and `batch/*.tsv`. It is read-only and prints counts only: no score, no verdict, no excerpt of any record (a word of a record is printed only when the control plane writes it: a gate, friction kind, approval kind, class, role or outcome from a fixed list, a denial class whose every word is one of the hook's own words (`DENIAL_WORDS`), printed with spaces; any other word prints as `other`, so a token-like text in a ledger detail cannot reach the report; run ids are the folder names).

- **Sources.** The ledger of a run is the live `.agents/runs/<ID>/LEDGER.log` (also under `.agents/local/worktrees/*/`), else the newest `.agents/local/archive/<ID>/*.tar.gz`. An archive is read IN PROCESS and streamed (`core/tarlite.mjs`: a worker thread reads it in 64 KiB chunks through zlib and a minimal ustar parser that holds only the current header and the wanted ledger, A417; no `tar` program, no extraction, nothing written): an entry whose name is absolute, has a `..` segment or a backslash, and every entry that is not a plain file (a link, a device), is counted as refused and never used. Limits: an archive over 512 MiB, one that inflates past 2 GiB (a bomb; a bound of time, memory does not grow with the archive), more than 20000 entries, a wanted entry over 8 MiB and more than 32 MiB of wanted entries together are not read and are listed with the reason (GH-48 of a real project: 143,917,070 bytes, 182 MB inflated, was `archive-too-large` under the former whole-file read of 32 MiB); an archive with a missing end marker or a partial last block is `truncated` and not used.
- **Per run:** task time (first to last ledger event), first pass, rework and the rest after the last gate (cut at the `handoff:IMPLEMENTING fix_round=N` and `REOPEN` rows; user waits sit inside those windows and are listed apart), agent minutes and tokens per role from `records.jsonl`, fix rounds and reopens from the ledger, gates run and which gates re-ran after which fix round, user waits (a question to its answer, an approval request to its approval), questions and approvals by kind, hook denials by class from `tools.jsonl`, friction notes and the workarounds the control plane saw, blocked records, the PR of `batch/merged.tsv` and whether CI was recorded, and parked tasks.
- **Tokens.** `step` and `lead` records (a resumed agent was counted once by the log delta, A363); a `dispatch` record only for a role that has no step tokens, so one step is never summed twice. `n/m records` says how many of the rows carried a number; a role with none reads `not recorded`.
- **Minutes per gate (A378).** The `duration_s` of the agent records that name a gate (the `gate` and `focus` fields of `records.jsonl`; step records first, a dispatch record only for a gate with no step duration, a resumed dispatch added), per gate and summed over the runs; a risk focus is listed apart (`REVIEW_RULES:contract`). The ledger has no start row of a gate, so its wall time is never derived, and a gate the ledger names without a timed record reads `not recorded`. A duration over a day (86400 s) is not a step time and reads `not recorded` too.
- **Approvals and status blocks (A378).** The ledger `approval` rows are counted by source (`prompt_capture`, `tty`, `batch`, `delivery_ci_fix`); the `answered by the user` number counts `answered_by=user`, which every approval row the control plane writes carries, so it equals the granted count. `.agents/local/approve.log` gives per run the approval steps of the prompt hook (recorded, not recorded, kinds, the `approval recorded` lines by source), the steps stopped by the hook budget and the first-to-last minutes; lines that name no run (a step of a request outside any run, `target=-`; a stop of the main tree; a multi-segment report, one per summary line, its `multi: not recorded:` and `runs: not recorded:` (A410) continuation lines are not reports) are counted apart. `.agents/local/status-block.log` gives per run the failed status block updates by event and their first-to-last minutes; a sent update writes no line, so updates sent are `not recorded`. Both logs are read from the main tree's `.agents/local/`, not from a run folder, so a run archive holds neither. One exception: when the prompt hook's session runs inside a run worktree, its own stop line (`approval step stopped after ...`) goes to that worktree's `.agents/local/approve.log`, which retro does not read. approve.log keeps its last 200 lines once it passes 400. At most 20000 lines of each log are read; the rest are counted under `not read`. A line is matched against the forms the control plane writes and only the run id, kind, source and event from the fixed lists are kept: any other line is counted under `not read` and no part of a line is printed. A log that is not there reads `not recorded (not present)`.
- **Resumed runs.** A section lists a resumed agent that stopped without a new `submit` (the `resumed` dispatch record of A351: minutes only, no tokens) and each ledger `REOPEN`.
- **Not read.** A missing or damaged archive, an unreadable or oversized file, a line that is not JSON or is of another schema, a ledger line outside the grammar and a run with no ledger are listed under `not read (listed, never guessed)`; a number that cannot be derived says `not recorded`.
- **Output.** The text report follows the output cap (`output_cap_bytes`, default 6000): the run table and the sections come first, and one line `...N more bytes: proofline retro ... --full` names what was cut; `--full` and `--json` (`proofline.retro/1`) are never cut. A batch id is the 12 hex digits of `proofline batch`; a run id selects one run; `--since` keeps runs whose first ledger event (else first record) is on or after that day, UTC.
- **Who.** It is a terminal command like `insights` (no role gate of `agent.sh`, no new role); the lead runs it as `proofline retro`.

## Friction report and calibration (A149)

**Friction report.** When a run ends (`handoff DONE`, `terminate`), `agent.sh friction report` builds
`.agents/local/friction/latest.md` (and one file per run, `.agents/local/friction/<run id>.md`, so a later run does not replace an earlier run's report) from the run's `LEDGER.log`, its `HOOKS.log` (the hook timings; they are not ledger lines) and `records.jsonl`: how many times the user was
asked (questions plus approval requests; an answer counts as the user's when the prompt hook recorded it, `answered_by=user`), failed gates and blocked steps per gate and role, runtime failovers and
dispatch timeouts, fix rounds (the `handoff:IMPLEMENTING fix_round=N` rows of the ledger, as the completion report counts them, A410; not the run record's `fix_rounds`, which a waiver or reopen lowers) and delegated steps, run duration, and tokens (sums of the reported values only,
`n/a` when none). It holds counts and controlled identifiers only: no run id, no path, no name, no free text.
A scrub check refuses to write it when a line has a character outside a small set or mentions the project
directory, the repository user, the repository email or `$USER`. `agent.sh friction show [ID]` prints the latest report, or the one of that run. `friction report` takes no text: text on its stdin is refused with the command that records a note, `agent.sh friction-note <ID> proofline_bug` (A437).

Sending is never automatic. `agent.sh friction issue-cmd` prints the `gh issue create` command a send would run.
`agent.sh request-approval - report` asks the user; only after their `report` approval (bound to the sha256 of the
report, single use) does `agent.sh friction send` run that command. A report edited after the request needs a new
approval.

**Calibration.** `agent.sh calibrate` prints suggestions only: `test_trust.mutation_budget` against the largest
criteria count of the plans on disk, `dispatch.timeout_seconds` against the slowest dispatch and recorded timeouts,
and `review.max_fix_rounds` when two or more runs used all of it. It never edits a file.

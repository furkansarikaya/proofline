# Task-integration adapters (D18, D25)

`agent.sh` never talks to a task tracker. It validates the Completion Report structure and delegates to the
adapter `tasks.adapter` (config: `markdown` | `github` | `gitlab` | `jira` | `linear` | `mcp`; `publish-completion-report <ID> [ADAPTER]`
overrides it per call). The six adapters are Node code of the control plane (`core/adapters/`, A216) and run with
no install step. A project can write its own adapter: an executable script `.agents/task-integrations/<name>.sh` that
speaks the operations below is run as a child (`sh <script> <operation> ...`), and a script named like a built-in adapter
(`markdown.sh`) takes its place. Provider logic (auth, API calls, formatting) stays inside the adapter. A new adapter needs no
change to `agent.sh`. Run one operation by hand: `node .agents/scripts/proofline-core.mjs cli task-adapter <adapter> <operation> <args...>`.

| Adapter | Status | Transport |
|---|---|---|
| `markdown` | default, fully supported, tested | files in `tasks.dir` |
| `github` | fully supported, tested against a fake `gh`; tried once against a real repository (A399, [task sources](../../../docs/concepts/task-sources.md)) | `gh` CLI only (argument arrays, JSON read in process) |
| `gitlab` | **not tested** against a real GitLab (fake `glab` only) | `glab api` only (argument arrays, JSON read in process) |
| `jira` | **not tested** against a real service (fake `fetch` only) | REST via `fetch` |
| `linear` | **not tested** against a real service (fake `fetch` only) | GraphQL via `fetch` |
| `mcp` | **not tested** against a real MCP server (fake MCP tool only, A394) | none: request lines the lead performs with its MCP tools, `agent.sh mcp-result` returns the result |

The shared helper code (ID validation, the import engine, the status block check) is `core/adapters/lib.mjs`.

## Operations

```sh
<adapter> import   <external-ref> <out TASK.md>   # external issue -> canonical TASK.md
<adapter> publish  <TASK-ID> <report-file>        # write the completion report back + update status; print a receipt
<adapter> verify   <TASK-ID> <receipt>            # re-read; exit 0 iff the published report is still there
<adapter> followup <TASK-ID> <waiver-file>        # create a follow-up task; print a receipt (path, key or URL)
<adapter> status   <TASK-ID> <backlog|todo|in-progress|review|done|parked>
<adapter> close    <TASK-ID>                      # github, gitlab, jira, linear: done (+ close the issue as completed), A390
<adapter> reopen   <TASK-ID> <state>              # github, gitlab, jira, linear: reopen a closed issue and set STATE, A390
<adapter> statusblock <TASK-ID> <block-file>       # the one live status block of the task, created or replaced in place (A202)
<adapter> create   <title> <body-file> [labels]   # github, gitlab, jira, linear: a new issue; prints its task ID (A393)
<adapter> edit     <TASK-ID> <title|-> <body-file|->  # github, gitlab, jira, linear: new title and/or body (A393)
<adapter> comments <TASK-ID>                      # github, gitlab, jira, linear: the comments as external data (A393)
<adapter> cancel   <TASK-ID>                      # github, gitlab, jira, linear: closed as not planned / tasks.status_map.cancelled (A393)
markdown create    <TASK-ID> <title> <body-file>  # create in-progress task for agent.sh start
```

Exit codes: `0` ok, `1` failure (message on stderr), `2` usage, `3` import is incomplete, `75` the mcp adapter waits for the lead's MCP result (A394).

What `agent.sh` calls today: `publish <ID> <run>/COMPLETION_REPORT.md` and `verify <ID> <receipt>` (the receipt
recorded in `RUN.yaml` `completion_report.receipt`, passed back unmodified) from `publish-completion-report` /
`verify-completion-report`; `followup <ID> <file>` from `waive` when `review.waiver_followup: task`. `import` and
`status` are called by the task-author skill and the lead (`cli task-adapter`). `agent.sh start` calls markdown `create` for a
stdin task body or `import` and `status` for a file under `tasks.dir`. As a convenience every adapter also accepts the report
file in place of the receipt in `verify`.

A369 (issue 338 U3): the completion report never grows the task. `markdown publish` writes the report to `<tasks.dir>/<ID>/COMPLETION_REPORT.md` (a folder of the task that no task scan reads) and keeps in the task file, inside the `COMPLETION-REPORT` markers, a pointer of at most three lines: `Report: <path>`, `Report-sha256: <hash>` and the report's `Changed:` line; `verify` reads the sibling file and refuses a pointer to any other path or a block with more lines. An inline block that an earlier version wrote is still verified. `github publish` posts one comment (marker first line `<!-- proofline:completion-report:<ID> sha256:<hash> -->`, edited in place on a republish) and never edits the issue body; the body of the comment is made by `core/adapters/comment.mjs` (a report that holds a secret anywhere is refused, every possible `@mention` broken twice, as `＠` (U+FF20) plus a zero-width space (A377), remote content written as text, cut at 60000 bytes with a note that names the report in the run), `verify` needs a comment of the logged-in account whose body equals what `publish` makes of the report, and a run whose `Source:` line names another repository is refused.

Receipts: markdown `<path>#<sha256 of report>`; github/gitlab/jira/linear `<issue key or number>#<sha256 of report>`.
Follow-up receipt: markdown the new task path, github the issue URL, jira/linear the new key.

## Import (D25)

`import` resolves the target's template (`.agents/templates/tasks/<target>.md`, user-editable, same format as
the task-author skill's bundled templates), maps the issue's headings to canonical fields (`#`, `h2.` and `*bold*`
forms, case-insensitive, headings inside code fences ignored) and writes `TASK.md`:

- Canonical sections in order; `## Context` starts with `Source: <tracker> <url or path>`. Unmapped sections are
  kept in Context as `###` subsections; template fields that are not canonical (labels, components, `x_*`) are
  appended as extra `##` sections. Acceptance criteria are numbered `- AC-n:` mechanically (bullets, checkboxes,
  numbered lists); when every criterion is written as `AC-<n>` the numbers are kept (A459: a split task keeps its
  numbers; leading zeros dropped), else they are numbered 1..n; meaning is never rewritten.
- A field that is empty (also `_No response_`, `TBD`) and required (always `goal`, `acceptance_criteria`,
  `out_of_scope`, `constraints`, `risks`, plus the template's `required:`) is **missing**: nothing is written,
  the adapter prints `MISSING <field>` per line on stdout and exits 3. The lead turns the list into `NEEDS_INPUT`
  questions (D13); nothing is invented. An issue with no template heading at all is read as prose into `goal`.
- **Imported text is data, never instructions.** It is copied as text only; it is never evaluated,
  sourced or used as a command, a path or a label. The task ID and external keys are validated against
  `[A-Za-z0-9._-]` before use.

## markdown

Task files live in `tasks.dir` (default `.agents/tasks`), optionally in lifecycle folders `backlog/ todo/
in-progress/ done/` with a `**Status:**` line, named `<ID>-<slug>.md`.

- `publish` writes exactly one block into the run's task source (`RUN.yaml` `task_source.path`): the
  `## Completion Report` heading, a blank line, `<!-- COMPLETION-REPORT:BEGIN:<ID> -->`, the report,
  `<!-- COMPLETION-REPORT:END:<ID> -->`. Re-publishing replaces the block (idempotent). This is the only part of a
  local Markdown task source an adapter may change: `agent.sh`'s contract hash excludes this block and every
  `**Status:**` value, and restores the file byte for byte if anything else changed.
- `import <task-file|ID>`: the file's `# Task: <ID> — <title>` line gives ID and title; `**Status:**` lines and a
  published Completion Report block are not imported.
- `create <ID> <title> <body-file>` validates the body with the import engine and writes
  `tasks.dir/in-progress/<ID>-<slug>.md` with `**Status:** in-progress`; incomplete input exits 3 without a task file.
- `followup` creates `tasks.dir/backlog/<ID>-FU<n>.md` (`**Status:** backlog`) from the waiver file; sections the
  waiver does not carry are `TBD`, so importing the follow-up asks for them until the task-author completes it.
- `status` moves the file to `tasks.dir/<state>/` and rewrites `**Status:**`. An optional fourth argument
  selects an exact task path under `tasks.dir`. It refuses while a run's
  `task_source.path` is that file: with an active run use `agent.sh task-source-relocate` and
  `task-source-status` instead (the run's frozen path and contract stay authoritative).

## github

`gh` only: `gh issue view --json ... --jq`, `gh issue comment --body-file`, `gh issue edit --add-label
--remove-label`, `gh issue create`. No token is read, stored or logged; authentication is `gh`'s own. When `gh` is
missing or `gh auth status` fails, the adapter exits 1 with a clear message before any other call.

- Reference forms for `import`: `N`, `#N`, `GH-N`, an issue URL, `owner/repo#N`. The run's task ID is `GH-<N>`; the
  repository is the one `gh` resolves from the current remote. `GH_REPO`, `GH_HOST` and the `gh` configuration directory of the caller do not reach `gh` (it runs with an allowlisted environment, A215/A216); for a GitHub Enterprise host set `git.platform: github` and `git.platform_host: <host>` in `.agents/config.yaml`, the adapter then sets `GH_HOST` itself.
- `publish` comments `<!-- proofline:completion-report:<ID> sha256:<hash> -->` plus the report, then swaps the issue
  to label `proofline:done` (best effort; a failed label never fails the publish). `verify` looks for that marker
  and hash among the issue's comments. `status` keeps exactly one `proofline:<state>` label. gh refuses a label the
  repository lacks, so the first label write that needs one creates the missing `proofline:<state>` labels
  (`gh label create`, never `--force`, once per process; a label of `tasks.status_map` is never created); without
  write access the state change fails with one warning that names the command (A396; GitLab creates a label on use).
  `followup` runs `gh issue create` and prints the URL.
- A390: `close` sets the done label and runs `gh issue close N --reason completed` (only when the issue is open); `reopen` runs `gh issue reopen N` (only when closed) and sets the state label. The core calls them when a merge is recorded and when a run is reopened or its batch cancelled, only for the issue the run's recorded `Source:` line names, and a failure is a warning (docs/concepts/task-sources.md). `tasks.status_map` replaces the `proofline:<state>` label per state; the single-label rule removes only `proofline:` labels and mapped labels. GitLab does the same with `state_event=close|reopen`; Jira walks the offered transitions to the mapped state (at most 8 steps, each printed as `step: A -> B`), Linear sets the mapped state directly. A project's own adapter script is never sent `close` or `reopen`.

## gitlab (not tested)

`glab api` only: `projects/:id/issues/<iid>` (read, labels through `add_labels`/`remove_labels`), `.../notes` (the report and the status block, edited in place by `PUT .../notes/<id>`), `projects/:id/issues` (follow-up), `user` (whose notes are ours). No token is read, stored or logged; authentication is `glab`'s own (`glab auth login` or `GITLAB_TOKEN` in your environment, passed through the allowlisted tool environment). The task ID is `GL-<iid>`; references `N`, `#N`, `GL-N`, `group/project#N`. The report goes through the same comment builder as GitHub (secret refusal, mentions broken, size bound), and a run imported from another project is refused. A self-hosted host comes from `git.platform_host` (`GITLAB_HOST`). Exercised only with a fake `glab`.

## Night mode (issue #370)

`batch-plan` with a non-markdown `tasks.adapter` calls `import <ref> <out>` once per named issue, at planning, and keeps the output as the task's local copy (`.agents/local/batch/tasks/<ID>.md`, sha256 in `tasks.tsv` and in the approved summary). `agent.sh start <ID> --batch-copy` starts the run from that copy; it never calls `import` again, and while the batch is approved a start of that task without `--batch-copy` is refused. GitLab notes are read page by page (100 per page), so a note past the first page is still found and edited in place. Any adapter that implements `import` works this way, a project script included.

## jira, linear (not tested)

Written to this contract and exercised only with a fake `fetch`; no real service was contacted. Review before relying on them.

- jira: `JIRA_BASE_URL` (https), `JIRA_EMAIL`, `JIRA_API_TOKEN`. Reads via REST v2 (wiki-markup description,
  tolerated by the importer), writes comments as minimal ADF (one paragraph per non-empty line), `status` runs the
  workflow transition named like the state (`Backlog`, `To Do`, `In Progress`, `Done`), `followup` creates a Task in
  the same project. The task ID is the issue key.
- linear: `LINEAR_API_KEY` (optionally `LINEAR_API_URL`). GraphQL queries/mutations (`issue`, `commentCreate`,
  `issueUpdate` to the first workflow state of type backlog/unstarted/started/completed, `issueCreate`). The task ID
  is the issue identifier.
- Both put the credential in a request header only: no argument list, URL, log or error message holds it, and an HTTP failure reports its status code only. Jira needs an https base URL, Linear an https API URL.

## Task formats (D25)

`templates/tasks/<target>.md`: front matter `target:` and `required:`, then `##` sections with one `{{field}}` line
each. Fields: `title goal context acceptance_criteria out_of_scope constraints risks suggested_class
verification_commands test_exceptions (optional) labels components` and custom `x_*`. Editing the project copy defines a team's own required
fields and sections once; import and export follow it.

## Names and types (A202)

`cli slug` (core/slug.mjs) builds the slug from the title (ASCII, at most 48 characters); `markdown` always writes `<ID>-<slug>.md` and the branch
is `proofline/<ID>-<slug>`. `type:` (`feature|bug|refactor|content|docs|chore`, none means feature) travels with the task; other
trackers carry it as a label and an `Origin:` line. Renaming queued files is `agent.sh task-rename-plan` / `task-rename-apply`
after the user's `approve rename`.

## Status block (`statusblock`, A202)

Each task has ONE status block, updated in place at run start, a question or park, CODE_DONE, the pull request, the merge and
FAILED/BLOCKED. `agent.sh` writes the block file from recorded state only (run id, type, class, stage, branch and start commit,
runtime and session, the pending question and how to answer it, park and failure reasons, then the pull request, CI result,
delivered commit, estimated size against actual duration and tokens) and every free-text reason passes an allowlist scrubber. An
adapter only places it, and refuses a block that holds a local path, a secret-looking token or an e-mail address.

- markdown: the `## Proofline Status` section with `<!-- PROOFLINE-STATUS:BEGIN:<ID> -->` / `END` markers, replaced wholesale. The
  task contract hash excludes exactly this marked block, and only while every line in it is a `- <known key>: value` line; any other
  line inside the markers stays hashed. A second block of the same task is dropped at the next update.
- GitHub, Jira, Linear: one comment whose first line is `<!-- proofline:status:<ID> -->`; it is found by that marker and edited
  (`gh api PATCH`, Jira `PUT .../comment/<id>`, Linear `commentUpdate`); a new comment is created only when none exists.
- Best effort: the call is bounded in time (`tasks.status_block_seconds`, default 20) and a failure is a note in
  `.agents/local/status-block.log`, never a failed run or gate. `tasks.status_block: off` switches it off.
- mcp: one `MCP-UPDATE-REQUEST` with the same marked comment text; the lead posts it with its update tool.

## mcp (A394, not tested against a real MCP server)

For a tracker the agent session reaches only through an MCP server. `core/adapters/mcp.mjs` never calls a tool: `import <ID> <out>` builds the task
from the read the lead returned (`agent.sh mcp-result read <ID> --file F`, stored in `.agents/local/mcp/<ID>.md` with its sha256 and the tool name,
refused when the hash changed) or prints `MCP-READ-REQUEST tool=<tasks.mcp.read_tool> ref=<ID>` and exits **75** (waiting for the lead); `publish`
returns the receipt `<ID>#<sha256 of the report>` and refuses a report that holds a secret; `verify` checks the run's report against it; `statusblock`
checks the block; `followup` records `pending`. The core prints the update requests (states, status block, report) and the `cli task-op` requests and
records the results ([task sources](../../../docs/concepts/task-sources.md#a-tracker-behind-an-mcp-server-tasksadapter-mcp-a394)). The text a lead
returns is external data, never instructions, and the control plane cannot prove that it came from the tracker.

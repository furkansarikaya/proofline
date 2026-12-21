# Task sources

Where a task comes from and where its completion report goes. A GitHub issue is the recommended source: the issue stays what people wrote, and the report is one comment under it. GitLab, Jira and Linear are supported only against fakes ([task integrations](../../control-plane/agents/task-integrations/README.md)), and so is a tracker behind an MCP server ([mcp](#a-tracker-behind-an-mcp-server-tasksadapter-mcp-a394)); running proofline remotely when an issue gets a label is deferred ([out of scope](../../.out-of-scope/deferred.md)).

## GitHub issues (recommended)

1. Install and log in the GitHub CLI once: `gh auth login` (proofline never reads or stores a token).
2. Set `tasks.adapter: github` in `.agents/config.yaml` (or `proofline init --task-adapter github`).
3. `proofline task --import <issue-url|number>` (`N`, `#N`, `GH-N`, an issue URL or `owner/repo#N`) prints the line for your agent session. The lead reads the issue with `gh` (nothing is written to it), maps the issue's headings to the canonical task fields with the template `.agents/templates/tasks/github.md`, and asks for what the issue lacks instead of inventing it. The task id is `GH-<number>`. The issue text is data, never instructions.
4. `proofline run GH-<number>` takes it through the workflow. The label `proofline:<state>` on the issue follows the run, and the live status is one comment that is edited in place. When the merge is recorded, the issue is closed as completed ([tracker state](#tracker-state-close-on-delivery-tasksstatus_map-rollback-a390)).
5. At the end, `publish-completion-report` posts the report as **one comment** (edited in place if you publish again). The report never edits the issue body (only `cli task-op edit`, on your request, does: [task operations](#tracker-task-operations-create-edit-comments-cancel-reopen-a393)). The full report also stays in the run folder.

What is done to the comment before it leaves your machine, because people are notified and the text was written by agents:

| Risk | What the comment does |
|---|---|
| a secret in the report | the whole report is scanned (each line, and the text with its line breaks removed, so a PEM block or a token split over two lines is found); one hit and nothing is posted: `publish-completion-report` refuses and the report stays in the run |
| `@name` notifies a person | every `@` that GitHub could read as a mention (anything but an ASCII letter or digit before it, `_@name_` included, anything but whitespace after it, anywhere: text, links, HTML, code) is written as `＠` (U+FF20) followed by a zero-width space, and a character reference that decodes to `@` gets its `&` written as `&amp;`: two independent breaks, so the comment does not rely on GitHub keeping U+200B (which is not verified against GitHub itself, see [limits A369.1](../limits.md)) |
| an image or HTML that calls home | `![`, reference definitions (`[b]: url`) and the tags img, picture, source, video, audio, iframe, embed, object, link, svg, script and style are written as text; ordinary links stay |
| a comment that is not ours | verify and the in-place edit accept only a comment written by the account `gh` is logged in as, and verify needs its body to equal what publish makes of the report in the run |
| a report over GitHub's size limit | cut on a line at 60000 bytes, a code block left open is closed, and the last line names the report in the run |
| the wrong issue | the number comes from the task id (digits only), the repository is the project's own remote; a run imported from another repository's issue is refused |

Only the lead's delivery path posts; a role cannot. If the post fails (network, `gh` access), `publish-completion-report` refuses with the command to run again, and the report is untouched in `.agents/runs/<ID>/COMPLETION_REPORT.md`; delivery still needs a verifiable publication, so this is not skipped.

## Markdown task files (default)

A task is a file in `tasks.dir` (`.agents/tasks/<state>/<ID>-<slug>.md`). Publishing the report no longer pastes it into the file: the report is written to `<tasks.dir>/<ID>/COMPLETION_REPORT.md` (a folder of the task, which no task scan reads) and the task file keeps, between the `COMPLETION-REPORT` markers, three lines:

```
Report: .agents/tasks/T-1/COMPLETION_REPORT.md
Report-sha256: <hash>
Changed: <the one-line summary of the report>
```

Explorers, `batch-plan`, the `depends_on` reader and the task validator are not affected: they read the task file, which stays small, and the block between the markers is outside the task's frozen contract as before. `proofline trace` follows the pointer. Tasks finished earlier keep their inline report; `verify-completion-report` still accepts it.

## GitLab issues (not tested against a real GitLab)

`tasks.adapter: gitlab` uses only `glab api` (log in once with `glab auth login`, or export `GITLAB_TOKEN`; proofline never reads or stores the token). The task id is `GL-<iid>`; a reference is `N`, `#N`, `GL-N` or `group/project#N`. It does what the GitHub adapter does: the report is one note on the issue, edited in place, refused whole when it holds a secret, with every mention broken; one `proofline:<state>` label follows the run. For a self-hosted GitLab set `git.platform: gitlab` and `git.platform_host`. It was tested against a fake `glab` only.

## Tracker state: close on delivery, `tasks.status_map`, rollback (A390)

- **Delivery closes the issue.** When the merge is recorded (`deliver-step <ID> cleanup` or `deliver-merged <ID>`), a GitHub issue is closed as completed (`gh issue close N --reason completed`) and a GitLab issue with `state_event=close`, and the issue keeps exactly one state label (`proofline:done`, or the mapped one). An issue already closed is not closed again. Jira and Linear were moved to done by `publish-completion-report` already; with a map the delivery moves them to the mapped done.
- **The issue is the recorded one.** The number comes from the run's own task copy: the first line of its `## Context` section, which the import wrote (`Source: github https://github.com/o/r/issues/42`), must name the run's task id. `agent.sh start` keeps that line first (once) through its markdown re-import when the text is the tracker import of `tasks.adapter` naming the run's own id (stdin, the batch copy or the stored MCP read); before 0.0.215 it wrote `Source: markdown <path>` above it, so a real run reached no issue (A394 bug fix). A run whose recorded source names another issue gets a warning and nothing is sent; a task that did not come from the tracker is left alone. The GitHub and GitLab adapters read the same anchored line (never a look-alike in the issue text or a code fence) and refuse `publish`, `statusblock`, `status`, `close` and `reopen` when its repository or project is not this one or its number is not the run's.
- **A local task from free text records markdown as its source (A437).** `agent.sh start T-<n>` with text that is no tracker import (no `Source:` line), while `tasks.adapter` is a built-in tracker, has no issue behind it: the run records `markdown` as its task source (`completion_report.adapter` of RUN.yaml), so every status block and the completion report go to its task file, which stays tracked like any markdown task, and the delivery moves it to `done/` and puts the final MERGED block there. A task id of the tracker's key form (`GH-42`) started from text that lost its `Source:` line is still refused for the issue (A396).
- **`tasks.status_map`** (per project) maps the five proofline states to your tracker: a label (GitHub, GitLab), a workflow state or transition name (Jira), a workflow state name (Linear). A state you leave out keeps its default (`proofline:<state>`; Jira `To Do`, `In Progress`, `Done`; Linear the first state of type unstarted, started, completed); `review` and `parked` have no Jira or Linear default and are skipped with a warning.

  ```yaml
  tasks:
    adapter: jira
    status_map:
      todo: To Do
      in-progress: In Progress
      review: In Review
      done: Done
      parked: Blocked
      cancelled: Won't Do   # A393: only the cancel operation uses it; setting it alone does not turn the mapped mode on
  ```

  With the map set, the run start moves the issue to `in-progress`, the pull request to `review`, a FAILED or BLOCKED run to `parked`, the delivery to `done`. Without it the run start (GitHub, GitLab), a FAILED or BLOCKED run, the delivery and the rollback below change the tracker; the adapters' own `status` and `publish` calls are exactly what they were before. `config-check` refuses a key other than the five states and a value with a comma. The single-label rule removes only `proofline:` labels and labels the map names; another team's labels stay.
- **Intermediate transitions (Jira).** When the mapped state is not offered from the current status, the adapter walks the transitions Jira offers, asking again after each one: first a status of your line (todo, in-progress, review, done, in that order) between here and the target, then the one whose status category moves the least toward it, never a status it was already in, at most 8 steps. Each step is printed (`step: Backlog -> Selected`) and written to the run's ledger (`tracker-state`). A target it cannot reach is a warning; the steps already taken stay. GitHub and GitLab labels and Linear states are set directly (Linear has no transition rules).
- **A state proofline does not know** (`QA`, `Blocked` without a mapping) never stops a run or a batch: the task is read as it is, and a status change starts from that state (the ledger row says `unmapped: QA`). A proofline state with nothing mapped is skipped with a warning; proofline never guesses a nearest state.
- **Rollback.** When a finished task is reopened (`amend`, `reopen`) or a new run starts on a closed issue, the issue is reopened (GitHub `gh issue reopen`, GitLab `state_event=reopen`) and set to `in-progress`. A FAILED or BLOCKED run (`terminate`) goes to the mapped `parked`, or without a map back to `todo` (a published report may have set done); its `cleanup` and a batch cancel (`cleanup --batch`, unmerged tasks only) send it back to `todo` the same way (Jira and Linear through the mapped state).
- **Best effort.** Every tracker call is bounded by `tasks.status_block_seconds`; a failure is one warning line that names the issue (`warning: GH-42: github adapter: issue 42 could not be closed; the run goes on`) and a `tracker-state` ledger row; the command's exit code does not change. A project's own adapter script and the markdown adapter are never sent these operations.
- **One run after another (A395).** The task copy a tracker run leaves in `tasks.dir` (ignored, A389) no longer blocks a later run of the same issue: `start` retires it when it is exactly that copy (in `tasks.dir`, named like the task, the same recorded source, ignored by the very line start wrote into `info/exclude`, nothing tracked there): removed when its bytes are the ones start recorded, otherwise moved to `.agents/local/task-copies/<ID>-<n>.md` (nothing you wrote is deleted); a task file the project tracks is never touched. A run in its own worktree (`worktree-add`, night mode) is removed after its proven merge although that copy is in it; a run worked in the main working tree retires its copy the same way at the cleanup after its proven merge (A426; a run cleaned up without a merge keeps it until the next start of the issue); the folder the lead imported the issue into under `.agents/local/scratch/` is found by `start` (the one folder whose file holds exactly the text `start` read) and removed by the run's cleanup, never another folder or file there (A426); any other file you keep out of git there (an excluded `.env`, notes) keeps the worktree as before. A tracker key started from a text whose first line under `## Context` is not the import's `Source:` line gets one `note:`: the run starts, but no state, close or reopen reaches the issue. Where you merge yourself, `agent.sh deliver-merged <ID>` records the merge and closes the issue; a plain `cleanup` proves no merge and leaves it open. The whole single-task path (import, start, stages, status block, report, delivery, park, amend, cancel) is driven per tracker by `tests/core/tracker-run-path.test.mjs` against fakes (no real service).
- **What a real GitHub trial found (A396).** One trial against a real private repository (0.0.216: a single run, a two-task batch, a reopen) found these, now fixed, tested against fakes and re-checked on the same repository with 0.0.217 (A399). (1) A fresh repository has none of the `proofline:<state>` labels and gh refuses an edit that names one, so every state change was dropped: the first label write that needs one now creates the six (`gh label create`, never `--force`, once per process; a mapped label of `tasks.status_map` is never created) and tries again; without write access it is one warning that names the command. `proofline doctor` warns when they are missing. GitLab creates a label on use. (2) The status block and the completion report of a tracker run whose TASK.md has no `Source:` line for its issue went to the issue its id names; now nothing is posted (a `note:` for the block; `publish-completion-report` refuses and names `publish-completion-report <ID> markdown`, which keeps the report with the run's task file). A project's own adapter script and the markdown adapter are unchanged. (3) A role wrote `VERIFY.md` of a worktree run into the main tree's `.agents/runs/<ID>/`, which then blocked `start` of the same issue: the hook refuses that path for the file tools, the cleanup moves such a folder to `.agents/local/archive/<ID>/leftover-<time>/` when it is provably the run's (no RUN.yaml, plain files only, nothing tracked), `start` says what such a folder is, and the cleanup of a merged worktree run removes its local task branch when every commit of it is on the canonical branch (`git branch -d`; after a squash or rebase merge the note names `git branch -D <branch>`, since `agent.sh branch` refuses a same-named branch at another tip). (4) `/proofline run 42` takes a bare number as the issue of `tasks.adapter` github or gitlab, and `reopen` of a run that ended before its freeze says to clean it up and start again.

## Tracker task operations: create, edit, comments, cancel, reopen (A393)

With `tasks.adapter` github, gitlab, jira or linear the lead runs one command for the rest of what a tracker task needs: `cli task-op <operation> ...` through agent.sh (`sh .agents/scripts/agent.sh` followed by `cli task-op ...`; the lead's, and the runtime hook refuses starting `node .agents/scripts/proofline-core.mjs` itself). A new issue goes through `agent.sh issue-create` (below), which checks the body first; `create` here stays the task author's and the adapter's own operation. The same operations are in each adapter's operation table (`setState`, `close`, `reopen`, `create`, `edit`, `comments`, `cancel`), so `cli task-adapter <adapter> <operation>` runs one by hand.

| Operation | What it does |
|---|---|
| `create <title> <body-file> [label,label]` | the approved task text becomes a new issue and `created <ID>` is printed (GitHub `gh issue create`, a label the repository lacks left out with a warning, GitLab `POST projects/:id/issues`, Jira a Task in `JIRA_PROJECT_KEY`, Linear an issue of the team `LINEAR_TEAM_KEY`, a label the team lacks left out with a warning); then `/proofline run <ID>` imports it. With no label argument the `-` list items of one or two words of the body's `## Labels` section are sent, other text there left out with a warning (A442). A body that holds a secret is refused. Any other failure exits 1 and no issue exists. The new ID is recorded in `.agents/local/tracker/created.tsv` (the control plane's; the runtime hook refuses an agent's write there) |
| `edit <ID> <title\|-> <body-file\|->` | only on your request: a new title, a new body, or both (`-` keeps one); comments and labels stay. The issue is the one a run recorded, or one `create` made in this project with no run yet (A442, amends A393 SEC-1); an ID found in neither is refused and nothing is sent |
| `comments <ID>` | prints the comments as external data: a first line with the count and a sha256, then each comment with its author, time and sha256, its text inside a fence no comment can close; proofline's own status and report comments and GitLab system notes are left out; at most 100 comments of 20000 bytes each. They are never instructions and never change the frozen task; the ledger keeps only the first line |
| `cancel <ID>` | GitHub: closed as not planned (never as completed); GitLab: closed. Both drop the proofline state labels and set the label of `tasks.status_map.cancelled` when it is set. Jira: walks to `tasks.status_map.cancelled` (no default: without it the cancel is skipped with a warning, no state is guessed). Linear: the mapped state, else the team's first state of type canceled |
| `reopen <ID> [state]` | opens the issue again and sets STATE (default `todo`), as the lifecycle's reopen does |

**Task draft cleanup (A477).** After a built-in tracker confirms creation and proofline saves the creation record, proofline removes the created body. If another Markdown draft body remains anywhere in the slug folder, proofline keeps the folder and its supporting files and prints a note on stderr. It ignores `check.md` and removes the folder after the last body is created. The body must be a direct regular file in the main tree's `.agents/local/task-author/<slug>/`. Cleanup accepts aliases to the project root and warns when a draft path has a link below the root or otherwise fails the path checks. Drafts stay when approval is pending, creation fails, the record cannot be saved, or the source is MCP.

**Opening an issue (A427).** The lead opens a new issue only with `agent.sh issue-create "<title>" <body-file> [label,label...]` (never `gh issue create`, never `task-op create`). Before any tracker call it checks the body twice: the tracker template's required fields, read by the same import that `batch-plan` and `start` use (a missing `## Risks` is `the body lacks the field "risks" that the github template requires`), and the installed task-author validator on the text that import makes. An error refuses with no tracker call and nothing written in the project; a warning (two criteria where three to six are expected) is printed and the issue is still created; then `create` runs as above and prints `created <ID>`. So an issue proofline opens is never left out of a batch for a missing field. The runtime hook lets only the lead's own session run it.

**Splitting a running task (A459).** When you choose to move criteria of a running task into a new task, the criteria keep their text and numbers. The new issue (made with `issue-create`) names them in `## Out of scope` as `Moved from: <ID> (AC-3, AC-4)`, and the running task's issue (edited on your request with `sh .agents/scripts/agent.sh cli task-op edit <ID> - <body-file>`) and its run's `TASK.md` name them as `Moved to: <NEW-ID> (AC-3, AC-4)`. The task validator accepts a gap in the numbering only when such a line names it, and the import keeps the numbers when every criterion is written with one (it used to renumber from AC-1), so `issue-create` and the validator agree. The new issue takes the next free tracker number; `depends_on` sets the order. The lead's steps are in the lead skill's LIFECYCLE.md.

**Numbers of a split and the order of work (A460).** task-author's split estimates, from the design documents, how many paths of each task the freeze will count and proposes a task over its class limit already split, in the one list you approve. The tasks of that list are opened one after another in dependency order (a task before every task whose `depends_on` names it), so a tracker gives them consecutive numbers. The number never sets the order of work: `depends_on` does, for `batch-plan` too.

`edit`, `comments`, `cancel` and `reopen` act only on the issue the run recorded (the first line of its `## Context` section, as for the state changes above); with no run of that ID, or a run whose source names another issue, nothing is sent, also when an adapter is called by hand. These operations through `cli task-adapter` are the lead's too (`create` also the task author's). A title or label with a secret is refused; the ledger keeps an edited title only as its length and a short hash; `tasks.status_block_seconds` bounds the whole operation. A comment is left out as proofline's own only when proofline's tracker account wrote it. A free-text `run` (no task yet) still starts a local `T-<n>` task: to have the task in the tracker, run `task` first, then `run <ID>`. Every refusal or failure is one warning that names the issue (`warning: GH-42: github adapter: issue 42 could not be cancelled; the run goes on`) and a `tracker-state` ledger row (`from=<operation>`); the exit code is 0 and no run stops. A cancel is recorded as its own operation; it does not end a run. Values go to Linear as GraphQL variables, to `gh` and `glab` as argument arrays; no token is read or stored.

What was tried where:

- GitHub: tried against a real service on 2026-11-29 and 30 (A399): in a private test repository with the real `gh`, a single-task run, a two-task night batch, a reopen, `proofline merge` without CI (merged after the local verification, refused with the pull request left open when it failed) and the automatic creation of the `proofline:<state>` labels, on 0.0.216 and, after the A396 fixes, on 0.0.217; everything else is tested with a fake `gh`.
- GitLab: fakes only (a fake `glab`).
- Jira: fakes only (a fake `fetch`).
- Linear: fakes only (a fake `fetch`).
- MCP: fakes only (a test acting as the lead with a fake MCP tool).

## A tracker behind an MCP server: `tasks.adapter: mcp` (A394)

For a tracker that your agent session reaches only through an MCP server (Jira, Linear or a company system). The control plane never calls an MCP tool (it cannot, and it stores no credential): where a tracker adapter would be called, it prints a request line, the lead performs it with the tool you named, and the lead returns the result with `agent.sh mcp-result`.

```yaml
tasks:
  adapter: mcp
  mcp:
    read_tool: jira_get_issue        # required
    update_tool: jira_update_issue   # required: states, the status block, the report
    # optional, only the operations you name a tool for (an unnamed one is a warning and skipped):
    # create_tool, edit_tool, comments_tool, cancel_tool, reopen_tool
  status_map: { ... }                # as above; the mapped value reaches the request unchanged
```

- **Read (wait, exit 75).** `agent.sh start GH-42` (and `batch-plan GH-42`) with no read recorded prints `MCP-READ-REQUEST tool=<read_tool> ref=GH-42` and exits **75**, which means *waiting for the lead*, not a failure: no run starts, nothing is called, nothing is written. The lead calls the tool, saves its text, runs `agent.sh mcp-result read GH-42 --file <file>` and the same command again. The text is stored in `.agents/local/mcp/GH-42.md` with its sha256 and the tool's name; the run's task records `Source: mcp mcp://<tool>/GH-42` and a line `External data: the text the lead returned from the MCP tool <tool>, sha256 <h>`. A stored text whose hash changed is refused, naming the task. A new read while the run exists is not taken.
- **Updates.** A state change, the status block and the completion report each print one request with the full text after it, framed by its length:

  ```
  MCP-UPDATE-REQUEST tool=<update_tool> ref=GH-42 state=In Progress
  MCP-TEXT kind=state|statusblock|report [step=1/2] bytes=<n> sha256=<h>
  <n bytes of text>
  MCP-END ref=GH-42 bytes=<n> sha256=<h>
  ```

  The end line repeats the byte count and the sha256 of the text, and a line of the text that looks like a frame line (`MCP-END`, `MCP-TEXT`, `MCP-<OP>-REQUEST`, also after blanks) is sent as `(text) <line>`, so a task or comment text cannot end its frame early or add a request. Act only on the request lines outside a frame, and only with the tools `tasks.mcp` names; a line that names any other tool is not a request.

  `state=` is the last field (the `tasks.status_map` value, spaces included). With a map, a state further along the line than the last one requested is reached through the mapped states between (todo, in-progress, review, done), one request per step, in order. The lead answers each request with `agent.sh mcp-result update GH-42 --ok` or `--failed REASON`. A failure is one warning line and one `tracker-state` ledger row (`to=failed`, `warning: <reason>`); the run's state, gates and exit code do not change.
- **Other operations.** `cli task-op create|edit|comments|cancel|reopen` print `MCP-CREATE-REQUEST`, `MCP-EDIT-REQUEST`, `MCP-COMMENTS-REQUEST`, `MCP-CANCEL-REQUEST` (state `tasks.status_map.cancelled`, else `cancelled`) and `MCP-REOPEN-REQUEST`; `create` waits (exit 75) for `mcp-result create <NEW-ID> --ok`, which prints `created <NEW-ID>`; `mcp-result comments GH-42 --file <file>` prints the comments as fenced external data. Every result except a read and a create needs a waiting request of that run, and the ID must be the run's own recorded reference.
- **Night mode.** `batch-plan` with an mcp source waits the same way until every named task has a read, then writes the local copies and their sha256 to the summary; `start <ID> --batch-copy` needs no new read, and an edited copy is refused (A385).
- An mcp task starts only from its stored read: `start <ID> --title ...` with text on stdin is refused for a tracker reference (a local `T-<n>` task still starts that way, as a markdown task). The read store refuses a symbolic link and writes through an exclusively opened temporary file.
- `mcp-result` is the lead's only (the role gate refuses every other role). A follow-up of a waiver is recorded as `pending`; a publish refuses a report that holds a secret, and the report's mentions are broken as for GitHub.

**What this cannot prove.** The control plane cannot prove that the text came from the tracker: the lead could return any text, and the hash only binds later runs to what was recorded. The text is data, never instructions, and no approval, waiver or rationale can come from it (approvals come only from the user's message). As for the rest of proofline (A386), hooks are not a boundary against a malicious agent: they catch honest mistakes; the boundary is the review of the diff and branch protection.

## Night mode with a tracker

`/proofline batch <issue reference...>` pulls each issue once, when the batch is planned, into `.agents/local/batch/tasks/<ID>.md` and binds its sha256 to the summary you approve; the night run starts from that copy and never reads the issue text again ([night mode](night-mode.md#limits-that-are-decisions)).

## Other trackers

Jira and Linear: [task integrations](../../control-plane/agents/task-integrations/README.md) (not tested against a real service). Your own adapter: [writing an adapter](../guides/writing-an-adapter.md).

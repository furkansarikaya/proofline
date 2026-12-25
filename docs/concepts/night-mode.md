# Night mode

This page explains night mode: how one approval covers several tasks, what it does not cover, how the batch runs and resumes, and where its limits are. It is for users who want to start a batch before leaving the computer.

Night mode (`/proofline batch <ID...|all>`, A157) works through several tasks with one approval, in the SAME session : the
lead runs a task, delivers it, and only when it is merged goes on to the next. There is no background process and no headless
session. This page holds the detail; the README keeps the short form. The mechanics are in [workflow](workflow.md#night-mode), the
hook rules around it in [enforcement layers](enforcement-layers.md), and every decision in [decisions](../decisions.md).

## The summary and the approval

`/proofline batch <ID...|all>` orders the listed tasks by `depends_on` and shows one summary: the order, what the approval
covers, what it does not, the tasks left out (CRITICAL or unclassified tasks, and tasks that depend on them) and the reminder
that the computer must stay awake and the session open. Your one reply "approve batch" is bound to that summary (its sha256) and
stands in for the plan approval, the delivery approval (commit, push, pull request, merge only when CI is green and every gate
passed, cleanup) and a mutation budget raise up to `batch.mutation_budget_cap`, for the tasks in the table and nothing else.

Pre-flight (A200). Before the approval the summary asks, task by task and with lettered options, the questions a plan would otherwise raise at freeze, where
they parked tasks overnight: the path-limit split (content and document paths do not count, a file with code does; of the names a task writes in backticks only repository paths count, never a page address such as a URL, `//host/x`, `example.com/page` or a route like `/login` that is no file of the repository, nor a build output that git ignores such as `dist/app.js`; issue 370), `tdd_exemption` for document paths, new
dependencies (asked only when the task text adds, installs or upgrades one; words that rule one out, such as "No new dependency" or "without new packages", are not read as one, A412), criteria that cannot be measured, the reason for a class. Answer in your own words ("Q1 a, Q2 b", "do not split", "all recommended"); the runtime
records the answers from your captured message (`agent.sh batch-answer`, read back with `batch-answers`) and they are applied when each plan freezes. The questions are asked in writing only (issue 420: the option picker of A381 is gone). Your reply "reject" to the batch approval (or "reject batch" beside other requests) closes the request with a record that names your reply, and a new `batch-plan` closes an earlier request you have not answered (superseded by the new batch id); a closed request is not listed in later questions and is never approved. A split
answer is capped at the ceiling the summary showed, new dependencies stay unapproved (the task parks), an exemption or class answer only adds a freeze note. When
`commands.build` or `commands.test` is empty the summary proposes the commands that `proofline doctor --commands` proved, and approving the batch covers writing
them (`doctor --apply-commands`); nothing unproven is written. An empty `commands.lint` is told on its own lines (`lint commands: <none set>; proposal: ...` and a WARNING); `commands.lint: none` says on purpose that the project has no lint and silences the warning, and the same warning is printed at the freeze of a batch task (A366: a warning, never a refusal). A task with 1 or 2, or more than 6, acceptance criteria gets a `WARNING:` line under `## Acceptance criteria count (A377)` (the rule of `validate-task.mjs`; a warning only, nothing is asked or refused, and a batch of tasks with 3 to 6 criteria has no such section). The summary also lists the findings that other runs on this machine recorded outside the batch's tasks
and the DESIGN.md pattern justifications nobody approved yet ("Expected known issues and rationales"); one answer ("Q<n> b", never "all recommended") accepts the
whole list for this batch only: a listed finding stops no task of the batch that does not touch its file, and a listed rationale is approved with
`agent.sh batch-cover <ID> rationale:<pattern>` when its run asks. SECRETS and SECURITY findings are never listed or accepted this way. The summary also lists the standing approvals in force (A361, gates.md: a rationale or a pre-existing waiver you approved earlier with the word `standing`, carried while its line or file content is unchanged) and a carried rationale is not offered again; "revoke <rule>" removes one. A task waits for every task it depends on and for an earlier unmerged task that names the same
code path, and the lead delivers each task itself and goes on to the next one (it does not stop at CODE_DONE).

Test exceptions (A285). A task file may carry a `## Test exceptions` section (`- wait|budget|measure: <target> -- <reason>`). The summary lists every such line under
"Test exceptions declared by the tasks" (the section is there only when a task declares one; a batch without one has the summary it always had), per task, with the sha256 of its exact bytes and the line written out character by character (invisible characters as
`\u{..}`), and your "approve batch" accepts exactly those lines. In the task's run, a line of the plan's `## Test exceptions` clears a finding only if it is one of
them, byte for byte; a line the lead adds later, changes or mimics clears nothing, the finding stays blocking, and `batch-status` reports "exception not approved:
stays blocking" for that task. A summary edited by hand, an approval of a previous batch and a task outside the batch accept nothing.

Proposed exceptions (A294). The task author may propose, in advance, the exceptions it can foresee a task's plan will need (a real process signal, a wait for a real browser, a measurement of a slow external thing that no injected clock or event can replace), each with a one-line reason and the full repo-relative path as its target, never as a blanket. The task validator refuses a malformed line, a line over 1000 bytes and more than 50 lines. A proposal is an agent's text, not your approval: only your "approve batch" accepts it, and an exception nobody proposed still parks the task.

A project with no CI check on pull requests can still run a batch (A180). The summary carries a WARNING with the ready
`/proofline task Add a GitHub Actions workflow ...` line, and each pull request is merged only after the project's build and test
commands pass in a clean copy of its commit; the pull request then says "verified locally, no CI". The batch needs a platform
proofline can merge on (GitHub with gh, GitLab with glab, Azure DevOps with az); on another host the lead stops at the pull request
for you to merge.

## Running the batch, in this session

After "approve batch" the lead works in dependency order, one task at a time:

1. `agent.sh batch-next` prints the batch's state from files (a digest) and the next action. The lead calls it before every
   task, so after a context compaction or a restart it continues at the right place.
2. `run`: a worktree for the task (below), then the task through the normal workflow. At an approval request of kind plan or
   mutation budget the lead calls `agent.sh batch-cover <ID> <kind>`.
3. `deliver`: the whole delivery; its approval is covered by `batch-cover <ID> delivery`. The next task starts only when the
   pull request is merged (a record in `merged.tsv`).
4. `ci`: after a merge `agent.sh batch-ci <ID>` checks the CI run of the merge commit itself, not the latest run. Red, still running
   after `batch.ci_wait_minutes`, or no run within `batch.ci_appear_minutes` stops the batch.

An amendment that only adds existing test files to the plan's `## Sibling tests` is covered by a summary planned since A403 (it lists
this class under "What the approval covers"); a summary approved before keeps its old meaning. A waiver, any other scope expansion, a dependency outside the download decision, a reopen, a destructive data change, a rule promotion, sending the friction
report and a new fix-round budget are never covered: the lead records the question (`agent.sh ask`), the task is parked, the tasks
that depend on it are skipped and the next independent task goes on. A red CI after the pull request is open is a CI-fix round
(at most 2 attempts, same pull request branch); when that stops with its question the task is parked.

The knowledge step never parks a task and never asks where a note should go (A291). In a task of the approved batch (the user
approved the current summary and the summary's own task table lists the task; a CRITICAL task is not covered), `agent.sh
knowledge-done <ID>` with no knowledge page records the safe default: nothing is written under `docs/` or into skills or rules, and
the state is `not_applicable` with a `batch default (A291)` reason. What the script would have asked the user instead becomes a line
`Suggestion to the user (knowledge): ...` in the task's completion report (Facts block) and in `batch-status`: a missing note, and a
finding kind that repeated across runs and could become a project rule (the promotion needs your approval and is never requested or
done in a batch). You decide afterwards. A run outside the approved batch is asked as before.

`batch-next` is read-only and derives everything from records: `merged.tsv`, the task runs, their questions and approval requests,
`ci.tsv` and `state.tsv` (parks the lead made itself with `agent.sh batch-park`). An answered question or a reopened run un-parks a
task by itself.

## Keep the computer awake and the session open

The batch lives in the session. It stops when the session closes, a usage limit is hit or the computer sleeps. Plug the computer in
and keep the lid open (closing the lid sleeps most machines whatever an inhibitor says). On macOS the session offers to start
`caffeinate -i -w <the session's pid>` (`agent.sh batch-awake`), which keeps the Mac awake for exactly the life of the session and
ends with it; on Linux `systemd-inhibit` is held the same way. Where neither exists the lead says so plainly. The first `batch-next`
of an approved batch with no inhibitor prints a line `awake: nothing keeps the computer awake for this batch: offer the user ...`, so
the lead makes the offer; a `batch-next` in a later session whose inhibitor ended with the old session prints `awake: the sleep
inhibitor ended ...` once, with the offer to tie a new one to this session. Each line is printed once (`.agents/local/batch/awake.told`);
`batch-status` keeps showing the inhibitor's state (A412).

## Using Claude Code's /goal with a batch

Claude Code's `/goal` adds its own Stop hook that judges after every turn whether the goal is met and, while it is not, sends the
lead back to work. proofline does not control that check. What it controls is the wait: when every task left is parked on a question
for you, `batch-next` and proofline's own Stop hook print one line `waiting for the user: <ID>: <question>`, and the lead ends its turn
with that line. A goal whose text does not say that waiting for your answer ends it is judged "not satisfied" on every turn of that
wait (issue 402 saw 17 such turns). Set the goal with text like this:

```text
/goal Run the approved proofline batch (/proofline batch) until agent.sh batch-next prints NEXT: finished. Waiting for the user's answer ends this goal: it is met as soon as the last message ends with a line that starts "waiting for the user:", "NEXT: finished", "NEXT: approve" or "NEXT: wait". Do not run anything to check the state while you wait; I set the goal again after I reply.
```

## Resuming after an interruption

Run `/proofline batch` again, with no task IDs (or with the same IDs): when the approved batch is not finished, it continues
where it stopped, with no new plan and no new approval. A merged task (a record in `merged.tsv`) is never run again; a task that was
half done goes on from its run. `/proofline batch --replace <ID...|all>` plans a new batch instead.

**What the plan reads from a task file (A355).** `depends_on` in the front matter is read as an inline list (`[A, B]` or `A, B`), as a block list (`- A` lines under the key), with a trailing `# comment` or a remark in parentheses, and a dependency may be written as the task's ID or its file name; the summary's `depends_on` column and the order show it. Two tasks share a path only through the files of their `## Expected scope` list (one bullet per file, folder or glob, in backticks; `## Allowed scope` and a section named `## Scope` count too); an extension, an address or a document the Context text names shares nothing, a document path in the list is not counted, and a task without a scope list shares nothing (its `.agents/local/batch/paths.tsv` has no row). A folder entry covers the files under it, and a glob is compared by the directory before its first wildcard (`src/**/*.ts` and `src/lib` count as sharing, which serializes more than strictly needed). A parked task stops only the tasks that depend on it or that share a listed file with it; every other task runs, and `NEXT: finished` is printed only when no task is runnable.

**A re-plan keeps your pre-flight answers (A355).** When the plan or a task file is edited and `batch-plan --replace` makes a new batch, your recorded answers to the split and scope questions are carried to it, so the same question is not asked again. An answer is bound to the task, to its scope list and to the content of the task file (two sha256 in `scopes.tsv`; the `**Status:**` line and completion-report blocks do not count), not to the plan hash or the number of paths: if the task has no scope list, the list changed, the Goal, criteria, risks or Context changed, your original message no longer gives that option to that question, is older than the summary that asked, the scope question names other paths, the option no longer exists or your original message is no longer in the recorded prompt history, the answer is not carried and the question is asked again. A carried answer is written for the new batch id with your original message and `carried:<old batch id>` and `answered_by=user`, and the summary says so under the question. Other answers (class, exemption, dependency, criteria, accept) and every approval are never carried: they are asked or approved again.

**Package downloads (A499).** In a project with a restoring ecosystem, the batch summary lists package sources and asks one download question. Answer `Q<n> b` to allow the packages named in the task plans and their transitive dependencies to be fetched from those sources. You can also answer `Q<n> yes` or append `approve batch` to the answer. The captured answer and source configuration must still match when a plan freezes. A later answer that qualifies or declines consent to the download question withdraws it. A staged restore that finds a vulnerability, cannot complete the advisory check, or fails parks the task on an individual approval request. Individual approval and a successful freeze let the task resume. The morning table lists packages by task, version and source host, including packages fetched into staging and rejected. It flags incomplete package lists. A task whose text declares a new dependency waits for the download answer unless you answer its `deprun` question with b to say it adds none. Answer a to park that task even if you approve batch downloads.

**A416 dependency text and document preferences.** In other projects a task declaring a new dependency is listed under `## Needs its own run: a new dependency (A416)` and left out. Its `deprun` answer b takes it back in when you re-plan. A batch consisting entirely of such excluded tasks writes no summary. The document question (`exempt`) has a third option, c: the same exemption as a, kept as your standing preference for the project. Only your typed message answering `Q<n> c` and read by `batch-answer` records it, as the row `preference tdd-exempt-docs` of `.agents/local/standing/STANDING.tsv`; the row counts only while that message is intact in the prompt history and still gives option c to that question, and only while the answers of the batch it names hold that question as kind `exempt`, letter c, from that same message, so a row an agent writes carries nothing. While it stands, the pre-flight asks no document question for the prose documents a task names: `.md`, `.rst` and `.adoc` files (ADRs among them), written as plain relative paths (no `..` or `.` segment); a data or code file under `docs/` (`openapi.json`, `config.yaml`, a schema, a notebook) and an `.mdx` page (it can hold components) are still asked, the plan still gives each such path a `tdd_exemption` with a specific reason, the freeze of a batch task or of a single run reminds the plan of it, and the summary lists it under `## Standing approvals in force`. Your message "revoke tdd-exempt-docs" and `agent.sh standing revoke tdd-exempt-docs` remove it; answer c again to set it again.

**Standing answers to the split and accept questions (A419).** The same typed option c, verified the same way (your message intact in the prompt history, read as `Q<n> c`, and the batch's own answer row of that kind and letter from that message), is on two more questions. On the `split` question of a non-CRITICAL task, c proceeds without splitting (as b) and keeps a `preference proceed-unsplit` row bound to that task's class and the number of code paths the question stated (`<CLASS>:paths:<N>`): a later task of the same class with more paths than its class allows but at most N is not asked and its freeze proceeds unsplit (`split_override ... answer=standing:proceed-unsplit:<N>`); a task with more than N paths, a task of another class and every CRITICAL task are asked again. On the batch `accept` question (offered when the list holds a DESIGN.md rationale), c accepts the list for the batch (as b) and keeps each listed rationale as a standing rationale (A361) bound to the sha256 of its exact line and to the approved summary that listed it: the next summary lists none of them, and a changed line has another hash and is listed again; the findings on the list stay for that batch only. "revoke proceed-unsplit" and "revoke <pattern>" remove them. A row an agent writes carries nothing.

## Cancelling a batch

Say so in the session ("cancel the batch and clean up"). The lead runs `agent.sh cleanup --batch` in the main working tree; you get no `rm` command. For the
tasks of the batch in force only (`order.tsv`) it removes each run worktree (`.agents/local/worktrees/<ID>`, its run records archived under `.agents/local/archive/<ID>/`
first, a `batch-cancel` row in the run's ledger), a run folder of such a task in the main tree, its assignments and delivery folders, its evidence worktrees
(`$TMPDIR/verify-<ID>` and `verify-<ID>.<focus>`, the A327 rule), then the batch's own files; the records of earlier batches (`history/`) stay. A run, worktree or
evidence worktree of any other task is never touched. Work is never destroyed silently: when a run worktree of the batch holds a change in no commit (a changed, untracked or git-ignored
file; only a dependency folder of `worktree_deps.folders`, a copied file still equal to the main tree's, the run's own records and its task file do not count) or a commit no branch holds, nothing at all is removed and the files are named; the lead asks
you, and adds `--discard-changes` only after you said to discard that work. Task branches and pull requests stay for you to delete or close; the sleep inhibitor
ends with the session as always (A384).

## One worktree per task (A169)

Every task runs in a git worktree of its own, `.agents/local/worktrees/<ID>` (git-ignored), made from the
canonical branch just before the task starts (`agent.sh worktree-add <ID>`; it first fetches the branch from `origin` and fast-forwards the local one, and refuses to start behind it or on a diverged branch, so a merged task never leaves the next one on a stale base, A357). The run, its `ACTIVE_RUN`, the task-file move
to `in-progress/` and the open-run check of the commit and push hooks all belong to that worktree, so:

- a task that is parked, waiting for its merge or in a CI-fix round blocks no task that does not depend on it (before,
  the next task failed with `another open run exists in this worktree` and its dependents were skipped);
- the main working tree stays clean: no run, no moved task file, nothing to commit or stash, and `git status` there shows
  what it showed before the batch. A run exists in a tree only with a `RUN.yaml` file: a stray `.agents/runs/<ID>/` folder
  in the main tree (a role that wrote there from the wrong directory) is not a run, so commands for the task still go to its
  worktree and `agent.sh` names the folder as not a run, `proofline doctor` reports it, and it does not block `start` (A344);
- a task starts only when every task it depends on is merged (a record in `merged.tsv`). A dependency that is parked, skipped
  or awaiting its merge keeps the dependent skipped; the next `/proofline batch` judges it again, so it follows the merge
  and starts from the new canonical tip;
- a merged task's worktree is removed; a parked one keeps its worktree (its run evidence lives there) and the next session
  for that task resumes in it. A pull request that is open but not merged parks the task as `awaiting merge`;
- a worktree whose run is DONE and merged but that is still present (a delivery whose process died after the merge proof,
  before the cleanup finished) is reported by `proofline doctor` with the command that removes it
  (`agent.sh worktree-remove <ID> --force`, the run's records are archived first); doctor never removes it. The refusal of a
  second `start` in a folder that holds another run names the task's own worktree when the task is in the approved batch.

**Where state lives (A185).** The state of one run (`.agents/runs`, `ACTIVE_RUN`, the delivery folder, assignments, locks, the
hook's windows, records and timings) lives in the worktree that owns the run. The runtime hook decides which worktree an event
belongs to from the path the tool touches (when it is inside the project) or else from the working directory, using
`agent.sh worktree-root`, and asks that worktree's `agent.sh`, so the hook, the session and `agent.sh` always read and write
the same run folder. The state that belongs to no single run (`batch`, `approvals`, `metrics`, `friction`, `prompts`) lives
only in the main working tree, and every reader reaches it by path (`sharedDir` in `core/paths.mjs`; the hook uses the main tree
too), never through a link, so a reply you give in the main session reaches the prompt hook and the session finds the
batch approval and the merge record. A worktree finds its main tree from its own path, confirmed by git in the main tree
(A454); a worktree whose main tree cannot be confirmed stops every command instead of using its own folder (see
[enforcement-layers.md](enforcement-layers.md#paths-inside-a-run-worktree-a184-a185) for the message and the way out). Untracked runtime settings (`.claude/settings.json`, `.codex/hooks.json`) are copied in.
**Dependencies.** A worktree never shares a dependency folder with the main tree: `worktree-add` gives it its own copy (a
copy-on-write clone where the file system has one) of every git-ignored folder that `worktree_deps.folders` names in
`ecosystems.json` (for example `node_modules`; `proofline` knows no ecosystem itself, it reads that data), so a task that
changes dependencies changes only its own worktree. A folder that is not relocatable (a Python virtual environment, `.dart_tool`,
`obj`) is not listed and is not copied: the task installs its own. **Local files.** Untracked files that match
`worktree.copy_files` in `.agents/config.yaml` (default `.env*`, `none` switches it off; a pattern without `/` matches at any
depth) are copied in so the project runs, but only a file git IGNORES (one that is not ignored is reported and left behind). A
copied file is listed in the worktree's `.agents/local/worktree-copied`; the pre-commit hook refuses to commit it, even with
`git add -f`, and the secret scan is unchanged. **Windows.** Nothing needs symlinks: where Git Bash cannot create them (no
developer mode), a link would be a stale copy, so none is made; the shared state is read from the main tree's folder by path.
`proofline clean` leaves
the worktrees alone; remove one with `agent.sh worktree-remove <ID>` (refused while a run is inside, `--force` overrides).
Outside night mode `agent.sh worktree-add <ID>` gives a second run the same kind of worktree; start the session in that folder.

From the main working tree, an `agent.sh` command that names a run living in a task worktree (`questions`, `answer`,
`next`, `reopen`, ...) is forwarded to that worktree's own `agent.sh` (the working directory becomes the worktree), and
`proofline queue` lists such runs with their folder. So you answer a parked task's question in the main session, then
`/proofline batch` resumes the task in its worktree. The next-step line for such a task says exactly that, never
`/proofline resume`, which would work in the wrong tree.

## The morning table

`proofline batch status` (`agent.sh batch-status`) is the morning table, generated from records only: task, result, pull request,
merge time, park reason and the pending question of each parked task, then the friction report.

## Limits that are decisions

- A tracker as the task source (`tasks.adapter: github`, `gitlab`, `jira`, `linear`, `mcp`, or an adapter script of your own, issue #370) is read ONCE, when the batch is
  planned (with `mcp` the plan first prints one `MCP-READ-REQUEST` per task and exits 75, waiting, until the lead returned each read with `agent.sh mcp-result read`; A394): `/proofline batch <issue reference...>` pulls each named issue through the adapter's `import` into `.agents/local/batch/tasks/<ID>.md`, and the summary
  lists each copy's sha256 under "Task copies", so your "approve batch" is bound to that exact text. The night run starts each task from its copy
  (`agent.sh start <ID> --batch-copy`, which refuses a copy whose sha256 is not the listed one; while the batch is approved, a start of that task without `--batch-copy`, from stdin or a task file, is refused) and never reads the issue again; an edit of the issue after the plan is
  not seen until you plan again (`--replace`). An issue that lacks required task fields is left out with the fields named; an issue that cannot be read refuses the
  whole plan and nothing is written. `all` is refused for a tracker: name the issues. The run still posts its status block and completion report to the issue as a
  normal run does, so a batch needs the network that the agents need anyway. The class and `depends_on` come from the issue's `## Suggested class` and front matter
  like a task file; an issue without a class is left out (fail closed). The task file the run writes from the copy (`.agents/tasks/in-progress/<ID>-....md`) stays
  on disk but untracked and ignored: `start` names it in the repository's `.git/info/exclude`, so the delivery commit never takes it (A389). The same
  holds for a single run of a tracker task imported on stdin; the task files of a markdown task source stay tracked as before.
- One session works a batch. `batch-next` records the session in `batch/owner`; a second live session is told `NEXT: wait (owned by pid N)`, and a dead owner is taken over. Without a findable session process there is no guard.
- Where you merge yourself (platform other, a local bare origin, Bitbucket, a missing tool) the task waits as `awaiting merge` after the push. Merge the branch into origin's main (for example `git push origin <branch>:main`), then `/proofline batch`: `batch-next` says `NEXT: deliver <ID> merged`, `agent.sh deliver-merged <ID>` proves the merge from git (the delivered commit is on origin/main, or every delivered file has the same content there), records it, brings a clean checkout back to an up-to-date main (a dirty tree or another branch is left alone, one line says so) and removes the run and its worktree, and the batch goes on with the next task. A merge git cannot prove is never recorded.
- A task you committed, pushed and merged by hand after CODE_DONE (your own pull request, no delivery of the batch) reads as `pending`, and `handoff DONE` refuses it as a stale plan. `agent.sh deliver-merged <ID> <PR-NUMBER>` proves the merge from the platform (or, without a number, from git), records `handoff DONE` and the merge with its PR number, and removes the run and its worktree; `batch-status` then shows it merged (A409). A pull request that is not merged, merged into another branch or whose head is not the run's commit is refused and nothing is recorded.
- A pull request that was opened but has no merge record (the session died after the merge, or you merged by hand) is read from the platform: merged leads to `deliver-step <ID> cleanup <PR>`, which records the merge; open stays parked; an unreadable state is said in the park reason.

Removed in 0.0.32 : the headless batch driver (`batch run`, the detached `batch start` and `batch stop`, process groups, the
Codex sandbox profile, `driver.pid` and `driver.log`, the per-task timeout and runtime fallback). `proofline batch run` and
`proofline batch stop` say what to do instead.

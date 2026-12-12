# Scope estimate of a split (A460)

Read in split mode (a request split into tasks, and [From a PRD](../SKILL.md#from-a-prd)). The estimate says, before any run, how many paths of each draft task the freeze will count against `pipelines.<CLASS>.max_scope_paths`, so a task over its limit is proposed already split in the one list the user approves. It is an estimate, never a gate: the freeze stays the check, and the user decides.

## Where the paths come from

Only the design documents (`design_docs.*` of the config: the architecture, data model, API and design documents, an ADR, a module list) and the PRD. Never source code. A path is listed when a document names the file as a repository-relative path (`src/Menu/MenuDbContext.cs`); a module, project or folder name alone is no path.

## The estimate

1. For each draft task write the planned paths it will change, one per line, to `.agents/local/task-author/<slug>/<ID>.paths` (with `local_state: off`, to the temporary draft folder of [PLANNING.md](PLANNING.md#sprint-assignment-scope-fields-task-fields)). A list marker and backticks around the path are allowed; a line that is not one path (two paths, words after it, a folder ending in `/`) is not counted: the helper lists it with its line number and says the estimate is incomplete, so fix the line and run it again.
2. Run `node <skill-dir>/scripts/scope-estimate.mjs <ID>.paths --class <suggested class> --config .agents/config.yaml`. It applies the freeze's rule (`plan-contract`'s SCOPE.md; A364, A455): only code paths count; test files, fixture and test-data files, files a migration tool generates and document or content paths do not. It prints the counted paths, the others by kind and the limit with its source (a class without the key: 15, the freeze's own value, and it says so). It exits 0 over or under the limit and writes nothing. `--limit <n>` replaces the config; `--json` gives the same as JSON.
3. Put the result in the split output, after the drafts and before `## Dependency check`: one row per task, the number the helper printed, the limit with the class, and the basis (the document and section the paths came from, plus `same file` or `pattern x N` when it applies). When the whole request was over its limit, one line above the table says so:

       ## Scope estimate

       The whole request: 37 counted paths, over the COMPLEX limit of 15; proposed as TASK-001, TASK-002 and TASK-003.

       | task | estimated counted paths | limit | basis |
       |---|---|---|---|
       | TASK-001 | 9 | 15 (COMPLEX) | docs/design/ARCHITECTURE.md ## Planned paths: BuildingBlocks, Host |
       | TASK-002 | 14 | 15 (COMPLEX) | docs/design/ARCHITECTURE.md ## Planned paths: Menu, Ordering |

## Over the limit: proposed split

A task whose estimate is over its limit is proposed as two or more tasks in the same draft list; no separate split question is asked. Split along the deliverables and what they consume ([Dependency check](PLANNING.md#dependency-check)), never by module for its own sake; run the helper again on each part and show the parts in the table. Each part is an ordinary draft with its own criteria and `depends_on` from the content. Criteria of drafts that were never written anywhere are numbered from `AC-1` in each part. When the task already exists (an imported issue, a task file), the criteria that move keep their numbers with the `Moved to:` and `Moved from:` lines ([CRITERIA.md](CRITERIA.md#acceptance-criteria), Criteria moved by a split).

## Not split for its size

Work that changes the same file in several criteria, or repeats one pattern (the same layout in four modules), is not split only to get under the limit: the parts would be the same work. The task stays one, the basis says `same file` or `pattern x N`, and its `## Context` gets the line:

    Assumption: the scope estimate (<n> counted paths) is over the <CLASS> limit of <limit> only because one pattern repeats (pattern x <N>); the task is not split for its size, the freeze may ask the split question, and `proceed without splitting` is the expected answer.

(for one file: `... only because the same file changes in several criteria (same file); ...`).

## No path list

When no design document lists the planned paths (none exists, or it names only modules), nothing is guessed: the row says `unavailable`, the basis says why, each task gets `Assumption: scope estimate unavailable: no design document lists the planned paths` in `## Context`, and no task is split on its size alone (a split for independent deliverables still is).

## Numbers and order

The tasks of an approved list are opened one after another in dependency order (a task before every task whose `depends_on` names it), so a tracker gives them consecutive numbers; the order of work is `depends_on`, never the number. When a run still needs a split, the freeze's split question, the answer `proceed without splitting` and the standing preference `proceed-unsplit` are unchanged; the new task takes the next free tracker number and `depends_on` sets its order (the lead's steps: proofline-lead's `references/LIFECYCLE.md`, Splitting a running task).

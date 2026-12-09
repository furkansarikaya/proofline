# Planning details and decisions

Read on demand from `SKILL.md` (task-author). Moved here verbatim; the rules are unchanged.

## Sprint, assignment, scope fields, task fields

- **Sprint.** Only when the user asks: group the tasks by dependency order and ask the sprint length.
- **Assignment** (informational; the run flow ignores it): specialty match first; `L` and risky tasks to a senior; balanced load per person; one sentence of reason per assignment.
- **Scope, patterns, response, priority, origin (A202).** Optional, only what the user gave: `## Allowed scope` and `## Forbidden scope` (bullets: file, folder or glob; the freeze refuses a plan path inside Forbidden scope and nothing waives it; a plan path outside Allowed scope is asked in the batch pre-flight), `## Existing pattern references` ("do it like this file": the explorer reads them first, the plan must name each and review checks conformity), `## Completion response` (the final summary format the user wants; the lead's last message and the completion report follow it), front matter `priority: high|medium|low` (batch order among tasks without dependencies). A task born from another task's observation or exemption, or from a PRD requirement, gets its source written by `node <skill-dir>/scripts/link-origin.mjs <task.md> --from <TASK-ID>` or `--prd <slug>` (front matter `origin:` plus a row in `links.tsv`; the source file is not edited). Never invent these; ask.
- **Task fields.** Optional: `size` (S|M|L), `sprint` (positive integer or label), `assignee` (role label, never a name), `depends_on` (list of task ids), `prd` (slug of the PRD the `Covers:` ids refer to), `type` (`feature`, `bug`, `refactor`, `content`, `docs` or `chore`; an unknown value is rejected; `defect` is still read as the old spelling of `bug` and warned about). In the markdown target they are a YAML block (`---` ... `---`, same keys) right after the `# Task:` line (and after a `**Status:**` line when there is one) with a blank line between, so line 1 stays the H1; put a blank line before the closing `---` so Markdown does not render the last key as a heading (a leading block in a hand-written file is also read); `validate-task.mjs` rejects an unknown size and a `depends_on` id with no task file in the tasks directory (`--tasks-dir DIR`; default the task's own directory, plus its parent when the file is named `TASK.md`). Before approval the sibling drafts are not in `tasks.dir` yet, so validate the draft batch with `--tasks-dir` pointing at the draft folder under `.agents/local/task-author/<slug>/`; with `local_state: off` write the batch to a `mktemp -d` directory outside the repository (nothing of the draft stays under `.agents/local/`) and point `--tasks-dir` there, removing it afterwards. In `github`, `gitlab`, `jira`, `linear` write them as one `Planning:` line at the end of the description; no adapter sets the tracker's milestone, sprint or assignee field (A442), so say so when the user asks for one.

## Decisions and ADRs

Decisions are either task-level (they stay in the task: criteria, constraints, out of scope) or project-level (tech stack, content structure, language support, publishing, architecture patterns). `intent-grill` marks each one ([INTENT-FORMAT.md](../../intent-grill/references/INTENT-FORMAT.md)); do the split from that mark. After the user's approval, write each project-level decision as an ADR in `design_docs.adr_dir` following `system-design`'s `references/ADR.md` (context, decision, rationale, rejected alternatives), `NNNN` = highest existing number + 1. A decision that contradicts an existing ADR becomes a NEW ADR and the old one's Status line is set to `superseded by NNNN`; an ADR is never silently overwritten. Each task file links the ADRs it relies on under `## Context` with a root-relative link (`/docs/adr/0001-x.md`), which survives the move to `in-progress/` and the run copy. No new decision store. In a run the `system-design` rules stay (proposed under `design/adr/`, the knowledge step moves them); this standalone rule is the extra one.

## Dependency check

When a request or an imported issue set is SPLIT into tasks, `depends_on` comes from the CONTENT, not from the order the tasks were thought of (U4, A366):

1. For each task list what it shows or consumes: data, behaviour, rendering, an endpoint, a file format.
2. Check each item against what the OTHER tasks produce. A task that consumes an output another task creates `depends_on` that task. Example: a page that shows raw Markdown depends on the task that adds the Markdown converter. Something consumed that no task produces and the repository does not have (shared infrastructure, a config, a component two tasks use) becomes a foundation task the consumers depend on, or an `Assumption: <what is taken as given and why>` line in the consumer's `## Context`; either way it gets a table row with `producer: none` in the reason (A443).
3. Write the result in the split output as a short `## Dependency check` section, one row per task, and say "none" with the reason for a task that depends on nothing:

       ## Dependency check

       | task | depends_on | reason (from the content) |
       |---|---|---|
       | TASK-002 | TASK-001 | the page shows raw Markdown; TASK-001 adds the converter |
       | TASK-003 | none | reads only the config file |
       | TASK-004 | TASK-007 | the page uses the shared layout; producer: none, so TASK-007 is the foundation task that creates it |
       | TASK-005 | TASK-006 | TASK-006 is the decision task on the price wording; TASK-005 renders that wording, so its criterion can change with the answer |

   A decision task (A200) gets an edge only from a code task whose content consumes its answer, as TASK-005 here; never one from every code task.

4. Run `node <skill-dir>/scripts/validate-task.mjs --check-deps <draft folder or tasks.dir>`: exit 1 when a `depends_on` id matches no task or the tasks form a cycle (it prints the edges, one `A -> B` per line, and each problem). The batch reads the same `depends_on` (batch-plan orders by it and refuses a cycle), so a wrong edge here is a wrong order there. Checking one file (`validate-task.mjs TASK.md`, no `--tasks-dir`) in a project whose `tasks.adapter` is a tracker also looks a `depends_on` id up among the tracker's issues (`GH-49`), read through the project's control plane; a tracker that cannot be read is an error naming the cause, never a silent pass (A427).
5. **Deferred work has a home (A443).** An Out of scope item that promises later work names where it went on its own line under the item, `Deferred to: <id>[, <id>]`: a task id of the batch (write that task too), or an `FR-<n>` the PRD lists under `## Deferred`. `--check-deps` exits 1 when such a task id matches no task, or the line names no id; it reads only that line form, never the wording of an item, and a deferral adds no edge. An item that is simply not part of the work needs no line.

# Configuration

`.agents/config.yaml` of your project holds every setting of the control plane. Most of it is defaults you never touch. The shipped file is split into two parts so you can see which settings are yours.

- **BASICS**: the few settings a user is expected to change. They come first in the file.
- **ADVANCED**: defaults of the control plane (limits, budgets, risk signals, timeouts, execution policy). Change one only with a decision (an A-record in `docs/decisions.md`); each block has a one-line comment saying what it is.

The split changes no key and no default. A key keeps its name and place in the dotted path (`review.max_fix_rounds` stays `review.max_fix_rounds`), so a project config written for an older version keeps working.

## The basics

`proofline doctor --config` lists them with the value in your project, the shipped default and what each means. It is read-only.

| Key | What it is |
|---|---|
| `profile` | model profile of the team: `max`, `balanced` or `economy` |
| `runtime.lead`, `runtime.worker`, `runtime.reviewers` | which runtime (`claude` or `codex`) runs each part of the team |
| `commands.build`, `commands.test`, `commands.lint` | how the project is built, tested and linted; `proofline doctor --commands` finds empty ones; `lint: none` says there is no lint |
| `git.protected_branches`, `git.push_requires_approval` | branches nobody pushes to directly; whether a push needs your approval |
| `codex.sandbox.failover` | `claude` hands a Codex implementer that the sandbox stopped to the Claude implementer (off by default) |
| `security.advisory_check` | your consent (`on`) to send the package names and versions of your npm lock file to the public npm registry for an advisory check; off by default |
| `output_cap_bytes` | most bytes the lead sees from a status command before the rest is cut |
| `review.max_fix_rounds` | failing review rounds a task may have before it asks you |
| `review.max_secrets_fix_rounds` | fix rounds opened only by a failing SECRETS gate (default 2, A423); they do not count against `review.max_fix_rounds` |
| `test_trust.mutation_budget`, `test_trust.review_rounds` | mutants and rounds of the test review |

## Show or set a value from the terminal

`proofline config` lists the settings of your file, `proofline config <key>` shows one (the value, the shipped default, who sets it) and `proofline config <key> <value>` sets one (A376).

- It changes only the line of that key and keeps its trailing comment, the other comments, the order and every other value; a key your file lacks goes under its parent block. The file is parsed again and written (through a temporary file and a rename) only when nothing else changed.
- It accepts only a key of the shipped config that holds one value. An unknown key is refused with the closest known key; a section (`git`), a list item, a block list (several `commands.test` lines), a multi-line value, a parent that has a value (`codex: off`), a file indented by other than two spaces per level, a key or section that appears twice, a file that mixes CRLF and LF line ends and a tab-indented file are refused: edit those yourself.
- The value must have the type of the shipped default (a whole number, a number, `true`/`false`), be one line of plain text, and pass `config-check` (`profile: cheap` is refused with its message).
- Who sets what: only `output_cap_bytes`, `tasks.status_block_seconds` and `timeouts.warn_percent` can be set from an agent session. Every other key is yours, and it is set only from an interactive terminal (standard input and output both a terminal); anywhere else the command answers "edit .agents/config.yaml yourself or run this in your own terminal". That includes `codex.*`, `commands.*`, `git.*`, `approval.*`, `safety.*`, `security.*`, `runtime.*`, `profile`, `failover`, `review.*`, `test_trust.*`, `timeouts.scale`, the risk signals, the pipelines and the execution policy. A specialist sets nothing. The command also refuses a user key when the environment carries an agent marker. The PreToolUse hook allows a command that names `proofline` and `config` only in the plain form `proofline config [<key>]` (a read) or, for the lead, `proofline config <agent key> <number>`, with nothing else on the line; text that only mentions both words and cannot run them (a commit message, a pull request title, one echo argument, a data here-document body) is not refused (A386). Each simple command of a line is judged by its own words (A416): `proofline upgrade 2>&1 | tail -30; git status --short; find . -name '*.proofline-new' -not -path './node_modules/*'` passes, because the proofline command names no config and the words that could become `config` sit in a command that only reads (`cat`, `grep`, `find` without `-exec`, `git log`, `gh issue view`, `gh api` without a method or field, `sed -n <lines>p` and similar, each with known options only); a variable, a substitution, a here-document, `xargs`, a write that names config, a program after such a reading command, or a builtin, assignment or function that changes which program a word runs (`hash`, `alias`, `source`, `export`, `PATH=...`) sends the line back to the strict rule. A glob or brace word that could expand to either word counts as that word, and a terminal wrapper (`script`, `unbuffer`, `expect`, ...) or `env -i` next to either word is refused. All three are tripwires (a variable or `$(...)` that holds the command, a renamed copy of the CLI, or a program that edits the file another way are not caught); your review of config changes is the boundary.
- Showing any key is fine for everyone.

`config-check` (and `proofline doctor`) warns about a key it does not know, most often a typo, and names the closest known key (`warning: unknown config key review.max_fix_round (closest known key: review.max_fix_rounds); proofline ignores it`). The warning never fails the check.

## Change a value by hand

Edit `.agents/config.yaml` yourself and run `agent.sh config-check` (or `proofline doctor`). Two kinds of settings need your own edit, an agent does not write them:

- `security.advisory_check` sends package names and versions to a public service; it stays off until you set it by hand.
- `codex.sandbox.failover` is the hand-over of a sandbox-stopped Codex implementer to the Claude implementer. A Codex worker runs without the OS sandbox (`-s danger-full-access`), as a Claude worker does (A415), so the key matters only when the dispatcher itself runs inside a sandbox (a Codex lead session started in `workspace-write`, whose Seatbelt sandbox its child processes are expected to inherit on macOS; not tested). A Codex worker needs a lead without that sandbox (Claude Code, or a Codex lead in `danger-full-access`) for the browser fix of A415; the A372 keys `codex.sandbox.network` and `codex.sandbox.local_server` are retired: an older file may keep them, `config-check` accepts them and `proofline doctor` says they change nothing. The hook denies agent writes to the file as a tripwire; your review of config changes is the boundary. `init` and `upgrade` never change a value.
- Raising a budget (`review.max_fix_rounds`, `test_trust.mutation_budget`) is allowed, a lower value is always allowed. A plan or a batch approval can only raise them through the approvals that exist.

## Older project files

`proofline upgrade` adds keys your file lacks and never touches your values, comments or order. A project config therefore keeps its own text and may have no BASICS banner. `proofline doctor --config` does not read banners: it works from a built-in list of basic keys, so every project is listed the same way. A key your file lacks is shown with the shipped default.

## The advanced part

The ADVANCED banner of the shipped file starts the defaults: topology and autonomy per class, tasks and design documents, worktrees and the evidence archive, verification, test budgets, the database guard, the security extension, input validation words, the risk-adaptive pipeline, per-class pipelines, the light profile, the execution policy, night mode, timeouts and hooks, dispatch and project rules. Their meaning is in the comments of the file and in [timeouts](timeouts.md), [gates](gates.md), [testing](testing.md) and [limits](../limits.md).

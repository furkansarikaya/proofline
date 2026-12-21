# Roles

This page lists the eleven roles, what each does and when it runs, the rules every role follows, and how runtime and model are chosen. It is for users who configure a team and contributors who change a role.

Each role is defined once in `roles/<id>.md`; `adapters/generate.mjs` renders the Claude Code agents, the
Codex agents and the prompt prefixes from it. The full generated table is in [the roles reference](../reference/roles.md).

| Role | Does | Skills | When |
|---|---|---|---|
| `lead` | Owns the lifecycle; the only role that changes task state or declares DONE | proofline-lead, plan-contract, debug-proof, llm-wiki | always (the main session) |
| `task_author` | Turns a request into a standard task | task-author, intent-grill | no task exists |
| `explorer` | Bounded investigation, compact verified evidence (the DONE report is a claims table, A184); impact mode: what a change reaches | evidence-map | not TRIVIAL |
| `architect` | System and API design, ADRs | system-design, api-design, docs-writer, explain-html | COMPLEX, CRITICAL or on request |
| `data_architect` | Data model and migration plan | data-design | persistence changes or on request |
| `designer` | UI design and `docs/design/DESIGN.md` (or one document per surface, [design surfaces](design-surfaces.md)); sets a visitor mode per surface (persuade, operate, read, experience) and, for persuade and experience, writes DESIGN.md first as the direction contract; marks which criteria need visual proof; never approves its own design (A81, A170) | ui-design | UI changes or on request |
| `qa` | QA plan before, QA report after; the visual focus on UI runs | qa-plan, test-trust, visual-proof | STANDARD and up |
| `implementer` | The frozen plan with RED/GREEN evidence | tdd-proof, debug-proof | always |
| `reviewer` | One focus: plan, rules, tests, data (or rules+tests on the small tier), or a risk focus (contract, concurrency, performance, config, migration) | proof-review, test-trust, data-design, concurrency-proof, performance-proof, contract-proof, product-spec | per tier |
| `security_reviewer` | Exploitable findings only | exploit-proof | full tier |
| `verifier` | Mechanical proof the plan is implemented; design drift | verify-proof, design-sync | always |

## Rules every role follows

- The review roles (`qa`, `reviewer`, `security_reviewer`, `verifier`) and `explorer` only read and report: they never push, never create a branch or a tag, and do not commit (committing is not their job). The runtime hook and the git `pre-push` hook refuse these actions (A293), but that is a tripwire for honest mistakes in ordinary spellings, not a boundary against a determined agent; the boundary is branch protection on the host ([enforcement layers](enforcement-layers.md)). They cannot comment on a pull request either (`gh pr comment` and `gh pr review` are write verbs, refused): they report to the lead, who posts.
- No swarm, no recursion: only the lead dispatches; specialists never spawn agents.
- Communication is lead, bounded assignment, specialist, owned artifact plus a structured result, lead.
- Results start with a fixed header (`ROLE`, `TASK`, `RESULT`, `CONFIDENCE`, `FINGERPRINT`, `ARTIFACT`). A hook or `agent.sh record` parses and stores it; the lead can never write a verdict.
- A specialist that needs the user returns `RESULT: NEEDS_INPUT` with numbered questions; the lead relays them verbatim and never answers for the user.
- A role writes only the paths it owns (`owns.conf`); only the implementer writes product code. It checks first (needed, already in the codebase, in the standard library, in an installed dependency, then minimum code), marks a deliberate shortcut with a `shortcut: <limit>, <when to improve>` comment (`proofline debt` lists them) and lists out-of-scope issues it saw under `## Observations` instead of fixing them.

## Choosing runtime and model

`runtime.lead`, `runtime.worker` and `runtime.reviewers` in `.agents/config.yaml` pick `claude` or `codex`
per role group, so "Claude only", "Codex only" and mixes use one structure. Profiles `max`, `balanced`
(default) and `economy` set model and effort per role. Every routing decision is written to the run ledger.

A UI task whose surface is `persuade` or `experience` runs its designer and implementer on the strongest model of the
runtime's ladder (signal `ui_persuade`, a placement that spends no escalation budget). `agent.sh decide` detects it from
the run: `visitor_mode.mode` in `design/ui.json` (the spec or any screen) or a `visitor_mode: <mode>` line under the PLAN
`## UI` section; before the designer has written either, the lead names the surface with `decide ... --ui-mode <mode>`.
Operate and read surfaces keep the profile's model. An explicit `--model` still wins.

The designer does not derive candidate directions from its own habits: `skills/ui-design/scripts/deal.mjs` deals three from the bundled design library (composition, type, palette and motion decisions extracted from real sites; two MIT-licensed sources recorded in `skills/ui-design/library/THIRD_PARTY_NOTICES.md`) for a written brief, with a recorded seed, no model call and no network, plus a calm standard option that is never recommended. When the library cannot give the surface what it needs, only the user directs a part of the chosen direction (a library id of that part or the user's own content), recorded as an override with the user's answer and checked after the deal is replayed (A445). The idea sentence, the rival test and the argument still force adaptation to the product. Library fonts are self-hosted with a verified licence and library photos are self-hosted and credited; they never count as the project's own imagery. For a persuade surface with an image-generation tool the designer first makes a comp of the chosen direction, which the user approves and the implementer and QA use as the target; the approval is recorded as `craft.comp` with the image's hash and the user's answer, and without a tool the skip is written there (A447).

## The lead model

A cheap model can follow the route poorly, most of all as lead. Give the lead a base-level model. `cli exec-policy check-lead` of the Node core and the end-to-end harness refuse a Codex lead below the base model or without a model. `proofline doctor` fails on a resolved model below base, and only warns when it cannot resolve the model. No other runtime has a base model, so choose the lead model yourself.

Role source format: [roles/README.md](../../roles/README.md). Related: [workflow](workflow.md), [gates](gates.md).

Specialists can use `submit --report-file <path>` and `--findings-file <path>` with unlinked regular files up to 1 MiB inside the run. Use structured findings whenever a PASS or FAIL report table has data rows.

# Failover

This page explains what happens when a runtime runs out of limit or fails mid-run: how the lead resumes in another runtime and when a specialist switches runtime. It is for users who run proofline with Claude Code and Codex together.

All run state is in `RUN.yaml`, the ledger and the run artifacts, written after every transition. That is what
makes switching runtimes safe.

## Lead: resume

If the lead's runtime runs out of limit, open the other runtime in the same project and run:

```sh
proofline resume
```

It prints the run state, the ledger tail, freshness and the next step. The new session continues from the last
completed transition. An interrupted step restarts from its beginning, never from the middle.

## Specialist failover

Configured with `failover: auto | ask | off` in `.agents/config.yaml`; the default is `auto` when both
runtimes are installed.

- Switching happens only at step boundaries.
- The switch and its reason are written to the ledger and shown in the completion report.
- The cost of the attempt that failed (for example a Codex reviewer at `reason=limit`) is kept: the ledger's `failover` note names its duration, tokens and turns, and the metrics get a `dispatch` record of its own with `result: failover` (A392; `null` when the runtime reported no number, see [metrics](metrics.md)).
- A Codex usage limit opens the project's limit window (A411): the failover note names its end (`codex_limit_until=... source=printed|fallback`), taken from the reset time Codex printed on its usage-limit line (`try again at 5:36 AM`, the next 5:36 in the system zone unless the text names a zone; `try again in 3 hours`). Until then every dispatch of any role, in every run of the project, that would go to Codex starts on Claude directly: no Codex attempt, no second failover note, one ledger note `codex limit window worker=<role> runtime=claude until=...`, and the decision is labelled `AUTOMATIC_FAILOVER`. With no readable reset time the window is 30 minutes, never open-ended; a limit lifted earlier still sends work to Claude until the stored instant, and deleting `.agents/local/codex-limit` ends the window at once ([limits](../limits.md), A411.1). A 429 or an overload (also `reason=limit`) is not a usage limit: it opens no window, and each dispatch fails over as before. With `ask` or `off` the window redirects nothing.
- A Codex record carries no input and output split (`codex exec` prints only a total): its `tokens_in` and `tokens_out` are `"unavailable"` with the reason in `tokens_unavailable`, and its failover note says `failed_tokens_in=unavailable failed_tokens_out=unavailable failed_tokens_unavailable=<reason>` ([metrics](metrics.md)).
- A Codex refusal of the content as a possible cybersecurity risk (`This content was flagged for possible cybersecurity risk` at the end of its log) is `reason=provider_refusal` (A423): it fails over to Claude like a limit, with the same prompt and the same gate rules (the security reviewer still reports only exploitable findings, SECURITY is never waived), opens no limit window and asks nothing under `auto`. The ledger note, the friction report's runtime failovers and a `- Runtime failover (automatic, no question): ...` line of the completion report's Facts block name it. The same text from Claude is a task failure (no other runtime to send the same content to).
- With `ask`, `dispatch.sh` asks you through the standard question mechanism first.
- With `off`, a failing runtime blocks the step.

This is not a silent fallback: it is allowed by config and recorded. Stopping a dispatch (TERM, INT, HUP) stops the worker it started, a failover worker and the
worker's own children included; none is left running in the tree. A change that still enters the tree outside the recorded windows is recovered with
`agent.sh tree-inspect` and `tree-accept` ([gates](gates.md)).

In real use (2026-10-23 to 25) Codex implementer dispatches failed or timed out and Claude took over in three tasks, and the work was merged. On 2026-11-29 and 30 Codex reviewer and security reviewer dispatches hit the Codex usage limit; the ledger recorded `failover from=codex to=claude reason=limit` in four tasks, Claude ran those gates and each run reached DONE ([records](../../tests/e2e/README.md#codex-roles-in-real-use)). Claude to Codex failover is covered only by the dispatch test.

## Capability floor

Each role has a `tier_floor` (1 to 3) and each profile names a required model. If the other runtime cannot meet
a role's requirement under the active profile (for example the security reviewer's model), there is no switch and
that gate is BLOCKED. Security is never silently downgraded.

Related: [roles](roles.md), [gates](gates.md), [workflow](workflow.md).

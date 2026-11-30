# Amendment: <sequence>-<reason>

Written by the lead to `amendments/<file>`; one amendment authorizes exactly one `agent.sh refreeze`.

## Trigger

What was missing or what failed (finding ids, evidence).

## Change

Added or changed scope paths (`new: true` where they do not exist yet), criteria, constraints.

## Authorization

Who authorized it. Added scope paths need a `scope` approval (`agent.sh request-approval <ID> scope`); the refreeze refuses
without it and writes the request. Exception (A403): an amendment that only adds existing test files to PLAN.md `## Sibling tests`
is covered by the batch summary or plan approval the user gave; the refreeze then appends the files and the approval here.

## Effect

A refreeze from IMPLEMENTED returns the run to IMPLEMENTING, voids every gate and starts a fresh fix budget.

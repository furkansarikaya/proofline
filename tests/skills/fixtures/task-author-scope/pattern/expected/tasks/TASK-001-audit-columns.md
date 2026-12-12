# Task: TASK-001 - Audit columns in every module

---
type: feature
size: M

---

## Goal
Record when and by whom every stored entity of the four modules was created and last changed.

## Context
The planned paths come from `docs/design/ARCHITECTURE.md` (## Planned paths): the same change in the Menu, Ordering, Customers and Reservations persistence projects.
Assumption: the scope estimate (20 counted paths) is over the COMPLEX limit of 15 only because one pattern repeats (pattern x 4); the task is not split for its size, the freeze may ask the split question, and `proceed without splitting` is the expected answer.

## Acceptance criteria
- AC-1: An entity saved by the signed-in user U is stored with created-by U and a created time equal to the clock's time at the save.
- AC-2: An entity changed later by user V keeps its created values and is stored with changed-by V and the clock's time of the change.
- AC-3: After the migration, a query of the four audit columns of every entity table in the Menu, Ordering, Customers and Reservations databases returns a value for every row.

## Out of scope
A screen that shows the audit values.
Keeping a history of every change (only the last change is kept).

## Constraints
The same columns in every module (request).

## Risks
Rows stored before the migration have no creator; the migration fills created-by with `system`.

## Suggested class
COMPLEX - schema change in four modules

## Verification commands
dotnet test

# Task: TASK-002 - Menu and ordering persistence

---
type: feature
size: M
depends_on: [TASK-001]

---

## Goal
Store the menu's dishes and categories and the orders placed for those dishes.

## Context
Split from the request "persistence for the four modules" because its scope estimate (37 counted paths) is over the COMPLEX limit of 15 (see the split output's `## Scope estimate`).
The planned paths come from `docs/design/ARCHITECTURE.md` (## Planned paths: Menu, Ordering). Ordering is in this task because an order line names a dish of Menu.

## Acceptance criteria
- AC-1: A dish saved with a name, a price and a category is returned by the dish repository with the same three values.
- AC-2: A dish whose category does not exist is refused and nothing is stored.
- AC-3: An order with two order lines is returned by the order repository with both lines and their dish ids.
- AC-4: An order line that names a dish id the menu does not have is refused and the order is not stored.

## Out of scope
The persistence of the Customers and Reservations modules (TASK-003).
The menu page and the ordering screens.

## Constraints
Each module keeps its own schema; Ordering refers to a dish by its id only (docs/design/ARCHITECTURE.md, ## Modules).

## Risks
The dish id check of AC-4 reads across two module schemas.

## Suggested class
COMPLEX - persistence and schema change in two modules

## Verification commands
dotnet test

# Task: TASK-003 - Customers and reservations persistence

---
type: feature
size: M
depends_on: [TASK-001]

---

## Goal
Store customers with their contact details and the table reservations they make.

## Context
Split from the request "persistence for the four modules" because its scope estimate (37 counted paths) is over the COMPLEX limit of 15 (see the split output's `## Scope estimate`).
The planned paths come from `docs/design/ARCHITECTURE.md` (## Planned paths: Customers, Reservations). Reservations is in this task because a reservation names a customer.

## Acceptance criteria
- AC-1: A customer saved with a name, an email address and a phone number is returned by the customer repository with the same three values.
- AC-2: A second customer with an email address already stored is refused and nothing is stored.
- AC-3: A reservation for a table and a time is returned by the reservation repository with the customer id it names.
- AC-4: A second reservation for the same table and the same time is refused and nothing is stored.

## Out of scope
The persistence of the Menu and Ordering modules (TASK-002).
Reservation reminders by email.

## Constraints
Each module keeps its own schema; Reservations refers to a customer by its id only (docs/design/ARCHITECTURE.md, ## Modules).

## Risks
Two reservations made at the same moment for one table; AC-4 needs a unique key, not a read before the write.

## Suggested class
COMPLEX - persistence and schema change in two modules

## Verification commands
dotnet test

# Task: TASK-001 - Persistence foundation and host

---
type: feature
size: M

---

## Goal
Give every module a shared persistence base and a host that registers the modules and their databases.

## Context
Split from the request "persistence for the four modules" because its scope estimate (37 counted paths) is over the COMPLEX limit of 15 (see the split output's `## Scope estimate`).
The planned paths come from `docs/design/ARCHITECTURE.md` (## Planned paths: BuildingBlocks, Host).

## Acceptance criteria
- AC-1: A module DbContext built on the shared base writes an outbox row in the same transaction as the entity change it records.
- AC-2: When the unit of work commits and one change fails, no change of that commit is stored.
- AC-3: The host started with a module registered answers `GET /health` with HTTP 200 and the body `Healthy`.

## Out of scope
The persistence projects of the Menu, Ordering, Customers and Reservations modules (TASK-002, TASK-003).
Sending outbox messages to a broker.

## Constraints
The modules keep one database schema each (docs/design/ARCHITECTURE.md, ## Modules).

## Risks
The DbContext base decides how every module maps its entities; a change later touches all four modules.

## Suggested class
COMPLEX - persistence change (two layers: building blocks and host)

## Verification commands
dotnet test

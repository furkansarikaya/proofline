# Task: TASK-001 - Dish allergens

---
type: feature
size: M

---

## Goal
Record the allergens of each dish and show them on the menu.

## Context
The Menu module owns dishes (docs/design/ARCHITECTURE.md, ## Modules).
Assumption: scope estimate unavailable: no design document lists the planned paths

## Acceptance criteria
- AC-1: A dish saved with the allergens gluten and milk is returned with exactly those two allergens.
- AC-2: An allergen outside the list of 14 declared allergens is refused and the dish is not changed.
- AC-3: The menu page shows the allergens of a dish under its name, in the order of the declared list.

## Out of scope
Filtering the menu by allergen.

## Constraints
The 14 declared allergens are the user's list (request).

## Risks
Dishes stored before this change have no allergens; the menu page must show them without an allergen line.

## Suggested class
COMPLEX - persistence change and a page change (two layers)

## Verification commands
dotnet test

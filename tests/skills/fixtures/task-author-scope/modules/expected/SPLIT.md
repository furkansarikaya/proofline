# Split: persistence for the four modules

## Scope estimate

The whole request: 37 counted paths, over the COMPLEX limit of 15; proposed as TASK-001, TASK-002 and TASK-003.

| task | estimated counted paths | limit | basis |
|---|---|---|---|
| TASK-001 | 9 | 15 (COMPLEX) | docs/design/ARCHITECTURE.md ## Planned paths: BuildingBlocks, Host |
| TASK-002 | 14 | 15 (COMPLEX) | docs/design/ARCHITECTURE.md ## Planned paths: Menu, Ordering |
| TASK-003 | 14 | 15 (COMPLEX) | docs/design/ARCHITECTURE.md ## Planned paths: Customers, Reservations |

## Dependency check

| task | depends_on | reason (from the content) |
|---|---|---|
| TASK-001 | none | creates the shared persistence base and the host; reads nothing another task makes |
| TASK-002 | TASK-001 | the menu and ordering contexts are built on the DbContext base and registered by the host of TASK-001 |
| TASK-003 | TASK-001 | the customers and reservations contexts are built on the DbContext base and registered by the host of TASK-001 |

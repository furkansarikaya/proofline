# Architecture: restaurant site

## Modules

The host composes the modules `Menu`, `Ordering`, `Customers` and `Reservations`; each module owns its persistence and
its own database schema. The `BuildingBlocks` project holds what every module shares.

The planned files of each module are decided when the module is designed.

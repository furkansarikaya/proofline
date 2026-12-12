# Architecture: restaurant site persistence

## Modules

Four modules, Menu, Ordering, Customers and Reservations, each with its own persistence project and the same layout
(`src/Modules/<Module>/<Module>.Persistence/`).

## Planned paths

Audit columns (created and changed time and user) on every entity, the same change in each module:
- `src/Modules/Menu/Menu.Persistence/Auditing/AuditInterceptor.cs`
- `src/Modules/Menu/Menu.Persistence/Auditing/AuditableEntity.cs`
- `src/Modules/Menu/Menu.Persistence/Configurations/AuditConfiguration.cs`
- `src/Modules/Menu/Menu.Persistence/MenuDbContext.cs`
- `src/Modules/Menu/Menu.Persistence/Migrations/20261211090000_AddAudit.cs`
- `src/Modules/Menu/Menu.Persistence/Migrations/20261211090000_AddAudit.Designer.cs`
- `src/Modules/Menu/Menu.Persistence/Migrations/MenuDbContextModelSnapshot.cs`
- `tests/Menu.Persistence.Tests/AuditTests.cs`
- `src/Modules/Ordering/Ordering.Persistence/Auditing/AuditInterceptor.cs`
- `src/Modules/Ordering/Ordering.Persistence/Auditing/AuditableEntity.cs`
- `src/Modules/Ordering/Ordering.Persistence/Configurations/AuditConfiguration.cs`
- `src/Modules/Ordering/Ordering.Persistence/OrderingDbContext.cs`
- `src/Modules/Ordering/Ordering.Persistence/Migrations/20261211090100_AddAudit.cs`
- `src/Modules/Ordering/Ordering.Persistence/Migrations/20261211090100_AddAudit.Designer.cs`
- `src/Modules/Ordering/Ordering.Persistence/Migrations/OrderingDbContextModelSnapshot.cs`
- `tests/Ordering.Persistence.Tests/AuditTests.cs`
- `src/Modules/Customers/Customers.Persistence/Auditing/AuditInterceptor.cs`
- `src/Modules/Customers/Customers.Persistence/Auditing/AuditableEntity.cs`
- `src/Modules/Customers/Customers.Persistence/Configurations/AuditConfiguration.cs`
- `src/Modules/Customers/Customers.Persistence/CustomersDbContext.cs`
- `src/Modules/Customers/Customers.Persistence/Migrations/20261211090200_AddAudit.cs`
- `src/Modules/Customers/Customers.Persistence/Migrations/20261211090200_AddAudit.Designer.cs`
- `src/Modules/Customers/Customers.Persistence/Migrations/CustomersDbContextModelSnapshot.cs`
- `tests/Customers.Persistence.Tests/AuditTests.cs`
- `src/Modules/Reservations/Reservations.Persistence/Auditing/AuditInterceptor.cs`
- `src/Modules/Reservations/Reservations.Persistence/Auditing/AuditableEntity.cs`
- `src/Modules/Reservations/Reservations.Persistence/Configurations/AuditConfiguration.cs`
- `src/Modules/Reservations/Reservations.Persistence/ReservationsDbContext.cs`
- `src/Modules/Reservations/Reservations.Persistence/Migrations/20261211090300_AddAudit.cs`
- `src/Modules/Reservations/Reservations.Persistence/Migrations/20261211090300_AddAudit.Designer.cs`
- `src/Modules/Reservations/Reservations.Persistence/Migrations/ReservationsDbContextModelSnapshot.cs`
- `tests/Reservations.Persistence.Tests/AuditTests.cs`

# Architecture: restaurant site persistence

## Modules

The host composes four modules. Each module owns its persistence project and its own database schema; the
building-blocks project holds what every module shares.

| module | owns | uses |
|---|---|---|
| BuildingBlocks | the module DbContext base, the unit of work, the outbox | - |
| Host | the web host, the module registration, the connection settings | BuildingBlocks, every module |
| Menu | dishes and categories | BuildingBlocks |
| Ordering | orders and order lines (an order line names a dish of Menu) | BuildingBlocks, Menu |
| Customers | customers and their contact details | BuildingBlocks |
| Reservations | tables and reservations (a reservation names a customer) | BuildingBlocks, Customers |

## Planned paths

BuildingBlocks:
- `src/BuildingBlocks/BuildingBlocks.csproj`
- `src/BuildingBlocks/Persistence/ModuleDbContext.cs`
- `src/BuildingBlocks/Persistence/UnitOfWork.cs`
- `src/BuildingBlocks/Persistence/OutboxMessage.cs`
- `src/BuildingBlocks/Persistence/PersistenceRegistration.cs`
- `tests/BuildingBlocks.Tests/UnitOfWorkTests.cs`

Host:
- `src/Host/Host.csproj`
- `src/Host/Program.cs`
- `src/Host/ModuleRegistration.cs`
- `src/Host/appsettings.json`
- `tests/Host.Tests/StartupTests.cs`

Menu:
- `src/Modules/Menu/Menu.Persistence/Menu.Persistence.csproj`
- `src/Modules/Menu/Menu.Persistence/MenuDbContext.cs`
- `src/Modules/Menu/Menu.Persistence/Entities/Dish.cs`
- `src/Modules/Menu/Menu.Persistence/Entities/Category.cs`
- `src/Modules/Menu/Menu.Persistence/Configurations/DishConfiguration.cs`
- `src/Modules/Menu/Menu.Persistence/Repositories/DishRepository.cs`
- `src/Modules/Menu/Menu.Persistence/Migrations/20261210120000_InitialMenu.cs`
- `src/Modules/Menu/Menu.Persistence/Migrations/20261210120000_InitialMenu.Designer.cs`
- `src/Modules/Menu/Menu.Persistence/Migrations/MenuDbContextModelSnapshot.cs`
- `tests/Menu.Persistence.Tests/DishRepositoryTests.cs`

Ordering:
- `src/Modules/Ordering/Ordering.Persistence/Ordering.Persistence.csproj`
- `src/Modules/Ordering/Ordering.Persistence/OrderingDbContext.cs`
- `src/Modules/Ordering/Ordering.Persistence/Entities/Order.cs`
- `src/Modules/Ordering/Ordering.Persistence/Entities/OrderLine.cs`
- `src/Modules/Ordering/Ordering.Persistence/Configurations/OrderConfiguration.cs`
- `src/Modules/Ordering/Ordering.Persistence/Repositories/OrderRepository.cs`
- `src/Modules/Ordering/Ordering.Persistence/Migrations/20261210120100_InitialOrdering.cs`
- `src/Modules/Ordering/Ordering.Persistence/Migrations/20261210120100_InitialOrdering.Designer.cs`
- `src/Modules/Ordering/Ordering.Persistence/Migrations/OrderingDbContextModelSnapshot.cs`
- `tests/Ordering.Persistence.Tests/OrderRepositoryTests.cs`

Customers:
- `src/Modules/Customers/Customers.Persistence/Customers.Persistence.csproj`
- `src/Modules/Customers/Customers.Persistence/CustomersDbContext.cs`
- `src/Modules/Customers/Customers.Persistence/Entities/Customer.cs`
- `src/Modules/Customers/Customers.Persistence/Entities/ContactDetails.cs`
- `src/Modules/Customers/Customers.Persistence/Configurations/CustomerConfiguration.cs`
- `src/Modules/Customers/Customers.Persistence/Repositories/CustomerRepository.cs`
- `src/Modules/Customers/Customers.Persistence/Migrations/20261210120200_InitialCustomers.cs`
- `src/Modules/Customers/Customers.Persistence/Migrations/20261210120200_InitialCustomers.Designer.cs`
- `src/Modules/Customers/Customers.Persistence/Migrations/CustomersDbContextModelSnapshot.cs`
- `tests/Customers.Persistence.Tests/CustomerRepositoryTests.cs`

Reservations:
- `src/Modules/Reservations/Reservations.Persistence/Reservations.Persistence.csproj`
- `src/Modules/Reservations/Reservations.Persistence/ReservationsDbContext.cs`
- `src/Modules/Reservations/Reservations.Persistence/Entities/Table.cs`
- `src/Modules/Reservations/Reservations.Persistence/Entities/Reservation.cs`
- `src/Modules/Reservations/Reservations.Persistence/Configurations/ReservationConfiguration.cs`
- `src/Modules/Reservations/Reservations.Persistence/Repositories/ReservationRepository.cs`
- `src/Modules/Reservations/Reservations.Persistence/Migrations/20261210120300_InitialReservations.cs`
- `src/Modules/Reservations/Reservations.Persistence/Migrations/20261210120300_InitialReservations.Designer.cs`
- `src/Modules/Reservations/Reservations.Persistence/Migrations/ReservationsDbContextModelSnapshot.cs`
- `tests/Reservations.Persistence.Tests/ReservationRepositoryTests.cs`

Documents:
- `docs/design/DATA.md`

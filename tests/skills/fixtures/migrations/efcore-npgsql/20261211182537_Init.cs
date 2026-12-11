using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

namespace App.Migrations;

/// <inheritdoc />
public partial class _20261211182537_Init : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.EnsureSchema(
            name: "menu");

        migrationBuilder.AlterDatabase()
            .Annotation("Npgsql:PostgresExtension:uuid-ossp", ",,");

        migrationBuilder.CreateSequence<int>(
            name: "OrderNo",
            schema: "menu",
            startValue: 100L,
            incrementBy: 5);

        migrationBuilder.CreateTable(
            name: "Menus",
            schema: "menu",
            columns: table => new
            {
                Id = table.Column<int>(type: "integer", nullable: false)
                    .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                Name = table.Column<string>(type: "text", nullable: false),
                Kind = table.Column<string>(type: "character varying(20)", maxLength: 20, nullable: false),
                Created = table.Column<DateTime>(type: "timestamp with time zone", nullable: false, defaultValueSql: "now()"),
                Key = table.Column<Guid>(type: "uuid", nullable: false),
                Price = table.Column<decimal>(type: "numeric(18,2)", precision: 18, scale: 2, nullable: false, defaultValue: 1.5m),
                Address_Street = table.Column<string>(type: "text", nullable: true),
                Address_City = table.Column<string>(type: "text", nullable: true),
                Version = table.Column<byte[]>(type: "bytea", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_Menus", x => x.Id);
                table.CheckConstraint("CK_Price", "\"Price\" >= 0");
            });

        migrationBuilder.CreateTable(
            name: "MenuItems",
            schema: "menu",
            columns: table => new
            {
                Id = table.Column<int>(type: "integer", nullable: false)
                    .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                Title = table.Column<string>(type: "text", nullable: false),
                MenuId = table.Column<int>(type: "integer", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_MenuItems", x => x.Id);
                table.ForeignKey(
                    name: "FK_MenuItems_Menus_MenuId",
                    column: x => x.MenuId,
                    principalSchema: "menu",
                    principalTable: "Menus",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.InsertData(
            schema: "menu",
            table: "Menus",
            columns: new[] { "Id", "Address_City", "Address_Street", "Created", "Key", "Kind", "Name", "Price", "Version" },
            values: new object[] { 1, "C", "S", new DateTime(2024, 1, 2, 3, 4, 5, 0, DateTimeKind.Utc), new Guid("11111111-2222-3333-4444-555555555555"), "Drink", "Main", 2.5m, new byte[0] });

        migrationBuilder.CreateIndex(
            name: "IX_MenuItems_MenuId",
            schema: "menu",
            table: "MenuItems",
            column: "MenuId");

        migrationBuilder.CreateIndex(
            name: "IX_Menus_Name",
            schema: "menu",
            table: "Menus",
            column: "Name",
            unique: true,
            filter: "\"Name\" IS NOT NULL");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(
            name: "MenuItems",
            schema: "menu");

        migrationBuilder.DropTable(
            name: "Menus",
            schema: "menu");

        migrationBuilder.AlterDatabase()
            .OldAnnotation("Npgsql:PostgresExtension:uuid-ossp", ",,");

        migrationBuilder.DropSequence(
            name: "OrderNo",
            schema: "menu");
    }
}

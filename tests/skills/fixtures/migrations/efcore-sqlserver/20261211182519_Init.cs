using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Migrations;

/// <inheritdoc />
public partial class _20261211182519_Init : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.EnsureSchema(
            name: "menu");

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
                Id = table.Column<int>(type: "int", nullable: false)
                    .Annotation("SqlServer:Identity", "1, 1"),
                Name = table.Column<string>(type: "nvarchar(450)", nullable: false),
                Kind = table.Column<string>(type: "nvarchar(20)", maxLength: 20, nullable: false),
                Created = table.Column<DateTime>(type: "datetime2", nullable: false, defaultValueSql: "GETUTCDATE()"),
                Key = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                Price = table.Column<decimal>(type: "decimal(18,2)", precision: 18, scale: 2, nullable: false, defaultValue: 1.5m),
                Address_Street = table.Column<string>(type: "nvarchar(max)", nullable: true),
                Address_City = table.Column<string>(type: "nvarchar(max)", nullable: true),
                Version = table.Column<byte[]>(type: "rowversion", rowVersion: true, nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_Menus", x => x.Id);
                table.CheckConstraint("CK_Price", "[Price] >= 0");
            });

        migrationBuilder.CreateTable(
            name: "MenuItems",
            schema: "menu",
            columns: table => new
            {
                Id = table.Column<int>(type: "int", nullable: false)
                    .Annotation("SqlServer:Identity", "1, 1"),
                Title = table.Column<string>(type: "nvarchar(max)", nullable: false),
                MenuId = table.Column<int>(type: "int", nullable: false)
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
            columns: new[] { "Id", "Address_City", "Address_Street", "Created", "Key", "Kind", "Name", "Price" },
            values: new object[] { 1, "C", "S", new DateTime(2024, 1, 2, 3, 4, 5, 0, DateTimeKind.Utc), new Guid("11111111-2222-3333-4444-555555555555"), "Drink", "Main", 2.5m });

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
            filter: "[Name] IS NOT NULL");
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

        migrationBuilder.DropSequence(
            name: "OrderNo",
            schema: "menu");
    }
}

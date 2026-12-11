using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Migrations;

/// <inheritdoc />
public partial class _20261211141055_AddMenu : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.EnsureSchema(
            name: "menu");

        migrationBuilder.CreateTable(
            name: "Menus",
            schema: "menu",
            columns: table => new
            {
                Id = table.Column<int>(type: "INTEGER", nullable: false)
                    .Annotation("Sqlite:Autoincrement", true),
                Name = table.Column<string>(type: "TEXT", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_Menus", x => x.Id);
            });

        migrationBuilder.CreateTable(
            name: "MenuItems",
            schema: "menu",
            columns: table => new
            {
                Id = table.Column<int>(type: "INTEGER", nullable: false)
                    .Annotation("Sqlite:Autoincrement", true),
                Title = table.Column<string>(type: "TEXT", nullable: false),
                Price = table.Column<decimal>(type: "TEXT", nullable: false),
                MenuId = table.Column<int>(type: "INTEGER", nullable: false)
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
            unique: true);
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
    }
}

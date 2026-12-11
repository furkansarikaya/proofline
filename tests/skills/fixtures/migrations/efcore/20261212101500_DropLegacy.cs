using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Migrations;

/// <inheritdoc />
public partial class _20261212101500_DropLegacy : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(
            name: "LegacyItems",
            schema: "menu");

        migrationBuilder.DropColumn(
            name: "Legacy",
            schema: "menu",
            table: "MenuItems");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>(
            name: "Legacy",
            schema: "menu",
            table: "MenuItems",
            type: "TEXT",
            nullable: true);

        migrationBuilder.CreateTable(
            name: "LegacyItems",
            schema: "menu",
            columns: table => new
            {
                Id = table.Column<int>(type: "INTEGER", nullable: false)
                    .Annotation("Sqlite:Autoincrement", true)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_LegacyItems", x => x.Id);
            });
    }
}

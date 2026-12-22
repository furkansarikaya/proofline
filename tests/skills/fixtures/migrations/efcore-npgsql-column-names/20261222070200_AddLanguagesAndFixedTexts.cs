using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace App.Modules.Localization.Infrastructure.Persistence.Migrations;

// EF migration identifiers contain underscores by design.
#pragma warning disable CA1707
/// <inheritdoc />
internal sealed partial class _20261222070200_AddLanguagesAndFixedTexts : Migration
{
    private static readonly string[] LanguageSeedColumns = ["id", "code", "created_at", "created_by", "deleted_at", "deleted_by", "direction", "is_active", "is_default", "name", "sort_order", "updated_at", "updated_by", "version"];
    private static readonly string[] FixedTextIndexColumns = ["text_key", "language_id"];
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "language",
            schema: "localization",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                code = table.Column<string>(type: "text", nullable: false),
                name = table.Column<string>(type: "text", nullable: false),
                direction = table.Column<string>(type: "text", nullable: false),
                sort_order = table.Column<int>(type: "integer", nullable: false),
                is_active = table.Column<bool>(type: "boolean", nullable: false),
                is_default = table.Column<bool>(type: "boolean", nullable: false, defaultValue: false),
                created_at = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                created_by = table.Column<string>(type: "text", nullable: true),
                updated_at = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                updated_by = table.Column<string>(type: "text", nullable: true),
                is_deleted = table.Column<bool>(type: "boolean", nullable: false, defaultValue: false),
                deleted_at = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                deleted_by = table.Column<string>(type: "text", nullable: true),
                version = table.Column<long>(type: "bigint", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_language", x => x.id);
                table.CheckConstraint("ck_language_code", "code ~ '^[a-z]{2,3}$'");
                table.CheckConstraint("ck_language_default_active", "NOT is_default OR (is_active AND NOT is_deleted)");
                table.CheckConstraint("ck_language_deleted_at", "NOT is_deleted OR deleted_at IS NOT NULL");
                table.CheckConstraint("ck_language_direction", "direction IN ('ltr', 'rtl')");
                table.CheckConstraint("ck_language_name", "btrim(name) <> '' AND char_length(name) <= 50");
            });

        migrationBuilder.CreateTable(
            name: "fixed_text_translation",
            schema: "localization",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                text_key = table.Column<string>(type: "text", nullable: false),
                language_id = table.Column<Guid>(type: "uuid", nullable: false),
                value = table.Column<string>(type: "text", nullable: true),
                created_at = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                created_by = table.Column<string>(type: "text", nullable: true),
                updated_at = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                updated_by = table.Column<string>(type: "text", nullable: true),
                version = table.Column<long>(type: "bigint", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_fixed_text_translation", x => x.id);
                table.CheckConstraint("ck_fixed_text_key", "text_key ~ '^[a-z][A-Za-z0-9]*([.][a-z][A-Za-z0-9]*)+$'");
                table.CheckConstraint("ck_fixed_text_value", "value IS NULL OR (btrim(value) <> '' AND char_length(value) <= 500)");
                table.ForeignKey(
                    name: "fk_fixed_text_translation_language_language_id",
                    column: x => x.language_id,
                    principalSchema: "localization",
                    principalTable: "language",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.InsertData(
            schema: "localization",
            table: "language",
            columns: LanguageSeedColumns,
            values: new object[] { new Guid("01940000-0000-7000-8000-000000000001"), "tr", new DateTime(2026, 12, 8, 0, 0, 0, 0, DateTimeKind.Utc), null, null, null, "ltr", true, true, "Türkçe", 1, null, null, 1L });

        migrationBuilder.CreateIndex(
            name: "ix_fixed_text_translation_language_id",
            schema: "localization",
            table: "fixed_text_translation",
            column: "language_id");

        migrationBuilder.CreateIndex(
            name: "ux_fixed_text_key_language",
            schema: "localization",
            table: "fixed_text_translation",
            columns: FixedTextIndexColumns,
            unique: true);

        migrationBuilder.CreateIndex(
            name: "ux_language_code_live",
            schema: "localization",
            table: "language",
            column: "code",
            unique: true,
            filter: "is_deleted = false");

        migrationBuilder.CreateIndex(
            name: "ux_language_single_default",
            schema: "localization",
            table: "language",
            column: "is_default",
            unique: true,
            filter: "is_default");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(
            name: "fixed_text_translation",
            schema: "localization");

        migrationBuilder.DropTable(
            name: "language",
            schema: "localization");
    }
}
#pragma warning restore CA1707

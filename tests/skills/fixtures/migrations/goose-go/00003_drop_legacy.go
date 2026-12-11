package migrations

import (
	"context"
	"database/sql"

	"github.com/pressly/goose/v3"
)

func init() {
	goose.AddMigrationContext(upDropLegacy, downDropLegacy)
}

func upDropLegacy(ctx context.Context, tx *sql.Tx) error {
	// This code is executed when the migration is applied.
	_, err := tx.ExecContext(ctx, "DROP TABLE legacy_items")
	return err
}

func downDropLegacy(ctx context.Context, tx *sql.Tx) error {
	// This code is executed when the migration is rolled back.
	_, err := tx.ExecContext(ctx, "CREATE TABLE legacy_items (id serial PRIMARY KEY)")
	return err
}

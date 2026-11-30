package app

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

func migrateExternalSchemaV16(ctx context.Context, conn *sql.Conn, driver string) error {
	var version int
	if err := conn.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0) FROM schema_migrations`).Scan(&version); err != nil {
		return err
	}
	if version >= 16 {
		return nil
	}
	if version != 15 {
		return errors.New("unexpected schema before v16")
	}
	var executor externalSchemaExecutor = conn
	var tx *sql.Tx
	if driver == databaseDriverPostgres {
		var err error
		tx, err = conn.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		executor = tx
	}
	statement := `CREATE INDEX idx_messages_mailbox_thread ON messages(mailbox_id,thread_id)`
	if driver == databaseDriverPostgres {
		statement = `CREATE INDEX IF NOT EXISTS idx_messages_mailbox_thread ON messages(mailbox_id,thread_id)`
	}
	if _, err := executor.ExecContext(ctx, statement); err != nil {
		if driver != databaseDriverMySQL || !strings.Contains(strings.ToLower(err.Error()), "duplicate key name") {
			return err
		}
	}
	if _, err := executor.ExecContext(ctx, `INSERT INTO schema_migrations(version,name,applied_at) VALUES(16,'external_schema_v16_thread_index',CURRENT_TIMESTAMP)`); err != nil {
		return err
	}
	if tx != nil {
		return tx.Commit()
	}
	return nil
}

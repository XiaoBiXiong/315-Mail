package app

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

func mailboxManagementTable() string {
	return `CREATE TABLE mailbox_management (
			mailbox_id VARCHAR(64) PRIMARY KEY REFERENCES mailboxes(id) ON DELETE CASCADE,
			owner_user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			note VARCHAR(500) NOT NULL DEFAULT '',
			group_name VARCHAR(80) NOT NULL DEFAULT '',
			pinned INTEGER NOT NULL DEFAULT 0,
			sort_order INTEGER NOT NULL DEFAULT 0,
			receiving_paused INTEGER NOT NULL DEFAULT 0,
			released_at VARCHAR(35),
			release_expires_at VARCHAR(35),
			updated_at VARCHAR(35) NOT NULL
		)`
}

func mailboxManagementSchema() []string {
	return []string{mailboxManagementTable(), `CREATE INDEX idx_mailbox_management_expiry ON mailbox_management(release_expires_at,mailbox_id)`}
}

func (a *App) migrateMailboxManagement(ctx context.Context) error {
	for _, statement := range mailboxManagementSchema() {
		statement = strings.Replace(statement, "CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ", 1)
		statement = strings.Replace(statement, "CREATE INDEX ", "CREATE INDEX IF NOT EXISTS ", 1)
		if _, err := a.db.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	return nil
}

func migrateExternalSchemaV17(ctx context.Context, conn *sql.Conn, driver string) error {
	var version int
	if err := conn.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0) FROM schema_migrations`).Scan(&version); err != nil {
		return err
	}
	if version >= 17 {
		return nil
	}
	if version != 16 {
		return errors.New("unexpected schema before v17")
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
	statement := mailboxManagementTable()
	if driver == databaseDriverMySQL {
		statement = postgresTableToMySQL(statement)
	}
	statement = strings.Replace(statement, "CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ", 1)
	if _, err := executor.ExecContext(ctx, statement); err != nil {
		return err
	}
	index := `CREATE INDEX IF NOT EXISTS idx_mailbox_management_expiry ON mailbox_management(release_expires_at,mailbox_id)`
	if driver == databaseDriverMySQL {
		index = strings.Replace(index, " IF NOT EXISTS", "", 1)
	}
	if _, err := executor.ExecContext(ctx, index); err != nil && !(driver == databaseDriverMySQL && strings.Contains(strings.ToLower(err.Error()), "duplicate key name")) {
		return err
	}
	if _, err := executor.ExecContext(ctx, `INSERT INTO schema_migrations(version,name,applied_at) VALUES(17,'external_schema_v17_mailbox_management',CURRENT_TIMESTAMP)`); err != nil {
		return err
	}
	if tx != nil {
		return tx.Commit()
	}
	return nil
}

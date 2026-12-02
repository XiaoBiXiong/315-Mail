package app

import (
	"context"
	"database/sql"
	"strings"
	"testing"
)

func TestThreadCountUsesCoveringIndex(t *testing.T) {
	a := newTestApp(t)
	rows, err := a.db.Query(`EXPLAIN QUERY PLAN SELECT COUNT(*) FROM messages WHERE mailbox_id=? AND thread_id=?`, "box", "thread")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	used := false
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		used = used || strings.Contains(detail, "COVERING INDEX idx_messages_mailbox_thread")
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if !used {
		t.Fatal("thread count must use the covering mailbox/thread index")
	}
}

func assertThreadIndexUpgrade(t *testing.T, db *sql.DB, driver string) {
	t.Helper()
	ctx := context.Background()
	conn, err := db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	drop := `DROP INDEX idx_messages_mailbox_thread`
	if driver == databaseDriverMySQL {
		drop += ` ON messages`
	}
	if _, err := conn.ExecContext(ctx, drop); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx, `DELETE FROM schema_migrations WHERE version>=16`); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err := migrateExternalSchemaV16(ctx, conn, driver); err != nil {
			t.Fatal(err)
		}
	}
	if err := migrateExternalSchemaV17(ctx, conn, driver); err != nil {
		t.Fatal(err)
	}
	if err := migrateExternalSchemaV18(ctx, conn, driver); err != nil {
		t.Fatal(err)
	}
	if err := migrateExternalSchemaV19(ctx, conn, driver); err != nil {
		t.Fatal(err)
	}
	if err := migrateExternalSchemaV20(ctx, conn, driver); err != nil {
		t.Fatal(err)
	}
	if err := migrateExternalSchemaV21(ctx, conn, driver); err != nil {
		t.Fatal(err)
	}
	query := `SELECT COUNT(*) FROM pg_indexes WHERE schemaname=current_schema() AND tablename='messages' AND indexname='idx_messages_mailbox_thread'`
	want := 1
	if driver == databaseDriverMySQL {
		query = `SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='messages' AND index_name='idx_messages_mailbox_thread'`
		want = 2
	}
	var got int
	if err := conn.QueryRowContext(ctx, query).Scan(&got); err != nil || got != want {
		t.Fatalf("thread index after upgrade: got %d want %d, error %v", got, want, err)
	}
}

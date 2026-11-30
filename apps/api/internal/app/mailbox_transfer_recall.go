package app

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

var transferRecallColumns = []struct{ name, definition string }{
	{"accepted_at", "VARCHAR(35) NOT NULL DEFAULT ''"},
	{"cooldown_minutes", "INTEGER NOT NULL DEFAULT -1"},
}

func migrateExternalSchemaV19(ctx context.Context, conn *sql.Conn, driver string) error {
	var version int
	if err := conn.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0) FROM schema_migrations`).Scan(&version); err != nil {
		return err
	}
	if version >= 19 {
		return nil
	}
	if version != 18 {
		return errors.New("unexpected schema before v19")
	}
	for _, c := range transferRecallColumns {
		query := `SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='mailbox_push_requests' AND column_name=?`
		if driver == databaseDriverPostgres {
			query = `SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='mailbox_push_requests' AND column_name=$1`
		}
		var n int
		if err := conn.QueryRowContext(ctx, query, c.name).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			if _, err := conn.ExecContext(ctx, "ALTER TABLE mailbox_push_requests ADD COLUMN "+c.name+" "+c.definition); err != nil {
				return err
			}
		}
	}
	_, err := conn.ExecContext(ctx, `INSERT INTO schema_migrations(version,name,applied_at) VALUES(19,'external_schema_v19_transfer_recall',CURRENT_TIMESTAMP)`)
	return err
}

func (a *App) mailboxTransferWorker(ctx context.Context) {
	for {
		if err := a.finalizeDueMailboxTransfers(ctx); err != nil && ctx.Err() == nil {
			a.log.Warn("mailbox transfer finalization deferred", "error", err)
		}
		timer := time.NewTimer(time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (a *App) finalizeDueMailboxTransfers(ctx context.Context) error {
	a.transferWorkerMu.Lock()
	defer a.transferWorkerMu.Unlock()
	if a.transferRetryAfter == nil {
		a.transferRetryAfter = map[string]time.Time{}
	}
	rows, err := a.db.QueryContext(ctx, `SELECT id,to_user_id,cooldown_until,version FROM mailbox_push_requests WHERE status='pending' AND accepted_at<>'' ORDER BY cooldown_until,id`)
	if err != nil {
		return err
	}
	type request struct {
		id, to, deadline string
		version          int
	}
	var pending []request
	for rows.Next() {
		var x request
		if err = rows.Scan(&x.id, &x.to, &x.deadline, &x.version); err != nil {
			rows.Close()
			return err
		}
		pending = append(pending, x)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	active := make(map[string]bool, len(pending))
	for _, x := range pending {
		active[x.id] = true
	}
	for id := range a.transferRetryAfter {
		if !active[id] {
			delete(a.transferRetryAfter, id)
		}
	}
	var failures []error
	for _, x := range pending {
		if err = ctx.Err(); err != nil {
			return err
		}
		deadline, e := time.Parse(time.RFC3339Nano, x.deadline)
		if e != nil || a.now().UTC().Before(deadline) {
			continue
		}
		if a.now().UTC().Before(a.transferRetryAfter[x.id]) {
			continue
		}
		_, failure := a.resolveMailboxTransfer(ctx, x.id, &User{ID: x.to}, "finalize")
		if failure == nil {
			delete(a.transferRetryAfter, x.id)
			continue
		}
		if failure.code >= 500 && failure.code != 507 {
			a.transferRetryAfter[x.id] = a.now().UTC().Add(30 * time.Second)
			failures = append(failures, errors.New(failure.message))
			continue
		}
		delete(a.transferRetryAfter, x.id)
		// A failed quota/ownership check leaves all mail with its original owner.
		// The version guard prevents overwriting a concurrent cancel or completion.
		stamp := a.now().UTC().Format(time.RFC3339Nano)
		_, err = a.db.ExecContext(ctx, `UPDATE mailbox_push_requests SET status='cancelled',resolved_by='transfer_worker',resolved_at=?,updated_at=?,version=version+1 WHERE id=? AND status='pending' AND accepted_at<>'' AND version=?`, stamp, stamp, x.id, x.version)
		if err != nil {
			failures = append(failures, err)
		}
	}
	return errors.Join(failures...)
}

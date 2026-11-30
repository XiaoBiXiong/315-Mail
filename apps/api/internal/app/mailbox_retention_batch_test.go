package app

import (
	"context"
	"fmt"
	"testing"
	"time"
)

func TestMailboxRetentionDrainsMultipleBatchesWithoutEarlyDeletion(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	assertMailboxRetentionBatchContract(t, a)
}

func assertMailboxRetentionBatchContract(t *testing.T, a *App) {
	t.Helper()
	user, primary, _ := managementFixture(t, a)
	now := time.Date(2026, 11, 26, 12, 0, 0, 0, time.UTC)
	a.now = func() time.Time { return now }
	past := now.Add(-time.Minute).Format(time.RFC3339Nano)
	for i := 0; i < 107; i++ {
		id := fmt.Sprintf("mb_retention_batch_%03d", i)
		local := fmt.Sprintf("retention-batch-%03d", i)
		if _, err := a.db.Exec(`INSERT INTO mailboxes(id,user_id,domain_id,local_part,address,display_name,password_hash,quota_mb,status,created_at,updated_at) VALUES(?,?,?,?,?,'Synthetic','synthetic',1024,'released',?,?)`, id, user.ID, primary.DomainID, local, local+"@lanqin.local", past, past); err != nil {
			t.Fatal(err)
		}
		expiry := past
		if i == 105 {
			expiry = now.Add(time.Nanosecond).Format(time.RFC3339Nano)
		}
		if i == 106 {
			expiry = now.Add(time.Hour).Format(time.RFC3339Nano)
		}
		if _, err := a.db.Exec(`INSERT INTO mailbox_management(mailbox_id,owner_user_id,released_at,release_expires_at,updated_at) VALUES(?,?,?,?,?)`, id, user.ID, past, expiry, past); err != nil {
			t.Fatal(err)
		}
	}
	count, err := a.cleanupExpiredMailboxes(context.Background())
	if err != nil || count != 105 {
		t.Fatalf("cleanup count=%d err=%v want=105", count, err)
	}
	var remaining int
	if err := a.db.QueryRow(`SELECT COUNT(*) FROM mailboxes WHERE id LIKE 'mb_retention_batch_%'`).Scan(&remaining); err != nil || remaining != 2 {
		t.Fatalf("retained=%d err=%v want=2", remaining, err)
	}
}

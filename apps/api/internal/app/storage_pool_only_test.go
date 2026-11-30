package app

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"
)

func setTestUserTotalStorageMB(t *testing.T, a *App, userID string, mb int) {
	t.Helper()
	limits := defaultPermissionLimits()
	limits.TotalStorageMB = mb
	group := newID("pg_storage_test")
	now := a.now().UTC().Format(time.RFC3339Nano)
	if _, err := a.db.Exec(`INSERT INTO permission_groups(id,name,permissions_json,limits_json,created_at,updated_at) SELECT ?,?,permissions_json,?,?,? FROM permission_groups WHERE id=?`, group, group, encodePermissionLimits(limits), now, now, PermissionGroupRegular); err != nil {
		t.Fatal(err)
	}
	if _, err := a.db.Exec(`INSERT INTO user_permission_groups(user_id,group_id,created_at) VALUES(?,?,?)`, userID, group, now); err != nil {
		t.Fatal(err)
	}
}

func TestMailboxStorageUsesOnlyOwnerTotalPool(t *testing.T) {
	a, admin, _, created, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	limits := defaultPermissionLimits()
	limits.TotalStorageMB = 3
	if _, err := a.db.Exec(`UPDATE permission_groups SET limits_json=? WHERE id=?`, encodePermissionLimits(limits), PermissionGroupRegular); err != nil {
		t.Fatal(err)
	}
	var result map[string]any
	if code := admin.do("POST", "/api/admin/mailboxes", map[string]any{"domainId": domain.ID, "localPart": "pool-only", "displayName": "Synthetic", "userId": created.ID, "quotaMb": 1}, &result); code != http.StatusCreated {
		t.Fatalf("create with ignored legacy quota: %d", code)
	}
	if _, ok := result["quotaMb"]; ok {
		t.Fatal("individual quota is still exposed")
	}
	first, ok := result["id"].(string)
	if !ok || first == "" {
		t.Fatal("missing mailbox id")
	}
	var saved int
	if err := a.db.QueryRow(`SELECT quota_mb FROM mailboxes WHERE id=?`, first).Scan(&saved); err != nil || saved != 0 {
		t.Fatalf("legacy per-mailbox default retained: %d %v", saved, err)
	}
	second, err := a.createMailbox(context.Background(), created.ID, domain.ID, "pool-second", "Synthetic", "Password123!", 1, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	// Existing backup columns must not restore an obsolete independent limit.
	if _, err := a.db.Exec(`UPDATE mailboxes SET quota_mb=1 WHERE id=?`, first); err != nil {
		t.Fatal(err)
	}
	folder, err := a.ensureFolder(context.Background(), first, "Inbox")
	if err != nil {
		t.Fatal(err)
	}
	msg := storedMessage{MailboxID: first, FolderID: folder, BodyText: strings.Repeat("a", 1200000), MessageID: "<pool-only-one@example.invalid>"}
	if _, err := a.insertMessage(context.Background(), msg, nil); err != nil {
		t.Fatalf("obsolete one-MB limit still applied: %v", err)
	}
	folder, err = a.ensureFolder(context.Background(), second, "Inbox")
	if err != nil {
		t.Fatal(err)
	}
	msg.MailboxID = second
	msg.FolderID = folder
	msg.MessageID = "<pool-only-two@example.invalid>"
	msg.BodyText = strings.Repeat("b", 2000000)
	if _, err := a.insertMessage(context.Background(), msg, nil); !errors.Is(err, errMailboxQuotaExceeded) {
		t.Fatalf("combined account limit bypass: %v", err)
	}
	limits.TotalStorageMB = 0
	if _, err := a.db.Exec(`UPDATE permission_groups SET limits_json=? WHERE id=?`, encodePermissionLimits(limits), PermissionGroupRegular); err != nil {
		t.Fatal(err)
	}
	if _, err := a.insertMessage(context.Background(), msg, nil); err != nil {
		t.Fatalf("unlimited total pool retained an independent cap: %v", err)
	}
}

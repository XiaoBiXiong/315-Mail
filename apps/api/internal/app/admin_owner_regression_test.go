package app

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestAdminMailboxOwnerIdentityAndTransfer(t *testing.T) {
	a, admin, _, owner, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	var target AdminUser
	if code := admin.do("POST", "/api/admin/users", map[string]any{"username": "recipient9", "displayName": "Recipient", "password": "OtherPassword123!", "role": "user"}, &target); code != http.StatusCreated {
		t.Fatalf("create recipient=%d", code)
	}
	mb := createTestMailbox(t, admin, domain.ID, "owned", "Synthetic", "", map[string]any{"userId": owner.ID})
	var identity string
	if err := a.db.QueryRow(`SELECT username FROM account_identities WHERE user_id=?`, owner.ID).Scan(&identity); err != nil {
		t.Fatal(err)
	}
	var list struct {
		Items []Mailbox `json:"items"`
	}
	if code := admin.do("GET", "/api/admin/mailboxes", nil, &list); code != 200 {
		t.Fatal(code)
	}
	found := false
	for _, item := range list.Items {
		if item.ID == mb.ID {
			found = true
			if item.UserUsername != identity || item.UserUsername == owner.Email {
				t.Fatalf("incorrect owner identity: %+v", item)
			}
		}
	}
	if !found {
		t.Fatal("mailbox missing")
	}
	stamp := time.Now().UTC().Format(time.RFC3339Nano)
	for _, op := range []struct {
		q    string
		args []any
	}{
		{`INSERT INTO mailbox_management(mailbox_id,owner_user_id,note,updated_at) VALUES(?,?,'private old owner note',?)`, []any{mb.ID, owner.ID, stamp}},
		{`INSERT INTO mailbox_shares(id,mailbox_id,owner_user_id,shared_with_user_id,scope,created_at,updated_at) VALUES('oldshare',?,?,?,'all',?,?)`, []any{mb.ID, owner.ID, target.ID, stamp, stamp}},
		{`INSERT INTO scheduled_sends(id,user_id,mailbox_id,payload_json,send_at,status,created_at,updated_at) VALUES('oldschedule',?,?,'{}',?,'pending',?,?)`, []any{owner.ID, mb.ID, stamp, stamp, stamp}},
		{`INSERT INTO mailbox_push_requests(id,mailbox_id,from_user_id,to_user_id,status,expires_at,created_at,updated_at) VALUES('oldpush',?,?,?,'pending',?,?,?)`, []any{mb.ID, owner.ID, target.ID, stamp, stamp, stamp}},
	} {
		if _, err := a.db.Exec(op.q, op.args...); err != nil {
			t.Fatal(err)
		}
	}
	payload := map[string]any{"userId": target.ID, "displayName": "Transferred", "status": "active"}
	var updated Mailbox
	if code := admin.do("POST", "/api/admin/mailboxes/"+mb.ID, payload, &updated); code != 200 {
		t.Fatalf("transfer=%d", code)
	}
	if updated.UserID != target.ID || updated.UserUsername != "recipient9" {
		t.Fatalf("wrong transfer identity: %+v", updated)
	}
	var gotHash, wantHash string
	if err := a.db.QueryRow(`SELECT password_hash FROM mailboxes WHERE id=?`, mb.ID).Scan(&gotHash); err != nil {
		t.Fatal(err)
	}
	if err := a.db.QueryRow(`SELECT password_hash FROM users WHERE id=?`, target.ID).Scan(&wantHash); err != nil {
		t.Fatal(err)
	}
	if gotHash != wantHash {
		t.Fatal("mailbox still uses old owner's credential")
	}
	for _, q := range []string{
		`SELECT COUNT(*) FROM mailbox_management WHERE mailbox_id=?`,
		`SELECT COUNT(*) FROM mailbox_shares WHERE mailbox_id=? AND revoked_at IS NULL`,
		`SELECT COUNT(*) FROM scheduled_sends WHERE mailbox_id=? AND status='pending'`,
		`SELECT COUNT(*) FROM mailbox_push_requests WHERE mailbox_id=? AND status='pending'`,
	} {
		var n int
		if err := a.db.QueryRow(q, mb.ID).Scan(&n); err != nil || n != 0 {
			t.Fatalf("stale access n=%d err=%v", n, err)
		}
	}
}

func TestAdminMailboxTransferRejectsFullOwnerWithoutMutation(t *testing.T) {
	a, admin, _, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	mb := createTestMailbox(t, admin, domain.ID, "transfer-source", "Source", "Password123!", nil)
	createTestMailbox(t, admin, domain.ID, "already-owned", "Target", "", map[string]any{"userId": target.ID})
	setRegularGroupMailboxLimit(t, admin, 1)
	if code := admin.do("POST", "/api/admin/mailboxes/"+mb.ID, map[string]any{"userId": target.ID, "displayName": "Changed", "status": "active"}, nil); code != http.StatusConflict {
		t.Fatalf("full recipient code=%d", code)
	}
	got, err := a.mailboxByID(t.Context(), mb.ID)
	if err != nil || got.UserID != mb.UserID || got.DisplayName != mb.DisplayName {
		t.Fatalf("rejected transfer changed mailbox: %+v %v", got, err)
	}
}

func TestAdminMailboxTransferChecksCombinedStorage(t *testing.T) {
	a, admin, _, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	source := createTestMailbox(t, admin, domain.ID, "storage-source", "Source", "Password123!", nil)
	owned := createTestMailbox(t, admin, domain.ID, "storage-owned", "Owned", "", map[string]any{"userId": target.ID})
	limits := defaultPermissionLimits()
	limits.TotalStorageMB = 1
	if _, err := a.db.Exec(`UPDATE permission_groups SET limits_json=? WHERE id=?`, encodePermissionLimits(limits), PermissionGroupRegular); err != nil {
		t.Fatal(err)
	}
	for _, mb := range []Mailbox{source, owned} {
		folder, err := a.ensureFolder(t.Context(), mb.ID, "Inbox")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = a.insertMessage(t.Context(), storedMessage{MailboxID: mb.ID, FolderID: folder, BodyText: strings.Repeat("x", 600000), MessageID: "<" + mb.ID + "@synthetic.test>"}, nil); err != nil {
			t.Fatal(err)
		}
	}
	payload := map[string]any{"userId": target.ID, "displayName": "Changed", "status": "active"}
	if code := admin.do("POST", "/api/admin/mailboxes/"+source.ID, payload, nil); code != http.StatusInsufficientStorage {
		t.Fatalf("combined quota response=%d", code)
	}
	got, err := a.mailboxByID(t.Context(), source.ID)
	if err != nil || got.UserID != source.UserID {
		t.Fatal("failed transfer changed owner", err)
	}
	limits.TotalStorageMB = 2
	if _, err = a.db.Exec(`UPDATE permission_groups SET limits_json=? WHERE id=?`, encodePermissionLimits(limits), PermissionGroupRegular); err != nil {
		t.Fatal(err)
	}
	if code := admin.do("POST", "/api/admin/mailboxes/"+source.ID, payload, nil); code != 200 {
		t.Fatalf("increased quota response=%d", code)
	}
	used, err := userStorageUsed(t.Context(), a.db, target.ID)
	if err != nil || used != 1200000 {
		t.Fatalf("usage=%d err=%v", used, err)
	}
}

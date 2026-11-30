package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func regressionDueTransfer(t *testing.T, a *App, box, from, to, id string) {
	t.Helper()
	now := a.now().UTC()
	stamp := now.Format(time.RFC3339Nano)
	_, err := a.db.Exec(`INSERT INTO mailbox_push_requests(id,mailbox_id,from_user_id,to_user_id,status,expires_at,created_at,updated_at,cooldown_minutes,accepted_at,cooldown_until) VALUES(?,?,?,?,'pending',?,?,?,1,?,?)`, id, box, from, to, now.Add(time.Hour).Format(time.RFC3339Nano), stamp, stamp, stamp, now.Add(-time.Minute).Format(time.RFC3339Nano))
	if err != nil {
		t.Fatal(err)
	}
}

func TestRegressionStorageFailureBlocksLaterTransfers(t *testing.T) {
	a, _, _, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	sender, _, _ := a.userByEmail(t.Context(), a.cfg.AdminEmail)
	boxes := []string{}
	for _, name := range []string{"blocked", "later"} {
		id, e := a.createMailbox(t.Context(), sender.ID, domain.ID, name, name, "Password123!", 1, "active", nil)
		if e != nil {
			t.Fatal(e)
		}
		boxes = append(boxes, id)
	}
	folder, e := a.ensureFolder(t.Context(), boxes[0], "Inbox")
	if e != nil {
		t.Fatal(e)
	}
	id, e := a.insertMessage(t.Context(), storedMessage{MailboxID: boxes[0], FolderID: folder, BodyText: "sample"}, nil)
	if e != nil {
		t.Fatal(e)
	}
	a.db.Exec(`UPDATE messages SET size_bytes=? WHERE id=?`, 2*1024*1024, id)
	var raw string
	a.db.QueryRow(`SELECT limits_json FROM permission_groups WHERE id=?`, PermissionGroupRegular).Scan(&raw)
	var limits map[string]any
	json.Unmarshal([]byte(raw), &limits)
	limits["totalStorageMb"] = 1
	data, _ := json.Marshal(limits)
	a.db.Exec(`UPDATE permission_groups SET limits_json=? WHERE id=?`, string(data), PermissionGroupRegular)
	for i, b := range boxes {
		rid := []string{"audit-first", "audit-later"}[i]
		regressionDueTransfer(t, a, b, sender.ID, target.ID, rid)
	}
	for attempt := 0; attempt < 2; attempt++ {
		err := a.finalizeDueMailboxTransfers(t.Context())
		if err != nil {
			t.Fatal(err)
		}
	}
	var first, second string
	a.db.QueryRow(`SELECT status FROM mailbox_push_requests WHERE id='audit-first'`).Scan(&first)
	a.db.QueryRow(`SELECT status FROM mailbox_push_requests WHERE id='audit-later'`).Scan(&second)
	t.Logf("regression result: storage rejection leaves first=%s later=%s after two worker passes", first, second)
	if first != "cancelled" || second != "accepted" {
		t.Fatal(first, second)
	}
}

func TestRegressionEmptyMailboxCount(t *testing.T) {
	a, _, user, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	_, e := a.createMailbox(t.Context(), target.ID, domain.ID, "empty", "Empty", "Password123!", 1, "active", nil)
	if e != nil {
		t.Fatal(e)
	}
	var result MailStats
	if code := user.do("GET", "/api/me/stats", nil, &result); code != 200 {
		t.Fatal(code)
	}
	var actual int
	a.db.QueryRow(`SELECT COUNT(*) FROM messages m JOIN mailboxes b ON b.id=m.mailbox_id WHERE b.user_id=?`, target.ID).Scan(&actual)
	t.Logf("regression result: actual messages=%d stats.TotalMessages=%d", actual, result.TotalMessages)
	if actual != 0 || result.TotalMessages != 0 {
		t.Fatal(actual, result)
	}
}

func TestRegressionShareAfterOwnerChanged(t *testing.T) {
	a, admin, newOwner, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	sender, _, _ := a.userByEmail(t.Context(), a.cfg.AdminEmail)
	var third AdminUser
	if code := admin.do("POST", "/api/admin/users", map[string]any{"email": "third@example.test", "displayName": "Third", "role": "user", "password": "Password123!"}, &third); code != 201 {
		t.Fatal(code)
	}
	box, e := a.createMailbox(t.Context(), sender.ID, domain.ID, "reshare", "Test", "Password123!", 1, "active", nil)
	if e != nil {
		t.Fatal(e)
	}
	payload := map[string]any{"mailboxId": box, "sharedWithUserId": third.ID, "scope": "all", "expiresInDays": 0}
	if code := admin.do("POST", "/api/me/mailbox-shares", payload, nil); code != 201 {
		t.Fatal(code)
	}
	regressionDueTransfer(t, a, box, sender.ID, target.ID, "audit-reshare-transfer")
	if e = a.finalizeDueMailboxTransfers(t.Context()); e != nil {
		t.Fatal(e)
	}
	code := newOwner.do("POST", "/api/me/mailbox-shares", payload, nil)
	var oldOwner string
	var revoked any
	a.db.QueryRow(`SELECT owner_user_id,revoked_at FROM mailbox_shares WHERE mailbox_id=? AND shared_with_user_id=?`, box, third.ID).Scan(&oldOwner, &revoked)
	if code != 201 || oldOwner != target.ID || revoked != nil {
		t.Fatal(code, oldOwner, revoked)
	}
}

func TestRegressionRolledBackAttachmentOrphan(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	mb, e := a.mailboxByAddress(t.Context(), a.cfg.AdminEmail)
	if e != nil {
		t.Fatal(e)
	}
	folder, e := a.ensureFolder(t.Context(), mb.ID, "Inbox")
	if e != nil {
		t.Fatal(e)
	}
	tx, e := a.beginMessageTransaction(t.Context())
	if e != nil {
		t.Fatal(e)
	}
	id, e := a.insertMessageWithDB(t.Context(), tx, storedMessage{MailboxID: mb.ID, FolderID: folder, BodyText: "test"}, []AttachmentInput{{Filename: "sample.txt", ContentType: "text/plain", ContentBase64: "dGVzdA=="}})
	if e != nil {
		tx.Rollback()
		t.Fatal(e)
	}
	tx.Rollback()
	files, e := os.ReadDir(filepath.Join(a.cfg.DataDir, "attachments", id))
	if e != nil && !os.IsNotExist(e) {
		t.Fatal(e)
	}
	if len(files) != 0 {
		t.Fatal(files)
	}
	var rows int
	a.db.QueryRow(`SELECT COUNT(*) FROM attachments WHERE message_id=?`, id).Scan(&rows)
	t.Logf("regression result: rollback attachment DB rows=%d files=%d", rows, len(files))
	if rows != 0 {
		t.Fatal(rows)
	}
}

func TestRegressionDisabledUserNativeQuery(t *testing.T) {
	a, admin, user, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	box, e := a.createMailbox(t.Context(), target.ID, domain.ID, "native-auth", "Test", "Password123!", 1, "active", nil)
	if e != nil {
		t.Fatal(e)
	}
	if code := admin.do("POST", "/api/admin/users/"+target.ID, map[string]any{"displayName": "Quota", "role": "user", "disabled": true}, nil); code != 200 {
		t.Fatal(code)
	}
	code := user.do("GET", "/api/me", nil, nil)
	var count int
	e = a.db.QueryRow(`SELECT COUNT(*) FROM mailboxes WHERE lower(address)=lower(?) AND status='active'`, "native-auth@"+domain.Name).Scan(&count)
	if e != nil {
		t.Fatal(e)
	}
	var status string
	a.db.QueryRow(`SELECT status FROM mailboxes WHERE id=?`, box).Scan(&status)
	var policy struct{ Status int }
	policyHTTP := admin.do("POST", "/auth-policy", map[string]any{"login": "native-auth@" + domain.Name, "protocol": "imap"}, &policy)
	t.Logf("native policy: disabled web=%d mailbox=%s SQLmatches=%d policyHTTP=%d policyStatus=%d", code, status, count, policyHTTP, policy.Status)
	if code != 401 || count != 1 || policy.Status != -1 {
		t.Fatal(code, count, policy)
	}
}

func TestRegressionExternalBindingAfterTransfer(t *testing.T) {
	a, admin, _, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	a.cfg.ExternalIMAPEnabled = true
	sender, _, _ := a.userByEmail(t.Context(), a.cfg.AdminEmail)
	box, e := a.createMailbox(t.Context(), sender.ID, domain.ID, "external-binding", "Test", "Password123!", 1, "active", nil)
	if e != nil {
		t.Fatal(e)
	}
	now := a.now().UTC().Format(time.RFC3339Nano)
	accountID := "audit-external"
	_, e = a.db.Exec(`INSERT INTO external_imap_accounts(id,user_id,mailbox_id,name,host,port,tls_mode,username,password_ciphertext,storage_mode,sync_read_state,enabled,last_status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, accountID, sender.ID, box, "Synthetic", "imap.example.test", 993, externalIMAPTLS, "remote@example.test", "synthetic", externalIMAPStorageLocal, 0, 1, "idle", now, now)
	if e != nil {
		t.Fatal(e)
	}
	for _, clientPath := range []struct {
		client *testClient
		path   string
	}{
		{admin, "/api/admin/mailboxes/" + box},
		{&testClient{t: t, server: admin.server, bearer: createTestAPITokenWithScopes(t, admin, "audit-binding", []string{"mailboxes:write"})}, "/api/open/mailboxes/" + box},
	} {
		if code := clientPath.client.do("POST", clientPath.path, map[string]any{"userId": target.ID, "displayName": "Test", "status": "active"}, nil); code != 409 {
			t.Fatal("binding move accepted", code)
		}
	}
	regressionDueTransfer(t, a, box, sender.ID, target.ID, "audit-external-transfer")
	if e = a.finalizeDueMailboxTransfers(t.Context()); e != nil {
		t.Fatal(e)
	}
	var owner string
	a.db.QueryRow(`SELECT user_id FROM mailboxes WHERE id=?`, box).Scan(&owner)
	if owner != sender.ID {
		t.Fatal("external mailbox transferred")
	}
	account, e := a.externalIMAPAccountByID(t.Context(), accountID)
	if e != nil {
		t.Fatal(e)
	}
	// Defense in depth: a stale binding must not write after an out-of-band owner change.
	if _, e = a.db.Exec(`UPDATE mailboxes SET user_id=? WHERE id=?`, target.ID, box); e != nil {
		t.Fatal(e)
	}
	if _, e = a.externalIMAPAccountByID(t.Context(), accountID); e == nil {
		t.Fatal("stale external binding accepted")
	}
	folder, e := a.ensureFolder(t.Context(), box, "External Synthetic")
	if e != nil {
		t.Fatal(e)
	}
	if _, e = a.insertExternalIMAPMessageOnce(t.Context(), account, "INBOX", externalIMAPRemoteMessage{UID: 1, UIDValidity: 1}, storedMessage{MailboxID: box, FolderID: folder, BodyText: "private"}, nil); e == nil {
		t.Fatal("stale external import accepted")
	}

}

func TestRegressionDeletionFailureLeavesDamagedMessage(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	mb, e := a.mailboxByAddress(t.Context(), a.cfg.AdminEmail)
	if e != nil {
		t.Fatal(e)
	}
	folder, e := a.ensureFolder(t.Context(), mb.ID, "Inbox")
	if e != nil {
		t.Fatal(e)
	}
	id, e := a.insertMessage(t.Context(), storedMessage{MailboxID: mb.ID, FolderID: folder, BodyText: "Synthetic delete failure"}, []AttachmentInput{{Filename: "sample.txt", ContentBase64: "dGVzdA=="}})
	if e != nil {
		t.Fatal(e)
	}
	var path string
	a.db.QueryRow(`SELECT storage_path FROM attachments WHERE message_id=?`, id).Scan(&path)
	_, e = a.db.Exec(`CREATE TRIGGER audit_block_delete BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT,'synthetic database failure'); END`)
	if e != nil {
		t.Fatal(e)
	}
	if e = a.deleteMessage(t.Context(), id); e == nil {
		t.Fatal("expected database rejection")
	}
	var rows int
	a.db.QueryRow(`SELECT COUNT(*) FROM messages WHERE id=?`, id).Scan(&rows)
	_, fileErr := os.Stat(path)
	t.Logf("regression result: after failed DELETE messageRows=%d attachmentMissing=%t", rows, os.IsNotExist(fileErr))
	if rows != 1 || fileErr != nil {
		t.Fatal(rows, fileErr)
	}
}

func TestRegressionSenderDateBecomesReceivedDate(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	now := a.now().UTC()
	msg, _, e := a.parseMaildirMessage([]byte("From: sender@example.test\r\nTo: admin@lanqin.local\r\nDate: Tue, 01 Jan 2030 00:00:00 +0000\r\nSubject: Synthetic future date\r\n\r\nTest"), a.cfg.AdminEmail)
	if e != nil {
		t.Fatal(e)
	}
	t.Logf("regression result: localYear=%d receivedYear=%d senderYear=%d", now.Year(), msg.ReceivedAt.Year(), msg.SentAt.Year())
	if msg.ReceivedAt.Before(now) || msg.ReceivedAt.Year() == 2030 || msg.SentAt.Year() != 2030 {
		t.Fatal(msg.ReceivedAt)
	}
}

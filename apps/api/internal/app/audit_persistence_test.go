package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func assertAuditPersistenceContract(t *testing.T, a *App) {
	t.Helper()
	stopTestWorkers(a)
	var userID, domainID string
	if err := a.db.QueryRow(`SELECT id FROM users WHERE email=?`, a.cfg.AdminEmail).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if err := a.db.QueryRow(`SELECT id FROM domains ORDER BY id LIMIT 1`).Scan(&domainID); err != nil {
		t.Fatal(err)
	}
	box, err := a.createMailbox(t.Context(), userID, domainID, newID("filetx"), "Files", "Password123!", 1, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	folder, err := a.ensureFolder(t.Context(), box, "Inbox")
	if err != nil {
		t.Fatal(err)
	}
	for _, commit := range []bool{false, true} {
		tx, err := a.beginMessageTransaction(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		id, err := a.insertMessageWithDB(t.Context(), tx, storedMessage{MailboxID: box, FolderID: folder, BodyText: "test"}, []AttachmentInput{{Filename: "a.txt", ContentBase64: "dGVzdA=="}, {Filename: "b.txt", ContentBase64: "dGVzdA=="}})
		if err != nil {
			tx.Rollback()
			t.Fatal(err)
		}
		if commit {
			err = tx.Commit()
		} else {
			err = tx.Rollback()
		}
		if err != nil {
			t.Fatal(err)
		}
		files, err := os.ReadDir(filepath.Join(a.cfg.DataDir, "attachments", id))
		if !commit {
			if err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
			if len(files) != 0 {
				t.Fatal("rollback left attachment files")
			}
			continue
		}
		if err != nil || len(files) != 2 {
			t.Fatal(files, err)
		}
		if err = tx.Rollback(); err == nil {
			t.Fatal("committed transaction rolled back")
		}
		if err = a.deleteMessage(t.Context(), id); err != nil {
			t.Fatal(err)
		}
		var count int
		if err = a.db.QueryRow(`SELECT COUNT(*) FROM attachments WHERE message_id=?`, id).Scan(&count); err != nil || count != 0 {
			t.Fatal(count, err)
		}
	}
}

func TestAuditFixFileTransactionSQLiteContract(t *testing.T) {
	assertAuditPersistenceContract(t, newTestApp(t))
}

func TestAuditFixAuthReportDoesNotCountTwice(t *testing.T) {
	a, admin, _, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	_, err := a.createMailbox(t.Context(), target.ID, domain.ID, "auth-report", "Auth", "Password123!", 1, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	var raw string
	if err = a.db.QueryRow(`SELECT limits_json FROM permission_groups WHERE id=?`, PermissionGroupRegular).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var limits map[string]any
	if err = json.Unmarshal([]byte(raw), &limits); err != nil {
		t.Fatal(err)
	}
	limits["imapMinuteLimit"] = 1
	data, err := json.Marshal(limits)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.db.Exec(`UPDATE permission_groups SET limits_json=? WHERE id=?`, string(data), PermissionGroupRegular); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		command string
		want    int
	}{{"allow", 0}, {"report", 0}, {"allow", -1}} {
		var result struct{ Status int }
		if code := admin.do("POST", "/auth-policy?command="+tc.command, map[string]any{"login": "auth-report@" + domain.Name, "protocol": "imap"}, &result); code != 200 || result.Status != tc.want {
			t.Fatal(tc, code, result)
		}
	}
}

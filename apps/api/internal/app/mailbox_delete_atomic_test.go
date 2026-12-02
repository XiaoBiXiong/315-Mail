package app

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMailboxDeleteAtomicFiles(t *testing.T) {
	assertMailboxDeleteAtomicFiles(t, newTestApp(t))
}

func assertMailboxDeleteAtomicFiles(t *testing.T, a *App) {
	t.Helper()
	stopTestWorkers(a)
	root := a.cfg.MaildirRoot
	cookieName, ttl := a.cfg.CookieName, a.cfg.SessionTTLHours
	a.cfg.CookieName, a.cfg.SessionTTLHours = "lanqin_atomic_test", 24
	defer func() { a.cfg.CookieName, a.cfg.SessionTTLHours = cookieName, ttl }()
	a.cfg.MaildirRoot = t.TempDir()
	defer func() { a.cfg.MaildirRoot = root }()
	u, _, mb := managementFixture(t, a)
	folder, err := a.ensureFolder(t.Context(), mb.ID, "Inbox")
	if err != nil {
		t.Fatal(err)
	}
	mailRoot := filepath.Join(a.cfg.MaildirRoot, domainPart(mb.Address), mb.LocalPart, "Maildir", "new")
	if err = os.MkdirAll(mailRoot, 0700); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{}
	for i := 0; i < 2; i++ {
		raw := filepath.Join(mailRoot, fmt.Sprint("raw-", i))
		body := fmt.Sprint("synthetic mail ", i)
		if err = os.WriteFile(raw, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		files[raw] = body
		id, e := a.insertMessage(t.Context(), storedMessage{MailboxID: mb.ID, FolderID: folder, RawPath: raw, BodyText: body}, []AttachmentInput{{Filename: "sample.txt", ContentBase64: "c3ludGhldGlj"}})
		if e != nil {
			t.Fatal(e)
		}
		var path string
		if e = a.db.QueryRow("SELECT storage_path FROM attachments WHERE message_id=?", id).Scan(&path); e != nil {
			t.Fatal(e)
		}
		files[path] = "synthetic"
	}
	unindexed := filepath.Join(mailRoot, "unindexed")
	if err = os.WriteFile(unindexed, []byte("unindexed mail"), 0600); err != nil {
		t.Fatal(err)
	}
	files[unindexed] = "unindexed mail"
	link := linkCreate(t, a, u, mb.ID, true, "")
	ts := httptest.NewServer(a.Router())
	defer ts.Close()
	client := &testClient{t: t, server: ts}
	if code := client.do("POST", "/api/auth/login", map[string]string{"email": a.cfg.AdminEmail, "password": a.cfg.AdminPassword}, nil); code != 200 {
		t.Fatal(code)
	}
	drop := installMailboxDeleteFailure(t, a)
	if code := client.do("DELETE", "/api/admin/mailboxes/"+mb.ID, nil, nil); code != 500 {
		t.Fatal(code)
	}
	var count int
	if err = a.db.QueryRow("SELECT COUNT(*) FROM messages WHERE mailbox_id=?", mb.ID).Scan(&count); err != nil || count != 2 {
		t.Fatal(count, err)
	}
	for path, want := range files {
		got, e := os.ReadFile(path)
		if e != nil || string(got) != want {
			t.Fatalf("rollback failed for %s: %v", filepath.Base(path), e)
		}
	}
	if code := publicLinkRequest(a, link.Token, "", "").Code; code != 200 {
		t.Fatal("failed deletion revoked link", code)
	}
	drop()
	if code := client.do("DELETE", "/api/admin/mailboxes/"+mb.ID, nil, nil); code != 200 {
		t.Fatal(code)
	}
	for path := range files {
		if _, e := os.Stat(path); !os.IsNotExist(e) {
			t.Fatalf("deleted mailbox left file: %v", e)
		}
	}
	if code := publicLinkRequest(a, link.Token, "", "").Code; code != 404 {
		t.Fatal("deleted mailbox link survived", code)
	}
	if err = a.db.QueryRow("SELECT COUNT(*) FROM attachments WHERE message_id NOT IN (SELECT id FROM messages)").Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	if code := client.do("DELETE", "/api/admin/mailboxes/"+mb.ID, nil, nil); code != 404 {
		t.Fatal(code)
	}
}

func installMailboxDeleteFailure(t *testing.T, a *App) func() {
	t.Helper()
	var create, drop []string
	switch a.cfg.DBDriver {
	case databaseDriverPostgres:
		create = []string{`CREATE FUNCTION remediation_delete_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$`, `CREATE TRIGGER remediation_delete_failure BEFORE DELETE ON mailboxes FOR EACH ROW EXECUTE FUNCTION remediation_delete_failure()`}
		drop = []string{`DROP TRIGGER remediation_delete_failure ON mailboxes`, `DROP FUNCTION remediation_delete_failure()`}
	case databaseDriverMySQL:
		create = []string{`CREATE TRIGGER remediation_delete_failure BEFORE DELETE ON mailboxes FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='synthetic failure'`}
		drop = []string{`DROP TRIGGER remediation_delete_failure`}
	default:
		create = []string{`CREATE TRIGGER remediation_delete_failure BEFORE DELETE ON mailboxes BEGIN SELECT RAISE(ABORT,'synthetic failure'); END`}
		drop = []string{`DROP TRIGGER remediation_delete_failure`}
	}
	for _, query := range create {
		if _, err := a.db.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	done := false
	cleanup := func() {
		if !done {
			for _, query := range drop {
				if _, err := a.db.Exec(query); err != nil {
					t.Error(err)
				}
			}
			done = true
		}
	}
	t.Cleanup(cleanup)
	return cleanup
}

func TestSMTPSubmissionRefreshesAuthorization(t *testing.T) {
	for _, mode := range []string{"disabled", "permission", "transferred", "released"} {
		t.Run(mode, func(t *testing.T) {
			a, _, _, created, domain := setupQuotaTest(t)
			stopTestWorkers(a)
			id, err := a.createMailbox(t.Context(), created.ID, domain.ID, "fresh-auth", "", "Password123!", 0, "active", nil)
			if err != nil {
				t.Fatal(err)
			}
			u, mb, err := a.authenticateSubmission(t.Context(), "fresh-auth@quota.test", "Password123!")
			if err != nil {
				t.Fatal(err)
			}
			switch mode {
			case "disabled":
				_, err = a.db.Exec("UPDATE users SET disabled=1 WHERE id=?", u.ID)
			case "permission":
				var raw string
				a.db.QueryRow("SELECT permissions_json FROM permission_groups WHERE id=?", PermissionGroupRegular).Scan(&raw)
				var perms []string
				json.Unmarshal([]byte(raw), &perms)
				filtered := []string{}
				for _, p := range perms {
					if p != PermissionMailSend {
						filtered = append(filtered, p)
					}
				}
				_, err = a.db.Exec("UPDATE permission_groups SET permissions_json=? WHERE id=?", jsonEncode(filtered), PermissionGroupRegular)
			case "transferred":
				admin, _, e := a.userByEmail(t.Context(), a.cfg.AdminEmail)
				if e != nil {
					t.Fatal(e)
				}
				_, err = a.db.Exec("UPDATE mailboxes SET user_id=? WHERE id=?", admin.ID, id)
			case "released":
				_, err = a.db.Exec("UPDATE mailboxes SET status='released' WHERE id=?", id)
			}
			if err != nil {
				t.Fatal(err)
			}
			err = a.submitSMTPMessage(t.Context(), u, mb, mb.Address, []string{"target@example.test"}, strings.NewReader("From: fresh-auth@quota.test\r\nTo: target@example.test\r\n\r\nbody"))
			if err == nil {
				t.Fatal("stale SMTP authorization accepted")
			}
			var count int
			a.db.QueryRow("SELECT COUNT(*) FROM send_queue WHERE mailbox_id=?", id).Scan(&count)
			if count != 0 {
				t.Fatal("denied message queued")
			}
		})
	}
}

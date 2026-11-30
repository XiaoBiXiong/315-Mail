package app

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestConfiguredTransferLifecycle(t *testing.T) {
	for _, keep := range []bool{true, false} {
		t.Run(map[bool]string{true: "keep", false: "discard"}[keep], func(t *testing.T) {
			a, admin, user, target, domain := setupQuotaTest(t)
			stopTestWorkers(a)
			var me struct{ User User }
			if code := admin.do("GET", "/api/me", nil, &me); code != 200 {
				t.Fatal(code)
			}
			id, err := a.createMailbox(context.Background(), me.User.ID, domain.ID, "transfer-options", "Test", "Password123!", 10, "active", nil)
			if err != nil {
				t.Fatal(err)
			}
			box, err := a.mailboxByAddress(t.Context(), "transfer-options@quota.test")
			if err != nil {
				t.Fatal(err)
			}
			var folder string
			if err = a.db.QueryRow(`SELECT id FROM folders WHERE mailbox_id=? AND name='Inbox'`, id).Scan(&folder); err != nil {
				t.Fatal(err)
			}
			msg := insertSearchTestMessage(t, a, box, folder, "private transfer test")
			a.cfg.MaildirRoot = t.TempDir()
			dir := filepath.Join(a.cfg.MaildirRoot, "quota.test", "transfer-options", "Maildir", "new")
			if err = os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			raw := filepath.Join(dir, "indexed")
			unindexed := filepath.Join(dir, "unindexed")
			for _, p := range []string{raw, unindexed} {
				if err = os.WriteFile(p, []byte("From: sender@example.test\r\nSubject: synthetic\r\n\r\nbody"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if _, err = a.db.Exec(`UPDATE messages SET raw_path=? WHERE id=?`, raw, msg); err != nil {
				t.Fatal(err)
			}
			att := filepath.Join(a.cfg.DataDir, "transfer-attachment")
			if err = os.WriteFile(att, []byte("synthetic attachment"), 0600); err != nil {
				t.Fatal(err)
			}
			if _, err = a.db.Exec(`INSERT INTO attachments(id,message_id,filename,content_type,size_bytes,storage_path,created_at) VALUES(?,?,?,?,?,?,?)`, newID("att"), msg, "test.txt", "text/plain", 20, att, a.now().UTC().Format(time.RFC3339Nano)); err != nil {
				t.Fatal(err)
			}
			now := a.now()
			a.now = func() time.Time { return now }
			body := map[string]any{"mailboxId": id, "toUserId": target.ID, "keepMessages": keep, "cooldownMinutes": 1, "note": "  synthetic note  "}
			var request struct {
				ID            string
				CooldownUntil time.Time
			}
			path := "/api/me/mailboxes/" + id + "/transfer-requests"
			if code := admin.do("POST", path, body, &request); code != 201 {
				t.Fatalf("create %d", code)
			}
			if code := user.do("POST", path, body, nil); code != 404 {
				t.Fatalf("nonowner %d", code)
			}
			if code := user.do("POST", "/api/me/mailbox-push-requests/"+request.ID+"/accept", map[string]any{}, nil); code != 200 {
				t.Fatalf("immediate acceptance %d", code)
			}
			if code := admin.do("POST", "/api/me/mailbox-push-requests/"+request.ID+"/accept", map[string]any{}, nil); code != 403 {
				t.Fatalf("sender accept %d", code)
			}
			var list struct{ Items []mailboxPushRequest }
			if code := user.do("GET", "/api/me/mailbox-push-requests", nil, &list); code != 200 || len(list.Items) != 1 || list.Items[0].KeepMessages != keep || list.Items[0].Note != "synthetic note" {
				t.Fatalf("list %d %+v", code, list)
			}
			for _, p := range []string{raw, unindexed, att} {
				if _, err = os.Stat(p); err != nil {
					t.Fatalf("deleted before confirmation: %v", err)
				}
			}
			var beforeOwner string
			if err = a.db.QueryRow(`SELECT user_id FROM mailboxes WHERE id=?`, id).Scan(&beforeOwner); err != nil || beforeOwner != me.User.ID {
				t.Fatal("confirmation transferred early", err)
			}
			now = now.Add(59 * time.Second)
			if err = a.finalizeDueMailboxTransfers(t.Context()); err != nil {
				t.Fatal(err)
			}
			if err = a.db.QueryRow(`SELECT user_id FROM mailboxes WHERE id=?`, id).Scan(&beforeOwner); err != nil || beforeOwner != me.User.ID {
				t.Fatal("worker transferred early", err)
			}
			now = now.Add(time.Second)
			if code := admin.do("POST", "/api/me/mailbox-push-requests/"+request.ID+"/cancel", map[string]any{}, nil); code != 409 {
				t.Fatalf("late cancel %d", code)
			}
			if err = a.finalizeDueMailboxTransfers(t.Context()); err != nil {
				t.Fatal(err)
			}
			if code := user.do("POST", "/api/me/mailbox-push-requests/"+request.ID+"/accept", map[string]any{}, nil); code != 409 {
				t.Fatalf("replay %d", code)
			}
			var owner string
			if err = a.db.QueryRow(`SELECT user_id FROM mailboxes WHERE id=?`, id).Scan(&owner); err != nil || owner != target.ID {
				t.Fatalf("owner %s %v", owner, err)
			}
			var n int
			if err = a.db.QueryRow(`SELECT COUNT(*) FROM messages WHERE mailbox_id=?`, id).Scan(&n); err != nil {
				t.Fatal(err)
			}
			if (keep && n != 1) || (!keep && n != 0) {
				t.Fatalf("message count %d", n)
			}
			for _, p := range []string{raw, unindexed, att} {
				_, err = os.Stat(p)
				if keep && err != nil {
					t.Fatal(err)
				}
				if !keep && !os.IsNotExist(err) {
					t.Fatalf("file retained %s: %v", p, err)
				}
			}
			if err = a.migrate(t.Context()); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestConfiguredTransferCancelAndValidation(t *testing.T) {
	a, admin, user, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	var me struct{ User User }
	admin.do("GET", "/api/me", nil, &me)
	id, err := a.createMailbox(t.Context(), me.User.ID, domain.ID, "cancel-transfer", "Test", "Password123!", 10, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/me/mailboxes/" + id + "/transfer-requests"
	base := map[string]any{"mailboxId": id, "toUserId": target.ID, "keepMessages": false, "cooldownMinutes": 60, "note": "test"}
	for key, values := range map[string][]any{"cooldownMinutes": {0, -1, 1441, 1.5}, "keepMessages": {nil}, "note": {strings.Repeat("字", 501)}, "mailboxId": {"other"}, "toUserId": {me.User.ID}} {
		for _, v := range values {
			body := map[string]any{}
			for k, x := range base {
				body[k] = x
			}
			body[key] = v
			if code := admin.do("POST", path, body, nil); code != 400 {
				t.Fatalf("%s invalid %v: %d", key, v, code)
			}
		}
	}
	var req struct{ ID string }
	if code := admin.do("POST", path, base, &req); code != 201 {
		t.Fatal(code)
	}
	if code := user.do("POST", "/api/me/mailbox-push-requests/"+req.ID+"/cancel", map[string]any{}, nil); code != 403 {
		t.Fatal(code)
	}
	if code := admin.do("POST", "/api/me/mailbox-push-requests/"+req.ID+"/cancel", map[string]any{}, nil); code != 200 {
		t.Fatal(code)
	}
	var owner string
	a.db.QueryRow(`SELECT user_id FROM mailboxes WHERE id=?`, id).Scan(&owner)
	if owner != me.User.ID {
		t.Fatal("cancel changed ownership")
	}
	if code := admin.do("POST", path, base, &req); code != 201 {
		t.Fatalf("cancel did not release slot %d", code)
	}
}

func TestTransferFileRollbackAndBoundary(t *testing.T) {
	a, _, _, _, _ := setupQuotaTest(t)
	base := t.TempDir()
	file := filepath.Join(base, "synthetic")
	if err := os.WriteFile(file, []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	var staged transferPurge
	if err := staged.stage(file, base); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("file not staged")
	}
	a.finishTransferPurge(&staged, false)
	b, err := os.ReadFile(file)
	if err != nil || string(b) != "private" {
		t.Fatal("rollback lost mail", err)
	}
	if pathWithin(base, base) || pathWithin(base, filepath.Join(base, "..", "other")) {
		t.Fatal("unsafe boundary accepted")
	}
}

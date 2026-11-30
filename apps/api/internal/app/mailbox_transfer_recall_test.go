package app

import (
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

func assertTransferRecallContract(t *testing.T, a *App) {
	t.Helper()
	stopTestWorkers(a)
	originalNow, registration := a.now, a.cfg.OpenRegistration
	defer func() { a.now = originalNow; a.cfg.OpenRegistration = registration }()
	now := a.now().UTC()
	a.now = func() time.Time { return now }
	a.cfg.OpenRegistration = true
	server := httptest.NewServer(a.Router())
	defer server.Close()
	client := &testClient{t: t, server: server}
	var registered struct{ User User }
	if code := client.do("POST", "/api/auth/register", map[string]string{"username": "recall" + newID("usr")[:12], "password": "Password123!"}, &registered); code != 201 {
		t.Fatal(code)
	}
	sender, _, err := a.userByEmail(t.Context(), a.cfg.AdminEmail)
	if err != nil {
		t.Fatal(err)
	}
	primary, err := a.mailboxByAddress(t.Context(), a.cfg.AdminEmail)
	if err != nil {
		t.Fatal(err)
	}
	box, err := a.createMailbox(t.Context(), sender.ID, primary.DomainID, newID("recall"), "Recall", "Password123!", 10, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, cancel := range []bool{true, false} {
		id := newID("push")
		stamp := now.Format(time.RFC3339Nano)
		if _, err = a.db.Exec(`INSERT INTO mailbox_push_requests(id,mailbox_id,from_user_id,to_user_id,status,expires_at,created_at,updated_at,cooldown_minutes) VALUES(?,?,?,?,'pending',?,?,?,1)`, id, box, sender.ID, registered.User.ID, now.Add(time.Hour).Format(time.RFC3339Nano), stamp, stamp); err != nil {
			t.Fatal(err)
		}
		result, failure := a.resolveMailboxTransfer(t.Context(), id, &registered.User, "accept")
		if failure != nil || result["status"] != "cooling" {
			t.Fatalf("confirmation %+v %+v", result, failure)
		}
		var owner string
		if err = a.db.QueryRow(`SELECT user_id FROM mailboxes WHERE id=?`, box).Scan(&owner); err != nil || owner != sender.ID {
			t.Fatal("early handoff", err)
		}
		if cancel {
			if _, failure = a.resolveMailboxTransfer(t.Context(), id, sender, "cancelled"); failure != nil {
				t.Fatal(failure)
			}
		}
		now = now.Add(time.Minute)
		if err = a.finalizeDueMailboxTransfers(t.Context()); err != nil {
			t.Fatal(err)
		}
		var status string
		if err = a.db.QueryRow(`SELECT status FROM mailbox_push_requests WHERE id=?`, id).Scan(&status); err != nil {
			t.Fatal(err)
		}
		want := "accepted"
		if cancel {
			want = "cancelled"
		}
		if status != want {
			t.Fatalf("status %s want %s", status, want)
		}
	}
}

func TestTransferRecallDatabaseContract(t *testing.T) { assertTransferRecallContract(t, newTestApp(t)) }

func finishConfirmedTransferForTest(t *testing.T, a *App, id string) {
	t.Helper()
	stopTestWorkers(a)
	var deadline string
	if err := a.db.QueryRow(`SELECT cooldown_until FROM mailbox_push_requests WHERE id=?`, id).Scan(&deadline); err != nil {
		t.Fatal(err)
	}
	old := a.now
	a.now = func() time.Time { return parseTime(deadline) }
	defer func() { a.now = old }()
	if err := a.finalizeDueMailboxTransfers(t.Context()); err != nil {
		t.Fatal(err)
	}
}

func TestTransferUsernameSearchOnly(t *testing.T) {
	a, admin, _, target, _ := setupQuotaTest(t)
	stopTestWorkers(a)
	if _, err := a.db.Exec(`UPDATE account_identities SET username=? WHERE user_id=?`, "unique%name", target.ID); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		q string
		n int
	}{{"unique%", 1}, {"UNIQUE", 1}, {"Quota", 0}, {"example.net", 0}, {"%%", 0}, {"no-match", 0}} {
		var result struct{ Items []struct{ ID, Email string } }
		if code := admin.do("GET", "/api/me/share-users?q="+url.QueryEscape(tc.q), nil, &result); code != 200 || len(result.Items) != tc.n {
			t.Fatalf("search %q: %d %+v", tc.q, code, result)
		}
		if tc.n > 0 && (result.Items[0].ID != target.ID || result.Items[0].Email != "unique%name") {
			t.Fatal("wrong identity", result)
		}
	}
}

func TestTransferRecallAndQuotaAtDeadline(t *testing.T) {
	for _, mode := range []string{"recall", "full", "disabled", "complete"} {
		t.Run(mode, func(t *testing.T) {
			a, admin, user, target, domain := setupQuotaTest(t)
			stopTestWorkers(a)
			var me struct{ User User }
			admin.do("GET", "/api/me", nil, &me)
			id, err := a.createMailbox(t.Context(), me.User.ID, domain.ID, "recall-test", "Test", "Password123!", 10, "active", nil)
			if err != nil {
				t.Fatal(err)
			}
			now := a.now().UTC()
			a.now = func() time.Time { return now }
			var req struct{ ID string }
			path := "/api/me/mailboxes/" + id + "/transfer-requests"
			body := map[string]any{"mailboxId": id, "toUserId": target.ID, "keepMessages": false, "cooldownMinutes": 1}
			if code := admin.do("POST", path, body, &req); code != 201 {
				t.Fatal(code)
			}
			now = now.Add(23*time.Hour + 59*time.Minute + 30*time.Second)
			for _, login := range []struct {
				client          *testClient
				email, password string
			}{{admin, a.cfg.AdminEmail, a.cfg.AdminPassword}, {user, target.Email, "Password123!"}} {
				if code := login.client.do("POST", "/api/auth/login", map[string]string{"email": login.email, "password": login.password}, nil); code != 200 {
					t.Fatalf("refresh session %d", code)
				}
			}
			var confirmed struct {
				Status        string
				CooldownUntil time.Time
			}
			route := "/api/me/mailbox-push-requests/" + req.ID
			if code := user.do("POST", route+"/accept", map[string]any{}, &confirmed); code != 200 || confirmed.Status != "cooling" || !confirmed.CooldownUntil.Equal(now.Add(time.Minute)) {
				t.Fatalf("accept %d %+v", code, confirmed)
			}
			if code := admin.do("POST", path, body, nil); code != 409 {
				t.Fatalf("duplicate during cooldown %d", code)
			}
			if code := user.do("POST", route+"/reject", map[string]any{}, nil); code != 409 {
				t.Fatalf("repeat decision %d", code)
			}
			now = now.Add(45 * time.Second)
			var list struct{ Items []mailboxPushRequest }
			if code := user.do("GET", "/api/me/mailbox-push-requests", nil, &list); code != 200 || len(list.Items) != 1 || list.Items[0].Status != "cooling" {
				t.Fatalf("accepted request expired %d %+v", code, list)
			}
			if err = a.migrate(t.Context()); err != nil {
				t.Fatal(err)
			}
			if mode == "recall" {
				if code := admin.do("POST", route+"/cancel", map[string]any{}, nil); code != 200 {
					t.Fatal(code)
				}
			}
			if mode == "full" {
				setRegularGroupMailboxLimit(t, admin, 1)
				if _, err = a.createMailbox(t.Context(), target.ID, domain.ID, "occupied", "Test", "Password123!", 10, "active", nil); err != nil {
					t.Fatal(err)
				}
			}
			if mode == "disabled" {
				if _, err = a.db.Exec(`UPDATE users SET disabled=1 WHERE id=?`, target.ID); err != nil {
					t.Fatal(err)
				}
			}
			now = now.Add(15 * time.Second)
			if err = a.finalizeDueMailboxTransfers(t.Context()); err != nil {
				t.Fatal(err)
			}
			if err = a.finalizeDueMailboxTransfers(t.Context()); err != nil {
				t.Fatal(err)
			}
			var owner, status string
			if err = a.db.QueryRow(`SELECT user_id FROM mailboxes WHERE id=?`, id).Scan(&owner); err != nil {
				t.Fatal(err)
			}
			if err = a.db.QueryRow(`SELECT status FROM mailbox_push_requests WHERE id=?`, req.ID).Scan(&status); err != nil {
				t.Fatal(err)
			}
			wantOwner, wantStatus := me.User.ID, "cancelled"
			if mode == "recall" {
				wantStatus = "cancelled"
			}
			if mode == "complete" {
				wantStatus = "accepted"
				wantOwner = target.ID
			}
			if owner != wantOwner || status != wantStatus {
				t.Fatalf("owner/status %s %s want %s %s", owner, status, wantOwner, wantStatus)
			}
		})
	}
}

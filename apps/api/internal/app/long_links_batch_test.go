package app

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestLongLinkNewMailboxBatch(t *testing.T) { assertLongLinkNewMailboxBatch(t, newTestApp(t)) }
func assertLongLinkNewMailboxBatch(t *testing.T, a *App) {
	t.Helper()
	stopTestWorkers(a)
	oldCookie, oldTTL := a.cfg.CookieName, a.cfg.SessionTTLHours
	a.cfg.CookieName = "lanqin_batch_test"
	a.cfg.SessionTTLHours = 24
	defer func() { a.cfg.CookieName = oldCookie; a.cfg.SessionTTLHours = oldTTL }()
	owner, primary, _ := managementFixture(t, a)
	ts := httptest.NewServer(a.Router())
	defer ts.Close()
	client := &testClient{t: t, server: ts}
	if code := client.do("POST", "/api/auth/login", map[string]string{"email": a.cfg.AdminEmail, "password": a.cfg.AdminPassword}, nil); code != 200 {
		t.Fatal(code)
	}
	type result struct {
		Items    []LongLink
		Failures []map[string]string
	}
	var res result
	payload := map[string]any{"mode": "custom", "domainId": primary.DomainID, "ownerId": owner.ID, "addresses": []string{"batch-one", "batch-two@" + strings.Split(primary.Address, "@")[1]}, "expiresAt": a.now().Add(time.Hour).Format(time.RFC3339), "password": ""}
	if code := client.do("POST", "/api/admin/long-links", payload, &res); code != 201 || len(res.Items) != 2 || len(res.Failures) != 0 {
		t.Fatal(code, res)
	}
	for _, l := range res.Items {
		if l.HasPassword || len(l.Token) != 43 || strings.Contains(l.Token, "@") {
			t.Fatal("unexpected password/address in token")
		}
		if w := publicLinkRequest(a, l.Token, "", ""); w.Code != 200 {
			t.Fatal("no-password read failed", w.Code, w.Body.String())
		}
	}
	payload["addresses"] = []string{"batch-one", "bad/address", "outside@other.test", "Batch-Three", "batch-three"}
	if code := client.do("POST", "/api/admin/long-links", payload, &res); code != 201 || len(res.Items) != 1 || len(res.Failures) != 4 {
		t.Fatal("collision validation", code, res)
	}
	payload["mode"] = "random"
	delete(payload, "addresses")
	payload["count"] = 100
	if code := client.do("POST", "/api/admin/long-links", payload, &res); code != 201 || len(res.Items) != 100 || len(res.Failures) != 0 {
		t.Fatal("random batch", code, res)
	}
	seen := map[string]bool{}
	for _, l := range res.Items {
		local, _, ok := strings.Cut(l.Address, "@")
		if !ok || len(local) != 8 || strings.IndexFunc(local, func(r rune) bool { return !strings.ContainsRune("abcdefghijklmnopqrstuvwxyz0123456789", r) }) >= 0 {
			t.Fatal("random mailbox must have an eight-character lowercase alphanumeric prefix", l.Address)
		}
		if len(l.Token) != 43 {
			t.Fatal("mailbox shortening changed link token length")
		}
		if seen[l.Address] {
			t.Fatal("duplicate random address")
		}
		seen[l.Address] = true
	}
	payload["count"] = 101
	if code := client.do("POST", "/api/admin/long-links", payload, nil); code != 400 {
		t.Fatal("batch bound bypass", code)
	}
	var options map[string]json.RawMessage
	if code := client.do("GET", "/api/admin/long-links/options", nil, &options); code != 200 || len(options["domains"]) == 0 {
		t.Fatal("options", code)
	}
	var before int
	a.db.QueryRow(`SELECT COUNT(*) FROM mailboxes WHERE user_id=?`, owner.ID).Scan(&before)
	limited := *owner
	limited.Limits.MaxLongLinks = 1
	req := longLinkInput{DomainID: primary.DomainID, ExpiresAt: a.now().Add(time.Hour).Format(time.RFC3339)}
	if _, err := a.createNewLongLink(t.Context(), owner, &limited, req, "must-rollback", "must-rollback@"+strings.Split(primary.Address, "@")[1], ""); err == nil {
		t.Fatal("quota bypass")
	}
	var after int
	a.db.QueryRow(`SELECT COUNT(*) FROM mailboxes WHERE user_id=?`, owner.ID).Scan(&after)
	if after != before {
		t.Fatal("orphan mailbox after link failure")
	}
	locked := linkCreate(t, a, owner, primary.ID, true, "secret123")
	w := publicLinkRequest(a, locked.Token, "", "")
	if w.Code != 401 || w.Header().Get("X-Long-Link-Error") != "password_required" {
		t.Fatal("missing password challenge marker")
	}
	if w = publicLinkRequest(a, locked.Token, "secret123", ""); w.Code != 200 {
		t.Fatal("correct password rejected")
	}
}

func TestLongLinkBatchCreationPermission(t *testing.T) {
	a, _, client, _, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	var raw string
	a.db.QueryRow(`SELECT permissions_json FROM permission_groups WHERE id=?`, PermissionGroupRegular).Scan(&raw)
	var perms []string
	json.Unmarshal([]byte(raw), &perms)
	perms = append(perms, PermissionLongLinksAdminBatch)
	a.db.Exec(`UPDATE permission_groups SET permissions_json=? WHERE id=?`, jsonEncode(perms), PermissionGroupRegular)
	if code := client.do("POST", "/api/admin/long-links", map[string]any{"mode": "random", "domainId": domain.ID, "count": 1}, nil); code != 403 {
		t.Fatal("new mailbox permission bypass", code)
	}
	if code := client.do("GET", "/api/admin/long-links/options", nil, nil); code != 403 {
		t.Fatal("owner directory permission bypass", code)
	}
}

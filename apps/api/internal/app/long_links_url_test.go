package app

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestLongLinkURLRecovery(t *testing.T) { assertLongLinkURLRecovery(t, newTestApp(t)) }
func assertLongLinkURLRecovery(t *testing.T, a *App) {
	t.Helper()
	stopTestWorkers(a)
	previousKey := a.cfg.LongLinkSecretKey
	a.cfg.LongLinkSecretKey = "synthetic-long-links-test-key"
	defer func() { a.cfg.LongLinkSecretKey = previousKey }()
	previousCookie, previousTTL := a.cfg.CookieName, a.cfg.SessionTTLHours
	a.cfg.CookieName = "lanqin_link_url_test"
	a.cfg.SessionTTLHours = 24
	defer func() { a.cfg.CookieName = previousCookie; a.cfg.SessionTTLHours = previousTTL }()
	owner, _, mb := managementFixture(t, a)
	ts := httptest.NewServer(a.Router())
	defer ts.Close()
	client := &testClient{t: t, server: ts}
	if code := client.do("POST", "/api/auth/login", map[string]string{"email": a.cfg.AdminEmail, "password": a.cfg.AdminPassword}, nil); code != 200 {
		t.Fatal(code)
	}
	link := linkCreate(t, a, owner, mb.ID, true, "")
	var filtered struct{ Items []LongLink }
	if code := client.do("GET", "/api/admin/long-links?mailboxId="+mb.ID, nil, &filtered); code != 200 || len(filtered.Items) != 1 || filtered.Items[0].ID != link.ID {
		t.Fatal("mailbox link filter failed", code)
	}
	var ciphertext string
	a.db.QueryRow(`SELECT token_ciphertext FROM mailbox_long_links WHERE id=?`, link.ID).Scan(&ciphertext)
	if ciphertext == "" || ciphertext == link.Token || !link.Recoverable {
		t.Fatal("token not encrypted")
	}
	if _, err := a.decryptLongLinkToken(ciphertext, "another-id"); err == nil {
		t.Fatal("ciphertext not bound to link id")
	}
	var result map[string]string
	if code := client.do("GET", "/api/me/long-links/"+link.ID+"/url", nil, &result); code != 200 || result["token"] != link.Token {
		t.Fatal("cannot recover link", code)
	}
	anonymous := &testClient{t: t, server: ts}
	if code := anonymous.do("GET", "/api/me/long-links/"+link.ID+"/url", nil, nil); code != 401 {
		t.Fatal("anonymous token exposure", code)
	}
	if _, err := a.db.Exec(`UPDATE mailbox_long_links SET token_ciphertext='' WHERE id=?`, link.ID); err != nil {
		t.Fatal(err)
	}
	if code := client.do("GET", "/api/me/long-links/"+link.ID+"/url", nil, nil); code != 409 {
		t.Fatal("legacy url not identified", code)
	}
	var fresh LongLink
	if code := client.do("POST", "/api/me/long-links/"+link.ID+"/rotate", map[string]int{"version": link.Version + 1}, nil); code != 409 {
		t.Fatal("stale rotate allowed", code)
	}
	if w := publicLinkRequest(a, link.Token, "", ""); w.Code != 200 {
		t.Fatal("failed rotation invalidated old link")
	}
	if code := client.do("POST", "/api/me/long-links/"+link.ID+"/rotate", map[string]int{"version": link.Version}, &fresh); code != 201 || fresh.Token == "" || !fresh.Recoverable {
		t.Fatal("rotation failed", code)
	}
	if w := publicLinkRequest(a, link.Token, "", ""); w.Code != 404 {
		t.Fatal("old token survived rotation")
	}
	if w := publicLinkRequest(a, fresh.Token, "", ""); w.Code != 200 {
		t.Fatal("new token invalid")
	}
	var count int
	a.db.QueryRow(`SELECT COUNT(*) FROM mailbox_long_links WHERE owner_id=? AND created_at>=?`, owner.ID, a.now().Add(-time.Hour).UTC().Format(time.RFC3339Nano)).Scan(&count)
	if count < 2 {
		t.Fatal("rotation not counted")
	}
	if code := client.do("DELETE", "/api/me/long-links/"+fresh.ID, nil, nil); code != 200 {
		t.Fatal(code)
	}
	if code := client.do("GET", "/api/me/long-links/"+fresh.ID+"/url", nil, nil); code != 404 {
		t.Fatal("revoked token exposed")
	}
	if a.cfg.DBDriver == databaseDriverPostgres || a.cfg.DBDriver == databaseDriverMySQL {
		if _, err := a.db.Exec(`ALTER TABLE mailbox_long_links DROP COLUMN token_ciphertext`); err != nil {
			t.Fatal(err)
		}
		if _, err := a.db.Exec(`DELETE FROM schema_migrations WHERE version=21`); err != nil {
			t.Fatal(err)
		}
		conn, err := a.db.Conn(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		err = migrateExternalSchemaV21(t.Context(), conn, a.cfg.DBDriver)
		conn.Close()
		if err != nil {
			t.Fatal("v20 upgrade failed", err)
		}
		var storedHash, storedCipher string
		if err = a.db.QueryRow(`SELECT token_hash,token_ciphertext FROM mailbox_long_links WHERE id=?`, link.ID).Scan(&storedHash, &storedCipher); err != nil || storedHash != hashToken(link.Token) || storedCipher != "" {
			t.Fatal("legacy token changed during upgrade", err)
		}
	}
}

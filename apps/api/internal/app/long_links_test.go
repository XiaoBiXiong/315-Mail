package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

func publicLinkRequest(a *App, token, password, path string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", "/api/public/long-link"+path, nil)
	r.Header.Set("X-Mailbox-Link", token)
	r.Header.Set("X-Link-Password", url.QueryEscape(password))
	w := httptest.NewRecorder()
	a.Router().ServeHTTP(w, r)
	return w
}
func linkCreate(t *testing.T, a *App, u *User, box string, history bool, password string) LongLink {
	t.Helper()
	l, e := a.createLongLink(t.Context(), u, box, longLinkInput{Name: "test", ExpiresAt: a.now().Add(time.Hour).Format(time.RFC3339), IncludeHistory: history, AllowAttachments: true, Password: &password}, false)
	if e != nil {
		t.Fatal(e)
	}
	return l
}
func TestLongLinkReadContract(t *testing.T) { assertLongLinkReadContract(t, newTestApp(t)) }
func assertLongLinkReadContract(t *testing.T, a *App) {
	t.Helper()
	stopTestWorkers(a)
	u, _, mb := managementFixture(t, a)
	now := time.Now().UTC()
	oldNow := a.now
	a.now = func() time.Time { return now }
	defer func() { a.now = oldNow }()
	inbox, e := a.ensureFolder(t.Context(), mb.ID, "Inbox")
	if e != nil {
		t.Fatal(e)
	}
	trash, e := a.ensureFolder(t.Context(), mb.ID, "Trash")
	if e != nil {
		t.Fatal(e)
	}
	old, e := a.insertMessage(t.Context(), storedMessage{MailboxID: mb.ID, FolderID: inbox, Subject: "old", BodyText: "123456", ReceivedAt: now, SentAt: now}, nil)
	if e != nil {
		t.Fatal(e)
	}
	now = now.Add(time.Second)
	l := linkCreate(t, a, u, mb.ID, false, "password你好")
	now = now.Add(time.Second)
	fresh, e := a.insertMessage(t.Context(), storedMessage{MailboxID: mb.ID, FolderID: inbox, Subject: "fresh", BodyText: "654321", ReceivedAt: now, SentAt: now}, []AttachmentInput{{Filename: "sample.txt", ContentType: "text/plain", ContentBase64: base64.StdEncoding.EncodeToString([]byte("attachment"))}})
	if e != nil {
		t.Fatal(e)
	}
	hidden, e := a.insertMessage(t.Context(), storedMessage{MailboxID: mb.ID, FolderID: trash, Subject: "trash", ReceivedAt: now, SentAt: now}, nil)
	if e != nil {
		t.Fatal(e)
	}
	if w := publicLinkRequest(a, l.Token, "", ""); w.Code != 401 {
		t.Fatal(w.Code, w.Body.String())
	}
	w := publicLinkRequest(a, l.Token, "password你好", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), fresh) || strings.Contains(w.Body.String(), old) {
		t.Fatal(w.Code, w.Body.String())
	}
	if w.Header().Get("Cache-Control") != "no-store, private" {
		t.Fatal("cache leakage")
	}
	for _, id := range []string{old, hidden} {
		if w := publicLinkRequest(a, l.Token, "password你好", "/messages/"+id); w.Code != 404 {
			t.Fatal("scope bypass", w.Code)
		}
	}
	w = publicLinkRequest(a, l.Token, "password你好", "/messages/"+fresh)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	var msg MailMessage
	if e = json.Unmarshal(w.Body.Bytes(), &msg); e != nil || len(msg.Attachments) != 1 {
		t.Fatal(e, w.Body.String())
	}
	var read int
	if e = a.db.QueryRow(`SELECT is_read FROM messages WHERE id=?`, fresh).Scan(&read); e != nil || read != 0 {
		t.Fatal("read flag changed", e, read)
	}
	att := msg.Attachments[0].ID
	if w = publicLinkRequest(a, l.Token, "password你好", "/attachments/"+att); w.Code != 200 || w.Body.String() != "attachment" {
		t.Fatal(w.Code, w.Body.String())
	}
	if _, e = a.db.Exec(`UPDATE mailbox_long_links SET allow_attachments=0 WHERE id=?`, l.ID); e != nil {
		t.Fatal(e)
	}
	if w = publicLinkRequest(a, l.Token, "password你好", "/attachments/"+att); w.Code != 403 {
		t.Fatal("attachment restriction ignored", w.Code)
	}
	_, e = a.db.Exec(`UPDATE mailbox_long_links SET expires_at=? WHERE id=?`, now.Format(time.RFC3339Nano), l.ID)
	if e != nil {
		t.Fatal(e)
	}
	if w = publicLinkRequest(a, l.Token, "password你好", ""); w.Code != 404 {
		t.Fatal("deadline boundary", w.Code)
	}
	l = linkCreate(t, a, u, mb.ID, true, "")
	if w = publicLinkRequest(a, l.Token, "", ""); w.Code != 200 || !strings.Contains(w.Body.String(), old) {
		t.Fatal("history not present", w.Code)
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "release", nil), 200)
	if w = publicLinkRequest(a, l.Token, "", ""); w.Code != 404 {
		t.Fatal("released link survived")
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "restore", nil), 200)
	if w = publicLinkRequest(a, l.Token, "", ""); w.Code != 404 {
		t.Fatal("restored mailbox revived old link")
	}
	var revoked string
	if e = a.db.QueryRow(`SELECT revoked_at FROM mailbox_long_links WHERE id=?`, l.ID).Scan(&revoked); e != nil || revoked == "" {
		t.Fatal("missing durable revoke", e)
	}
}

func TestLongLinkTransferRevokesPermanently(t *testing.T) {
	a, _, _, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	u, _, e := a.userByEmail(t.Context(), a.cfg.AdminEmail)
	if e != nil {
		t.Fatal(e)
	}
	id, e := a.createMailbox(t.Context(), u.ID, domain.ID, "link-transfer", "test", "Password123!", 0, "active", nil)
	if e != nil {
		t.Fatal(e)
	}
	l := linkCreate(t, a, u, id, true, "")
	regressionDueTransfer(t, a, id, u.ID, target.ID, "link-transfer-request")
	if e = a.finalizeDueMailboxTransfers(t.Context()); e != nil {
		t.Fatal(e)
	}
	var owner, revoked string
	if e = a.db.QueryRow(`SELECT user_id FROM mailboxes WHERE id=?`, id).Scan(&owner); e != nil || owner != target.ID {
		t.Fatal(e, owner)
	}
	if e = a.db.QueryRow(`SELECT revoked_at FROM mailbox_long_links WHERE id=?`, l.ID).Scan(&revoked); e != nil || revoked == "" {
		t.Fatal(e, "not durably revoked")
	}
	if w := publicLinkRequest(a, l.Token, "", ""); w.Code != 404 {
		t.Fatal(w.Code)
	}
	if _, e = a.db.Exec(`UPDATE mailboxes SET user_id=? WHERE id=?`, u.ID, id); e != nil {
		t.Fatal(e)
	}
	if w := publicLinkRequest(a, l.Token, "", ""); w.Code != 404 {
		t.Fatal("transfer back revived link")
	}
}

func TestLongLinkQuotaPermissionsAndConcurrency(t *testing.T) {
	a, admin, client, u, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	id, e := a.createMailbox(t.Context(), u.ID, domain.ID, "link-quota", "test", "Password123!", 0, "active", nil)
	if e != nil {
		t.Fatal(e)
	}
	req := map[string]any{"mailboxIds": []string{id}, "expiresAt": a.now().Add(time.Hour).Format(time.RFC3339)}
	if code := client.do("POST", "/api/me/long-links", req, nil); code != 403 {
		t.Fatal("permission bypass", code)
	}
	var permsRaw, limitsRaw string
	if e = a.db.QueryRow(`SELECT permissions_json,limits_json FROM permission_groups WHERE id=?`, PermissionGroupRegular).Scan(&permsRaw, &limitsRaw); e != nil {
		t.Fatal(e)
	}
	defer a.db.Exec(`UPDATE permission_groups SET permissions_json=?,limits_json=? WHERE id=?`, permsRaw, limitsRaw, PermissionGroupRegular)
	var perms []string
	json.Unmarshal([]byte(permsRaw), &perms)
	perms = append(perms, PermissionLongLinksUse, PermissionLongLinksCreate)
	limits := decodeStoredLimits(limitsRaw)
	limits.LongLinksPerDay = 2
	limits.MaxLongLinks = 1
	limits.LongLinkMaxDays = 1
	if _, e = a.db.Exec(`UPDATE permission_groups SET permissions_json=?,limits_json=? WHERE id=?`, jsonEncode(perms), encodePermissionLimits(limits), PermissionGroupRegular); e != nil {
		t.Fatal(e)
	}
	owner, e := a.userByID(t.Context(), u.ID)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = a.createLongLink(t.Context(), owner, id, longLinkInput{}, false); e == nil {
		t.Fatal("permanent permission bypass")
	}
	if _, e = a.createLongLink(t.Context(), owner, id, longLinkInput{ExpiresAt: a.now().Add(48 * time.Hour).Format(time.RFC3339)}, false); e == nil {
		t.Fatal("max TTL bypass")
	}
	var wg sync.WaitGroup
	results := make(chan LongLink, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			l, err := a.createLongLink(context.Background(), owner, id, longLinkInput{ExpiresAt: a.now().Add(time.Hour).Format(time.RFC3339)}, false)
			if err == nil {
				results <- l
			}
		}()
	}
	wg.Wait()
	close(results)
	links := []LongLink{}
	for l := range results {
		links = append(links, l)
	}
	if len(links) != 1 {
		t.Fatal("concurrent active quota", len(links))
	}
	l := links[0]
	if code := client.do("DELETE", "/api/me/long-links/"+l.ID, nil, nil); code != 200 {
		t.Fatal(code)
	}
	var result struct {
		Items    []LongLink
		Failures []map[string]string
	}
	if code := admin.do("POST", "/api/admin/long-links", req, &result); code != 201 || len(result.Items) != 1 {
		t.Fatal(code, result)
	}
	if code := admin.do("DELETE", "/api/admin/long-links/"+result.Items[0].ID, nil, nil); code != 200 {
		t.Fatal(code)
	}
	if code := admin.do("POST", "/api/admin/long-links", req, &result); code != 200 || len(result.Items) != 0 || len(result.Failures) != 1 {
		t.Fatal("daily quota bypass via admin/revoke", code, result)
	}
	if _, e = a.db.Exec(`UPDATE permission_groups SET permissions_json=? WHERE id=?`, permsRaw, PermissionGroupRegular); e != nil {
		t.Fatal(e)
	}
	if w := publicLinkRequest(a, l.Token, "", ""); w.Code != 404 {
		t.Fatal("permission downgrade survived")
	}
}

func TestLongLinkAdminUpdateAndRevoke(t *testing.T) {
	a, admin, client, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	owner, _, e := a.userByEmail(t.Context(), a.cfg.AdminEmail)
	if e != nil {
		t.Fatal(e)
	}
	id, e := a.createMailbox(t.Context(), owner.ID, domain.ID, "link-admin", "test", "Password123!", 0, "active", nil)
	if e != nil {
		t.Fatal(e)
	}
	l := linkCreate(t, a, owner, id, true, "")
	if code := client.do("POST", "/api/me/long-links/"+l.ID, map[string]any{"version": 1}, nil); code != 404 {
		t.Fatal("IDOR", code)
	}
	payload := map[string]any{"version": 1, "expiresAt": a.now().Add(2 * time.Hour).Format(time.RFC3339), "name": "updated", "includeHistory": true}
	if code := admin.do("POST", "/api/me/long-links/"+l.ID, payload, nil); code != 200 {
		t.Fatal(code)
	}
	if code := admin.do("POST", "/api/me/long-links/"+l.ID, payload, nil); code != 409 {
		t.Fatal("version ignored", code)
	}
	if code := admin.do("POST", "/api/admin/mailboxes/"+id, map[string]any{"userId": target.ID, "displayName": "moved", "status": "active"}, nil); code != 200 {
		t.Fatal("admin transfer", code)
	}
	if w := publicLinkRequest(a, l.Token, "", ""); w.Code != 404 {
		t.Fatal("admin transfer survived", w.Code)
	}
	var revoked string
	if e = a.db.QueryRow(`SELECT revoked_at FROM mailbox_long_links WHERE id=?`, l.ID).Scan(&revoked); e != nil || revoked == "" {
		t.Fatal(e)
	}
}

func TestLongLinkDisabledDeletedAndPermissionChanges(t *testing.T) {
	a, admin, client, u, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	id, e := a.createMailbox(t.Context(), u.ID, domain.ID, "link-policy", "test", "Password123!", 0, "active", nil)
	if e != nil {
		t.Fatal(e)
	}
	var original string
	if e = a.db.QueryRow(`SELECT permissions_json FROM permission_groups WHERE id=?`, PermissionGroupRegular).Scan(&original); e != nil {
		t.Fatal(e)
	}
	var perms []string
	json.Unmarshal([]byte(original), &perms)
	perms = append(perms, PermissionLongLinksUse, PermissionLongLinksCreate)
	if _, e = a.db.Exec(`UPDATE permission_groups SET permissions_json=? WHERE id=?`, jsonEncode(perms), PermissionGroupRegular); e != nil {
		t.Fatal(e)
	}
	owner, e := a.userByID(t.Context(), u.ID)
	if e != nil {
		t.Fatal(e)
	}
	l, e := a.createLongLink(t.Context(), owner, id, longLinkInput{ExpiresAt: a.now().Add(time.Hour).Format(time.RFC3339)}, false)
	if e != nil {
		t.Fatal(e)
	}
	check := func(code int) {
		t.Helper()
		w := publicLinkRequest(a, l.Token, "", "")
		if w.Code != code {
			t.Fatalf("got %d want %d: %s", w.Code, code, w.Body.String())
		}
	}
	check(200)
	for _, pair := range [][2]string{{`UPDATE users SET disabled=1 WHERE id=?`, `UPDATE users SET disabled=0 WHERE id=?`}, {`UPDATE permission_groups SET permissions_json='[]' WHERE id=?`, `UPDATE permission_groups SET permissions_json=? WHERE id=?`}} {
		if strings.Contains(pair[0], "permission_groups") {
			if _, e = a.db.Exec(pair[0], PermissionGroupRegular); e != nil {
				t.Fatal(e)
			}
			check(404)
			if _, e = a.db.Exec(pair[1], jsonEncode(perms), PermissionGroupRegular); e != nil {
				t.Fatal(e)
			}
		} else {
			if _, e = a.db.Exec(pair[0], u.ID); e != nil {
				t.Fatal(e)
			}
			check(404)
			if _, e = a.db.Exec(pair[1], u.ID); e != nil {
				t.Fatal(e)
			}
		}
		check(200)
	}
	if _, e = a.db.Exec(`UPDATE domains SET status='disabled' WHERE id=?`, domain.ID); e != nil {
		t.Fatal(e)
	}
	check(404)
	if _, e = a.db.Exec(`UPDATE domains SET status='active' WHERE id=?`, domain.ID); e != nil {
		t.Fatal(e)
	}
	check(200)
	if code := client.do("GET", "/api/admin/long-links", nil, nil); code != 403 {
		t.Fatal("admin list permission bypass", code)
	}
	if code := client.do("POST", "/api/admin/long-links", map[string]any{"mailboxIds": []string{id}}, nil); code != 403 {
		t.Fatal("admin batch permission bypass", code)
	}
	if code := admin.do("DELETE", "/api/admin/mailboxes/"+id, nil, nil); code != 200 {
		t.Fatal("delete failed", code)
	}
	check(404)
	var count int
	if e = a.db.QueryRow(`SELECT COUNT(*) FROM mailbox_long_links WHERE id=? AND revoked_at<>''`, l.ID).Scan(&count); e != nil || count != 1 {
		t.Fatal("deleted link loses quota or revoke", e, count)
	}
	newID, e := a.createMailbox(t.Context(), u.ID, domain.ID, "link-policy", "test", "Password123!", 0, "active", nil)
	if e != nil || newID == id {
		t.Fatal(e, "recreated ID")
	}
	check(404)
	if w := publicLinkRequest(a, "invalid", "", ""); w.Code != 404 {
		t.Fatal("invalid token", w.Code)
	}
}

package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
)

func managementRequest(t *testing.T, a *App, user *User, id, action string, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw := ""
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		raw = string(b)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/me/mailboxes/"+id+"/"+action, strings.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("id", id)
	req = req.WithContext(context.WithValue(context.WithValue(req.Context(), userContextKey, user), chi.RouteCtxKey, rctx))
	w := httptest.NewRecorder()
	switch action {
	case "management":
		a.handleUpdateMailboxManagement(w, req)
	case "release":
		a.handleReleaseMailbox(w, req)
	case "restore":
		a.handleRestoreMailbox(w, req)
	default:
		t.Fatal("unknown action")
	}
	return w
}

func assertManagementStatus(t *testing.T, w *httptest.ResponseRecorder, want int) {
	t.Helper()
	if w.Code != want {
		t.Fatalf("status=%d want=%d body=%s", w.Code, want, w.Body.String())
	}
}

func managementFixture(t *testing.T, a *App) (*User, *Mailbox, *Mailbox) {
	t.Helper()
	ctx := context.Background()
	u, _, err := a.userByEmail(ctx, a.cfg.AdminEmail)
	if err != nil {
		t.Fatal(err)
	}
	primary, err := a.mailboxByAddress(ctx, a.cfg.AdminEmail)
	if err != nil {
		t.Fatal(err)
	}
	id, err := a.createMailbox(ctx, u.ID, primary.DomainID, newID("lifecycle"), "Lifecycle", "Password123!", 1024, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	mb, err := a.mailboxByID(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	return u, primary, mb
}

func TestMailboxManagementLifecycle(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	assertMailboxManagementLifecycle(t, a)
}

// Also run by TestExternalDatabaseContract on isolated PostgreSQL and MySQL.
func assertMailboxManagementLifecycle(t *testing.T, a *App) {
	t.Helper()
	u, primary, mb := managementFixture(t, a)
	ctx := context.Background()
	oldRoot := a.cfg.MaildirRoot
	a.cfg.MaildirRoot = t.TempDir()
	defer func() { a.cfg.MaildirRoot = oldRoot }()
	domain, err := a.domainByID(ctx, mb.DomainID)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(a.cfg.MaildirRoot, domain.Name, mb.LocalPart, "Maildir", "new")
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	raw := filepath.Join(dir, "indexed")
	unindexed := filepath.Join(dir, "unindexed")
	cache := filepath.Join(filepath.Dir(dir), "dovecot.index.cache")
	for _, p := range []string{raw, unindexed, cache} {
		if err = os.WriteFile(p, []byte("synthetic mail"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	var folder string
	if err = a.db.QueryRowContext(ctx, `SELECT id FROM folders WHERE mailbox_id=? AND name='Inbox'`, mb.ID).Scan(&folder); err != nil {
		t.Fatal(err)
	}
	messageID := insertSearchTestMessage(t, a, mb, folder, "retained synthetic message")
	if _, err = a.db.ExecContext(ctx, `UPDATE messages SET raw_path=? WHERE id=?`, raw, messageID); err != nil {
		t.Fatal(err)
	}
	attachment := filepath.Join(a.cfg.DataDir, newID("retained-attachment"))
	if err = os.WriteFile(attachment, []byte("synthetic attachment"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = a.db.ExecContext(ctx, `INSERT INTO attachments(id,message_id,filename,content_type,size_bytes,storage_path,created_at) VALUES(?,?,?,?,?,?,?)`, newID("att"), messageID, "test.txt", "text/plain", 20, attachment, a.now().UTC().Format(time.RFC3339Nano)); err != nil {
		t.Fatal(err)
	}
	assertManagementStatus(t, managementRequest(t, a, u, primary.ID, "release", nil), 200)
	assertManagementStatus(t, managementRequest(t, a, u, primary.ID, "restore", nil), 200)
	input := map[string]any{"note": " private note ", "groupName": " work ", "pinned": true, "sortOrder": 42, "receivingPaused": true}
	w := managementRequest(t, a, u, mb.ID, "management", input)
	assertManagementStatus(t, w, 200)
	var item mailboxManagement
	if err = json.Unmarshal(w.Body.Bytes(), &item); err != nil {
		t.Fatal(err)
	}
	if item.Note != "private note" || item.GroupName != "work" || !item.Pinned || item.SortOrder != 42 || !item.ReceivingPaused {
		t.Fatalf("metadata not persisted: %+v", item)
	}
	if _, err = a.mailboxForUserByID(ctx, u.ID, mb.ID); err != nil {
		t.Fatalf("pause disabled reads: %v", err)
	}
	if _, _, err = a.authorizedSender(ctx, mb, mb.Address); err != nil {
		t.Fatalf("pause disabled sending: %v", err)
	}
	for _, action := range []string{"management", "release", "restore"} {
		assertManagementStatus(t, managementRequest(t, a, &User{ID: "not-the-owner"}, mb.ID, action, map[string]any{"note": "stolen"}), 404)
	}
	w = managementRequest(t, a, u, mb.ID, "release", nil)
	assertManagementStatus(t, w, 200)
	if err = json.Unmarshal(w.Body.Bytes(), &item); err != nil {
		t.Fatal(err)
	}
	if item.ReleasedAt == nil || item.ReleaseExpiresAt == nil || item.ReleaseExpiresAt.Sub(*item.ReleasedAt) != 48*time.Hour {
		t.Fatalf("invalid retention: %+v", item)
	}
	firstExpiry := *item.ReleaseExpiresAt
	w = managementRequest(t, a, u, mb.ID, "release", nil)
	assertManagementStatus(t, w, 200)
	if err = json.Unmarshal(w.Body.Bytes(), &item); err != nil || !item.ReleaseExpiresAt.Equal(firstExpiry) {
		t.Fatal("repeated release extended retention")
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "management", input), 409)
	if _, err = a.mailboxForUserByID(ctx, u.ID, mb.ID); err == nil {
		t.Fatal("released mailbox remained readable")
	}
	if _, _, err = a.authorizedSender(ctx, mb, mb.Address); err == nil {
		t.Fatal("stale mailbox object could send after release")
	}
	if _, _, err = a.authenticateSubmission(ctx, mb.Address, "Password123!"); err == nil {
		t.Fatal("released mailbox could authenticate SMTP")
	}
	if err = a.collectionTargetInUse(ctx, "mailbox", mb.ID); err != errMailboxRetention {
		t.Fatalf("admin delete bypass: %v", err)
	}
	if deleted, err := a.cleanupExpiredMailbox(ctx, mb.ID); err != nil || deleted {
		t.Fatalf("cleanup before deadline deleted=%v error=%v", deleted, err)
	}
	for _, p := range []string{raw, unindexed, attachment, cache} {
		if _, err = os.Stat(p); err != nil {
			t.Fatalf("retained file lost: %v", err)
		}
	}
	var n int
	if err = a.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM messages WHERE id=?`, messageID).Scan(&n); err != nil || n != 1 {
		t.Fatal("retained message lost")
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "restore", nil), 200)
	if err = a.db.QueryRowContext(ctx, mailboxCanReceiveSQL, mb.ID).Scan(&n); err != nil || n != 0 {
		t.Fatal("restore discarded previous pause")
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "management", map[string]any{"receivingPaused": false}), 200)
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "release", nil), 200)
	if _, err = a.db.ExecContext(ctx, `UPDATE mailbox_management SET release_expires_at=? WHERE mailbox_id=?`, a.now().UTC().Add(-time.Second).Format(time.RFC3339Nano), mb.ID); err != nil {
		t.Fatal(err)
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "restore", nil), 409)
	if deleted, err := a.cleanupExpiredMailbox(ctx, mb.ID); err != nil || !deleted {
		t.Fatalf("expired cleanup deleted=%v error=%v", deleted, err)
	}
	for _, table := range []string{"mailboxes", "mailbox_management", "messages", "attachments"} {
		column, key := "mailbox_id", mb.ID
		if table == "mailboxes" {
			column = "id"
		}
		if table == "messages" {
			column = "id"
			key = messageID
		}
		if table == "attachments" {
			column = "message_id"
			key = messageID
		}
		if err = a.db.QueryRowContext(ctx, fmt.Sprintf("SELECT COUNT(*) FROM %s WHERE %s=?", table, column), key).Scan(&n); err != nil || n != 0 {
			t.Fatalf("cleanup left %s rows: %d error=%v", table, n, err)
		}
	}
	for _, p := range []string{raw, unindexed, attachment, cache} {
		if _, err = os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("expired file remained: %s error=%v", p, err)
		}
	}
	if deleted, err := a.cleanupExpiredMailbox(ctx, mb.ID); err != nil || deleted {
		t.Fatalf("cleanup not idempotent: %v %v", deleted, err)
	}
}

func TestMailboxManagementReceivingAndCatchAll(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	u, _, mb := managementFixture(t, a)
	a.cfg.CatchAllEnabled = true
	stamp := a.now().UTC().Format(time.RFC3339Nano)
	if _, err := a.db.Exec(`INSERT INTO aliases(id,domain_id,source,destination,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`, newID("als"), mb.DomainID, mb.Address, u.Email, 1, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"pause", "release"} {
		if action == "pause" {
			assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "management", map[string]any{"receivingPaused": true}), 200)
		} else {
			assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "release", nil), 200)
		}
		for _, address := range []string{mb.Address, strings.Replace(mb.Address, "@", "+tag@", 1)} {
			if _, _, err := a.localRecipientTargets(context.Background(), []string{address}); err != errMailboxNotReceiving {
				t.Fatalf("%s routed blocked recipient %s through alias/catch-all: %v", action, address, err)
			}
		}
	}
}

func TestMailboxManagementAuthAndValidation(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	u, _, mb := managementFixture(t, a)
	router := chi.NewRouter()
	router.Route("/api", a.registerMailboxManagementRoutes)
	path := "/api/me/mailboxes/" + mb.ID + "/management"
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		p := path
		if method == http.MethodGet {
			p = "/api/me/mailbox-management"
		}
		req := httptest.NewRequest(method, p, strings.NewReader(`{"note":"x"}`))
		req.Header.Set("Authorization", "Bearer invalid")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		assertManagementStatus(t, w, 401)
	}
	login := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	if err := a.issueSession(login, req, u.ID); err != nil {
		t.Fatal(err)
	}
	cookies := login.Result().Cookies()
	if len(cookies) == 0 {
		t.Fatal("no test session")
	}
	for _, body := range []string{`{"note":"` + strings.Repeat("x", 501) + `"}`, `{"groupName":"` + strings.Repeat("x", 81) + `"}`, `{"sortOrder":-1}`, `{"receivingPaused":"yes"}`} {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.AddCookie(cookies[0])
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		assertManagementStatus(t, w, 400)
	}
	req = httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{"note":"x"}`))
	req.AddCookie(cookies[0])
	req.Header.Set("Origin", "https://untrusted.test")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	assertManagementStatus(t, w, 403)
}

func TestMailboxManagementQueueBlocksRelease(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	u, _, mb := managementFixture(t, a)
	a.cfg.SMTPHost = "unused.invalid"
	for _, status := range []string{"queued", "sending", "failed"} {
		id, err := a.enqueueSend(context.Background(), sendQueueInput{UserID: u.ID, MailboxID: mb.ID, MessageID: newID("message"), Source: sendSourceWebmail, MailFrom: mb.Address, HeaderFrom: mb.Address, Recipients: []string{"synthetic@example.test"}, MIMEBytes: []byte("synthetic"), NotBefore: time.Now().Add(time.Hour)})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = a.db.Exec(`UPDATE send_queue SET status=? WHERE id=?`, status, id); err != nil {
			t.Fatal(err)
		}
		assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "release", nil), 409)
		if _, err = a.db.Exec(`UPDATE send_queue SET status='canceled' WHERE id=?`, id); err != nil {
			t.Fatal(err)
		}
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "release", nil), 200)
	if _, err := a.enqueueSend(context.Background(), sendQueueInput{UserID: u.ID, MailboxID: mb.ID}); err == nil {
		t.Fatal("released mailbox accepted new send queue entry")
	}
}

func TestMailboxManagementCleanupFailsClosed(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	u, _, mb := managementFixture(t, a)
	var folder string
	if err := a.db.QueryRow(`SELECT id FROM folders WHERE mailbox_id=? AND name='Inbox'`, mb.ID).Scan(&folder); err != nil {
		t.Fatal(err)
	}
	messageID := insertSearchTestMessage(t, a, mb, folder, "synthetic unsafe path")
	outside := filepath.Join(t.TempDir(), "keep.txt")
	if err := os.WriteFile(outside, []byte("must survive"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.db.Exec(`UPDATE messages SET raw_path=? WHERE id=?`, outside, messageID); err != nil {
		t.Fatal(err)
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "release", nil), 200)
	if _, err := a.db.Exec(`UPDATE mailbox_management SET release_expires_at=? WHERE mailbox_id=?`, time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano), mb.ID); err != nil {
		t.Fatal(err)
	}
	if deleted, err := a.cleanupExpiredMailbox(context.Background(), mb.ID); err == nil || deleted {
		t.Fatalf("unsafe cleanup accepted: %v %v", deleted, err)
	}
	if _, err := os.Stat(outside); err != nil {
		t.Fatal("unsafe file removed")
	}
	if _, err := a.messageByID(context.Background(), messageID, true); err != nil {
		t.Fatal("failed cleanup removed business row")
	}
}

func TestMailboxManagementQuotaAndSharing(t *testing.T) {
	a, admin, owner, created, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	setRegularGroupMailboxLimit(t, admin, 2)
	for _, local := range []string{"retention-one", "retention-two"} {
		if code := applyMailbox(t, owner, domain.ID, local); code != 201 {
			t.Fatalf("apply %s: %d", local, code)
		}
	}
	u, err := a.userByID(context.Background(), created.ID)
	if err != nil {
		t.Fatal(err)
	}
	mb, err := a.mailboxByAddress(context.Background(), "retention-two@quota.test")
	if err != nil {
		t.Fatal(err)
	}
	adminUser, _, err := a.userByEmail(context.Background(), a.cfg.AdminEmail)
	if err != nil {
		t.Fatal(err)
	}
	var share struct {
		ID string `json:"id"`
	}
	if code := owner.do("POST", "/api/me/mailbox-shares", map[string]any{"mailboxId": mb.ID, "sharedWithUserId": adminUser.ID, "scope": "all", "expiresInDays": 7}, &share); code != 201 {
		t.Fatalf("create share: %d", code)
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "release", nil), 200)
	if code := applyMailbox(t, owner, domain.ID, "retention-three"); code != 409 {
		t.Fatalf("released mailbox did not reserve quota: %d", code)
	}
	if _, err = a.createMailbox(context.Background(), adminUser.ID, domain.ID, "retention-two", "Reclaim", "Password123!", 1024, "active", nil); err == nil {
		t.Fatal("other owner reclaimed retained address")
	}
	var owned struct {
		Items []Mailbox `json:"items"`
	}
	if code := owner.do("GET", "/api/mail/mailboxes?owned=1", nil, &owned); code != 200 {
		t.Fatal(code)
	}
	for _, item := range owned.Items {
		if item.ID == mb.ID {
			t.Fatal("released mailbox leaked into active list")
		}
	}
	for _, client := range []*testClient{owner, admin} {
		endpoint := "/api/me/mailbox-shares"
		if client == admin {
			endpoint += "/received"
		}
		var listed struct {
			Items []MailboxShare `json:"items"`
		}
		if code := client.do("GET", endpoint, nil, &listed); code != http.StatusOK {
			t.Fatalf("list shares after release: %d", code)
		}
		for _, item := range listed.Items {
			if item.MailboxID == mb.ID {
				t.Fatal("released mailbox leaked into sharing list")
			}
		}
	}
	var revoked string
	if err = a.db.QueryRow(`SELECT revoked_at FROM mailbox_shares WHERE id=?`, share.ID).Scan(&revoked); err != nil || revoked == "" {
		t.Fatalf("share not revoked: %v", err)
	}
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req = req.WithContext(context.WithValue(req.Context(), userContextKey, adminUser))
	if _, err = a.mailboxReadAccessWithID(req, mb.ID); err == nil {
		t.Fatal("shared recipient could read released mailbox")
	}
	setRegularGroupMailboxLimit(t, admin, 1)
	u, err = a.userByID(context.Background(), created.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "restore", nil), 409)
	setRegularGroupMailboxLimit(t, admin, 2)
	u, err = a.userByID(context.Background(), created.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "restore", nil), 200)
	if _, err = a.mailboxReadAccessWithID(req, mb.ID); err == nil {
		t.Fatal("restore unexpectedly reactivated revoked share")
	}
}

func TestMailboxManagementExpiryBoundaryAndLastMailbox(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	u, primary, mb := managementFixture(t, a)
	stamp := time.Date(2026, 11, 26, 10, 0, 0, 0, time.UTC)
	a.now = func() time.Time { return stamp }
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "release", nil), 200)
	stamp = stamp.Add(48*time.Hour - time.Nanosecond)
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "restore", nil), 200)
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "release", nil), 200)
	stamp = stamp.Add(48 * time.Hour)
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "restore", nil), 409)
	// An independent website account remains usable without an active mailbox.
	if _, err := a.db.Exec(`UPDATE users SET email=? WHERE id=?`, "external@example.test", u.ID); err != nil {
		t.Fatal(err)
	}
	assertManagementStatus(t, managementRequest(t, a, u, primary.ID, "release", nil), 200)
	assertManagementStatus(t, managementRequest(t, a, u, primary.ID, "restore", nil), 200)
}

package app

import (
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRemediationMailboxDeleteAtomic(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	u, _, mb := managementFixture(t, a)
	folder, e := a.ensureFolder(t.Context(), mb.ID, "Inbox")
	if e != nil {
		t.Fatal(e)
	}
	for i := 0; i < 2; i++ {
		_, e = a.insertMessage(t.Context(), storedMessage{MailboxID: mb.ID, FolderID: folder, Subject: fmt.Sprint("synthetic-", i), BodyText: "synthetic", MessageID: fmt.Sprintf("<audit-%d@example.test>", i)}, nil)
		if e != nil {
			t.Fatal(e)
		}
	}
	link := linkCreate(t, a, u, mb.ID, true, "")
	_, e = a.db.Exec(`CREATE TRIGGER audit_delete_failure BEFORE DELETE ON messages WHEN (SELECT COUNT(*) FROM messages WHERE mailbox_id=OLD.mailbox_id)=1 BEGIN SELECT RAISE(ABORT,'synthetic disk/database failure'); END`)
	if e != nil {
		t.Fatal(e)
	}
	ts := httptest.NewServer(a.Router())
	defer ts.Close()
	client := &testClient{t: t, server: ts}
	if code := client.do("POST", "/api/auth/login", map[string]string{"email": a.cfg.AdminEmail, "password": a.cfg.AdminPassword}, nil); code != 200 {
		t.Fatal(code)
	}
	code := client.do("DELETE", "/api/admin/mailboxes/"+mb.ID, nil, nil)
	var remaining int
	var revoked string
	a.db.QueryRow("SELECT COUNT(*) FROM messages WHERE mailbox_id=?", mb.ID).Scan(&remaining)
	a.db.QueryRow("SELECT revoked_at FROM mailbox_long_links WHERE id=?", link.ID).Scan(&revoked)
	t.Logf("delete_http=%d messages_before=2 messages_after=%d link_revoked=%v", code, remaining, revoked != "")
	if code != 500 {
		t.Fatalf("fault not reached: %d", code)
	}
	if remaining != 2 || revoked != "" {
		t.Fatal("failed mailbox deletion changed original messages/access")
	}
}

func TestRemediationSMTPFreshQuota(t *testing.T) {
	a, _, _, created, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	id, e := a.createMailbox(t.Context(), created.ID, domain.ID, "audit-smtp", "Synthetic", "Password123!", 0, "active", nil)
	if e != nil {
		t.Fatal(e)
	}
	u, mb, e := a.authenticateSubmission(t.Context(), "audit-smtp@quota.test", "Password123!")
	if e != nil {
		t.Fatal(e)
	}
	limits := u.Limits
	limits.SMTPDailyLimit = 1
	if _, e = a.db.Exec("UPDATE permission_groups SET limits_json=? WHERE id=?", encodePermissionLimits(limits), PermissionGroupRegular); e != nil {
		t.Fatal(e)
	}
	fresh, e := a.userByID(t.Context(), created.ID)
	if e != nil {
		t.Fatal(e)
	}
	// Exercise a previously authenticated client's cached User through DATA admission.
	a.cfg.SMTPHost = "127.0.0.1"
	a.cfg.MaildirRoot = t.TempDir()
	for i := 0; i < 2; i++ {
		raw := fmt.Sprintf("From: audit-smtp@quota.test\r\nTo: target@example.test\r\nMessage-ID: <fresh-quota-%d@example.test>\r\nSubject: Synthetic\r\n\r\nbody", i)
		e = a.submitSMTPMessage(t.Context(), u, mb, mb.Address, []string{"target@example.test"}, strings.NewReader(raw))
		if i == 0 && e != nil {
			t.Fatal(e)
		}
	}
	var accepted int
	a.db.QueryRow("SELECT COUNT(*) FROM send_queue WHERE mailbox_id=?", id).Scan(&accepted)
	t.Logf("fresh_daily_limit=%d cached_daily_limit=%d accepted=%d second_error=%v", fresh.Limits.SMTPDailyLimit, u.Limits.SMTPDailyLimit, accepted, e)
	if fresh.Limits.SMTPDailyLimit != 1 {
		t.Fatal("fixture quota incorrect")
	}
	if e == nil || accepted > 1 {
		t.Fatal("authenticated SMTP session bypassed reduced daily quota")
	}
}

type remediationSlowWriter struct {
	header  http.Header
	started chan struct{}
	release chan struct{}
}

func (w *remediationSlowWriter) Header() http.Header  { return w.header }
func (w *remediationSlowWriter) WriteHeader(code int) {}
func (w *remediationSlowWriter) Write(p []byte) (int, error) {
	select {
	case <-w.started:
	default:
		close(w.started)
	}
	<-w.release
	return len(p), nil
}
func TestRemediationAttachmentGlobalLock(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	u, _, mb := managementFixture(t, a)
	folder, _ := a.ensureFolder(t.Context(), mb.ID, "Inbox")
	id, e := a.insertMessage(t.Context(), storedMessage{MailboxID: mb.ID, FolderID: folder, Subject: "synthetic"}, []AttachmentInput{{Filename: "sample.txt", ContentType: "text/plain", ContentBase64: base64.StdEncoding.EncodeToString([]byte("synthetic"))}})
	if e != nil {
		t.Fatal(e)
	}
	var att string
	a.db.QueryRow("SELECT id FROM attachments WHERE message_id=?", id).Scan(&att)
	link := linkCreate(t, a, u, mb.ID, true, "")
	writer := &remediationSlowWriter{header: make(http.Header), started: make(chan struct{}), release: make(chan struct{})}
	defer func() {
		select {
		case <-writer.release:
		default:
			close(writer.release)
		}
	}()
	req := httptest.NewRequest("GET", "/api/public/long-link/attachments/"+att, nil)
	req.Header.Set("X-Mailbox-Link", link.Token)
	done := make(chan struct{})
	go func() { a.Router().ServeHTTP(writer, req); close(done) }()
	select {
	case <-writer.started:
	case <-time.After(2 * time.Second):
		t.Fatal("download did not start")
	}
	locked := a.mailboxLifecycleMu.TryLock()
	if locked {
		a.mailboxLifecycleMu.Unlock()
	}
	client := backupLoggedInAdmin(t, a)
	revoked := make(chan int, 1)
	go func() { revoked <- client.do("DELETE", "/api/me/long-links/"+link.ID, nil, nil) }()
	select {
	case code := <-revoked:
		if code != http.StatusOK {
			t.Fatal("revoke during download", code)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("slow download blocked link revocation")
	}
	next := httptest.NewRecorder()
	nextReq := httptest.NewRequest("GET", "/api/public/long-link/attachments/"+att, nil)
	nextReq.Header.Set("X-Mailbox-Link", link.Token)
	a.Router().ServeHTTP(next, nextReq)
	if next.Code != http.StatusNotFound {
		t.Fatal("revoked attachment remained accessible", next.Code)
	}
	close(writer.release)
	<-done
	t.Logf("unrelated_mailbox_lifecycle_lock_available_during_attachment=%v", locked)
	if !locked {
		t.Fatal("public attachment streaming holds global mailbox lifecycle lock")
	}
}

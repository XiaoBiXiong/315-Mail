package app

import (
	"bytes"
	"log"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5/middleware"
)

func TestAuditFixSensitiveRequestLogging(t *testing.T) {
	var output bytes.Buffer
	previous := middleware.DefaultLogger
	middleware.DefaultLogger = middleware.RequestLogger(&middleware.DefaultLogFormatter{Logger: log.New(&output, "", 0), NoColor: true})
	defer func() { middleware.DefaultLogger = previous }()
	for _, path := range []string{"/api/auth/linuxdo/callback", "/api/external-imap-oauth/google/callback", "/api/external-imap-oauth/microsoft/callback", "/auth-policy"} {
		output.Reset()
		handler := backupOAuthSafeLogger(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Query().Get("code") != "synthetic-secret" || r.URL.Query().Get("key") != "synthetic-key" {
				t.Fatal("handler lost query")
			}
			w.WriteHeader(204)
		}))
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", path+"?code=synthetic-secret&state=synthetic-state&key=synthetic-key", nil))
		if strings.Contains(output.String(), "synthetic-") || !strings.Contains(output.String(), path) {
			t.Fatal("unsafe log", path)
		}
	}
}

func TestAuditFixMIMEStructureBudget(t *testing.T) {
	header := textproto.MIMEHeader{"Content-Type": []string{"multipart/mixed; boundary=part"}}
	var body strings.Builder
	for i := 0; i < 257; i++ {
		body.WriteString("--part\r\nContent-Type: text/plain\r\n\r\nx\r\n")
	}
	body.WriteString("--part--\r\n")
	if err := parseMailPart(header, strings.NewReader(body.String()), &parsedMail{}); err == nil {
		t.Fatal("unbounded MIME parts")
	}
	if err := parseMailPartBudget(textproto.MIMEHeader{}, strings.NewReader("12345"), &parsedMail{}, &mimeBudget{remaining: 4}, 0); err == nil {
		t.Fatal("unbounded decoded MIME")
	}
	if err := parseMailPartBudget(header, strings.NewReader(""), &parsedMail{}, &mimeBudget{remaining: 4}, 21); err == nil {
		t.Fatal("unbounded MIME depth")
	}
}

func TestAuditFixSummaryUsesEntireAccount(t *testing.T) {
	a, _, user, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	for _, name := range []string{"summary-one", "summary-two", "summary-empty"} {
		id, err := a.createMailbox(t.Context(), target.ID, domain.ID, name, name, "Password123!", 1, "active", nil)
		if err != nil {
			t.Fatal(err)
		}
		if name == "summary-empty" {
			continue
		}
		f, err := a.ensureFolder(t.Context(), id, "Inbox")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = a.insertMessage(t.Context(), storedMessage{MailboxID: id, FolderID: f, BodyText: "sample"}, []AttachmentInput{{Filename: "sample.txt", ContentBase64: "dGVzdA=="}}); err != nil {
			t.Fatal(err)
		}
	}
	var result MailStats
	if code := user.do("GET", "/api/me/stats?summary=1", nil, &result); code != 200 {
		t.Fatal(code)
	}
	if result.TotalMessages != 2 || result.AttachmentCount != 2 || result.AttachmentBytes != 8 || len(result.ByFolder) != 0 {
		t.Fatal(result)
	}
}

func TestAuditFixDeletionSuccessAndRollbackFiles(t *testing.T) {
	// The explicit SQL rejection regression covers rollback. This covers commit cleanup.
	a := newTestApp(t)
	stopTestWorkers(a)
	mb, err := a.mailboxByAddress(t.Context(), a.cfg.AdminEmail)
	if err != nil {
		t.Fatal(err)
	}
	folder, err := a.ensureFolder(t.Context(), mb.ID, "Inbox")
	if err != nil {
		t.Fatal(err)
	}
	id, err := a.insertMessage(t.Context(), storedMessage{MailboxID: mb.ID, FolderID: folder, BodyText: "sample"}, []AttachmentInput{{Filename: "sample.txt", ContentBase64: "dGVzdA=="}})
	if err != nil {
		t.Fatal(err)
	}
	if err = a.deleteMessage(t.Context(), id); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = a.db.QueryRow(`SELECT COUNT(*) FROM messages WHERE id=?`, id).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
}

func TestAuditFixOAuthBindingRejectsChangedOwner(t *testing.T) {
	a, _, _, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	sender, _, err := a.userByEmail(t.Context(), a.cfg.AdminEmail)
	if err != nil {
		t.Fatal(err)
	}
	box, err := a.createMailbox(t.Context(), sender.ID, domain.ID, "oauth-binding", "OAuth", "Password123!", 1, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = a.validateExternalIMAPBindingOwner(t.Context(), sender.ID, box); err != nil {
		t.Fatal(err)
	}
	if _, err = a.db.Exec(`UPDATE mailboxes SET user_id=? WHERE id=?`, target.ID, box); err != nil {
		t.Fatal(err)
	}
	if err = a.validateExternalIMAPBindingOwner(t.Context(), sender.ID, box); err == nil {
		t.Fatal("stale OAuth binding accepted")
	}
	if err = a.validateExternalIMAPBindingOwner(t.Context(), target.ID, box); err != nil {
		t.Fatal(err)
	}
	if _, err = a.db.Exec(`UPDATE users SET disabled=1 WHERE id=?`, target.ID); err != nil {
		t.Fatal(err)
	}
	if err = a.validateExternalIMAPBindingOwner(t.Context(), target.ID, box); err == nil {
		t.Fatal("disabled OAuth owner accepted")
	}
}

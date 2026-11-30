package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func allowRegistrationMailboxesForTest(t *testing.T, a *App, ids ...string) {
	t.Helper()
	if len(ids) == 0 {
		ids = []string{mustDefaultDomainID(t, a)}
	}
	a.cfg.UserMailboxApplyEnabled = true
	a.cfg.UserMailboxDomainIDs = strings.Join(ids, ",")
}

func TestRegistrationMailboxDomainPolicy(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	a.cfg.OpenRegistration = true
	_, primary := defaultAdminUserAndMailbox(t, a)
	ts := httptest.NewServer(a.Router())
	defer ts.Close()
	admin := &testClient{t: t, server: ts}
	if code := admin.do("POST", "/api/auth/login", map[string]string{"username": "admin", "password": "ChangeMe123!"}, nil); code != 200 {
		t.Fatalf("admin login: %d", code)
	}
	blocked := createTestDomain(t, admin, "closed.example")
	allowRegistrationMailboxesForTest(t, a, primary.DomainID)
	client := &testClient{t: t, server: ts}
	var public PublicSettings
	if code := client.do("GET", "/api/public/settings", nil, &public); code != 200 || len(public.MailboxDomains) != 1 || public.MailboxDomains[0].ID != primary.DomainID {
		t.Fatalf("public domain policy: %d %+v", code, public.MailboxDomains)
	}
	for _, payload := range []map[string]string{
		{"username": "closed_domain", "domainId": blocked.ID, "localPart": "new"},
		{"username": "missing_prefix", "domainId": primary.DomainID},
		{"username": "missing_domain", "localPart": "new"},
	} {
		payload["password"] = "Password123!"
		if code := client.do("POST", "/api/auth/register", payload, nil); code != 400 {
			t.Fatalf("invalid mailbox registration: %d", code)
		}
	}
	var count int
	if err := a.db.QueryRow("SELECT COUNT(*) FROM users").Scan(&count); err != nil || count != 1 {
		t.Fatalf("rejected registrations created accounts: %d %v", count, err)
	}
	a.cfg.UserMailboxApplyEnabled = false
	public = PublicSettings{}
	if code := client.do("GET", "/api/public/settings", nil, &public); code != 200 || len(public.MailboxDomains) != 0 {
		t.Fatalf("disabled application still offers domains: %d %+v", code, public.MailboxDomains)
	}
	if code := client.do("POST", "/api/auth/register", map[string]string{"username": "stale_page", "domainId": primary.DomainID, "localPart": "new", "password": "Password123!"}, nil); code != 400 {
		t.Fatalf("stale page bypassed disabled application: %d", code)
	}
	if code := client.do("POST", "/api/auth/register", map[string]string{"username": "account_only", "password": "Password123!"}, nil); code != 201 {
		t.Fatalf("account-only registration: %d", code)
	}
	if err := a.db.QueryRow("SELECT COUNT(*) FROM mailboxes").Scan(&count); err != nil || count != 1 {
		t.Fatalf("account-only registration created mailbox: %d %v", count, err)
	}
}

func TestLinuxDoRegistrationMailboxDomainPolicy(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	enableLinuxDoForTest(a, true, &fakeLinuxDoOAuthClient{})
	_, primary := defaultAdminUserAndMailbox(t, a)
	token, err := a.createLinuxDoRegistrationChallenge(context.Background(), linuxDoProfile{Subject: "policy", Username: "policy_user", DisplayName: "Policy"})
	if err != nil {
		t.Fatal(err)
	}
	cookie := &http.Cookie{Name: a.linuxDoCookieName("registration"), Value: token}
	a.cfg.UserMailboxApplyEnabled = true
	a.cfg.UserMailboxDomainIDs = ""
	rec := serveLinuxDoRequest(t, a, http.MethodGet, "/api/auth/linuxdo/pending-registration", nil, cookie)
	var pending struct{ Domains []PublicDomain }
	if err := json.Unmarshal(rec.Body.Bytes(), &pending); err != nil || rec.Code != 200 || len(pending.Domains) != 0 {
		t.Fatalf("empty allowlist: %d %+v %v", rec.Code, pending, err)
	}
	payload := map[string]string{"username": "linux_policy", "domainId": primary.DomainID, "localPart": "linux-policy", "password": "Password123!"}
	rec = serveLinuxDoRequest(t, a, http.MethodPost, "/api/auth/linuxdo/register", payload, cookie)
	if rec.Code != 400 {
		t.Fatalf("closed domain registration: %d", rec.Code)
	}
	allowRegistrationMailboxesForTest(t, a, primary.DomainID)
	rec = serveLinuxDoRequest(t, a, http.MethodPost, "/api/auth/linuxdo/register", payload, cookie)
	if rec.Code != 201 {
		t.Fatalf("allowed registration / challenge preservation: %d %s", rec.Code, rec.Body.String())
	}
}

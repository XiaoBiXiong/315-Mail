package app

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

func TestCredentialUsernameAndPasswordBounds(t *testing.T) {
	for _, name := range []string{"12345", "Alice", "！@#￥%&*", "a!@#￥%&*", "a_b.c-d+e", strings.Repeat("￥", 32)} {
		if got, err := normalizeUsername(name); err != nil || got != strings.ToLower(name) {
			t.Errorf("supported username %q: %q %v", name, got, err)
		}
	}
	for _, name := range []string{"abcd", "!@#￥", strings.Repeat("a", 33), "a/bcd", "ab cd", "<user>", "用户名测试"} {
		if _, err := normalizeUsername(name); err == nil {
			t.Errorf("invalid username accepted: %q", name)
		}
	}
	for _, password := range []string{"123456789", strings.Repeat("密", 9), strings.Repeat("x", 72)} {
		if err := validatePasswordLength(password); err != nil {
			t.Errorf("valid password rejected: %v", err)
		}
	}
	for _, password := range []string{"12345678", strings.Repeat("密", 8), strings.Repeat("x", 73)} {
		if err := validatePasswordLength(password); err == nil {
			t.Error("invalid password accepted")
		}
	}
}

func TestCredentialSymbolRateLimitIsolation(t *testing.T) {
	one := loginRateLimitSubjects("a!@domain", "127.0.0.1")
	two := loginRateLimitSubjects("a！@domain", "127.0.0.1")
	if one[0].hash == two[0].hash || one[1].hash != two[1].hash {
		t.Fatal("different symbol usernames share an account failure counter")
	}
}

func TestCredentialSymbolsRegistrationAndLegacyLogin(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	a.cfg.OpenRegistration = true
	ts := httptest.NewServer(a.Router())
	defer ts.Close()
	c := &testClient{t: t, server: ts}
	name := "U！@#￥%&*"
	var registered struct{ User User }
	for _, payload := range []map[string]string{
		{"username": "abcd", "password": "123456789"},
		{"username": "abcde", "password": "12345678"},
	} {
		if code := c.do("POST", "/api/auth/register", payload, nil); code != 400 {
			t.Fatalf("new credential bounds bypassed: %d", code)
		}
	}
	if code := c.do("POST", "/api/auth/register", map[string]string{"username": name, "password": "123456789"}, &registered); code != 201 || registered.User.Username != strings.ToLower(name) {
		t.Fatalf("symbol registration: %d %+v", code, registered.User)
	}
	if code := c.do("POST", "/api/auth/login", map[string]string{"username": name, "password": "123456789"}, nil); code != 200 {
		t.Fatalf("symbol username containing @ treated as email: %d", code)
	}
	if code := c.do("POST", "/api/auth/register", map[string]string{"username": "admin@lanqin.local", "password": "123456789"}, nil); code != 409 {
		t.Fatalf("existing email login name could be claimed: %d", code)
	}
	u, _ := defaultAdminUserAndMailbox(t, a)
	hash, err := bcrypt.GenerateFromPassword([]byte("Old12345"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.db.Exec("UPDATE account_identities SET username='123' WHERE user_id=?", u.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = a.db.Exec("UPDATE users SET password_hash=? WHERE id=?", string(hash), u.ID); err != nil {
		t.Fatal(err)
	}
	if code := c.do("POST", "/api/auth/login", map[string]string{"username": "123", "password": "Old12345"}, nil); code != 200 {
		t.Fatalf("existing short username/password stopped working: %d", code)
	}
}

func TestCredentialSymbolsLinuxDoRegistration(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	allowRegistrationMailboxesForTest(t, a)
	enableLinuxDoForTest(a, true, &fakeLinuxDoOAuthClient{})
	_, primary := defaultAdminUserAndMailbox(t, a)
	token, err := a.createLinuxDoRegistrationChallenge(context.Background(), linuxDoProfile{Subject: "credential-symbols", Username: "symbol-user", DisplayName: "Symbols"})
	if err != nil {
		t.Fatal(err)
	}
	cookie := &http.Cookie{Name: a.linuxDoCookieName("registration"), Value: token}
	payload := map[string]string{"username": "admin@lanqin.local", "domainId": primary.DomainID, "localPart": "symbol-box", "password": "123456789"}
	if rec := serveLinuxDoRequest(t, a, http.MethodPost, "/api/auth/linuxdo/register", payload, cookie); rec.Code != 409 {
		t.Fatalf("Linux.do could claim existing login address: %d %s", rec.Code, rec.Body.String())
	}
	payload["username"] = "S！@#￥%&*"
	if rec := serveLinuxDoRequest(t, a, http.MethodPost, "/api/auth/linuxdo/register", payload, cookie); rec.Code != 201 {
		t.Fatalf("Linux.do symbols: %d %s", rec.Code, rec.Body.String())
	}
	ts := httptest.NewServer(a.Router())
	defer ts.Close()
	c := &testClient{t: t, server: ts}
	if code := c.do("POST", "/api/auth/login", map[string]string{"username": payload["username"], "password": payload["password"]}, nil); code != 200 {
		t.Fatalf("Linux.do symbol username login: %d", code)
	}
}

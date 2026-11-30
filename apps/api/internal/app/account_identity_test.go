package app

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAccountUsernameRegistrationAndEmptyMailbox(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	a.cfg.OpenRegistration = true
	server := httptest.NewServer(a.Router())
	defer server.Close()
	client := &testClient{t: t, server: server}
	var result struct {
		User User `json:"user"`
	}
	payload := map[string]string{"username": "Independent_User", "displayName": "同名昵称", "password": "Password123!"}
	if code := client.do("POST", "/api/auth/register", payload, &result); code != 201 {
		t.Fatalf("register: %d", code)
	}
	if result.User.Username != "independent_user" || result.User.MailboxCount != 0 {
		t.Fatalf("unexpected account: %+v", result.User)
	}
	id := result.User.ID
	if code := client.do("POST", "/api/auth/login", map[string]string{"username": "INDEPENDENT_USER", "password": "Password123!"}, &result); code != 200 || result.User.ID != id {
		t.Fatalf("username login: %d", code)
	}
	if code := client.do("POST", "/api/auth/register", payload, nil); code != 409 {
		t.Fatalf("duplicate username: %d", code)
	}
	for _, name := range []string{"ab", "ab@c", "/username", "用户名", "space name"} {
		payload["username"] = name
		if code := client.do("POST", "/api/auth/register", payload, nil); code != 400 {
			t.Fatalf("invalid username %s: %d", name, code)
		}
	}
	payload["username"] = "another_user"
	if code := client.do("POST", "/api/auth/register", payload, &result); code != 201 || result.User.DisplayName != "同名昵称" {
		t.Fatalf("duplicate nickname: %d", code)
	}
}

func TestAccountIndependentInitialMailbox(t *testing.T) {
	a := newTestApp(t)
	allowRegistrationMailboxesForTest(t, a)
	stopTestWorkers(a)
	a.cfg.OpenRegistration = true
	_, primary := defaultAdminUserAndMailbox(t, a)
	server := httptest.NewServer(a.Router())
	defer server.Close()
	client := &testClient{t: t, server: server}
	var out struct {
		User User `json:"user"`
	}
	if code := client.do("POST", "/api/auth/register", map[string]string{"username": "website_user", "localPart": "different_address", "domainId": primary.DomainID, "displayName": "Nickname", "password": "Password123!"}, &out); code != 201 {
		t.Fatalf("register with mailbox: %d", code)
	}
	mb, err := a.mailboxByAddress(context.Background(), "different_address@lanqin.local")
	if err != nil || mb.UserID != out.User.ID {
		t.Fatalf("mailbox identity: %v", err)
	}
	if code := client.do("POST", "/api/auth/login", map[string]string{"username": mb.Address, "password": "Password123!"}, nil); code != 401 {
		t.Fatalf("new mailbox became a login: %d", code)
	}
	assertManagementStatus(t, managementRequest(t, a, &out.User, mb.ID, "release", nil), 200)
	if code := client.do("POST", "/api/auth/login", map[string]string{"username": "website_user", "password": "Password123!"}, &out); code != 200 || out.User.MailboxCount != 1 {
		t.Fatalf("login with retained-only mailbox: %d", code)
	}
}

func TestAccountLegacyLoginRevokedAfterReleaseAndReclaim(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	ctx := context.Background()
	u, mb := defaultAdminUserAndMailbox(t, a)
	server := httptest.NewServer(a.Router())
	defer server.Close()
	client := &testClient{t: t, server: server}
	if u.Username != "admin" {
		t.Fatalf("admin username=%q", u.Username)
	}
	if code := client.do("POST", "/api/auth/login", map[string]string{"email": u.Email, "password": "ChangeMe123!"}, nil); code != 200 {
		t.Fatalf("legacy login before release: %d", code)
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "release", nil), 200)
	if code := client.do("POST", "/api/auth/login", map[string]string{"email": u.Email, "password": "ChangeMe123!"}, nil); code != 401 {
		t.Fatalf("legacy login after release: %d", code)
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "restore", nil), 200)
	if code := client.do("POST", "/api/auth/login", map[string]string{"email": u.Email, "password": "ChangeMe123!"}, nil); code != 401 {
		t.Fatalf("restoring revived login alias: %d", code)
	}
	assertManagementStatus(t, managementRequest(t, a, u, mb.ID, "release", nil), 200)
	a.now = func() time.Time { return time.Now().Add(4 * 24 * time.Hour) }
	if _, err := a.cleanupExpiredMailboxes(ctx); err != nil {
		t.Fatal(err)
	}
	if code := client.do("POST", "/api/auth/login", map[string]string{"username": "admin", "password": "ChangeMe123!"}, nil); code != 200 {
		t.Fatalf("admin account after cleanup: %d", code)
	}
	a.cfg.OpenRegistration = true
	var next struct {
		User User `json:"user"`
	}
	if code := client.do("POST", "/api/auth/register", map[string]string{"username": "new_owner", "password": "Password123!"}, &next); code != 201 {
		t.Fatalf("new owner: %d", code)
	}
	if _, err := a.createMailbox(ctx, next.User.ID, mb.DomainID, "admin", "New sender", "Password123!", 1024, "active", nil); err != nil {
		t.Fatal(err)
	}
	if code := client.do("POST", "/api/auth/login", map[string]string{"email": u.Email, "password": "ChangeMe123!"}, nil); code != 401 {
		t.Fatalf("reclaimed address logged into old account: %d", code)
	}
	current, err := a.userByID(ctx, u.ID)
	if err != nil || !current.Protected || current.Disabled || current.Username != "admin" {
		t.Fatalf("admin protection changed: %+v %v", current, err)
	}
}

func TestAccountUsernameMigrationIdempotentAndCollision(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	ctx := context.Background()
	now := a.now().UTC().Format(time.RFC3339Nano)
	for _, id := range []string{"same-one", "same-two"} {
		if _, err := a.db.Exec(`INSERT INTO users(id,email,display_name,role,password_hash,created_at,updated_at) VALUES(?,?,?,'user','unused',?,?)`, id, "same@"+id+".test", "Same", now, now); err != nil {
			t.Fatal(err)
		}
	}
	if err := a.migrateAccountIdentities(ctx); err != nil {
		t.Fatal(err)
	}
	one, err := a.userByID(ctx, "same-one")
	if err != nil {
		t.Fatal(err)
	}
	two, err := a.userByID(ctx, "same-two")
	if err != nil {
		t.Fatal(err)
	}
	if one.Username == two.Username || !strings.HasPrefix(two.Username, "user_same") {
		t.Fatal("username collision was not resolved")
	}
	if err := a.migrateAccountIdentities(ctx); err != nil {
		t.Fatal(err)
	}
	again, err := a.userByID(ctx, "same-two")
	if err != nil || again.Username != two.Username {
		t.Fatal("migration changed allocated username")
	}
}

func TestAccountFormerLoginMailboxTransfer(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	a.cfg.OpenRegistration = true
	u, mb := defaultAdminUserAndMailbox(t, a)
	server := httptest.NewServer(a.Router())
	defer server.Close()
	sender := &testClient{t: t, server: server}
	receiver := &testClient{t: t, server: server}
	if code := sender.do("POST", "/api/auth/login", map[string]string{"username": u.Username, "password": "ChangeMe123!"}, nil); code != 200 {
		t.Fatalf("sender login: %d", code)
	}
	var out struct {
		User User `json:"user"`
	}
	if code := receiver.do("POST", "/api/auth/register", map[string]string{"username": "transfer_owner", "password": "Password123!"}, &out); code != 201 {
		t.Fatalf("receiver register: %d", code)
	}
	var request struct {
		ID string `json:"id"`
	}
	if code := sender.do("POST", "/api/me/mailboxes/"+mb.ID+"/push-requests", map[string]string{"mailboxId": mb.ID, "toUserId": out.User.ID}, &request); code != 201 {
		t.Fatalf("transfer request: %d", code)
	}
	if code := receiver.do("POST", "/api/me/mailbox-push-requests/"+request.ID+"/accept", map[string]int{"version": 1}, nil); code != 200 {
		t.Fatalf("accept transfer: %d", code)
	}
	finishConfirmedTransferForTest(t, a, request.ID)
	if code := sender.do("POST", "/api/auth/login", map[string]string{"email": u.Email, "password": "ChangeMe123!"}, nil); code != 401 {
		t.Fatalf("transferred email still logs in: %d", code)
	}
	if code := sender.do("POST", "/api/auth/login", map[string]string{"username": "admin", "password": "ChangeMe123!"}, nil); code != 200 {
		t.Fatalf("independent sender account lost: %d", code)
	}
}

func assertAccountIdentityContract(t *testing.T, a *App) {
	t.Helper()
	previous := a.cfg.OpenRegistration
	a.cfg.OpenRegistration = true
	defer func() { a.cfg.OpenRegistration = previous }()
	server := httptest.NewServer(a.Router())
	defer server.Close()
	client := &testClient{t: t, server: server}
	var out struct {
		User User `json:"user"`
	}
	name := "u！@#￥%&*" + strings.ToLower(newID("account"))[:12]
	if code := client.do("POST", "/api/auth/register", map[string]string{"username": name, "password": "Password123!", "displayName": "Contract Nickname"}, &out); code != 201 {
		t.Fatalf("username contract registration: %d", code)
	}
	if out.User.Username != name || out.User.MailboxCount != 0 {
		t.Fatalf("contract identity: %+v", out.User)
	}
	if code := client.do("POST", "/api/auth/login", map[string]string{"username": strings.ToUpper(name), "password": "Password123!"}, nil); code != 200 {
		t.Fatalf("username contract login: %d", code)
	}
	if code := client.do("POST", "/api/auth/register", map[string]string{"username": name, "password": "Password123!"}, nil); code != 409 {
		t.Fatalf("username uniqueness: %d", code)
	}
}

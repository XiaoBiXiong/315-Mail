package app

import (
	"context"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

func TestProfileOrderUserScopeAndTransfer(t *testing.T) {
	a, admin, user, created, domain := setupQuotaTest(t)
	const path = "/api/me/profile-order"
	first := []string{"stats", "blocked", "profile", "mailboxes"}
	second := []string{"clients", "profile", "apiTokens"}
	var adminMe struct {
		User User `json:"user"`
	}
	if code := admin.do("GET", "/api/me", nil, &adminMe); code != 200 {
		t.Fatal(code)
	}
	for _, pair := range []struct {
		client *testClient
		order  []string
	}{{admin, first}, {user, second}} {
		if code := pair.client.do("POST", path, profileOrderPreference{Order: pair.order}, nil); code != 200 {
			t.Fatal(code)
		}
	}
	check := func(client *testClient, want []string) {
		t.Helper()
		var got profileOrderPreference
		if code := client.do("GET", path, nil, &got); code != 200 || !reflect.DeepEqual(got.Order, want) {
			t.Fatalf("order %d: %v, want %v", code, got.Order, want)
		}
	}
	fresh := &testClient{t: t, server: user.server}
	if code := fresh.do("POST", "/api/auth/login", map[string]string{"email": created.Email, "password": "Password123!"}, nil); code != 200 {
		t.Fatal(code)
	}
	check(fresh, second)
	mb, err := a.createMailbox(context.Background(), adminMe.User.ID, domain.ID, "transfer-sort", "Sort", "Password123!", 10, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, pair := range []struct {
		sender, recipient *testClient
		recipientID       string
	}{{admin, user, created.ID}, {user, admin, adminMe.User.ID}} {
		var push struct {
			ID string `json:"id"`
		}
		if code := pair.sender.do("POST", "/api/me/mailboxes/"+mb+"/push-requests", map[string]string{"MailboxID": mb, "ToUserID": pair.recipientID}, &push); code != 201 {
			t.Fatalf("push: %d", code)
		}
		if code := pair.recipient.do("POST", "/api/me/mailbox-push-requests/"+push.ID+"/accept", map[string]any{}, nil); code != 200 {
			t.Fatalf("accept: %d", code)
		}
		finishConfirmedTransferForTest(t, a, push.ID)
		var owner string
		if err := a.db.QueryRow(`SELECT user_id FROM mailboxes WHERE id=?`, mb).Scan(&owner); err != nil || owner != pair.recipientID {
			t.Fatalf("owner %s: %v", owner, err)
		}
		check(admin, first)
		check(user, second)
	}
	if err := a.migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
	check(fresh, second)
	if code := user.do("POST", path, profileOrderPreference{Order: []string{}}, nil); code != 200 {
		t.Fatal(code)
	}
	check(fresh, []string{})
	check(admin, first)
}

func TestProfileOrderValidationAndAuthorization(t *testing.T) {
	a, admin, user, created, _ := setupQuotaTest(t)
	const path = "/api/me/profile-order"
	anon := &testClient{t: t, server: user.server}
	for _, method := range []string{"GET", "POST"} {
		if code := anon.do(method, path, profileOrderPreference{Order: []string{}}, nil); code != http.StatusUnauthorized {
			t.Fatal(code)
		}
	}
	for _, order := range [][]string{nil, {"stats", "stats"}, {"bad"}, {"custom:"}, {"custom:a\n"}, {"custom:" + strings.Repeat("x", 513)}} {
		if code := user.do("POST", path, profileOrderPreference{Order: order}, nil); code != 400 {
			t.Fatalf("invalid accepted: %d", code)
		}
	}
	if code := user.do("POST", path, map[string]any{"order": []string{}, "userId": "someone-else"}, nil); code != 400 {
		t.Fatal(code)
	}
	if code := user.doWithHeaders("POST", path, profileOrderPreference{Order: []string{}}, map[string]string{"Origin": "https://untrusted.test"}, nil); code != 403 {
		t.Fatal(code)
	}
	group := createAssignableGroup(t, admin, "No mail sorting", []string{PermissionMailContacts})
	if _, err := a.db.Exec(`DELETE FROM user_permission_groups WHERE user_id=?`, created.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := a.db.Exec(`INSERT INTO user_permission_groups(user_id,group_id,created_at) VALUES(?,?,?)`, created.ID, group.ID, "2026-11-17T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	if code := user.do("POST", path, profileOrderPreference{Order: []string{"stats", "profile"}}, nil); code != 200 {
		t.Fatalf("profile sorting should remain available: %d", code)
	}
}

func TestProfileAndFolderOrdersRemainIndependent(t *testing.T) {
	a, admin, _, _, _ := setupQuotaTest(t)
	first := profileOrderPreference{Order: []string{"stats", "profile"}}
	if code := admin.do("POST", "/api/me/profile-order", first, nil); code != 200 {
		t.Fatal(code)
	}
	if code := admin.do("POST", "/api/me/folder-order", folderOrderPreference{Order: []string{"starred"}}, nil); code != 200 {
		t.Fatal(code)
	}
	var profile profileOrderPreference
	var folder folderOrderPreference
	admin.do("GET", "/api/me/profile-order", nil, &profile)
	admin.do("GET", "/api/me/folder-order", nil, &folder)
	if !reflect.DeepEqual(profile.Order, first.Order) || !reflect.DeepEqual(folder.Order, []string{"starred"}) {
		t.Fatal("preference namespaces leaked")
	}
	if err := a.migrate(t.Context()); err != nil {
		t.Fatal(err)
	}
}

package app

import (
	"fmt"
	"net/http/httptest"
	"testing"
	"time"
)

func TestLongLinkListOrdersRevokedLast(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	owner, _, mailbox := managementFixture(t, a)
	now := time.Now().UTC()
	a.now = func() time.Time { return now }
	for i := 0; i < 57; i++ {
		now = now.Add(time.Second)
		link := linkCreate(t, a, owner, mailbox.ID, true, "")
		if i >= 55 {
			if _, err := a.db.Exec("UPDATE mailbox_long_links SET revoked_at=? WHERE id=?", now.Format(time.RFC3339Nano), link.ID); err != nil {
				t.Fatal(err)
			}
		}
	}
	server := httptest.NewServer(a.Router())
	defer server.Close()
	client := &testClient{t: t, server: server}
	if status := client.do("POST", "/api/auth/login", map[string]string{"email": a.cfg.AdminEmail, "password": a.cfg.AdminPassword}, nil); status != 200 {
		t.Fatal(status)
	}
	for _, base := range []string{"/api/me/long-links", "/api/admin/long-links"} {
		for page := 1; page <= 2; page++ {
			var result struct {
				Items []LongLink
				Total int
			}
			if status := client.do("GET", fmt.Sprintf("%s?page=%d", base, page), nil, &result); status != 200 {
				t.Fatal(status)
			}
			expected := 50
			if page == 2 {
				expected = 7
			}
			if result.Total != 57 || len(result.Items) != expected {
				t.Fatalf("wrong pagination: %+v", result)
			}
			for index, link := range result.Items {
				want := "active"
				if page == 2 && index >= 5 {
					want = "revoked"
				}
				if link.Status != want {
					t.Fatalf("%s page %d row %d: got %s, want %s", base, page, index, link.Status, want)
				}
				if index > 0 && link.Status == result.Items[index-1].Status && link.CreatedAt > result.Items[index-1].CreatedAt {
					t.Fatal("same-status links are not newest first")
				}
			}
		}
	}
}

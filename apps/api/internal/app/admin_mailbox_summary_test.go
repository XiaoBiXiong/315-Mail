package app

import (
	"net/http"
	"testing"
	"time"
)

func TestAdminMailboxRegistrationOrder(t *testing.T) {
	a, admin, regular, user, domain := setupQuotaTest(t)
	first := createTestMailbox(t, admin, domain.ID, "z-first", "First", "Password123!", map[string]any{"userId": user.ID})
	second := createTestMailbox(t, admin, domain.ID, "a-second", "Second", "Password123!", map[string]any{"userId": user.ID})
	for id, stamp := range map[string]string{first.ID: "2025-01-01T00:00:00Z", second.ID: "2025-02-01T00:00:00Z"} {
		if _, err := a.db.Exec(`UPDATE mailboxes SET created_at=? WHERE id=?`, stamp, id); err != nil {
			t.Fatal(err)
		}
	}
	var response struct {
		Items []AdminUser `json:"items"`
	}
	if code := admin.do("GET", "/api/admin/users", nil, &response); code != http.StatusOK {
		t.Fatal(code)
	}
	found := false
	for _, item := range response.Items {
		if item.ID != user.ID {
			continue
		}
		found = true
		if len(item.MailboxDetails) != 2 || item.MailboxDetails[0].ID != first.ID || item.MailboxDetails[1].ID != second.ID || item.Mailboxes[0] != first.Address {
			t.Fatalf("unexpected mailbox order: %+v", item.MailboxDetails)
		}
		if item.MailboxDetails[0].CreatedAt.Year() != 2025 {
			t.Fatal("missing registration time")
		}
	}
	if !found {
		t.Fatal("user missing")
	}
	detail, err := a.adminUserByID(t.Context(), user.ID)
	if err != nil || len(detail.MailboxDetails) != 2 || detail.Mailboxes[0] != first.Address {
		t.Fatalf("detail mismatch: %v", err)
	}
	if code := regular.do("DELETE", "/api/admin/mailboxes/"+first.ID, nil, nil); code != http.StatusForbidden {
		t.Fatalf("unauthorized deletion: %d", code)
	}
	if code := admin.do("DELETE", "/api/admin/mailboxes/"+first.ID, nil, nil); code != http.StatusOK {
		t.Fatalf("delete: %d", code)
	}
	detail, err = a.adminUserByID(t.Context(), user.ID)
	if err != nil || len(detail.MailboxDetails) != 1 || detail.Mailboxes[0] != second.Address {
		t.Fatalf("deleted mailbox remained: %v", err)
	}
}

func TestAdminMailboxSummaryStatusesAndCleanup(t *testing.T) {
	a, admin, _, user, domain := setupQuotaTest(t)
	first := createTestMailbox(t, admin, domain.ID, "releasing", "Releasing", "Password123!", map[string]any{"userId": user.ID})
	second := createTestMailbox(t, admin, domain.ID, "disabled", "Disabled", "Password123!", map[string]any{"userId": user.ID})
	u, err := a.userByID(t.Context(), user.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertManagementStatus(t, managementRequest(t, a, u, first.ID, "release", nil), http.StatusOK)
	if _, err = a.db.Exec(`UPDATE mailboxes SET status='disabled' WHERE id=?`, second.ID); err != nil {
		t.Fatal(err)
	}
	detail, err := a.adminUserByID(t.Context(), user.ID)
	if err != nil {
		t.Fatal(err)
	}
	statuses := map[string]string{}
	for _, item := range detail.MailboxDetails {
		statuses[item.ID] = item.Status
	}
	if statuses[first.ID] != "released" || statuses[second.ID] != "disabled" {
		t.Fatalf("missing retained or disabled mailbox: %+v", detail.MailboxDetails)
	}
	if _, err = a.db.Exec(`UPDATE mailbox_management SET release_expires_at=? WHERE mailbox_id=?`, a.now().UTC().Add(-time.Second).Format(time.RFC3339Nano), first.ID); err != nil {
		t.Fatal(err)
	}
	if deleted, err := a.cleanupExpiredMailbox(t.Context(), first.ID); err != nil || !deleted {
		t.Fatalf("expired cleanup: deleted=%v error=%v", deleted, err)
	}
	detail, err = a.adminUserByID(t.Context(), user.ID)
	if err != nil || len(detail.MailboxDetails) != 1 || detail.MailboxDetails[0].ID != second.ID || detail.MailboxDetails[0].Status != "disabled" {
		t.Fatalf("expired mailbox remained or disabled mailbox was lost: %+v, %v", detail, err)
	}
}

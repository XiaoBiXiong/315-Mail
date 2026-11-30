package app

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
)

func TestUserTotalStoragePool(t *testing.T) {
	a, admin, user, created, domain := setupQuotaTest(t)
	ctx := context.Background()
	limits := defaultPermissionLimits()
	limits.TotalStorageMB = 1
	_, err := a.db.Exec(`UPDATE permission_groups SET limits_json=? WHERE id=?`, encodePermissionLimits(limits), PermissionGroupRegular)
	if err != nil {
		t.Fatal(err)
	}
	first, err := a.createMailbox(ctx, created.ID, domain.ID, "pool-one", "Pool", "Password123!", 10, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	second, err := a.createMailbox(ctx, created.ID, domain.ID, "pool-two", "Pool", "Password123!", 10, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	folder, err := a.ensureFolder(ctx, first, "Inbox")
	if err != nil {
		t.Fatal(err)
	}
	msg := storedMessage{MailboxID: first, FolderID: folder, BodyText: strings.Repeat("a", 700000), MessageID: "<pool-one@quota.test>"}
	id, err := a.insertMessage(ctx, msg, nil)
	if err != nil {
		t.Fatal(err)
	}
	folder, err = a.ensureFolder(ctx, second, "Inbox")
	if err != nil {
		t.Fatal(err)
	}
	msg.MailboxID = second
	msg.FolderID = folder
	msg.BodyText = strings.Repeat("b", 400000)
	msg.MessageID = "<pool-two@quota.test>"
	if _, err = a.insertMessage(ctx, msg, nil); !errors.Is(err, errMailboxQuotaExceeded) {
		t.Fatalf("combined quota bypass: %v", err)
	}
	var stats MailStats
	if code := user.do("GET", "/api/me/stats?mailboxId="+second, nil, &stats); code != http.StatusOK {
		t.Fatalf("stats code=%d", code)
	}
	if stats.TotalStorageBytes != 1048576 || stats.TotalStorageUsedBytes != 700000 {
		t.Fatalf("wrong account stats: %+v", stats)
	}
	limits.TotalStorageMB = 2
	group, err := a.permissionGroupByID(ctx, PermissionGroupRegular)
	if err != nil {
		t.Fatal(err)
	}
	if code := admin.do("POST", "/api/admin/permission-groups/"+group.ID, map[string]any{"name": group.Name, "description": group.Description, "permissions": group.Permissions, "limits": limits}, nil); code != 200 {
		t.Fatalf("update code=%d", code)
	}
	if _, err = a.insertMessage(ctx, msg, nil); err != nil {
		t.Fatalf("increased quota failed: %v", err)
	}
	a.deleteMessage(ctx, id)
	used, err := userStorageUsed(ctx, a.db, created.ID)
	if err != nil || used != 400000 {
		t.Fatalf("deleted mail still charged: %d %v", used, err)
	}
	limits.TotalStorageMB = 0
	if _, err = a.db.Exec(`UPDATE permission_groups SET limits_json=? WHERE id=?`, encodePermissionLimits(limits), PermissionGroupRegular); err != nil {
		t.Fatal(err)
	}
	quota, err := a.userStorageLimit(ctx, a.db, created.ID)
	if err != nil || quota != 0 {
		t.Fatalf("unlimited failed: %d %v", quota, err)
	}
}

func TestTotalStorageLimitGrantBoundary(t *testing.T) {
	actor := &User{Role: "user", Limits: PermissionLimits{TotalStorageMB: 1024}}
	if actorCanGrantLimits(actor, PermissionLimits{TotalStorageMB: 2048}) {
		t.Fatal("delegate can raise total quota")
	}
	if actorCanGrantLimits(actor, PermissionLimits{}) {
		t.Fatal("delegate can grant unlimited storage")
	}
	if _, err := normalizePermissionLimits(PermissionLimits{TotalStorageMB: -1}); err == nil {
		t.Fatal("negative accepted")
	}
	if got := mergePermissionLimits(PermissionLimits{TotalStorageMB: 1024}, PermissionLimits{TotalStorageMB: 2048}).TotalStorageMB; got != 2048 {
		t.Fatalf("merge=%d", got)
	}
}

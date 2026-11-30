package app

import (
	"os"
	"testing"
)

func TestStatsTrashRestoreAndPermanentDeletion(t *testing.T) {
	a, _, user, target, domain := setupQuotaTest(t)
	stopTestWorkers(a)
	ctx := t.Context()
	first, err := a.createMailbox(ctx, target.ID, domain.ID, "stats-lifecycle", "", "Password123!", 1, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	second, err := a.createMailbox(ctx, target.ID, domain.ID, "stats-unrelated", "", "Password123!", 1, "active", nil)
	if err != nil {
		t.Fatal(err)
	}
	inbox, err := a.ensureFolder(ctx, first, "Inbox")
	if err != nil {
		t.Fatal(err)
	}
	id, err := a.insertMessage(ctx, storedMessage{MailboxID: first, FolderID: inbox, BodyText: "sample body", IsStarred: true}, []AttachmentInput{{Filename: "sample.txt", ContentBase64: "dGVzdA=="}})
	if err != nil {
		t.Fatal(err)
	}
	var attachmentPath string
	if err = a.db.QueryRowContext(ctx, `SELECT storage_path FROM attachments WHERE message_id=?`, id).Scan(&attachmentPath); err != nil {
		t.Fatal(err)
	}
	stats := func(mailbox string) MailStats {
		t.Helper()
		var result MailStats
		route := "/api/me/stats"
		if mailbox != "" {
			route += "?mailboxId=" + mailbox
		}
		if code := user.do("GET", route, nil, &result); code != 200 {
			t.Fatal(code)
		}
		return result
	}
	original := stats(first)
	if original.TotalMessages != 1 || original.AttachmentBytes != 4 || original.TotalStorageUsedBytes <= 0 || original.StorageBytes <= 0 {
		t.Fatal(original)
	}
	empty := stats(second)
	if empty.TotalMessages != 0 || empty.StorageBytes != 0 || empty.TotalStorageUsedBytes != original.TotalStorageUsedBytes {
		t.Fatal(empty)
	}
	if code := user.do("DELETE", "/api/mail/messages/"+id, nil, nil); code != 200 {
		t.Fatal(code)
	}
	trashed := stats(first)
	if trashed.TotalMessages != 1 || trashed.StorageBytes != original.StorageBytes || trashed.AttachmentBytes != 4 || trashed.TotalStorageUsedBytes != original.TotalStorageUsedBytes {
		t.Fatal(trashed)
	}
	if _, err = os.Stat(attachmentPath); err != nil {
		t.Fatal("trash lost attachment", err)
	}
	if err = a.moveMessageMaildir(ctx, id, inbox); err != nil {
		t.Fatal(err)
	}
	restored := stats("")
	if restored.TotalMessages != 1 || restored.TotalStorageUsedBytes != original.TotalStorageUsedBytes || restored.AttachmentBytes != 4 {
		t.Fatal(restored)
	}
	if code := user.do("DELETE", "/api/mail/messages/"+id, nil, nil); code != 200 {
		t.Fatal(code)
	}
	if code := user.do("POST", "/api/me/cleanup", map[string]any{"mailboxId": first, "target": "empty-trash"}, nil); code != 200 {
		t.Fatal(code)
	}
	final := stats("")
	if final.TotalMessages != 0 || final.UnreadMessages != 0 || final.StarredMessages != 0 || final.StorageBytes != 0 || final.TotalStorageUsedBytes != 0 || final.AttachmentBytes != 0 || final.AttachmentCount != 0 {
		t.Fatal(final)
	}
	for _, folder := range final.ByFolder {
		if folder.Count != 0 || folder.Bytes != 0 {
			t.Fatal(folder)
		}
	}
	if _, err = os.Stat(attachmentPath); !os.IsNotExist(err) {
		t.Fatal("permanent deletion retained attachment", err)
	}
}

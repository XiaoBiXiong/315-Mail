package app

import (
	"context"
	"net/http/httptest"
	"testing"
	"time"
)

func TestSharedLabelAuthorizationReloadsForEachRequest(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	owner, mailbox := defaultAdminUserAndMailbox(t, a)
	recipient, _, _ := queueRegressionFixture(t, a)
	stamp := a.now().UTC().Format(time.RFC3339Nano)
	share, label := newID("shr"), newID("lbl")
	if _, err := a.db.Exec(`INSERT INTO mail_labels(id,mailbox_id,name,color,created_at,updated_at) VALUES(?,?,'Synthetic','#888888',?,?)`, label, mailbox.ID, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	if _, err := a.db.Exec(`INSERT INTO mailbox_shares(id,mailbox_id,owner_user_id,shared_with_user_id,scope,created_at,updated_at) VALUES(?,?,?,?,'custom',?,?)`, share, mailbox.ID, owner.ID, recipient, stamp, stamp); err != nil {
		t.Fatal(err)
	}
	if _, err := a.db.Exec(`INSERT INTO mailbox_share_labels(share_id,label_id) VALUES(?,?)`, share, label); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "/", nil)
	req = req.WithContext(context.WithValue(req.Context(), userContextKey, &User{ID: recipient}))
	first, err := a.mailboxReadAccessWithID(req, mailbox.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !a.mailboxShareCanReadLabel(req.Context(), first, label) || a.mailboxShareCanReadLabel(req.Context(), first, "private") {
		t.Fatal("incorrect custom label scope")
	}
	if _, err := a.db.Exec(`DELETE FROM mailbox_share_labels WHERE share_id=?`, share); err != nil {
		t.Fatal(err)
	}
	second, err := a.mailboxReadAccessWithID(req, mailbox.ID)
	if err != nil {
		t.Fatal(err)
	}
	if a.mailboxShareCanReadLabel(req.Context(), second, label) {
		t.Fatal("revoked label permission survived a new request")
	}
}

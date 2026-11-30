package app

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestWebSendCountdownHoldSendNowAndUndo(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	host, port, received := startCapturingSMTP(t, 4)
	a.cfg.SMTPHost = host
	a.cfg.SMTPPort = port
	user, mb := defaultAdminUserAndMailbox(t, a)
	ts := httptest.NewServer(a.Router())
	defer ts.Close()
	client := &testClient{t: t, server: ts}
	if code := client.do("POST", "/api/auth/login", map[string]string{"email": a.cfg.AdminEmail, "password": a.cfg.AdminPassword}, nil); code != http.StatusOK {
		t.Fatal(code)
	}
	var now = time.Now().UTC()
	a.now = func() time.Time { return now }
	send := func(subject string) MailMessage {
		var m MailMessage
		if code := client.do("POST", "/api/mail/send", map[string]any{"mailboxId": mb.ID, "to": []string{"receiver@example.test"}, "subject": subject, "text": "body retained", "sendDelaySeconds": 10}, &m); code != http.StatusCreated {
			t.Fatalf("send code=%d", code)
		}
		if m.SendQueueID == "" {
			t.Fatal("missing queue identifier")
		}
		return m
	}
	first := send("held")
	var state struct {
		Queued  int `json:"queued"`
		Sending int `json:"sending"`
		Failed  int `json:"failed"`
	}
	if code := client.do("GET", "/api/mail/send-queue/state?mailboxId="+mb.ID, nil, &state); code != 200 || state.Queued != 1 || state.Failed != 0 {
		t.Fatalf("pending state code=%d state=%+v", code, state)
	}
	if code := client.do("GET", "/api/mail/send-queue/state?mailboxId=someone-else", nil, &state); code != 200 || state.Queued != 0 {
		t.Fatalf("foreign state code=%d state=%+v", code, state)
	}

	q, err := a.loadSendQueueEntryForUser(context.Background(), first.SendQueueID, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if q.NextAttemptAt.Sub(now) != 10*time.Second {
		t.Fatalf("hold=%s", q.NextAttemptAt.Sub(now))
	}
	if err := a.processDueSendQueue(context.Background()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-received:
		t.Fatal("sent before countdown ended")
	default:
	}
	if code := client.do("POST", "/api/mail/send-queue/"+first.SendQueueID+"/send-now", nil, nil); code != http.StatusOK {
		t.Fatal(code)
	}
	if err := a.processDueSendQueue(context.Background()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-received:
	case <-time.After(time.Second):
		t.Fatal("send-now did not relay")
	}
	if code := client.do("POST", "/api/mail/send-queue/"+first.SendQueueID+"/undo", nil, nil); code != http.StatusConflict {
		t.Fatalf("undo delivered code=%d", code)
	}
	second := send("undo")
	var undo struct {
		DraftRestored bool         `json:"draftRestored"`
		Message       *MailMessage `json:"message"`
	}
	if code := client.do("POST", "/api/mail/send-queue/"+second.SendQueueID+"/undo", nil, &undo); code != http.StatusOK {
		t.Fatal(code)
	}
	if !undo.DraftRestored || undo.Message == nil || undo.Message.Folder != "Drafts" || undo.Message.BodyText != "body retained" {
		t.Fatalf("undo=%+v", undo)
	}
	if code := client.do("POST", "/api/mail/send-queue/"+second.SendQueueID+"/send-now", nil, nil); code != http.StatusConflict {
		t.Fatalf("release canceled code=%d", code)
	}
	third := send("automatic")
	now = now.Add(10 * time.Second)
	if err := a.processDueSendQueue(context.Background()); err != nil {
		t.Fatal(err)
	}
	select {
	case <-received:
	case <-time.After(time.Second):
		t.Fatal("countdown did not relay at deadline")
	}
	q, err = a.loadSendQueueEntryForUser(context.Background(), third.SendQueueID, user.ID)
	if err != nil || q.Status != sendQueueStatusDelivered {
		t.Fatalf("automatic=%+v err=%v", q, err)
	}
	select {
	case <-received:
		t.Fatal("canceled message relayed")
	default:
	}
	if code := client.do("GET", "/api/mail/send-queue/state?mailboxId="+mb.ID, nil, &state); code != 200 || state.Queued != 0 || state.Sending != 0 || state.Failed != 0 {
		t.Fatalf("completed state code=%d state=%+v", code, state)
	}

	if code := (&testClient{t: t, server: ts}).do("POST", "/api/mail/send-queue/"+third.SendQueueID+"/send-now", nil, nil); code != http.StatusUnauthorized {
		t.Fatalf("anonymous action code=%d", code)
	}
	if code := client.do("POST", "/api/mail/send", map[string]any{"mailboxId": mb.ID, "to": []string{"receiver@example.test"}, "text": "invalid", "sendDelaySeconds": 11}, nil); code != http.StatusBadRequest {
		t.Fatalf("invalid hold code=%d", code)
	}
}

func TestSendQueueWorkerHonorsDeadlineWithoutBrowser(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	host, port, received := startCapturingSMTP(t, 1)
	a.cfg.SMTPHost = host
	a.cfg.SMTPPort = port
	user, mb := defaultAdminUserAndMailbox(t, a)
	now := a.now().UTC()
	deadline := now.Add(350 * time.Millisecond)
	_, err := a.enqueueSend(context.Background(), sendQueueInput{UserID: user.ID, MailboxID: mb.ID, Source: sendSourceWebmail, MailFrom: mb.Address, HeaderFrom: mb.Address, Recipients: []string{"receiver@example.test"}, MIMEBytes: []byte("Subject: deadline\r\n\r\nhello"), Now: now, NotBefore: deadline})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); a.sendQueueWorker(ctx) }()
	defer func() { cancel(); <-done }()
	select {
	case <-received:
		if time.Now().Before(deadline) {
			t.Fatal("worker sent before deadline")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("worker missed deadline and waited for fallback poll")
	}
}

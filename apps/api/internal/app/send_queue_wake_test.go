package app

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestSendQueueEnqueueWakesSleepingWorker(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	host, port, received := startCapturingSMTP(t, 4)
	a.cfg.SMTPHost, a.cfg.SMTPPort = host, port
	user, mailbox := defaultAdminUserAndMailbox(t, a)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); a.sendQueueWorker(ctx) }()
	defer func() { cancel(); <-done }()
	for i := range 2 {
		time.Sleep(100 * time.Millisecond)
		mid := fmt.Sprintf("<wake-%d@example.test>", i)
		body := "From: " + mailbox.Address + "\r\nTo: recipient@example.test\r\nSubject: queue wake\r\nMessage-ID: " + mid + "\r\n\r\nhello\r\n"
		start := time.Now()
		id, err := a.enqueueSend(ctx, sendQueueInput{UserID: user.ID, MailboxID: mailbox.ID, MessageID: mid, Source: sendSourceWebmail, MailFrom: mailbox.Address, HeaderFrom: mailbox.Address, Recipients: []string{"recipient@example.test"}, MIMEBytes: []byte(body)})
		if err != nil || id == "" {
			t.Fatalf("enqueue id=%q err=%v", id, err)
		}
		select {
		case got := <-received:
			if !strings.Contains(got, mid) {
				t.Fatalf("received wrong message: %q", got)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("new message waited for the ten-second fallback poll")
		}
		t.Logf("message %d submitted in %s", i, time.Since(start))
	}
}

func TestSendQueueWakeCoalescesWithoutBlocking(t *testing.T) {
	a := &App{sendQueueWake: make(chan struct{}, 1)}
	done := make(chan struct{})
	go func() {
		for range 10000 {
			a.notifySendQueue()
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("notification blocked enqueue")
	}
	if len(a.sendQueueWake) != 1 {
		t.Fatal("notifications did not coalesce")
	}
	(&App{}).notifySendQueue()
}

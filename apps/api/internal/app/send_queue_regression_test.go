package app

import (
	"bufio"
	"context"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func queueRegressionFixture(t *testing.T, a *App) (string, string, string) {
	t.Helper()
	if a.cfg.SMTPHost == "" {
		a.cfg.SMTPHost, a.cfg.SMTPPort = "127.0.0.1", "9"
	}
	now := a.now().UTC().Format(time.RFC3339Nano)
	uid, mid, domain := newID("usr"), newID("mb"), mustDefaultDomainID(t, a)
	if _, err := a.db.Exec(`INSERT INTO users(id,email,display_name,role,password_hash,disabled,created_at,updated_at) VALUES(?,?,?,'user','synthetic',0,?,?)`, uid, "review@example.test", "Synthetic", now, now); err != nil {
		t.Fatal(err)
	}
	if _, err := a.db.Exec(`INSERT INTO mailboxes(id,user_id,domain_id,local_part,address,display_name,password_hash,quota_mb,status,created_at,updated_at) VALUES(?,?,?,'review','review@lanqin.local','Synthetic','synthetic',1024,'active',?,?)`, mid, uid, domain, now, now); err != nil {
		t.Fatal(err)
	}
	qid, err := a.enqueueSend(context.Background(), sendQueueInput{UserID: uid, MailboxID: mid, Source: sendSourceWebmail, MailFrom: "review@lanqin.local", HeaderFrom: "review@lanqin.local", Recipients: []string{"receiver@example.invalid"}, MIMEBytes: []byte("From: review@lanqin.local\r\nTo: receiver@example.invalid\r\nSubject: synthetic\r\n\r\nSynthetic review"), Now: a.now().UTC()})
	if err != nil || qid == "" {
		t.Fatal(err)
	}
	return uid, domain, qid
}

func TestSendQueueAcceptedDATAIgnoresQUITDisconnect(t *testing.T) {
	a := newTestApp(t)
	stopTestWorkers(a)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	accepted := make(chan struct{}, 4)
	go func() {
		for {
			conn, e := listener.Accept()
			if e != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_ = c.SetDeadline(time.Now().Add(5 * time.Second))
				reader := bufio.NewReader(c)
				_, _ = io.WriteString(c, "220 synthetic SMTP\r\n")
				for {
					line, e := reader.ReadString('\n')
					if e != nil {
						return
					}
					cmd := strings.ToUpper(strings.TrimSpace(line))
					switch {
					case strings.HasPrefix(cmd, "EHLO"), strings.HasPrefix(cmd, "HELO"):
						_, _ = io.WriteString(c, "250 synthetic\r\n")
					case strings.HasPrefix(cmd, "MAIL"), strings.HasPrefix(cmd, "RCPT"):
						_, _ = io.WriteString(c, "250 OK\r\n")
					case cmd == "DATA":
						_, _ = io.WriteString(c, "354 send data\r\n")
						for {
							line, e = reader.ReadString('\n')
							if e != nil {
								return
							}
							if line == ".\r\n" {
								break
							}
						}
						accepted <- struct{}{}
						_, _ = io.WriteString(c, "250 message accepted\r\n")
					case cmd == "QUIT":
						return
					default:
						_, _ = io.WriteString(c, "250 OK\r\n")
					}
				}
			}(conn)
		}
	}()
	a.cfg.SMTPHost, a.cfg.SMTPPort, _ = net.SplitHostPort(listener.Addr().String())
	_, _, qid := queueRegressionFixture(t, a)
	a.processSendQueueItem(context.Background(), qid)
	var status string
	if err := a.db.QueryRow(`SELECT status FROM send_queue WHERE id=?`, qid).Scan(&status); err != nil || status != sendQueueStatusDelivered {
		t.Fatalf("accepted DATA status=%q err=%v", status, err)
	}
	select {
	case <-accepted:
	case <-time.After(time.Second):
		t.Fatal("SMTP did not accept DATA")
	}
	a.processSendQueueItem(context.Background(), qid)
	select {
	case <-accepted:
		t.Fatal("acknowledged message submitted twice")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestSendQueueRechecksAuthorizationBeforeSMTP(t *testing.T) {
	for _, kind := range []string{"disabled_user", "disabled_domain", "removed_send_permission", "revoked_sender"} {
		t.Run(kind, func(t *testing.T) {
			a := newTestApp(t)
			stopTestWorkers(a)
			host, port, received := startCapturingSMTP(t, 2)
			a.cfg.SMTPHost = host
			a.cfg.SMTPPort = port
			a.cfg.SMTPRequireTLS = false
			uid, domain, qid := queueRegressionFixture(t, a)
			var err error
			switch kind {
			case "disabled_user":
				_, err = a.db.Exec(`UPDATE users SET disabled=1 WHERE id=?`, uid)
			case "disabled_domain":
				_, err = a.db.Exec(`UPDATE domains SET status='disabled' WHERE id=?`, domain)
			case "removed_send_permission":
				_, err = a.db.Exec(`UPDATE permission_groups SET permissions_json=? WHERE id=?`, encodePermissions(withoutPermissions(regularUserDefaultPermissions(), PermissionMailSend)), PermissionGroupRegular)
			case "revoked_sender":
				_, err = a.db.Exec(`UPDATE send_queue SET mail_from='removed@lanqin.local' WHERE id=?`, qid)
			}
			if err != nil {
				t.Fatal(err)
			}
			a.processSendQueueItem(context.Background(), qid)
			var status string
			var attempts, max int
			if err := a.db.QueryRow(`SELECT status,attempt_count,max_attempts FROM send_queue WHERE id=?`, qid).Scan(&status, &attempts, &max); err != nil {
				t.Fatal(err)
			}
			if status != sendQueueStatusFailed || attempts != 1 || max <= attempts {
				t.Fatalf("revoked authorization status=%s attempts=%d/%d", status, attempts, max)
			}
			a.processSendQueueItem(context.Background(), qid)
			var after int
			if err := a.db.QueryRow(`SELECT attempt_count FROM send_queue WHERE id=?`, qid).Scan(&after); err != nil || after != attempts {
				t.Fatalf("permanent policy failure retried: attempts=%d err=%v", after, err)
			}
			select {
			case <-received:
				t.Fatal("revoked sender handed to SMTP")
			default:
			}
		})
	}
}

func TestSendQueueFinalAttemptLeaseRecovery(t *testing.T) {
	for _, marker := range []bool{false, true} {
		name := "unconfirmed"
		if marker {
			name = "acknowledged"
		}
		t.Run(name, func(t *testing.T) {
			a := newTestApp(t)
			stopTestWorkers(a)
			_, _, qid := queueRegressionFixture(t, a)
			past := a.now().UTC().Add(-time.Hour).Format(time.RFC3339Nano)
			if _, err := a.db.Exec(`UPDATE send_queue SET status='sending',attempt_count=max_attempts,lease_until=?,updated_at=?,mime_base64='invalid' WHERE id=?`, past, past, qid); err != nil {
				t.Fatal(err)
			}
			if marker {
				if err := a.writeSendQueueDeliveredMarker(qid); err != nil {
					t.Fatal(err)
				}
			}
			if err := a.recoverStaleSendQueueItems(context.Background()); err != nil {
				t.Fatal(err)
			}
			var status string
			var lease *string
			if err := a.db.QueryRow(`SELECT status,lease_until FROM send_queue WHERE id=?`, qid).Scan(&status, &lease); err != nil {
				t.Fatal(err)
			}
			want := sendQueueStatusFailed
			if marker {
				want = sendQueueStatusDelivered
			}
			if status != want || lease != nil {
				t.Fatalf("expired final lease status=%s lease=%v want=%s", status, lease, want)
			}
		})
	}
}

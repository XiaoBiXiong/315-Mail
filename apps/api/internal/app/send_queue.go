package app

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	sendQueueStatusQueued    = "queued"
	sendQueueStatusSending   = "sending"
	sendQueueStatusDelivered = "delivered"
	sendQueueStatusFailed    = "failed"
	sendQueueStatusCanceled  = "canceled"

	sendAuditAccepted  = "accepted"
	sendAuditQueued    = "queued"
	sendAuditDelivered = "delivered"
	sendAuditFailed    = "failed"
	sendAuditRetry     = "retry"
	sendAuditCanceled  = "canceled"

	sendSourceWebmail             = "webmail"
	sendSourceSubmission          = "submission"
	sendSourceOpenAPI             = "open_api"
	sendSourceRuleForward         = "rule_forward"
	sendSourceForwardVerification = "forward_verification"

	sendQueueStaleAfter  = 15 * time.Minute
	sendQueueConcurrency = 4

	sendQueueDeliveredMarkerDir = "send_queue_delivered"
)

type sendQueueInput struct {
	UserID        string
	MailboxID     string
	SentMessageID string
	MessageID     string
	Source        string
	MailFrom      string
	HeaderFrom    string
	Recipients    []string
	MIMEBytes     []byte
	NotBefore     time.Time
	Now           time.Time
}

type sendQueueItem struct {
	ID            string
	UserID        string
	MailboxID     string
	SentMessageID string
	MessageID     string
	Source        string
	MailFrom      string
	HeaderFrom    string
	Recipients    []string
	MIMEBytes     []byte
	AttemptCount  int
	MaxAttempts   int
	LeaseToken    string
}

func (a *App) enqueueSend(ctx context.Context, in sendQueueInput) (string, error) {
	if strings.TrimSpace(a.cfg.SMTPHost) == "" {
		return "", nil
	}
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `UPDATE mailboxes SET updated_at=updated_at WHERE id=?`, in.MailboxID); err != nil {
		return "", err
	}
	var available int
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM mailboxes WHERE id=? AND user_id=? AND status='active'`, in.MailboxID, in.UserID).Scan(&available); err != nil {
		return "", err
	}
	if available != 1 {
		return "", errSenderNotAuthorized
	}
	now := in.Now.UTC()
	if now.IsZero() {
		now = a.now().UTC()
	}
	notBefore := now
	if in.NotBefore.After(now) {
		notBefore = in.NotBefore.UTC()
	}
	id := newID("snd")
	messageID := strings.TrimSpace(in.MessageID)
	mimeBase64 := base64.StdEncoding.EncodeToString(in.MIMEBytes)
	recipientsJSON := jsonEncode(dedupeEmails(in.Recipients))
	query := insertIgnoreSQL(a.cfg.DBDriver, `INSERT INTO send_queue(id,user_id,mailbox_id,sent_message_id,message_id,source,mail_from,header_from,recipients_json,mime_base64,status,next_attempt_at,created_at,updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, `(mailbox_id,source,message_id) WHERE message_id<>''`)
	_, err = tx.ExecContext(ctx, query,
		id, in.UserID, in.MailboxID, in.SentMessageID, messageID, in.Source, normalizeEmail(in.MailFrom), normalizeEmail(in.HeaderFrom), recipientsJSON, mimeBase64, sendQueueStatusQueued, notBefore.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano))
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(messageID) != "" {
		var existingID, status string
		var attemptCount, maxAttempts int
		if err := tx.QueryRowContext(ctx, `SELECT id,status,attempt_count,max_attempts FROM send_queue WHERE mailbox_id=? AND source=? AND message_id=?`, in.MailboxID, in.Source, messageID).Scan(&existingID, &status, &attemptCount, &maxAttempts); err != nil {
			return "", err
		}
		if existingID != id {
			if status == sendQueueStatusDelivered || status == sendQueueStatusCanceled || (status == sendQueueStatusFailed && attemptCount >= maxAttempts) {
				_, err := tx.ExecContext(ctx, `UPDATE send_queue SET user_id=?,sent_message_id=?,mail_from=?,header_from=?,recipients_json=?,mime_base64=?,status=?,attempt_count=0,next_attempt_at=?,last_error='',updated_at=?,delivered_at=NULL,lease_owner='',lease_token='',lease_until=NULL WHERE id=? AND status=?`,
					in.UserID, in.SentMessageID, normalizeEmail(in.MailFrom), normalizeEmail(in.HeaderFrom), recipientsJSON, mimeBase64, sendQueueStatusQueued, notBefore.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano), existingID, status)
				if err != nil {
					return "", err
				}
				if err := tx.Commit(); err != nil {
					return "", err
				}
				a.deleteSendQueueDeliveredMarker(existingID)
				a.recordSendAudit(ctx, sendAuditQueued, sendQueueStatusQueued, sendAuditInput{
					QueueID:       existingID,
					UserID:        in.UserID,
					MailboxID:     in.MailboxID,
					SentMessageID: in.SentMessageID,
					Source:        in.Source,
					MailFrom:      in.MailFrom,
					HeaderFrom:    in.HeaderFrom,
					Recipients:    in.Recipients,
				})
			} else if err := tx.Commit(); err != nil {
				return "", err
			}
			a.notifySendQueue()
			return existingID, nil
		}
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	a.recordSendAudit(ctx, sendAuditQueued, sendQueueStatusQueued, sendAuditInput{
		QueueID:       id,
		UserID:        in.UserID,
		MailboxID:     in.MailboxID,
		SentMessageID: in.SentMessageID,
		Source:        in.Source,
		MailFrom:      in.MailFrom,
		HeaderFrom:    in.HeaderFrom,
		Recipients:    in.Recipients,
	})
	a.notifySendQueue()
	return id, nil
}

func (a *App) notifySendQueue() {
	select {
	case a.sendQueueWake <- struct{}{}:
	default:
	}
}

func (a *App) sendQueueWorker(ctx context.Context) {
	a.log.Info("send queue worker started")

	for {
		select {
		case <-ctx.Done():
			a.log.Info("send queue worker stopped")
			return
		default:
		}
		if err := a.processDueSendQueue(ctx); err != nil {
			a.log.Warn("send queue worker failed", "error", err)
		}
		timer := time.NewTimer(a.nextSendQueueDelay(ctx))
		select {
		case <-ctx.Done():
			timer.Stop()
			a.log.Info("send queue worker stopped")
			return
		case <-timer.C:
		case <-a.sendQueueWake:
			timer.Stop()
		}
	}
}

func (a *App) nextSendQueueDelay(ctx context.Context) time.Duration {
	const fallback = 10 * time.Second
	if strings.TrimSpace(a.cfg.SMTPHost) == "" {
		return fallback
	}
	var next string
	err := a.db.QueryRowContext(ctx, `SELECT next_attempt_at FROM send_queue WHERE status=? OR (status=? AND attempt_count<max_attempts AND last_error<>?) ORDER BY next_attempt_at LIMIT 1`, sendQueueStatusQueued, sendQueueStatusFailed, errSenderNotAuthorized.Error()).Scan(&next)
	if err != nil {
		return fallback
	}
	at, err := time.Parse(time.RFC3339Nano, next)
	if err != nil {
		return fallback
	}
	delay := at.Sub(a.now().UTC())
	if delay < time.Millisecond {
		return time.Millisecond
	}
	if delay > fallback {
		return fallback
	}
	return delay
}

func (a *App) processDueSendQueue(ctx context.Context) error {
	if strings.TrimSpace(a.cfg.SMTPHost) == "" {
		return nil
	}
	if err := a.recoverStaleSendQueueItems(ctx); err != nil {
		return err
	}
	rows, err := a.db.QueryContext(ctx, `SELECT id FROM send_queue WHERE (status=? OR (status=? AND attempt_count<max_attempts AND last_error<>?)) AND next_attempt_at<=? ORDER BY next_attempt_at, created_at LIMIT 20`, sendQueueStatusQueued, sendQueueStatusFailed, errSenderNotAuthorized.Error(), a.now().UTC().Format(time.RFC3339Nano))
	if err != nil {
		return err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	sem := make(chan struct{}, sendQueueConcurrency)
	done := make(chan struct{}, len(ids))
	for _, id := range ids {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case sem <- struct{}{}:
		}
		go func(id string) {
			defer func() {
				<-sem
				done <- struct{}{}
			}()
			a.processSendQueueItem(ctx, id)
		}(id)
	}
	for range ids {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-done:
		}
	}
	return nil
}

func (a *App) recoverStaleSendQueueItems(ctx context.Context) error {
	cutoff := a.now().UTC().Add(-sendQueueStaleAfter).Format(time.RFC3339Nano)
	nowText := a.now().UTC().Format(time.RFC3339Nano)
	rows, err := a.db.QueryContext(ctx, `SELECT id,user_id,mailbox_id,sent_message_id,message_id,source,mail_from,header_from,recipients_json,mime_base64,attempt_count,max_attempts,lease_token FROM send_queue WHERE status=? AND (lease_until<=? OR (lease_until IS NULL AND updated_at<=?)) ORDER BY updated_at,id LIMIT 20`, sendQueueStatusSending, nowText, cutoff)
	if err != nil {
		return err
	}
	defer rows.Close()
	var items []sendQueueItem
	for rows.Next() {
		var item sendQueueItem
		var recipientsJSON, mimeBase64 string
		if err := rows.Scan(&item.ID, &item.UserID, &item.MailboxID, &item.SentMessageID, &item.MessageID, &item.Source, &item.MailFrom, &item.HeaderFrom, &recipientsJSON, &mimeBase64, &item.AttemptCount, &item.MaxAttempts, &item.LeaseToken); err != nil {
			return err
		}
		item.Recipients = jsonDecodeSlice(recipientsJSON)
		delivered, err := a.hasSendQueueDeliveredMarker(item.ID)
		if err != nil {
			return err
		}
		if delivered || item.AttemptCount >= item.MaxAttempts {
			items = append(items, item)
			continue
		}
		mimeBytes, err := base64.StdEncoding.DecodeString(mimeBase64)
		if err != nil {
			return err
		}
		item.MIMEBytes = mimeBytes
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	now := a.now().UTC().Format(time.RFC3339Nano)
	for _, item := range items {
		delivered, err := a.hasSendQueueDeliveredMarker(item.ID)
		if err != nil {
			return err
		}
		if delivered {
			if err := a.markSendQueueDelivered(ctx, item); err != nil {
				return err
			}
			continue
		}
		if item.AttemptCount >= item.MaxAttempts {
			a.markSendQueueFailed(ctx, item, errors.New("send attempt interrupted"))
			continue
		}
		res, err := a.db.ExecContext(ctx, `UPDATE send_queue SET status=?,next_attempt_at=?,last_error=?,updated_at=?,lease_owner='',lease_token='',lease_until=NULL WHERE id=? AND status=? AND lease_token=?`, sendQueueStatusQueued, now, "send attempt interrupted", now, item.ID, sendQueueStatusSending, item.LeaseToken)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			a.recordSendAudit(ctx, sendAuditRetry, sendQueueStatusQueued, sendAuditInputFromQueue(item, "send attempt interrupted"))
		}
	}
	return nil
}

func (a *App) processSendQueueItem(ctx context.Context, id string) {
	a.mailboxLifecycleMu.RLock()
	defer a.mailboxLifecycleMu.RUnlock()
	item, err := a.claimSendQueueItem(ctx, id)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			a.log.Warn("failed to claim send queue item", "id", id, "error", err)
		}
		return
	}
	a.publishSyncEventToUsers(map[string]struct{}{item.UserID: {}})
	mb, err := a.mailboxByID(ctx, item.MailboxID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) || errors.Is(err, errNotFound) {
			err = errSenderNotAuthorized
		}
		a.markSendQueueFailed(ctx, item, err)
		return
	}
	if mb.Status != "active" || mb.UserID != item.UserID {
		a.markSendQueueFailed(ctx, item, errSenderNotAuthorized)
		return
	}
	user, err := a.userByID(ctx, item.UserID)
	if err != nil {
		if errors.Is(err, errNotFound) {
			err = errSenderNotAuthorized
		}
		a.markSendQueueFailed(ctx, item, err)
		return
	}
	if user.Disabled || !userHasPermission(user, PermissionMailSend) {
		a.markSendQueueFailed(ctx, item, errSenderNotAuthorized)
		return
	}
	if _, _, err := a.authorizedSender(ctx, mb, item.MailFrom); err != nil {
		a.markSendQueueFailed(ctx, item, err)
		return
	}
	if err := a.sendSMTP(item.MailFrom, item.Recipients, item.MIMEBytes); err != nil {
		a.markSendQueueFailed(ctx, item, err)
		return
	}
	if err := a.writeSendQueueDeliveredMarker(item.ID); err != nil {
		a.log.Warn("failed to persist send queue delivered marker", "id", item.ID, "error", err)
	}
	if err := a.markSendQueueDelivered(ctx, item); err != nil {
		a.log.Warn("failed to mark send queue delivered", "id", item.ID, "error", err)
		return
	}
}

func (a *App) markSendQueueDelivered(ctx context.Context, item sendQueueItem) error {
	now := a.now().UTC().Format(time.RFC3339Nano)
	res, err := a.db.ExecContext(ctx, `UPDATE send_queue SET status=?,delivered_at=?,updated_at=?,last_error='',mime_base64='',lease_owner='',lease_token='',lease_until=NULL WHERE id=? AND status=? AND lease_token=?`, sendQueueStatusDelivered, now, now, item.ID, sendQueueStatusSending, item.LeaseToken)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	a.deleteSendQueueDeliveredMarker(item.ID)
	a.recordSendAudit(ctx, sendAuditDelivered, sendQueueStatusDelivered, sendAuditInputFromQueue(item, ""))
	a.publishSyncEventToUsers(map[string]struct{}{item.UserID: {}})
	return nil
}

func (a *App) claimSendQueueItem(ctx context.Context, id string) (sendQueueItem, error) {
	nowTime := a.now().UTC()
	now := nowTime.Format(time.RFC3339Nano)
	leaseToken := newID("lease")
	leaseUntil := nowTime.Add(sendQueueLeaseDuration).Format(time.RFC3339Nano)
	res, err := a.db.ExecContext(ctx, `UPDATE send_queue SET status=?,attempt_count=attempt_count+1,updated_at=?,lease_owner=?,lease_token=?,lease_until=? WHERE id=? AND (status=? OR (status=? AND attempt_count<max_attempts AND last_error<>?)) AND next_attempt_at<=? AND (lease_until IS NULL OR lease_until<=?)`, sendQueueStatusSending, now, a.workerID, leaseToken, leaseUntil, id, sendQueueStatusQueued, sendQueueStatusFailed, errSenderNotAuthorized.Error(), now, now)
	if err != nil {
		return sendQueueItem{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return sendQueueItem{}, sql.ErrNoRows
	}
	var item sendQueueItem
	var recipientsJSON, mimeBase64 string
	row := a.db.QueryRowContext(ctx, `SELECT id,user_id,mailbox_id,sent_message_id,message_id,source,mail_from,header_from,recipients_json,mime_base64,attempt_count,max_attempts,lease_token FROM send_queue WHERE id=? AND lease_token=?`, id, leaseToken)
	if err := row.Scan(&item.ID, &item.UserID, &item.MailboxID, &item.SentMessageID, &item.MessageID, &item.Source, &item.MailFrom, &item.HeaderFrom, &recipientsJSON, &mimeBase64, &item.AttemptCount, &item.MaxAttempts, &item.LeaseToken); err != nil {
		return sendQueueItem{}, err
	}
	item.Recipients = jsonDecodeSlice(recipientsJSON)
	mimeBytes, err := base64.StdEncoding.DecodeString(mimeBase64)
	if err != nil {
		return sendQueueItem{}, err
	}
	item.MIMEBytes = mimeBytes
	return item, nil
}

func (a *App) markSendQueueFailed(ctx context.Context, item sendQueueItem, sendErr error) {
	now := a.now().UTC()
	status := sendQueueStatusFailed
	permanent := errors.Is(sendErr, errSenderNotAuthorized)
	nextAttempt := now.Add(sendRetryDelay(item.AttemptCount))
	if item.AttemptCount >= item.MaxAttempts {
		nextAttempt = now.Add(365 * 24 * time.Hour)
	}
	if permanent {
		nextAttempt = now
	}
	res, err := a.db.ExecContext(ctx, `UPDATE send_queue SET status=?,attempt_count=?,next_attempt_at=?,last_error=?,updated_at=?,lease_owner='',lease_token='',lease_until=NULL WHERE id=? AND status=? AND lease_token=?`, status, item.AttemptCount, nextAttempt.Format(time.RFC3339Nano), sendErr.Error(), now.Format(time.RFC3339Nano), item.ID, sendQueueStatusSending, item.LeaseToken)
	if err != nil {
		a.log.Warn("failed to mark send queue failed", "id", item.ID, "error", err)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return
	}
	event := sendAuditRetry
	if permanent || item.AttemptCount >= item.MaxAttempts {
		event = sendAuditFailed
	}
	a.recordSendAudit(ctx, event, status, sendAuditInputFromQueue(item, sendErr.Error()))
	a.publishSyncEventToUsers(map[string]struct{}{item.UserID: {}})
}

func sendRetryDelay(attempt int) time.Duration {
	if attempt < 1 {
		attempt = 1
	}
	delays := []time.Duration{30 * time.Second, 2 * time.Minute, 10 * time.Minute, time.Hour, 6 * time.Hour}
	if attempt > len(delays) {
		return delays[len(delays)-1]
	}
	return delays[attempt-1]
}

type sendAuditInput struct {
	QueueID       string
	UserID        string
	MailboxID     string
	SentMessageID string
	Source        string
	MailFrom      string
	HeaderFrom    string
	Recipients    []string
	Error         string
}

func sendAuditInputFromQueue(item sendQueueItem, errorText string) sendAuditInput {
	return sendAuditInput{
		QueueID:       item.ID,
		UserID:        item.UserID,
		MailboxID:     item.MailboxID,
		SentMessageID: item.SentMessageID,
		Source:        item.Source,
		MailFrom:      item.MailFrom,
		HeaderFrom:    item.HeaderFrom,
		Recipients:    item.Recipients,
		Error:         errorText,
	}
}

func (a *App) recordSendAudit(ctx context.Context, event, status string, in sendAuditInput) {
	source := strings.TrimSpace(in.Source)
	if source == "" {
		source = "unknown"
	}
	id := newID("audit")
	createdAt := a.now().UTC()
	item := SendAuditEvent{ID: id, QueueID: in.QueueID, MailboxID: in.MailboxID, SentMessageID: in.SentMessageID, Source: source, Event: event, Status: status, MailFrom: normalizeEmail(in.MailFrom), HeaderFrom: normalizeEmail(in.HeaderFrom), Recipients: dedupeEmails(in.Recipients), Error: in.Error, CreatedAt: createdAt}
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		a.log.Warn("failed to start send audit transaction", "event", event, "error", err)
		return
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `INSERT INTO send_audit_events(id,queue_id,user_id,mailbox_id,sent_message_id,source,event,status,mail_from,header_from,recipients_json,error,created_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, in.QueueID, in.UserID, in.MailboxID, in.SentMessageID, source, event, status, item.MailFrom, item.HeaderFrom, jsonEncode(item.Recipients), in.Error, createdAt.Format(time.RFC3339Nano)); err != nil {
		a.log.Warn("failed to record send audit", "event", event, "error", err)
		return
	}
	if err := a.enqueueStatusWebhook(ctx, tx, "audit:"+id, "send."+event, in.MailboxID, item); err != nil {
		a.log.Warn("failed to enqueue send status webhook", "event", event, "error", err)
		return
	}
	if err := tx.Commit(); err != nil {
		a.log.Warn("failed to commit send audit", "event", event, "error", err)
	}
}

func (a *App) sendQueueDeliveredMarkerPath(id string) string {
	safeID := filepath.Base(strings.TrimSpace(id))
	if safeID == "" || safeID == "." {
		safeID = "unknown"
	}
	return filepath.Join(a.cfg.DataDir, sendQueueDeliveredMarkerDir, safeID+".marker")
}

func (a *App) writeSendQueueDeliveredMarker(id string) error {
	path := a.sendQueueDeliveredMarkerPath(id)
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp := filepath.Join(dir, filepath.Base(path)+"."+newID("tmp"))
	if err := os.WriteFile(tmp, []byte(a.now().UTC().Format(time.RFC3339Nano)), 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func (a *App) hasSendQueueDeliveredMarker(id string) (bool, error) {
	_, err := os.Stat(a.sendQueueDeliveredMarkerPath(id))
	if err == nil {
		return true, nil
	}
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	return false, err
}

func (a *App) deleteSendQueueDeliveredMarker(id string) {
	err := os.Remove(a.sendQueueDeliveredMarkerPath(id))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		a.log.Warn("failed to remove send queue delivered marker", "id", id, "error", err)
	}
}

func (a *App) authorizedSender(ctx context.Context, mb *Mailbox, from string) (string, string, error) {
	if mb == nil {
		return "", "", errSenderNotAuthorized
	}
	var available int
	if err := a.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM mailboxes m JOIN domains d ON d.id=m.domain_id JOIN users u ON u.id=m.user_id WHERE m.id=? AND m.user_id=? AND m.status='active' AND d.status='active' AND u.disabled=0`, mb.ID, mb.UserID).Scan(&available); err != nil {
		return "", "", err
	}
	if available != 1 {
		return "", "", errSenderNotAuthorized
	}
	from = normalizeEmail(from)
	if from == "" {
		from = normalizeEmail(mb.Address)
	}
	if from == normalizeEmail(mb.Address) {
		return normalizeEmail(mb.Address), mb.DisplayName, nil
	}
	var displayName string
	var enabled int
	err := a.db.QueryRowContext(ctx, `SELECT display_name,enabled FROM send_as_grants WHERE mailbox_id=? AND address=?`, mb.ID, from).Scan(&displayName, &enabled)
	if err == nil {
		if enabled == 0 {
			return "", "", errSenderNotAuthorized
		}
		return from, strings.TrimSpace(displayName), nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", "", err
	}
	var aliasDestination string
	err = a.db.QueryRowContext(ctx, `SELECT destination FROM aliases WHERE source=? AND enabled=1`, from).Scan(&aliasDestination)
	if err == nil {
		for _, destination := range strings.Split(aliasDestination, ",") {
			if normalizeEmail(destination) == normalizeEmail(mb.Address) {
				return from, mb.DisplayName, nil
			}
		}
	}
	return "", "", errSenderNotAuthorized
}

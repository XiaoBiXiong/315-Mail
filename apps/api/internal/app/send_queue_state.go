package app

import (
	"net/http"
	"strings"
)

func (a *App) handleSendQueueState(w http.ResponseWriter, r *http.Request) {
	where := "mb.user_id=? AND mb.status='active'"
	args := []any{currentUser(r).ID}
	if mailbox := strings.TrimSpace(r.URL.Query().Get("mailboxId")); mailbox != "" {
		where += " AND sq.mailbox_id=?"
		args = append(args, mailbox)
	}
	rows, err := a.db.QueryContext(r.Context(), `SELECT sq.status,COUNT(*) FROM send_queue sq JOIN mailboxes mb ON mb.id=sq.mailbox_id WHERE `+where+` GROUP BY sq.status`, args...)
	if err != nil {
		respondError(w, http.StatusInternalServerError, "failed to load send state")
		return
	}
	counts := map[string]int{}
	for rows.Next() {
		var status string
		var n int
		if err = rows.Scan(&status, &n); err != nil {
			break
		}
		counts[status] = n
	}
	if err == nil {
		err = rows.Err()
	}
	rows.Close()
	if err != nil {
		respondError(w, http.StatusInternalServerError, "failed to read send state")
		return
	}
	rows, err = a.db.QueryContext(r.Context(), `SELECT sq.id,sq.mailbox_id,sq.sent_message_id,sq.message_id,COALESCE(m.subject,''),sq.source,sq.mail_from,sq.header_from,sq.recipients_json,sq.status,sq.attempt_count,sq.max_attempts,sq.next_attempt_at,sq.last_error,sq.created_at,sq.updated_at,sq.delivered_at FROM send_queue sq JOIN mailboxes mb ON mb.id=sq.mailbox_id LEFT JOIN messages m ON m.id=sq.sent_message_id WHERE `+where+` AND sq.status='queued' AND sq.source='webmail' AND sq.attempt_count=0 ORDER BY sq.created_at DESC LIMIT 100`, args...)
	if err != nil {
		respondError(w, http.StatusInternalServerError, "failed to load pending sends")
		return
	}
	defer rows.Close()
	items := []SendQueueEntry{}
	for rows.Next() {
		item, e := scanSendQueueEntry(rows)
		if e != nil {
			respondError(w, http.StatusInternalServerError, "failed to read pending send")
			return
		}
		items = append(items, item)
	}
	if err = rows.Err(); err != nil {
		respondError(w, http.StatusInternalServerError, "failed to read pending sends")
		return
	}
	respondJSON(w, http.StatusOK, map[string]any{"queued": counts[sendQueueStatusQueued], "sending": counts[sendQueueStatusSending], "failed": counts[sendQueueStatusFailed], "items": items, "serverTime": a.now().UTC()})
}

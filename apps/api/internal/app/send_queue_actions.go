package app

import (
	"github.com/go-chi/chi/v5"
	"net/http"
	"strings"
	"time"
)

func (a *App) handleSendQueueNow(w http.ResponseWriter, r *http.Request) {
	user := currentUser(r)
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	item, err := a.loadSendQueueEntryForUser(r.Context(), id, user.ID)
	if err != nil {
		respondError(w, http.StatusNotFound, "send queue item not found")
		return
	}
	now := a.now().UTC().Format(time.RFC3339Nano)
	result, err := a.db.ExecContext(r.Context(), `UPDATE send_queue SET next_attempt_at=?,updated_at=? WHERE id=? AND status=? AND attempt_count=0 AND EXISTS (SELECT 1 FROM mailboxes mb WHERE mb.id=send_queue.mailbox_id AND mb.user_id=? AND mb.status='active')`, now, now, id, sendQueueStatusQueued, user.ID)
	if err != nil {
		respondError(w, http.StatusInternalServerError, "failed to release queued message")
		return
	}
	if n, _ := result.RowsAffected(); n == 0 {
		respondError(w, http.StatusConflict, "message has already been released or canceled")
		return
	}
	a.recordSendAudit(r.Context(), "send_now", sendQueueStatusQueued, sendAuditInputFromEntry(item, user.ID, ""))
	a.processSendQueueItem(r.Context(), id)
	a.notifySendQueue()
	updated, err := a.loadSendQueueEntryForUser(r.Context(), id, user.ID)
	if err != nil {
		respondError(w, http.StatusInternalServerError, "failed to load send result")
		return
	}
	if updated.Status == sendQueueStatusFailed {
		respondError(w, http.StatusBadGateway, "message could not be handed to the local mail server")
		return
	}
	respondJSON(w, http.StatusOK, map[string]any{"ok": true, "status": updated.Status})
}

func (a *App) handleUndoSendQueue(w http.ResponseWriter, r *http.Request) {
	user := currentUser(r)
	id := strings.TrimSpace(chi.URLParam(r, "id"))
	item, err := a.loadSendQueueEntryForUser(r.Context(), id, user.ID)
	if err != nil {
		respondError(w, http.StatusNotFound, "send queue item not found")
		return
	}
	if item.Source != sendSourceWebmail || item.SentMessageID == "" {
		respondError(w, http.StatusConflict, "message cannot be restored as a draft")
		return
	}
	if item.Status != sendQueueStatusCanceled {
		now := a.now().UTC().Format(time.RFC3339Nano)
		result, err := a.db.ExecContext(r.Context(), `UPDATE send_queue SET status=?,updated_at=?,last_error='' WHERE id=? AND status=? AND attempt_count=0 AND EXISTS (SELECT 1 FROM mailboxes mb WHERE mb.id=send_queue.mailbox_id AND mb.user_id=? AND mb.status='active')`, sendQueueStatusCanceled, now, id, sendQueueStatusQueued, user.ID)
		if err != nil {
			respondError(w, http.StatusInternalServerError, "failed to cancel queued message")
			return
		}
		if n, _ := result.RowsAffected(); n == 0 {
			respondError(w, http.StatusConflict, "message has already started sending")
			return
		}
		a.recordSendAudit(r.Context(), sendAuditCanceled, sendQueueStatusCanceled, sendAuditInputFromEntry(item, user.ID, ""))
	}
	folder, err := a.ensureFolder(r.Context(), item.MailboxID, "Drafts")
	if err == nil {
		err = a.moveMessageMaildir(r.Context(), item.SentMessageID, folder)
	}
	if err != nil {
		a.log.Warn("send canceled but draft restore failed", "queue_id", id, "error", err)
		respondJSON(w, http.StatusOK, map[string]any{"ok": true, "draftRestored": false})
		return
	}
	msg, err := a.messageByID(r.Context(), item.SentMessageID, true)
	respondJSON(w, http.StatusOK, map[string]any{"ok": true, "draftRestored": err == nil, "message": msg})
}

package app

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"golang.org/x/crypto/bcrypt"
)

type mailboxPushRequest struct {
	ID, MailboxID, MailboxAddress, FromUserID, FromEmail, ToUserID, ToEmail, Status string
	ExpiresAt, CreatedAt                                                            time.Time
	Version                                                                         int
	KeepMessages                                                                    bool      `json:"keepMessages"`
	CooldownUntil                                                                   time.Time `json:"cooldownUntil"`
	AcceptedAt                                                                      time.Time `json:"acceptedAt"`
	CooldownMinutes                                                                 int       `json:"cooldownMinutes"`
	Note                                                                            string    `json:"note"`
}

func (a *App) handleCreateMailboxPush(w http.ResponseWriter, r *http.Request) {
	a.createMailboxTransfer(w, r, false)
}
func (a *App) handleCreateConfiguredTransfer(w http.ResponseWriter, r *http.Request) {
	a.createMailboxTransfer(w, r, true)
}
func (a *App) createMailboxTransfer(w http.ResponseWriter, r *http.Request, configured bool) {
	a.mailboxLifecycleMu.Lock()
	defer a.mailboxLifecycleMu.Unlock()
	a.collectionMu.Lock()
	defer a.collectionMu.Unlock()
	a.maildirSyncMu.Lock()
	defer a.maildirSyncMu.Unlock()
	var in struct {
		MailboxID, ToUserID string
		KeepMessages        *bool
		CooldownMinutes     int
		Note                string
	}
	if err := decodeJSON(r, &in); err != nil {
		badRequest(w, err)
		return
	}
	if strings.TrimSpace(in.MailboxID) == "" || chi.URLParam(r, "id") != strings.TrimSpace(in.MailboxID) {
		badRequest(w, errors.New("邮箱参数不匹配"))
		return
	}
	keep := true
	if configured {
		if in.KeepMessages == nil || in.CooldownMinutes < 1 || in.CooldownMinutes > 1440 || utf8.RuneCountInString(in.Note) > 500 {
			badRequest(w, errors.New("转让选项无效"))
			return
		}
		keep = *in.KeepMessages
	} else {
		in.CooldownMinutes = 1
		in.Note = ""
	}
	mb, err := a.mailboxForCurrentUserWithID(r, strings.TrimSpace(in.MailboxID))
	if err != nil {
		respondError(w, http.StatusNotFound, "mailbox not found")
		return
	}
	u := currentUser(r)
	target, err := a.userByID(r.Context(), strings.TrimSpace(in.ToUserID))
	if err != nil || target.Disabled || target.ID == u.ID || !userHasPermission(target, PermissionMailAccess) {
		badRequest(w, errors.New("目标用户不可用"))
		return
	}
	now := a.now().UTC()
	_, err = a.db.ExecContext(r.Context(), `UPDATE mailbox_push_requests SET status='expired',updated_at=?,resolved_at=? WHERE mailbox_id=? AND status='pending' AND accepted_at='' AND expires_at<?`, now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano), mb.ID, now.Format(time.RFC3339Nano))
	if err != nil {
		respondError(w, 500, "failed to expire transfer request")
		return
	}
	var pending int
	if err := a.db.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM mailbox_push_requests WHERE mailbox_id=? AND status='pending'`, mb.ID).Scan(&pending); err != nil {
		respondError(w, http.StatusInternalServerError, "failed to check pending request")
		return
	}
	if pending > 0 {
		respondError(w, http.StatusConflict, "该邮箱已有待处理转移请求")
		return
	}
	exp := now.Add(24 * time.Hour)
	id := newID("push")
	stamp := now.Format(time.RFC3339Nano)
	_, err = a.db.ExecContext(r.Context(), `INSERT INTO mailbox_push_requests(id,mailbox_id,from_user_id,to_user_id,status,expires_at,version,created_at,updated_at,keep_messages,cooldown_until,transfer_note,cooldown_minutes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, mb.ID, u.ID, target.ID, "pending", exp.Format(time.RFC3339Nano), 1, stamp, stamp, boolInt(keep), "", strings.TrimSpace(in.Note), in.CooldownMinutes)
	if err != nil {
		respondError(w, http.StatusConflict, "该邮箱已有待处理转移请求")
		return
	}
	a.addNotification(r.Context(), a.db, target.ID, "mailbox_push_requested", "收到邮箱转移请求", u.Username+" 请求将 "+mb.Address+" 转移给你", map[string]any{"requestId": id, "mailboxId": mb.ID}, "push:"+id)
	respondJSON(w, http.StatusCreated, map[string]any{"id": id, "status": "pending", "expiresAt": exp, "keepMessages": keep, "cooldownMinutes": in.CooldownMinutes, "note": strings.TrimSpace(in.Note)})
}

func (a *App) handleListMailboxPush(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.QueryContext(r.Context(), `SELECT p.id,p.mailbox_id,m.address,p.from_user_id,COALESCE((SELECT username FROM account_identities WHERE user_id=fu.id),fu.email),p.to_user_id,COALESCE((SELECT username FROM account_identities WHERE user_id=tu.id),tu.email),p.status,p.expires_at,p.created_at,p.version,p.keep_messages,p.cooldown_until,COALESCE(p.transfer_note,''),p.accepted_at,p.cooldown_minutes,COALESCE(p.resolved_by,'') FROM mailbox_push_requests p JOIN mailboxes m ON m.id=p.mailbox_id JOIN users fu ON fu.id=p.from_user_id JOIN users tu ON tu.id=p.to_user_id WHERE p.from_user_id=? OR p.to_user_id=? ORDER BY p.created_at DESC`, currentUser(r).ID, currentUser(r).ID)
	if err != nil {
		respondError(w, 500, "failed to load push requests")
		return
	}
	defer rows.Close()
	items := []mailboxPushRequest{}
	for rows.Next() {
		var x mailboxPushRequest
		var ex, cr, cool, accepted, resolvedBy string
		var keep int
		if err := rows.Scan(&x.ID, &x.MailboxID, &x.MailboxAddress, &x.FromUserID, &x.FromEmail, &x.ToUserID, &x.ToEmail, &x.Status, &ex, &cr, &x.Version, &keep, &cool, &x.Note, &accepted, &x.CooldownMinutes, &resolvedBy); err != nil {
			respondError(w, 500, "failed to scan push requests")
			return
		}
		x.ExpiresAt = parseTime(ex)
		x.CreatedAt = parseTime(cr)
		x.KeepMessages = keep != 0
		x.CooldownUntil = parseTime(cool)
		x.AcceptedAt = parseTime(accepted)
		if x.Status == "cancelled" && resolvedBy == "transfer_worker" {
			x.Status = "failed"
		}
		if x.Status == "pending" && accepted != "" {
			x.Status = "cooling"
		} else if x.Status == "pending" {
			x.CooldownUntil = time.Time{}
		}
		if x.Status == "pending" && x.ExpiresAt.Before(a.now().UTC()) {
			x.Status = "expired"
		}
		items = append(items, x)
	}
	if err := rows.Err(); err != nil {
		respondError(w, 500, "failed to load push requests")
		return
	}
	rows.Close()
	for _, x := range items {
		if x.Status == "expired" {
			_, _ = a.db.ExecContext(r.Context(), `UPDATE mailbox_push_requests SET status='expired',updated_at=?,resolved_at=? WHERE id=? AND status='pending' AND accepted_at=''`, a.now().UTC().Format(time.RFC3339Nano), a.now().UTC().Format(time.RFC3339Nano), x.ID)
		}
	}
	respondJSON(w, 200, map[string]any{"items": items})
}

func (a *App) resolveMailboxPush(w http.ResponseWriter, r *http.Request, action string) {
	result, err := a.resolveMailboxTransfer(r.Context(), chi.URLParam(r, "id"), currentUser(r), action)
	if err != nil {
		respondError(w, err.code, err.message)
		return
	}
	respondJSON(w, 200, result)
}

type transferResolveError struct {
	code    int
	message string
}

func (a *App) resolveMailboxTransfer(ctx context.Context, id string, u *User, action string) (map[string]any, *transferResolveError) {
	a.mailboxLifecycleMu.Lock()
	defer a.mailboxLifecycleMu.Unlock()
	a.collectionMu.Lock()
	defer a.collectionMu.Unlock()
	if action == "accept" || action == "finalize" {
		fresh, err := a.userByID(ctx, u.ID)
		if err != nil {
			if errors.Is(err, errNotFound) {
				return nil, &transferResolveError{409, "目标用户不可用"}
			}
			return nil, &transferResolveError{500, "failed to load recipient"}
		}
		if fresh.Disabled || !userHasPermission(fresh, PermissionMailAccess) {
			return nil, &transferResolveError{409, "目标用户不可用"}
		}
		u = fresh
	}
	a.maildirSyncMu.Lock()
	defer a.maildirSyncMu.Unlock()
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, &transferResolveError{500, "failed to resolve request"}
	}
	var staged transferPurge
	committed := false
	defer func() { _ = tx.Rollback(); a.finishTransferPurge(&staged, committed) }()
	var mailboxID, fromID, toID, status, expires, cooldown, acceptedAt, createdAt string
	var minutes int
	var keep int
	var version int
	err = tx.QueryRowContext(ctx, `SELECT mailbox_id,from_user_id,to_user_id,status,expires_at,version,keep_messages,cooldown_until,accepted_at,cooldown_minutes,created_at FROM mailbox_push_requests WHERE id=?`, id).Scan(&mailboxID, &fromID, &toID, &status, &expires, &version, &keep, &cooldown, &acceptedAt, &minutes, &createdAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, &transferResolveError{404, "request not found"}
		}
		return nil, &transferResolveError{500, "failed to load transfer"}
	}
	if status != "pending" || (acceptedAt == "" && !a.now().UTC().Before(parseTime(expires))) {
		return nil, &transferResolveError{409, "request is no longer pending"}
	}
	if action == "cancelled" && u.ID != fromID || action != "cancelled" && u.ID != toID {
		return nil, &transferResolveError{403, "forbidden"}
	}
	if action == "finalize" {
		if acceptedAt == "" || a.now().UTC().Before(parseTime(cooldown)) {
			return nil, &transferResolveError{409, "冷静期尚未结束"}
		}
	} else if acceptedAt != "" {
		if action != "cancelled" || !a.now().UTC().Before(parseTime(cooldown)) {
			return nil, &transferResolveError{409, "转让已确认或撤回期限已过"}
		}
	}
	claimed, err := tx.ExecContext(ctx, `UPDATE mailbox_push_requests SET version=version+1 WHERE id=? AND status='pending' AND version=?`, id, version)
	if err != nil {
		return nil, &transferResolveError{503, "request changed; retry"}
	}
	if n, _ := claimed.RowsAffected(); n != 1 {
		return nil, &transferResolveError{409, "request is no longer pending"}
	}
	stamp := a.now().UTC().Format(time.RFC3339Nano)
	if action != "accept" && action != "finalize" {
		if _, err = tx.ExecContext(ctx, `UPDATE mailbox_push_requests SET status=?,resolved_at=?,resolved_by=?,updated_at=?,version=version+1 WHERE id=? AND status='pending'`, action, stamp, u.ID, stamp, id); err != nil {
			return nil, &transferResolveError{500, "failed to update request"}
		}
		if err = tx.Commit(); err != nil {
			return nil, &transferResolveError{500, "failed to commit"}
		}
		return map[string]any{"status": action}, nil
	}
	if _, err = tx.ExecContext(ctx, `UPDATE mailboxes SET updated_at=updated_at WHERE id=?`, mailboxID); err != nil {
		return nil, &transferResolveError{409, "mailbox ownership changed"}
	}
	var owner string
	var address string
	if err = tx.QueryRowContext(ctx, `SELECT user_id,address FROM mailboxes WHERE id=? AND status='active'`, mailboxID).Scan(&owner, &address); err != nil || owner != fromID {
		return nil, &transferResolveError{409, "mailbox ownership changed"}
	}
	var externalAccounts int
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM external_imap_accounts WHERE mailbox_id=?`, mailboxID).Scan(&externalAccounts); err != nil {
		return nil, &transferResolveError{500, "failed to check external accounts"}
	}
	if externalAccounts > 0 {
		return nil, &transferResolveError{409, "请先移除或迁移此邮箱关联的外部账号"}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE users SET email=email WHERE id=?`, toID); err != nil {
		return nil, &transferResolveError{500, "failed to check storage quota"}
	}
	var disabled int
	if err = tx.QueryRowContext(ctx, `SELECT disabled FROM users WHERE id=?`, toID).Scan(&disabled); err != nil || disabled != 0 {
		return nil, &transferResolveError{409, "目标用户不可用"}
	}
	if limit := effectiveMailboxLimit(u); limit > 0 {
		var count int
		if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM mailboxes WHERE user_id=?`, toID).Scan(&count); err != nil {
			return nil, &transferResolveError{500, "failed to check mailbox quota"}
		}
		if count >= limit {
			return nil, &transferResolveError{409, "接收方邮箱数量已达上限"}
		}
	}
	var activeSends int
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM send_queue WHERE mailbox_id=? AND status IN ('queued','sending','retry')`, mailboxID).Scan(&activeSends); err != nil {
		return nil, &transferResolveError{500, "failed to check sending queue"}
	}
	if activeSends > 0 {
		return nil, &transferResolveError{409, "请先处理此邮箱的发送队列"}
	}
	for _, query := range []string{
		`SELECT COUNT(*) FROM scheduled_sends WHERE mailbox_id=? AND status='sending'`,
		`SELECT COUNT(*) FROM local_delivery_jobs WHERE target_mailbox_id=? AND status IN ('queued','sending')`,
	} {
		if err = tx.QueryRowContext(ctx, query, mailboxID).Scan(&activeSends); err != nil {
			return nil, &transferResolveError{500, "failed to check sending queue"}
		}
		if activeSends > 0 {
			return nil, &transferResolveError{409, "请先处理此邮箱的发送队列"}
		}
	}
	var movedBytes int64
	if err = tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(size_bytes),0) FROM messages WHERE mailbox_id=?`, mailboxID).Scan(&movedBytes); err != nil {
		return nil, &transferResolveError{500, "failed to check storage quota"}
	}
	if keep == 0 {
		movedBytes = 0
	}
	if err = a.ensureUserStorageAvailable(ctx, tx, toID, movedBytes); err != nil {
		if errors.Is(err, errMailboxQuotaExceeded) {
			return nil, &transferResolveError{http.StatusInsufficientStorage, "mailbox quota exceeded"}
		}
		return nil, &transferResolveError{500, "failed to check storage quota"}
	}
	if action == "accept" {
		if minutes < 0 {
			minutes = int(parseTime(cooldown).Sub(parseTime(createdAt)).Minutes())
		}
		if minutes < 1 {
			minutes = 1
		}
		if minutes > 1440 {
			minutes = 1440
		}
		deadline := a.now().UTC().Add(time.Duration(minutes) * time.Minute)
		if _, err = tx.ExecContext(ctx, `UPDATE mailbox_push_requests SET accepted_at=?,cooldown_until=?,cooldown_minutes=?,updated_at=? WHERE id=? AND status='pending'`, stamp, deadline.Format(time.RFC3339Nano), minutes, stamp, id); err != nil {
			return nil, &transferResolveError{500, "failed to confirm transfer"}
		}
		a.addNotification(ctx, tx, fromID, "mailbox_transfer_confirmed", "接收方已接受转让", address+" 已开始冷静期，期满后自动交接", map[string]any{"requestId": id}, "")
		if err = tx.Commit(); err != nil {
			return nil, &transferResolveError{500, "failed to commit transfer"}
		}
		return map[string]any{"status": "cooling", "cooldownUntil": deadline, "acceptedAt": a.now().UTC()}, nil
	}
	if err = revokeLegacyMailboxLogin(ctx, tx, address); err != nil {
		return nil, &transferResolveError{500, "failed to revoke legacy login"}
	}
	raw := make([]byte, 18)
	if _, err = rand.Read(raw); err != nil {
		return nil, &transferResolveError{500, "failed to rotate mailbox password"}
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(hex.EncodeToString(raw)), bcrypt.DefaultCost)
	if err != nil {
		return nil, &transferResolveError{500, "failed to rotate mailbox password"}
	}
	if keep == 0 {
		if err = a.purgeTransferMessages(ctx, tx, mailboxID, &staged); err != nil {
			a.log.Error("transfer message purge failed", "mailbox_id", mailboxID, "error", err)
			return nil, &transferResolveError{500, "邮件清理未完成，请重试转让"}
		}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE scheduled_sends SET status='cancelled',updated_at=? WHERE mailbox_id=? AND status='pending'`, stamp, mailboxID); err != nil {
		return nil, &transferResolveError{500, "failed to cancel scheduled sends"}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE mailboxes SET user_id=?,password_hash=?,updated_at=? WHERE id=? AND user_id=?`, toID, string(hash), stamp, mailboxID, fromID); err != nil {
		return nil, &transferResolveError{500, "failed to transfer mailbox"}
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM mailbox_management WHERE mailbox_id=?`, mailboxID); err != nil {
		return nil, &transferResolveError{500, "failed to reset private mailbox metadata"}
	}
	if err = revokeMailboxLongLinks(ctx, tx, mailboxID, stamp); err != nil {
		return nil, &transferResolveError{500, "failed to revoke links"}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE mailbox_shares SET revoked_at=?,version=version+1,updated_at=? WHERE mailbox_id=? AND revoked_at IS NULL AND left_at IS NULL`, stamp, stamp, mailboxID); err != nil {
		return nil, &transferResolveError{500, "failed to revoke shares"}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE mailbox_push_requests SET status='accepted',resolved_at=?,resolved_by=?,updated_at=?,version=version+1 WHERE id=? AND status='pending'`, stamp, u.ID, stamp, id); err != nil {
		return nil, &transferResolveError{500, "failed to finalize request"}
	}
	a.addNotification(ctx, tx, fromID, "mailbox_push_accepted", "邮箱转移已完成", address+" 已转移给 "+u.Username, map[string]any{"mailboxId": mailboxID}, "")
	if err = tx.Commit(); err != nil {
		return nil, &transferResolveError{500, "failed to commit transfer"}
	}
	committed = true
	a.maildirDirs = nil
	return map[string]any{"status": "accepted"}, nil
}

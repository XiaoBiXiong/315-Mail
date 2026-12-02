package app

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
)

const mailboxRetentionDays = 2

type mailboxManagement struct {
	ID               string     `json:"id"`
	Address          string     `json:"address"`
	Note             string     `json:"note"`
	GroupName        string     `json:"groupName"`
	Pinned           bool       `json:"pinned"`
	SortOrder        int        `json:"sortOrder"`
	ReceivingPaused  bool       `json:"receivingPaused"`
	ReleasedAt       *time.Time `json:"releasedAt,omitempty"`
	ReleaseExpiresAt *time.Time `json:"releaseExpiresAt,omitempty"`
}

const mailboxManagementSelect = `SELECT m.id,m.address,COALESCE(mm.note,''),COALESCE(mm.group_name,''),COALESCE(mm.pinned,0),COALESCE(mm.sort_order,0),COALESCE(mm.receiving_paused,0),mm.released_at,mm.release_expires_at
	FROM mailboxes m LEFT JOIN mailbox_management mm ON mm.mailbox_id=m.id AND mm.owner_user_id=m.user_id `

func scanMailboxManagement(row rowScanner) (mailboxManagement, error) {
	var item mailboxManagement
	var released, expires sql.NullString
	err := row.Scan(&item.ID, &item.Address, &item.Note, &item.GroupName, &item.Pinned, &item.SortOrder, &item.ReceivingPaused, &released, &expires)
	if released.Valid {
		t := parseTime(released.String)
		item.ReleasedAt = &t
	}
	if expires.Valid {
		t := parseTime(expires.String)
		item.ReleaseExpiresAt = &t
	}
	return item, err
}

// Called once inside Router's /api group; these are session-only owner routes.
func (a *App) registerMailboxManagementRoutes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(a.requireAuth, a.requirePermission(PermissionMailAccess), a.mailboxManagementOrigin)
		r.Get("/me/mailbox-management", a.handleMailboxManagement)
		r.Post("/me/mailboxes/{id}/management", a.handleUpdateMailboxManagement)
		r.Post("/me/mailboxes/{id}/release", a.handleReleaseMailbox)
		r.Post("/me/mailboxes/{id}/restore", a.handleRestoreMailbox)
	})
}

func (a *App) mailboxManagementOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		if r.Method != http.MethodGet {
			if origin := r.Header.Get("Origin"); origin != "" && origin != strings.TrimRight(a.cfg.PublicBaseURL, "/") {
				respondError(w, http.StatusForbidden, "invalid origin")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *App) handleMailboxManagement(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.QueryContext(r.Context(), mailboxManagementSelect+`WHERE m.user_id=? ORDER BY COALESCE(mm.pinned,0) DESC,COALESCE(mm.sort_order,0),m.created_at,m.id`, currentUser(r).ID)
	if err != nil {
		respondError(w, 500, "failed to load mailbox management")
		return
	}
	defer rows.Close()
	items := []mailboxManagement{}
	for rows.Next() {
		item, err := scanMailboxManagement(rows)
		if err != nil {
			respondError(w, 500, "failed to load mailbox management")
			return
		}
		items = append(items, item)
	}
	if rows.Err() != nil {
		respondError(w, 500, "failed to load mailbox management")
		return
	}
	respondJSON(w, 200, map[string]any{"items": items, "retentionDays": mailboxRetentionDays, "serverTime": a.now().UTC()})
}

func (a *App) respondMailboxManagement(w http.ResponseWriter, r *http.Request) {
	item, err := scanMailboxManagement(a.db.QueryRowContext(r.Context(), mailboxManagementSelect+`WHERE m.id=? AND m.user_id=?`, chi.URLParam(r, "id"), currentUser(r).ID))
	if err != nil {
		respondError(w, 500, "failed to load mailbox management")
		return
	}
	respondJSON(w, 200, item)
}

// Always lock the user before the mailbox. This serializes last-mailbox and
// restore quota decisions with mailbox creation on PostgreSQL and MySQL too.
func (a *App) lockManagedMailbox(ctx context.Context, tx *sql.Tx, userID, id string) (string, string, string, error) {
	if _, err := tx.ExecContext(ctx, `UPDATE users SET updated_at=updated_at WHERE id=?`, userID); err != nil {
		return "", "", "", err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE mailboxes SET updated_at=updated_at WHERE id=? AND user_id=?`, id, userID); err != nil {
		return "", "", "", err
	}
	var address, status, email string
	err := tx.QueryRowContext(ctx, `SELECT m.address,m.status,u.email FROM mailboxes m JOIN users u ON u.id=m.user_id WHERE m.id=? AND m.user_id=?`, id, userID).Scan(&address, &status, &email)
	return address, status, email, err
}

func (a *App) ensureMailboxManagementTx(ctx context.Context, tx *sql.Tx, userID, id string) error {
	// An ownership transfer must never expose the previous owner's private note.
	if _, err := tx.ExecContext(ctx, `DELETE FROM mailbox_management WHERE mailbox_id=? AND owner_user_id<>?`, id, userID); err != nil {
		return err
	}
	query := insertIgnoreSQL(a.cfg.DBDriver, `INSERT INTO mailbox_management(mailbox_id,owner_user_id,updated_at) VALUES(?,?,?)`, `(mailbox_id)`)
	_, err := tx.ExecContext(ctx, query, id, userID, a.now().UTC().Format(time.RFC3339Nano))
	return err
}

func (a *App) handleUpdateMailboxManagement(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Note            *string `json:"note"`
		GroupName       *string `json:"groupName"`
		Pinned          *bool   `json:"pinned"`
		SortOrder       *int    `json:"sortOrder"`
		ReceivingPaused *bool   `json:"receivingPaused"`
	}
	if err := decodeJSONWithLimit(r, &req, 8192); err != nil {
		badRequest(w, err)
		return
	}
	if req.Note != nil {
		*req.Note = strings.TrimSpace(*req.Note)
	}
	if req.GroupName != nil {
		*req.GroupName = strings.TrimSpace(*req.GroupName)
	}
	if req.Note != nil && utf8.RuneCountInString(*req.Note) > 500 || req.GroupName != nil && utf8.RuneCountInString(*req.GroupName) > 80 || req.SortOrder != nil && (*req.SortOrder < 0 || *req.SortOrder > 1000000) {
		badRequest(w, errors.New("invalid mailbox management metadata"))
		return
	}
	a.collectionMu.Lock()
	defer a.collectionMu.Unlock()
	if req.ReceivingPaused != nil {
		a.maildirSyncMu.Lock()
		defer a.maildirSyncMu.Unlock()
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		respondError(w, 500, "failed to update mailbox management")
		return
	}
	defer tx.Rollback()
	id, userID := chi.URLParam(r, "id"), currentUser(r).ID
	_, status, _, err := a.lockManagedMailbox(r.Context(), tx, userID, id)
	if errors.Is(err, sql.ErrNoRows) {
		respondError(w, 404, "mailbox not found")
		return
	}
	if err != nil {
		respondError(w, 500, "failed to update mailbox management")
		return
	}
	if status == "released" {
		respondError(w, 409, "restore mailbox before editing")
		return
	}
	if req.ReceivingPaused != nil {
		if status != "active" {
			respondError(w, 409, "mailbox is not active")
			return
		}
		if *req.ReceivingPaused {
			var n int
			if err := tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM domain_collections WHERE target_mailbox_id=?`, id).Scan(&n); err != nil {
				respondError(w, 500, "failed to check mailbox")
				return
			}
			if n > 0 {
				respondError(w, 409, "mailbox is a domain collection target")
				return
			}
		}
	}
	if err := a.ensureMailboxManagementTx(r.Context(), tx, userID, id); err != nil {
		respondError(w, 500, "failed to update mailbox management")
		return
	}
	sets, args := []string{"updated_at=?"}, []any{a.now().UTC().Format(time.RFC3339Nano)}
	if req.Note != nil {
		sets = append(sets, "note=?")
		args = append(args, *req.Note)
	}
	if req.GroupName != nil {
		sets = append(sets, "group_name=?")
		args = append(args, *req.GroupName)
	}
	if req.Pinned != nil {
		sets = append(sets, "pinned=?")
		args = append(args, boolInt(*req.Pinned))
	}
	if req.SortOrder != nil {
		sets = append(sets, "sort_order=?")
		args = append(args, *req.SortOrder)
	}
	if req.ReceivingPaused != nil {
		sets = append(sets, "receiving_paused=?")
		args = append(args, boolInt(*req.ReceivingPaused))
	}
	args = append(args, id, userID)
	if _, err = tx.ExecContext(r.Context(), `UPDATE mailbox_management SET `+strings.Join(sets, ",")+` WHERE mailbox_id=? AND owner_user_id=?`, args...); err != nil {
		respondError(w, 500, "failed to update mailbox management")
		return
	}
	if err = tx.Commit(); err != nil {
		respondError(w, 500, "failed to update mailbox management")
		return
	}
	if req.ReceivingPaused != nil {
		a.maildirDirs = nil
	}
	a.respondMailboxManagement(w, r)
}

func (a *App) handleReleaseMailbox(w http.ResponseWriter, r *http.Request) {
	a.mailboxLifecycleMu.Lock()
	defer a.mailboxLifecycleMu.Unlock()
	a.collectionMu.Lock()
	defer a.collectionMu.Unlock()
	a.maildirSyncMu.Lock()
	defer a.maildirSyncMu.Unlock()
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		respondError(w, 500, "failed to release mailbox")
		return
	}
	defer tx.Rollback()
	id, userID := chi.URLParam(r, "id"), currentUser(r).ID
	address, status, _, err := a.lockManagedMailbox(r.Context(), tx, userID, id)
	if errors.Is(err, sql.ErrNoRows) {
		respondError(w, 404, "mailbox not found")
		return
	}
	if err != nil {
		respondError(w, 500, "failed to release mailbox")
		return
	}
	if status == "released" {
		_ = tx.Rollback()
		a.respondMailboxManagement(w, r)
		return
	}
	if status != "active" {
		respondError(w, 409, "mailbox is not active")
		return
	}
	var n int
	for _, query := range []string{
		`SELECT COUNT(*) FROM domain_collections WHERE target_mailbox_id=?`,
		`SELECT COUNT(*) FROM send_queue WHERE mailbox_id=? AND (status IN ('queued','sending','retry') OR (status='failed' AND attempt_count<max_attempts))`,
		`SELECT COUNT(*) FROM scheduled_sends WHERE mailbox_id=? AND status IN ('pending','sending')`,
		`SELECT COUNT(*) FROM local_delivery_jobs WHERE target_mailbox_id=? AND status IN ('queued','sending')`,
	} {
		if err = tx.QueryRowContext(r.Context(), query, id).Scan(&n); err != nil {
			respondError(w, 500, "failed to check mailbox dependencies")
			return
		}
		if n > 0 {
			respondError(w, 409, "请先处理此邮箱的收件汇总、待发送邮件或待投递邮件，再释放邮箱")
			return
		}
	}
	if err = a.ensureMailboxManagementTx(r.Context(), tx, userID, id); err != nil {
		respondError(w, 500, "failed to release mailbox")
		return
	}
	now := a.now().UTC()
	stamp := now.Format(time.RFC3339Nano)
	if _, err = tx.ExecContext(r.Context(), `UPDATE mailbox_management SET released_at=?,release_expires_at=?,updated_at=? WHERE mailbox_id=? AND owner_user_id=?`, stamp, now.Add(mailboxRetentionDays*24*time.Hour).Format(time.RFC3339Nano), stamp, id, userID); err != nil {
		respondError(w, 500, "failed to release mailbox")
		return
	}
	if _, err = tx.ExecContext(r.Context(), `UPDATE mailboxes SET status='released',updated_at=? WHERE id=? AND user_id=?`, stamp, id, userID); err != nil {
		respondError(w, 500, "failed to release mailbox")
		return
	}
	if err = revokeMailboxLongLinks(r.Context(), tx, id, stamp); err != nil {
		respondError(w, 500, "failed to revoke links")
		return
	}
	if _, err = tx.ExecContext(r.Context(), `UPDATE mailbox_shares SET revoked_at=?,version=version+1,updated_at=? WHERE mailbox_id=? AND revoked_at IS NULL`, stamp, stamp, id); err != nil {
		respondError(w, 500, "failed to revoke mailbox shares")
		return
	}
	if _, err = tx.ExecContext(r.Context(), `UPDATE mailbox_push_requests SET status='cancelled',resolved_at=?,resolved_by=?,updated_at=?,version=version+1 WHERE mailbox_id=? AND status='pending'`, stamp, userID, stamp, id); err != nil {
		respondError(w, 500, "failed to cancel mailbox transfers")
		return
	}
	if err = revokeLegacyMailboxLogin(r.Context(), tx, address); err != nil {
		respondError(w, 500, "failed to revoke legacy login")
		return
	}
	if err = tx.Commit(); err != nil {
		respondError(w, 500, "failed to release mailbox")
		return
	}
	a.respondMailboxManagement(w, r)
}

func (a *App) handleRestoreMailbox(w http.ResponseWriter, r *http.Request) {
	a.collectionMu.Lock()
	defer a.collectionMu.Unlock()
	a.maildirSyncMu.Lock()
	defer a.maildirSyncMu.Unlock()
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		respondError(w, 500, "failed to restore mailbox")
		return
	}
	defer tx.Rollback()
	id, userID := chi.URLParam(r, "id"), currentUser(r).ID
	_, status, _, err := a.lockManagedMailbox(r.Context(), tx, userID, id)
	if errors.Is(err, sql.ErrNoRows) {
		respondError(w, 404, "mailbox not found")
		return
	}
	if err != nil {
		respondError(w, 500, "failed to restore mailbox")
		return
	}
	if status != "released" {
		respondError(w, 409, "mailbox is not released")
		return
	}
	var expires string
	if err = tx.QueryRowContext(r.Context(), `SELECT release_expires_at FROM mailbox_management WHERE mailbox_id=? AND owner_user_id=? AND released_at IS NOT NULL`, id, userID).Scan(&expires); err != nil {
		respondError(w, 409, "mailbox is not restorable")
		return
	}
	if deadline, err := time.Parse(time.RFC3339Nano, expires); err != nil || !a.now().UTC().Before(deadline) {
		respondError(w, 409, "mailbox retention has expired")
		return
	}
	var n int
	if err = tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM mailboxes m JOIN domains d ON d.id=m.domain_id JOIN users u ON u.id=m.user_id WHERE m.id=? AND d.status='active' AND u.disabled=0`, id).Scan(&n); err != nil {
		respondError(w, 500, "failed to check mailbox")
		return
	}
	if n != 1 {
		respondError(w, 409, "mailbox domain or owner is disabled")
		return
	}
	if limit := effectiveMailboxLimit(currentUser(r)); limit > 0 {
		if err = tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM mailboxes WHERE user_id=?`, userID).Scan(&n); err != nil {
			respondError(w, 500, "failed to check mailbox quota")
			return
		}
		if n > limit {
			respondError(w, 409, mailboxCountLimitMessage())
			return
		}
	}
	stamp := a.now().UTC().Format(time.RFC3339Nano)
	if _, err = tx.ExecContext(r.Context(), `UPDATE mailbox_management SET released_at=NULL,release_expires_at=NULL,updated_at=? WHERE mailbox_id=? AND owner_user_id=?`, stamp, id, userID); err != nil {
		respondError(w, 500, "failed to restore mailbox")
		return
	}
	if _, err = tx.ExecContext(r.Context(), `UPDATE mailboxes SET status='active',updated_at=? WHERE id=? AND user_id=? AND status='released'`, stamp, id, userID); err != nil {
		respondError(w, 500, "failed to restore mailbox")
		return
	}
	if err = tx.Commit(); err != nil {
		respondError(w, 500, "failed to restore mailbox")
		return
	}
	a.maildirDirs = nil
	a.respondMailboxManagement(w, r)
}

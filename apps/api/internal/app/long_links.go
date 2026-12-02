package app

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"golang.org/x/crypto/bcrypt"
)

const (
	PermissionLongLinksUse         = "mail.long_links.use"
	PermissionLongLinksCreate      = "mail.long_links.create"
	PermissionLongLinksPermanent   = "mail.long_links.permanent"
	PermissionLongLinksAdminView   = "admin.long_links.view"
	PermissionLongLinksAdminManage = "admin.long_links.manage"
	PermissionLongLinksAdminBatch  = "admin.long_links.batch"
)

type LongLink struct {
	ID               string `json:"id"`
	MailboxID        string `json:"mailboxId"`
	Address          string `json:"address"`
	OwnerID          string `json:"ownerId"`
	Name             string `json:"name"`
	CreatedAt        string `json:"createdAt"`
	ExpiresAt        string `json:"expiresAt"`
	RevokedAt        string `json:"revokedAt"`
	LastAccessedAt   string `json:"lastAccessedAt"`
	IncludeHistory   bool   `json:"includeHistory"`
	AllowAttachments bool   `json:"allowAttachments"`
	HasPassword      bool   `json:"hasPassword"`
	Recoverable      bool   `json:"recoverable"`
	Status           string `json:"status"`
	Version          int    `json:"version"`
	Token            string `json:"token,omitempty"`
	passwordHash     string
}

func longLinkSchema() []string {
	return []string{`CREATE TABLE mailbox_long_links (
 id VARCHAR(64) PRIMARY KEY,
 mailbox_id VARCHAR(64) NOT NULL,
 address VARCHAR(320) NOT NULL,
 owner_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 creator_id VARCHAR(64) NOT NULL,
 name VARCHAR(80) NOT NULL,
 token_hash VARCHAR(128) NOT NULL UNIQUE,
 password_hash VARCHAR(128) NOT NULL DEFAULT '',
 token_ciphertext TEXT NOT NULL DEFAULT '',
 include_history INTEGER NOT NULL DEFAULT 0,
 allow_attachments INTEGER NOT NULL DEFAULT 0,
 created_at VARCHAR(35) NOT NULL,
 expires_at VARCHAR(35) NOT NULL DEFAULT '',
 revoked_at VARCHAR(35) NOT NULL DEFAULT '',
 last_accessed_at VARCHAR(35) NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 1
 )`,
		`CREATE INDEX idx_long_links_owner_created ON mailbox_long_links(owner_id,created_at)`,
		`CREATE INDEX idx_long_links_mailbox ON mailbox_long_links(mailbox_id)`}
}

func (a *App) migrateLongLinks(ctx context.Context) error {
	for _, s := range longLinkSchema() {
		s = strings.Replace(s, "CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ", 1)
		s = strings.Replace(s, "CREATE INDEX ", "CREATE INDEX IF NOT EXISTS ", 1)
		if _, err := a.db.ExecContext(ctx, s); err != nil {
			return err
		}
	}
	return a.ensureTableColumn(ctx, "mailbox_long_links", "token_ciphertext", `ALTER TABLE mailbox_long_links ADD COLUMN token_ciphertext TEXT NOT NULL DEFAULT ''`)
}

func migrateExternalSchemaV20(ctx context.Context, conn *sql.Conn, driver string) error {
	var v int
	if err := conn.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0) FROM schema_migrations`).Scan(&v); err != nil {
		return err
	}
	if v >= 20 {
		return nil
	}
	if v != 19 {
		return errors.New("unexpected schema before v20")
	}
	for _, s := range longLinkSchema() {
		if driver == databaseDriverMySQL && strings.HasPrefix(s, "CREATE TABLE ") {
			s = postgresTableToMySQL(s)
		}
		s = strings.Replace(s, "CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ", 1)
		if driver != databaseDriverMySQL {
			s = strings.Replace(s, "CREATE INDEX ", "CREATE INDEX IF NOT EXISTS ", 1)
		}
		if _, err := conn.ExecContext(ctx, s); err != nil && !(driver == databaseDriverMySQL && strings.Contains(strings.ToLower(err.Error()), "duplicate key name")) {
			return err
		}
	}
	_, err := conn.ExecContext(ctx, `INSERT INTO schema_migrations(version,name,applied_at) VALUES(20,'external_schema_v20_long_links',CURRENT_TIMESTAMP)`)
	return err
}

func (a *App) registerLongLinkRoutes(r chi.Router) {
	private := r.With(a.requireAuth)
	private.Get("/me/long-links", a.handleListLongLinks)
	private.Post("/me/long-links", a.handleCreateLongLinks)
	private.Post("/me/long-links/{id}", a.handleUpdateLongLink)
	private.Delete("/me/long-links/{id}", a.handleRevokeLongLink)
	private.Get("/me/long-links/{id}/url", a.handleLongLinkURL)
	private.Post("/me/long-links/{id}/rotate", a.handleRotateLongLink)
	private.With(a.requirePermission(PermissionLongLinksAdminView)).Get("/admin/long-links", a.handleListLongLinks)
	private.With(a.requirePermission(PermissionLongLinksAdminBatch)).Post("/admin/long-links", a.handleCreateLongLinks)
	private.With(a.requirePermission(PermissionLongLinksAdminBatch)).Get("/admin/long-links/mailboxes", a.handleLongLinkMailboxes)
	private.With(a.requirePermission(PermissionLongLinksAdminBatch), a.requirePermission(PermissionMailboxesCreate)).Get("/admin/long-links/options", a.handleLongLinkOptions)
	private.With(a.requirePermission(PermissionLongLinksAdminManage)).Post("/admin/long-links/{id}", a.handleUpdateLongLink)
	private.With(a.requirePermission(PermissionLongLinksAdminManage)).Delete("/admin/long-links/{id}", a.handleRevokeLongLink)
	private.With(a.requirePermission(PermissionLongLinksAdminManage)).Get("/admin/long-links/{id}/url", a.handleLongLinkURL)
	private.With(a.requirePermission(PermissionLongLinksAdminManage)).Post("/admin/long-links/{id}/rotate", a.handleRotateLongLink)
	r.Get("/public/long-link", a.handlePublicLongLink)
	r.Get("/public/long-link/messages/{id}", a.handlePublicLongLinkMessage)
	r.Get("/public/long-link/attachments/{id}", a.handlePublicLongLinkAttachment)
}

func longLinkHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store, private")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	w.Header().Set("X-Content-Type-Options", "nosniff")
}
func longLinkAdmin(r *http.Request) bool { return strings.HasPrefix(r.URL.Path, "/api/admin/") }
func (a *App) handleLongLinkMailboxes(w http.ResponseWriter, r *http.Request) {
	longLinkHeaders(w)
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 320 {
		respondError(w, 400, "invalid search")
		return
	}
	rows, err := a.db.QueryContext(r.Context(), `SELECT m.id,m.address,m.user_id FROM mailboxes m JOIN users u ON u.id=m.user_id JOIN domains d ON d.id=m.domain_id WHERE m.status='active' AND u.disabled=0 AND d.status='active' AND lower(m.address) LIKE ? ESCAPE '\' ORDER BY m.address LIMIT 100`, "%"+escapeLike(strings.ToLower(q))+"%")
	if err != nil {
		respondError(w, 500, "failed to load mailboxes")
		return
	}
	items := []map[string]string{}
	for rows.Next() {
		var id, address, owner string
		if err = rows.Scan(&id, &address, &owner); err != nil {
			break
		}
		items = append(items, map[string]string{"id": id, "address": address, "userId": owner, "status": "active"})
	}
	re := rows.Err()
	rows.Close()
	if err != nil || re != nil {
		respondError(w, 500, "failed to load mailboxes")
		return
	}
	respondJSON(w, 200, map[string]any{"items": items})
}
func longLinkOwnerAllowed(u *User) bool {
	return u != nil && !u.Disabled && userHasPermission(u, PermissionMailAccess) && userHasPermission(u, PermissionMailRead) && userHasPermission(u, PermissionLongLinksUse)
}

const longLinkSelect = `SELECT l.id,l.mailbox_id,l.address,l.owner_id,l.name,l.created_at,l.expires_at,l.revoked_at,l.last_accessed_at,l.include_history,l.allow_attachments,l.password_hash,l.version,l.token_ciphertext FROM mailbox_long_links l`

func scanLongLink(s interface{ Scan(...any) error }) (LongLink, error) {
	var l LongLink
	var history, attachments int
	var cipher string
	err := s.Scan(&l.ID, &l.MailboxID, &l.Address, &l.OwnerID, &l.Name, &l.CreatedAt, &l.ExpiresAt, &l.RevokedAt, &l.LastAccessedAt, &history, &attachments, &l.passwordHash, &l.Version, &cipher)
	l.IncludeHistory = history != 0
	l.AllowAttachments = attachments != 0
	l.HasPassword = l.passwordHash != ""
	l.Recoverable = cipher != ""
	return l, err
}
func (a *App) longLinkStatus(ctx context.Context, l LongLink) string {
	if l.RevokedAt != "" {
		return "revoked"
	}
	if l.ExpiresAt != "" && !parseTime(l.ExpiresAt).After(a.now()) {
		return "expired"
	}
	var owner, status, domainStatus string
	err := a.db.QueryRowContext(ctx, `SELECT m.user_id,m.status,d.status FROM mailboxes m JOIN domains d ON d.id=m.domain_id WHERE m.id=?`, l.MailboxID).Scan(&owner, &status, &domainStatus)
	if err != nil || owner != l.OwnerID || status != "active" || domainStatus != "active" {
		return "unavailable"
	}
	u, err := a.userByID(ctx, l.OwnerID)
	if err != nil || !longLinkOwnerAllowed(u) {
		return "restricted"
	}
	if l.ExpiresAt == "" && !userHasPermission(u, PermissionLongLinksPermanent) {
		return "restricted"
	}
	return "active"
}

func (a *App) handleListLongLinks(w http.ResponseWriter, r *http.Request) {
	longLinkHeaders(w)
	where := " WHERE 1=1"
	args := []any{}
	if !longLinkAdmin(r) {
		where = " WHERE l.owner_id=?"
		args = append(args, currentUser(r).ID)
	}
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	if page < 1 {
		page = 1
	}
	if page > 100000 {
		page = 100000
	}
	if box := strings.TrimSpace(r.URL.Query().Get("mailboxId")); box != "" {
		where += " AND l.mailbox_id=?"
		args = append(args, box)
	}
	var total int
	if err := a.db.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM mailbox_long_links l`+where, args...).Scan(&total); err != nil {
		respondError(w, 500, "failed to load links")
		return
	}
	args = append(args, 50, (page-1)*50)
	rows, err := a.db.QueryContext(r.Context(), longLinkSelect+where+` ORDER BY CASE WHEN l.revoked_at='' THEN 0 ELSE 1 END,l.created_at DESC,l.id DESC LIMIT ? OFFSET ?`, args...)
	if err != nil {
		respondError(w, 500, "failed to load links")
		return
	}
	items := []LongLink{}
	for rows.Next() {
		l, e := scanLongLink(rows)
		if e != nil {
			rows.Close()
			respondError(w, 500, "failed to load links")
			return
		}
		items = append(items, l)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		respondError(w, 500, "failed to load links")
		return
	}
	for i := range items {
		items[i].Status = a.longLinkStatus(r.Context(), items[i])
	}
	var today int
	now := a.now().In(time.FixedZone("Asia/Shanghai", 8*3600))
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location()).UTC().Format(time.RFC3339Nano)
	if err = a.db.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM mailbox_long_links WHERE owner_id=? AND created_at>=?`, currentUser(r).ID, start).Scan(&today); err != nil {
		respondError(w, 500, "failed to load quota")
		return
	}
	respondJSON(w, 200, map[string]any{"items": items, "total": total, "today": today})
}

type longLinkInput struct {
	Mode             string   `json:"mode"`
	DomainID         string   `json:"domainId"`
	OwnerID          string   `json:"ownerId"`
	Count            int      `json:"count"`
	Addresses        []string `json:"addresses"`
	MailboxIDs       []string `json:"mailboxIds"`
	Name             string   `json:"name"`
	ExpiresAt        string   `json:"expiresAt"`
	IncludeHistory   bool     `json:"includeHistory"`
	AllowAttachments bool     `json:"allowAttachments"`
	Password         *string  `json:"password"`
	Version          int      `json:"version"`
}

func (a *App) validateLongLinkInput(req *longLinkInput, u *User) (string, error) {
	req.Name = strings.TrimSpace(req.Name)
	if len([]rune(req.Name)) > 80 {
		return "", errors.New("长效链接名称最多80字")
	}
	if req.ExpiresAt == "" {
		if !userHasPermission(u, PermissionLongLinksPermanent) {
			return "", errors.New("没有生成永久链接的权限")
		}
	} else {
		t, err := time.Parse(time.RFC3339, req.ExpiresAt)
		if err != nil || !t.After(a.now()) || t.Year() > 9999 {
			return "", errors.New("请选择未来的到期时间")
		}
		if max := u.Limits.LongLinkMaxDays; max > 0 && t.After(a.now().Add(time.Duration(max)*24*time.Hour)) {
			return "", errors.New("超过权限组允许的最长有效期")
		}
		req.ExpiresAt = t.UTC().Format(time.RFC3339Nano)
	}
	if req.AllowAttachments && !userHasPermission(u, PermissionMailAttachments) {
		return "", errors.New("没有下载附件的权限")
	}
	hash := ""
	if req.Password != nil && *req.Password != "" {
		if len(*req.Password) < 6 || len(*req.Password) > 72 {
			return "", errors.New("访问密码需要6至72字节")
		}
		h, err := bcrypt.GenerateFromPassword([]byte(*req.Password), bcrypt.DefaultCost)
		if err != nil {
			return "", err
		}
		hash = string(h)
	}
	return hash, nil
}

func (a *App) handleCreateLongLinks(w http.ResponseWriter, r *http.Request) {
	longLinkHeaders(w)
	actor := currentUser(r)
	admin := longLinkAdmin(r)
	if !admin && (!longLinkOwnerAllowed(actor) || !userHasPermission(actor, PermissionLongLinksCreate)) {
		respondError(w, 403, "没有生成长效链接的权限")
		return
	}
	var req longLinkInput
	if err := decodeJSON(r, &req); err != nil {
		badRequest(w, err)
		return
	}
	if req.Mode != "" && req.Mode != "existing" {
		if !admin || !userHasPermission(actor, PermissionMailboxesCreate) {
			respondError(w, 403, "没有新建邮箱的权限")
			return
		}
		a.handleCreateNewLongLinks(w, r, req)
		return
	}
	if len(req.MailboxIDs) == 0 || len(req.MailboxIDs) > 100 || (!admin && len(req.MailboxIDs) != 1) {
		respondError(w, 400, "请选择1至100个邮箱")
		return
	}
	a.mailboxLifecycleMu.RLock()
	defer a.mailboxLifecycleMu.RUnlock()
	seen := map[string]bool{}
	items := []LongLink{}
	failures := []map[string]string{}
	for _, id := range req.MailboxIDs {
		id = strings.TrimSpace(id)
		if seen[id] {
			continue
		}
		seen[id] = true
		l, err := a.createLongLink(r.Context(), actor, id, req, admin)
		if err != nil {
			failures = append(failures, map[string]string{"mailboxId": id, "error": err.Error()})
			continue
		}
		items = append(items, l)
	}
	code := 201
	if len(items) == 0 {
		code = 200
	}
	respondJSON(w, code, map[string]any{"items": items, "failures": failures})
}

func (a *App) createLongLink(ctx context.Context, actor *User, id string, req longLinkInput, admin bool) (LongLink, error) {
	var empty LongLink
	mb, err := a.mailboxByID(ctx, id)
	if err != nil || mb.Status != "active" || (!admin && mb.UserID != actor.ID) {
		return empty, errors.New("邮箱不存在或不可用")
	}
	owner, err := a.userByID(ctx, mb.UserID)
	if err != nil || !longLinkOwnerAllowed(owner) {
		return empty, errors.New("邮箱所有者没有长效链接使用权限")
	}
	if !admin && !userHasPermission(owner, PermissionLongLinksCreate) {
		return empty, errors.New("没有生成长效链接的权限")
	}
	hash, err := a.validateLongLinkInput(&req, owner)
	if err != nil {
		return empty, err
	}
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, errors.New("生成失败，请重试")
	}
	defer tx.Rollback()
	// All generators serialize on the owner's database row, including admin batches.
	if _, err = tx.ExecContext(ctx, `UPDATE users SET updated_at=updated_at WHERE id=?`, owner.ID); err != nil {
		return empty, errors.New("生成失败，请重试")
	}
	l, err := a.createLongLinkTx(ctx, tx, actor, owner, id, mb.Address, req, hash)
	if err != nil {
		return empty, err
	}
	if err = tx.Commit(); err != nil {
		return empty, errors.New("生成失败，请重试")
	}
	return l, nil
}

func (a *App) createLongLinkTx(ctx context.Context, tx *sql.Tx, actor, owner *User, id, address string, req longLinkInput, hash string) (LongLink, error) {
	var empty LongLink
	var err error
	var currentOwner, status string
	if err = tx.QueryRowContext(ctx, `SELECT m.user_id,m.status FROM mailboxes m JOIN domains d ON d.id=m.domain_id WHERE m.id=? AND d.status='active'`, id).Scan(&currentOwner, &status); err != nil || currentOwner != owner.ID || status != "active" {
		return empty, errors.New("邮箱归属已变化，请刷新")
	}
	now := a.now().UTC()
	stamp := now.Format(time.RFC3339Nano)
	local := now.In(time.FixedZone("Asia/Shanghai", 8*3600))
	start := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, local.Location()).UTC().Format(time.RFC3339Nano)
	var daily, active int
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM mailbox_long_links WHERE owner_id=? AND created_at>=?`, owner.ID, start).Scan(&daily); err != nil {
		return empty, errors.New("额度检查失败")
	}
	if lim := owner.Limits.LongLinksPerDay; lim > 0 && daily >= lim {
		return empty, errors.New("今日生成次数已达上限")
	}
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM mailbox_long_links l JOIN mailboxes m ON m.id=l.mailbox_id AND m.user_id=l.owner_id WHERE l.owner_id=? AND l.revoked_at='' AND (l.expires_at='' OR l.expires_at>?) AND m.status='active'`, owner.ID, stamp).Scan(&active); err != nil {
		return empty, errors.New("额度检查失败")
	}
	if lim := owner.Limits.MaxLongLinks; lim > 0 && active >= lim {
		return empty, errors.New("有效链接数量已达上限")
	}
	raw := make([]byte, 32)
	if _, err = rand.Read(raw); err != nil {
		return empty, errors.New("生成失败，请重试")
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	l := LongLink{ID: newID("link"), MailboxID: id, Address: address, OwnerID: owner.ID, Name: req.Name, CreatedAt: stamp, ExpiresAt: req.ExpiresAt, IncludeHistory: req.IncludeHistory, AllowAttachments: req.AllowAttachments, HasPassword: hash != "", Version: 1, Status: "active", Token: token}
	cipher, err := a.encryptLongLinkToken(token, l.ID)
	if err != nil {
		return empty, errors.New("链接加密失败")
	}
	l.Recoverable = cipher != ""
	_, err = tx.ExecContext(ctx, `INSERT INTO mailbox_long_links(id,mailbox_id,address,owner_id,creator_id,name,token_hash,password_hash,include_history,allow_attachments,created_at,expires_at,token_ciphertext) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, l.ID, id, l.Address, owner.ID, actor.ID, l.Name, hashToken(token), hash, boolInt(l.IncludeHistory), boolInt(l.AllowAttachments), stamp, l.ExpiresAt, cipher)
	if err != nil {
		return empty, errors.New("生成失败，请重试")
	}
	return l, nil
}

func (a *App) managedLongLink(r *http.Request) (LongLink, error) {
	l, err := scanLongLink(a.db.QueryRowContext(r.Context(), longLinkSelect+` WHERE l.id=?`, chi.URLParam(r, "id")))
	if err != nil || (!longLinkAdmin(r) && l.OwnerID != currentUser(r).ID) {
		return LongLink{}, sql.ErrNoRows
	}
	return l, nil
}
func (a *App) handleUpdateLongLink(w http.ResponseWriter, r *http.Request) {
	longLinkHeaders(w)
	a.mailboxLifecycleMu.Lock()
	defer a.mailboxLifecycleMu.Unlock()
	l, err := a.managedLongLink(r)
	if err != nil {
		respondError(w, 404, "link not found")
		return
	}
	if l.RevokedAt != "" {
		respondError(w, 409, "已撤销的链接不能恢复，请重新生成")
		return
	}
	u, err := a.userByID(r.Context(), l.OwnerID)
	if err != nil || !longLinkOwnerAllowed(u) || (!longLinkAdmin(r) && !userHasPermission(u, PermissionLongLinksCreate)) {
		respondError(w, 403, "没有生成长效链接的权限")
		return
	}
	// Extending an expired link could bypass the active-link quota; require a new issuance.
	if a.longLinkStatus(r.Context(), l) != "active" {
		respondError(w, 409, "链接已失效，请重新生成")
		return
	}
	var req longLinkInput
	if err = decodeJSON(r, &req); err != nil {
		badRequest(w, err)
		return
	}
	hash, err := a.validateLongLinkInput(&req, u)
	if err != nil {
		badRequest(w, err)
		return
	}
	if req.Password == nil {
		hash = l.passwordHash
	}
	res, err := a.db.ExecContext(r.Context(), `UPDATE mailbox_long_links SET name=?,expires_at=?,include_history=?,allow_attachments=?,password_hash=?,version=version+1 WHERE id=? AND version=? AND revoked_at=''`, req.Name, req.ExpiresAt, boolInt(req.IncludeHistory), boolInt(req.AllowAttachments), hash, l.ID, req.Version)
	if err != nil {
		respondError(w, 500, "failed to update link")
		return
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		respondError(w, 409, "链接已变化，请刷新后重试")
		return
	}
	respondJSON(w, 200, map[string]any{"ok": true})
}
func (a *App) handleRevokeLongLink(w http.ResponseWriter, r *http.Request) {
	longLinkHeaders(w)
	a.mailboxLifecycleMu.Lock()
	defer a.mailboxLifecycleMu.Unlock()
	l, err := a.managedLongLink(r)
	if err != nil {
		respondError(w, 404, "link not found")
		return
	}
	_, err = a.db.ExecContext(r.Context(), `UPDATE mailbox_long_links SET revoked_at=?,version=version+1 WHERE id=? AND revoked_at=''`, a.now().UTC().Format(time.RFC3339Nano), l.ID)
	if err != nil {
		respondError(w, 500, "failed to revoke link")
		return
	}
	respondJSON(w, 200, map[string]any{"ok": true})
}
func revokeMailboxLongLinks(ctx context.Context, tx *sql.Tx, id, stamp string) error {
	_, err := tx.ExecContext(ctx, `UPDATE mailbox_long_links SET revoked_at=?,version=version+1 WHERE mailbox_id=? AND revoked_at=''`, stamp, id)
	return err
}

type longLinkRate struct {
	Until time.Time
	Count int
}

func (a *App) allowLongLinkRequest(key string, max int) bool {
	a.longLinkRateMu.Lock()
	defer a.longLinkRateMu.Unlock()
	now := a.now()
	if a.longLinkRates == nil {
		a.longLinkRates = map[string]longLinkRate{}
	}
	if len(a.longLinkRates) > 10000 {
		for k, v := range a.longLinkRates {
			if !v.Until.After(now) {
				delete(a.longLinkRates, k)
			}
		}
		if len(a.longLinkRates) > 10000 {
			return false
		}
	}
	v := a.longLinkRates[key]
	if !v.Until.After(now) {
		v = longLinkRate{Until: now.Add(time.Minute)}
	}
	v.Count++
	a.longLinkRates[key] = v
	return v.Count <= max
}
func (a *App) authenticateLongLink(w http.ResponseWriter, r *http.Request) (LongLink, bool) {
	longLinkHeaders(w)
	if !a.allowLongLinkRequest("ip:"+r.RemoteAddr, 120) {
		respondError(w, 429, "请求过于频繁，请稍后重试")
		return LongLink{}, false
	}
	token := r.Header.Get("X-Mailbox-Link")
	if len(token) < 32 || len(token) > 128 {
		respondError(w, 404, "链接已失效或不可用")
		return LongLink{}, false
	}
	l, err := scanLongLink(a.db.QueryRowContext(r.Context(), longLinkSelect+` WHERE l.token_hash=?`, hashToken(token)))
	if err != nil || a.longLinkStatus(r.Context(), l) != "active" {
		respondError(w, 404, "链接已失效或不可用")
		return LongLink{}, false
	}
	if l.HasPassword {
		if !a.allowLongLinkRequest("password:"+l.ID+":"+r.RemoteAddr, 60) {
			respondError(w, 429, "请求过于频繁，请稍后重试")
			return LongLink{}, false
		}
		pw, _ := url.QueryUnescape(r.Header.Get("X-Link-Password"))
		if len(pw) > 72 || bcrypt.CompareHashAndPassword([]byte(l.passwordHash), []byte(pw)) != nil {
			w.Header().Set("X-Long-Link-Error", "password_required")
			respondError(w, 401, "请输入正确的访问密码")
			return LongLink{}, false
		}
	}
	return l, true
}

func longLinkMessageWhere(l LongLink) (string, []any) {
	where := `m.mailbox_id=? AND f.role='inbox' AND NOT EXISTS (SELECT 1 FROM external_imap_messages em WHERE em.local_message_id=m.id)`
	args := []any{l.MailboxID}
	if !l.IncludeHistory {
		where += ` AND m.created_at>=?`
		args = append(args, l.CreatedAt)
	}
	return where, args
}
func (a *App) handlePublicLongLink(w http.ResponseWriter, r *http.Request) {
	a.mailboxLifecycleMu.RLock()
	defer a.mailboxLifecycleMu.RUnlock()
	l, ok := a.authenticateLongLink(w, r)
	if !ok {
		return
	}
	where, args := longLinkMessageWhere(l)
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	if page < 1 {
		page = 1
	}
	if page > 100000 {
		page = 100000
	}
	var total int
	if err := a.db.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM messages m JOIN folders f ON f.id=m.folder_id WHERE `+where, args...).Scan(&total); err != nil {
		respondError(w, 500, "failed to load messages")
		return
	}
	args = append(args, 30, (page-1)*30)
	rows, err := a.db.QueryContext(r.Context(), `SELECT m.id,m.subject,m.from_addr,COALESCE(m.from_name,''),m.received_at,m.snippet,m.has_attachments FROM messages m JOIN folders f ON f.id=m.folder_id WHERE `+where+` ORDER BY m.received_at DESC,m.id DESC LIMIT ? OFFSET ?`, args...)
	if err != nil {
		respondError(w, 500, "failed to load messages")
		return
	}
	items := []map[string]any{}
	for rows.Next() {
		var id, subject, from, name, received, snippet string
		var att int
		if err = rows.Scan(&id, &subject, &from, &name, &received, &snippet, &att); err != nil {
			break
		}
		items = append(items, map[string]any{"id": id, "subject": subject, "from": from, "fromName": name, "receivedAt": received, "snippet": snippet, "hasAttachments": att != 0})
	}
	rowErr := rows.Err()
	rows.Close()
	if err != nil || rowErr != nil {
		respondError(w, 500, "failed to load messages")
		return
	}
	// Keep polling read-only except for a throttled visit timestamp.
	now := a.now().UTC()
	if l.LastAccessedAt == "" || now.Sub(parseTime(l.LastAccessedAt)) >= time.Minute {
		_, _ = a.db.ExecContext(r.Context(), `UPDATE mailbox_long_links SET last_accessed_at=? WHERE id=?`, now.Format(time.RFC3339Nano), l.ID)
	}
	respondJSON(w, 200, map[string]any{"address": l.Address, "expiresAt": l.ExpiresAt, "items": items, "total": total, "version": l.Version})
}
func (a *App) longLinkCanRead(ctx context.Context, l LongLink, id string) bool {
	where, args := longLinkMessageWhere(l)
	args = append(args, id)
	var count int
	err := a.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM messages m JOIN folders f ON f.id=m.folder_id WHERE `+where+` AND m.id=?`, args...).Scan(&count)
	return err == nil && count == 1
}
func (a *App) handlePublicLongLinkMessage(w http.ResponseWriter, r *http.Request) {
	a.mailboxLifecycleMu.RLock()
	defer a.mailboxLifecycleMu.RUnlock()
	l, ok := a.authenticateLongLink(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "id")
	if !a.longLinkCanRead(r.Context(), l, id) {
		respondError(w, 404, "message not found")
		return
	}
	m, err := a.messageByID(r.Context(), id, true)
	if err != nil {
		respondError(w, 404, "message not found")
		return
	}
	u, err := a.userByID(r.Context(), l.OwnerID)
	if err != nil {
		respondError(w, 404, "链接已失效或不可用")
		return
	}
	atts := []Attachment{}
	if l.AllowAttachments && userHasPermission(u, PermissionMailAttachments) {
		atts = m.Attachments
	}
	respondJSON(w, 200, map[string]any{"id": m.ID, "subject": m.Subject, "from": m.From, "fromName": m.FromName, "receivedAt": m.ReceivedAt, "bodyText": m.BodyText, "bodyHtml": m.BodyHTML, "attachments": atts})
}
func (a *App) handlePublicLongLinkAttachment(w http.ResponseWriter, r *http.Request) {
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(2 * time.Minute))
	a.mailboxLifecycleMu.RLock()
	locked := true
	defer func() {
		if locked {
			a.mailboxLifecycleMu.RUnlock()
		}
	}()
	l, ok := a.authenticateLongLink(w, r)
	if !ok {
		return
	}
	u, err := a.userByID(r.Context(), l.OwnerID)
	if err != nil || !l.AllowAttachments || !userHasPermission(u, PermissionMailAttachments) {
		respondError(w, 403, "没有下载附件的权限")
		return
	}
	var name, contentType, path, messageID string
	var size int64
	if err = a.db.QueryRowContext(r.Context(), `SELECT filename,content_type,storage_path,message_id,size_bytes FROM attachments WHERE id=?`, chi.URLParam(r, "id")).Scan(&name, &contentType, &path, &messageID, &size); err != nil || !a.longLinkCanRead(r.Context(), l, messageID) {
		respondError(w, 404, "attachment not found")
		return
	}
	f, err := os.Open(path)
	if err != nil {
		respondError(w, 404, "attachment file missing")
		return
	}
	defer f.Close()
	a.mailboxLifecycleMu.RUnlock()
	locked = false
	writeAttachmentHeaders(w, contentType, name, size)
	longLinkHeaders(w)
	_, _ = io.Copy(w, f)
}

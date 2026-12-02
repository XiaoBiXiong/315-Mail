package app

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"
	"time"
)

func migrateExternalSchemaV21(ctx context.Context, conn *sql.Conn, driver string) error {
	var version int
	if err := conn.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0) FROM schema_migrations`).Scan(&version); err != nil {
		return err
	}
	if version >= 21 {
		return nil
	}
	if version != 20 {
		return errors.New("unexpected schema before v21")
	}
	var count int
	query := `SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='mailbox_long_links' AND column_name='token_ciphertext'`
	if driver == databaseDriverMySQL {
		query = `SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='mailbox_long_links' AND column_name='token_ciphertext'`
	}
	if err := conn.QueryRowContext(ctx, query).Scan(&count); err != nil {
		return err
	}
	if count == 0 {
		statement := `ALTER TABLE mailbox_long_links ADD COLUMN token_ciphertext TEXT NOT NULL DEFAULT ''`
		if driver == databaseDriverMySQL {
			statement = `ALTER TABLE mailbox_long_links ADD COLUMN token_ciphertext LONGTEXT NOT NULL DEFAULT ('')`
		}
		if _, err := conn.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	_, err := conn.ExecContext(ctx, `INSERT INTO schema_migrations(version,name,applied_at) VALUES(21,'external_schema_v21_long_link_tokens',CURRENT_TIMESTAMP)`)
	return err
}
func (a *App) longLinkCipher() (cipher.AEAD, error) {
	secret := strings.TrimSpace(a.cfg.LongLinkSecretKey)
	if secret == "" {
		return nil, nil
	}
	key := sha256.Sum256([]byte("315mail-long-link-v1\x00" + secret))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}
func (a *App) encryptLongLinkToken(token, id string) (string, error) {
	gcm, err := a.longLinkCipher()
	if err != nil || gcm == nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return "", err
	}
	data := append(nonce, gcm.Seal(nil, nonce, []byte(token), []byte(id))...)
	return base64.StdEncoding.EncodeToString(data), nil
}
func (a *App) decryptLongLinkToken(value, id string) (string, error) {
	gcm, err := a.longLinkCipher()
	if err != nil {
		return "", err
	}
	if gcm == nil {
		return "", errors.New("long link key is unavailable")
	}
	data, err := base64.StdEncoding.DecodeString(value)
	if err != nil || len(data) < gcm.NonceSize() {
		return "", errors.New("invalid token ciphertext")
	}
	plain, err := gcm.Open(nil, data[:gcm.NonceSize()], data[gcm.NonceSize():], []byte(id))
	return string(plain), err
}
func (a *App) handleLongLinkURL(w http.ResponseWriter, r *http.Request) {
	longLinkHeaders(w)
	a.mailboxLifecycleMu.RLock()
	defer a.mailboxLifecycleMu.RUnlock()
	l, err := a.managedLongLink(r)
	if err != nil {
		respondError(w, 404, "link not found")
		return
	}
	if a.longLinkStatus(r.Context(), l) != "active" {
		respondError(w, 404, "链接已失效或不可用")
		return
	}
	var value, hash string
	if err = a.db.QueryRowContext(r.Context(), `SELECT token_ciphertext,token_hash FROM mailbox_long_links WHERE id=?`, l.ID).Scan(&value, &hash); err != nil {
		respondError(w, 500, "failed to load link")
		return
	}
	if value == "" {
		respondError(w, 409, "旧链接无法还原，可确认重新生成")
		return
	}
	token, err := a.decryptLongLinkToken(value, l.ID)
	if err != nil || hashToken(token) != hash {
		respondError(w, 500, "无法读取链接，请联系管理员")
		return
	}
	respondJSON(w, 200, map[string]string{"token": token})
}
func (a *App) handleRotateLongLink(w http.ResponseWriter, r *http.Request) {
	longLinkHeaders(w)
	a.mailboxLifecycleMu.Lock()
	defer a.mailboxLifecycleMu.Unlock()
	actor := currentUser(r)
	if !longLinkAdmin(r) && (!longLinkOwnerAllowed(actor) || !userHasPermission(actor, PermissionLongLinksCreate)) {
		respondError(w, 403, "没有生成长效链接的权限")
		return
	}
	if strings.TrimSpace(a.cfg.LongLinkSecretKey) == "" {
		respondError(w, 503, "链接加密密钥未配置")
		return
	}
	l, err := a.managedLongLink(r)
	if err != nil {
		respondError(w, 404, "link not found")
		return
	}
	if a.longLinkStatus(r.Context(), l) != "active" {
		respondError(w, 409, "链接已失效，请重新生成")
		return
	}
	var req struct {
		Version int `json:"version"`
	}
	if err = decodeJSON(r, &req); err != nil {
		badRequest(w, err)
		return
	}
	if req.Version != l.Version {
		respondError(w, 409, "链接已变化，请刷新后重试")
		return
	}
	owner, err := a.userByID(r.Context(), l.OwnerID)
	if err != nil || !longLinkOwnerAllowed(owner) {
		respondError(w, 403, "没有生成长效链接的权限")
		return
	}
	input := longLinkInput{Name: l.Name, ExpiresAt: l.ExpiresAt, IncludeHistory: l.IncludeHistory, AllowAttachments: l.AllowAttachments}
	if _, err = a.validateLongLinkInput(&input, owner); err != nil {
		badRequest(w, err)
		return
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		respondError(w, 500, "failed to start transaction")
		return
	}
	defer tx.Rollback()
	if err = a.lockUserQuotaRowTx(r.Context(), tx, owner.ID); err != nil {
		respondError(w, 500, "quota lock failed")
		return
	}
	res, err := tx.ExecContext(r.Context(), `UPDATE mailbox_long_links SET revoked_at=?,version=version+1 WHERE id=? AND version=? AND revoked_at=''`, a.now().UTC().Format(time.RFC3339Nano), l.ID, l.Version)
	if err != nil {
		respondError(w, 500, "failed to revoke link")
		return
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		respondError(w, 409, "链接已变化，请刷新后重试")
		return
	}
	fresh, err := a.createLongLinkTx(r.Context(), tx, actor, owner, l.MailboxID, l.Address, input, l.passwordHash)
	if err != nil {
		badRequest(w, err)
		return
	}
	if err = tx.Commit(); err != nil {
		respondError(w, 500, "failed to save link")
		return
	}
	respondJSON(w, 201, fresh)
}

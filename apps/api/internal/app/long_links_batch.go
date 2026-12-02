package app

import (
	"context"
	"crypto/rand"
	"errors"
	"math/big"
	"net/http"
	"strings"
)

func randomLongLinkLocalPart() (string, error) {
	const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
	raw := make([]byte, 8)
	limit := big.NewInt(int64(len(alphabet)))
	for i := range raw {
		n, err := rand.Int(rand.Reader, limit)
		if err != nil {
			return "", err
		}
		raw[i] = alphabet[n.Int64()]
	}
	return string(raw), nil
}

func (a *App) handleLongLinkOptions(w http.ResponseWriter, r *http.Request) {
	longLinkHeaders(w)
	domains := []map[string]string{}
	rows, err := a.db.QueryContext(r.Context(), `SELECT id,name FROM domains WHERE status='active' ORDER BY name`)
	if err != nil {
		respondError(w, 500, "failed to load domains")
		return
	}
	for rows.Next() {
		var id, name string
		if err = rows.Scan(&id, &name); err != nil {
			break
		}
		domains = append(domains, map[string]string{"id": id, "name": name})
	}
	re := rows.Err()
	rows.Close()
	if err != nil || re != nil {
		respondError(w, 500, "failed to load domains")
		return
	}
	rows, err = a.db.QueryContext(r.Context(), `SELECT id,email FROM users WHERE disabled=0 ORDER BY email`)
	if err != nil {
		respondError(w, 500, "failed to load owners")
		return
	}
	owners := []map[string]string{}
	for rows.Next() {
		var id, email string
		if err = rows.Scan(&id, &email); err != nil {
			break
		}
		owners = append(owners, map[string]string{"id": id, "email": email})
	}
	re = rows.Err()
	rows.Close()
	if err != nil || re != nil {
		respondError(w, 500, "failed to load owners")
		return
	}
	respondJSON(w, 200, map[string]any{"domains": domains, "owners": owners})
}

func (a *App) handleCreateNewLongLinks(w http.ResponseWriter, r *http.Request, req longLinkInput) {
	if req.Mode != "random" && req.Mode != "custom" {
		respondError(w, 400, "生成方式无效")
		return
	}
	if len(req.MailboxIDs) > 0 {
		respondError(w, 400, "新建方式不能同时选择已有邮箱")
		return
	}
	if req.Mode == "random" && (req.Count < 1 || req.Count > 100 || len(req.Addresses) > 0) || req.Mode == "custom" && (len(req.Addresses) < 1 || len(req.Addresses) > 100) {
		respondError(w, 400, "每批只能生成1-100个邮箱")
		return
	}
	ownerID := strings.TrimSpace(req.OwnerID)
	if ownerID == "" {
		ownerID = currentUser(r).ID
	}
	owner, err := a.userByID(r.Context(), ownerID)
	if err != nil || !longLinkOwnerAllowed(owner) {
		respondError(w, 400, "邮箱所有者没有长效链接使用权限")
		return
	}
	domain, err := a.domainByID(r.Context(), req.DomainID)
	if err != nil || domain.Status != "active" {
		respondError(w, 400, "域名不存在或已停用")
		return
	}
	hash, err := a.validateLongLinkInput(&req, owner)
	if err != nil {
		badRequest(w, err)
		return
	}
	inputs := req.Addresses
	if req.Mode == "random" {
		inputs = make([]string, req.Count)
	}
	a.mailboxLifecycleMu.RLock()
	defer a.mailboxLifecycleMu.RUnlock()
	items := []LongLink{}
	failures := []map[string]string{}
	seen := map[string]bool{}
	for _, input := range inputs {
		local := strings.TrimSpace(input)
		if req.Mode == "random" {
			local, err = randomLongLinkLocalPart()
			if err != nil {
				failures = append(failures, map[string]string{"mailboxId": "", "error": "生成失败，请重试"})
				continue
			}
		}
		if strings.Contains(local, "@") {
			parts := strings.Split(local, "@")
			if len(parts) != 2 || !strings.EqualFold(parts[1], domain.Name) {
				failures = append(failures, map[string]string{"mailboxId": input, "error": "自定义邮箱必须属于所选域名"})
				continue
			}
			local = parts[0]
		}
		clean, e := requireCleanLocalPart(local)
		if e != nil {
			failures = append(failures, map[string]string{"mailboxId": input, "error": e.Error()})
			continue
		}
		address := clean + "@" + domain.Name
		if seen[address] {
			failures = append(failures, map[string]string{"mailboxId": address, "error": "本批次邮箱地址重复"})
			continue
		}
		seen[address] = true
		l, e := a.createNewLongLink(r.Context(), currentUser(r), owner, req, clean, address, hash)
		if e != nil {
			failures = append(failures, map[string]string{"mailboxId": address, "error": e.Error()})
			continue
		}
		items = append(items, l)
	}
	status := 201
	if len(items) == 0 {
		status = 200
	}
	respondJSON(w, status, map[string]any{"items": items, "failures": failures})
}

func (a *App) createNewLongLink(ctx context.Context, actor, owner *User, req longLinkInput, local, address, hash string) (LongLink, error) {
	var empty LongLink
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return empty, errors.New("生成失败，请重试")
	}
	defer tx.Rollback()
	if err = a.lockUserQuotaRowTx(ctx, tx, owner.ID); err != nil {
		return empty, errors.New("生成失败，请重试")
	}
	var exists int
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM mailboxes WHERE address=?`, address).Scan(&exists); err != nil {
		return empty, errors.New("生成失败，请重试")
	}
	if exists > 0 {
		return empty, errors.New("该邮箱已注册，请更换创建")
	}
	var passwordHash string
	var disabled int
	if err = tx.QueryRowContext(ctx, `SELECT password_hash,disabled FROM users WHERE id=?`, owner.ID).Scan(&passwordHash, &disabled); err != nil || disabled != 0 {
		return empty, errors.New("邮箱所有者不可用")
	}
	id, err := a.createMailboxWithPasswordHashTx(ctx, tx, owner.ID, req.DomainID, local, address, passwordHash, 0, "active", owner)
	if err != nil {
		if errors.Is(err, errMailboxCountLimitReached) || errors.Is(err, errMailboxDailyLimitReached) {
			return empty, err
		}
		return empty, errors.New("新建邮箱失败，请检查地址和配额")
	}
	link, err := a.createLongLinkTx(ctx, tx, actor, owner, id, address, req, hash)
	if err != nil {
		return empty, err
	}
	if err = tx.Commit(); err != nil {
		return empty, errors.New("生成失败，请重试")
	}
	return link, nil
}

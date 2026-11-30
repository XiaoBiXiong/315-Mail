package app

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var errMailboxRetention = errors.New("released mailbox is protected by retention")

func (a *App) mailboxRetentionWorker(ctx context.Context) {
	for {
		count, err := a.cleanupExpiredMailboxes(ctx)
		if err != nil && ctx.Err() == nil {
			a.log.Warn("mailbox retention cleanup deferred", "error", err)
		}
		interval := time.Minute
		if count >= 1000 {
			interval = time.Second
		}
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (a *App) cleanupExpiredMailboxes(ctx context.Context) (int, error) {
	count := 0
	var failures []error
	var afterExpiry, afterID string
	now := a.now().UTC()
	cutoff := now.Add(time.Second).Format(time.RFC3339Nano)
	for batch := 0; batch < 10; batch++ {
		rows, err := a.db.QueryContext(ctx, `SELECT m.id,mm.release_expires_at FROM mailbox_management mm JOIN mailboxes m ON m.id=mm.mailbox_id AND mm.owner_user_id=m.user_id WHERE m.status='released' AND mm.released_at IS NOT NULL AND mm.release_expires_at<=? AND (mm.release_expires_at>? OR (mm.release_expires_at=? AND m.id>?)) ORDER BY mm.release_expires_at,m.id LIMIT 100`, cutoff, afterExpiry, afterExpiry, afterID)
		if err != nil {
			return count, errors.Join(append(failures, err)...)
		}
		var ids []string
		pageSize := 0
		for rows.Next() {
			var id, expires string
			if err = rows.Scan(&id, &expires); err != nil {
				rows.Close()
				return count, errors.Join(append(failures, err)...)
			}
			pageSize++
			afterExpiry, afterID = expires, id
			deadline, err := time.Parse(time.RFC3339Nano, expires)
			if err == nil && !now.Before(deadline) {
				ids = append(ids, id)
			}
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return count, errors.Join(append(failures, err)...)
		}
		for _, id := range ids {
			if err := ctx.Err(); err != nil {
				return count, errors.Join(append(failures, err)...)
			}
			deleted, err := a.cleanupExpiredMailbox(ctx, id)
			if err != nil {
				failures = append(failures, err)
			}
			if deleted {
				count++
			}
		}
		if pageSize < 100 {
			break
		}
	}
	return count, errors.Join(failures...)
}

func (a *App) cleanupExpiredMailbox(ctx context.Context, id string) (bool, error) {
	a.mailboxLifecycleMu.Lock()
	defer a.mailboxLifecycleMu.Unlock()
	a.collectionMu.Lock()
	defer a.collectionMu.Unlock()
	a.maildirSyncMu.Lock()
	defer a.maildirSyncMu.Unlock()
	// Resolve owner before opening a transaction (SQLite uses a single connection).
	var owner string
	if err := a.db.QueryRowContext(ctx, `SELECT user_id FROM mailboxes WHERE id=?`, id).Scan(&owner); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	var staged transferPurge
	committed := false
	defer func() { _ = tx.Rollback(); a.finishTransferPurge(&staged, committed) }()
	address, status, email, err := a.lockManagedMailbox(ctx, tx, owner, id)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if status != "released" {
		return false, nil
	}
	var username string
	var legacyEnabled int
	if err = tx.QueryRowContext(ctx, `SELECT username,legacy_enabled FROM account_identities WHERE user_id=?`, owner).Scan(&username, &legacyEnabled); err != nil || username == "" {
		return false, errMailboxRetention
	}
	if legacyEnabled != 0 && normalizeEmail(address) == normalizeEmail(email) {
		return false, errMailboxRetention
	}
	var expires string
	if err = tx.QueryRowContext(ctx, `SELECT release_expires_at FROM mailbox_management WHERE mailbox_id=? AND owner_user_id=? AND released_at IS NOT NULL`, id, owner).Scan(&expires); err != nil {
		return false, err
	}
	deadline, err := time.Parse(time.RFC3339Nano, expires)
	if err != nil {
		return false, err
	}
	if a.now().UTC().Before(deadline) {
		return false, nil
	}
	var n int
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM domain_collections WHERE target_mailbox_id=?`, id).Scan(&n); err != nil {
		return false, err
	}
	if n > 0 {
		return false, errCollectionTargetInUse
	}
	// Reuse the transfer deletion implementation: validate paths, stage files,
	// delete database rows transactionally, then remove staged files after commit.
	if err = a.purgeTransferMessages(ctx, tx, id, &staged); err != nil {
		return false, err
	}
	if err = a.stageExpiredMailboxFiles(ctx, tx, id, &staged); err != nil {
		return false, err
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM mailboxes WHERE id=? AND user_id=? AND status='released'`, id, owner)
	if err != nil {
		return false, err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return false, errMailboxRetention
	}
	if err = tx.Commit(); err != nil {
		return false, err
	}
	committed = true
	return true, nil
}

// Expired mailboxes also lose Dovecot caches, indexes and subscriptions before
// the address becomes reusable. Staging shares the deletion rollback protocol.
func (a *App) stageExpiredMailboxFiles(ctx context.Context, tx *sql.Tx, id string, staged *transferPurge) error {
	if strings.TrimSpace(a.cfg.MaildirRoot) == "" {
		return nil
	}
	var local, domain string
	if err := tx.QueryRowContext(ctx, `SELECT m.local_part,d.name FROM mailboxes m JOIN domains d ON d.id=m.domain_id WHERE m.id=?`, id).Scan(&local, &domain); err != nil {
		return err
	}
	base, err := filepath.Abs(a.cfg.MaildirRoot)
	if err != nil {
		return err
	}
	root := filepath.Join(base, domain, local)
	if !pathWithin(base, root) {
		return errors.New("invalid expired mailbox directory")
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	realBase, err := filepath.EvalSymlinks(base)
	if err != nil {
		return err
	}
	if realRoot != filepath.Join(realBase, domain, local) {
		return errors.New("expired mailbox directory escapes mail root")
	}
	var paths []string
	err = filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if d.Type()&os.ModeSymlink != 0 {
			return errors.New("symlink in expired mailbox directory")
		}
		if d.IsDir() {
			// The first pass already staged messages here; never stage its recovery
			// manifests or files again.
			for _, dir := range staged.dirs {
				if path == dir {
					return filepath.SkipDir
				}
			}
			if strings.HasPrefix(d.Name(), ".transfer-cleanup-") {
				return errors.New("existing mailbox recovery staging requires inspection")
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return errors.New("nonregular file in expired mailbox directory")
		}
		paths = append(paths, path)
		return nil
	})
	if err != nil {
		return err
	}
	for _, path := range paths {
		if err := staged.stage(path, root); err != nil {
			return err
		}
	}
	return nil
}

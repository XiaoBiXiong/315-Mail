package app

import (
	"context"
	"database/sql"
	"fmt"
)

type storageQueryer interface {
	dbQueryer
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func (a *App) userStorageLimit(ctx context.Context, db storageQueryer, userID string) (int64, error) {
	var role string
	if err := db.QueryRowContext(ctx, `SELECT role FROM users WHERE id=?`, userID).Scan(&role); err != nil {
		return 0, err
	}
	if role == "admin" {
		return 0, nil
	}
	rows, err := db.QueryContext(ctx, `SELECT pg.limits_json FROM permission_groups pg WHERE pg.id=? AND NOT EXISTS (SELECT 1 FROM user_permission_groups upg JOIN permission_groups assigned ON assigned.id=upg.group_id WHERE upg.user_id=? AND assigned.id NOT IN (?,?)) UNION ALL SELECT pg.limits_json FROM permission_groups pg JOIN user_permission_groups upg ON upg.group_id=pg.id WHERE upg.user_id=? AND pg.id NOT IN (?,?)`, PermissionGroupRegular, userID, PermissionGroupSuperAdmin, PermissionGroupRegular, userID, PermissionGroupSuperAdmin, PermissionGroupRegular)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	limits := minimalLimits()
	found := false
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return 0, err
		}
		limits = mergePermissionLimits(limits, decodeStoredLimits(raw))
		found = true
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	if !found {
		limits = defaultPermissionLimits()
	}
	return int64(limits.TotalStorageMB) * 1024 * 1024, nil
}

func userStorageUsed(ctx context.Context, db dbQueryer, userID string) (int64, error) {
	var used int64
	err := db.QueryRowContext(ctx, `SELECT COALESCE(SUM(m.size_bytes),0) FROM messages m JOIN mailboxes mb ON mb.id=m.mailbox_id WHERE mb.user_id=?`, userID).Scan(&used)
	return used, err
}

func (a *App) ensureUserStorageAvailable(ctx context.Context, db storageQueryer, userID string, addBytes int64) error {
	if addBytes <= 0 {
		return nil
	}
	limit, err := a.userStorageLimit(ctx, db, userID)
	if err != nil {
		return err
	}
	if limit == 0 {
		return nil
	}
	used, err := userStorageUsed(ctx, db, userID)
	if err != nil {
		return err
	}
	if addBytes > limit-used {
		return fmt.Errorf("%w: user total storage quota exceeded", errMailboxQuotaExceeded)
	}
	return nil
}

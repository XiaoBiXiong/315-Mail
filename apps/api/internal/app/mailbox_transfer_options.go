package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

var transferColumns = []struct{ name, definition string }{
	{"keep_messages", "INTEGER NOT NULL DEFAULT 1"},
	{"cooldown_until", "VARCHAR(35) NOT NULL DEFAULT ''"},
	{"transfer_note", "TEXT"},
}

func (a *App) ensureTransferColumns(ctx context.Context) error {
	for _, c := range append(append([]struct{ name, definition string }{}, transferColumns...), transferRecallColumns...) {
		if err := a.ensureTableColumn(ctx, "mailbox_push_requests", c.name, "ALTER TABLE mailbox_push_requests ADD COLUMN "+c.name+" "+c.definition); err != nil {
			return err
		}
	}
	return nil
}

func migrateExternalSchemaV14(ctx context.Context, conn *sql.Conn, driver string) error {
	var version int
	if err := conn.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0) FROM schema_migrations`).Scan(&version); err != nil {
		return err
	}
	if version >= 14 {
		return nil
	}
	if version != 13 {
		return errors.New("unexpected schema before v14")
	}
	for _, c := range transferColumns {
		// MySQL DDL can commit before the migration marker is written.
		query := `SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='mailbox_push_requests' AND column_name=?`
		if driver == databaseDriverPostgres {
			query = `SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='mailbox_push_requests' AND column_name=$1`
		}
		var n int
		if err := conn.QueryRowContext(ctx, query, c.name).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			if _, err := conn.ExecContext(ctx, "ALTER TABLE mailbox_push_requests ADD COLUMN "+c.name+" "+c.definition); err != nil {
				return err
			}
		}
	}
	_, err := conn.ExecContext(ctx, `INSERT INTO schema_migrations(version,name,applied_at) VALUES(14,'external_schema_v14_transfer_options',CURRENT_TIMESTAMP)`)
	return err
}

func pathWithin(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

func (a *App) purgeTransferMessages(ctx context.Context, tx *sql.Tx, mailboxID string, staged *transferPurge) error {
	var local, domain string
	if err := tx.QueryRowContext(ctx, `SELECT m.local_part,d.name FROM mailboxes m JOIN domains d ON d.id=m.domain_id WHERE m.id=?`, mailboxID).Scan(&local, &domain); err != nil {
		return err
	}
	root := ""
	if strings.TrimSpace(a.cfg.MaildirRoot) != "" {
		base, err := filepath.Abs(a.cfg.MaildirRoot)
		if err != nil {
			return err
		}
		root = filepath.Join(base, domain, local, "Maildir")
		if !pathWithin(base, root) {
			return errors.New("invalid mailbox directory")
		}
		if resolved, err := filepath.EvalSymlinks(root); err == nil {
			realBase, err := filepath.EvalSymlinks(base)
			if err != nil {
				return err
			}
			if resolved != filepath.Join(realBase, domain, local, "Maildir") {
				return errors.New("mailbox directory escapes mail root")
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	dataRoot, err := filepath.Abs(a.cfg.DataDir)
	if err != nil {
		return err
	}
	files := map[string]bool{}
	check := func(path, base string) error {
		if path == "" {
			return nil
		}
		abs, err := filepath.Abs(path)
		if err != nil {
			return err
		}
		if base == "" || !pathWithin(base, abs) {
			return errors.New("mail file outside its mailbox")
		}
		info, err := os.Lstat(abs)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return errors.New("mail file is not regular")
		}
		resolved, err := filepath.EvalSymlinks(abs)
		if err != nil {
			return err
		}
		resolvedBase, err := filepath.EvalSymlinks(base)
		if err != nil {
			return err
		}
		if !pathWithin(resolvedBase, resolved) {
			return errors.New("mail file escapes its directory")
		}
		files[abs] = true
		return nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT raw_path FROM messages WHERE mailbox_id=?`, mailboxID)
	if err != nil {
		return err
	}
	var rawPaths []string
	for rows.Next() {
		var p string
		if err = rows.Scan(&p); err != nil {
			rows.Close()
			return err
		}
		rawPaths = append(rawPaths, p)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, p := range rawPaths {
		if err = check(p, root); err != nil {
			return err
		}
	}
	rows, err = tx.QueryContext(ctx, `SELECT a.storage_path FROM attachments a JOIN messages m ON m.id=a.message_id WHERE m.mailbox_id=?`, mailboxID)
	if err != nil {
		return err
	}
	var attachments []string
	for rows.Next() {
		var p string
		if err = rows.Scan(&p); err != nil {
			rows.Close()
			return err
		}
		attachments = append(attachments, p)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, p := range attachments {
		if err = check(p, dataRoot); err != nil {
			return err
		}
	}
	if root != "" {
		err = filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
			if errors.Is(walkErr, os.ErrNotExist) && path == root {
				return nil
			}
			if walkErr != nil {
				return walkErr
			}
			if d.Type()&os.ModeSymlink != 0 {
				return errors.New("symlink in mailbox directory")
			}
			if !d.IsDir() && (filepath.Base(filepath.Dir(path)) == "cur" || filepath.Base(filepath.Dir(path)) == "new") {
				return check(path, root)
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	for path := range files {
		if err = ctx.Err(); err != nil {
			return err
		}
		base := dataRoot
		if root != "" && pathWithin(root, path) {
			base = root
		}
		if err = staged.stage(path, base); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM messages WHERE mailbox_id=?`, mailboxID); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE folders SET highest_modseq=highest_modseq+1 WHERE mailbox_id=?`, mailboxID)
	return err
}

type transferPurge struct {
	moves map[string]string
	dirs  []string
}

func (p *transferPurge) stage(path, base string) error {
	if p.moves == nil {
		p.moves = map[string]string{}
	}
	dir, err := os.MkdirTemp(base, ".transfer-cleanup-")
	if err != nil {
		return err
	}
	p.dirs = append(p.dirs, dir)
	dest := filepath.Join(dir, "message")
	manifest, _ := json.Marshal(map[string]string{"original": path, "staged": dest})
	if err = os.WriteFile(filepath.Join(dir, "recovery.json"), manifest, 0600); err != nil {
		return err
	}
	if err = os.Rename(path, dest); err != nil {
		return fmt.Errorf("stage mailbox file: %w", err)
	}
	p.moves[path] = dest
	return nil
}
func (a *App) finishTransferPurge(p *transferPurge, committed bool) {
	failed := false
	for original, staged := range p.moves {
		var err error
		if committed {
			err = os.Remove(staged)
		} else {
			if _, e := os.Lstat(original); e == nil {
				err = errors.New("restore path already exists")
			} else if !errors.Is(e, os.ErrNotExist) {
				err = e
			} else {
				err = os.Rename(staged, original)
			}
		}
		if err != nil {
			failed = true
			a.log.Error("transfer file cleanup requires recovery", "path", staged, "error", err)
		}
	}
	if failed {
		return
	}
	for _, dir := range p.dirs {
		_ = os.Remove(filepath.Join(dir, "recovery.json"))
		_ = os.Remove(dir)
	}
}

package app

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
)

// Track only files created by this transaction; never remove pre-existing files.
type messageTransaction struct {
	*sql.Tx
	files    []string
	finished bool
}

func (a *App) beginMessageTransaction(ctx context.Context) (*messageTransaction, error) {
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	return &messageTransaction{Tx: tx}, nil
}

func (tx *messageTransaction) Commit() error {
	err := tx.Tx.Commit()
	// A lost commit acknowledgement must not cause deletion of committed data.
	tx.finished = true
	return err
}

func (tx *messageTransaction) Rollback() error {
	err := tx.Tx.Rollback()
	if !tx.finished && (err == nil || errors.Is(err, sql.ErrTxDone)) {
		for _, path := range tx.files {
			_ = os.Remove(path)
			_ = os.Remove(filepath.Dir(path)) // Remove the directory only when empty.
		}
		tx.finished = true
	}
	return err
}

func (a *App) deleteMessage(ctx context.Context, messageID string) error {
	a.maildirSyncMu.Lock()
	defer a.maildirSyncMu.Unlock()
	err := a.deleteMessageLocked(ctx, messageID)
	if err != nil {
		a.log.Error("message deletion failed", "message_id", messageID, "error", err)
	}
	return err
}

func (a *App) deleteMessageLocked(ctx context.Context, messageID string) error {
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	var staged transferPurge
	committed := false
	defer func() { _ = tx.Rollback(); a.finishTransferPurge(&staged, committed) }()
	var folderID sql.NullString
	var rawPath string
	err = tx.QueryRowContext(ctx, `SELECT folder_id,raw_path FROM messages WHERE id=?`, messageID).Scan(&folderID, &rawPath)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	paths := map[string]string{}
	if rawPath != "" {
		paths[rawPath] = a.cfg.MaildirRoot
	}
	rows, err := tx.QueryContext(ctx, `SELECT storage_path FROM attachments WHERE message_id=?`, messageID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var path string
		if err = rows.Scan(&path); err != nil {
			rows.Close()
			return err
		}
		paths[path] = a.cfg.DataDir
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for path, base := range paths {
		if err = stageMailFile(&staged, path, base); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM messages WHERE id=?`, messageID); err != nil {
		return err
	}
	if folderID.Valid && folderID.String != "" {
		if _, err = a.bumpFolderModSeqWithDB(ctx, tx, folderID.String); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	committed = true
	return nil
}

func stageMailFile(staged *transferPurge, path, base string) error {
	if base == "" {
		return errors.New("mail file root unavailable")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	root, err := filepath.Abs(base)
	if err != nil {
		return err
	}
	if !pathWithin(root, abs) {
		return errors.New("mail file outside storage root")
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
	realPath, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return err
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return err
	}
	if !pathWithin(realRoot, realPath) {
		return errors.New("mail file escapes storage root")
	}
	return staged.stage(abs, root)
}

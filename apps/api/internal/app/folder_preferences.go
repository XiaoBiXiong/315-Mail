package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"
)

type folderOrderPreference struct {
	Order []string `json:"order"`
}

func validateFolderOrder(order []string) error {
	if order == nil || len(order) > 256 {
		return errors.New("invalid folder order")
	}
	seen := make(map[string]bool, len(order))
	for _, key := range order {
		valid := key == "starred" || key == "scheduled" || key == "sendQueue"
		for _, prefix := range []string{"folder:", "custom:"} {
			if strings.HasPrefix(key, prefix) && len(key) > len(prefix) {
				valid = true
			}
		}
		if !valid || len(key) > 512 || !utf8.ValidString(key) || strings.IndexFunc(key, unicode.IsControl) >= 0 || seen[key] {
			return errors.New("invalid folder order")
		}
		seen[key] = true
	}
	return nil
}

func (a *App) handleGetFolderOrder(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	var raw string
	if err := a.db.QueryRowContext(r.Context(), `SELECT COALESCE(folder_order_json,'[]') FROM users WHERE id=?`, currentUser(r).ID).Scan(&raw); err != nil {
		respondError(w, http.StatusInternalServerError, "failed to load folder order")
		return
	}
	pref := folderOrderPreference{Order: []string{}}
	if err := json.Unmarshal([]byte(raw), &pref.Order); err != nil || validateFolderOrder(pref.Order) != nil {
		respondError(w, http.StatusInternalServerError, "failed to load folder order")
		return
	}
	respondJSON(w, http.StatusOK, pref)
}

func (a *App) handleSaveFolderOrder(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if origin := r.Header.Get("Origin"); origin != "" && origin != strings.TrimRight(a.cfg.PublicBaseURL, "/") {
		respondError(w, http.StatusForbidden, "invalid origin")
		return
	}
	var pref folderOrderPreference
	if err := decodeJSONWithLimit(r, &pref, 128*1024); err != nil {
		badRequest(w, err)
		return
	}
	if err := validateFolderOrder(pref.Order); err != nil {
		badRequest(w, err)
		return
	}
	raw, err := json.Marshal(pref.Order)
	if err != nil {
		respondError(w, http.StatusInternalServerError, "failed to save folder order")
		return
	}
	if _, err = a.db.ExecContext(r.Context(), `UPDATE users SET folder_order_json=? WHERE id=?`, string(raw), currentUser(r).ID); err != nil {
		respondError(w, http.StatusInternalServerError, "failed to save folder order")
		return
	}
	respondJSON(w, http.StatusOK, pref)
}

func migrateExternalSchemaV13(ctx context.Context, conn *sql.Conn, driver string) error {
	var version int
	if err := conn.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0) FROM schema_migrations`).Scan(&version); err != nil {
		return err
	}
	if version >= 13 {
		return nil
	}
	if version != 12 {
		return errors.New("unexpected schema before v13")
	}
	var executor externalSchemaExecutor = conn
	var tx *sql.Tx
	if driver == databaseDriverPostgres {
		var err error
		tx, err = conn.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		executor = tx
	}
	columnType := "TEXT"
	if driver == databaseDriverMySQL {
		columnType = "LONGTEXT"
	}
	if _, err := executor.ExecContext(ctx, `ALTER TABLE users ADD COLUMN folder_order_json `+columnType); err != nil {
		if driver != databaseDriverMySQL || !strings.Contains(strings.ToLower(err.Error()), "duplicate column") {
			return err
		}
	}
	if _, err := executor.ExecContext(ctx, `INSERT INTO schema_migrations(version,name,applied_at) VALUES(13,'external_schema_v13_folder_order',CURRENT_TIMESTAMP)`); err != nil {
		return err
	}
	if tx != nil {
		return tx.Commit()
	}
	return nil
}

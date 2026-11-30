package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

type profileOrderPreference struct {
	Order []string `json:"order"`
}

func validateProfileOrder(order []string) error {
	if order == nil || len(order) > 9 {
		return errors.New("invalid profile menu order")
	}
	valid := map[string]bool{"profile": true, "apiTokens": true, "mailboxes": true, "clients": true, "signatures": true, "cleanup": true, "rules": true, "blocked": true, "stats": true}
	seen := map[string]bool{}
	for _, key := range order {
		if !valid[key] || seen[key] {
			return errors.New("invalid profile menu order")
		}
		seen[key] = true
	}
	return nil
}

func (a *App) handleGetProfileOrder(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	var raw string
	if err := a.db.QueryRowContext(r.Context(), `SELECT COALESCE(profile_order_json,'[]') FROM users WHERE id=?`, currentUser(r).ID).Scan(&raw); err != nil {
		respondError(w, http.StatusInternalServerError, "failed to load profile menu order")
		return
	}
	pref := profileOrderPreference{Order: []string{}}
	if err := json.Unmarshal([]byte(raw), &pref.Order); err != nil || validateProfileOrder(pref.Order) != nil {
		respondError(w, http.StatusInternalServerError, "failed to load profile menu order")
		return
	}
	respondJSON(w, http.StatusOK, pref)
}

func (a *App) handleSaveProfileOrder(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	if origin := r.Header.Get("Origin"); origin != "" && origin != strings.TrimRight(a.cfg.PublicBaseURL, "/") {
		respondError(w, http.StatusForbidden, "invalid origin")
		return
	}
	var pref profileOrderPreference
	if err := decodeJSONWithLimit(r, &pref, 128*1024); err != nil {
		badRequest(w, err)
		return
	}
	if err := validateProfileOrder(pref.Order); err != nil {
		badRequest(w, err)
		return
	}
	raw, err := json.Marshal(pref.Order)
	if err != nil {
		respondError(w, http.StatusInternalServerError, "failed to save profile menu order")
		return
	}
	if _, err = a.db.ExecContext(r.Context(), `UPDATE users SET profile_order_json=? WHERE id=?`, string(raw), currentUser(r).ID); err != nil {
		respondError(w, http.StatusInternalServerError, "failed to save profile menu order")
		return
	}
	respondJSON(w, http.StatusOK, pref)
}

func migrateExternalSchemaV15(ctx context.Context, conn *sql.Conn, driver string) error {
	var version int
	if err := conn.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0) FROM schema_migrations`).Scan(&version); err != nil {
		return err
	}
	if version >= 15 {
		return nil
	}
	if version != 14 {
		return errors.New("unexpected schema before v15")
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
	if _, err := executor.ExecContext(ctx, `ALTER TABLE users ADD COLUMN profile_order_json `+columnType); err != nil {
		if driver != databaseDriverMySQL || !strings.Contains(strings.ToLower(err.Error()), "duplicate column") {
			return err
		}
	}
	if _, err := executor.ExecContext(ctx, `INSERT INTO schema_migrations(version,name,applied_at) VALUES(15,'external_schema_v15_profile_order',CURRENT_TIMESTAMP)`); err != nil {
		return err
	}
	if tx != nil {
		return tx.Commit()
	}
	return nil
}

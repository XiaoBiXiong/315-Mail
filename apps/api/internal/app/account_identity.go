package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

var usernamePattern = regexp.MustCompile(`^[a-z0-9_.+!！@#￥¥%&*-]{5,32}$`)

func accountIdentityTable() string {
	return `CREATE TABLE account_identities (
  user_id VARCHAR(64) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  username VARCHAR(32) NOT NULL UNIQUE,
  legacy_enabled INTEGER NOT NULL DEFAULT 0
 )`
}

func normalizeUsername(value string) (string, error) {
	value = strings.ToLower(strings.TrimSpace(value))
	if !usernamePattern.MatchString(value) {
		return "", errors.New("用户名需为5至32位字母、数字或常用符号")
	}
	return value, nil
}

func (a *App) migrateAccountIdentities(ctx context.Context) error {
	rows, err := a.db.QueryContext(ctx, `SELECT id,email FROM users ORDER BY CASE WHEN email=? THEN 0 ELSE 1 END,created_at,id`, normalizeEmail(a.cfg.AdminEmail))
	if err != nil {
		return err
	}
	var users []User
	for rows.Next() {
		var u User
		if err = rows.Scan(&u.ID, &u.Email); err != nil {
			rows.Close()
			return err
		}
		users = append(users, u)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for i := range users {
		if err = a.attachAccountIdentity(ctx, &users[i]); err != nil {
			return err
		}
	}
	return nil
}

func (a *App) attachAccountIdentity(ctx context.Context, u *User) error {
	err := a.db.QueryRowContext(ctx, `SELECT username FROM account_identities WHERE user_id=?`, u.ID).Scan(&u.Username)
	if err == nil {
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	base := strings.SplitN(strings.ToLower(u.Email), "@", 2)[0]
	var clean strings.Builder
	for _, c := range base {
		if c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '_' || c == '.' || c == '-' {
			clean.WriteRune(c)
		}
	}
	base = strings.Trim(clean.String(), "_.-")
	if len(base) < 5 {
		base = "user_" + base
	}
	if len(base) > 24 {
		base = base[:24]
	}
	if base == "user_" {
		base = "account"
	}
	for n := 0; n < 100; n++ {
		candidate := base
		if n > 0 {
			candidate = fmt.Sprintf("%s_%d", base, n)
		}
		statement := `INSERT INTO account_identities(user_id,username,legacy_enabled) VALUES(?,?,?) ON CONFLICT DO NOTHING`
		if a.cfg.DBDriver == databaseDriverMySQL {
			statement = `INSERT IGNORE INTO account_identities(user_id,username,legacy_enabled) VALUES(?,?,?)`
		}
		if _, err = a.db.ExecContext(ctx, statement, u.ID, candidate, boolInt(strings.Contains(u.Email, "@"))); err != nil {
			return err
		}
		err = a.db.QueryRowContext(ctx, `SELECT username FROM account_identities WHERE user_id=?`, u.ID).Scan(&u.Username)
		if err == nil {
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	return errors.New("cannot allocate unique username")
}

func createAccountIdentityTx(ctx context.Context, tx *sql.Tx, id, username string) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO account_identities(user_id,username,legacy_enabled) VALUES(?,?,0)`, id, username)
	return err
}

func (a *App) resolveLoginIdentifier(ctx context.Context, identifier string) (string, error) {
	identifier = strings.ToLower(strings.TrimSpace(identifier))
	var email string
	err := a.db.QueryRowContext(ctx, `SELECT u.email FROM users u JOIN account_identities ai ON ai.user_id=u.id WHERE ai.username=?`, identifier).Scan(&email)
	if err == nil || !errors.Is(err, sql.ErrNoRows) {
		return email, err
	}
	if !strings.Contains(identifier, "@") {
		return "", sql.ErrNoRows
	}
	identifier = normalizeEmail(identifier)
	var id string
	err = a.db.QueryRowContext(ctx, `SELECT u.id,u.email FROM users u JOIN account_identities ai ON ai.user_id=u.id WHERE u.email=? AND ai.legacy_enabled=1`, identifier).Scan(&id, &email)
	if err != nil {
		return "", err
	}
	var owner, status string
	err = a.db.QueryRowContext(ctx, `SELECT user_id,status FROM mailboxes WHERE address=?`, identifier).Scan(&owner, &status)
	if errors.Is(err, sql.ErrNoRows) {
		return email, nil
	}
	if err != nil {
		return "", err
	}
	if owner != id || status != "active" {
		return "", sql.ErrNoRows
	}
	return email, nil
}

func revokeLegacyMailboxLogin(ctx context.Context, tx *sql.Tx, address string) error {
	_, err := tx.ExecContext(ctx, `UPDATE account_identities SET legacy_enabled=0 WHERE user_id IN (SELECT id FROM users WHERE email=?)`, normalizeEmail(address))
	return err
}

func migrateExternalSchemaV18(ctx context.Context, conn *sql.Conn, driver string) error {
	var version int
	if err := conn.QueryRowContext(ctx, `SELECT COALESCE(MAX(version),0) FROM schema_migrations`).Scan(&version); err != nil {
		return err
	}
	if version >= 18 {
		return nil
	}
	if version != 17 {
		return errors.New("unexpected schema before v18")
	}
	statement := accountIdentityTable()
	if driver == databaseDriverMySQL {
		statement = postgresTableToMySQL(statement)
	}
	statement = strings.Replace(statement, "CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ", 1)
	if _, err := conn.ExecContext(ctx, statement); err != nil {
		return err
	}
	_, err := conn.ExecContext(ctx, `INSERT INTO schema_migrations(version,name,applied_at) VALUES(18,'external_schema_v18_account_identity',CURRENT_TIMESTAMP)`)
	return err
}

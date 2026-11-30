package app

import (
	"context"
	"strings"
)

func (a *App) attachAdminMailboxDetails(ctx context.Context, users []*AdminUser) error {
	if len(users) == 0 {
		return nil
	}
	byID := make(map[string]*AdminUser, len(users))
	for _, user := range users {
		byID[user.ID] = user
		user.Mailboxes = []string{}
		user.MailboxDetails = []AdminMailboxSummary{}
	}
	for start := 0; start < len(users); start += 400 {
		end := start + 400
		if end > len(users) {
			end = len(users)
		}
		args := make([]any, 0, end-start)
		for _, user := range users[start:end] {
			args = append(args, user.ID)
		}
		rows, err := a.db.QueryContext(ctx, `SELECT user_id,id,address,status,created_at FROM mailboxes WHERE user_id IN (`+strings.TrimSuffix(strings.Repeat("?,", len(args)), ",")+`) ORDER BY created_at ASC,id ASC`, args...)
		if err != nil {
			return err
		}
		for rows.Next() {
			var owner, created string
			var item AdminMailboxSummary
			if err := rows.Scan(&owner, &item.ID, &item.Address, &item.Status, &created); err != nil {
				rows.Close()
				return err
			}
			item.CreatedAt = parseTime(created)
			user := byID[owner]
			user.Mailboxes = append(user.Mailboxes, item.Address)
			user.MailboxDetails = append(user.MailboxDetails, item)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
	}
	return nil
}

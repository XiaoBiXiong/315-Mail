package app

import (
	"context"
	"errors"
)

var errMailboxNotReceiving = errors.New("recipient mailbox is not receiving")

// Evaluate the specific base address before aliases, collection or catch-all.
// A paused or released known recipient must never become an unknown recipient.
const mailboxRecipientBlockedSQL = `SELECT COUNT(*) FROM mailboxes m
	LEFT JOIN mailbox_management mm ON mm.mailbox_id=m.id AND mm.owner_user_id=m.user_id
	WHERE m.address=? AND (m.status<>'active' OR COALESCE(mm.receiving_paused,0)<>0)`

func (a *App) mailboxRecipientBlocked(ctx context.Context, address string) (bool, error) {
	var n int
	err := a.db.QueryRowContext(ctx, mailboxRecipientBlockedSQL, baseRecipient(address)).Scan(&n)
	return n > 0, err
}

const mailboxCanReceiveSQL = `SELECT COUNT(*) FROM mailboxes m JOIN domains d ON d.id=m.domain_id JOIN users u ON u.id=m.user_id
	LEFT JOIN mailbox_management mm ON mm.mailbox_id=m.id AND mm.owner_user_id=m.user_id
	WHERE m.id=? AND m.status='active' AND d.status='active' AND u.disabled=0 AND COALESCE(mm.receiving_paused,0)=0`

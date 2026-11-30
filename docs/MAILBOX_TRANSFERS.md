# Mailbox transfers (browser session API)

> Historical implementation notes below. The current accepted-then-cooling workflow is documented in [MAILBOX_TRANSFER.md](MAILBOX_TRANSFER.md). The UI defaults to one minute; the server starts the countdown after acceptance, retains the original owner during cooling, and completes the transfer when cooling ends. Old acceptance timing and primary-login-mailbox restrictions below no longer describe current behavior.

`POST /api/me/mailboxes/{id}/transfer-requests` requires an authenticated owner with mail access.

JSON: `mailboxId` (must equal path ID), `toUserId`, `keepMessages` (boolean), `cooldownMinutes` (integer 1–1440), `note` (optional, up to 500 characters).

The default UI keeps emails with a one-hour cooling-off period. The sender can cancel before acceptance; the recipient can reject at any point, but can only accept after cooling off. Requests expire 24 hours after cooling off ends. The legacy `push-requests` route keeps its immediate, keep-mail behavior.

`GET /api/me/mailbox-push-requests` also returns `keepMessages`, `cooldownUntil`, and `note`. Existing identity fields retain their legacy casing. Acceptance, rejection and cancellation routes are unchanged.

Acceptance validates ownership, primary login mailbox protection, recipient mailbox and storage quotas, and queued sends. It rotates the mailbox password, revokes shares, and cancels pending scheduled sends. Discarding mail only happens on acceptance; request creation and cancellation never delete mail. The application's Maildir scan is serialized with resolution.

Discarded raw messages (including unindexed Maildir files) and attachments are staged in restricted temporary directories before database commit. A failed transaction restores staged files; after commit they are removed. Filesystem errors prevent ownership transfer. Abrupt process termination can leave `.transfer-cleanup-*` directories containing a recovery manifest; consult the request state and database before manual recovery, and never expose these files to the new owner. Do not delete recovery artifacts blindly.

SQLite adds three columns idempotently. PostgreSQL/MySQL use schema migration v14. Existing requests default to keeping mail with no extra cooling-off period. Deployment rollback to the previous binary does not require dropping these additive columns; pending configured requests must be resolved or disabled before rolling back because old code does not enforce their options.

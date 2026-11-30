# Personal center menu ordering

GET/POST `/api/me/profile-order` require browser session authentication; responses are private/no-store. Payload: `{"order":["profile","apiTokens","mailboxes","clients","signatures","cleanup","rules","blocked","stats"]}`. Lists may be partial or empty (reset); unknown/duplicate keys, extra fields and mismatched Origin are rejected. Identity comes only from authentication.

The preference in users.profile_order_json is independent of folder_order_json. It belongs to the user across mailboxes and browser logins, and does not follow mailbox ownership transfers. The UI first filters entries by permissions and then sorts them. Saving visible entries preserves hidden positions; restoring a permission reveals its existing position. Saving an order never grants permissions.

The sidebar supports desktop drag and a shared dialog with touch handles, keyboard arrows, save/cancel, failure retention and default reset. Pointer capture stays on the stable list container so moving a row does not cancel the gesture. SQLite adds a nullable TEXT column idempotently. PostgreSQL/MySQL schema v15 adds the column and a migration marker. Rollback may leave the additive column; never restore an old database over new mail.

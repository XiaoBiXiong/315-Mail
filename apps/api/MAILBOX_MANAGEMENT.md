# Mailbox self-service API

> Current behavior: released mailboxes are retained for 48 hours. Cleanup checks at startup and normally every minute, processing up to ten batches of 100; a full batch cycle schedules another pass after one second. The older validation and rollout notes below are historical. See [account identity](../../docs/ACCOUNT.md) and [current transfer workflow](../../docs/MAILBOX_TRANSFER.md).

## API

`Router` registers `registerMailboxManagementRoutes` inside its `/api` group. All new routes require a valid session and `PermissionMailAccess`. Bearer API tokens do not gain access through these session routes. Mutations reject a supplied foreign Origin. Responses use `Cache-Control: private, no-store`.

* `GET /api/me/mailbox-management`: `{items: [...], retentionDays: 2, serverTime: RFC3339 timestamp}`. Only owned mailboxes are included; active, disabled, and retained released mailboxes may appear. Use the existing owned active list to determine usable mailboxes.
* `POST /api/me/mailboxes/{id}/management`: optional `{note, groupName, pinned, sortOrder, receivingPaused}`; returns the updated item. Trimmed note allows 500 Unicode code points, group name 80, sort order is an integer from 0 through 1000000. Omitted fields are unchanged. Restore a released mailbox before editing it.
* `POST /api/me/mailboxes/{id}/release`: returns the updated item. Repeated release is idempotent and never extends retention.
* `POST /api/me/mailboxes/{id}/restore`: returns the updated item. Restore requires strictly before the deadline, an enabled domain/owner, and compliance with the current mailbox count allowance. Prior pause and metadata survive. Revoked shares and cancelled transfer requests remain revoked/cancelled.

An item contains `id,address,note,groupName,pinned,sortOrder,receivingPaused`, plus optional `releasedAt,releaseExpiresAt`. Time fields are JSON timestamps; release time fields are absent on a nonreleased item.

403 denotes permission/origin rejection, 404 hides nonexistent and other-owner mailboxes, 409 denotes a lifecycle/dependency/quota conflict, and 400 denotes invalid input. The registered auth middleware returns 401 for missing/invalid sessions.

## Data and transport semantics

`mailbox_management` is keyed by mailbox ID and carries `owner_user_id`. Always join with both `mm.mailbox_id=m.id AND mm.owner_user_id=m.user_id`. This prevents inherited private notes and pause preferences on ownership changes. A successful user transfer also removes the old metadata row.

Pause changes only `receiving_paused`; mailbox status remains `active`, preserving reading and sending. A configured domain collection target cannot be paused or released until its collection is changed/disabled.

Release changes mailbox status to `released`, keeps mailbox ownership and unique address/local-part reservations, and sets a fixed 48-hour deadline. Previously saved deadlines are immutable unless explicitly migrated by an operator; the 2026-11-27 deployment adjusts the three existing 72-hour deadlines to released_at + 48 hours after backup and expiry checks. Both mailbox count and retained mail storage remain charged until actual deletion. Self-service application, administrative creation, transfer acceptance, and registration cannot reclaim a retained address. `users.email` and the last active mailbox in an active domain are protected. UI selection is not a primary-address concept.

Release rejects pending/sending/retry send queue entries, retryable failed sends, pending/sending scheduled sends, and queued/sending local deliveries. It revokes mailbox shares and cancels pending transfers. Admin web/OpenAPI ordinary updates and guarded user/domain/mailbox deletion cannot bypass retained release state. Owner reads, attachment/message mutation lookup, SMTP authentication, cached sender authorization, queue enqueue/retry, and shared reads exclude released mailboxes.

API-side local recipient resolution rejects a specifically paused/released base recipient before aliases, domain collection or catch-all; plus addresses are normalized. Final local insertion rechecks receiving state after locking the mailbox. Maildir sync continues existing flag updates for paused mailboxes, defers new imports, and resets directory signatures on pause changes/restoration. Ordinary Maildir cleanup/backfill excludes released rows.

The native external receiving path uses `deploy/postfix/configure-receiving.sh`, installed by the all-in-one Dockerfiles and run during startup. Recipient access maps defer paused recipients with 450 and reject unavailable recipients with 550 before trusted-network acceptance. Resolved-target transport maps also enforce pause/release after alias rewriting. Both maps normalize plus-addresses and join metadata to its owner. Existing Dovecot active-status authentication queries reject released mailboxes without disabling IMAP on paused active mailboxes. Already established external protocol connections are not actively disconnected by this backend.

## Expiration and migrations

App starts `mailboxRetentionWorker` using its existing cancellation context and worker wait group. It checks at startup and hourly, handling at most 100 expired mailboxes per pass. A transaction rechecks owner/status/deadline and primary/collection protection before deletion. Malformed deadlines fail closed.

Cleanup reuses the existing transfer deletion implementation: paths and symlinks are checked, raw/indexed/unindexed mail and attachments are staged, database deletion is transactional, and files are removed only after successful commit. The expiration path also stages Dovecot indexes/cache/subscription files to avoid carrying them to a reused address. Failures roll staged files back; leftover recovery staging is preserved and causes inspection rather than being deleted. Empty mailbox directories may remain. Post-commit file removal failures use the existing recovery manifests/logging; they are not silently reported as verified physical deletion.

SQLite creates the new table/index during App migration. PostgreSQL/MySQL fresh schema and incremental migration are v17. PostgreSQL DDL is transactional; MySQL table/index creation is restart-safe before the marker is written. No new credentials or backup settings are introduced. Existing dynamic database backup tables include the new table via `externalSchemaTables`.

## Files

New files under `internal/app/`:

* `mailbox_management.go`
* `mailbox_management_schema.go`
* `mailbox_receiving.go`
* `mailbox_retention.go`
* `mailbox_management_test.go`

Existing backend files touched under `internal/app/`:

* `app.go`: migration and worker lifecycle; lifecycle lock.
* `schema_postgres.go`, `external_schema.go`: fresh schema, v17 migration chain and legacy-table filtering.
* `mail_handlers.go`, `submission.go`, `send_queue.go`: fresh authorization, released reads and queue synchronization. Existing countdown/NotBefore/wakeup behavior is retained.
* `send_queue_actions.go`, `send_queue_state.go`: exclude released mailbox actions/state.
* `admin_handlers.go`, `open_api_handlers.go`, `domain_collection.go`: retained-state update/deletion guards, active-only message/send lookups, receiving-capable collection targets.
* `local_delivery.go`, `maildir_sync.go`, `maildir_write.go`: receiving and retention enforcement.
* `mailbox_push.go`: reset private metadata on successful ownership transfer.
* `database_contract_test.go`, `thread_index_test.go`: lifecycle contract and migration fixtures updated for v17.

## Validation

On 2026-11-26 the default retention changed from 7 to 3 days. The targeted mailbox-management and mailbox-sharing suites passed eight tests, including the 72-hour duration, exact restore boundary and exclusion of released mailboxes from both owner and recipient share lists, followed by vet and compilation. The release confirmation uses three separate translated lines. Previously saved deadlines are not rewritten; production had no retained mailboxes at the initial retention release and one during the final UI release. The full-suite and database-contract results below belong to the preceding implementation acceptance.

Executed locally: isolated in-memory SQLite schema/query validation with 11 assertions covering active/paused/released receiving, quota reservation, private metadata, ownership change, and FK cascade. The initial synthetic fixture omitted required domain fields; after completing the fixture all assertions passed.

Linux Go formatting, compilation and vet passed. The complete Go suite passed 1790 tests with 9 optional integrations/platform tests skipped. An isolated PostgreSQL instance passed the full database contract, including lifecycle and upgrade checks. MySQL static schema contracts passed; a MySQL instance was not available for runtime verification. An isolated native Postfix container verified normal recipients 250, paused recipients 450, released recipients 550, plus-addresses, both transport maps and idempotent configuration. Actual business mailboxes were not paused or released for testing.

For future changes, format changed Go files, then run:

```sh
go test ./internal/app -run 'TestMailboxManagement|TestSendCountdown|TestSendQueue|TestExternalFreshSchemas' -count=1
go vet ./...
go test ./...
go test ./internal/app -run '^TestExternalDatabaseContract$' -count=1 -v
```

The last command needs fresh isolated `LANQIN_TEST_POSTGRES_DSN` and `LANQIN_TEST_MYSQL_DSN`; skip/missing DSNs are not a cross-database pass. The lifecycle contract is included in that test. The suite also retains the existing countdown and queue regression tests.

The new Go tests cover full metadata and retention lifecycle, file/cache preservation and deletion, exact deadline and last-mailbox protection, unauthorized sessions/origins and validation, shared-access revocation, count allowance on release/restore, address reservation, queue conflicts/stale send authorization, catch-all/alias/plus-address rejection, and unsafe-path cleanup rollback. Native Postfix SMTP/transport behavior was verified separately from the Go suite.

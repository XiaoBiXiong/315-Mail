<p align="center"><img src="docs/branding/315mail-black.png" width="80" alt="315Mail"></p>

# 315Mail

A customized self-hosted mail platform maintained by **[XiaoBiXiong](https://github.com/XiaoBiXiong)**, with independent usernames, multiple mailboxes, sharing and transfers, compact mobile layouts, and account-wide storage limits.

[Website](https://315mail.com) · [Customization notes](docs/315MAIL_CUSTOMIZATION.md) · [Issues](https://github.com/XiaoBiXiong/315-Mail/issues) · [Contributing](CONTRIBUTING.md) · [简体中文](README.md)

## Features

- Webmail, attachments, drafts, scheduled sending, send queues, search, labels and rules.
- Separate usernames, nicknames and mailbox addresses; multiple domains and external IMAP accounts.
- Username-based sharing and transfers. Cooling starts after acceptance; the original owner may withdraw before the server completes the handover.
- Released mailboxes are retained for 48 hours and can be restored before expiry.
- Account-wide storage shared by owned mailboxes, with mailbox-count, attachment and sending limits.
- Compact mobile pages, activity records, three interface languages and desktop notifications.
- Permission groups, session management, two-factor authentication, backup and restore, content sanitization and authorization checks.

The frontend uses React, TypeScript and Vite; the backend uses Go with SQLite, PostgreSQL or MySQL. The mail stack can use Postfix, Dovecot and Rspamd.

## Build this customization

```sh
git clone https://github.com/XiaoBiXiong/315-Mail.git
cd 315-Mail
cp deploy/.env.example deploy/.env
```

Edit `deploy/.env` for your own domain, administrator password and mail settings. Set `LANQIN_IMAGE` to a local image name such as `315mail:local`, then build from this repository:

```sh
docker compose --env-file deploy/.env -f deploy/docker-compose.yml -f deploy/docker-compose.build.yml up -d --build
```

The upstream image in the example configuration does not contain this fork's changes. Production accounts, secrets, messages and attachments are not distributed here. Configure your own DNS, certificates and SMTP connectivity. Back up the database and mail files before upgrading an existing installation.

## Documentation and support

- [Customization and deployment notes](docs/315MAIL_CUSTOMIZATION.md)
- [Account identity](docs/ACCOUNT.md)
- [Current transfer workflow](docs/MAILBOX_TRANSFER.md)
- [Mail storage safety](docs/MAIL_STORAGE_SAFETY.md)
- [API reference](docs/API.md) and [backup documentation](docs/backup.md)
- [Contributing](CONTRIBUTING.md) and [security reports](SECURITY.md)

Some internal names and deployment variables retain the `lanqin` prefix for compatibility. Retained upstream documentation and screenshots may describe historical behavior. Report issues with this fork to [XiaoBiXiong/315-Mail](https://github.com/XiaoBiXiong/315-Mail/issues/new/choose).

## Credits and license

Based on [LanQin996/LanQin-Email](https://github.com/LanQin996/LanQin-Email). Thanks to the upstream author and contributors. This customized branch is maintained separately by XiaoBiXiong.

Licensed under **GPL-3.0-only**. The original [LICENSE](LICENSE) and attribution are preserved; see [NOTICE.md](NOTICE.md) for source and modification notices.

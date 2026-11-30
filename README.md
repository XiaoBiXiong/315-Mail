<p align="center"><img src="docs/branding/315mail-black.png" width="80" alt="315Mail"></p>

# 315Mail · 315 邮局

由 **[XiaoBiXiong](https://github.com/XiaoBiXiong)** 维护的自托管邮局定制版。独立用户名、多邮箱管理、共享与转让，配合简洁的手机界面和集中容量管理。

[网站](https://315mail.com) · [使用与定制说明](docs/315MAIL_CUSTOMIZATION.md) · [问题反馈](https://github.com/XiaoBiXiong/315-Mail/issues) · [贡献指南](CONTRIBUTING.md) · [English](README.en.md)

## 有哪些功能

| 功能 | 说明 |
| --- | --- |
| 邮件收发 | Webmail、附件、草稿、定时发送、发送队列、搜索、标签和规则 |
| 账号与邮箱 | 用户名、昵称和邮箱分开管理，支持多域名、多邮箱和外部 IMAP |
| 共享与转让 | 按用户名搜索；接受后进入冷静期，期间原持有人可撤回，期满由服务器交接 |
| 邮箱释放 | 保留48小时，期间可恢复；到期由服务器清理 |
| 容量管理 | 账号总容量供名下邮箱共享，配合附件、邮箱数量和发送限制 |
| 界面与通知 | 手机布局、紧凑统计、共享/转让记录、三语言和桌面通知 |
| 管理与安全 | 权限组、会话管理、两步验证、备份恢复、邮件内容净化和授权校验 |

前端采用 React、TypeScript 和 Vite，后端采用 Go；数据库支持 SQLite、PostgreSQL 和 MySQL。邮件服务可配合 Postfix、Dovecot 和 Rspamd。

## 获取当前定制版

```sh
git clone https://github.com/XiaoBiXiong/315-Mail.git
cd 315-Mail
cp deploy/.env.example deploy/.env
```

编辑 `deploy/.env`，设置自己的域名、管理员密码和邮件服务配置，并将 `LANQIN_IMAGE` 设置为本地镜像名，例如 `315mail:local`。然后从本仓库源码构建：

```sh
docker compose --env-file deploy/.env -f deploy/docker-compose.yml -f deploy/docker-compose.build.yml up -d --build
```

默认示例中的上游镜像不包含本分支定制。此仓库没有附带生产账号、密码、邮件、附件或私有部署配置。收发邮件需要自行配置 DNS、证书和供应商允许的 SMTP 端口；已有站点更新前应备份数据库和邮件文件。

## 文档

- [定制功能与部署边界](docs/315MAIL_CUSTOMIZATION.md)
- [用户名、昵称与邮箱](docs/ACCOUNT.md)
- [邮箱转让与冷静期](docs/MAILBOX_TRANSFER.md)
- [邮件文件、容量与事务](docs/MAIL_STORAGE_SAFETY.md)
- [API 文档](docs/API.md)
- [备份与恢复](docs/backup.md)
- [原生部署参考](docs/native-deployment.md)

部分底层命名和部署变量仍沿用 `lanqin`，以兼容现有数据和工具。保留的上游历史说明与截图不代表所有定制页面的当前外观。

## 反馈与贡献

Bug、使用问题和建议请提交到 [本仓库 Issues](https://github.com/XiaoBiXiong/315-Mail/issues/new/choose)。提交代码前请阅读 [贡献指南](CONTRIBUTING.md)。安全漏洞请按 [安全报告说明](SECURITY.md) 私密提交。

## 来源与许可

315Mail 基于 [LanQin996/LanQin-Email](https://github.com/LanQin996/LanQin-Email) 二次开发，感谢原作者和贡献者。定制维护者为 XiaoBiXiong，上游项目与本分支分别维护。

项目沿用 **GPL-3.0-only**，完整文本见 [LICENSE](LICENSE)，来源及定制说明见 [NOTICE.md](NOTICE.md)。原版权与许可声明保持。

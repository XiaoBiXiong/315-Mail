# 参与 315Mail

本定制分支由 **XiaoBiXiong** 维护。欢迎提交 Bug、使用反馈、文档改进及经过验证的代码修改。

## 反馈入口

- [Bug、功能建议和使用问题](https://github.com/XiaoBiXiong/315-Mail/issues/new/choose)
- [提交 Pull Request](https://github.com/XiaoBiXiong/315-Mail/pulls)
- [私密报告安全漏洞](SECURITY.md)

请注明提交号或版本、部署方式、复现步骤、预期结果和实际结果。截图与日志请先移除密码、Cookie、令牌、真实邮件及私人邮箱列表。

## 开发环境

Go 版本以 `apps/api/go.mod` 为准，pnpm 版本以 `apps/web/package.json` 为准；Node.js 使用满足依赖要求的受支持版本。需要验证部署或外部数据库时，再准备 Docker Compose 和隔离数据库。

```sh
git clone https://github.com/XiaoBiXiong/315-Mail.git
cd 315-Mail
git switch -c fix/your-change
corepack enable
corepack prepare pnpm@10.28.2 --activate
pnpm install --frozen-lockfile
```

后端在 `apps/api` 中运行 `go run ./cmd/server`，前端在仓库根运行 `pnpm --dir apps/web run dev`。默认开发端口分别为8080和5173。请使用独立测试目录、合成账号和测试邮件，不连接生产数据库进行开发。

修改代码前阅读 [AGENTS.md](AGENTS.md)；前端还应阅读 [SHADCN_RULES.md](apps/web/SHADCN_RULES.md)。保留当前用户名、共享、转让冷静期、总容量、权限校验与多语言行为，避免无关重构。

## 提交前检查

前端相关改动：

```sh
pnpm --dir apps/web run check
```

该命令执行组件规范、三语校验、现有单元测试、ESLint、格式检查、TypeScript 和生产构建。没有 `pnpm test` 脚本；单项行为测试可运行 `pnpm --dir apps/web run check:unit`。

后端相关改动：

```sh
cd apps/api
gofmt -l .
go vet ./...
go test ./...
```

`gofmt -l` 应无输出。数据库逻辑改动还应按 `.github/workflows/ci.yml` 在隔离 PostgreSQL/MySQL 上运行契约测试；缺少服务导致跳过不等于通过。部署脚本改动需完成相应语法和 Compose 配置检查。仅文档改动检查链接和 `git diff --check` 即可。

## Pull Request 内容

说明解决的问题、行为变化、验证结果及尚未验证的部分。涉及数据迁移时说明兼容性与恢复方案；UI 改动提供合成数据的桌面和手机截图。不要提交 `.env`、数据库、邮件、附件、密钥、依赖目录或构建缓存。

请把 PR 提交到本仓库 `main`，以实际检查和维护者审查决定是否合入。对上游的通用改进可以另行提交，但不要把本分支的部署或定制问题直接当作上游问题。

## 来源与许可

本项目基于 LanQin Email，保留原作者及贡献者归属，沿用 [GPL-3.0-only](LICENSE)。维护记录见 [NOTICE.md](NOTICE.md)。

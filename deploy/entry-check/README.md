# 315Mail 入口安全检查

此目录保存 2026-12-02 现用独立入口检查服务的源码快照，与主应用分开运行。默认 Compose 不会启用它。`gate.py`、`check.html`、`privacy.html` 与当日部署文件内容一致；生产密钥、反向代理配置、证书和运行数据不在仓库中。

## 文件与环境

- `gate.py`：Python 标准库 HTTP 服务，容器内监听 `8081`。通过服务端 Turnstile 验证后签发 24 小时的安全 Cookie。
- `check.html`：入口页面，优先加载 Turnstile；成功文案显示 100 毫秒后进入目标页面，保留长效链接片段；确认请求 20 秒超时，失败可重试。
- `privacy.html`：当前安全检测隐私说明。
- `check.test.cjs`：离线验证页面状态、重复回调、错误/超时与跳转行为，不调用真实验证服务。

运行时必须通过安全的环境配置注入 `GATE_KEY`、`TURNSTILE_SITE_KEY`、`TURNSTILE_SECRET_KEY`。`GATE_KEY` 应为独立的高熵随机密钥；不得使用示例常量或提交实际值。三个源码文件在当前容器中挂载到 `/app`，以 `python3 /app/gate.py` 启动。该服务应仅由可信反向代理访问，不直接暴露公网端口。

## 集成边界

这份快照对应 `www.315mail.com`。迁移到自己的域名时，需要同时修改 `gate.py` 的 `HOST`、配置 Turnstile 允许域名，并审查页面品牌和隐私说明。后端要求 HTTPS 同源 Origin、预期 hostname 和 `entry` action 均匹配，不能为解决域名问题去掉这些校验。

反向代理应将 `/_gate/check`、`/_gate/verify`、`/_gate/privacy` 路由到此服务，使用仅内部可访问的 `/_gate/auth` 子请求检查安全 Cookie，并覆盖客户端传入的 `X-Real-IP` 和 `X-Original-URI`。HTML 请求验证失败时显示检查页；API 请求应返回鉴权错误，不能返回 HTML 冒充 API 成功。仅明确列出的公开静态资源可在验证前加载，邮件、附件和私有 API 仍必须经过主应用授权。不要把本服务的 Cookie 当成用户登录凭据。

`check.html` 中的五个 `/assets/` 预加载地址是当前发布资源的内容哈希。重新构建后，必须对照 `apps/web/dist/index.html` 及构建输出更新这些地址；也可删除这五个预加载标签，保留 Turnstile 加载和正常验证。不要照搬旧资源名或扩大匿名资源白名单。图标地址对应当前原生站点图标。

接入前应在隔离环境完成反向代理、真实人工验证、Cookie 过期和私有接口拒绝访问检查。撤销此可选集成时只撤回对应入口代理配置和独立服务，保留主应用鉴权。现有部署应先保存自己的配置再调整。

## 本地检查

```sh
node deploy/entry-check/check.test.cjs
```

此离线检查不代表真实浏览器完成 Cloudflare 验证，也不代表所有地区的网络耗时相同。

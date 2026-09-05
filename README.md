# 微博私信客户端

只读群聊/私信客户端，Next.js + React + TypeScript；保留暖色高密度 UI、历史消息、图片查看器、未读和通知设置。不发送消息、不管理群。当前可验收运行形态为本地 Web 服务；Tauri 正式独立发布尚未验收。

## 本地运行

```bash
pnpm install --frozen-lockfile
pnpm dev --hostname 127.0.0.1
```

浏览器打开 `http://127.0.0.1:3000`。必须配置自己的有效微博会话；未配置/过期会显示错误，不再用其他会话的历史样本伪装真实数据。

仅服务端使用以下配置，勿放入 `NEXT_PUBLIC_*`：

- `WEIBO_COOKIE`：当前账号微博 Cookie；或 `WEIBO_SESSION_FILE` 指定 JSON 文件（形如 `{"cookie":"你的会话"}`），默认 `.local/weibo-session.json`。
- `WEIBO_ACCOUNT_ID`：可选的已核实自己微博 UID，用于识别自己发送的消息；不配置时不猜测身份。
- Cookie 不能写入代码、聊天报告、截图或提交。`.local/` 已忽略，文件建议权限 `600`。服务只绑定 loopback，不要将带有你会话的代理暴露到公网。

历史版本把 Cookie 与真实消息样本提交到了 `src/lib/`；本次从工作树移除并保留本机 ignored 备份，不重写 Git 历史。**请在微博端使旧会话失效/重新登录**；当前删除不能消除既有 Git 历史中的凭据。

## 架构

```text
UI (src/components/im)
  → 客户端会话控制器 / transport (src/client/im)
  → API 边界 (src/app/api)
  → 微博协议、session、归一化 (src/server/weibo)
纯领域规则：src/domain/im
决策与回归：docs/adr、docs/testing、tests
```

会话按账号+类型+ID 隔离。初始化/切换/分页/poll 使用取消与请求身份校验；已读只在远端确认后更新，加载失败不清红点。接口错误不是空会话，也不是演示数据。图片代理限制上游域名，不对任意地址转发 Cookie。

## 检查

```bash
pnpm test
pnpm test:e2e
pnpm exec tsc --noEmit
pnpm lint
pnpm build
```

第一次浏览器测试需 `pnpm exec playwright install chromium`。自动化使用合成数据和被拦截的 HTTP，不代表微博真实服务及操作系统通知已验证；测试证据和缺口以 `docs/testing/acceptance-report.md` 为准。

## 阅读入口

- `docs/adr/0001-conversation-consistency.md`：历史需求、根因、边界、不变量、取舍。
- `docs/adr/0002-desktop-runtime.md`：独立桌面运行时决策及发布门槛。
- `docs/testing/e2e-acceptance.md`：P0/P1 Given/When/Then 测试规范。
- `docs/testing/task-breakdown.md`：Astro/Gemini 分工、接口合同。
- `docs/testing/gemini-*-report.md`：子 Agent 实施证据。

## 明确限制

- 微博 WebIM 是非公开集成，协议或登录态可能变化。最新页轮询不是持久消息队列：离线/消息爆发超过一页时，不能保证无遗漏，需要历史追赶。
- 撤回缓存只保存本机实际捕获的内容，隔离账号与会话；不是不可篡改数据库。没有捕获过的正文不能恢复。
- 当前免打扰为客户端设置，不保证同步远端微博设置；系统通知还受浏览器和操作系统权限约束。
- `pnpm build` 构建 Next 服务，不是静态 `out`。Tauri dev 可借用本地服务，旧的 `tauri:build` 静态配置不满足独立客户端发布要求，勿当成正式构建入口。正式桌面迁移见 ADR-0002。

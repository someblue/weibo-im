# 微博私信客户端

只读群聊/私信客户端，Next.js + React + TypeScript；保留暖色高密度 UI、历史消息、图片查看器、消息关键词搜索与定位、未读和通知设置。不发送消息、不管理群。支持本地 Web，以及自带 Node 生产服务的 macOS arm64 Tauri App；验收范围见桌面报告，不把浏览器测试当作原生验收。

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

## macOS 桌面版

```bash
pnpm tauri:build
open "src-tauri/target/release/bundle/macos/Weibo IM.app"
```

构建自动生成 standalone/static/public 并附带 Node，不再消费 `out`。把 App 移到应用程序目录即可使用，无需启动3000、pnpm或终端。产物内 `Contents/Resources/runtime/manifest.json` 记录版本、build ID及文件指纹。

首次使用：将自己的会话 JSON 安全放到 `~/Library/Application Support/com.someblue.weibo-im/weibo-session.json`（目录700、文件600）；不复制到 App 内。当前没有图形化登录/钥匙串集成；过期时更新此私有文件再重试。开发版的 `.local` 与桌面数据目录相互独立。

App 仅监听 `127.0.0.1:43183`。按 ADR-0003 已移除每次启动认证：本机进程与浏览器都可直接访问该地址，只保留 Host 允许列表用于阻断 DNS rebinding。这是为 CLI 与 Agent 无凭证访问所做的取舍，不要把该端口暴露到本机之外。`desktop.log` 与 `runtime.json` 位于同一应用数据目录。端口冲突时退出而不复用未知服务。关闭 App 会关闭自有服务；异常退出后父进程监测回收服务。

本版本为本机 arm64 内部构建，未做 Developer ID 公证与自动升级。不同机器需配置其自己的会话；不能宣称完整跨平台发布。

## 架构

```text
UI (src/components/im)
  → 客户端会话控制器 / transport (src/client/im)
  → API 边界 (src/app/api)
  → 微博协议、session、归一化 (src/server/weibo)
纯领域规则：src/domain/im
决策与回归：docs/adr、docs/testing、tests
```

会话按账号+类型+ID 隔离。初始化/切换/分页/poll 使用取消与请求身份校验；已读只在远端确认后更新，加载失败不清红点。接口错误不是空会话，也不是演示数据。图片代理限制上游域名，重定向逐跳复核同一份白名单，落到公共 CDN 即不再携带 Cookie。

消息语义由 `src/domain/im/message-kind.ts` 单点判定（系统提示 / 入群通知 / 撤回 / 普通消息，四者择一），正文由 `message-body.ts` 拆成文本、图片、链接卡片片段；渲染层只遍历片段，不再做字符串嗅探。视觉常量全部走 `src/app/globals.css` 的设计令牌，控件复用 `src/components/ui/` 下的 shadcn 基元。详见 `docs/adr/0004-message-kind-and-design-tokens.md`。

## 检查

```bash
pnpm test
pnpm test:e2e
pnpm exec tsc --noEmit
pnpm lint
pnpm build
pnpm test:desktop
```

第一次浏览器测试需 `pnpm exec playwright install chromium`。自动化使用合成数据和被拦截的 HTTP，不代表微博真实服务及操作系统通知已验证；测试证据和缺口以 `docs/testing/acceptance-report.md` 为准。

## 阅读入口

- `docs/adr/0001-conversation-consistency.md`：历史需求、根因、边界、不变量、取舍。
- `docs/adr/0002-desktop-runtime.md`：独立桌面运行时决策及发布门槛。
- `docs/adr/0003-agent-consumption.md`：面向 Agent 的只读 CLI、SQLite 读穿存储、ACP 侧边栏与桌面鉴权移除的决策与冻结契约；持久离线历史需要配置 `WEIBO_ACCOUNT_ID`。

侧边栏可以直接唤起本机的 Claude Code 或 Codex，通过 ACP 协议交互，Agent 用随包的只读 `weibo-im` CLI 自行查阅会话与消息。Agent 以 full access 运行且不弹权限确认，工作目录是应用数据目录下的 `agent/`。
- `docs/testing/e2e-acceptance.md`：P0/P1 Given/When/Then 测试规范。
- `docs/testing/task-breakdown.md`：Astro/Gemini 分工、接口合同。
- `docs/testing/gemini-*-report.md`：前一轮历史实现记录，不是当前桌面验收依据。
- `docs/retrospective-2026-09-05.md`：重新核验的需求、事故链与工程约束。
- `docs/testing/desktop-acceptance.md`：桌面产物、生命周期、安全与真实上游验收规范。

## 明确限制

- 微博 WebIM 是非公开集成，协议或登录态可能变化。最新页轮询不是持久消息队列：离线/消息爆发超过一页时，不能保证无遗漏，需要历史追赶。
- 撤回缓存只保存本机实际捕获的内容，隔离账号与会话；不是不可篡改数据库。没有捕获过的正文不能恢复。
- 当前免打扰为客户端设置，不保证同步远端微博设置；系统通知还受浏览器和操作系统权限约束。
- `pnpm build` 只构建 Next；`pnpm tauri:build` 才生成桌面完整产物。不要手工改包内入口脚本冒充新版本；运行时修订和取舍见 ADR-0002。

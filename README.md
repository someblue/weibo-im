# Weibo IM · 微博私信桌面客户端

在 Mac 上收发微博私信、追群聊、搜聊天记录。错过几百条消息时，可以让自己的 Agent 梳理大家聊了什么，再点引用回到原话。

## 平时怎么用

- **追消息。** 在独立窗口里切换私信和群聊，从未读分界接着看。新消息通过 macOS 通知中心提醒，热闹的群可以单独静音。
- **找回聊天内容。** 搜索本地历史，定位到原消息。可以连续翻看会话图片、复制或保存原图，也可以在聊天窗口里直接播放视频。
- **顺手回复。** 输入框支持微博表情、拖入或粘贴图片和文件。经常写长消息可以切到 ⌘Enter 发送。下次打开时，窗口大小和会话栏宽度会恢复。

## 几百条群聊，先看大家在讨论什么

打开群聊，点「问 Agent」，问一句「今天群里讨论了哪几个话题？每个话题有哪些主要观点？小林对其中哪件事有不同看法？」回答里的消息引用可以点回聊天记录，继续读上下文。

> 演示录屏待补 · 从数百条虚构群聊中梳理核心议题、对比观点，并回看一位群成员的原话。

## Agent

打开右侧的「问 Agent」，可以围绕当前私信直接提问。输入区的「用自己的 Agent」会按本次任务生成可复制的中文指令。输入框默认带上当前聊天，输入 `$` 可以搜索并添加其他群聊，也可以移除已添加的聊天。应用内回答带消息引用时，点击引用可回到聊天中的原消息。

- **应用内对话**通过 ACP 连接 Agent。侧栏提供 Claude Code 和 Codex 预设，并发现已安装的 Cursor、OpenCode、Gemini CLI、Kimi Code、Qwen Code、TraeCode CLI、DeepSeek Harness、CodeBuddy Code 和 Qoder CLI 等 Agent。macOS 上也能发现标准应用目录中 DeepSeek Harness 桌面版自带的 CLI。首次发送时检查发现的 Agent 能否建立 ACP 会话。也可以在设置中浏览 ACP Registry 或填写自定义 ACP 启动命令。模型和推理强度以该 Agent 为所选模型提供的选项为准。Codex 默认优先使用本机新版，也可以在设置里指定路径。
- **用自己的 Agent**提供一段中文指令，包含所选聊天的标识及随包只读 CLI 的用法。将它粘贴到能在同一台 Mac 运行命令的 Agent，并保持 Weibo IM 打开。

ACP Registry 提供可发现的条目；在桌面设置确认后，已启用的条目以带版本的本机配置保存。目录可以独立更新，已有会话仍引用原来的 Agent ID。

## 产品形态

**唯一的使用形态是桌面 App。** 没有面向用户的浏览器入口，登录窗口也只存在于 App 内；`pnpm dev` 是开发与自动化测试的入口，不是使用方式。验收范围见桌面报告，不把浏览器测试当作原生验收。

## 安装与登录

```bash
pnpm install --frozen-lockfile
pnpm tauri:build
open "src-tauri/target/release/bundle/macos/Weibo IM.app"
```

构建自动生成 standalone/static/public 并附带 Node，不再消费 `out`。把 App 移到应用程序目录即可使用，无需启动端口、pnpm 或终端。产物内 `Contents/Resources/runtime/manifest.json` 记录版本、build ID 及文件指纹。

**构建需要一个静态链接的 Node**：产物会把执行构建的那个 Node 打包进去，所以 `scripts/prepare-desktop.mjs` 会拒绝 Homebrew 那种动态链接的构建（`process.config.variables.node_shared`），否则产物只能在构建机上跑。用官方安装包或 nvm 的版本即可：

```bash
export PATH="$HOME/.nvm/versions/node/v22.20.0/bin:$PATH"   # 任一 node_shared=false 的 >=22.5
node -p "process.config.variables.node_shared"              # 应输出 undefined 或 false
pnpm tauri:build
```

首次使用：打开 App，点击「登录微博」，在弹出的窗口里用微博自己的登录页完成登录（扫码、密码、短信都由微博页面处理，App 不经手你的密码）。登录成功后会话写入应用数据目录 `~/Library/Application Support/com.someblue.weibo-im/weibo-session.json`，目录 700、文件 600，不复制到 App 内，也不需要你手工准备任何文件。会话会像网页端一样自动续期：App 运行期间约每 12 小时、以及遇到会话过期时，在后台静默续期，只有微博要求重新认证（约 30 天未使用）时才会提示再点一次「登录微博」。每次交互登录使用全新的 Cookie 存储，只有微博接口验证成功后才关闭并保存；验证失败或断网会保留窗口并在标题提示，恢复网络后自动重试。退出会取消进行中的登录、删除会话及其 Cookie 存储并清空界面，保留本地历史（按微博 UID 保存，重新登录同一账号后自动接续）。需要 macOS 14 或更高版本。

必须使用自己的有效微博会话；未登录/过期会显示明确错误，不再用其他会话的历史样本伪装真实数据。

仅服务端使用以下配置，勿放入 `NEXT_PUBLIC_*`：

- `WEIBO_COOKIE` + `WEIBO_ACCOUNT_ID`（该 Cookie 所属账号的微博 UID，二者缺一不算会话）/ `WEIBO_SESSION_FILE` 仍然保留，但只是开发与测试注入会话的接缝——桌面登录写入的正是 `WEIBO_SESSION_FILE` 指向的那个文件——不是用户的登录路径。
- Cookie 不能写入代码、静态产物、日志、聊天报告、截图或提交。`.local/` 已忽略，本机会话文件权限应为 `600`。服务只绑定 loopback，不要把带有你会话的服务或代理暴露到公网。


## 桌面运行时

App 仅监听 `127.0.0.1:43183`。按 ADR-0003 已移除每次启动认证：本机任意进程与网页都可直接访问该地址，只保留 Host 允许列表用于阻断 DNS rebinding。这是为 CLI 与 Agent 无凭证访问所做的取舍，不要把该端口暴露到本机之外。`desktop.log` 与 `runtime.json` 位于同一应用数据目录；`desktop.log` 除服务输出外，还按行记录上游可达性的状态跳变（`upstream_down` / `upstream_up`，持续失败每分钟一条心跳），用于排查「消息不再更新」这类问题，不含 Cookie、账号标识与本机路径。端口冲突时退出而不复用未知服务。关闭 App 会关闭自有服务；异常退出后父进程监测回收服务。开发态的 `.local` 与桌面数据目录相互独立。

本版本为本机 arm64 内部构建，未做 Developer ID 公证与自动升级。不同机器需各自登录自己的账号；不能宣称完整跨平台发布。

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

## 开发与检查

开发前阅读 [AGENTS.md](AGENTS.md) 和 [协作与交付流程](docs/development-workflow.md)：统一在 `main` 开发，由主 agent 协调依赖与冲突；执行 agent 交接后，经主 agent computer use 验收通过，才以独立 commit 提交。

```bash
pnpm dev
pnpm test
pnpm test:e2e
pnpm exec tsc --noEmit
pnpm lint
pnpm build
pnpm test:desktop
```

`pnpm dev` 仅供开发与自动化测试：`src-tauri/tauri.conf.json` 的 `beforeDevCommand`/`devUrl` 和 `playwright.config.ts` 的 `webServer` 都依赖它，它不是给用户访问的产品形态。Playwright 用无头浏览器驱动 UI 做回归，这是测试设施而非预览入口；第一次运行需 `pnpm exec playwright install chromium`。自动化使用合成数据和被拦截的 HTTP，不代表微博真实服务及操作系统通知已验证；测试证据和缺口以 `docs/testing/acceptance-report.md` 为准。

## 阅读入口

- `docs/adr/0001-conversation-consistency.md`：历史需求、根因、边界、不变量、取舍。
- `docs/adr/0002-desktop-runtime.md`：独立桌面运行时决策及发布门槛。
- `docs/adr/0003-agent-consumption.md`：面向 Agent 的只读 CLI、SQLite 读穿存储、ACP 侧边栏与桌面鉴权的原始决策。
- `docs/testing/e2e-acceptance.md`：P0/P1 Given/When/Then 测试规范。
- `docs/testing/task-breakdown.md`：Astro/Gemini 分工、接口合同。
- `docs/testing/gemini-*-report.md`：前一轮历史实现记录，不是当前桌面验收依据。
- `docs/retrospective-2026-09-05.md`：重新核验的需求、事故链与工程约束。
- `docs/testing/desktop-acceptance.md`：桌面产物、生命周期、安全与真实上游验收规范。

## 明确限制

- 微博 WebIM 是非公开集成，协议或登录态可能变化。最新页轮询不是持久消息队列：离线/消息爆发超过一页时，不能保证无遗漏，需要历史追赶。
- 撤回缓存只保存本机实际捕获的内容，隔离账号与会话；不是不可篡改数据库。没有捕获过的正文不能恢复。
- 当前免打扰为客户端设置，不保证同步远端微博设置；系统通知还受 WebView 与操作系统权限约束。
- `pnpm build` 只构建 Next；`pnpm tauri:build` 才生成桌面完整产物。不要手工改包内入口脚本冒充新版本；运行时修订和取舍见 ADR-0002。

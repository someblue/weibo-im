# ADR-0005：桌面内嵌登录，以及只保留桌面入口

- 日期：2026-09-07
- 状态：接受；S-45 续作；S-35 修正认证完成条件（2026-09-17）
- 背景：ADR-0002 记着「当前手工配置；Keychain 与登录 UI 未实现」。用户实际遇到的是 `Weibo session cookie is not configured`：浏览器里已经登录，但那份登录态取不出来。

## 已核实的根因

浏览器里的 `127.0.0.1` 页面**永远**读不到 `weibo.com` 的 Cookie，这是同源策略，不是缺陷。关键的 `SUB` / `SUBP` 还是 HttpOnly，`document.cookie` 也读不到。所以只要入口是浏览器，就只剩「用户自己去 DevTools 抄一遍请求头」这一条路 —— 这既不是产品，也解释了为什么这个缺口一直挂着。

Tauri 里我们是宿主原生进程，读的是 WebView 自己的 Cookie 存储，不受同源限制。**能力差别在宿主，不在框架偏好**，这是下面所有决策的前提。

## 决策

### 一、只保留桌面入口

浏览器不再是使用本应用的方式。`pnpm start` 删除（它同时还是坏的：`next.config.ts` 设了 `output: "standalone"`，`next start` 会打印 "does not work with output: standalone"）。README 里「本地运行 → 浏览器打开 127.0.0.1:3000」整节删除，手工配置 Cookie 的说明一并删除。

**保留**（删掉才是错的）：`pnpm dev` 是 `tauri.conf.json` 的 `beforeDevCommand`/`devUrl` 与 Playwright `webServer` 的依赖；整套 e2e 用无头浏览器驱动应用，那是回归测试基础设施，不是面向用户的预览；`WEIBO_COOKIE` / `WEIBO_SESSION_FILE` 是 Rust 与 Node 之间的接口，也是测试的注入缝，只是不再作为用户登录路径出现在文档里。

### 二、在真实微博页面上登录，不碰登录协议

点「登录微博」→ 开一个**独立** WebviewWindow 指向 `https://passport.weibo.com/sso/signin` → 用户在微博自己的页面上完成登录（密码、扫码、短信都行）→ 收集候选 Cookie → 只读 contacts 接口确认有效 → 保存并关闭窗口。

不复刻 `login.sina.com.cn/sso/*` 的扫码流程：那些是未公开端点，微博改版即失效，而官方登录页本身就支持扫码，走 WebView 白拿。

### 三、Cookie 用 `cookies()` 收集，不用 `cookies_for_url`

这是本轮唯一一个「按直觉写就会错」的地方，实测确认：

```
加载 weibo.com 后
cookies()                                 → 11 条（含 HttpOnly）
cookies_for_url("https://weibo.com/")     → 4 条
cookies_for_url("https://api.weibo.com/") → 0 条   ← 我们请求的正是这个域
```

`cookies_for_url` 做的是**域名字符串精确相等**，没有父域/子域逻辑（`wry` 0.55 `wkwebview/mod.rs`）。我们的服务打的是 `api.weibo.com`，用它会拿到空 Cookie —— UI 显示「登录成功」，随后全部请求 401，而且**没有任何一处会报错**。

因此：取 `cookies()` 全量，自己做后缀匹配（`weibo.com` / `sina.com.cn`）。域名字符串两种形态都要处理：WKWebView 归一化成 `weibo.com`，Chromium 系保留前导点 `.weibo.com`。有效会话同时横跨这两个站点 —— 实测一次真实登录态里 `SUB`/`SUBP` 在 `.weibo.com` 和 `.sina.com.cn` 下各有一份。

### 四、先验证候选凭证，再写文件生效

S-35 修正：非空 `SUB` 只表示存在候选凭证，**不能表示认证成功**。旧实现和单测共享了这个错误假设，导致残留的失效 Cookie 使窗口直接关闭。

每次登录都在导航前启用 `.incognito(true)`。macOS/Wry 为每个窗口创建独立的 `nonPersistentDataStore`；不再依赖清空共享 Cookie 的异步时序，也不再有可漏传的 `fresh` 参数。旧版持久 Cookie 留在原存储中但不再被登录窗口使用。代价是每次重新登录均需用户认证。

原生宿主调用与服务端一致的只读 contacts 接口：HTTP 200、无业务错误且存在 contacts 数组才算成功（空联系人列表合法）；401/403、跳转和业务错误不能触发保存。不会跟随重定向，凭证不会发送给跳转目标；单次请求 8 秒、整个流程 5 分钟上限，响应体限 1 MiB。拒绝或网络异常保留窗口，标题给出状态；同一候选每 5 秒重试，新候选立即验证。校验期间 Cookie 改变则重新校验。

同时只允许一次登录；窗口关闭和退出会取消待完成验证。会话提交与退出在同一互斥锁下检查尝试编号，旧结果不能恢复已退出的会话，也不能覆盖新尝试。前端在凭证变更后取消旧请求并清理显示状态，再加载新账号；退出不等待网络即可清空界面。



`runtime.rs` 已经把 `WEIBO_SESSION_FILE` 指向应用数据目录的 `weibo-session.json`，而服务端**每个请求都重读**它。所以 Rust 只要原子写入该文件（同目录临时文件 + rename，权限 0600、目录 0700），Node 侧一行都不用改，也不用重启。登录因此是纯增量特性，没有新的进程间协议。

### 五、IPC 只开一条最窄的缝

主窗口加载的是 `http://127.0.0.1:43183`（开发态 `http://localhost:3000`），对 Tauri 而言是**远程 origin**，默认拒绝 IPC。要让页面上的按钮调起登录，必须在 capability 里显式列出这两个本地 origin。

这是对 ADR-0002「不向外站开放 Tauri IPC 权限」的一次收窄放宽，代价明确记在这里：授权范围仅限我们自己的 loopback 服务、仅限 `main` 窗口、仅限 `start_weibo_login` / `weibo_logout` 两个命令。**登录窗口 `weibo-login` 不获得任何 capability**，微博页面因此拿不到任何 Tauri 命令；它的 `on_navigation` 另外只放行 `weibo.com` / `sina.com.cn` / `sina.cn`，防止被导去别处。

### 六、登出只删凭证

取消正在进行的登录并删除会话文件，不删本地历史。登录窗口使用独立临时存储，不会自动恢复退出前的账号；历史能否接续取决于既有账号标识策略（已配置的 UID 或 Cookie 哈希），不承诺 Cookie 变化后仍自动关联。这是隐私取向的选择，不是技术限制；要「彻底清除」需要另做一个显式入口。

## 替代方案与代价

- **应用内粘贴 Cookie 面板**：半天能上线，Web/桌面通吃。但仍要用户去 DevTools 抄请求头，不是产品；用户明确要求删掉 Web 入口后它也失去了存在理由。拒绝。
- **服务端驱动扫码登录**：体验最好，但绑死在未公开的 sso 端点上，且当时没有可反复登录的账号来验证，只能盲写。拒绝。
- **直接读本机浏览器 Cookie 库**（Chrome SQLite + Keychain / Safari binarycookies）：一键但要翻用户全部凭证库、要 Keychain 授权、格式随版本变。一个只读客户端不该有这个边界。拒绝。
- **接 Keychain 存凭证**：ADR-0002 的既有待办。与登录耦合会放大本轮改动面，单独一轮再做；现阶段继续用 0600 文件。

## 验证

- `pnpm test:login`：Rust 登录状态机、HTTP 假服务、提交/退出互斥与前端 IPC/旧响应丢弃测试。验证失败不保存、旧 Cookie 不成功、断网后恢复、校验中取消、保存/退出失败、重复点击、切换账号。
- `pnpm test:login --native`：再运行真实 Tauri/WKWebView 探针，调用生产窗口工厂，向临时存储写入合成 Cookie，检查窗口之间及重新打开时的隔离。使用独立应用标识，不读取正式 App 的 Cookie，不访问真实上游。
- 浏览器 AUTH-01/02 只验证提示与入口，不能替代原生认证验证。
- 发布还需记录正式 bundle 的人工「完成微博认证→联系人请求恢复」，以及「过期→重新登录」验证。扫码/短信需要账号所有者参与；未执行时明确标记为待验收，不能用自动化通过替代。
- `desktop.log` 追加 `event=weibo_login`，包含时间、尝试编号和阶段（waiting/checking/rejected/unavailable/verified_and_saved/cancelled/timeout/失败代码/logged_out），不含 Cookie、请求/响应体或账号标识。日志沿用现有每次启动重新创建的策略。

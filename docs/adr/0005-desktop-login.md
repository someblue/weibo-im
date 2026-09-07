# ADR-0005：桌面内嵌登录，以及只保留桌面入口

- 日期：2026-09-07
- 状态：接受；S-45 续作
- 背景：ADR-0002 记着「当前手工配置；Keychain 与登录 UI 未实现」。用户实际遇到的是 `Weibo session cookie is not configured`：浏览器里已经登录，但那份登录态取不出来。

## 已核实的根因

浏览器里的 `127.0.0.1` 页面**永远**读不到 `weibo.com` 的 Cookie，这是同源策略，不是缺陷。关键的 `SUB` / `SUBP` 还是 HttpOnly，`document.cookie` 也读不到。所以只要入口是浏览器，就只剩「用户自己去 DevTools 抄一遍请求头」这一条路 —— 这既不是产品，也解释了为什么这个缺口一直挂着。

Tauri 里我们是宿主原生进程，读的是 WebView 自己的 Cookie 存储，不受同源限制。**能力差别在宿主，不在框架偏好**，这是下面所有决策的前提。

## 决策

### 一、只保留桌面入口

浏览器不再是使用本应用的方式。`pnpm start` 删除（它同时还是坏的：`next.config.ts` 设了 `output: "standalone"`，`next start` 会打印 "does not work with output: standalone"）。README 里「本地运行 → 浏览器打开 127.0.0.1:3000」整节删除，手工配置 Cookie 的说明一并删除。

**保留**（删掉才是错的）：`pnpm dev` 是 `tauri.conf.json` 的 `beforeDevCommand`/`devUrl` 与 Playwright `webServer` 的依赖；整套 e2e 用无头浏览器驱动应用，那是回归测试基础设施，不是面向用户的预览；`WEIBO_COOKIE` / `WEIBO_SESSION_FILE` 是 Rust 与 Node 之间的接口，也是测试的注入缝，只是不再作为用户登录路径出现在文档里。

### 二、在真实微博页面上登录，不碰登录协议

点「登录微博」→ 开一个**独立** WebviewWindow 指向 `https://passport.weibo.com/sso/signin` → 用户在微博自己的页面上完成登录（密码、扫码、短信都行）→ 我们只读结果。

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

### 四、写文件即生效，不引入第二条状态通路

`runtime.rs` 已经把 `WEIBO_SESSION_FILE` 指向应用数据目录的 `weibo-session.json`，而服务端**每个请求都重读**它。所以 Rust 只要原子写入该文件（同目录临时文件 + rename，权限 0600、目录 0700），Node 侧一行都不用改，也不用重启。登录因此是纯增量特性，没有新的进程间协议。

### 五、IPC 只开一条最窄的缝

主窗口加载的是 `http://127.0.0.1:43183`（开发态 `http://localhost:3000`），对 Tauri 而言是**远程 origin**，默认拒绝 IPC。要让页面上的按钮调起登录，必须在 capability 里显式列出这两个本地 origin。

这是对 ADR-0002「不向外站开放 Tauri IPC 权限」的一次收窄放宽，代价明确记在这里：授权范围仅限我们自己的 loopback 服务、仅限 `main` 窗口、仅限 `start_weibo_login` / `weibo_logout` 两个命令。**登录窗口 `weibo-login` 不获得任何 capability**，微博页面因此拿不到任何 Tauri 命令；它的 `on_navigation` 另外只放行 `weibo.com` / `sina.com.cn` / `sina.cn`，防止被导去别处。

### 六、登出只删凭证

删除会话文件，不删本地历史 —— 同一 UID 下次登录还能接上。这是隐私取向的选择，不是技术限制；要「彻底清除」需要另做一个显式入口。

## 替代方案与代价

- **应用内粘贴 Cookie 面板**：半天能上线，Web/桌面通吃。但仍要用户去 DevTools 抄请求头，不是产品；用户明确要求删掉 Web 入口后它也失去了存在理由。拒绝。
- **服务端驱动扫码登录**：体验最好，但绑死在未公开的 sso 端点上，且当时没有可反复登录的账号来验证，只能盲写。拒绝。
- **直接读本机浏览器 Cookie 库**（Chrome SQLite + Keychain / Safari binarycookies）：一键但要翻用户全部凭证库、要 Keychain 授权、格式随版本变。一个只读客户端不该有这个边界。拒绝。
- **接 Keychain 存凭证**：ADR-0002 的既有待办。与登录耦合会放大本轮改动面，单独一轮再做；现阶段继续用 0600 文件。

## 验证

- Rust 侧纯函数单测：域名后缀匹配（含 `.weibo.com` / `weibo.com` 两种形态）、`api.weibo.com` 这个陷阱、Cookie 头拼接、会话可用性判定。
- **真实登录本身无法自动化**：CI 不可能去登录真实微博账号。自动化覆盖到「给定一组 Cookie，是否正确过滤、原子写入、权限正确、服务端是否立刻生效、过期是否报 `SESSION_EXPIRED`」为止；「点登录 → 微博页面弹出 → 完成登录 → 回到主界面看到会话」这一步只能人工确认一次，不计入自动化通过。

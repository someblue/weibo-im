# Windows 无账号 WebView2 原生自检

当前模式 `native-self-check-v1` 只有一个 Windows GUI 程序。它在隐藏的 WebView2 中加载候选的真实前端，回放相同源码产生的未登录 401，检查提示、按钮文字和布局，然后自行关闭。**单程序版已完成打包，尚未在来宾运行，GUI 验收未通过。**

来宾无需运行 PowerShell 或其他脚本。保留默认 `Restricted` 和所有系统及组织策略。程序不能证明自身有权运行。缺少获准的直接启动和独立观测通道，或签名、应用控制、SmartScreen、权限、WebView2 策略等任一项禁止或无法核实，就在启动前停止。没有管理员、换用户、改策略、改 ACL、共享目录、模拟桌面输入或脚本后备路径。

## 从仓库重建

在 macOS 主机上使用 Node 22.20 或更新版本、Git 和 tar。复用 [#71](https://github.com/someblue/weibo-im/pull/71) 的 [variant](../../scripts/qa/native-variant.mjs) 和 [once](../../scripts/qa/identity.mjs)。在已核对工具提交的独立临时克隆根目录执行，使用无凭据、无替换引用的干净环境。只取主线或浅克隆时可能缺少[固定产品提交](https://github.com/someblue/weibo-im/commit/463bfad0da3ecff9308122a999368a85f84596db)。按完整 SHA 从公开仓库匿名补取，来源被改写、取不到或提交与树不符就停止，不能改用 [PR 70](https://github.com/someblue/weibo-im/pull/70) 当前头。

```sh
source_sha=463bfad0da3ecff9308122a999368a85f84596db
source_tree=b0f1a98a58e778ad438e189799cd7993fc0211ea
if ! git cat-file -e "$source_sha^{commit}" 2>/dev/null; then
  url=https://github.com/someblue/weibo-im.git
  test "$(git ls-remote --get-url "$url")" = "$url" || exit 1
  GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=false git -c credential.helper= -c http.extraHeader= -c http.followRedirects=false \
    fetch --no-tags --no-write-fetch-head --no-recurse-submodules "$url" "$source_sha" || exit 1
fi
test "$(git rev-parse --verify "$source_sha^{commit}")" = "$source_sha" || exit 1
test "$(git rev-parse --verify "$source_sha^{tree}")" = "$source_tree" || exit 1
QA_WINDOWS_SOURCE="$source_sha" node --test scripts/qa/native.test.mjs scripts/qa/windows-native/generate.test.mjs || exit 1
work=$(node scripts/qa/windows-native/generate.mjs "$source_sha") || exit 1
```

[生成器](../../scripts/qa/windows-native/generate.mjs) 只导出指定提交的受版本控制普通文件。每次新建私有临时目录，只有 `source/` 和本地 `slot.json`。随机应用标识、二进制名、源提交和高端口在编译时确定，无命令行模式开关。源提交内容、依赖或前端格式发生变化时重新审查。

1. 复核 `source/` 相对参考提交的 **15 项差异**。替换主入口和 Tauri 配置，移除八项能力文件，添加 Win32 模块、捕获测试和资源脚本，调整副本的 Cargo.toml、Cargo.lock。仅 Windows 目标直接引用已锁定的 SHA-256、WebView2 和 Windows 绑定，锁文件仅改根包依赖边。产品、业务路由、前端、原工作流和包版本均不变。
2. 另获授权后，才可从源提交生成 `qa/windows-probe-` 加槽位标识末 16 位的独立临时分支。仅在该分支提交复核后的源码差异。禁止提交 `slot.json`、本机路径、证据或构建产物，禁止合并、发布、签发更新或执行安装器。只允许原有 [windows.yml](../../.github/workflows/windows.yml) 的手动构建。检查仓库、事件、分支、head、作业、捕获和资源摘要、`Desktop payload` 的 buildId 与工件摘要。CI 清单带 `qaSlot` 和 `dirty=true`，不能用于[正式产品证据](../../scripts/qa/evidence.mjs)。
3. 在全新私有位置核对 ZIP、NSIS 和内层程序。仅用支持该格式的解包工具查看清单并提取该槽位的一个程序，拒绝链接、异常文件名、额外程序和正式运行时。独立核对版本、预期签名、架构、SHA-256 与源码身份。只可评估与已授权原生架构匹配的内层程序，不使用模拟执行或另一槽位。

## 捕获与回放

- [捕获测试](../../scripts/qa/windows-native/contract.ts.in) 在临时分支原有 `pnpm test` 中，以新空目录中的不存在路径、清空的凭据变量和内存库，调用原版 [contacts GET](../../src/app/api/weibo/contacts/route.ts)。使用真实的[会话读取](../../src/server/weibo/session.ts)和[错误映射](../../src/server/weibo/http.ts)。
- 要求 HTTP 401、JSON、`Cache-Control: private, no-store`、无 Set-Cookie。正文仅含 `ok=false`、`error.code=SESSION_MISSING` 和原版固定英文错误信息。实际响应逐字节核对，SHA-256 为 `ec6816976a450197528fe578aafee4d1c350cd668b782db730f68ab5fb958024`。没有实际捕获或内容漂移就停止，不打印正文。
- [资源生成](../../scripts/qa/windows-native/assets.mjs) 比对构建进程架构、清单平台、提交、`server/.next/BUILD_ID` 摘要及内容、首页构建号。仅将核过摘要、类型和引用闭包的静态资源及 401 正文嵌入[宿主](../../scripts/qa/windows-native/host.rs)。
- 仅在自己的 IPv4 环回端口响应指定 Host、随机实例 User-Agent 和精确 GET 路径。只回放联系人接口，不运行产品服务、CLI、登录、更新或托盘。页面 CSP 限制来源，禁止新窗口、外链、下载和远程能力。显式提供空的浏览器附加参数，避免锁定的 Wry 0.55.1 默认参数关闭 SmartScreen。实例随机值只关联一次运行，不承担鉴权。

## 另行授权后的启动条件

在已获准的 Windows 测试范围内可按需多次运行。每次独立核验启动条件，分别留存真实观测、回执或失败记录。现有工具按槽位去重，复查旧回执不计作新执行，不得重置记录。项目自有程序按[签名与验签规范](../releasing.md#桌面程序签名与验签)核对，无需因预期缺少发布者证书逐轮申请例外。

[主机核对工具](../../scripts/qa/windows-native/receipt.mjs) 只比较本地文件和观测事实，不连接来宾或启动应用。它不能认证输入文件的来源。以下信息必须由可信构建记录和已批准的独立通道取得，不能从应用回执反填、凭推测填写或拿测试夹具作证。通道须支持不使用共享目录的私有传输、直接执行、只读观察与等待同一进程句柄，保留来源和保护标记。尚未验证具体虚拟化通道具备这些条件。

1. 确认 Windows 11、原生 WebView2、普通非提权用户、控制台已解锁且无人输入。检查用户已知目录、祖先权限和每个实际路径组件。仅在固定本机 C 盘 NTFS 的用户专用 `%LOCALAPPDATA%\<slot.identifier>` 新建空目录，单独放 `<slot.binary>.exe`。拒绝重定向、共享、别名、重解析点、硬链接、已有槽位、额外条目、环境覆盖及 TMP、TEMP 或系统临时目录异常。禁止检查已登录应用的目录、端口、联接或窗口。
2. 启动前由独立通道在来宾复核上述条件、文件摘要、签名及保护策略。仅查询本槽位端口，确认无监听。在主机私有目录用下列第一条命令核对。仅 `QA_PREFLIGHT` 允许进入下一步，且仍需授权和即时复查。
3. 从获准的普通用户通道直接启动完整路径的 GUI 程序，以槽位目录为工作目录。程序无参数，禁止提权和附加窗口选项。控制端在同一会话中保留返回的进程对象，趁进程存活读取句柄、PID 和带时区的七位小数启动时间，独立取得 `active`，在主机执行第二条命令，确认 `QA_BOUND`。从启动开始仅采样所属子树和该端口。应用就绪后保留约五秒，期间独立核对唯一回环监听、宿主 PID、同会话 WebView2 浏览器 PID 和本轮数据目录。不得按进程名扫描整机。
4. 等待同一进程自然退出，核对句柄、PID、创建时间、退出码及端口释放。检查 `state\proof.json` 是本轮新建的私有普通文件，父目录安全、无链接、至多 2048 字节。先由独立通道在来宾取原文件 SHA-256，再只读取回原始字节，执行第三条命令。只有首次通过返回 `QA_OK hidden-session-prompt replay-only owner-and-exit-verified`。

若有上级 Job、输入、锁屏、意外窗口、策略提示、时钟不一致、超过 75 秒未自然退出、采样缺失或归属不明，停止验收。不强杀、不改系统、不重启或复用失败现场。只在确认整个进程树退出且归属明确后按授权清理本轮自有文件。

```sh
node scripts/qa/windows-native/receipt.mjs "$work/slot.json" "$expected" "$before" "$inner"
node scripts/qa/windows-native/receipt.mjs "$work/slot.json" "$expected" "$before" "$inner" "$active"
node scripts/qa/windows-native/receipt.mjs "$work/slot.json" "$expected" "$before" "$inner" "$observed" "$proof"
```

三条命令分阶段执行。变量均指向主机私有目录中的文件，父目录应为当前用户独有（0700），使用真实路径和单链接普通文件。`inner` 是保留原文件名的内层 PE，其他输入是至多 2048 字节的 UTF-8 JSON，拒绝任何层级的重复键，包括等价转义。下表与[拒绝测试](../../scripts/qa/windows-native/generate.test.mjs)定义字段。原始路径、进程信息和文件只留本机。

| 输入 | 来源和内容 |
| --- | --- |
| `expected` | 独审和构建记录给出 `source`、`branch`、`commit`、`build`、`port`、`arch`（arm64 或 x64）、内层 `sha256` 和 `signer`。摘要和证书指纹用小写 SHA-256。自有程序预期无 Authenticode 签名时填 `unsigned`，须由独立观测确认。签名无效、与预期不符或策略不明立即停止。 |
| `before` | 独立实测 `local`、`root`、`image` 三个绝对路径、文件名数组 `entries`、`arch`、`session`、`sha256`、`signer`、`port`、空 `listeners`。确认 `ordinaryUser`、`unlockedIdle`、`privateNtfs`（含所有者及 ACL）、`unlinked`、`fresh`、`signatureApproved`（实际签名状态经独立核对且符合预期）、`policyAllowed`（系统与组织策略允许）均为 true。`unsigned` 不能代替这两项核验。 |
| `active` | 从活进程取得 `owner`（PID）、`created`（创建 FILETIME 的 16 位小写十六进制）、`image`、`session`。带时区的 StartTime 要保留小数点后七位，用整数换算成 UTC 的 100 纳秒计数，不能先转毫秒。 |
| `observed` | 同一对象的上述四字段，加上独立观测的 `browser`（PID）、`browserSession`、`browserData`（槽位下 `state\webview` 的实际绝对路径）、`port` 和 `live`（唯一一条含 `address`、`port`、`owner` 的监听）。记录 `exited`、`exitCode`、`elapsedMs`（启动至退出耗时 5000–75000 毫秒）、退出后 `listeners`、`unlockedIdle`、`hidden`、核验后的 `freshPrivateFile` 绝对路径和来宾原件的 `proofSha256`（小写）。 |
| `proof` | 只取应用最终回执。匹配本轮应用身份、构建、进程创建时间、浏览器、摘要和端口。必须有合法启动 UUID、私有配置、浏览器正常退出、Job 仅余自身和端口重绑成功。 |

主机在原始 `slot.json` 所在的可信目录依次排他创建 `.qa-prepared`、`.qa-bound`、`.qa-accepted`，固定原目录与前四项输入的字节摘要、活进程身份和时间、最终观测与回执原件摘要。创建时间须介于预检和绑定之间，绑定须在本次进程存活期间。**只有原目录内三条记录完整保留，本地复查才能防止重复计数。** 复查只重跑第三条，原件一致返回 `QA_REVIEW`。若丢失验收记录，工具可能再次返回 `QA_OK`，不得据此计为新执行。记录缺失、冲突或目录被替换时停止，不重建或重置记录。跨机器由 Manager 按槽位标识和进程身份（会话、PID、精确创建时间）独立去重。比较函数无法认证来源或防止本机记录被篡改。

使用 Parallels 时，通过 `prlctl exec` 的 `--current-user` 通道，在同一非交互 Windows PowerShell 5.1 控制台逐次执行获准的单条系统命令，保留默认 `Restricted`。仅用系统控制台进程验证过 `Start-Process` 的 `FilePath`、`WorkingDirectory`、`PassThru`、`OutVariable`，再用 `Wait-Process` 等待同一对象。试验中的 `NoNewWindow` 未验证适用于 GUI，不沿用该选项。不要使用 `Start-Process -Wait`、脚本或窗口参数。须另核 GUI 准入、Job 和桌面状态。未见锁屏进程不足以证明已解锁，[quser](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/quser) 无法确认本会话空闲时间时停止。`prlcopy` 会排除 Mac 扩展属性和文件标志。分列 Mac 来源属性与 Windows 实际落地的 `Zone.Identifier`、签名和保护策略，跨平台不要求属性同构。不得移除、补写标记或跳过系统保护。

## 应用自身的边界

[Win32 模块](../../scripts/qa/windows-native/qa_windows.rs) 只读核对令牌、会话、目录、ACL、原生架构和 WebView2 策略，拒绝已有 Job。应用将自身加入新的匿名 [Windows Job](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)，不允许脱离，不设终止行为。只调整当前进程传给 WebView2 的环境。用独立的 [WebView2 用户数据目录](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/user-data-folder)，从 COM 读取真实目录、InPrivate 状态和浏览器 PID，核对进程句柄、会话及 Job 归属。隐藏窗口不接受焦点，检测到输入变化或获取焦点即失败。

只有完成 401 回放并观察到预期真实组件，才请求正常关闭。事件循环返回后关闭所有监听副本，等待浏览器句柄退出并检查退出码和 [Job 活动进程数](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_accounting_information)。仅余自身、端口可重绑且最终检查通过才新建回执。Job 不覆盖系统服务代建的进程。方案不提供系统级网络沙箱，也不抵御恶意同权限进程或约束 WebView2 自身后台流量。

## 证据范围

临时单程序变体已完成 ARM64 和 x64 打包。两项构建均捕获了相同的未登录 401，离线复核了内层程序和嵌入资源。回执校验使用合成数据。未执行安装器或来宾宿主。每次启动前仍须独立核验目标系统的签名、来源标记和应用准入。

尚未在来宾实测 WebView2 渲染、焦点、Job、完整退出、默认策略下直接运行或与已登录客户端并存。即使自检成功，也只覆盖真实前端与离线回放，不覆盖正式应用启动、在线登录、端到端服务、可见界面、消息、另存、双机互通、安装、升级或迁移。

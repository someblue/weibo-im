# Mac 单一私聊验收工具

这份[工具](../../scripts/prepare-macos-rc.mjs)只生成临时补丁。用独立 Git 索引读取固定提交，写入本地 Git 对象，标准输出为补丁，标准错误给出产品与隔离树标识。无需旧版外置补丁。[固定清单](../../scripts/macos-rc/products.mjs)仅接受以下三个产品提交。工具、补丁、测试包均不得混入正式版。

| 版本 | 完整提交 | 未打补丁的产品树 |
| --- | --- | --- |
| 0.4.2 | `d378eebaec0e0a524afdbb6d7f0276570d064bb5` | `b01a1361e5ab092efe4e725762980e56db2021c5` |
| 0.4.3 | `463bfad0da3ecff9308122a999368a85f84596db` | `b0f1a98a58e778ad438e189799cd7993fc0211ea` |
| 0.4.3 | `b9a65ccbb0ac7e6814d8a83878bb154639eb04ae` | `5fa62f1dd2eef69c581088863baad4bfb9c21746` |

两个 0.4.3 均为待发布候选。同一版本号不能互换构建或沿用旧镜像的签名证据。最后一行含 #83 的两笔引用修复。生成器检查提交、树和版本，验包和隐藏宿主核对同一清单中的完整提交、版本和运行时文件。不得传入移动分支、缩写或中间提交。

## 验证范围

- 仅用于已核准的一个测试身份和一个私聊对端。保留相应产品的控制器、消息窗格、会话内搜索定位、上下翻页、定向轮询、历史读穿与区间处理、文本发送表单和回执校验。单独的验收首页只构造一个本地联系人，不请求联系人列表。只读为默认，明确授权才显示文本输入。没有文件选择或上传。附件只核对现有消息的标记。
- [桌面壳](../../scripts/macos-rc/lib.rs.in)固定 `Weibo IM RC2.app`、`com.someblue.weibo-im.rc2.local`、`127.0.0.1:43242`。拒绝调试构建、其他同标识应用、端口冲突和异常目录。仅使用指定包的 Node，传入白名单环境、一次性实例标识和独立窗口口令。导航前检查监听 PID、版本、产品修订、构建 ID、实例标识。使用非持久窗口，只允许同源根页面，拒绝弹窗。无原生业务命令、自动登录、续期、更新、桌面通知或登录 shell。随包 CLI 仅有帮助，所有业务命令直接退出 2，不发现地址或解释旧 `runtime.json`。
- 原生宿主始终保留监听套接字，随包 Node 从文件描述符 0 继承。子进程退出或五分钟到期时，宿主销毁窗口并结束本次实例。页面在每次业务调用前用不带口令和业务参数的健康请求检查实例标识。校验失败就清除窗口口令、卸载会话界面。不得持久化口令、请求头或测试身份。端口归属检查应看到宿主和它的 Node 共享一个监听套接字，其他监听者均不允许。
- [服务限制](../../scripts/macos-rc/scope.ts.in)检查 Host、窗口口令、方法、参数、双方身份和会话类型。只访问获准私聊和微博首页的当前用户身份探针，禁止重定向。身份结果最多复用 60 秒，每次文本发送前重新验证。使用产品的原始 JSON 解析器检查重复键、消息标识、参与者的数字和字符串别名、群字段与嵌套引用。身份或范围校验失败后，本次服务锁停。重新加载、定时轮询、后到的成功响应和身份恢复都不能解锁。核准后须完全退出并重新启动。
- 发送沿用产品的请求协议。只有回执中消息 ID 明确、发件人为获准本人且收件人为指定对端，才记为已确认。只有受理标志、字段不足、方向反转、收发人矛盾、出现群字段、关键键重复或断线时，界面提示未确认并停止发送。能唯一解析时保留返回的消息 ID 供本轮私下核对。禁止因回执不明重发，重启也不代表获准补发。此工具的确认条件严于正式产品。
- 其他 API 用拒绝处理器替代。群、已读回执、跨会话检索、切号、备份、历史归档任务、媒体下载、Agent 及外部写入不在验收范围。允许的真实访问仍可能被上游记录。内存 SQLite 随服务退出销毁，无法证明旧数据库原地升级、持久化、恢复、未读边界、正式 UI、完整登录流程或正式包可用性。窗口口令用于防止错连，并不防御已控制当前用户进程的攻击者。

## 从干净工具分支复验

在已核对工具提交的独立临时克隆根目录使用 Bash 和 Node 22.20.0。使用无凭据、无替换引用的干净环境。只取主线或浅克隆时可能缺少上表中的产品对象。按完整 SHA 从公开仓库匿名补取，来源被改写、取不到或提交与树不符就停止，不能改用 [PR 70](https://github.com/someblue/weibo-im/pull/70) 当前头。

下列[测试](../../scripts/prepare-macos-rc.test.mjs)无需项目依赖，覆盖双向补丁、实例错连、身份和路径拒绝、协议白名单。测试只操作合成身份。工具基线已含回归清单，需执行原审计和测试。独立补丁测试不计作双服务实测。

```bash
set -euo pipefail
umask 077
test -z "$(git status --porcelain)"
repo=$(git rev-parse --show-toplevel)
work=$(mktemp -d "${TMPDIR:-/private/tmp}/im-mac-rc.XXXXXXXX") || exit 1
test -n "$work" || exit 1
work=$(cd -- "$work" && pwd -P) || exit 1
test "$(stat -f '%Lp' "$work")" = 700
base=d378eebaec0e0a524afdbb6d7f0276570d064bb5
previous=463bfad0da3ecff9308122a999368a85f84596db
rc=b9a65ccbb0ac7e6814d8a83878bb154639eb04ae
git rev-parse HEAD
check_product() {
  local sha=$1 tree=$2 url=https://github.com/someblue/weibo-im.git
  if ! git cat-file -e "$sha^{commit}" 2>/dev/null; then
    test "$(git ls-remote --get-url "$url")" = "$url"
    GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=false git -c credential.helper= -c http.extraHeader= -c http.followRedirects=false \
      fetch --no-tags --no-write-fetch-head --no-recurse-submodules "$url" "$sha"
  fi
  test "$(git rev-parse --verify "$sha^{commit}")" = "$sha"
  test "$(git rev-parse --verify "$sha^{tree}")" = "$tree"
}
check_product "$base" b01a1361e5ab092efe4e725762980e56db2021c5
check_product "$previous" b0f1a98a58e778ad438e189799cd7993fc0211ea
check_product "$rc" 5fa62f1dd2eef69c581088863baad4bfb9c21746
for sha in "$base" "$previous" "$rc"; do
  RC_PRODUCT_SHA="$sha" node --test scripts/prepare-macos-rc.test.mjs
done
node scripts/qa/run.mjs audit
node --test scripts/qa/*.test.mjs
node scripts/prepare-macos-rc.mjs "$rc" > "$work/dm.patch" 2> "$work/dm.identity"
cat "$work/dm.identity"
shasum -a 256 "$work/dm.patch"
git init -q "$work/product"
cd "$work/product"
git fetch --quiet --depth=1 --no-tags "$repo" "$rc"
git switch --detach FETCH_HEAD
test "$(git rev-parse HEAD)" = "$rc"
git apply --index --check "$work/dm.patch"
git apply --index "$work/dm.patch"
git diff --cached --check
git diff --cached --stat
git diff --exit-code "$rc" -- src/client/im/controller.ts src/client/im/quote-navigation.ts
isolated=$(git write-tree)
grep -Fx "Isolated tree $isolated" "$work/dm.identity"
```

在另一份独立临时检出复核时，检出同一个工具提交并确认三个产品提交对象均存在。不要修改入口发现范围或把工具分支当作产品 SHA。

## 构建和合成验证

依照[桌面开发](../desktop-development.md)准备 Apple 芯片、macOS 14 以上、官方静态 Node 22.20.0、pnpm 11.25.0、原生 Rust。仅在私有临时根下使用 `umask 022`，避免复制进包的 CLI 变成 0700。确认剩余空间并预留至少 8 GiB，不与其他原生构建并发。仅使用清洁环境和新检出，不带登录文件、环境凭据、共享编译产物或签名配置。以下步骤不会启动原生应用。

```bash
umask 022
unset WEIBO_COOKIE WEIBO_ACCOUNT_ID WEIBO_SESSION_FILE WEIBO_IM_DB WEIBO_IM_DATA_DIR WEIBO_IM_SERVER
unset APPLE_SIGNING_IDENTITY APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD CARGO_TARGET_DIR
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD NODE_OPTIONS NODE_PATH
export CARGO_BUILD_JOBS=2 CARGO_INCREMENTAL=0 NEXT_TELEMETRY_DISABLED=1
df -h .
node -e 'if (process.version !== "v22.20.0" || process.arch !== "arm64" || process.config.variables.node_shared) process.exit(1)'
rustc -vV | grep -Fx 'host: aarch64-apple-darwin'
mkdir "$work/bin"
corepack enable --install-directory "$work/bin" pnpm
export PATH="$work/bin:$PATH"
test "$(pnpm --version)" = 11.25.0
pnpm install --frozen-lockfile
pnpm tauri:build
git diff --exit-code "$isolated" --
bash scripts/package-macos.sh candidate "$work/dm-output"
app="$PWD/src-tauri/target/release/bundle/macos/Weibo IM RC2.app"
codesign --verify --deep --strict "$app"
codesign -dv --verbose=4 "$app" 2>&1 | grep -Fx 'Signature=adhoc'
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")" = com.someblue.weibo-im.rc2.local
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" = 0.4.3
lipo -archs "$app/Contents/MacOS/weibo-im"
lipo -archs "$app/Contents/Resources/runtime/node"
(cd "$work/dm-output" && shasum -a 256 -c SHA256SUMS && hdiutil verify Weibo-IM-RC2-macOS-arm64.dmg)
mkdir "$work/mount"
(
  hdiutil attach -readonly -noautoopen -nobrowse -mountpoint "$work/mount" "$work/dm-output/Weibo-IM-RC2-macOS-arm64.dmg"
  trap 'hdiutil detach "$work/mount"' EXIT
  mounted="$work/mount/Weibo IM RC2.app"
  codesign --verify --deep --strict "$mounted"
  rt="$mounted/Contents/Resources/runtime"
  cmp "$rt/manifest.json" "$app/Contents/Resources/runtime/manifest.json"
  node "$repo/scripts/macos-rc/verify-package.mjs" "$rt" "$rc"
)
```

[随包复验](../../scripts/macos-rc/verify-package.mjs)需要系统 Python 3，使用随机高端口和合成身份。每组反例启动全新的随包服务，使用[测试专用协议](../../scripts/macos-rc/mock-upstream.cjs)拦截上游并禁止子进程外连。核验清单、权限、错入口、无业务请求的启动阶段、白名单读写、冲突消息与回执、错误恢复后继续拒绝。已安装对应 Playwright 浏览器时，在最后一条 Node 命令尾部追加 `chromium` 或 `webkit`。这会验证未确认标识、重新加载仍锁停和服务被替换后匿名探针之外零业务调用。测试浏览器只接入本轮合成服务。

### 隐藏原生窗口退出复验

[生命周期测试](../../scripts/macos-rc/lifecycle-fixture.mjs)只接受已套本版工具补丁的 0.4.3 构建副本。它另建随机应用标识、随机高端口和临时合成身份，移除原身份目录探测，禁止可见窗口和抢焦点。测试进程加载随包服务并阻断外连，在模拟历史请求后自行结束服务。验证程序先核对测试标识和二进制中的测试标记，仅执行这份独立测试宿主。关闭前应依次看到隐藏页面就绪、模拟服务退出且端口仍保留、窗口销毁、宿主退出四项标记。本项只覆盖合成场景，未验证带登录的原生包。

在上述产品副本构建后，使用私有临时目录。两次调用都传入同一个完整提交。旧的双路径调用仅指向旧候选。0.4.2 可复验生成器和随包服务，不运行隐藏宿主。以下复制命令只适用于支持克隆的 APFS 卷，仅复用本轮编译缓存。若不支持克隆，跳过该行，有充足空间后再独立编译。

```bash
host="$work/lifecycle"
node "$repo/scripts/macos-rc/lifecycle-fixture.mjs" "$work/product" "$host" "$rc"
cp -cR "$work/product/src-tauri/target" "$host/target"
(cd "$host" && cargo build --release --offline --locked --jobs 2 --features tauri/custom-protocol --bin weibo-im)
node "$repo/scripts/macos-rc/lifecycle-fixture.mjs" "$work/product" "$host" "$rc" --verify
```

### #83 离线单私聊对照

选择含 #83 的提交时，不附加浏览器参数的随包验证还会走两次只读私聊查回。隐藏宿主随后按[程序化检查](../../scripts/macos-rc/quote-journey.mjs)执行六次独立测试。每次从空内存库开始，只用合成私聊。上游夹具返回原协议的私聊行和引用标识，实际读穿、区间、控制器和消息窗格使用随包代码。引用测试未开启发送、群聊、真实账号或系统输入权限。

1. 初始 19 行中缺少两个引用目标和两个邻居。点击 23 所引用的 14，再点击 14 所引用的 9。第一种情况下 9 已在 14 的区间，第二种情况必须另查 9。服务验证会核对实际查回序列。
2. 两种情况下各做一次逐层返回和一次直接回到最新。核对目标进入视口、返回后起点和中间行的相对位置误差不超过一个 CSS 像素、直接回到最新时已到底。
3. 定位前和返回后都核普通列表和已加载正文搜索，搜索完成再判断。两级用例最终 21 行顺序正确，每个目标从零条变为一条。另有两次只点到 14 就返回或回到最新，最终 20 行，区间里已显示的 9 仍为零条。未点击的邻项 12 始终不进入普通列表或搜索结果。
4. 对照隐藏宿主每次实际触发的上游调用，除身份检查和最新页轮询外，只允许按序查 14 及必要时查 9。每次结束核对隐藏窗口销毁、宿主退出和监听端口释放。

以上仅验证合成私聊，不能代替真实交互、群消息、正式包、线上收发或持久库测试。隐藏宿主的 DOM 点击与输入事件均由测试脚本在窗口内产生，不驱动桌面。保留测试输出，不记录窗口口令和原始页面。

## 带登录切换与回退的边界

1. 只能在另获授权、构建审查完成且[输入方式](../development-workflow.md#桌面验收的输入边界)获准后操作。先确认旧版 RC2 的来源、签名、构建、身份目录归属和回退包。禁止拖入常用 Applications、搬运身份、登录、登出、重置、读出凭据或改权限。无已核准专用身份就停止。正式版 43183、正式用户目录及其他账号均排除。
2. 仅在获准时正常退出旧 RC2。旧版关窗可能只隐藏到后台，必须确认所属父子进程、文件占用以及 `lsof -nP -iTCP:43242 -sTCP:LISTEN` 均已释放。出现占用就停，不杀进程。停机后只核元数据，从系统家目录逐级拒绝符号链接、归属或权限异常。专用目录须为 0700，唯一会话文件须为单硬链接普通文件 0600。另核旧库、WAL、运行时文件和锁的归属，拒绝不明链接，不跟随指向其他目录的入口。验收版只在原位读取已批准的会话，服务另用私有临时目录，不打开旧数据库或原 WebKit 身份存储。
3. 只用已核对 App 的绝对可执行路径。由受控启动环境临时提供 `WEIBO_QA_OWNER` 和 `WEIBO_QA_PEER` 两个不同的十进制用户标识。不要把数值存进仓库、终端历史、日志或公开记录。先只读。仅在另获发送许可的轮次设 `WEIBO_QA_SEND_TEXT=1`，否则不要传入。先核对清单、父子 PID、共享监听和健康信息，再按[验收表](desktop-acceptance.md)的适用子集核对标记、上下页衔接、搜索定位、引用与当前私聊刷新。发送前复核授权，回执不确定时不重发。没有可独立核验的身份、窗口或上游证据均记阻断。禁止回退到通用 CLI、正式端口或 dev。
4. 回退时仅在授权后正常退出候选，确认释放后保留旧包和原身份入口。旧版本身可能自动刷新、选中其他会话、归档、续期或提交已读，未获更广授权不得自动重启。任何真实发送和上游副作用均不会因换包撤销。正式数据库恢复另按[历史回退约定](../adr/0006-history.md#升级与回退)，停机并获准后保留升级前后各自一致的数据库和 WAL，禁止混用或改 schema。
5. 如需还原本轮临时产品源码，确认 `git diff --exit-code "$isolated" --` 且索引树仍等于隔离树，在该副本执行 `git apply --index --reverse --check "$work/dm.patch"`、`git apply --index --reverse "$work/dm.patch"`，再核对 `git write-tree` 等于 `git rev-parse "$rc^{tree}"`。按[清理约定](../development-workflow.md#构建产物清理)仅处理本轮产物。正式发布须按[发布流程](../releasing.md)从未经补丁修改、已核定日期的产品提交另行验证。

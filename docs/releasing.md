# 版本与发布

Apple Silicon 和 Intel 分别构建，最低均为 macOS 14。Intel 版待真机验收。首次安装下载对应芯片的 DMG，应用内更新从同一份 `latest.json` 按架构选择已签名的压缩包。

第一次作为个人开发者发布，请先完成[会员申请、Developer ID 证书和公证配置](apple-signing.md)。

## 日常开发与定版

日常改动在 `main` 合入。用户能感知的变化随提交写进根目录更新日志的 `Unreleased` 一节。每条写清用户现在能做什么，或什么问题得到修复。纯测试、内部重构和构建维护可以省略。一批相关改动通过验收、值得用户下载或升级时，一起定版；影响日常使用的严重修复可以单独发补丁。[更新日志](../CHANGELOG.md)

| 分类 | 记录内容 | 通常调整的版本位 |
| --- | --- | --- |
| Feature · 新功能 | 新增用户能力、平台支持、对外接口 | 次版本，例如 `0.2.0 → 0.3.0` |
| Optimization · 优化 | 已有功能的体验、性能、体积改善 | 行为兼容且没有新增能力时升补丁版本 |
| Bugfix · 修复 | 对用户可见的错误及修复效果 | 补丁版本，例如 `0.3.0 → 0.3.1` |

整批变更取影响最高的版本位；升次版本时补丁位归零。项目处于 SemVer 的初始开发阶段，约定 `0.x` 期间的不兼容变更也升次版本，并在对应条目写清影响和迁移方法。进入 `1.0.0` 后，破坏已有公开约定（例如 CLI 参数、ACP 接入配置或用户数据格式）升主版本，例如 `1.4.2 → 2.0.0`。已发布的版本保留原标签和产物，后续修正使用新版本。[SemVer 2.0.0](https://semver.org/lang/zh-CN/)

更新日志采用 Keep a Changelog 的待发布区和按版本倒序记录的结构。分类参考 GitHub Desktop 的新增、改进、修复条目，以及 OBS Studio 的分组发行说明。[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) · [GitHub Desktop 更新日志](https://github.com/desktop/desktop/blob/development/changelog.json) · [OBS Studio 发行记录](https://github.com/obsproject/obs-studio/releases)

## 准备一批发布

1. 把这批条目从 `Unreleased` 移到 `## 0.3.0（待发布）` 这样的版本段，在文件顶部保留 `Unreleased` 给下一批。定版后针对本批的修正直接补入该版本段。
2. 同步设置 `package.json` 和 `src-tauri/Cargo.toml` 的版本。Tauri 从 Cargo 继承正式版号。运行 `cargo metadata --format-version 1 --manifest-path src-tauri/Cargo.toml > /dev/null` 更新锁文件，核对并提交本应用在 `src-tauri/Cargo.lock` 中的版本变化。运行 `node scripts/release-notes.mjs` 检查版本并预览本批文案。
3. 确定发布日，将标题改为 `## 0.3.0 - YYYY-MM-DD`（填入实际日期）。用 `node scripts/release-notes.mjs v0.3.0` 复核标签、日期和最终说明，提交并等待 main 的 Checks 通过。

## 正式版

1. 确认上面的版本提交和对应桌面安装包已经验收。普通 main 提交运行 Checks；推送稳定标签才启动 macOS 发布工作流。
2. 配置仓库 Actions secrets。Apple 身份使用 `APPLE_CERTIFICATE_P12`（Base64）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_ID`、`APPLE_APP_PASSWORD`、`APPLE_TEAM_ID`。更新包单独使用 `TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，公钥随客户端分发。私钥和密码需备份在仓库外。
3. 为已验收提交打稳定标签，例如 `v0.3.0`。发布任务先签随包原生代码，再生成运行时清单，最后签外层 App。App 与 DMG 分别公证并装订票据。任务挂载最终 DMG，检查 Gatekeeper 和拖放入口，在挂载的运行时上执行桌面测试，生成更新包、签名、版本清单与 SHA-256。所有产物一起进入草稿 Release；草稿正文和客户端更新清单的说明均提取自同一段 CHANGELOG。
4. 从草稿下载对应的 DMG，在两种芯片的 Mac 上分别验证首次启动、登录和通知。在测试安装上验证升级后账号和历史可继续使用。确认后发布草稿并设为 latest，再将 README 下载入口指向已公开的安装包。下载文件分别为 `Weibo-IM-macOS-arm64.dmg` 和 `Weibo-IM-macOS-x86_64.dmg`，更新清单的平台键分别为 `darwin-aarch64` 和 `darwin-x86_64`。

## 本机预览

在对应架构的 macOS 构建环境中使用官方自包含 Node（Apple 芯片用 arm64，Intel 用 x64）及相同架构的 Rust 工具链。从干净 checkout 安装依赖，让 pnpm 选择对应的原生模块。以下命令生成本机 ad-hoc 签名的预览包。用新的空目录接收每次打包结果。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium webkit
pnpm exec tauri build --bundles app --config '{"version":"0.3.0-preview.1"}'
node scripts/sign-desktop.mjs
bash scripts/package-macos.sh preview dist/preview
```

如需分发预览包，将它附在对应的 GitHub prerelease，注明签名状态。预览版的更新源指向正式版。仓库私有或尚无正式版时，检查更新会显示暂时无法读取更新信息。

仅制作待验收安装包时，省略 Playwright 安装步骤，并将最后一条命令中的 `preview` 换成 `candidate`。这个模式生成 DMG 和 SHA-256，跳过启动及桌面测试。Intel 首次真机验收请覆盖微博登录、收发、搜索、前台通知和外部 ACP 对话。正式分发前再验证从旧 Intel 构建升级到新构建。

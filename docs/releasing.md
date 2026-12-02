# macOS 发布

Apple Silicon 和 Intel 分别构建，最低均为 macOS 14。Intel 版待真机验收。首次安装下载对应芯片的 DMG，应用内更新从同一份 `latest.json` 按架构选择已签名的压缩包。

第一次作为个人开发者发布，请先完成[会员申请、Developer ID 证书和公证配置](apple-signing.md)。

## 正式版

1. 在 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 同步版本，更新 Cargo.lock，将本版说明写入 `docs/releases/<版本>.md`。确认 main 的 Checks 通过。
2. 配置仓库 Actions secrets。Apple 身份使用 `APPLE_CERTIFICATE_P12`（Base64）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_ID`、`APPLE_APP_PASSWORD`、`APPLE_TEAM_ID`。更新包单独使用 `TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，公钥随客户端分发。私钥和密码需备份在仓库外。
3. 为已验收提交打稳定标签，例如 `v0.2.0`。发布任务先签随包原生代码，再生成运行时清单，最后签外层 App。App 与 DMG 分别公证并装订票据。任务挂载最终 DMG，检查 Gatekeeper 和拖放入口，在挂载的运行时上执行桌面测试，生成更新包、签名、版本清单与 SHA-256。所有产物一起进入草稿 Release。
4. 从草稿下载对应的 DMG，在两种芯片的 Mac 上分别验证首次启动、登录和通知。在测试安装上验证升级后账号和历史可继续使用。确认后发布草稿并设为 latest。下载文件分别为 `Weibo-IM-macOS-arm64.dmg` 和 `Weibo-IM-macOS-x86_64.dmg`，更新清单的平台键分别为 `darwin-aarch64` 和 `darwin-x86_64`。

## 本机预览

在对应架构的 macOS 构建环境中使用官方自包含 Node（Apple 芯片用 arm64，Intel 用 x64）及相同架构的 Rust 工具链。从干净 checkout 安装依赖，让 pnpm 选择对应的原生模块。以下命令生成本机 ad-hoc 签名的预览包。用新的空目录接收每次打包结果。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium webkit
pnpm exec tauri build --bundles app --config '{"version":"0.2.0-preview.2"}'
node scripts/sign-desktop.mjs
bash scripts/package-macos.sh preview dist/preview
```

如需分发预览包，将它附在对应的 GitHub prerelease，注明签名状态。预览版的更新源指向正式版。仓库私有或尚无正式版时，检查更新会显示暂时无法读取更新信息。

仅制作待验收安装包时，省略 Playwright 安装步骤，并将最后一条命令中的 `preview` 换成 `candidate`。这个模式生成 DMG 和 SHA-256，跳过启动及桌面测试。Intel 首次真机验收请覆盖微博登录、收发、搜索、前台通知和外部 ACP 对话。正式分发前再验证从旧 Intel 构建升级到新构建。

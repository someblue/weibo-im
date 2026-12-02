# macOS 发布

正式版面向 Apple Silicon，最低 macOS 14。首次安装下载 DMG，应用内更新使用包含同一个 App 的压缩包。已公开稳定版本的更新清单由 GitHub Releases 的 latest 链接提供。

第一次作为个人开发者发布，请先完成[会员申请、Developer ID 证书和公证配置](apple-signing.md)。

## 正式版

1. 在 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 同步版本，更新 Cargo.lock，将本版说明写入 `docs/releases/<版本>.md`。确认 main 的 Checks 通过。
2. 配置仓库 Actions secrets。Apple 身份使用 `APPLE_CERTIFICATE_P12`（Base64）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_ID`、`APPLE_APP_PASSWORD`、`APPLE_TEAM_ID`。更新包单独使用 `TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，公钥随客户端分发。私钥和密码需备份在仓库外。
3. 为已验收提交打稳定标签，例如 `v0.2.0`。发布任务先签随包原生代码，再生成运行时清单，最后签外层 App。App 与 DMG 分别公证并装订票据。任务挂载最终 DMG，检查 Gatekeeper 和拖放入口，在挂载的运行时上执行桌面测试，生成更新包、签名、版本清单与 SHA-256。所有产物一起进入草稿 Release。
4. 从草稿下载 DMG，在干净 Mac 账户上拖入「应用程序」，验证首次启动、登录和通知。在测试安装上验证从上一版升级后账号和历史可继续使用。确认后发布草稿并设为 latest，首页的正式版下载入口可使用 `releases/latest/download/Weibo-IM-macOS-arm64.dmg`。旧版本保留在 Releases 中。

## 本机预览

使用官方自包含 Node 与 macOS ARM64。以下命令在干净 checkout 运行，会生成本机 ad-hoc 签名的预览包。用新的空目录接收每次打包结果。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium webkit
pnpm exec tauri build --bundles app --config '{"version":"0.2.0-preview.2"}'
node scripts/sign-desktop.mjs
bash scripts/package-macos.sh preview dist/preview
```

如需分发预览包，将它附在对应的 GitHub prerelease，注明签名状态。预览版的更新源指向正式版。仓库私有或尚无正式版时，检查更新会显示暂时无法读取更新信息。

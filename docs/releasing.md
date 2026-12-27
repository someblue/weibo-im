# 版本与发布

macOS 最低支持 14，Apple 芯片和 Intel 分别构建 DMG。Windows 提供 x64 和 ARM64 的 EXE。应用内更新从同一份 `latest.json` 按架构选择已签名的更新包。

## 桌面程序签名与验签

本项目自有程序默认按无发布者签名交付，测试包和正式版均适用。Windows 不要求 Authenticode 发布者证书。macOS 不要求 Developer ID 身份签名或 Apple 公证。未用 Developer ID 时，App 仍须做本机 ad-hoc 签名并校验完整性。第三方程序不适用这项约定。

测试记录和正式下载说明须按平台如实披露签名与公证状态。未经核实不得声称发布者已签名或 Apple 已公证。预期无发布者签名时，无需为缺少证书逐轮请示。仍须核对来源、提交、架构、SHA-256 和运行时清单，隔离测试账号，遵守系统保护和组织策略。签名与预期不符、校验失败或系统拦截时停止并留证。

**自动更新包仍须签名和验签。** 用项目更新密钥为 macOS 更新压缩包和 Windows 更新包（复用安装 EXE）签名，用客户端内置公钥验签。文件摘要和本机 ad-hoc 签名不能替代更新签名。

## 日常开发与定版

在专用发行工作区冻结范围、候选 SHA、当时适用的规则提交与必验集。后续主干可继续集成，不替换在验提交、不追改原轮或降低门槛。新增安全风险另行审查，未解决不放行。按[验收范围](testing/README.md#验收范围)组织实测，保留四架构构建和验包、更新签名与验签、拒坏包以及[整版发布复核](testing/README.md#交给发布复核)。管理端仅核当前主干和当轮证据，不借新头为旧候选背书。

日常改动在 `main` 合入。用户能感知的变化随提交写进根目录更新日志的 `Unreleased` 一节。每条写清用户现在能做什么，或什么问题得到修复。纯测试、内部重构和构建维护可以省略。一批相关改动通过验收、值得用户下载或升级时，一起定版；影响日常使用的严重修复可以单独发补丁。[更新日志](../CHANGELOG.md)

| 分类 | 记录内容 | 通常调整的版本位 |
| --- | --- | --- |
| Feature · 新功能 | 新增用户能力、平台支持、对外接口 | 次版本，例如 `0.2.0 → 0.3.0` |
| Optimization · 优化 | 已有功能的体验、性能、体积改善 | 单独核实影响，不能混进纯修复补丁 |
| Bugfix · 修复 | 对用户可见的错误及修复效果 | 补丁版本，例如 `0.3.0 → 0.3.1` |

只有整批都是兼容修复才可用 Patch。有 Feature 至少升 Minor，补丁位归零。优化、重构、混合或未归类提交先由 Manager 核对整批影响，必要时拆批。以[单次管理入口](delivery.md#集成与发布)记录候选 SHA 的独立审计和真实回归。项目处于 SemVer 的初始开发阶段，约定 `0.x` 期间的不兼容变更也升次版本，并在对应条目写清影响和迁移方法。进入 `1.0.0` 后，破坏已有公开约定（例如 CLI 参数、ACP 接入配置或用户数据格式）升主版本，例如 `1.4.2 → 2.0.0`。已发布的版本保留原标签和产物，后续修正使用新版本。[SemVer 2.0.0](https://semver.org/lang/zh-CN/)

更新日志采用 Keep a Changelog 的待发布区和按版本倒序记录的结构。分类参考 GitHub Desktop 的新增、改进、修复条目，以及 OBS Studio 的分组发行说明。[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) · [GitHub Desktop 更新日志](https://github.com/desktop/desktop/blob/development/changelog.json) · [OBS Studio 发行记录](https://github.com/obsproject/obs-studio/releases)

## 准备一批发布

1. 把这批条目从 `Unreleased` 移到 `## 0.3.0（待发布）` 这样的版本段，在文件顶部保留 `Unreleased` 给下一批。定版后针对本批的修正直接补入该版本段。
2. 同步设置 `package.json` 和 `src-tauri/Cargo.toml` 的版本。Tauri 从 Cargo 继承正式版号。运行 `cargo metadata --format-version 1 --manifest-path src-tauri/Cargo.toml > /dev/null` 更新锁文件，核对并提交本应用在 `src-tauri/Cargo.lock` 中的版本变化。运行 `node scripts/release-notes.mjs` 检查版本并预览本批文案。
3. 确定发布日，将标题改为 `## 0.3.0 - YYYY-MM-DD`（填入实际日期）。用 `node scripts/release-notes.mjs v0.3.0` 复核标签、日期和最终说明，提交并等待 main 的 Checks 通过。

## 标签发布

1. 同步 `package.json`、Cargo 版本及锁文件，准备有日期的同版本 CHANGELOG。预发布也使用完整版本号，例如 `0.4.0-beta.1`。
2. 配置项目更新密钥 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。现有工作流在 `APPLE_CERTIFICATE_P12` 为空时使用 ad-hoc。若已配置该证书，工作流会走 [Developer ID 签名与公证](apple-signing.md)流程，还须配置 `APPLE_CERTIFICATE_PASSWORD`、`APPLE_ID`、`APPLE_APP_PASSWORD` 和 `APPLE_TEAM_ID`。
3. 可在 `main` 上手动运行 [Desktop release](../.github/workflows/release.yml) 预演四个架构的构建、签名和校验。预演按所选提交的 `package.json` 版本号生成校验用的标签名，同样要求更新日志已填写发布日期。成功后可从 Actions 下载各架构工件验收。预演不创建标签或 Release，也不核对稳定版的 ad-hoc 例外。
4. **推送标签前完成验收和发布审批。** 按[集成与发布](delivery.md#集成与发布)核对标签指向的提交、验收记录、完整版本号和签名方式。在该版本的 CHANGELOG 写明签名和公证状态，供[发布说明](../scripts/release-notes.mjs)使用。macOS 用 ad-hoc 发布稳定版时，[现有工作流](../.github/workflows/release.yml)仍要求维护者将仓库变量 `MACOS_ADHOC_RELEASE_TAG` 设为获准的完整标签，否则停止发布。v0.3.0 获准以此方式发布。预发布不检查该变量，仍须获得发布授权。
5. 将已验收提交的版本标签（`v` 加完整版本号）推到 GitHub，例如 `git push origin v0.3.0`。Actions 在原生 runner 上从标签指向的提交重新构建两个 macOS DMG（Apple 芯片、Intel）和两个 Windows EXE（x64、ARM64），不会复用预演工件。汇总任务用客户端内置公钥验证四份更新包签名，并逐项比对更新清单中的签名和下载地址。校验通过后直接创建 GitHub Release，没有草稿确认步骤。预发布版本标记为 GitHub 预发布，稳定客户端仍读取最新正式版。

   Release 附件包含四个安装包、两个 macOS 更新压缩包、`latest.json` 和 `SHA256SUMS`。Windows 更新复用 EXE，四份签名内嵌于更新清单。Release 正文顶部按芯片提供安装包直达链接，下方是该标签的 CHANGELOG。

6. 从 Release 下载对应平台的最终安装包，核对该次发布的校验值，记录实机首次启动、登录、通知和保留历史的升级结果。

## 本机预览

需要在正式版运行时验收另一份 Mac App，请按[隔离验收版的重建和回退流程](testing/macos-rc.md)操作。下方常规预览沿用正式版的应用标识和端口。

在对应架构的 macOS 构建环境中使用官方自包含 Node（Apple 芯片用 arm64，Intel 用 x64）及相同架构的 Rust 工具链。从干净 checkout 安装依赖，让 pnpm 选择对应的原生模块。以下命令生成本机 ad-hoc 签名的预览包。用新的空目录接收每次打包结果。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium webkit
pnpm exec tauri build --bundles app --config '{"version":"0.3.0-preview.2"}'
node scripts/sign-desktop.mjs
bash scripts/package-macos.sh preview dist/preview
```

如需分发预览包，将它附在对应的 GitHub prerelease，注明签名状态。预览版的更新源指向正式版。仓库私有或尚无正式版时，检查更新会显示暂时无法读取更新信息。

仅制作待验收安装包时，省略 Playwright 安装步骤，并将最后一条命令中的 `preview` 换成 `candidate`。这个模式生成 DMG 和 SHA-256，跳过启动及桌面测试。Intel 首次真机验收请覆盖微博登录、收发、搜索、前台通知和外部 ACP 对话。正式分发前再验证从旧 Intel 构建升级到新构建。

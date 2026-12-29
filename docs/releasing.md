# 版本与发布

macOS 最低支持 14，Apple 芯片和 Intel 分别构建 DMG。Windows 提供 x64 和 ARM64 的 EXE。`latest.json` 按架构列出已签名的更新包。Mac 应用内自动升级已永久移出验收，仍核手动升级、更新清单、验签和拒坏包。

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
3. 确定发布日，将标题改为 `## 0.3.0 - YYYY-MM-DD`（填入实际日期）。用 `node scripts/release-notes.mjs v0.3.0` 复核标签、日期和最终说明，提交后按下节启动本机验收，跟进 PR 和 main 的 Checks。

### 定版分支先跑本机整版

本地一建定版分支就准备 Mac ARM64 生产打包。版本、日期及本批改动落到干净提交后，立即按[本机预览](#本机预览)的 candidate 模式出包，交独立验收者跑[整版业务及适用的安装、手动升级和回退](testing/README.md#验收范围)。与定版 PR 的 CI 和复核并行，无需等合入。发现问题立即拦下合入和云端四架构生产，目标提前 15–20 分钟发现阻断项。主干检查、批准范围和云端生产准入照常核实。

保留本机完整 SHA、`git rev-parse 'HEAD^{tree}'`、干净状态、版本、架构、工具链和生产参数、buildId、运行清单摘要与逐项原证。云端源码确定后在可信仓库分别运行 `git rev-parse --verify "${LOCAL_SHA}^{tree}"` 和 `git rev-parse --verify "${SOURCE_SHA}^{tree}"`，两次均成功且完整 tree 相等才可继续核对。即使合并改变了提交号，只要同轮同范围、版本和生产配置相同，提交时间、revision 等构建差异不影响受测行为，就可沿用本机业务结果。树不同、工作区不干净、配置变化或差异无法解释，按最终源码重新打包并重跑本机整版。保留两份提交身份，提交相关断言各自重核。tree 只用于判断本机结果能否复用，不能替代云端 SHA、作业、工件或票据校验。

## 标签发布

[生产候选](../.github/workflows/release.yml)（内部候选构建，`action=build`）只构建和签名一次。[晋升](../.github/workflows/promote.yml)（对外正式发布/晋升，`action=publish`）只取验收过的原件。两个入口都由仓库所有者在 `main` 手动启动，共用一个并发组。**新流程推标签不会构建或发布。** 候选首轮直接生产，晋升首轮只生成提案。内部候选构建在版本/候选推进目标获批后由 Manager 核对摘要与安全边界自主推进；对外正式发布/晋升、打正式公开 Release、推正式版本标签须在拿到验收结果后经本人明确批准。

### 上线前核对

- 在可信主干审查工作流及配套脚本。允许生产 `main` 本身或 `release/v完整版本号` 的冻结头。发行纯线可独立选择产品提交，但 `.github/workflows` 和 `scripts/release` 的文件集合、内容必须与受信主干一致。生产还比对 `scripts/` 下的 `build-desktop.mjs`、`sign-desktop.mjs`、`package-macos.sh`、`release-notes.mjs`。先在两边集成同一套发布逻辑。检查两个提交、完整差异、签名脚本、版本、日期、签名披露和 Checks。候选含有将在生产机执行的程序，只允许本人批准、独立审查过的代码。
- **先排除旧入口，再推任何标签。** 对将打标签的完整 SHA 检查全部工作流，核实没有标签自建、旁路发布、待处理旧运行和旧草稿。历史提交仍可能自带标签触发器，禁止给它们新推发行标签或重跑旧发布作业。新工作流无法拦截历史 YAML。迁移期一批只走一条路径。旧工件缺少原始身份或汇总件时不得补写证据晋升。
- 使用既有更新签名配置 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。本流程只支持已经批准的 macOS App ad-hoc 与 Windows 无发布者签名。生产校验和签名前发现任一旧 [Apple 凭据](apple-signing.md)已配置则拒绝，不按缺少凭据降级，不自动切换证书或公证路径。稳定版 ad-hoc 另须在晋升前按本人批准将 `MACOS_ADHOC_RELEASE_TAG` 精确设为本标签。结束时只在原值和最新修改记录均可核实、无人改动且已授权时恢复。该变量是本次运行读取的签名例外，须同时匹配独立授权中的标签。修改变量不能实时撤回已启动的作业。
- 仅候选生产的独立签名作业在一个步骤使用更新签名秘密。核验只需 Actions 和 Contents 读取权，唯一写作业另需 Contents 写入权。保留期设 30 天，检查实际策略、配额、最早到期日和恢复余量。ZIP 及展开上限各 512 MiB，单项元数据 512 KiB。单页最多 100 项，有下一页则拒绝，用满前须审定分页处理。缺工具、权限、摘要、完整列表或余量不足一律停止。只读验证与晋升依赖 Python 3.11 以上及 Minisign，使用固定的 GitHub.com 仓库、工作流 ID、客户端公钥摘要和更新端点，变化须另审。
- 实物核验在干净的 Linux 或 macOS 环境使用受信 PATH 上支持 NSIS 的 7-Zip（优先 `7zz`，其次 `7z`）。签名机和晋升机不需要此工具。仅取固定路径的文件内容，不运行安装器或把归档路径写入磁盘。Mac tar 展开上限 512 MiB，两个格式各最多一万项，宿主 64 MiB、Node 160 MiB、BUILD_ID 256 字节。NSIS 列表上限 4 MiB，单次读取限时 45 秒。工具、格式或预算不符时拒绝，先独查原件。
- 当前信任边界是唯一写入者掌控代码、引用、授权与工作流。核对协作者、令牌、可写应用、机器人及历史运行，不能保证独占就不启用。脚本不能约束有权改写工作流、秘密或标签的人。多人写入之前应加主干、授权分支、标签保护以及受限环境和独立审核。不得向不受信任的分支或 PR 授予凭据。

### 单次授权

两个入口都选 `main`，填写 UTC 截止时间 `expires`（如 `YYYY-MM-DDTHH:MM:SSZ`，不超过 24 小时）。只读 plan 先跑[离线预演](#离线预演)。核对仓库、触发者和实际运行结果，作业跳过不算通过。

**内部候选构建（`release.yml` / `action=build`）**。版本目标和源码范围获批后，Manager 核对来源并手动触发一次 `Desktop candidate`（`workflow_dispatch`）。第 1 轮直接校验版本、构建四架构、检查载荷、签名、冻结并输出票据。构建全程不读写 `desktop-authorizations`，不推标签、不公开 Release、不切换 latest、不发群通知。若批准撤回，立即取消运行，停用该批产物。

**对外晋升（`promote.yml` / `action=publish`）**。仅此入口使用以下两轮审批。核齐独立审计与真实回归原证并取得本人明确批准后，才可打正式轻量标签、配置签名例外并推进公开发布。

1. 按下文的 `request` 预报晋升。第 1 轮只读，保留实际运行 ID、主干 SHA、请求和提案。不要预估下一个编号。
2. 核对提案中 `action/main/run/sha/tag/expires/signing` 及完整请求摘要（按 [encode](../scripts/release/github.py) 计算，UTF-8 JSON 递归按键排序，无多余空格，末尾一个 LF）。维护者独立核对 `manifest` 和 `acceptance` 摘要、全部原证及本人在可信会话对该动作、原件和范围的明确授权，私存原证与授权来源。
3. 核对通过后，将匹配的无敏感提案作为 `approval.json` 提交到同仓独立分支 `desktop-authorizations` 根目录。首次使用随正式发布授权核验后建立无工作流的孤立分支。该分支只保留 `approval.json` 这一份文件，按正常提交顺序更新，不合入产品分支，并记录授权提交 SHA。执行器查 Git 提交、树和 blob，要求作者对应仓库所有者、至多一个父提交、根树只有一个 100644 普通文件。单看提交作者无法鉴别实际写入者，须独核分支创建、提交来源和历史连续，禁止强推或恢复旧许可。一次仅保留一项许可，撤销时改为 `{}` 并停止在途运行。禁止把凭据、私钥、本人原话、原始报告或用户信息放入分支或输入。
4. 对同一运行选择 **Re-run all jobs**，复核第 2 轮实际使用的主干、授权提交与作业。第 2 轮 plan 固定授权提交，发布作业必须沿用该输出。授权内容相同但提交改变也拒绝。每次核授权要求距截止超过 120 秒。另一次 dispatch、过期、移头或变更输入均须重新预报。晋升只接受第 2 轮。遇到 QA 作废、授权变更或独占失效，立即撤回许可、取消运行并核在途请求和真实状态。

### 一次生产与独验

1. 生产输入 `source` 为获准源码的 40 位 SHA，`tag` 为含 `v` 的完整版本，预发布用完整后缀。主干提供执行逻辑，源码可以是另一个提交。准入通过后启动一次云端 `Desktop candidate`，对照[提前开跑的本机结果](#定版分支先跑本机整版)。已公开同版会拒绝。只读凭据可能看不到草稿，须另核。生产入场、签名前和冻结时检查实际检出、主干、纯线和构建期限。长构建及冻结取件结束后，紧邻每次上传复核来源、库存和期限。发现失效立即停在上传之前。最后复核与远端请求之间仍需独占。

   - 四架构均在生产准入后使用固定提交的 Rust 缓存动作。按 runner、架构隔离，工具链和 Cargo 依赖参与键计算；只复用 Cargo 依赖及编译中间产物，不缓存工作区 crate、Cargo 工具或失败构建。运行时、应用、安装包和上传目录每轮重新生成，签名与冻结作业不读缓存。变更缓存策略时同步两份工作流并递增前缀，按原规则核对主干与源码的发布逻辑。
   - Mac 和 Windows 发行矩阵各自快速失败，不能跨矩阵停机。明确作废时由 Manager 核对仓库、`Desktop candidate`、来源和 run ID 后立即执行 `gh run cancel "$RUN_ID" --repo someblue/weibo-im`，回查作业已停止再发下一批，释放 macOS 并发。保留可安全补跑的有效批次，禁止为了抢队列取消其他批次或晋升。取消不放宽下文的补跑条件。
   - 生产运行时清单顶层只要出现 `qaSlot` 或 `qaPort` 就拒绝，包括空字符串、零、`false` 和 `null`。清单缺失、格式错误或身份不符也停止。生产身份来自工作流和原生产作业。专用 QA 构建保留自己的标记。
   - 四个原生作业仅用读权限。Tauri 返回时已生成 App 或安装包。此时立即核落地清单，早于项目的 Mac ad-hoc 签名和 Windows 桌面测试。Mac 在制作镜像前核 App 内清单，挂载后在启动应用或测试前再核实际路径。两端在写入 ZIP 所用的身份记录前复核落地清单。检查从 Tauri 返回后开始，实际签名、宿主完整性和最终包内字节仍须独立核验。
   - 每份 ZIP 记录运行时身份、原生产作业、生产主干 SHA、校验表和模式。Mac 校验挂载 App 和待归档 App 的 ad-hoc 签名，逐文件比对两侧的 Info.plist、宿主、Node、运行时清单、包版本文件和 BUILD_ID，并对照生产运行时清单。Windows 检查 EXE 的 Authenticode 状态为 NotSigned。手动 Windows 工作流的普通包不能进入此批。
   - `Inspect payloads` 在单独的只读 Ubuntu 主机上，不接触签名凭据。按原作业和 ZIP 回执取四件，在两份 Mac 更新归档和两份 Windows 安装更新 EXE 内，核应用宿主和 Node 的 Mach-O 或 PE 目标架构。更新签名前逐件独立拒绝包内清单的 QA 标记，冻结和独立只读回验沿用同一判据。逐件对上运行时清单原始摘要、平台、干净提交、实际 BUILD_ID、包版本及清单所列 Node、BUILD_ID、包版本文件的哈希，另核 Mac 应用标识和版本。验后复读原作业和库存、核准入，输出四包记录摘要，成功步骤名记录 `Inspected 摘要`。
   - `Sign updates` 用新的 Ubuntu 主机，只取主干发布脚本和工作流。按锁文件中的 SHA-512 校验 Tauri CLI 及 Linux 原生绑定，禁止安装产品依赖。无密钥重取四个 ZIP、核完整来源和同轮在先的检查回执。独立重算记录摘要 `PREPARED_INPUTS` 必须与只读作业输出 `INSPECTED_INPUTS` 一致。先逐件核全批，再在每次联网复核库存、来源和期限后紧贴签名调用比对当前字节，调用后再次核对。签名步骤不解析更新包，子进程只接收路径环境和更新签名配置。受信主机仍需隔离，文件检查和签名调用之间无法保证原子性。绝不执行下载物。签名输出绑定四包记录摘要及签名作业 ID。
   - `Freeze` 另机重取四份原件，再核四个更新载荷内身份和检查回执，用固定客户端公钥核四签，生成 `desktop-candidate`，和四份生产 ZIP 一起保留。汇总件含最终八件、`notes.md` 和 `manifest.json`。六个载荷为两个 DMG、两个 app.tar.gz 和两个 EXE，另有 `latest.json` 与覆盖前七件的 `SHA256SUMS`。外层清单单独覆盖校验表本身。

   **Mac ARM64 先验。** 该作业成功并上传 `macos-release-arm64`（约 8 分钟）即可先行下载补核原生功能。核准来源、run、原 attempt 和 job，按成功步骤 `Sealed` 中的工件 ID 取 ZIP，核字节数与 SHA-256，核包内身份、DMG 摘要和应用 ad-hoc 签名。仅在获准的隔离环境只读挂载，冷启核版本、revision、buildId 和相关原生行为，记录原件与实测。不得挤占日常客户端或使用 QA 改包。此时只记预验，作废即停用。

2. 仅当原生作业失败，实物检查、签名与冻结均从未运行，源件仍齐且目标从未上传时，按[托管容量处置](ci.md#托管容量处置)核实故障和边界后，在同一运行用 **Re-run failed jobs**（已批准目标下的内部候选构建由 Manager 核实安全边界后直接执行）。第 2、3 轮不得重跑 plan。待补目标在每个历史轮需有失败作业记录且上传步骤明确跳过，或已取消、未分配 runner、零步骤并另核未分配证据。继承件回原 attempt 查作业 ID、平台、创建、开跑、身份和上传时窗，不能用最新列表的继承行代替。原生上传的末步名记录上传器返回的工件 ID 和 ZIP 摘要。补建前与上传前，按最早成功轮逐一核对其余已成件的成功回执、期限、原 ZIP 和内部身份。下载后再按原轮核作业、ID、期限和库存，确认本目标尚未上传，其他本轮首次产出可以在此期间到达。缺一、换号或同内容换批均停止。本轮仍在首次生产的其他目标可以尚无原件。上传后收尾失败、旧件消失、历史缺行、下游已启动、同名冲突或证据不清都停下。不得悄悄重签或覆盖。若须另批重来须先查明原因、停用旧批次并重新核对输入（未改变已批版本目标与源码范围的内部候选重来由 Manager 自主推进，变更源码或涉及产品/风险取舍时请示本人），禁止借新运行重置补跑次数。任何件或轮次改变均重核全部来源，对新冻结批重新整版验收。

3. 确认最终运行成功，把 Freeze 末步输出的完整 JSON 原样保存为 `ticket.json`，交给独立验收者。核对工件 ID、上传 job、ZIP 字节数、SHA-256、到期日，按 ID 取件，禁止执行工件携带的脚本。从相同受信发布逻辑的干净仓库根目录，用只读 `GH_TOKEN` 单独复验，包括上述四个更新载荷内部检查。命令会联网读 GitHub，不创建标签、草稿或批准，也不判断本标签的 ad-hoc 例外。

   ```sh
   python3 -B scripts/release/run.py inspect < ticket.json
   ```

   最小只读契约为 ticket 指定的独立 `manifest` 摘要和冻结清单原字节。先比原字节 SHA-256，再按 `schema=3` 核 `source` 的版本、源码、生产主干、run 和最终 attempt（通常为 1）。票据不含 `approval`，四份 `identity.main` 必须一致指向生产主干。旧批次保留原规则追溯，禁止改票迁移。以 `packages` 固定四个键读取 `artifact` 外层记录、`producer.job/attempt` 原作业、`identity.platform/buildId/runtime`（最后一项为运行时清单原字节 SHA-256）、`mode` 和 `files`。按下表核每个安装和更新文件的字节数及 SHA-256 与 `assets` 一致。生产、签名和独立回验要求四个运行时摘要各异，buildId 长 6 至 128 位。六个载荷的 SHA-256 必须全部不同，Windows 同架构安装与更新复用一个 EXE。顶层 `signer` 是同一最终轮的更新签名作业 ID，`ticket.job` 是冻结作业 ID。

   | 生产件 | runtime 平台 | 安装文件 | 更新文件 |
   | --- | --- | --- | --- |
   | macos-release-arm64 | darwin-arm64 | Weibo-IM-macOS-arm64.dmg | Weibo-IM-macOS-arm64.app.tar.gz |
   | macos-release-x86_64 | darwin-x64 | Weibo-IM-macOS-x86_64.dmg | Weibo-IM-macOS-x86_64.app.tar.gz |
   | windows-release-arm64 | win32-arm64 | Weibo-IM-Windows-arm64.exe | 同一 EXE |
   | windows-release-x64 | win32-x64 | Weibo-IM-Windows-x64.exe | 同一 EXE |

4. **Freeze 出票后补核摘要与签名，目标约 30 秒**（已预验且取件顺利时的估算，以全部检查完成为准）。逐项核对预验的原作业、工件 ID、ZIP 与 DMG 摘要、运行清单和构建身份，全部对应冻结原件才沿用本轮原生实测。未提前验的补齐冷启与原生检查，原件不符立即停止。上一步 `run.py inspect` 重算 `SHA256SUMS` 并用客户端公钥做四平台 minisign 验签。逐平台对更新载荷的副本翻转 1 bit，用原签名验签必须失败，原件保持不动。本机与云端各自核对构建身份，不能混用 buildId。按上述 tree 规则确认同源码、同生产配置且核验通过后，不重跑约 15 分钟的业务功能回归。差异未解释、拒坏失败或证据不全即停止并复验受影响项。

   按[整版 QA 交接](testing/README.md#交给发布复核)和[集成审计](delivery.md#集成与发布)，逐架构核安装包、原生架构、版本、运行时清单 SHA-256、buildId、签名及公证状态，并核本机真实安装和升级记录，适用范围见下文的 [本机受限整版复核](#本机受限整版复核)。独立解包原件，核对宿主及 Node 的实际架构、运行清单中的 revision 和真实 BUILD_ID。Mac 独立只读挂载 DMG，按真实路径对照同架构更新归档内的应用与签名。在镜像数据中搜到相同字节不能证明路径、安装或升级。Windows 检查安装包内的应用程序，现场适用时另核实际安装结果。仅凭文件名、散列不同或外层安装器架构不能通过。确认受测文件与清单一致，记录 ticket、完整清单摘要和本轮原证。#110 的整版证据与作废规则由 QA 入口维护。短测、未交齐或旧轮均不能代替。管理工具只核当前主干时，纯线另由 Manager 对实际 SHA 独立复核和归档，不借用主干结论。
5. 进入对外正式发布阶段前，维护者核实施、独审、验收人员独立，核原始记录、有效轮次和本人正式放行，留存不含原文的决策回执摘要。**仅在独验、本人正式发布审批和旧入口排查完成后**才可推指向受测提交的轻量版本标签。注解标签、缺失、移动或指向别的提交均拒发。

### 本机受限整版复核

从 0.4.4 起，正式版和候选版（含 `v0.4.4-rc.1`）默认按本机已有条件验收，策略为 `local-mac-arm64-scoped`。仅 `v0.4.4` 正式版兼容旧策略 `v0.4.4-mac-arm64-v2`，该正式版仍禁止回退到 `pass/0`。每轮重新核票和原证。

在 ARM Mac 实测共用逻辑、安装、手动升级、数据恢复、回退及混合卡的适用部分。依照[验收范围](testing/README.md#验收范围)按需实测 Windows 现场，另核同轮专项证据和双向恢复各方向的实际覆盖，保留[受限回执](testing/README.md#本机受限回执)原样。Intel Mac 实机和 Mac 应用内自动升级如实列未验，后者已移出必验范围。四架构构建、安装与更新原件核对、签验及拒坏包、云端和不依赖设备的独立断言照核，按影响加卡。已知失败、冲突或适用项缺证必须停。

按以下来源组合下节的 `acceptance`，所有摘要用原件字节的 SHA-256（64 位小写十六进制），不得用示例值、文件名或自行拼写的结论代替。

- 从 Sol 独立整版验收报告取同轮 `candidate/round/manifest/regression` 原始片段，前后核对 `candidate=ticket.sha`、`manifest=ticket.manifest`。从另一人独立完成的同批候选签验报告取 `audit`，须为 `integration/pass` 且未验数为整数 0。两份报告各用实际验收者身份摘要作 `actor`，各自的原证摘要作 `proof`，两人必须不同。
- `acceptance.decision` 取本轮放行记录摘要，和两份 `proof`、独占窗口记录 `window.proof` 四者互异。受限时按下例替换下节整段 `regression`。示例中的 3 仅演示格式，`unverified` 必须是当轮计划中未完全覆盖的平台卡去重后的正整数，`scope.applicableUnverified` 必须是整数 0。范围决定、风险记录和完整计划三个摘要非零、互异，不与本轮其他摘要冲突。不得删掉 `scope` 或把有未验项的结果写成 `pass`。

```json
{
  "candidate": "<source>", "kind": "real", "result": "scoped",
  "actor": "<sol-actor>", "proof": "<qa-proof>", "unverified": 3,
  "scope": {
    "policy": "local-mac-arm64-scoped", "applicableUnverified": 0,
    "decision": "<scope-decision-sha256>", "risk": "<risk-sha256>", "plan": "<plan-sha256>"
  }
}
```

**原证复核限制。** 发布端按票据核对计划标签，保留以下环境变量名。QA 工具按提交内版本生成和复验通用受限计划。若受测提交不支持对应策略，或候选、生产主干与晋升主干的发布脚本不一致，停止晋升。结构校验通过不能替代原证复核，禁止改写旧票或跳过检查。

1. 先按[整版 QA 交接](testing/README.md#交给发布复核)核真实原件和同轮完整目录。在受测提交的干净检出中复核，HEAD、版本和目录须与当轮一致，缺已审 QA 新规则或发布脚本就停。维护者从独立来源固定整票 `IM_QA_TICKET`、原清单 `IM_QA_MANIFEST`、执行目录 `IM_QA_REVIEW_DIR`、计划 `IM_QA_SCOPE_044`、决定 `IM_QA_DECISION_044`、风险 `IM_QA_RISK_044` 和独立结果 `IM_QA_CHECKS_044`。分别核定 `IM_QA_SCOPE_044_SHA256`、`IM_QA_CHECKS_044_SHA256` 及含 `candidate/round/manifest/regression` 四键的独立预期原件 `EXPECTED_REVIEW` 和 `EXPECTED_REVIEW_SHA256`。使用绝对路径，保留原序、紧凑或两空格 JSON 及末尾 LF。不能从请求反推期望。
2. 在断网、无凭据的私有环境另固定 `CANDIDATE`、`ROUND`、`ACTOR`、`MANIFEST_SHA256` 和本次 `EXPIRES`，导出以上变量，使用受信 PATH。在预报前和独立批准前均运行 `python3 -EsB scripts/release/control.py check-scope < request.json`。只接受 QA 的 `review --verified` 退 5 且整份与独立预期相符，再由 `verifiedSources` 按完整预期重读原轮、同级记录及原件，须返回非空数组。任何失败、撤销、过期或冲突都停，退 1 立即撤回。授权截止不得晚于计划有效期。
3. 本地成功只输出请求摘要和验收摘要供对照。云端核版本、结构、提案和单次批准，无法读取私有原件。维护者逐项比对提案及两个摘要，核独立身份、实际证据、未跨轮复用和正式放行后方可批准。原件留在私下，变化即撤回并停止在途操作。每次恢复重新核全套。

### 晋升和恢复

晋升输入 `request` 是严格 JSON。用完整 ticket 和同轮原始复核片段组合，不新增未知字段。下例示意真实全验通过，受限轮必须按上节替换整段 `regression`。摘要均为 64 位小写十六进制，ID 和大小是正整数。生产 `main` 与晋升 `main` 可以不同，但发布逻辑必须一致。源码不等于当前主干时，必须仍能在同版本纯线头验证。

```json
{
  "ticket": {
    "tag": "vX.Y.Z", "sha": "<source>", "main": "<production-main>",
    "run": 100, "attempt": 1, "job": 101, "bundle": 102, "bytes": 103,
    "zip": "<bundle-sha256>", "manifest": "<manifest-sha256>"
  },
  "acceptance": {
    "candidate": "<source>", "manifest": "<manifest-sha256>",
    "round": "<round>", "decision": "<manager-receipt-sha256>",
    "audit": {"candidate":"<source>","kind":"integration","actor":"<audit-actor>","proof":"<audit-proof>","result":"pass","unverified":0},
    "regression": {"candidate":"<source>","kind":"real","actor":"<qa-actor>","proof":"<qa-proof>","result":"pass","unverified":0}
  },
  "window": {"latest": 98, "tag": "vX.Y.Z", "proof": "<exclusive-window-sha256>"},
  "resume": null
}
```

- 每次申请含恢复都要重新核实独占。维护者先清点所有写入途径、旧运行、并发组内待处理项、相同版本和草稿。确认其他写入者已停止，独占到公开回读结束。记录实际稳定 latest ID 和标签，以及独立核查记录的摘要 `window.proof`。它随整份请求另行批准。共用并发组不保证排队顺序，也不能阻止历史工作流、其他客户端或管理员。程序另查旧发行工作流 ID 的未结束运行及 latest 基线，发现冲突即停止。
- 按[单次授权](#单次授权)的对外正式发布边界预报晋升，在拿到验收结果并经本人明确批准后提交晋升 `approval.json` 并触发第 2 轮。只读作业和写作业各自重取五份固定 ZIP，验证源运行、生产 job、文件集、四签、版本、签名策略和逐件内容。发布不编译、不打包、不重签。写作业先建私有草稿，标题暂带清单摘要，正文用冻结原件。按 ID 回读八件，核完整集合和字节，确认授权与标签仍有效后才公开并恢复常规标题。草稿与资产读取放在写前复核之前，每次写入前后均复核两头、批准提交、时限、签名例外和实际标签。
- 保存每次输出的 Release ID、资产 ID 表、运行记录和最终结果。中断后先停写并核实际状态。已建草稿时另开预报，`resume` 改为 `{"release":99,"assets":{"latest.json":100}}` 形式的**实际完整已传快照**，空草稿用空对象。响应丢失时由维护者按原日志、清单、草稿标题和 GitHub 读回数据核对。必须重新授权。只补缺件，已有件先按 ID 和字节核实。发现多余、缺失、替换、不完整上传、审批作废或冲突就停，另行处置，禁止自动删除或覆盖。
- 已公开只允许按完整快照复核。正式地址重新下载八件逐字节核对，稳定版还核 API latest 的版本与 ID、实际 latest 更新入口跳转和清单原字节。禁止降级；预发布不切换稳定 latest。多次请求无法形成跨引用和 Release 的原子事务。最后一次读取之后发生的外部写入仍可能被在途公开请求抢先或覆盖 latest 指向。即使事后复查通过也不能证明期间无其他写入。公开后失败立即报告，保留证据，禁止移动标签、替包、重发或自动回滚。需要修复时另走新版本。原件过期后不得用新构建冒充旧件。
- 正式源另由独立验收者在上述各适用平台用旧版客户端检查更新，确认发现正确的目标版本和架构，核下载、验签和安装。Mac 在更新包验签通过后手动安装已核 DMG，Windows 现场适用时另核自动升级。核重启、历史保留、首次启动、登录和通知，并用同版客户端确认无更新。脚本的字节核对不代替这些实测。

### 正式版群通知

每次经本人批准正式发布后，从公开地址回下载全部八件并与冻结原件逐字节核对，确认 Mac 和 Windows 各 x64、ARM64 四个平台的更新签验全部通过，再默认由**账号 B** 在正式「微博 IM 用户群」发**一次**版本更新通知，无需另请示。发送前核对账号、群、版本和既有发送记录，发送后保存回执。同一版本已发不重发，回执不明先只读核实，恢复流程也不得重复发送。核对未通过、内部候选或预发布不发通知。日常测试消息严禁进入正式用户群。

### 离线预演

安装可信的 Python 3.11+、Minisign 和 actionlint。以下测试不需要凭据，使用公开签名向量、内存 GitHub 夹具和真实生产校验、晋升代码。覆盖原件不变、补建、错批、本版范围回退、审批撤回、草稿断传、恢复和已公开拒绝覆盖，不产生外部发布能力。

```sh
actionlint .github/workflows/release.yml .github/workflows/windows.yml .github/workflows/promote.yml
python3 -IB tests/desktop_promotion.py -v
```

私有复核的进程回执在套件中使用夹具，不能作为整版验收。两个发布入口在 plan 中运行同一套件，现有 PR 的 Checks 不包含它。无发布能力预演只在断网、空凭据、独立临时目录中串行执行。签名步骤用公开向量模拟 CLI 输出，实际调用 Minisign 验签。以模拟的错误轮次、旧入口、移头、撤销、签名中断、外部并发和断传验证停写。需要实物时只取另获准的只读副本，独核原摘要和四签，旧格式仍须在真实准入中被拒。

只读访问只能核已发生的运行。单独获准后，可由维护者用独立的无生产能力工作流验证调度。仅手动入口、Actions 和 Contents 读权限、无秘密、无产品构建或签发步骤，用小夹具复现矩阵和可复用作业。仅通过运行器的工件通道上传短期夹具，故仍需授权执行。分别验证首轮、全量重跑、单目标故障及失败重跑，按每轮 jobs 和工件 API 回读 `Sealed`、`Inspected` 的实际展开值、原轮时窗和引用。用无密钥比对步骤核跨作业 `INSPECTED_INPUTS` 与步骤间 `PREPARED_INPUTS`，故意变更输入应失败。预演不接入实际生产入口或授权分支。

没有真实调度证据时，不能把夹具结果当作 GitHub 作业成功。合入后仍需单独核实首轮跳过与次轮重跑、可复用工作流上下文、作业名和 runner、上传时间精度和继承行、回执步骤名中上传输出的实际值、摘要与实际留存、签名机依赖、私有草稿权限、公共地址和 latest 跳转。证据不符即停，不放宽校验。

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

仅制作待验收安装包时，省略 Playwright 安装步骤，并将最后一条命令中的 `preview` 换成 `candidate`。这个模式生成 DMG 和 SHA-256，跳过启动及桌面测试。本机受限范围内未做的 Intel 实机项列未验。具备条件时，Intel 首次真机验收请覆盖微博登录、收发、搜索、前台通知和外部 ACP 对话。适用时在正式分发前再验证从旧 Intel 构建手动升级到新构建。

# 普通 CI 与备份交换

## 检查入口

交付前重新核对 main 的保护、规则集和 required contexts。若出现按旧名要求的检查，先报告并协调，不能直接删除门槛。

- PR 与 main push 都保留 [Checks](../.github/workflows/ci.yml) 的 `app` 和 [Backup exchange](../.github/workflows/backup-exchange.yml)。Checks 的 `app` 汇总范围判定、静态检查和浏览器矩阵，任一失败、取消或意外跳过都不能放行。两条工作流独立判定范围。
- 备份保留 `scope`、`windows`、`windows-self`。轻量时后两项在 Ubuntu 明示豁免。全量时三个云端作业成功只说明云端部分通过，另按[验收范围](testing/README.md#验收范围)核本机结果。
- 每个工作流独立按 PR 号分组。只有目标 main、非 `release*` 分支的普通 PR 首轮在 synchronize 时取消同组旧运行。重跑、主干和手动运行用独立 run ID。GitHub 的[并发控制](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) 不保证调度顺序，验收仍要复核当前 head。[生产候选与晋升](releasing.md#标签发布)仅手动触发，Windows 打包仅手动或被调用，均不参与本策略。

## Checks 如何分流

`checks-scope` 用[应用规则](../scripts/ci/checks-scope.mjs)核对同仓 PR 的原始差异和实际合并树。main push 逐段查第一父链。改名看两端，删除也查，无法确定就跑全量。两条路径都跑 CI、回归目录单测和发布说明校验。

- **轻量**仅限 `docs/**`、`CHANGELOG.md`、`scripts/release/**`、`tests/desktop_promotion.py` 和纯版本调整的组合。`package.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 只允许替换 weibo-im 自身的三段数字版本，仍须通过版本一致性校验。`static` 跑离线发布单测，`E2E exempt` 明示豁免，无需安装前端依赖或浏览器。
- **全量**覆盖其余改动，包括前后端源码、依赖、工作流、Playwright 配置和 E2E 用例。`static` 增跑 typegen、tsc、lint 和 Vitest（含 [delivery 契约](../tests/delivery-contract.test.ts)）。同时启动四个独立 Ubuntu runner，每片两个 worker。根据 [#147](https://github.com/someblue/weibo-im/actions/runs/52507048829) 和 [三片预演](https://github.com/someblue/weibo-im/actions/runs/52521119305) 的耗时，搜索与翻页分开跑。第 1 片跑 local-search 和 notification-toast，用 `--fully-parallel` 让两个 worker 分担各自使用独立页面的用例。其余片按文件并发，同一 spec 内顺序执行。第 2 片跑 history-pagination、quote-jump 和 viewer-keyboard，第 3 片跑 agent-panel、file-download、group-notifications 和 weibo-im-p0，第 4 片接收其余文件（包括新增文件）。四片都排除 `PERF-01:`。第 3 片功能用例结束后，在同一 runner 上单独用一个 worker 跑 PERF-01，避免其他浏览器进程争抢 CPU。万条消息搜索仍须低于 2000 ms。按系统、架构、Playwright 实装版本缓存 Chromium headless shell 和 FFmpeg，每轮仍检查系统依赖。任一片报错，其他片继续跑完。

本地默认单 worker。在同一工作区复验时设置 `export CI=true`，依次设置 `SHARD=1`、`SHARD=2`、`SHARD=3`、`SHARD=4`，每次执行 [Checks](../.github/workflows/ci.yml) 的 Playwright 步骤脚本，最后运行 `CI=true pnpm test:e2e --grep 'PERF-01:' --workers=1`。同一进程组共享 Next 端口 3107、内存库和临时 Agent 目录，不要在同一机器直接并起多个服务。调整分片时给五条测试命令追加 `--list --reporter=list`，合并用例明细并排序，与未过滤的全量清单逐行比较，保留重复项以便发现重跑。

## 合入顺序

共用文件时，第 1 顺位提 PR 进入 CI 后，第 2 顺位可从自己的候选提交另建本地临时分支，临时合并第 1 顺位的 PR 头，跑单测和定向 E2E，提前排查合并冲突和行为冲突。记录双方 SHA 和结果，发现问题及时通知对方。预演分支只留本地，不提前推送、开 Draft PR 或触发云端 CI。等前序合入后，回到自己的原分支同步最新 main，复核实际组合并补测，再推送最终候选、开 PR 跑完整 CI。预演结果不能替代正式检查。

最后一笔业务 PR 合入 main 后可立即从合入提交准备定版分支，无需等主干全量 CI 跑完。继续跟进主干结果，失败先处理，定版与发布门槛照旧。

## 范围与产物

[判定器](../scripts/ci/backup-scope.mjs) 在 Linux 全历史 checkout 上核对事件 SHA。同仓 PR 同时看唯一共同祖先到 head、base 到实际测试的合并树，校验合并双亲。main 按第一父链逐段比较 before 到 after，拒绝兄弟提交、回退和中间风险变更。额外用 Git 独立检查工作流和 `scripts/ci/` 变化。按 NUL 分隔读取普通文件，禁用重命名折叠，两侧及删除均检查。

纯定版可豁免 Windows 迁移、导出与自恢复。允许改 `CHANGELOG.md` 和上述三个清单中 weibo-im 自身的版本行，逐字节核对其余内容。任何依赖变更、`src/**`、`src-tauri/src/**`、`scripts/ci/**` 或打包脚本改动都跑全量。`windows-lib` 属于 Checks，仍对所有 `src-tauri/**` 改动运行。

其他可豁免项限明确文档、已列出的文档素材、工单模板、delivery 管理文件，以及三个独立测试文件 `tests/e2e/group-notifications.spec.ts`、`tests/e2e/screenshots.spec.ts`、`scripts/qa/regression.test.mjs`。三个文件不参与交换。混合粘贴文档的 `docs/testing/mixed-paste/samples.json` 可豁免。管理提案数据只放行普通文件 `docs/delivery-proposals.json`，名称相似的未知 JSON 仍走全量。Playwright 保留原配置，截图仍需显式设置 SHOT_PREFIX。规范格式的 package.json 仅增删改四个管理命令也可豁免。备份样例 `docs/backup/example-v1.zip`、共享实现、依赖、打包、工作流和判定器本身都走全量。混合含风险、未知路径、特殊文件、空差异、无法取差、强推、fork、手动 dispatch 都走全量。新增豁免前先排查测试夹具和打包引用，补[反例](../scripts/ci/scope.test.mjs)。

### 云端和本机分别负责什么

| 全量时 | 旧流程的托管作业 | 当前托管作业 | 本机人工执行 |
|---|---|---|---|
| 应用、范围 | Ubuntu 各 1 | 不变 | 无 |
| Windows | 3 | Windows Server 2022 x64 迁移、导出和自恢复，共 2 | Windows 11 ARM64 迁移、导出、两路恢复 |
| Mac | 1 | 0 | Apple 芯片 Mac 迁移、导出、两路恢复 |

云端 Windows 只从同一运行的生产作业输出下载，名字含 run ID、实际测试 SHA、Windows 和生产轮次，保留两天。上传后若收尾失败，有明确输出仍做自恢复，原失败保留。日常工作流不连接个人机器。只有正式发行和获准的必要预演保留托管 Mac。ARM64 两端互通未覆盖 Intel Mac 或 Windows x64 跨端互通，云端 Windows x64 自恢复也不能替代本机互通。

### 运行一次可信的本机互通

按[验收范围](testing/README.md#验收范围)，本机适用的 ARM64 环境做第 1–3 步，无需准备另一端。第 3 步的 `export` 已含本机迁移、明文和加密导出及各自的自恢复。核实际结果后单列本机证据。第 4–5 步留给另获准的双向专项，未做就不出互通回执。下文的完整互通核证用于原自动判定，不能以单机结果填补。

只运行经审查、确认来源的完整提交。两端操作人分开保管私有工作目录，只用合成件。禁止自动检出外部 PR 到个人机运行，禁止从评论、PR 附件或云工件导入回执。以下命令由操作人显式执行，入口使用已审固定版本的 [local-exchange.mjs](../scripts/ci/local-exchange.mjs)，与解包目录分开。

1. 在可信的 Mac 管理仓库中确认当前 main 和两条自动运行。PR 须为同仓，先取得实际测试的合并提交，检查其第一亲为当前 main，第二亲为当前 PR 头。主干使用实际 push SHA。两者都要核实整树。以下 `SHA` 是实际检出提交，`APP` 和 `BACKUP` 分别为两条运行的 `ID.轮次`。按本次验收约定填写 UTC 到期时间 `UNTIL`。仅做离线自测时两项都填 `offline`，这种结果不能用于交付。
2. 在仓库外独建仅本人可读写的本地目录 `ROOT`（绝对路径、权限 0700），从干净仓库生成计划和源码。保留第一行输出的批次目录 `BATCH` 和计划摘要 `PLAN`，通过独立可信通道核对摘要和 tar 的 SHA-256。

```sh
node "$ENTRY" begin "$ROOT" "$SHA" "$APP" "$BACKUP" "$UNTIL"
git archive --format=tar "$SHA" > "$BATCH/source.tar"
```

3. 两端各在私有临时环境中准备 Node 22.20.0、pnpm 11.25.0 与核验过的原生 7-Zip 命令 `7zz`。仅使用专用 HOME、缓存、临时目录和必要工具路径，不传账号、密钥或用户数据。Windows 保留系统原生架构环境。各自将同一 tar 解到新空目录，批次目录和工具都放在源码之外。Windows 批次目录只需先复制 `plan.json`。在源码根执行以下命令，Windows 使用相应绝对路径参数。

```sh
pnpm --config.node-linker=hoisted install --frozen-lockfile --ignore-scripts
node "$ENTRY" export "$BATCH" "$PLAN"
```

4. 迁移、导出及自恢复逐项成功后，双方仅交换各自的 `darwin/` 或 `win32/` 下的 `plain.zip`、`encrypted.zip`、`export.json`。在对端批次目录按原层级落地，核对双方独立传递的摘要。不要传 `run-*` 或绝对路径。两端分别执行 `node "$ENTRY" import "$BATCH" "$PLAN"`，将 Windows 的 `win32/import.json` 传回 Mac。由 Windows 负责人独立核对原始结果和处理器报告，单独给出 import 最后一行的确认摘要 `WIN`。
5. 在 Mac 执行 `node "$ENTRY" verify "$BATCH" "$WIN"`，回到可信管理仓库，以 `IM_BACKUP_EVIDENCE="$ROOT" node scripts/delivery.mjs once` 重新对账。复核期间保持使用同一私有证据目录。只信任经过双方核对并由操作人保管的原件。摘要用于发现错件、混批和改动；它不证明递交人身份，不能防止有权重写全部原件的人伪造结果。

每次验收核对所有源文件的 Git blob、精确文件清单和树，按主机、实际架构、批次及明密两份包的摘要绑定消费结果。每路使用单独的 Vitest 进程和新目录。[迁移](../tests/backup-migration.test.ts) 42 例须含 7-Zip 和 4 项收藏回归，四向[交换](../tests/backup-exchange.test.ts)各两例，逐项核对用例名称与成功状态。Windows 上 Node 可能返回 `os.machine() = unknown`，保留原值并核对 Node arm64、系统 ARM64 和独立的操作系统架构证据。套件变化时先审用例及其名称摘要。失败或过期时先撤下对应批次并保留失败证据，重新取证用新空目录，禁止拼接新旧成功项。

## Manager 如何核实互通

[证据采集](../scripts/ci/evidence.mjs)只读最近 100 条运行元数据，所有候选共用这页索引。按仓库和工作流数字 ID、路径、事件、提交、分支和最新 run/attempt 查具体作业，每个需要核实的成功运行多读一次作业页。检查名、作业 ID、实际平台和成功步骤必须齐全。Checks 按受测 SHA 核对静态步骤和四片执行记录，轻量则核对离线单测、豁免标记并重算差异。备份范围步骤名记录 push 的 before 或 PR base 及实际测试 SHA，app 也记录测试 SHA。收尾复读同头所有事件的运行索引，并按开放 PR 的每个头复读完整检查集。手动打包等额外检查的编号、应用、suite、名称、状态或结论变化时放弃本轮。

核证使用本地 Git 中实际受测版本的两份工作流，文件内容必须与已审 Git blob 对应。工作流有改动须审过实际命令再同步更新核证依据。五作业历史仅限切换前主干 `ade329c3` 及其第一父链上使用同一已审旧版工作流的 push，不能用于开放 PR 或后续主干。核实轻量沿用时也逐跳复核应用。缺少实际合并对象或本地历史时重新取得可信对象并对账，不凭同名步骤放行。

- main 要求当前 push 的 app 和备份均成功。新版全量还须同轮 Windows 实跑及相同受测提交、整树和两条运行轮次的可信本机回执。历史五作业按原四向条件判断。轻量须明确豁免，逐次对齐上一个 main push 并用本地 Git 复查每段，直到最近一次可信全量。中途红、排队、缺记录、超出窗口、旧版无标记或本地历史不足均待验，不跳过失败去找旧绿。完整新一轮通过后可重建证据。
- PR 须保留审查，所有实际检查均须成功。两条运行必须对应当前 PR、head、main 和实际合并 SHA，校验 GitHub Actions 应用、check suite 和具体作业。轻量还须复查同仓 PR 差异及 main 全量证据。合入基线前移后，旧 PR 重跑无法证明新的合并树。
- `ci` 和 `followup[].ci` 记录当轮身份、作业编号、模式和沿用链 `inherited`。短报区分全量、免跑沿用与待验。重跑即使再次通过也会更换发布复核轮次，旧快照需重新对账。采集中候选变化时放弃本轮，保留先前快照仅供查阅。

[本机受限整版复核](releasing.md#本机受限整版复核)保留工具对 Windows 卡和跨机双向恢复的暂搁标记、Intel 实机跳过及 Mac ARM64 混合卡部分未验记录。按需实测的 Windows 专项见[本机受限回执](testing/README.md#本机受限回执)，云端交换不能替代现场。Mac 应用内自动升级已永久移出，手动升级与四架构签验保留。`scoped` 不能补齐缺失的本机回执，云端、整树和 `verifiedCI` 条件不变，缺证仍待验。

首次切换由已审候选中的核证代码只读复核。旧主干红时，新的风险 PR 须用自己的试合成、云端实跑和双端回执独立通过。合入后对实际 push SHA 和新轮次重新验收，以此建立新全量基线。PR 绿不改写旧主干失败。若必须恢复旧流程，保留证据，经审查和授权后成组回退工作流与核证代码，按恢复后的实际新提交重新验收。

## 托管容量处置

仅在已获运行授权或已批准推进目标的内部候选构建范围内人工处理（核实符合下述条件后由 Manager 按[自主推进边界](development-workflow.md#按交付结果分工)与[补建规则](releasing.md#一次生产与独验)直接补跑，不再停机请示）。不设重试机器人或定时触发。

1. 固定 workflow、run ID、attempt、事件、原提交、PR 当前 head 和作业 ID。先核对候选仍有效，已过期、有人正在处理、仍在排队或已有新轮次时不追加。用 `actions/runs/{id}/jobs?filter=all&per_page=100` 及 `check-runs/{job_id}/annotations` 只读分页检查所有作业和标注。
2. 仅当目标 hosted 作业已终止、无 runner、零步骤，且失败标注明确为 `The job was not acquired by Runner of type hosted even after multiple attempts`，才按未分配处理。容量 notice、等待时长、零步骤或 workflow failure 单独均不足。人工取消、被新提交取代、权限、安装、产物及测试错误分别调查。混合失败先停下查明其他失败。
3. 首次未分配后至少等 15 分钟，再次至少等 30 分钟。每次重读最新状态、依赖和产物有效期，只选择原运行中失败或确认未分配的具体作业，检查 GitHub 连带执行的下游均尚未执行。已成功作业不得重排。若取消项不可选、下游已成功、产物失效、证据不全或同候选同故障累计已补两次，停下记录并交接。不得通过新建 run 重置次数。
4. 新流程无法核定旧轮混入时保留待验，不因缺少本地证据重排云作业。仅在旧流程中，两个 Windows 恢复作业可分别补验。补 Mac 会带上 `restore-windows`，补 Windows 导出会带上 Mac 和两项 Windows 恢复。上传后清理失败须查原错误，不按容量重排。
5. 核对新 attempt 中实际执行的步骤、恢复方向、产物来源和总结果。沿用既有成功不计新申请。检查未完成或失败保持待验。

## 历史核对与验收

以 Backup exchange 的创建时间为准，从 [51398489818](https://github.com/someblue/weibo-im/actions/runs/51398489818) 到 [51490234444](https://github.com/someblue/weibo-im/actions/runs/51490234444)，含 2026-12-23 17:47:16 至 12-24 02:18:35 UTC 两端。固定 17 次 PR、11 次 main push，按 12-24 03:16 UTC 截点共 78 轮，追加 50 轮。按作业标签识别平台，不能把名称中 Mac 作为来源的 Windows 作业算到 Mac。

| 截点 | 原始记录 | 沿用成功 | 实跑成功 | 托管未分配 | 人工取消 | 在排 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mac | 176 | 50 | 55 | 69 | 1 | 1 |
| Windows | 176 | 104 | 72 | 0 | 0 | 0 |

另有 28 个跳过和 1 个取消的无平台占位，共 381 条。按 attempt 升序，仅成功按 `(run_id, name, started_at, completed_at, runner_name)` 去重，保留首次与沿用来源。原截点在排的 159151218234 后于 03:24:18 开始、03:25:28 成功，最终 Mac 实跑增至 56。后续新 run 另计。

- [文档 PR #68](https://github.com/someblue/weibo-im/pull/68) 共 11 轮。Mac 33 条中 19 沿用、3 实跑、11 未分配，实际非沿用 14 条。第 11 轮 159020806947 沿用第 1 轮 158811293542。Windows 33 条中 30 沿用、3 实跑。
- Mac 的 70 条零步骤取消都有容量提示。[158818938698](https://github.com/someblue/weibo-im/actions/runs/51398489818/job/158818938698) 明确未分配，[158876314134](https://github.com/someblue/weibo-im/actions/runs/51417232250/job/158876314134) 明确人工取消。同期 [app 158876313310](https://github.com/someblue/weibo-im/actions/runs/51417232231/job/158876313310) 在类型检查步骤失败，不能按容量补跑。
- 旧首轮有 Mac 标签的实际记录为 52 条，其中成功 26、托管未分配 25、人工取消 1。跨轮剔除沿用共 126 条。03:16 在排依据当时快照，仅凭事后开始时间无法反推入队时间。
- 按创建顺序用真实 head、相邻 main 首父和模拟 PR 合并树回放，17 次轻量、11 次全量。轻量组原有 Mac 记录 107 条，剔除沿用后 75 条。假定每次首轮完整执行，Mac **计划作业数**从 28 × 3 降至 11 × 1。切换后同一组日常检查计划为 0 个托管 Mac。不能据此推算实际分配次数、耗时或计费。
- 本地跑 `node --test scripts/ci/*.test.mjs scripts/qa/regression.test.mjs`，对两个改动工作流执行 actionlint，再跑原迁移、交换和管理契约。云端另验普通与 fork PR、连续推送、主干、手动、轻量无原生分配、全量 Windows x64 导出与自恢复、失败传播。本机另核迁移及四向两种包。按以上五字段去重后复核，不以本地模拟替代 Windows 或云端证据。

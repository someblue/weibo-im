# 普通 CI 与备份交换

## 检查入口

交付前重新核对 main 的保护、规则集和 required contexts。若出现按旧名要求的检查，先报告并协调，不能直接删除门槛。

- PR 与 main push 都保留 [Checks](../.github/workflows/ci.yml) 的 `app` 和 [Backup exchange](../.github/workflows/backup-exchange.yml)。Linux 始终跑范围与 CI 证据测试、回归目录测试、发布说明、安装、类型、lint、Vitest 和 Playwright。Vitest 已通过 [delivery 契约](../tests/delivery-contract.test.ts) 调用管理单测。
- 旧备份检查是 `export (os)` 两项和 `restore (source, target)` 四项，平台为 `macos-latest`、`windows-2022`。现在包括 `scope`、`windows`、`mac`、`restore-windows`、`windows-self`。[Manager](../scripts/delivery/github.mjs) 查 main 的两个 push 工作流，PR 逐项要求 success。轻量时后四项在 Ubuntu 明示豁免，避免整个工作流缺席或作业 skipped。轻量成功不证明已做跨端测试。
- 每个工作流独立按 PR 号分组。只有目标 main、非 `release*` 分支的普通 PR 首轮在 synchronize 时取消同组旧运行。重跑、主干和手动运行用独立 run ID。GitHub 的[并发控制](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) 不保证调度顺序，验收仍要复核当前 head。发布工作流仅手动或版本标签触发，Windows 打包仅手动或被调用，均不参与本策略。

## 范围与产物

[判定器](../scripts/ci/backup-scope.mjs) 在 Linux 全历史 checkout 上核对事件 SHA。同仓 PR 同时看唯一共同祖先到 head、base 到实际测试的合并树，校验合并双亲。main 按第一父链逐段比较 before 到 after，拒绝兄弟提交、回退和中间风险变更。额外用 Git 独立检查工作流和 `scripts/ci/` 变化。按 NUL 分隔读取普通文件，禁用重命名折叠，两侧及删除均检查。

可豁免项限明确文档、已列出的文档素材、工单模板、delivery 管理文件，以及三个独立测试文件 `tests/e2e/group-notifications.spec.ts`、`tests/e2e/screenshots.spec.ts`、`scripts/qa/regression.test.mjs`。三个文件不参与交换。管理提案数据只放行普通文件 `docs/delivery-proposals.json`，名称相似的未知 JSON 仍走全量。Playwright 保留原配置，截图仍需显式设置 SHOT_PREFIX。规范格式的 package.json 仅增删改四个管理命令也可豁免。备份样例 `docs/backup/example-v1.zip`、共享实现、依赖、打包、工作流和判定器本身都走全量。混合含风险、未知路径、特殊文件、空差异、无法取差、强推、fork、手动 dispatch 都走全量。新增豁免前先排查测试夹具和打包引用，补[反例](../scripts/ci/scope.test.mjs)。

1. 全量一次申请一个 Mac 和三个 Windows 作业。Windows 导出后，`windows-self` 独立验证 Windows→Windows，不等待 Mac。Mac 导出并验证 Mac→Mac、Windows→Mac。`restore-windows` 只依赖范围和 Mac，Mac 已上传即可验证 Mac→Windows，即便 Mac 本机恢复失败。两端均跑迁移和明文、加密包。
   单端导出失败时，另一端仍导出并验证其包在两个可用目标上的恢复。Mac 未分配时 Windows 自恢复仍可运行。缺包、未完成或任何失败不能通过。Windows 上传后若清理步骤失败，仍按已发布的输出执行自恢复，原作业保持失败。缺少生产输出不猜包名，取消后不追加验证。
2. 每路恢复启动独立 Vitest 进程，显式验证 `darwin` 或 `win32`。导出、两路下载分放 runner 临时目录，[原交换测试](../tests/backup-exchange.test.ts) 每例新建数据库和下载目录。第一路失败后仍尝试独立的第二路，保留作业失败。
3. 产物名含 run ID、实际 checkout 的 GITHUB_SHA（PR 合并提交）、来源系统和**生产轮次**。按同一 run 的生产作业输出精确下载，保留两天。例如 Windows 第 1 轮成功、Mac 第 2 轮补跑时读取第 1 轮的 Windows 包。Mac→Windows 第 3 轮补跑读取第 2 轮的 Mac 包，Windows 自恢复仍用第 1 轮。输出缺失、过期或包不全应失败，禁止按最新名称、其他运行或旧工作目录补齐。参见 [GitHub 对部分重跑的说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)。

### Mac 刚上传的包

[主干首轮](https://github.com/someblue/weibo-im/actions/runs/51515677053/job/159208071078)上传成功约 0.425 秒后按原名下载报缺失。随后 Windows 下载同一产物并核对摘要成功。该轮缺 Mac 自恢复，保持失败。仅凭日志无法确定服务端原因，不按容量重排。

Mac 先恢复 Windows 包，再独立[取回本轮 Mac 包](../.github/actions/download-mac/action.yml)。每个子步骤要求复合动作此前成功且作业未取消。Windows 恢复失败时仍可验证 Mac 包，原失败保留。子步骤开始前若已知作业取消，就不再启动该步。在途请求无法保证瞬时停止。

复合动作最多调用下载动作三次。前两次用完整名称作无通配符的 `pattern`。[固定版本](https://github.com/actions/download-artifact/blob/9000827ccba6bdab643e8b6fd33ac0654aef8333/src/download-artifact.ts)列举成功且零匹配时不创建目标目录，仅此时分别等待 2 秒和 6 秒。最后一次严格按 `name` 下载。下载动作返回失败后，复合动作不再发起下一轮。[下载动作内部](https://github.com/actions/download-artifact/blob/9000827ccba6bdab643e8b6fd33ac0654aef8333/dist/index.js)另有暂态重试，三次调用和 8 秒显式等待不限制网络请求总数或总耗时。更新版本时复核零匹配与单匹配的目录行为。

`Verify Mac download` 只检查上传 ID 为正整数并记录，上传和下载 ID 是否一致须另核日志。实际按同一 run 的完整生产名称取包，目标目录须全新，明文和加密两包均须与导出文件逐字节相同。只从下载目录恢复。Manager 要求该步骤和四个恢复步骤均成功。作业内重取不改变生产轮次，也不重排其他作业。

## Manager 如何核实互通

[证据采集](../scripts/ci/evidence.mjs)只读最近 100 条运行元数据，所有候选共用这页索引。按仓库和工作流数字 ID、路径、事件、提交、分支和最新 run/attempt 查具体作业，每个需要核实的成功运行多读一次作业页。复读索引防止取证期间重跑。检查名、作业 ID、实际平台和成功步骤必须齐全。范围步骤名记录 push 的 before 或 PR base 及实际测试 SHA，app 也记录测试 SHA。

- main 要求当前 push 的 app 和备份均成功。全量须有两端导出、上传、迁移与四路恢复。轻量须明确豁免，逐次对齐上一个 main push 并用本地 Git 复查每段，直到最近一次可信全量。中途红、排队、缺记录、超出窗口、旧版无标记或本地历史不足均待验，不跳过失败去找旧绿。完整新一轮通过后可重建证据。
- PR 保留全部原检查和审查要求。两条运行必须对应当前 PR、head、main 和实际合并 SHA，校验 GitHub Actions 应用、check suite 和具体作业。轻量还须复查同仓 PR 差异及 main 全量证据。合入基线前移后，旧 PR 重跑无法证明新的合并树。
- `ci` 和 `followup[].ci` 记录当轮身份、作业编号、模式和沿用链 `inherited`。短报区分全量、免跑沿用与待验。重跑即使再次通过也会更换发布复核轮次，旧快照需重新对账。采集中候选变化时放弃本轮，保留先前快照仅供查阅。

## 托管容量处置

仅在获得运行授权后人工处理。不设重试机器人或定时触发。

1. 固定 workflow、run ID、attempt、事件、原提交、PR 当前 head 和作业 ID。先核对候选仍有效，已过期、有人正在处理、仍在排队或已有新轮次时不追加。用 `actions/runs/{id}/jobs?filter=all&per_page=100` 及 `check-runs/{job_id}/annotations` 只读分页检查所有作业和标注。
2. 仅当目标 hosted 作业已终止、无 runner、零步骤，且失败标注明确为 `The job was not acquired by Runner of type hosted even after multiple attempts`，才按未分配处理。容量 notice、等待时长、零步骤或 workflow failure 单独均不足。人工取消、被新提交取代、权限、安装、产物及测试错误分别调查。混合失败先停下查明其他失败。
3. 首次未分配后至少等 15 分钟，再次至少等 30 分钟。每次重读最新状态、依赖和产物有效期，只选择原运行中失败或确认未分配的具体作业，检查 GitHub 连带执行的下游均尚未执行。已成功作业不得重排。若取消项不可选、下游已成功、产物失效、证据不全或同候选同故障累计已补两次，停下记录并交接。不得通过新建 run 重置次数。
4. 两个 Windows 恢复作业可分别补验。补 Mac 会带上 `restore-windows`，补 Windows 导出会带上 Mac 和两项 Windows 恢复。上传后清理失败须查原错误，不按容量重排。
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
- 按创建顺序用真实 head、相邻 main 首父和模拟 PR 合并树回放，17 次轻量、11 次全量。轻量组原有 Mac 记录 107 条，剔除沿用后 75 条。假定每次首轮完整执行，Mac **计划作业数**从 28 × 3 降至 11 × 1。不能据此推算实际分配次数、耗时或计费。
- 本地跑 `node --test scripts/ci/*.test.mjs scripts/qa/regression.test.mjs`，对两个改动工作流执行 actionlint，再跑原迁移、交换和管理契约。云端另验普通与 fork PR、连续推送、主干、手动、轻量无原生分配、全量四向两种包、失败传播和部分重跑。按以上五字段去重后复核，不以本地模拟替代 Windows 或云端证据。

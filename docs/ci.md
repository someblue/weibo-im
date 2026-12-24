# 普通 CI 与备份交换

## 检查入口

在基线 `ee5aca9e771c7cf626e0cfabf449223e7d2a6974` 核对过主仓库。main 的保护关闭，required contexts、适用规则和规则集为空。交付前重新核对，若出现按旧名要求的检查，先报告并协调，不能直接删除门槛。

- PR 与 main push 都保留 [Checks](../.github/workflows/ci.yml) 的 `app` 和 [Backup exchange](../.github/workflows/backup-exchange.yml)。Linux 始终跑范围回归、发布说明、安装、类型、lint、Vitest 和 Playwright。Vitest 已通过 [delivery 契约](../tests/delivery-contract.test.ts) 调用管理单测。
- 旧备份检查是 `export (os)` 两项和 `restore (source, target)` 四项，平台为 `macos-latest`、`windows-2022`。现在依次为 `scope`、`windows`、`mac`、`restore-windows`。[Manager](../scripts/delivery/github.mjs) 查 main 的两个 push 工作流，PR 逐项要求 success。轻量时后三项在 Ubuntu 明示豁免，避免整个工作流缺席或作业 skipped。轻量成功不证明已做跨端测试。
- 每个工作流独立按 PR 号分组。只有目标 main、非 `release*` 分支的普通 PR 首轮在 synchronize 时取消同组旧运行。重跑、主干和手动运行用独立 run ID。GitHub 的[并发控制](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) 不保证调度顺序，验收仍要复核当前 head。发布工作流仅手动或版本标签触发，Windows 打包仅手动或被调用，均不参与本策略。

## 范围与产物

[判定器](../scripts/ci/backup-scope.mjs) 在 Linux 全历史 checkout 上核对事件 SHA。同仓 PR 同时看唯一共同祖先到 head、base 到实际测试的合并树，校验合并双亲。main 比较完整 before 到 after。按 NUL 分隔读取普通文件，禁用重命名折叠，两侧及删除均检查。

只有明确文档、已列出的文档素材、工单模板和 delivery 管理文件可以豁免。规范格式的 package.json 仅增删改四个管理命令也可豁免。备份样例 `docs/backup/example-v1.zip`、共享实现、依赖、打包、工作流和判定器本身都走全量。混合含风险、未知路径、特殊文件、空差异、无法取差、强推、fork、手动 dispatch 都走全量。新增豁免前先排查测试夹具和打包引用，补[反例](../tests/ci-scope.test.mjs)。

1. Windows 做迁移测试、导出并上传明文和加密包。Mac 做迁移测试、导出并上传，然后分别下载恢复 Mac 和 Windows 包。最后 Windows 分别下载恢复 Mac 和 Windows 包。全量一次仅需一个 Mac 作业。前序作业失败会阻止下游。
2. 每路恢复启动独立 Vitest 进程，显式验证 `darwin` 或 `win32`。导出、两路下载分放 runner 临时目录，[原交换测试](../tests/backup-exchange.test.ts) 每例新建数据库和下载目录。第一路失败后仍尝试独立的第二路，保留作业失败。
3. 产物名含 run ID、实际 checkout 的 GITHUB_SHA（PR 合并提交）、来源系统和**生产轮次**。按同一 run 的生产作业输出精确下载，保留两天。例如 Windows 第 1 轮成功、Mac 第 2 轮成功、末项第 3 轮补跑，应分别读取 1、2 轮。输出缺失、过期或包不全应失败，禁止按最新名称、其他运行或旧工作目录补齐。参见 [GitHub 对部分重跑的说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)。

## 托管容量处置

仅在获得运行授权后人工处理。不设重试机器人或定时触发。

1. 固定 workflow、run ID、attempt、事件、原提交、PR 当前 head 和作业 ID。先核对候选仍有效，已过期、有人正在处理、仍在排队或已有新轮次时不追加。用 `actions/runs/{id}/jobs?filter=all&per_page=100` 及 `check-runs/{job_id}/annotations` 只读分页检查所有作业和标注。
2. 仅当目标 hosted 作业已终止、无 runner、零步骤，且失败标注明确为 `The job was not acquired by Runner of type hosted even after multiple attempts`，才按未分配处理。容量 notice、等待时长、零步骤或 workflow failure 单独均不足。人工取消、被新提交取代、权限、安装、产物及测试错误分别调查。混合失败先停下查明其他失败。
3. 首次未分配后至少等 15 分钟，再次至少等 30 分钟。每次重读最新状态、依赖和产物有效期，只选择原运行中失败或确认未分配的具体作业，检查 GitHub 连带执行的下游均尚未执行。已成功作业不得重排。若取消项不可选、下游已成功、产物失效、证据不全或同候选同故障累计已补两次，停下记录并交接。不得通过新建 run 重置次数。
4. 核对新 attempt 中实际执行的步骤、恢复方向、产物来源和总结果。沿用既有成功不计新申请。检查未完成或失败保持待验。

## 历史核对与验收

以 Backup exchange 的创建时间为准，从 [51398489818](https://github.com/someblue/weibo-im/actions/runs/51398489818) 到 [51490234444](https://github.com/someblue/weibo-im/actions/runs/51490234444)，含 2026-12-23 17:47:16 至 12-24 02:18:35 UTC 两端。固定 17 次 PR、11 次 main push，按 12-24 03:16 UTC 截点共 78 轮，追加 50 轮。按作业标签识别平台，不能把名称中 Mac 作为来源的 Windows 作业算到 Mac。

| 截点 | 原始记录 | 沿用成功 | 实跑成功 | 托管未分配 | 人工取消 | 在排 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mac | 176 | 50 | 55 | 69 | 1 | 1 |
| Windows | 176 | 104 | 72 | 0 | 0 | 0 |

另有 28 个跳过和 1 个取消的无平台占位，共 381 条。按 attempt 升序，仅成功按 `(run_id, name, started_at, completed_at, runner_name)` 去重，保留首次与沿用来源。原截点在排的 159151218234 后于 03:24:18 开始、03:25:28 成功，最终 Mac 实跑增至 56。后续新 run 另计。

- [文档 PR #68](https://github.com/someblue/weibo-im/pull/68) 共 11 轮。Mac 33 条中 19 沿用、3 实跑、11 未分配，实际非沿用 14 条。第 11 轮 159020806947 沿用第 1 轮 158811293542。Windows 33 条中 30 沿用、3 实跑。
- Mac 的 70 条零步骤取消都有容量提示。[158818938698](https://github.com/someblue/weibo-im/actions/runs/51398489818/job/158818938698) 明确未分配，[158876314134](https://github.com/someblue/weibo-im/actions/runs/51417232250/job/158876314134) 明确人工取消。同期 [app 158876313310](https://github.com/someblue/weibo-im/actions/runs/51417232231/job/158876313310) 在类型检查步骤失败，不能按容量补跑。
- 本地按创建顺序用真实 head、相邻 main 首父和模拟 PR 合并树回放，11 次轻量、17 次全量。轻量组原有 76 条 Mac 记录，剔除沿用后 51 条。假设每次均首轮完整执行，预计 Mac 作业从 28 × 3 降至 17 × 1。此估算不含排队、重试与取消，不能与 55 次实跑相减推算节省时间。
- 本地跑 `node --test tests/ci-scope.test.mjs`，对两个改动工作流执行 actionlint，再跑原迁移、交换和管理契约。云端另验普通与 fork PR、连续推送、主干、手动、轻量无原生分配、全量四向两种包、失败传播和部分重跑。按以上五字段去重后复核，不以本地模拟替代 Windows 或云端证据。

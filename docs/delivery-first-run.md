# 2026-12-23 首轮研发简报

本次只读。**无需批复实施，先核实两个缺陷、两个补验范围和一项需求来源。** 其余四项先预研，一项保持暂缓，一项作规范索引。没有新派工、GitHub 写入、发布或定时投递。

## 复核清单

| 事项与依据 | 决策和交接 |
| --- | --- |
| [#55 消息不全](https://github.com/someblue/weibo-im/issues/55#issuecomment-7990625363) | Bug 核实。最新讨论在追问 0.4.2 复现情况。先区分历史补拉和服务端可见性，不能从 #63 推断已解决 |
| [#66 群回复单侧可见](https://github.com/someblue/weibo-im/issues/66#issuecomment-7992255969) | Bug 定位。有同一窗口内双方官方历史不同的复现线索。与 #55 关联，保留两单。缺失机制、持续时间和可控修复点未证实 |
| [#15 诊断入口](https://github.com/someblue/weibo-im/issues/15#issuecomment-7578184789) | [#23](https://github.com/someblue/weibo-im/pull/23) 已合入。已有 macOS 安装版记录，Windows 审查与安装版实测分列，补核实安装版路径和操作 |
| [#46 另存为](https://github.com/someblue/weibo-im/issues/46#issuecomment-7798335784) | [#56](https://github.com/someblue/weibo-im/pull/56) 已合入。[#60](https://github.com/someblue/weibo-im/pull/60) 有后续 Windows x64 定位证据。逐项核对系统面板、替换、取消和重试，macOS、其他架构与官方双端未证实的范围继续待验 |
| [#62 日期范围](https://github.com/someblue/weibo-im/issues/62) | [#63](https://github.com/someblue/weibo-im/pull/63) 只关联日期回溯底层能力，无完整日期范围 UI 交付证据。先确认消息来源，再界定获取、搜索与界面 |
| [#57 表情回应](https://github.com/someblue/weibo-im/issues/57)、[#64 群成员候选](https://github.com/someblue/weibo-im/issues/64) | 原版对照候选。分别核对双端支持范围和选中成员后的实际指向 |
| [#65 字号](https://github.com/someblue/weibo-im/issues/65)、[#67 多账号 CLI](https://github.com/someblue/weibo-im/issues/67) | 拓展候选。先核对已有能力，明确作用域、账号隔离和非目标。尚未批准 |
| [#11 普通问候过滤](https://github.com/someblue/weibo-im/issues/11#issuecomment-7539224428) | 后续暂缓决定覆盖早期建议。维持开放，不排期 |
| [#18 跟踪规范](https://github.com/someblue/weibo-im/issues/18#issuecomment-7574423556) | 常驻参考。保留分支和 PR 要求，隔离并行按[当前规范](development-workflow.md)执行 |

## 证据与复跑

首轮之后的产品与技术提案见[七项清单的复建命令与公开输入](delivery.md#复建-2026-12-23-七项清单)。首轮统计保留当时的快照。

- 17:32:49 UTC 首次成功全量。共 40 个 Issue，其中 11 个开放，26 个 PR，111 条普通讨论评论，10 项跟踪清单，0 个实施草案。17:33:03 UTC 重读无变化。采集开发期间恰逢标签变化，前后索引不一致的读取被拒，稳定后才采用结果。未将失败的读取计入增量。
- 远端 main 和 [v0.4.2](https://github.com/someblue/weibo-im/releases/tag/v0.4.2) 标签均为 `d378eebaec0e0a524afdbb6d7f0276570d064bb5`。本地历史核对 #23、#56、#60 合并提交均在该标签内。发布记录有 8 个附件，包含更新清单与校验文件。[Checks](https://github.com/someblue/weibo-im/actions/runs/50573622840) 和 [Backup exchange](https://github.com/someblue/weibo-im/actions/runs/50573622891) 成功。未下载、验签或执行客户端，不能据此宣称原生回归通过。
- 空 HOME、清空环境凭据，保留 Git 和 gh，初始化退出 0，诊断退出 2，实时读取退出 1。只提供既有 gh 配置后，同一空 HOME 于 17:36:29 UTC 重建 11 个开放事项，批复凭据仍未绑定。该演练复用本机 checkout，没有复制账号或旧账本。
- 依[初始化与诊断](delivery.md#初始化与诊断)运行命令。隔离测试使用临时账本、虚构的方案和本地 GitHub 替身，验证整条 CLI、事务回滚、断网重启、重复事件、拒绝、暂缓、候选漂移和失败留待验。模拟证据只证明管理工具的分支行为。真实产品预研、候选审计与回归由相应负责人另交。
- 以上为人工复核后的历史摘要。后续 `once` 对账以 GitHub 现状为准。最新评论 ID 与 PR 编号可从 `show --json` 追溯，不能把历史摘要当成授权输入。

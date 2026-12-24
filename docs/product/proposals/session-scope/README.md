# T2 · 单会话离线验收能否隔离后台操作（#73）

桌面端选中指定私聊时，联系人刷新仍可能把别的会话摘要写进历史，服务端也会独立拉取群消息。建议在独立分支先拆出选择规则，再让启动、归档、提醒和已读共用同一份固定范围。代价是要同时观察控制器、服务端队列和临时库，单看窗口或网络记录都不够。

**是否以 e6efce2c 为基础，按下述范围做离线对照？** 本轮仅此一项待决，未获批、未运行。已核对[#73 原单](https://github.com/someblue/weibo-im/issues/73)和 [OWNER 的 IM-PLAN/1 refactor](https://github.com/someblue/weibo-im/issues/73#issuecomment-8004803142)。公开讨论和[原清单 T2](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/delivery-2026-12-23.json#L10-L14)只用于核对范围。

## 保留哪些行为

资料主干 [e6efce2c](https://github.com/someblue/weibo-im/commit/e6efce2c6e623c58641535b3ba6cd909c0b27fa0) 的 `src`、`src-tauri` 与 [0.4.2 原基线 d378eeba](https://github.com/someblue/weibo-im/commit/d378eebaec0e0a524afdbb6d7f0276570d064bb5) 相同。[#70](https://github.com/someblue/weibo-im/pull/70) 的 [463bfad0](https://github.com/someblue/weibo-im/commit/463bfad0da3ecff9308122a999368a85f84596db) 是独立候选。两版均有以下路径。

| 路径 | 普通启动与运行 |
| --- | --- |
| [选中与刷新](https://github.com/someblue/weibo-im/blob/d378eebaec0e0a524afdbb6d7f0276570d064bb5/src/client/im/controller.ts#L442-L521) | 依有效联系人返回顺序，无选中或原项消失时选首项，空表清空。原项仍在则保留，换身份清旧状态后按新列表选择。首次摘要登记去重，不触发提醒，后续非当前会话可能直接提醒或补查群历史。 |
| [联系人读写](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/im/read-through.ts#L602-L670)与[横幅过滤](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/im/banner-filter.ts#L137-L165) | 刷新时可存摘要、合并消息区间并替换全量快照。启用过滤的群还可能查历史、更新检查点，早于控制器选中。 |
| [群归档](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/im/group-archive.ts#L6-L40) | 桌面服务独立刷新联系人，逐个处理消息号有效的群。窗口隐藏也可推进归档，归档本身不标读。 |
| [已读](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/client/im/controller.ts#L825-L854) | 自动已读依赖[最新正文可见信号](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/MessagePane.tsx#L366-L395)。自动和手动都要核对当前会话、前台、身份、正文和未读或提及状态，成功后才扣除本次未读。 |

[候选保留首选和回退](https://github.com/someblue/weibo-im/blob/463bfad0da3ecff9308122a999368a85f84596db/src/client/im/controller.ts#L528-L551)，在[未读预览领先正文时延后已读](https://github.com/someblue/weibo-im/blob/463bfad0da3ecff9308122a999368a85f84596db/src/client/im/controller.ts#L466-L477)，[补回的历史不计作新到提醒](https://github.com/someblue/weibo-im/blob/463bfad0da3ecff9308122a999368a85f84596db/src/client/im/controller.ts#L845-L894)。两个固定版本分别回放，普通行为对照各自未改代码。

## 为什么要在请求前限定范围

只固定选中项挡不住上述后台操作，响应返回后再核对身份也挡不住已发出的请求。直接沿用现有工具会跳过关键路径。

- [Mac 限定工具](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/testing/macos-rc.md#L10-L17)用单个本地私聊联系人和内存库，可检查指定对端的定向读、轮询和越界拒绝。它绕过通讯录，禁用已读、群归档和桌面通知，无法证明多会话隔离或重启恢复。
- [Windows 无账号工具](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/testing/windows-native-qa.md#L72-L76)已有两种架构打包和未登录 401 捕获记录，尚未在来宾运行。即使回放成功，也只能检查未登录前端，无法验证消息隔离。

## 建议的离线对照

1. 先在测试副本中抽出纯选择函数，与原选择结果逐项比对。测试明确区分普通对照与限定样本。限定样本必须预先给定合成身份和完整会话键（`dm:` 或 `group:` 加 ID），从当轮有效列表唯一匹配。缺失、歧义或变更即停，不回退到普通选择。
2. 每例用独立空目录和临时库，禁外联。保留原控制器、归档和读写逻辑，在副本内插入范围判断，模拟身份、上游及通知。限定组读完整合成列表做判定，按键单独写入目标。尤其不能把过滤后的单行交给[全量替换](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/store/contacts.ts#L20-L41)，否则会删除其他行。预置非目标记录检查误删。
3. 控制器与归档任务在调度、[出队](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/im/history-queue.ts#L12-L42)发请求、回包写入或提醒前均核对身份、会话键和本轮编号。失效即取消定时器、废弃排队和在途结果。断线暂停，重连先重新核对，缓存不能放行。已拒绝的轮次保持停止，旧值恢复也不解锁。

### 可复验样本与预期

按[上游消息结构](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/weibo/service.ts#L21-L48)和[本地响应契约](https://github.com/someblue/weibo-im/blob/d378eebaec0e0a524afdbb6d7f0276570d064bb5/src/types/api.ts#L31-L69)构造脱敏数据。合成身份甲、乙，私聊 D、E，群 G 与 D 同号。保留 `contacts[].user.id/type`、`message`、`unread_count`、`direct_messages`、`messages`、`accountId`、`conversationKey`、`upstream`。默认固定甲的 D，开启提醒、关闭勿扰，新消息由他人发送。用虚拟时钟注入前台、隐藏 60 秒、回前台信号，让轮询、联系人刷新、归档都到期，分别令归档早于和晚于首次选择。

| 输入与顺序 | 限定样本预期 | 普通对照预期 |
| --- | --- | --- |
| 冷启 `[D,E,G]`、`[E,G,D]`，再重排 | 两次首个正文均为 D，重排不切换 | 分别选 D、E，重排保留原项 |
| 未指定身份或目标、同键重复、仅余同号 G，或 D 消失、列表清空 | 不选替代项，立即停止 | 无限定参数，D 消失选剩余首项，空表无选中 |
| 甲换乙再换回，乙也有 D。分别延迟 D 的轮询、已读回执和固定 G 时的归档响应 | 迟到结果不写库、不扣未读、不提醒，乙不启动，甲恢复仍停 | 清旧状态，按新身份列表选择，旧回执不改新会话 |
| 选 D 后隐藏，E、G 摘要号和未读递增。G 分别给关键词命中、未命中和横幅过滤样本，再改用固定 G 的独立样本 | 固定 D 时 E、G 五项全零。固定 G 时能观察到 G 的归档，D、E 全零 | E 未静音则提醒，G 补查、归档，关键词组仅命中时提醒，重复消息不重报 |
| D 未读 1 条，摘要先到。隐藏后补齐正文，回前台核验，分别注入可见或手动已读。再给新消息和候选历史回补 | 等待和隐藏时不标读，核验后 D 已读一次，成功后余额为零。新消息按规则提醒，回补不提醒 | 分别核对本版等待条件、已读次数、未读余额及提醒渠道 |
| 断线后只给缓存，再恢复相同或不同身份、目标。拒绝后返回迟到的成功响应、刷新并尝试改投 E | 仅未被拒绝且重新核实原组合可继续。变更或拒绝后所有会话均停 | 回前台刷新并恢复当前会话，按原身份核验与回退规则处理 |
| 重建控制器与服务，仅保留本例临时库和未完归档游标 | 不继承许可，重新明确给定并核实甲和 D 才可继续。缺失或冲突不续跑 | 仍按有效列表启动，群归档按原进度处理 |

### 通过与停止条件

按提交、样本、事件顺序、身份代号和会话键记录决策与调用。联系人列表回放单列，不能豁免由摘要触发的读写。分别在传输层、模拟上游、存储写入和通知出口计数，连失败、重试也计入。规则提前拒绝的意图另记。排空延迟任务后再比对库中快照、消息、区间、游标和检查点。

**限定组逐例要求非目标五项均为零**，即正文请求（含轮询、补查）、已读、归档、提醒（声音、桌面通知、卡片）和发送。拒绝后所有会话新增调用和写入为零。全程禁止发送，触及客户端或服务端发送入口即失败。

目标正文、已读、群归档和提醒正例须实际触发模拟调用。普通组选择及副作用须与同版原轨迹一致。任何越界、漏记、正例未触发、普通行为变化或无法隔离都停止，记录首个差异。

### 迁移与后续边界

无需迁移账号、配置或数据库。失败或撤回时弃用实验分支，清理本轮临时数据，按原提交复跑[原启动与控制器用例](https://github.com/someblue/weibo-im/blob/d378eebaec0e0a524afdbb6d7f0276570d064bb5/tests/controller.test.ts#L35-L76)。

真实认证、跨进程竞态、原生可见性和系统通知实际送达仍未知。只有离线对照通过且独审后才评估桌面复用。换基线、客户端实施和真实环境验收须另批，本案不改 UI、API、客户端配置或工作流，不接入真实账号、不收发消息、不增加多账号支持。

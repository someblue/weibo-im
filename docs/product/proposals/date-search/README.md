# P2 · 当前会话按日期查消息（提案）

> #62 的单日筛选和加载交互以 [右侧搜索聊天记录](../../message-history.md#右侧搜索聊天记录) 为准，旧多日提案仅供追溯。

只记得月初发过书单，逐页往回翻太慢，建议在当前微博会话按本地日期先查缓存，**请拍板首版是否允许用户点一次就分批联网补查、随时可停**，还是只查缓存。

> **消息来源待确认。** [#62](https://github.com/someblue/weibo-im/issues/62) 原话是「微信消息」，2026-12-23 核对时无讨论评论。暂按微博群聊和私信预研，不做跨平台导入，来源澄清前不据此结案。

## 1　选日期，不用先把聊天翻到月初

![周末读书会的会话搜索新增日期按钮，日历选中 2026 年 12 月 1 日至 3 日，等待查本机](preview.png)

点会话右上角放大镜或按 Cmd/Ctrl+F，在搜索框旁点新增的「日期」。聊天只加载到 12 月 15 日，仍可依次点 1 日、3 日，再点「查本机」看这三天已存的消息。点一次可查单日，关键词可留空。结束日早于开始日时提示重选。「取消」或 Esc 放弃本次选择，焦点回到日期按钮。

## 2　先看命中，再决定要不要找得更早

![搜索书单已找到三条，补查停在 12 月 2 日 14:10，12 月 1 日尚未获取，可继续补查或定位原文](detail.png)

输入「书单」缩小范围。本机结果标「仅查本机」，点「联网补查」才向微博取历史。图中已找到 3 条，点「暂停」后还没取到 1 日的记录。点「继续补查」接着找，或选中陈雨的第一条按回车，直接看投票结果的上下文。

- 搜索和补查不移动聊天。选定结果后才按消息 ID 定位并高亮。「返回原位置」恢复原消息及屏内偏移，保留条件、结果滚动位置和草稿。原文不可用时留在原处并提示。
- 「清除日期」停止补查，保留关键词，恢复已加载消息搜索。关闭搜索回到放大镜。切会话、切账号或改日期取消旧查询，迟到结果不能覆盖新面板。

**备选只查本机。** 省去联网和等待，但未缓存的旧消息仍需手动翻页。不做跨会话搜索、后台全量同步或 CLI 改造。

## 怎样才算查过这段时间

| 证据 | 给用户的反馈 |
| --- | --- |
| 只查过缓存，或回溯未到起日 | 图中本机也没有 1 日记录。若有零散缓存，仍展示命中，提示「尚未回溯到 12 月 1 日」。 |
| 最新页连续回溯至起日零点前的有效记录，并重查选段 | 「已回溯至起日之前，微博可能未返回全部记录」。时间可能乱序，不能保证完整。若分页有缺口，仍提示未查完。 |
| 空页、游标重复、离线或限流 | 停止自动请求，保留结果，说明原因。停滞可手动重试，离线等恢复，限流按退避时间开放重试。短页不能证明到头。 |

零命中始终写「已查记录中未找到」并保留范围提示。现有上游无法证明这几天没有消息。

## 基线核对与实现边界

- **桌面。** [既有桌面记录](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/testing/2026-12-13-message-reading.md#写清搜索覆盖的时间)一次手动扩展从 22 条到 79 条。[会话搜索](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/MessagePane.tsx#L327-L335)仅查加载窗口，[最多显示 100 条](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/domain/im/search.ts#L24-L25)。[已导入会话](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/backup/HistoryDialog.tsx#L70-L99)另有入口。
- **CLI。** [messages](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/cli/commands/messages.ts#L22-L93) 用 `--before` 指定消息 ID，`--all` 跟随游标，`--max-pages` 默认 20 页。[search](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/cli/commands/search.ts#L21-L56) 必填关键词，`--key` 可限会话，只查本地。两者和[搜索路由](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/app/api/weibo/search/route.ts#L21-L33)均无日期参数。
- **日期读取。** [内部函数](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/im/history.ts#L24-L72)尚未接到界面。新接口须校验账号、会话类型和 ID。固定查询时的本机时区，使用 Unix 秒区间 `[起日零点，末日次日零点)`，按日历推进，跨夏令时不加固定 24 小时。[cachedHistory 底层](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/store/messages.ts#L355-L363)一次读整段，需按时间和整数 ID 分页、去重，最新在前，沿用撤回与横幅规则。定位复用[返回栈](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/client/im/useTimeline.ts#L33-L53)，[上下文读取](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/im/timeline.ts#L24-L40)可能联网，需提供只读缓存路径。
- **联网成本。** [traceHistory](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/im/history.ts#L18-L72) 按 ID 回溯，可能连带取回结束日之后的消息，只展示选段。每批默认五页，拟自动接下一批并更新进度，沿用[按账号排队和退避](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/adr/0006-history.md#webim-与调度)。全历史状态与 `crossed` 都不能单独证明选段完整。

### 暂停后从哪里继续

- **服务按页保存。** 消息、ID 区间和[日期进度](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/store/history-state.ts#L66-L69)在[同一事务](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/im/history.ts#L317-L324)提交。每提交一页，若有进展且尚未越过起点，就写入 `budget`。[模拟测试中，第二页断网后重开数据库仍能续查](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/tests/history-upgrade.test.ts#L156-L180)。在途页若在[收到响应后检查](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/im/history.ts#L266-L272)时发现已取消，就不写入该页。取消不会回滚已提交的页。
- **续查有条件。** [再次调用 traceHistory](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/im/history.ts#L43-L69)时，同账号、同会话、起点 Unix 秒相同，且最近记录为 `budget`、游标仍落在已存区间，才从该区间**当前最小 ID** 继续。若缺少有效进度、换起点或状态为 `stalled`、`crossed`，先取最新页，仍可利用合并后的区间。新起点首次提交进度时替换旧进度，已存消息保留。
- **拟议界面。** 暂停后保留本次条件和结果，按实际提交进度继续。上述日期进度只含起点、游标和状态，不含结束日、关键词或面板位置。重启后拟由用户重选日期、按需输入关键词并主动补查，不自动恢复搜索。

## 待验收

实施后在 Windows（原反馈平台）与 macOS 实际桌面各测已读测试群和私信，记录构建、时区、操作与结果。故障注入单列。

1. 选 12 月 1–3 日，命中 1 日 00:00 同秒多条及 3 日 23:59:59，排除 11 月 30 日 23:59:59 和 12 月 4 日 00:00。单日、跨月、纽约 2026 年 3 月 8 日和 11 月 1 日分别核对，23 和 25 小时都不漏不重。
2. 断网能查到窗口外缓存，加词、清日期可逆。点「联网补查」前无日期补拉请求。乱序重页不重复，第 101 条可达。空页、限流和断网零命中仍有范围与恢复提示。
3. 第一页已提交 `budget`，第二页在途时暂停，不再请求第三页。核对取消生效前已提交的页保留，取回后检测到取消的页未写入。重启不自动补查。重选后手动补查，满足续查条件时首个请求用已提交区间的当前最小 ID，换起点或游标失效时用 `0`。
4. 小窗和放大后日历可操作。切号、切群、改日期后旧响应不串入。跳同文不同 ID 的第二条，只高亮该条。返回后原行与偏移恢复，焦点回所选结果，草稿及未读不变。

## 对照依据与未知项

[仓库既有观察](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/product/research/history-accounts.md#L11-L15)中，[Android 16.12.0 与官方 WebIM](https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/product/research/interaction.md#L7-L9)看的入口不同，前者的管理聊天记录页显示清空选项，后者已读私聊顶部和工具栏未见日期入口。[微博粉丝群旧说明](https://weibo.com/ttarticle/p/show?id=2309404512758157672610)只佐证群设置下关键词与分类检索。[Slack 官方帮助](https://slack.com/help/articles/202528808-Search-in-Slack)介绍会话内搜索和 `on:` 等日期条件，本案用日历免记语法。

本轮仅核对资料、源码和[静态提案稿](preview.html)（地址加 `#detail` 看图 2）。未实测客户端。待用同一账号在微博双端的已读群、私信分别查同一条旧消息，核对跳日、筛选区间、加词、返回和空结果。上游能否按日期直达及可取年限未知。

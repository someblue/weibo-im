# 微博桌面版 · 五项产品选择与两项离线提案

> 多账号现行规则与 CLI v2 详见[账号指南](../accounts.md)。

> #62 的单日筛选和加载交互以 [右侧搜索聊天记录](../message-history.md#右侧搜索聊天记录) 为准，旧多日提案仅供追溯。

2026-12-23 · [固定基线 `e6efce2c`](https://github.com/someblue/weibo-im/commit/e6efce2c6e623c58641535b3ba6cd909c0b27fa0) · [原研究表](../research/README.md)

**以下为当时的提案，P3 已按[最终产品定义](../group-mentions.md)定案。** P1–P5 只选方向，T1、T2 逐项另批离线对照。每项可采纳建议、选其他方案、暂缓或拒绝，未表态的项目保持原状。实施、真实收发或表态另需本人明确授权。下列十张图均为虚构样例的设计预览，点图名可看原图。适配微博已有功能仍须补齐官方双端同场景实测。

## 产品方向

| 问题与提案全文 | 建议与代价 | 请本人选择 · 两步预览 |
| --- | --- | --- |
| [P1　聊天字号 #65](type-size/README.md) · 桌面字号固定。Android 有六档通用预览，私信效果未验。 | 本机共用四档，建议会话摘要随正文放大。窄栏能显示的字会变少。 | **摘要联动，还是保持原大小？** [试选特大，只改样例](type-size/preview.png) → [应用后正文换行，摘要提前省略](type-size/detail.png) |
| [P2　日期搜索 #62](date-search/README.md) · 当前只查已加载消息。原单所指平台待确认。 | 暂按当前微博会话和本地日期先查缓存，建议点「联网补查」后才自动分批取历史。联网要等，也无法保证查全。 | **提供联网补查，还是只查本机？** [选 1 至 3 日查本机](date-search/preview.png) → [补查暂停，已命中三条，尚未取到 1 日记录](date-search/detail.png) |
| [P3　群聊提及 #64](../group-mentions.md) · 已定案。 | 输入 @ 后按昵称或拼音筛选，最多五行，滚动查看更多。 | 名单内均可选，按纯文本发送。[历史提案](mentions/README.md) |
| [P4　群消息回应 #57](reactions/README.md) · 桌面只能主动点赞。网页群菜单见 25 项，Android 长按未见，写入与取消待验。 | 建议「回应」与赞并排，容易发现，多占一格。仅限同类群消息上已验证可添加和取消的选项。 | **并排，还是仅放右键菜单？** [打开选择器，已有一人鼓掌](reactions/preview.png) → [确认后变两人，可取消自己的回应](reactions/detail.png) |
| [P5　CLI 多账号 #67](accounts/README.md) · 当前服务只有一份登录。并行续期与隔离待验。 | 建议桌面只看一人，启用多账号后新旧脚本都用 `--as` 指定身份，可防止随桌面切号改投，但需迁移旧脚本。保留单账号 `--account` 的校验作用。 | **强制指定，还是无参绑定首个账号？** [管理两个登录，切换不改监听身份](accounts/preview.png) → [确认只退出许宁，林舟不受影响](accounts/detail.png) |

## 另批离线对照

仅在本人逐项批准后，才可从上方固定提交各建独立分支，用脱敏协议、合成样本和隔离数据做对照。换基线须重批。两项均无新界面，不接真实账号，不改客户端。

- **[T1　历史取回与补显 #72](history-progress/README.md)**　持续来消息时，旧缺口可能一直轮不到。是否将取回和补显分别排队，与原策略、#70 候选做对照？每轮上游请求上限不变，可能用足余量，近期缺口多等几轮。既有 873 条合成样本的显示数仅指控制器合入后的去重条数，未证明屏幕可读或新方案有效。原生阅读效果另验。
- **[T2　单会话隔离 #73](session-scope/README.md)**　只选中一个会话，后台仍可能处理其他会话。是否对照普通启动与限定范围，逐项核对其他会话的正文请求、已读、归档、提醒和发送均为零？需同时检查队列、控制器和临时库，目标缺失即停，普通启动保持原行为。真实环境能否隔离仍未知。

## 沿原单跟进，无需在这里重批

- **已合入待补验**　Windows ARM64 解包版已核对 [#15 诊断摘要和日志定位](https://github.com/someblue/weibo-im/issues/15#issuecomment-8003209757)、[#46 文本附件取消与改名另存](https://github.com/someblue/weibo-im/issues/46#issuecomment-8003210661)。完整安装、日志轮换、视频原件和替换重试等仍待验。
- **历史缺失**　[#55 本地漏显](https://github.com/someblue/weibo-im/issues/55#issuecomment-8004183515)已有隔离复现，原反馈是否同因未知。[#66 双方官网历史不同](https://github.com/someblue/weibo-im/issues/66#issuecomment-8004184434)要分别核对服务返回和桌面显示。[#70 固定候选](https://github.com/someblue/weibo-im/commit/463bfad0da3ecff9308122a999368a85f84596db)不能证明送达或两单已解决。
- **暂缓与规范**　[#11 普通问候过滤](https://github.com/someblue/weibo-im/issues/11#issuecomment-7539224428)维持暂缓。[#18](https://github.com/someblue/weibo-im/issues/18#issuecomment-8005667911)仅作[协作流程](../../development-workflow.md)索引。

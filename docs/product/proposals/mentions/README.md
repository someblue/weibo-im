# 群聊里选人提及 · [#64](https://github.com/someblue/weibo-im/issues/64) 历史提案

> 已由[最终产品定义](../../group-mentions.md)取代。下方旧图和重名限制仅作历史记录。

群聊手填昵称容易点错人，建议输入 `@` 后在光标处选人，**请决定在收件端验证通过后，先开放群内昵称唯一的成员（推荐），还是等同名也能准确定向再一起开放。**

![图一，周末读书会的草稿中间输入 @，候选列表高亮许宁，两位林舟显示不同的 UID 尾号并暂不可选](preview.png)

**① 在句中选人。** 在「想请」和「带大家读序言」之间键入 `@`，光标上方展开名单。继续输入可按昵称筛选，点击许宁，或用 ↑ ↓ 移到图中橙色行后按 Enter。图中两位林舟头像相同，UID 尾号不同，暂不可选，方向键会跳过。Esc 关列表，保留原字。

![图二，列表收起，草稿中出现橙色的 @许宁，光标留在分隔空格后、原有的“带”字前](detail.png)

**② 继续编辑。** 仅替换这次的 `@` 和查询字，补一个分隔空格（已有则沿用），光标停在「带」前。橙色只标记草稿里选了谁。一次撤销可回到原查询。多人提及验证通过后，可在同一条草稿中重复选人。选择不会发送，需另行点「发送」或使用发送快捷键。

两图均为虚构数据的静态提案，未上线、未收发。[离线源稿](design.html) 按 1280 × 840 打开，地址末尾加 `#detail` 查看第二态，PNG 为两倍分辨率。

## 范围与取舍

推荐保留同名行并说明原因，避免用户以为漏了人。**备选**是等能按身份准确定向后一起开放，届时可从同名者中任选一人，代价是其他成员也要等。若连唯一昵称也无法验证，两个方案都停在预研，不交付只补文字的版本。

仅限桌面群聊正文，排除本人、全体和非本群成员。不接入私信、Agent、群管理或提醒名单，不改通知偏好。首版只按昵称查，暂不支持备注、拼音。

| 情况 | 拟议行为 |
| --- | --- |
| 中文输入、取消 | 合成期间方向键、空格、回车归输入法，上屏后才筛选。列表打开时 Enter 只插入，空列表、长按、选词回车及发送快捷键都不提交。点外部、移出查询、改选区或删掉触发符即关闭，旧请求不能改写新位置。 |
| 复制、修改 | 邮箱和链接内不唤起。手写同名文字、粘贴或拖入只作文本，不推断身份。左右键整段跨过标记，退格删除整段及自动补的空格，撤销、重做同步恢复文字和身份。引用自动前缀单独记录，取消引用不删手选成员。 |
| 名单与身份失效 | 加载失败可重试，无匹配可改字。名单截断显示「仅显示部分成员」，不能据此推断唯一。切群或切号丢弃旧响应。发送前复核本群 UID 和昵称，遇到改名、退群、重名或无法核实，整批暂停，保留正文和附件，提示重选、移除或重试，不改投同名者。回执不明不自动重发。 |

## 现有证据与缺口

- **本轮查证。** 2026-12-23 读取原单及讨论，无评论。匿名复核[微博 WebIM 脚本](https://h5.sinaimg.cn/m/pcweibochat/js/app.8173ba51.js)，哈希与[既有记录][web]一致。`atUserList` 排除自己，`handleKeyDown` 和 `insertItem` 支持键盘及昵称插入。`togroup` 普通文字见 `content`，全体另设 `at_all`，未见个人 UID 单独传递。无法据此认定服务端如何解析或同名是否实际存在。
- **既有观察。** [Android 16.12.0 与 WebIM][web] 当时未进群。[旧版 Android 回复][quote] 点开头昵称能进主页，[16.11.2 普通群][android] 未显示单独接收 @ 的开关。两者均未验证选人送达。[Slack 官方说明](https://slack.com/help/articles/205240127-Use-mentions-in-Slack) 支持反复选人及同名消歧，仅借鉴交互。
- **桌面基线。** [成员接口][members] 一次请求最多 5000 人，提供 ID、昵称、头像及截断提示。[编辑器][editor] 处理选区、输入法和原生撤销，[草稿][draft] 已有引用前缀。拟按账号、群及草稿版本保存选中区间和 UID，随编辑移动，换行和表情按实际正文映射。[发送入口][send] 及[群聊发送路径][service] 没有个人提及参数，不臆造字段。[接收高亮][receive] 也会匹配昵称子串，不能用它判定送达。

## 真实验收条件（待另行授权）

1. **先补官方对照。** 只在核实仅有 A、B 的测试群，A 在 Android 和 WebIM 分别输入句中 `@`，核对筛选、取消、选 B 和发送，再对照手输、粘贴相同文字。记录版本、操作、脱敏发送字段和 B 端结果。若普通文字也触发非预期提及，先解决误提醒再开放，绝不设置全体标志。
2. **验桌面编辑。** macOS、Windows 实机在常用窗口与 840 × 560 重走两图，分别用鼠标和键盘。中文选词不误发，浮层不越界。带引文、表情、附件测试句中插入、移光标、撤销重做、切群切号，核对两侧正文和选择身份。用隔离样例补测同名、截断、退群和迟到响应，失效时零发送。
3. **验实际指向。** A 用桌面发，B 在官方端收取并重开记录，正文完整、点名打开 B 对应 UID，并核对 B 的提及标记，与手输、粘贴对照。另记系统推送。仅凭 A 端回显、发送回执或昵称着色不能通过。同名、多人缺真实样本时单列未验，暂不开放。

[web]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/product/research/interaction.md#L7-L9
[quote]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/testing/2026-12-10-quote-navigation.md#L46
[android]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/group-notifications.md#L17-L19
[members]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/app/api/weibo/group-members/route.ts#L17-L35
[editor]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/ComposerEditor.tsx#L96-L209
[draft]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/MessageComposer.tsx#L83-L117
[send]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/app/api/weibo/send/route.ts#L18-L28
[service]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/weibo/service.ts#L163-L191
[receive]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/domain/im/message.ts#L75-L86

# [#65](https://github.com/someblue/weibo-im/issues/65) 桌面聊天字号提案

桌面字号固定，换屏后可能难读，建议本机共用四档、先预览再应用，**请决定会话摘要要不要跟着调**（推荐联动，放大时窄栏里会少显示几个字）。

![提案图一，当前使用默认，选中特大，虚构消息、引文和输入样例即时变大](preview.png)

**图一 · 试字号。** 点左上角铃铛旁的[滑杆按钮][entry]，打开「[通知与消息偏好设置][settings]」，再点新增的首行「聊天字号 · 默认」。选「特大」，橙色勾代表待应用档，背景仍是默认。示例固定用虚构内容，按聊天组件的实际字号和行距排版，不读取会话或草稿。

![提案图二，应用特大后，陈雨的摘要单行省略，正文完整换行，林舟的引文显示两行，草稿仍在](detail.png)

**图二 · 应用后。** 点「应用」保存并回到原会话。看陈雨最后一条消息，左侧摘要提前省略，右侧能读完。林舟的引文换成两行，点它仍可定位原文。输入框里的「我再带几支彩笔吧。」也放大了，发送按钮和时间保持原大小。

**备选**是把列表摘要固定在 13 像素，其他项照常调整。这样切档后列表行高和每行字数稳定，但要先进入会话才能放大读最新消息。

## 哪些字变大

以下为根字号 16 时的 CSS 像素，默认列沿用现状。[桌面字体][font]用 Geist 和 Geist Mono 的拉丁字形，中文由系统回退。[字号用 rem 分级][scale]。系统字体决定字形，显示缩放影响实际大小。首版保留系统缩放，不另设「跟随系统字号」，不改根字号或缩放整窗。

| 位置 | 小 | 默认 | 大 | 特大 |
| --- | ---: | ---: | ---: | ---: |
| [私聊和群聊正文][body]、长消息、[待回复引文全文浮层][tooltip] | 13 | 14 | 16 | 18 |
| [气泡下引文][quote]、[待回复引文][reply]、[会话摘要][list]、[搜索片段][search] | 12 | 13 | 14 | 16 |
| [输入文字和占位提示][input] | 14 | 16 | 18 | 20 |

- 行高随字走。[行内表情][emoji]跟字，输入框表情从固定 20 改为 1.25 倍输入字号。摘要和待回复引文保留一行，气泡下引文和搜索片段最多两行。气泡时间 11、列表时间 12、昵称、标题、工具栏、媒体、Agent 面板和[分栏宽度][panels]不变。
- Tab 进入单选组，方向键试档，焦点清晰，读屏报出所选档。Tab 到「应用」按 Enter 生效。「恢复默认」只选回默认，仍需应用。「取消」、Esc、× 或点遮罩丢弃试选，回到设置原行，不撤销其他设置。应用后焦点回滑杆按钮。
- 沿用分栏偏好的本地存储方式，每个系统用户只存一个档位，切微博账号沿用，不同步、不改变发出的内容。缺失、非法或读失败用默认。写失败保留旧档和试选，提示「未能保存字号，请重试」，可重试或取消。
- 沿用[历史定位][anchor]，原先在底部就保持贴底。上翻时记消息 ID、可见首行的原文位置和纵向偏移，重排后让同一句留在原处。同时加载更早消息时只校正一次，原消息消失则就近定位，切会话丢弃旧定位。不重建编辑器，保留草稿选区。

## 实施后怎样验收

在 macOS 和 Windows 桌面客户端，分别测[最小 840×560 和初始 1080×720][window]，覆盖系统默认和放大显示，记录构建、缩放和未测项。

1. 仅用键盘走完四档，逐项对表。试选后取消再开仍为原档。应用后切号、完全退出重开仍为新档。恢复默认并重启回到基线。模拟存储不可写，确认能取消或重试。
2. 最小窗选特大，设置内容可滚，底部操作始终可达。私聊和群聊分别看跨屏中文、无空格长链接、表情和引用，正文不横向溢出、不盖时间。多行草稿在输入框内滚动，选区、引用、中文输入不丢、不误发，Tab 可到发送。
3. 在跨屏长文中段标记首行一句，加载更早消息或收到新消息时切档，该句距原位置不超过一行，无跳底。另在最新处切档，末条仍可见。

## 依据与未测项

- 2026-12-23 核对原单，无讨论评论。[前次双端只读实测][research]记录微博 Android 16.12.0「我 → 设置 → 通用设置 → 字号设置」有六档、跟随系统和微博内容预览。[官方 WebIM](https://api.weibo.com/chat/) 头像旁更多菜单仅见通知、声音和退出。未验证移动端换档对私信或重启的影响，也不能排除网页其他入口。
- [Apple 信息设置](https://support.apple.com/zh-hans/guide/messages/icht20001/26.0/mac/27)列有文字大小，[Slack 官方帮助](https://slack.com/help/articles/236067467-Adjust-your-zoom-level-in-Slack)介绍桌面缩放和快捷键。两者仅作文档参考。四档取自[既有建议][research]和[项目字号规范][adr]，系统文字偏好在两种桌面 WebView 中的实际影响待测。
- 本轮仅做离线设计验证，未登录或运行客户端。源稿用系统字体替代 Geist。用浏览器打开[无脚本源稿](design.html)，1080×720、2 倍像素密度，默认显示图一，地址末尾加 `#detail` 显示图二。可切换单选预览，保存、取消和聊天操作均为示意。

[entry]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/ConversationList.tsx#L317-L338
[settings]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/SettingsModal.tsx#L179-L203
[font]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/app/layout.tsx#L1-L30
[scale]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/app/globals.css#L75-L92
[body]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/MessageBubble.tsx#L173-L209
[quote]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/MessageBubble.tsx#L263-L280
[tooltip]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/ui/tooltip.tsx#L53
[reply]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/MessageComposer.tsx#L239-L247
[list]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/ConversationList.tsx#L216-L245
[search]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/MessageSearch.tsx#L276-L283
[input]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/ComposerEditor.tsx#L157-L180
[emoji]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/MessageInlineText.tsx#L17-L26
[panels]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/WorkspacePanels.tsx#L11-L35
[anchor]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/MessagePane.tsx#L438-L462
[window]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src-tauri/src/lib.rs#L157-L163
[research]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/product/research/interaction.md#L5-L17
[adr]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/adr/0004-message-kind-and-design-tokens.md

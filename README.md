# Weibo IM · 微博私信桌面客户端

把微博私信带到桌面。收发私信和群聊、用系统通知追新消息、搜索本地聊天记录。错过几百条消息时，可以让自己的 Agent 梳理大家聊了什么，再点引用回到原话。

| 平台 | 当前状态 |
| --- | --- |
| macOS · Apple 芯片（M 系列） | **[下载 Apple 芯片版 DMG](https://github.com/someblue/weibo-im/releases/download/v0.3.0-preview.2/Weibo-IM-macOS-arm64.dmg)** · macOS 14 及以上 |
| macOS · Intel 芯片 | **[下载 Intel 版 DMG](https://github.com/someblue/weibo-im/releases/download/v0.3.0-preview.2/Weibo-IM-macOS-x86_64.dmg)** · macOS 14 及以上，待真机验收 |
| Windows · x64、ARM64 | 可本地构建 EXE 安装包，见[开发说明](docs/desktop-development.md)。 |

当前预览版为 0.3.0-preview.2，使用本机签名，尚未通过 Apple 公证，macOS 可能会阻止首次打开。[版本说明与 SHA-256](https://github.com/someblue/weibo-im/releases/tag/v0.3.0-preview.2)

![微博私信桌面窗口，左侧是会话和未读筛选，右侧是河湾读书会讨论旧书店的虚构聊天](docs/images/weibo-im-macos.jpg)

## 平时怎么用

- **追消息。** 在独立窗口里切换私信和群聊，从未读分界接着看。有新消息时会收到系统通知，热闹的群可以单独静音。
- **找回聊天内容。** 搜索本地历史，定位到原消息。可以连续翻看会话图片、复制或保存原图，也可以在聊天窗口里直接播放视频。
- **顺手回复。** 输入框支持微博表情、拖入或粘贴图片和文件。经常写长消息可以切到 Ctrl+Enter（Windows）或 ⌘Enter（macOS）发送。下次打开时，窗口大小和会话栏宽度会恢复。

## 几百条群聊，先看大家在讨论什么

打开群聊，点「问 Agent」，问一句「今天群里讨论了哪几个话题？每个话题有哪些主要观点？小林对其中哪件事有不同看法？」回答里的消息引用可以点回聊天记录，继续读上下文。

> 演示录屏待补 · 从数百条虚构群聊中梳理核心议题、对比观点，并回看一位群成员的原话。

## Agent

打开右侧的「问 Agent」，可以围绕当前私信直接提问。输入区的「用自己的 Agent」会按本次任务生成可复制的中文指令。输入框默认带上当前聊天，输入 `$` 可以搜索并添加其他群聊，也可以移除已添加的聊天。应用内回答带消息引用时，点击引用可回到聊天中的原消息。

- **应用内对话**通过 ACP（Agent Client Protocol）连接你本机的 Agent。先按提供方的说明安装并登录。Weibo IM 会识别已安装的 OpenCode、Cursor 等 ACP 命令，也能识别 `claude-agent-acp` 和 `codex-acp`。未自动识别时，在「Agent 设置 → 添加自定义 ACP Agent」填写支持 ACP stdio 的可执行文件和参数。模型、推理强度及权限选项由所连接的 Agent 提供。
- **用自己的 Agent**提供一段中文指令，包含所选聊天的标识及随包只读 CLI 的用法。将它粘贴到能在同一台电脑 运行命令的 Agent，并保持 Weibo IM 打开。

日常收发、通知和搜索可以独立使用。

## 安装和登录（macOS 预览版）

1. 打开 DMG，将 Weibo IM 拖入「应用程序」，从那里启动。
2. 点击「登录微博」，在微博自己的登录窗口扫码或登录。
3. 在「通知与系统偏好设置」调整提醒，也可以点「检查更新」查看新版说明，再决定何时安装并重启。

聊天历史按微博账号保存在本机。Agent 可以通过本机接口读取聊天；使用在线模型时，发送给模型的内容取决于所选 Agent 及其设置。微博接口或登录状态发生变化时，桌面端可能需要重新登录或更新版本。

## 反馈与开发

遇到问题，可以在应用设置里点「反馈问题」，或[填写 GitHub 问题模板](https://github.com/someblue/weibo-im/issues/new?template=bug_report.yml)。请用虚构内容描述现象。

[更新日志](CHANGELOG.md) · [本地构建与验证](docs/desktop-development.md) · [Agent 协作入口](AGENTS.md) · [发布流程](docs/releasing.md) · [MIT 许可证](LICENSE)

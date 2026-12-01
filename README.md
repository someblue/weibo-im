# Weibo IM · 微博私信桌面客户端

在 Mac 上收发微博私信、追群聊、搜聊天记录。错过几百条消息时，可以让自己的 Agent 梳理大家聊了什么，再点引用回到原话。

**[下载 macOS 预览版 DMG](https://github.com/someblue/weibo-im/releases/download/v0.2.0-preview.1/Weibo-IM-macOS-arm64.dmg)** · Apple Silicon（M 系列）· macOS 14 或更新版本

当前预览包使用本机签名，尚未通过 Apple 公证，macOS 可能会阻止首次打开。[版本说明与 SHA-256](https://github.com/someblue/weibo-im/releases/tag/v0.2.0-preview.1)

![微博私信桌面窗口，左侧是会话和未读筛选，右侧是河湾读书会讨论旧书店的虚构聊天](docs/images/weibo-im-macos.jpg)

## 平时怎么用

- **追消息。** 在独立窗口里切换私信和群聊，从未读分界接着看。新消息通过 macOS 通知中心提醒，热闹的群可以单独静音。
- **找回聊天内容。** 搜索本地历史，定位到原消息。可以连续翻看会话图片、复制或保存原图，也可以在聊天窗口里直接播放视频。
- **顺手回复。** 输入框支持微博表情、拖入或粘贴图片和文件。经常写长消息可以切到 ⌘Enter 发送。下次打开时，窗口大小和会话栏宽度会恢复。

## 几百条群聊，先看大家在讨论什么

打开群聊，点「问 Agent」，问一句「今天群里讨论了哪几个话题？每个话题有哪些主要观点？小林对其中哪件事有不同看法？」回答里的消息引用可以点回聊天记录，继续读上下文。

> 演示录屏待补 · 从数百条虚构群聊中梳理核心议题、对比观点，并回看一位群成员的原话。

## Agent

打开右侧的「问 Agent」，可以围绕当前私信直接提问。输入区的「用自己的 Agent」会按本次任务生成可复制的中文指令。输入框默认带上当前聊天，输入 `$` 可以搜索并添加其他群聊，也可以移除已添加的聊天。应用内回答带消息引用时，点击引用可回到聊天中的原消息。

- **应用内对话**通过 ACP 连接 Agent。侧栏提供 Claude Code 和 Codex 预设，并发现已安装的 Cursor、OpenCode、Gemini CLI、Kimi Code、Qwen Code、TraeCode CLI、DeepSeek Harness、CodeBuddy Code 和 Qoder CLI 等 Agent。macOS 上也能发现标准应用目录中 DeepSeek Harness 桌面版自带的 CLI。首次发送时检查发现的 Agent 能否建立 ACP 会话。也可以在设置中浏览 ACP Registry 或填写自定义 ACP 启动命令。模型和推理强度以该 Agent 为所选模型提供的选项为准。Codex 默认优先使用本机新版，也可以在设置里指定路径。
- **用自己的 Agent**提供一段中文指令，包含所选聊天的标识及随包只读 CLI 的用法。将它粘贴到能在同一台 Mac 运行命令的 Agent，并保持 Weibo IM 打开。

ACP Registry 提供可发现的条目；在桌面设置确认后，已启用的条目以带版本的本机配置保存。目录可以独立更新，已有会话仍引用原来的 Agent ID。

## 安装和登录

1. 打开 DMG，将 Weibo IM 拖入「应用程序」，从那里启动。
2. 点击「登录微博」，在微博自己的登录窗口扫码或登录。
3. 在「通知与系统偏好设置」调整提醒，也可以点「检查更新」查看新版说明，再决定何时安装并重启。

聊天历史按微博账号保存在这台 Mac 上。Agent 可以通过本机接口读取聊天；使用在线模型时，发送给模型的内容取决于所选 Agent 及其设置。微博接口或登录状态发生变化时，桌面端可能需要重新登录或更新版本。

## 反馈与开发

遇到问题，可以在应用设置里点「反馈问题」，或[填写 GitHub 问题模板](https://github.com/someblue/weibo-im/issues/new?template=bug_report.yml)。请用虚构内容描述现象。

[本地构建与验证](docs/desktop-development.md) · [Agent 协作入口](AGENTS.md) · [发布流程](docs/releasing.md) · [MIT 许可证](LICENSE)

# 本地 Agent 的发现与诊断

在「问 Agent」中打开「Agent 设置」，安装或更新后点「重新检查」。手动配置的同名 Agent 优先。自动检查不会发送问题或微博消息。

## DeepSeek Harness

可以安装[官方桌面版](https://www.deepseek.com/en/harness/)或全局 npm 包 `@deepseek-ai/dsh`。官网目前提供 Windows x64 和 Mac Apple 芯片安装包。Windows ARM64 上验证的是 x64 兼容运行。

- Windows 会检查当前用户安装登记、`%LOCALAPPDATA%\Programs\DeepSeek Harness`、Program Files 和 PATH 中的官方入口。官方桌面版即使没有把 `dsh.cmd` 加入 PATH 也能发现。npm 版还会检查 `%APPDATA%\npm`。
- Mac 会检查系统和用户的「应用程序」目录、登录环境 PATH、`~/.local/bin` 和常用 Homebrew 目录。
- 同时安装时先检查 npm，再检查桌面版。程序会核对包名和入口，再通过 ACP 核对身份。不会直接执行未知的同名 `dsh`、批处理或任意包装脚本。第三方包装和新版目录结构可能无法自动识别。
- 列表没有这一项时，先确认安装完整、包名正确。显示「已找到」时，按后面的提示处理连接或登录问题。检查会尝试建立临时会话读取模型选项。能列出模型仍可能在提问时缺少 API 密钥，请在 DeepSeek Harness 中配置凭据。列表中的版本来自 ACP，可能和安装包版本不同。

## Windows 日志

桌面启动时继承进程环境，服务启动和重新检查时会读取注册表的系统与用户 PATH。保留进程中已有目录的优先级，追加系统、用户目录，忽略大小写去重。查看日志里的 `Windows PATH` 可确认来源，不记录目录内容。若读取失败，仍使用进程 PATH 和最近一次读取成功的目录。无需重启 Windows。

VS Code 自带的 `copilot-shim` 只能帮助找到或安装 GitHub Copilot CLI。仅有这个入口不会显示为已安装。请安装支持 ACP 的 CLI 后重新检查。相同启动配置的并发检查共用一次握手。普通检查缓存两分钟，手动检查会跳过最近 30 秒内失败的同一 Copilot 入口，替换可执行文件或 npm 入口后可立即重试。自动检查的 Copilot 标准错误仅保留在进程内的脱敏诊断尾部，手动配置及实际会话的错误仍正常记录。

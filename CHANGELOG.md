# 更新日志

## Unreleased

## 0.3.0（待发布）

### Feature · 新功能

- 群通知支持同步到微博账号。可按群选择全部消息、免打扰或自定义接收类型，也可以用手机扫码管理微博官方的特别提醒成员和关键词。
- macOS 支持为 Intel 和 Apple 芯片分别构建安装包，最低系统版本为 macOS 14。Intel 版仍待真机验收。

### Optimization · 优化

- 主窗口标题只显示「微博私信」。在设置底部可查看版本号、构建时间和提交信息，反馈问题时也会带上这些信息。
- 更新了 macOS 客户端图标。

### Bugfix · 修复

- 修复已有实例占用端口时，再次启动客户端可能意外退出的问题。

## 0.2.0-preview.2 - 2026-12-02

### Feature · 新功能

- 在群聊侧栏配置本机的 ACP Agent，可让它梳理讨论并引用原消息。桌面端支持收发微博私信与群聊、搜索本地历史和系统通知。

### Optimization · 优化

- 安装包仅提供 ACP 连接器，Agent 运行时由用户自行安装。Apple 芯片预览版的 DMG 约为 67 MiB。[下载与校验值](https://github.com/someblue/weibo-im/releases/tag/v0.2.0-preview.2)

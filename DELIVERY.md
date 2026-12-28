# 交付入口

源码通过 Git main 交付，不再使用覆盖源码 zip。旧源码包清单已移除，以免被误认为当前产物。

换机或接手从[研发管理手册](docs/delivery.md)开始。每项需求使用隔离工作区和独立分支，经独立验收、CI 和审查，通过关联 Issue 的 PR 合入 `main`。合入后回写 Issue，按集成候选重新审计和回归。完整流程见[协作与交付流程](docs/development-workflow.md)。

交付自检时，负责人按[构建产物清理](docs/development-workflow.md#构建产物清理)核对本项回收记录和保留项。

桌面发布平台和安装包以[版本与发布](docs/releasing.md)为准。用户在 App 内点「登录微博」完成登录，无需手工放置会话文件。

- 安装、登录与桌面构建：`README.md`。
- 当前桌面运行时：`docs/adr/0002-desktop-runtime.md`。
- 桌面验收合同：`docs/testing/desktop-acceptance.md`；执行结果：`docs/testing/desktop-report.md`。
- 历史 `docs/testing/acceptance-report.md` 只覆盖前一轮 Web 重构，不能当作桌面验收。
- S-45（消息种类模型、正文片段、消息搜索、设计令牌）：决策见 `docs/adr/0004-message-kind-and-design-tokens.md`，执行结果与未执行项见 `docs/testing/s45-report.md`。
- 每个 App 内 `Contents/Resources/runtime/manifest.json` 是该产物的构建身份；Cookie 不得进入 App/Git。

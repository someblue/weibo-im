# 项目协作规范

本文件是仓库内所有开发 agent 的共同入口；具体执行流程见 [协作与交付流程](docs/development-workflow.md)。

适配微博已有功能时，先实测官方移动端和官方网页，按同一场景下体验较好的一端确定桌面目标。两端均未实现的能力不作适配硬性要求。取舍及记录方式见[桌面功能的官方基准](docs/development-workflow.md#桌面功能的官方基准)。

## 分支与变更

- 始终在 `main` 分支开发，不新建 feature、agent 或其他开发分支，也不以分支/PR 合并作为日常交付流程。
- 开始修改前确认当前分支、工作区状态和最新基线。若工具自动生成了任务分支，先由主 agent 协调使用已有 `main` 工作树；不要在自动分支上继续开发，不强制切换、重置或覆盖他人变更。
- 多个 agent 在 `main` 协作时，按任务划定文件所有权；同一文件的写入及 Git 暂存、提交、同步由主 agent 串行协调。

## 主 agent 与执行 agent

- 项目由一个主 agent 担任项目经理，统一接收需求、与用户讨论方案、维护需求间依赖、拆解任务并协调开发、验证、变更与合入。
- 单个 agent 可以直接完成需求。需要分工时，主 agent 在需求或交接记录中写清范围、依赖、文件边界和验收条件，再分发给执行 agent。执行 agent 按任务实现、自检并回报结果，不自行扩大范围或提交、推送。
- 主 agent 跟踪依赖和阻塞；相互依赖的工作按顺序推进，不相交的文件可以并行。同文件冲突、公共接口调整和需求变化统一交由主 agent 决策并更新任务。

用户可感知的改动随提交记入 [CHANGELOG.md](CHANGELOG.md) 的 Unreleased；准备整批发布时按[版本与发布流程](docs/releasing.md)定版。

## 验收与独立提交

- 执行 agent 完成开发后，由主 agent 按验收条件检查实际结果，必须使用 computer use 操作实际交付界面，并记录操作、结果和证据。自动化测试、构建成功或代码审查不能替代这一步。
- 本项目产品交付为 macOS 桌面 App，产品验收须操作实际 App；浏览器验证仅适用于浏览器内容或文档，不能冒充桌面验收。文档变更也要打开实际修改后的文档检查内容、导航和可读性。
- 无法操作实际结果或缺少环境时，明确记录未验收项和阻塞，不宣称通过，也不提前提交。
- 创建临时副本或构建产物的人负责收尾，主 agent 在交付前按[构建产物清理](docs/development-workflow.md#构建产物清理)复核。安装缓存只留最近一份可用的回退 App，正在使用的构建目录和未交付的源码必须保留。
- 只有主 agent 完成验收后，才在 `main` 将该任务相关变更作为一个独立 commit 提交；不得混入其他需求、未验收修改或敏感数据。验收后发生修改，需要重新验证受影响部分。

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

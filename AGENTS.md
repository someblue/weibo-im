# 项目协作入口

- 换机、接手或派工先读[单次研发管理手册](docs/delivery.md)和[适用规则与工作区](docs/development-workflow.md#工作区隔离与交接)。
- 实施与复核见[协作与交付流程](docs/development-workflow.md)，含[官方基准](docs/development-workflow.md#桌面功能的官方基准)、[授权与分工](docs/development-workflow.md#按交付结果分工)、[桌面输入](docs/development-workflow.md#桌面验收的输入边界)和[回收](docs/development-workflow.md#构建产物清理)。
- 选用例、取证和复验见[产品回归入口](docs/testing/README.md)。定版与发布见[版本与发布](docs/releasing.md)。

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

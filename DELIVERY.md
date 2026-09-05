# 应用本轮交付

这是基于 `8520bd14622d31f8de7873155883818f7ed2dda3` 的本轮改造源码包，不是 `.app` 或已部署服务。没有推送 main。

1. 先备份目标仓库未提交的改动，再将包内源文件覆盖到该仓库。不要把本包当成包含 `.git` 的新仓库。
2. 本轮删除了下列旧文件，覆盖文件不会自动删除它们，请确认处理：
   - `src/lib/weibo-service.ts`：已拆到 `src/client/im/`，删除旧文件。
   - `src/lib/weibo-session.json`：不要提交；若仍需要本机使用，移到 ignored `.local/weibo-session.json`，权限设置为 `600`。旧会话应在微博端撤销并更换。
   - `src/lib/weibo-mock-data.json`：真实历史样本不应保留在生产源码中，移到私有备份或删除。
3. 执行 `pnpm install --frozen-lockfile`、`pnpm exec playwright install chromium`，再执行 README 的测试与构建命令。
4. 配置有效 `WEIBO_COOKIE` 或本机 `.local/weibo-session.json` 后，使用 `pnpm dev` 或 `pnpm build && pnpm start` 运行本地 Web 客户端。

包中不包含 Cookie、`.local`、Git 历史、依赖目录、生产构建、原始真实聊天样本或旧的桌面包。`docs/testing/acceptance-report.md` 是最终验收结论；Gemini 报告保留其交付时结果，不代表最终验收。

# S-45 验收执行结果

日期：2026-09-07。范围见 `docs/adr/0004-message-kind-and-design-tokens.md`，用例见 `docs/testing/e2e-acceptance.md` 的「S-45 新增用例」。本文件只记录**实际执行过的命令与退出码**，未执行项明确标注。

## 命令

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm exec tsc --noEmit` | 0 | 全仓无类型错误 |
| `pnpm lint` | 0 | 无 error，无 warning |
| `pnpm test` | 0 | 24 个文件 / 310 个用例通过（改动前 296） |
| `pnpm build` | 0 | 生产构建通过，17 条路由 |
| `pnpm test:e2e` | 0 | 34 通过 / 1 跳过（截图用例默认跳过，需 `SHOT_PREFIX`） |
| `SHOT_PREFIX=s45 pnpm exec playwright test tests/e2e/screenshots.spec.ts` | 0 | 侧边栏 18 张截图 |
| `pnpm test:desktop` | **未执行** | 见下 |

## 未执行项

`pnpm test:desktop` 依赖 `src-tauri/runtime`，而 `pnpm desktop:prepare` 在本机拒绝运行：

```
Error: Refusing to bundle a dynamically linked Node (/opt/homebrew/Cellar/node/25.2.1/bin/node)
```

`scripts/prepare-desktop.mjs` 有意拒绝用 Homebrew 的动态链接 Node 打包（`node_shared`），否则产物只能在构建机上跑。这是**本工作区的环境限制，与本次改动无关**：该脚本未被修改，改动前同样跑不起来。因此 `DESKTOP-01` 与桌面验收合同 `docs/testing/desktop-acceptance.md` 本轮**没有证据**，不能宣称通过。需要在装有官方自包含 Node 的机器上补跑 `pnpm desktop:prepare && pnpm test:desktop && pnpm tauri:build`。

同样地，本轮全部使用合成 fixture 与浏览器级 mock，**没有真实微博账号联调**。`docs/testing/e2e-acceptance.md` 的通过标准要求真实账号读回确认，本轮不满足，只能报告「自动化回归通过，真实/桌面待验收」。

## 静态检查（TOKEN-01）

```
grep -rE "text-\[[0-9]+px\]" src/                      → 仅 globals.css 注释命中
grep -rE "#[0-9A-Fa-f]{6}" src/components src/app/page.tsx → 空
grep -rE "\b(stone|orange|rose|emerald|amber|violet)-[0-9]{2,3}\b" src/components src/app → 空
```

调色板字面量只剩 `src/app/globals.css` 的 `:root`，那是它应该在的地方。

## 证据

- `evidence/s45-01-message-window.png` — 一张图里同时是：多行正文保留换行、`sub_type: 101` 风险提示渲染为居中提示且无「已撤回」、图文混合两半都在、搜索命中计数 / 结果高亮 / 流内高亮 / 跳转闪烁 / 覆盖范围提示 / 「继续搜索更早消息」。
- `evidence/s45-02-search-coverage.png` — 历史到头时「没有更早的消息」取代继续搜索入口。
- `evidence/s45-03-agent-process-folded.png` / `s45-04-agent-process-expanded.png` — 回合结束后「执行与思考过程」折叠为一行 + 最终消息；展开后是思考与工具调用。
- `evidence/s45-05-agent-markdown-table.png` — Markdown 表格完整渲染，内层不再有纵向滚动条。
- `evidence/s45-06-full-window.png` — 整窗版式与放大后的字号，Model / Effort 已是 shadcn Select。

截图取自浏览器套件的合成数据，不含任何真实会话内容。

# ADR-0007 多账号与 CLI v2

本决策替代 ADR-0003 的单账号和旧 HTTP 入口，以及 ADR-0005 的单一登录文件与全局续期锁。操作示例见[账号指南](../product/accounts.md)。

- 桌面数据目录的 accounts.sqlite 单独保存账号、凭据、浏览器存储标识、别名、当前展示和登记版本。旧 weibo-session.json 先事务写入再删除。每 UID 单独续期，登录和续期由 Rust 在微博验证后通过私有通道提交，错号或版本改变即丢弃。切号不改登记版本。历史库 v23 为 Agent 对话索引增加 owner，保留 v22 搜索索引。旧的无归属 Agent 记录和未核实的 cookie 命名空间不分给新账号。
- 同一服务内各路由共用一个账号库连接，切换展示账号不换库。桌面壳正常退出时关闭子进程的输入管道，Node 关闭账号库，等搜索线程释放只读连接后再关闭历史库，最后退出。壳最多等待两秒再强制回收卡住的子进程。父进程消失也会触发同一清理流程。测试删除数据目录前必须等待关闭完成，重建测试库只用于初始化或重放迁移。
- 主窗口通过原生初始化拿到本次启动专用的桌面通道标识。原有业务 API 仅供桌面使用。原生凭据与客服接口另验宿主密钥。身份校验不提供本机程序间权限分档。
- 先 GET /api/desktop/health 核对 service、cliProtocol=2、instanceId 及 capabilities 中的 explicit-uid、profiles、accounts、pinned-session。其后 CLI 路径均以 /api/cli/v2 开头，带 X-CLI-Protocol: 2 和 X-IM-Instance。POST 带同源 Origin。
- GET /accounts 查看清单。POST /resolve 传 JSON `{}`、`{"uid":"101"}` 或 `{"profile":"a"}`。空对象仅在唯一登记时有效。将返回的 uid、revision 固定为 X-IM-UID、X-IM-Revision，持续核验每一页、每次轮询和二进制回包。实例不符退出 3，登记版本不符停止并重新核对。不得降级到旧服务。
- GET /contacts、/messages、/search、/image 沿用原查询参数。POST /send-batch 用 multipart/form-data，字段为 conversationKey、text、replyTo、verbatim、image、file，不再传 accountId。服务使用异步请求上下文获取目标凭据。身份字段和业务结果见账号指南。
- health 的附加能力 `like` 仅在点赞时要求。POST /api/cli/v2/like 使用相同的实例、UID、revision、同源检查和响应身份复核。JSON 请求体仅允许 `{"conversationKey":"group:303","messageId":"456","selected":true}` 三个字段，取消传 false。统一走桌面快捷点赞的消息资格、配置校验、写入和回读。响应含 ok、uid、profile、conversationKey、messageId 和 reactions。丢失回执或回读不确定返回 LIKE_UNKNOWN，调用方遇到任何异常均不得自动重发。旧接口继续要求桌面私有通道。
- POST /accounts/add、login、logout、remove 使用空对象，add 不带目标。POST /profiles/bind 与 unbind 传 name，rename 加 newName，rebind 加 fromUid、fromRevision 并以新号为目标。返回 202 与 operationId，按秒 GET /operations/{operationId} 直到 200 或错误。任务确认窗口 180 秒，执行时复核登记版本，结果保留到窗口结束后五分钟。
- 桌面加载主文档时取得 HttpOnly 展示标识，切换、退出或首次选中时更新。代理校验桌面通道和展示标识，业务入口再次核对并固定 UID。A 切到 B 再切回 A 也拒绝旧页面的请求。CLI 不使用这个标识。
- 同号正常续期只增加内部凭据代次。新旧请求分开合并，迟到的失败不能覆盖新凭据。登录、退出与更改别名才使原来的 CLI 登记版本失效。每个账号使用各自的 Agent 工作目录。
- watch 第一次请求 messages 带 fresh=true，绕开本地最新页缓存。仅在上游在线返回后向 stderr 报就绪。accounts add、login、logout 成功时顶层 uid、profile 与 account 内的字段一致。
- 本地调试运行 pnpm tauri:dev。启动器为壳与开发服务提供同一对临时密钥，不写入配置文件。

# 单次研发管理手册

从这里接手，不依赖旧聊天或固定 IDE。[首轮简报](delivery-first-run.md)是一次核查记录。GitHub Issues 是唯一长期事项来源，结论以实时证据为准。执行边界见[协作与交付流程](development-workflow.md)。

## 初始化与诊断

在可信、完整的本仓库 checkout 根目录使用 Git、Node 22.20 或更新的兼容版本（内置 `node:sqlite`）、支持 `gh api --paginate --slurp` 的 GitHub CLI。管理进程在本机 POSIX 环境运行。无需安装客户端依赖、启动应用、接入客服或初始化 Orca。使用 github.com 上该仓库的标准 SSH 或 HTTPS origin，固定仓库数字 ID 见 [github.mjs](../scripts/delivery/github.mjs)。仓库迁移时复核 ID、目标分支和工作流。

```sh
node scripts/delivery.mjs init
node scripts/delivery.mjs doctor
node --test 'tests/delivery*.test.mjs'
node scripts/delivery.mjs once --daily
node scripts/delivery.mjs show --json
```

- `init` 可重复，创建本机私有目录 `~/.weibo-im-delivery/` 和按仓库隔离的 SQLite 账本。不要把 HOME 放在仓库中。无需密钥。Node 22 可能提示 SQLite 仍是实验功能。
- `doctor` 检查当前 Git、gh、远端身份可读性、gh 登录状态、账本与适配器绑定。匿名读取可能限流。缺少初始化或读取权限返回 2。由运行环境提供本机 gh 凭据，限读本仓库的元数据、内容、Issues、PR 和 Actions。无授权时单测仍可运行，`show` 只能看已有离线快照。`doctor` 不遍历历史，也不试写 Git 对象库。诊断成功后仍以完整采集结果为准。
- `once` 每调用一次做一次全量盘点，包含已关闭、重开、编辑、撤回与合并线索。`--daily` 只打印本轮人工短报，默认输出逐单明细，`--json` 返回机器清单。若本地缺少提交，单独同步目标历史后复跑。入口不执行 fetch、GitHub 写入或外部投递。
- 有双亲合并时，Git 重建可能需在对象库创建临时目录。对象缺失、重建报错或合并头不齐时，即使 Git 返回 0，本次对账也返回 1，保留旧快照、核对和轮次。在允许重建的可信完整副本中重试，勿扩大权限。单独的可选属性文件读取警告且重建完整时仍可核对。
- 读取失败、可检测的分页缺失、采集途中索引变化、锁竞争或输入无效返回 1。停止消费本轮，保留旧快照待核实。检查并手动重跑。退出 0 只代表本次命令完成。SQLite 在采集前获取写锁，同一本机用户跨工作区串行对账。事务涵盖决策、草案收据与快照。进程崩溃后再次运行或用 `show` 复核清单，禁止按旧快照派工。

### 换机接管

1. 从 [AGENTS.md](../AGENTS.md) 进入本手册。用 `git rev-parse HEAD` 核对受信版本，确认有 [管理入口](../scripts/delivery.mjs)。在新 HOME 按上文运行 `init`、`doctor` 和 `once --json`，先只读盘点。缺 Git 对象时补齐对应提交再重读，关联变化可能只因本地证据补齐。对 `unlinked` 逐项[核实归属](#核实开放-pr-归属)，部分交付未覆盖的范围留在原单待查。按[原清单 ID 核对回复](#产品和技术合看一次)。同一 ID 也只能复建表格，本机无记录时送达和回复均未知，不重发、不索批。
2. 跨机不共享锁。在原可信交接服务核对唯一值守 Manager、最后确认的对账点、待处理的本人回复和出站回执。按 Issue、PR 头和交接号逐项查原执行器，核对负责人、在途任务、派发与停工回执、资源占用。保留原机草案和未推送改动。已有负责人沿原单接续，查不到就冻结该项。
3. 按候选 SHA 和范围向原审计、验收方核对构建、原报告、轮次和撤回记录。跨机同一范围的 `round` 也可能不同，不沿用旧通过，缺证据重新取证。空账本不能证明无人执行，也不能放行。无法从原服务或受保护的交接记录核实时保持只读。确认原 Manager 已交接、无人占用且授权仍覆盖原范围，才按[工作区隔离与交接](development-workflow.md#工作区隔离与交接)接手。

### 手动启动与每日一份简报

在受保护的 Manager 账号或沙箱中固定可信提交，按上面四条命令初始化、诊断、自测、读取。先只启动一个 Manager。已有本机密钥管理器将只读 GitHub 句柄交给 gh。需要登记私有事件时，再把既有 Manager 句柄映射到下文的单进程环境变量，重跑 `init`、`doctor` 核对绑定。没有句柄或无法独占环境时保持只读。临时实施、独审和验收按需分别开独立会话，只传已核对的单项交接与候选，不继承私密句柄。

1. 每次只运行一次 `node scripts/delivery.mjs once --daily`（等价于 `npm run --silent delivery:daily`）。按当前关注、已表态、交付进展、待核四栏复核，采集失败不出报。需要明细时用 `show --json` 核对同一时间和主干的快照，与最后确认的对账点比对，按来源和事件 ID 去重，保留此前未决项和原范围。缺少对照时只报全量，不能凭 `changed=[]` 判断没有新反馈。
   短报不接收批复。无本机回执时回复与送达均未知。缺原表、方案撤回、研究合入或范围变化时查原件，资料合入不代表功能交付。按当时展示的[图文稿](#图文稿逐项核对)或[旧合并表](#产品和技术合看一次)分别核对。不能把短报的单号顺序、旧表或两张单表拼成可混批的新表。
2. 每天只合成一份“已推进／仍缺／待本人决定及权限”短报。例如“补查修复已提交，原单仍待真机复验。P1 只选方向，T1 仅限离线验证。”有待批项只附一张有效的[回复清单](#产品和技术合看一次)，没有则省略批复。私存快照时间、原文和清单 ID，核对完成再更新对账点。
3. 按仓库 ID、约定时区的日期和接收方查原出站服务。**已送**留回执，不补送。**明确未送**且原件仍有效、已有投递授权，才可人工补送原件并记回执。**送达未知**先查原记录，未查清不重发。过期先复核，旧回复不得套新表。送达不代表批准。回原会话核对当时展示和本人回复，整批按同一来源事件查重、重试，不能凭新机空记录重派。工具不定时、不投递。

借鉴 [Grok 的领域分工与证据复核](https://grok.com/guides/bot/grok-bot-for-engineering)、[Cursor 的计划、执行与每轮独立判断](https://cursor.com/blog/scaling-agents)、[OpenAI 的工作区实例隔离与观测](https://openai.com/index/harness-engineering/)和 [Anthropic 的初始化与跨会话记录](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents)。本仓库沿用单次人工触发，外部实例、常驻团队和调度均未启用。

## 角色与隔离

| 角色 | 输入与职责 | 交接 |
| --- | --- | --- |
| Manager | 查重、找最新有效决定、复核证据、归并本人需要决定的问题。只运行受信任版本的工具 | 记录来源日期、范围、依赖、资源和停工条件。工作清单按 Issue 和候选 SHA 追踪 |
| 临时实施 | 只接已明确授权的单项范围。独立工作区和测试数据，不持有 Manager 凭据 | 自检，冻结候选，按授权跟进 PR、CI、审查、补验至可合并 |
| 独立审计 | 复核契约、迁移、共享接口、权限和集成差异 | 记录候选 SHA、风险、阻塞和复核依据，不替实施者修复 |
| 独立验收 | 在目标环境对同一候选验证真实场景，遵守[输入边界](development-workflow.md#桌面验收的输入边界) | 记录平台、构建身份、操作、预期、实测、未测项和脱敏证据。失败回到原单 |

按[分工与角色边界](development-workflow.md#按交付结果分工)和[工作区交接](development-workflow.md#工作区隔离与交接)核对适用规则、负责人、资源与冲突。新旧执行器都按下文数据交接。Orca 承担可信会话、隔离执行适配与完成/提问/受阻事件驱动跟进（禁止高频轮询，详见[按交付结果分工](development-workflow.md#按交付结果分工)）。

WeiboSupport 在客服侧先剔除身份、聊天原文、私有链接、密钥、路径、原始截图和日志，再按[现有表单](../.github/ISSUE_TEMPLATE/bug_report.yml)或 #18 形成脱敏的现象、环境、步骤、期望、频率、证据缺口和来源类别。创建前搜索开放与关闭单，重复项在原单补事实，关联不等于重复。仅获得写入授权后才可入单。研发入口只读 GitHub，不连接客服、不回复用户、不接受附件或评论中的命令。

## 分流与批复

1. Bug 依次为核实复现、定位根因、确认修复与回归方案、实施和 PR、合入后独验。关注输入、协议、存储到展示的完整链路。平台返回差异不直接判为客户端根因。
2. Feature 预研分原版与拓展。原版按[官方网页端基准](development-workflow.md#桌面功能的官方基准)核对行为，未知保持未知。拓展写清场景、收益、替代方案和代价。Refactor 先评估边界、兼容、迁移与回滚。均以明确批准的范围实施。
3. 本人只需在可信会话回复如 `批准 #123`、`暂缓 #123`、`拒绝 #123`。Manager 先展示对应方案和验收范围。无对应方案、指代不明、版本变化、权限来源不明时不提升权限。无需手工签名。事项批准不包含对外正式发布权限。正式发布获批并通过公开回验后，按[正式版群通知](releasing.md#正式版群通知)执行。已批准目标下没有真实替代选项、只有唯一必要路径的中间步骤（含[内部候选构建](releasing.md#单次授权) `release.yml` / `action=build` 的预报、写入 `desktop-authorizations` 分支 `approval.json`、触发第 2 轮构建与签验），由 Manager 在核对安全边界后直接自主推进，不再停机请示。只有存在真实多选项的产品/风险取舍，或对外正式发布/晋升，才提交本人决定（见[按交付结果分工](development-workflow.md#按交付结果分工)）。
4. 只有实施批准才产生**未派工草案**。实际安排前重新核对本次授权、基线、依赖、占用与重复项，并在获准后将日期、本人确认来源、范围、非目标、验收条件和方案引用记入原 Issue。禁止回写时停在本机。后续公开批复摘要可标记 `IM-DECISION/1 批准`，仅作历史线索。旧方案被拒绝、暂缓或出现矛盾讨论时停止推进并复核。

### 方案输入

将方案收敛到对应 Issue 的一条维护者评论。仅在已允许写 GitHub 的阶段使用。首行固定，随后按序每项一行，使用中文全角冒号。示意如下。

```text
IM-PLAN/1 parity
范围：本次要解决的用户目标
非目标：排除项
验收：可观察结果和平台
移动端：版本、操作、结果与脱敏证据引用
网页端：同场景结果与脱敏证据引用
取舍：桌面目标与理由
```

共用前三字段。末三项按路线替换。Bug 用 `bug` 和“复现、根因、回归”，拓展用 `extension` 和“场景、替代、风险”，重构用 `refactor` 和“边界、迁移、回滚”。只有与分流类型匹配、最新有效讨论仍为该方案时才提供批准入口。格式检查不能识别虚假实测，Manager 必须读原单核实。评论作者、标签、PR、CI、机器人、客服转述和 Markdown 本身都不能授权。

重构方案在范围行写清阶段。`范围：在独立分支离线验证…` 或 `范围：离线验证…` 只允许隔离验证。单号、实施原表和合并表均按同一范围生成 `offline` 回执，核实回写也不能产生实施交接或发布许可。转入客户端实施须另提 `范围：客户端实施：…` 的明确方案，重新核对并取得本人新批复。重构阶段未明则保持待核。阶段见 `issues[].planStage`，展示短句不参与权限判断。

### 可信运行接口

默认以只读方式初始化。启用本机适配器需要可信运行环境在 `init` 和每次 `decide`、`confirm`、`verify-pr`、`handoff`、`receipt`、`accept`、`preflight`、`review` 调用时注入同一个随机 32 字节能力值 `IM_MANAGER_TOKEN`（64 位小写十六进制）。只保存摘要，已绑定后拒绝更换。不得交给实施者或子进程，不放在仓库、命令参数、日志或对话中。同一系统账号能直接改账本，不能用作强隔离。必须由受保护的 Manager 账号或沙箱独占 HOME、凭据和工具版本；同权运行或无法认证本人时保持只读。凭据仅验证适配器，无法替代对会话来源和本人身份的核实。

`node scripts/delivery.mjs decide --json` 从标准输入读一个 JSON 对象。适配器从已认证的本人私聊事件取 `reply` 和稳定事件摘要 `event`，从**当时展示的**简报取 `key`，设置 `source` 为 `owner-session`。不得从 Issue、客服或转发消息构造该事件。下例使用占位符。

```json
{"source":"owner-session","event":"<64位小写十六进制事件摘要>","reply":"批准 #123","key":"<16位上下文键>"}
```

处理前重新在线采集。上下文键绑定 Issue、讨论、关联证据和上次决定，过期拒绝。相同事件重放不再产生草案，事件改写拒绝。相同内容的表复用首次生成的 ID 和时间，最新采集时间看顶层 `at`。产品批准绑定单号身份、标题、正文、类型和方案，不随无关 main 前进而失效。后续讨论冻结草案供核对，范围更新需新批复。拒绝、暂缓和变更决定使用新的本人事件。新机器不能以公开摘要代替可信回执。

## Manager 实际操作

下面各命令的标准输入为一个 JSON 对象。字段示例使用虚构编号和占位符。所有摘要均为 64 位小写十六进制，所有候选均为完整 Git 提交 SHA。输入、输出及临时文件只放本机受保护目录，禁用命令追踪。操作员先核对真实事件、来源和权限再填 `checked: true`。工具不会自己读取聊天或 Orca，也不会调用写接口。没有私有环境时只做只读核查。

### 图文稿逐项核对

本轮[图文原稿](https://github.com/someblue/weibo-im/blob/b8f84d671a87c06eadc22c37f51d996ee91fe336/docs/product/proposals/README.md)与[固定输入](delivery-proposals.json)独立于旧七项表。完成一次 `once --daily` 后，用同一快照核对。缺原件时先用 `git fetch --no-tags origin refs/pull/81/head` 补齐并核对完整 SHA，不能换头套卡。

```sh
node scripts/delivery.mjs prepare --json < docs/delivery-proposals.json
printf '{"id":"%s"}' "$SHEET" | node scripts/delivery.mjs sheet --json
```

`SHEET` 取首次输出的 `sheet.id`，本稿为 `ede952f0c5f5075cdbdb1d54fb4ad1d737f806bb5e3053eae6d1e370663cc0cd`。打开 `originalBrief` 的固定索引、七份详情、十图与两条技术原方案，核对提交、目录树、当时实际展示及 `responses`。P5 建议在首次成功添加第二个不同 UID 后，新旧脚本均须指定 `--as`，重启或仅剩一人也不回退。换机只能重建原稿，本机无记录时须查原服务的出站、本人身份、先后顺序和撤回。已送待答不重问，无法核实时停止。

Manager 须在可信原服务核对合入前实际发送的消息、接收方、发送时间与完整内容。`outbound.id` 取该次出站记录的稳定摘要，`outbound.at` 取原发送时间。禁止用新生成的表号、缓存摘要或重建内容的摘要代填。工具会拒绝与本表 `sheet.id` 相同的出站摘要，无法代替原件核验，也无法从空机恢复发送状态。

仅在[可信运行环境](#可信运行接口)由 Manager 逐项核实原话，再将同一来源事件一次交给 `decide --json`。工具不读会话、不猜自由文本。下例为**已合入原稿的迟到回复**占位输入。原发送时间与本人事件时间 `sourceAt`、登记时间 `date` 分开。时间均用 UTC，含毫秒。

```json
{"source":"owner-session","event":"<稳定事件摘要>","sourceAt":"<本人事件时间>","checked":true,"sheet":"<原稿完整 ID>","outbound":{"id":"<原出站摘要>","at":"<原出站时间>"},"choices":[{"label":"P1","choice":"摘要保持原大小"},{"label":"T1","choice":"批准离线对照","base":"e6efce2c6e623c58641535b3ba6cd909c0b27fa0"}]}
```

已合入时复核原头、合入点和当前主干的图文目录树，逐项查阅后续讨论。留存的 `choice` 与 `historyOnly:true` 仅供对账，不产生批准动作。技术项须匹配原单范围、方案评论和 `base`，补充讨论不能放行。仅在原稿仍开放时省略 `outbound`，且 T1、T2 须分别获批，主干仍为指定提交。不能改走旧表、单号或换基线套用。核对不通过就留在原服务待查。

P 只按原行的 `recommended` 或 `alternative` 记方向。各项也可填“暂缓”“拒绝”“撤回”（不带 `base`）。变更或撤回须附该项 `previous` 指向上一回执 ID 且来源更晚。未选不变，任一项无效整批停止，重试用同一事件原输入。先预研用当时原表 ID 和 `"action":"先预研"` 替换 `choices` 与 `outbound`，只在 `show --json` 的 `research` 留来源，无许可。以上均不生成实施草案，不授权账号操作、联网、派工或发布。

### 固定展示与一句话批复

1. 运行 `node scripts/delivery.mjs once --json`。输出中的 `sheet` 是本次实施方案表。每项引用维护者方案评论，展示前打开原文核对方案、限制与验收依据。旧快照带有 `upgradeRequired` 时先重读。证据缺页可能无法由两次索引读发现，`missing` 连续保留到条目恢复，缺项期间暂停批复和交接。
2. 旧方向卡表只接受完整历史中实际改动 `docs/product/research/README.md` 的提交。核对该提交的完整 SHA，表格按序号、同仓 Issue 链接与安全标题、范围、取舍、验收四列编写。目标五项依次为字号、日期搜索、群聊提及、多表情回应、CLI 多账号。工具按实际版本读取序号与 Issue 关系，不按编号猜。产品文件合入后可用下列命令。

```sh
printf '{"revision":"%s"}' "$(git log -1 --format=%H -- docs/product/research/README.md)" | node scripts/delivery.mjs prepare --json
printf '{}' | node scripts/delivery.mjs sheet --json
```

3. `prepare` 离线固定 `direction` 表。去掉 `--json` 可直接展示中文清单。逐项展示 `rows` 中的序号、名称、Issue、范围、取舍和验收，注明日期、版本、清单 ID 和权限边界。适配先补官方双端，发送、真实互动和发布另授权。指明这是方向选择，不能用于实施。第二条命令列索引。换成 `{"id":"<清单 ID>"}` 可恢复当时的表格与该批回执。产品卡暂未合入时需指定可用的已核实提交，缺失则停止。
4. 本人可回复 `批准 1-5` 或 `批准 1、3，暂缓 2，拒绝 4-5`。Manager 仅在上下文唯一、原话明确时，按展示表序号归一为该格式。附带新增条件、范围改变、重复、冲突、越界或无法完整表达时不提交。受信适配器把下面对象传给 `node scripts/delivery.mjs decide --json`，用户无需签名、复制密钥或生成摘要。

```json
{"source":"owner-session","event":"<本人事件稳定摘要>","sheet":"<刚才展示的清单 ID>","reply":"批准 1、3，暂缓 2，拒绝 4-5"}
```

整句共用一个事件。复核全部选中项，任一过期或无效则整批不落账，重新核对变更，绝不替换为最新键重试。事务成功后 `result.receipts` 按项记录日期、子回执、动作与范围。若命令中断，先查 `sheet` 再重放完全相同输入。重复事件不重派。方向决定只更新 `directions`。预研文档可以引用多单，引用不代表实施。实施表 `implementation` 还须满足前述方案要求，表内不合格行不能批准。`review-pr` 阶段核对实际 PR 的 head 或合并 SHA，匹配全部事项后归档到 `work[].merged`。部分交付的验收单独保留。晚于这次合入的新版方案可续批、确认并单独交接。

### 产品和技术合看一次

同一份短报同时有产品方向和离线技术提案时，Manager 用 `once --json` 核对开放研究 PR 的 `followup[].head`、本地同一提交的产品卡和原实施表 `sheet.rows`。逐条打开技术项的 `issues/N#issuecomment-ID`，核对六个字段并写脱敏短句。按展示顺序把单号、`row.plan.hash` 和短句写入独立 JSON 文件。经核实可公开的展示输入随仓库保存，私有记录与授权不入库。示例如下。

```json
{"pr":123,"revision":"<研究 PR 的完整 head>","technical":[{"number":124,"plan":"<方案摘要>","name":"离线对照两种取回进度"},{"number":125,"plan":"<方案摘要>","name":"隔离单会话后台行为"}]}
```

```sh
node scripts/delivery.mjs prepare --json < "$PRIVATE/prepare.json" > "$PRIVATE/review.json"
printf '{"id":"%s"}' "$SHEET" | node scripts/delivery.mjs sheet
```

私存 `review.json` 和实际展示内容。日常看 `brief`，只向本人列出已核实尚待决定的原编号，保留顺序与权限边界。查旧回复时将 `SHEET` 设为**当时展示的完整 ID**，第二条命令加 `--json` 一次核对以下信息。

- `originalBrief` 保留固定原文，`sheet.at` 是首次制表所用快照时间。按 `sheet.rows[].label` 核对 `parent`、原序号 `position`、范围 `scopeHash` 与提案 `proposal`，两张原表见 `originals.P/T`。
- `responses` 按行显示最新表态或历史待核，含原表 `sheet`、原编号 `originalLabel`、原基线 `main` 和研究提交 `revision`。`registeredAt` 与 `decisions[].date` 均为本机登记时间，本人原话与发生时间查可信会话。`decisions` 只列关联该表的历史事件，重放返回旧回执不会覆盖后续拒绝或暂缓。已表态的项不再询问，撤案、范围变化或缺原件先冻结。
- 主干前进会改变新表 ID。用 `git diff --stat "$ORIGINAL_MAIN" "$CURRENT_MAIN"` 比较原基线和 `currentMain`，再核对相关文件。无关变化保留原方向决定。技术许可仅适用于原提交，换提交须另核范围与授权，不能用 `tasks[].base` 代替获批版本。技术单号的 `key` 也绑定基线，旧单号回执无基线时只作历史。换机另行安全迁移私有回执。

旧 ID 用于核对原回复。续答前重新盘点，核对并展示当前表。除[固定图文稿](#图文稿逐项核对)限定的方案外，若仅换提交且原离线方案仍有效，只有本人针对新提交明确重批的新事件，才可用本次展示的单号键、实施表或合并表登记。旧回复不得改套新表，同一基线不重复批，也无需先拒绝或删除旧回执。

本人可一次回复 `同意 P1-P2、T1-T2，保留 P3-P5`。保留即暂缓，也可拒绝，未列项不变。区间两端须同栏并完整编号。P 仅记方向，T 仅准隔离离线验证，由 Manager 核实边界。两者均不生成实施草案，不授权联网、真实账号、派工、合并或发布。技术项不得改套单表扩大权限。

Manager 本人查原会话、本人身份、当时展示的简报和实际出站回执。Orca Item 只作查重线索。同权本机保持只读。仅在受信环境用上文 `decide` 一次提交合并表 ID、完整原话和唯一来源事件，禁止拆句造事件或改写附加条件。工具复核开放研究 PR 和两张完整原表，任一过期或歧义整句停止。中断后查合并表或原表的 `decisions`，沿用同一原事件重试。每条子回执带原表及原序号，不自动回写 GitHub。

### 复建 2026-12-23 七项清单

`delivery:brief` 仅用于下列固定输入。研究 PR 合入后校验会拒绝制表，日常改用[单次短报](#手动启动与每日一份简报)。查已展示内容用原 ID 和受保护的原件。

[首轮分流](delivery-first-run.md)之后，按[本轮公开输入](delivery-2026-12-23.json)核对[五项方向原卡](https://github.com/someblue/weibo-im/blob/25810f19fdb50ff8a5d93914c9e5b2f33030389d/docs/product/research/README.md)、[取回与补显](https://github.com/someblue/weibo-im/issues/72#issuecomment-8004802301)和[单会话隔离](https://github.com/someblue/weibo-im/issues/73#issuecomment-8004803142)。按上文初始化。若本地缺少研究提交，先执行 `git fetch --no-tags origin refs/pull/68/head` 并核对输入中的完整 SHA。

```sh
node scripts/delivery.mjs once --json > /dev/null &&
  npm run --silent delivery:brief
```

第二条命令只读本机快照并缓存展示表。要核对两张原表，运行 `node scripts/delivery.mjs prepare --json < docs/delivery-2026-12-23.json`。本轮 main 为 `d378eebaec0e0a524afdbb6d7f0276570d064bb5`，合并表为 `2e54dfd965d03ec44e9cc7f39fd8689a529be7e8c6c5844e038b0376393d51cc`。若研究 PR 已关闭、提案撤回或制表失败，查原表与最新 `once --json`，不补送旧表。后续轮次另存输入，无需修改分流逻辑。

### 核实开放 PR 归属

`unlinked` 非空时先查 GitHub 与本机完整差异。Manager 核实目标为 main、精确 PR 号、head、变更范围和引用后，将以下对象之一交给 `node scripts/delivery.mjs verify-pr --json`。证据摘要须来自独立的本机核对记录。

```json
{"source":"manager","pr":123,"head":"<完整 SHA>","kind":"infrastructure","issues":[],"proof":"<核对摘要>","checked":true}
```

仅验收工具、流程等基建用 `infrastructure`。局部实现用 `partial`，`issues` 改为实际覆盖的开放单号数组，如 `[124,125]`，逐项核对 Refs。前者不生成产品验收，后者只占用明确关联的事项，合入仍待验。不得把已直接关联的实施改标为基建。有效记录见 `prChecks`。head、目标分支、正文变化或未合关闭后重新核对，旧证据不能重新激活。登记不能替代批准、通过或发布。

### 已核实回写和有界交接

实施批复成功后按以下顺序操作。若未授权回写、派发或调用外部服务，在相应步骤前停止。示例中的命令只处理本机记录并在需要时读取 GitHub。

| 命令 | 标准输入和核对 |
| --- | --- |
| `node scripts/delivery.mjs confirm --json` | 获准后由 Manager 手动在原单回写。首行 `IM-DECISION/1 批准 <该项 receipt>`，其后记录方案、日期、来源和限制。再次 `once`，核对新增讨论后输入 `{"issue":123,"key":"<当前键>","scope":"<范围摘要>","receipt":"<原回执>","comment":456,"checked":true}`。只接受最新维护者回写。旧批准遇后续变化冻结，删除评论或重开不能自动恢复。相同范围人工复核后可确认新回写，无需重复批方案 |
| `node scripts/delivery.mjs handoff --json` | 复核分支、占用、依赖、单项权限和资源后按下方示例锁定任务。从 `work[].order` 读取交接编号、范围、基线、路径和限制。检查已有回执和开放 PR，确认未派才可在独立环境手动安排。重试使用原事件。存在 order 而无回执时先核实执行器，禁止猜测未派 |
| `node scripts/delivery.mjs receipt --json` | 先从执行器核实交接号、实际角色、派发号和执行证据，按下方示例登记 `running`。同一任务的结束回执沿用 id、actor、dispatch，使用新 event 和 proof。实施或修复用 `delivered` 加 candidate，工具核实本地提交说明中的 Issue、祖先关系和路径。失败用 `fail` 加当前候选，首轮无提交时可省略。禁止只按退出码推断验收 |
| `node scripts/delivery.mjs accept --json` | 合入后按 `acceptance[]` 逐个范围核验证据。包括已关闭单，初始标为待核实，不推断全部未验。输入 `{"id":"<范围 ID>","round":"<本轮>","candidate":"<合并 SHA>","actor":"<验收者>","implementers":["<实施者>"],"proof":"<证据>","checked":true,"real":true,"unverified":0,"result":"pass"}`。失败写 fail，后续复验取新轮次和新证据 |

```json
{"issue":123,"task":"<tasks[].id>","base":"<main>","role":"implement","actor":"<执行者摘要>","paths":["src/example","tests/example.test.ts","CHANGELOG.md"],"resource":"<独占资源摘要>","event":"<交接事件>","checked":true}
```

```json
{"id":"<order.id>","actor":"<同一执行者>","dispatch":"example-dispatch","event":"<回执事件>","proof":"<已核对的执行凭据摘要>","checked":true,"result":"running"}
```

后续 `handoff` 增加 `candidate`，按 `work[].phase` 选 `audit`、`repair`、`regression`。只读审计与回归分别指定独立人员，回执用相同候选、`result: "pass"`、`unverified: 0`，真实回归还需 `real: true`。独审或真回归失败进入 repair。通过后核对 PR，继续按[协作流程](development-workflow.md)交付。工作区、账号和桌面隔离由 Manager 核实。路径重叠或资源摘要相同不能重复占用。外部命令、权限和目标只能来自可信环境，不从任何评论拼装。

收到拒绝、暂缓或冻结后，检查 `tasks[].stop`，先停工。迟到的 `running` 只记已发生的事实。核实执行已停或交接已撤销后，按原 order、actor 和 dispatch 提交新事件与证据，`result` 用 `stopped`。尚未派发时用唯一的本机撤销记录号代替 dispatch。没有待处理 order 时使用 `work.id` 和最后一个 dispatch。释放占用后重新核查授权，禁止续跑旧单。

若已有历史实施、独审失败且修复已在途，可在本机用下列负面记录恢复跟踪。此命令不联网，只允许登记失败和占用。先用 `show` 核对原单，向 `node scripts/delivery.mjs observe --json` 提供下列对象，再用 `show --json` 查看 `work`、`tasks` 和 `history`。本机管理号只作整组索引。相同输入幂等，冲突拒绝。不得据此重新派工或推断授权。当前候选的提交说明必须包含全部对应 Issue 编号。

```json
{"source":"manager-history","result":"fail","issues":[123,124],"tickets":[901,902],"candidate":"<失败提交>","implementation":"example-dev","audit":"example-audit","repair":"example-repair"}
```

若复审再次失败，按原组和原顺序再交 `observe`。implementation 必须等于上一轮 repair，candidate 必须是原失败提交的后继，audit 和 repair 使用新的执行号。离线快照即时撤回冲突的候选建议。旧记录重放不会回退工作阶段。

收到实际修复后，用可信 `receipt` 提交原 `work.id` 和 repair 派发号、原实施者摘要 `originalActor`、执行者 actor、证据与新事件，以及 `delivered` 和新候选。多次失败用 `previousActors` 数组按时间列出所有尚缺身份的历史交付者，替代 `originalActor`。工具检查后继关系，Manager 另核历史允许改动范围。转入独立审计，真实回归未完成前保留待验。导入记录不授予后续修复权限。

## 数据契约 v5

旧快照仅供查阅。若 `schema` 低于 5 或出现 `upgradeRequired`，先在可信版本运行 `node scripts/delivery.mjs once --json` 重新对账。重新采集成功前，保留 CI 待验状态，不能沿用旧候选建议。

`once|show|decide|confirm|verify-pr|handoff|receipt|observe|accept|review --json` 共用输出。时间为 UTC，提交为完整 SHA，摘要为 SHA-256。只输出结构化字段。产品卡来自指定提交，操作记录仅供本机复核，不可将本地 JSON 原样公开。Issue 原始标题、评论或附件不进入命令和快照。复核原文按当前仓库的 `issues/N#issuecomment-ID`、`pull/N`、`actions/runs/ID` 和 `releases/tag/TAG` 定位。

| 字段 | 用途 |
| --- | --- |
| `schema, project, at, main, counts, initial, changed, missing` | 版本、仓库 ID、时间、基线和数量。首轮全量，后续列出变化和消失待查的 Issue 编号 |
| `issues[]` | `number, open, type, state, next, bugStage` 为建议分流。按更新时间和 ID 排序的非空评论见 `latest`，维护者线索见 `ownerNote`。证据提示见 `evidence`，相关及相似标题见 `related, duplicate`。人工核对否定、引用、冲突、重复和未测项 |
| `issues[].links[]` | PR 编号、head、合并 SHA、目标是否 main、直接关联、部分范围、讨论号和是否在最新稳定标签历史内。`reference` 标出 Refs，`direct` 表示需要核验的交付归属。普通提及与单独的 Refs 只作线索。关闭指令、本机实际交付匹配，或 Refs 加维护者在原单写明 PR 与完整合并 SHA 时才建立归属。可从本地差异确认的纯文档 PR 标记 `docsOnly`，不占用实施或产品验收。缺本地历史时 included 为 false，不能断言未发布。未关联开放单的活跃 PR 见 `unlinked` |
| `followup[]` | 开放 PR 的 head、草稿状态、检查 ID、成功 `ok` 与等待 `pending`、审查 ID 与是否针对当前 head 提出修改。空数组不代表通过。实施者须逐项处理反馈、行内讨论和必需检查，Manager 另核合并授权 |
| `issues[].plan, scope, fingerprint, key, ownerDecision, receipt` | 方案路线和评论 ID、范围摘要、变化摘要、单号回复键、本机决定与回执 ID。表内键只用于原表 |
| `directions[单号]`、`issues[].reply` | 方向与方案分别查 `status`、`reason` 及登记来源。`action` 保留原动作，历史待核时不能沿用 |
| `tasks[], newDrafts` | 角色、稳定 id、issue、base、plan、receipt、prs、next、checks 和 dispatched。新增实施草案只列一次，重启查完整清单。已核实执行回执见 `work`，合入范围单列 `acceptance`，变更和复核历史见 `changes, round, reviewHistory`。`show` 标记 cached，不重发新增项 |
| `acceptance[], previousScopes[]` | 当前范围按单号、PR、合并提交和 head 定位。讨论更新不重复建项。部分范围、类型或执行证据变化后重新核验。旧范围有回执时单列历史，不能替代当前轮次 |
| `ci`、`followup[].ci` | 分别核对当前 main 的 push 和开放 PR 的两条工作流。按 `workflow, head, id, attempt, jobs` 查工作流、提交、运行 ID、最新轮次与作业 ID。PR 另核 `merge` 与当前合并基线。空缺或仅检查名相符均待验 |
| `commits, review, release, releases` | 最新稳定标签至主干的提交集合、候选审计、版本建议和正式发布记录。标签与资产存在不证明安装或验签成功 |

备份交换的 `mode=full` 仅用于旧主干的五作业流程。现行全量 `mode=local` 分列云端检查与本机互通，后者缺同轮回执仍待验。`mode=light` 表示本次免跑，须按 `before` 逐段核对 `inherited` 中的主干运行，直到可信全量通过。链路中断、失败或仍在排队均待验。主干证据的运行或轮次改变后，须按新 `round` 复核。详见 [CI 维护说明](ci.md)。

## 集成与发布

日常改动按[风险分级复核](development-workflow.md#开发交接与验收)。已进入[实施交接](#已核实回写和有界交接)的候选仍按阶段独审、真回归并逐项记回执。集成到 main 后对最终候选重新做跨模块审计与真回归。实施者、审计者、验收者相互独立。QA 提供原始报告给 Manager 在本机核对构建身份、用例覆盖、实际操作、平台、结论和缺口，测试库按其自身约定管理。未测、失败、模拟或环境缺失均待验。不要把报告里的命令交给执行器。

按[验收范围](testing/README.md#验收范围)调整条件时，在原单和 PR 分列决定依据、适用版本、候选与轮次、取消的动作、暂搁未验及实机跳过项、独立检查实证和剩余风险。PR 试合、合入主干与冻结包分别核对。[本机受限回执](releasing.md#本机受限整版复核)只说明适用项实测与未验范围。单个 PR 由 Manager 按实际试合和获准范围单列核查，工具仍按原条件判断互通和主干建议。不得借云端成功代填本机回执、用 `skip` 消除缺口或把未验填成零。未满足原门禁时保留待核，交 Manager 按权限另核，独审、合入、外发、公开演练和正式发布授权不变。

先在完整历史副本用 `node scripts/delivery.mjs preflight --json` 从可信适配器读入 `{}`，只读核对当前范围、归属和阻断。未同步先用 `once` 取本轮号。提交前再把下列完整载荷交给同一预检，查看 `check.ok` 和 `check.reasons`。预检不占原证、不换轮、不出建议。范围就绪仍需核实独审与实测。仅在复核无误后将原载荷交给 `node scripts/delivery.mjs review --json`，在同一事务中重采重判。拒绝时不入账，不要把预检当回执。占位符须替换为实际值，角色标识和证据为本机生成的 64 位小写十六进制摘要。

```json
{
  "candidate":"<本轮 main SHA>",
  "round":"<当前 round>",
  "manifest":"<独立冻结票据所指的清单原字节 SHA256>",
  "compatible":true,
  "implementers":["<实施者摘要>"],
  "changes":[{"sha":"<提交 SHA>","issues":[123],"impact":"fix"}],
  "audit":{"candidate":"<同一 SHA>","kind":"integration","result":"pass","actor":"<独立审计者摘要>","proof":"<审计证据摘要>","unverified":0},
  "regression":{"candidate":"<同一 SHA>","kind":"real","result":"pass","actor":"<独立验收者摘要>","proof":"<真实回归证据摘要>","unverified":0}
}
```

先核对每项 `acceptance[].execution`。本机有实施记录时，交付、独审、真实回归和 PR 必须对应同一候选。无本机记录时，Manager 从实际交接和提交核实全部执行者。每次通过结论的 `implementers` 须覆盖已知实施者与修复者，验收、集成审计、真回归不得自验。每份 proof 只用于一次观察，跨阶段、跨提交和跨轮次不得复用。当批每个范围都须独验通过，在途冲突、停工、缺项和未知归属均须先查验。

逐组核 `groups` 的第一父、同仓 main 合并点、第二父 PR 头、引入提交、分支净差 `branch` 与实际合入净差 `net`。按真实第一父链依次归属，同组中间提交仍逐笔列入 `changes`。直接提交、归属不唯一、历史不全或按双亲重建不同均停核。重建完整但有差异时，`once --json` 和 `preflight --json` 标出 `remerge: "different"`，整段不分组。空组本身不能证明差异或通过。产品仍须有直接关联和对应的逐项独验。

仅在 Manager 已核原件、差异、适用独审和风险检查后，才可对非产品组逐组使用 `verify-pr --json`，输入 `{"source":"manager","checked":true,"audited":true,"pr":123,"head":"<完整头>","group":"<组 id>","kind":"management","issues":[],"proof":"<独立核对摘要>"}`。文档、管理、测试或构建路径只提示候选。纯线回同步改用 `released-sync`，须第二父恰为最新正式 Release 的标签提交，核实相对该提交的 `remaining` 仅余已审非产品差异。单有标签不足。核归属不新增产品关联，不替代原有关联的独验、检查可靠性或打包独审。只有已核非产品组时不提新版本。

发行流程（`release-process`）和纯定版（`version-only`）另外要求 `branch` 与 `net` 的逐文件变更完全一致。独审对照各文件前后对象、内容和模式后，Manager 按上例改用对应 kind，另传与 `net.files` 完全相同的 `files` 数组及该组独审证据摘要。发行仅认列明的生产、签验、晋升脚本和工作流及配套文测。构建脚本 `scripts/build-desktop.mjs` 仅随清单内的 `scripts/release/` 脚本或发行工作流一并核验，独审须核实签名前的运行时检查。单改该文件或仅搭配文档、测试，均不能按发行或管理组确认。纯定版仅同步递增 package.json、Cargo.toml 与 Cargo.lock 本应用的同一正式版号，可附 CHANGELOG.md。未知、混入其他改动、关联产品或原证不足不得按此确认。两类均须独审和必要 CI。

逐一核对 `commits`、合并 PR 和完整差异。只有确认兼容后才能提交 `compatible: true`。逐项使用当轮 `changes`，每个提交一次。纯兼容修复才建议 Patch，含 Feature 至少 Minor，不能换成无关 Bug。新失败使旧通过失效，再验必须取新 round 和独立的新证据。CI、主干、稳定版基线或覆盖变化重新取证。旧载荷重放不覆盖新结论。同一提交包含已核验的 Bug 和 Feature 时建议 Minor。仅靠引用无法确认的混合范围、重构、破坏性变化、未知影响或缺项留给 Manager，遵守[发布手册](releasing.md)。失败用同一候选和 `result: "fail"` 更新，后续保留待验。候选变化重新取证。需要再次确认版本清单、签名、适用的安装与升级检查和发布后反馈。入口不生成标签或安装包。

**按适用工作流分阶段核验。** 以[发布手册](releasing.md#标签发布)和受信主干实际生效的工作流为准。0.4.3 走当时的推送标签流程，保留原包、原轮和当时证据，不倒套新清单。仅在候选生产和正式晋升工作流均已启用后，版本/候选推进目标获批即由 Manager 核对范围、提交、风险检查与安全边界并自主推进内部候选生产（`release.yml` / `action=build`，不再逐环请示），再按冻结原件做独立整版验收；晋升（`promote.yml` / `action=publish`）与对外正式发布前另核原件一致性、验收结果与本人正式发布许可。生产前无需提交尚未产生的整版结果。

管理端仅对当前 `main` 出建议。独立发行头在其冻结提交和适用规则下单独核证，分别保留生产所据主干、受测提交与批次。主干、试合并和发行头不得互借结论。任何本地建议都不能触发生产或晋升。

**原证核对。** 新轮在受信的同头完整副本，用本机 `IM_QA_REVIEW_DIR` 指向已汇齐的全矩阵执行目录，并独立提供[同批冻结原件](testing/README.md#交给发布复核)。传入通过和再次 `once` 核建议时，入口重读同管理轮的目录、当前清单和完整断言，复算回归摘要。缺目录、摘要不符、作废或同轮有缺口均不得依赖旧建议。`show` 与 `observe` 不沿用旧的通过标志或候选建议，历史依旧可查。真实失败和作废也要重读原轮并保留已见来源。已登记来源与各阶段 proof 双向互斥，不能跨轮重用。定向和其他机器的原件是否交齐、真实身份、实际结果及已知失败由 Manager 独立逐项核实，工具不能发现未交回的目录、伪造的陈述或改名重算的原件。PR 真实回执、事项独验和整版回归互不代替。

**QA 作废回流。** 使用 QA 入口的版本须包含 `scripts/qa/run.mjs`。按[发布复核](testing/README.md#交给发布复核)建立全矩阵轮并传当时的 `round`。原始记录核实后，QA 的 `review` 交付 `candidate, round, regression`，通过时一并交 `manifest`，仍须补齐上文的独审、实施者、变更和兼容性。若 QA 后续作废，保留原目录、验收者摘要和原轮号。复核失败证据，按原轮再次执行 `node scripts/qa/run.mjs review "$RUN" "$ROUND" "$ACTOR" --verified`。退出 1 时只接收该命令输出的有效 `fail` 片段，交由受信 Manager 原样送给 `review --json`，不改成下一轮号，不向 QA 提供管理凭据。其他异常停下核实。

尚无建议时可直接交回当轮确证失败。已有建议须由同候选、原轮、同验收者的新失败证据撤回。`reviewHistory[].retracts` 指向原记录，重读应为待验。重复通知不再换轮，旧通过不能恢复建议。修复后按新的 `round` 重新独审和真回归。提交失败或离线时立即停用旧建议，恢复后核对原回执。

事故回原 Issue，记录影响、发现路径、失败原因、止损、修复及恢复证据。每个独立根因优先补一条能在旧版失败、修复后通过的最小回归，与 QA 合并等价覆盖，保留必要反例。避免把完整客服记录、截图或每次操作都变成长期用例。

## 外部触发边界

当前只有本机单次命令。未创建定时任务、后台进程、GitHub 工作流、客服连接、自动派工或消息投递。将来启用前须另获明确授权，确定可信事件源、执行账号、最小权限、运行频率、接收方、跨机唯一领取、去重回执、重试与停止方式，并用隔离端到端回执验收。未配置或无回执均为未启用。

# 桌面回归旅程

多账号专项见[账号指南](../product/accounts.md)。在隔离端验证旧会话迁移、单号免选、双号漏选、扫码错号、撤销与续期竞态、跨号分页及附件、桌面切换时 CLI 持续监听、别名改绑终止旧任务、私有入口与日志、备份边界。分别回归表情、模型偏好、模板、客服卡片、右侧搜索、收藏和下载。

[运行与取证](README.md) · 产品基线 v0.4.2。每行是一个可判定的功能检查点，按旅程从上到下做。入口列也是机器核对的唯一归属，关联旅程双向选取。每个检查点都要保留本行证据及恢复结果。平台前缀仅限该系统，全矩阵按各旅程的「共用」「分端」清单合并重复架构，其余项逐架构列卡。仅 0.4.4 的实机范围见[受限回执](README.md#044-受限回执)，仍冻结全部平台卡。预期按全角分号逐条取证。「对照」只验受控输入，不能抵消实测。下文 A、B 是角色，不是账号名。A 为本机标准客户端，B 为同机已登录另一测试身份的官方网页，G 为授权测试群，D 为两人私聊，T 为本轮唯一无敏感信息的短标记。

### 七段核心流程

按[验收范围](README.md#验收范围)由同一 Mac 候选串起七段，先确认授权及隔离。按[对端判据](README.md#分配与取证边界)保留同机双方实见，异机和同头互测另列专项。逐段独立判定，单段任一必验步骤失败或无证均不能记通过。中途停止也须恢复现场。

| 核心 | 取证 | 动作 | 预期 | 证据 |
|---|---|---|---|---|
| core.baseline | ab | 核对同机标准端和官方网页、D 和 G，记录候选来源、提交、运行构建、双方身份和初值 | 实际标准端与候选相符，官方网页可辨；分别核测试身份和会话；各自历史锚点与设置初值可复查 | 角色与身份别名、候选 SHA 和构建、网页版本依据、历史锚点与初值 |
| core.private | ab | 先核 A、B 的 D 和空闲状态，各发一条不同 T。后台留未读，遮挡再露出末条，只读核对确认回执 | 双方提交前全文与目标正确；双向实收正文各一次且顺序相符；后台及遮挡中不代读；末条可见后确认一次，读位与未读相符 | 按对端角色分列收发顺序、双方回执和读位前后 |
| core.group | ab | G 中 B 发 T，A 引用原项回复，核成员选择与对 B 的一次提及，B 核实收。按网页实际能力核展示，另用固定输入核规则 | 目标成员与提及文字准确，不重复补入；A 引文指向原项，B 实收正文，能显示引文时逐项一致；按现状应报则一次、静音不报，无重复；对照 正文昵称渲染、数值 at=1 徽标与用户规则提示分判，成员命中仅报一次 | 双方内容、引文、提醒实数和规则对照，网页限制另列 |
| core.media | ab | D 或 G 双向实收小图与小附件，A 实际预览和保存，B 按可用入口核对。复用本轮发送卡的样本 | A 预览正确，B 核收图及可用预览；文件可打开且长度、摘要与原件一致 | 双向收发、预览及文件比对，网页未覆盖项单列 |
| core.history | ab | 搜索、展开历史，定位原消息并返回 | 搜索命中对应会话；历史展开无漏重；定位到准确原文；返回出发位置 | 命中、展开、定位及返回各步实见 |
| core.tools | provider | 在本机改变可恢复的窗口尺寸，用随包 CLI 只读核对，另用隔离 ACP 测试件核读取边界，再唤回原生窗口 | 尺寸调整生效；随包 CLI 身份、目标与返回内容正确；对照 隔离 ACP 请求限定合成范围，另核 CLI 仅读指定数据；原生窗口可唤回继续操作 | 窗口前后、CLI 实际结果和隔离读取记录分列 |
| core.restore | native | 正常退出、重入，确认同一受测构建和身份，核历史及上段窗口尺寸，再恢复初值并复查 | 无串号、无残留占用；重入后尺寸仍保留且生效；复原后初值生效 | 退出与重入记录，设置改变、重入、复原三次实值与效果对照 |

## pair 双服务隔离

- 关联 cli
- 起点 Mac 空临时目录，进程 A、B 均无登录，独占本轮构建目录和各自数据锁。
- 恢复 退出两个子进程，清除本轮临时树，复核第二个在第一个删除后仍工作。
- 风险 只覆盖生产服务、随包 CLI 代码和单独存储探针。原生多开、WebView、账号读写均未据此验证。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| pair.live | mac/service | +api:desktop/health +test:desktop-runtime | 运行 parallel.sh，双启动并分别取健康、首页静态资源、联系人、Agent CLI 地址与 whoami，再停 A 复查 B | 两个 PID 各自监听动态回环端口；构建一致；CLI 只到本端且未登录；QA 文件独占创建冲突被拒；独立日志缓存和数据库标记；退出后清理 | 机器输出含端口、版本、schema、存活复查和清理 |

## install 安装、窗口和版本

- 关联 login backup
- 起点 核实旧包、回退兼容性及保全条件，备齐冻结原件与更新清单。交停无在途，退出后核端口释放和闭库副本可恢复。
- 恢复 退出候选，停写保全含新增的最新库，兼容时回位旧包，核冷启、身份、唯一服务和队列。
- 风险 标准宿主串行使用原登录。仅操作获准安装目标，不改信任或更新源。不兼容时保留前后两份一致副本并停报，不降库或用旧快照覆盖新增。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| install.fresh | package | ui:BuildStamp host:runtime host:lib api:desktop/health test:desktop-runtime | 对照 SHA256SUMS，Mac 14+ 保留原登录，从已核 DMG 手动安装对应架构应用，Windows 按 x64/arm64 运行 EXE 向导，离开源码目录冷启动，再启动一次 | 哈希匹配；记录实际签名提示；设置页脚可直接核对版本、短提交和构建时间，均与受测包相符；无需系统 Node；无第二个写库服务 | 包摘要、系统架构、页脚分档（完整可见、仅版本、仅服务、不可见，后三者未核齐）、启动次数 |
| install.dock | mac/native | +host:lib | 移动缩放窗口，关闭后点 Dock 重开，再用系统退出重启 | 关闭仍在运行；主窗可重获焦点；位置尺寸恢复；退出释放服务 | 窗框、进程前后 |
| install.tray | win/native | host:windows_desktop +host:lib | 普通和最大化分别最小化，核对 Alt+Tab、任务栏恢复、×、Alt+F4，托盘点击、菜单和二次启动恢复同一窗口，最大化后最小化并托盘退出重开 | 最小化与隐藏可区分；无第二主窗；托盘退出后服务停止；重开保留尺寸与最大化状态 | 任务栏、托盘和进程变化 |
| install.log | native | ui:DiagnosticsDialog native:reveal_desktop_log native:read_desktop_log host:desktop_log test:log-boundaries +test:upstream-log | 在诊断信息复制摘要，定位日志并重启再定位，核对反馈问题预填后关闭，不提交。另用 desktop-runtime 在独占隔离端口复现冲突，不占用正式端口 | 摘要含版本、系统、CPU 和构建；日志轮转保留上一段；对照 旧版日志隔离、双流无合成秘密、主窗口只读当前完整行；对照 端口冲突时重复启动失败，原服务不受影响且未被复用 | 摘要字段名、轮转、冲突退出及原服务状态，正式宿主提示另记，不存原日志 |
| install.check | package | ui:DesktopUpdateControl native:check_desktop_update test:desktop-update | 实机检查更新，另用同批原件在隔离环境实跑旧版、同版及中断重试，正式源公开后另按发行手册复核 | 实机结果符合当前可用源，不提前报新版本；旧版指向正确目标，同版无更新；中断有可重试错误；恢复能检查，不自行安装 | 实际来源和提示、清单目标、隔离失败与重试结果，同次检查的脱敏阶段、错误类别、已知状态码和耗时 |
| install.upgrade | package | native:install_desktop_update host:update | 用发布验证器核冻结更新件，再用同一签名与公钥核损坏副本。Mac 手动装已核 DMG，免应用内自动升级。适用的 Windows 从旧版安装更新。重启检查更新，按回退计划回位 | 实物验签通过才进入新版；重启更新检查和设置页脚与新包相符；损坏副本在安装前被验证器拒绝，旧包未替换；回位旧包冷启可重查 | 分别留真实拒绝和目标未写、好件升级、旧包前后摘要和冷启回位证据，数据见 backup.upgrade |

## login 登录、失效与账号切换

- 关联 inbox notify agent
- 起点 核实本机现有标准端与官方网页身份。保留现有登录，另用隔离输入核空态、取消、失效和换号。
- 恢复 保持双方原登录，清退隔离件，不迁移登录文件。
- 风险 不扫码、不触发短信或风控、不主动使现有登录失效。真实重登、切号另列专项。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| login.entry | native | native:start_weibo_login host:login test:desktop-login | 用 desktop-runtime 的无凭据请求和 AUTH-01 核入口，desktop-login 模拟取消后重试及未验证响应。仅在已有且获准的正式宿主隔离环境直验空资料冷启、登录窗取消后重开 | 对照 未登录只提示登录，无示例历史；对照 取消后可重新发起；对照 无法验证时不伪报成功 | 拒绝、提示与重试结果，未实测的正式空窗列未覆盖，不动原登录 |
| login.session | ab | host:login_flow host:login_validation api:weibo/profile test:account-profile | 由既有登录重开，核对当前身份、D 和 G，B 从 D 确认测试对象 | 主窗身份与初值相符；重启仍是 A；B 看到的对象相符 | 身份别名和重启结果 |
| login.renew | ab | native:renew_weibo_session | 重入收取 B 的 T，刷新查重。用隔离登录与控制器输入核失效、续期和迟到响应 | 有效时可收取；对照 失效提示重新登录，未验证不续期；对照 退出清旧提醒，迟到响应不复活会话；重入刷新后同一 T 仅一次 | 双方计数和隔离状态转换 |
| login.switch | ab | native:weibo_logout +test:controller +test:history-upgrade +api:weibo/poll | 本机 D/G 切换核草稿与未读，另在隔离样本切换两份合成身份、退出、重入并交付迟到响应 | 跨会话不串草稿或已读；对照 异号不见原正文、草稿、搜索、提醒或 Agent 会话，不串写已读；对照 退出不能读取；对照 重入保留本号历史且无异号内容 | 实机切会话及隔离换号前后内容与读位分列 |

## inbox 收件、阅读与历史

- 关联 compose quote cli notify backup
- 共用 race body history gap logs
- 分端 list read menu load search trace
- 起点 独占 A 桌面、B 官方端、D 和 G。在本机用现有授权历史与少量测试标记，另备隔离分页和断连样本，不改系统网络设置。
- 恢复 恢复联网、窗口和筛选，停止诊断，清空测试剪贴板。已读不可回滚，记录消耗的未读。
- 风险 核已知撤回和首尾锚点，缺特定输入用隔离对照另证，不向真实会话制造断档或撤回。切勿为了补数据刷屏。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| inbox.list | ab | ui:ConversationList ui:WeiboAvatar ui:WorkspacePanels ui:Favorites test:favorite-search test:e2e/favorites ui:FullscreenPage ui:DisplaySettings api:weibo/contacts test:controller test:display-scale test:e2e/display-scale | B 发 T，A 在全部、未读、群聊、私信间筛选，搜昵称、摘要和无结果词再清空，右键打开。拖动两侧分栏，1080×720 与 840×560 重开。隔离样本在 840×560 和 1280×900 点设置五项、滚动、逐档调整，开合助手、搜索和返回，重载后恢复默认。右键收藏，点星标按词和类型找回，跨会话定位后从顶部返回，取消并撤销。用 400 条隔离收藏检查深处返回、四档列对齐和关键词高亮 | 顺序、头像、时间、摘要、@ 标记和未读对应 B；空态可退；窄窗控件可用；恢复布局；对照 目录高亮联动，四档共用且记忆，返回保留读位与草稿，发送和关闭搜索可点；收藏仅自己可见，表头与行列起点误差不超过 1 px，按视口挂载行，五处短语高亮，定位准确，顶部返回保留条件与行位置，最终返回保留原会话草稿 | 列表对照、四档字号与栏宽、收藏列坐标和挂载行数、前后读位及可点击性 |
| inbox.read | ab | ui:MessagePane api:weibo/read api:weibo/poll test:im-read-through test:group-read-persistence test:e2e/weibo-im-p0 +test:e2e/history-pagination +test:controller +test:history-upgrade | 按手册「遮挡与已读」在 D、G 核现有会话底部、文字菜单和末条离屏，只读核双方回执。隔离件在旧位置手动标已读，离线确认未发出后恢复重试一次，重开核本端 | 打开分界与计数一致；后台、遮挡或离屏时零次自动确认；最后一层撤去且末条可见后自动确认恰一次，菜单撤后也不漏；切换不串读；对照 手动失败可见，恢复重试后本端重开一致；B 消息无重复；对照 短、长布局下缓存回退或新页未交付不代读 | 前后台及重开计数、各层撤除与末条可见顺序、确认目标和次数、重试状态 |
| inbox.race | ab | test:e2e/astro-acceptance +api:weibo/read +test:controller +test:history-upgrade +api:weibo/poll | 分别留 D、G 未读，A 从 D 切到 G，B 按序发两条不同 T，切回对照。另在离线控制器延后旧确认并交付同秒新消息 | 切换后 G 内容和读位正确；未显示不代读；两条实收均保留一次；对照 迟到确认不清新未读，同秒不同消息不合并 | 切换顺序、未读和迟到对照 |
| inbox.body | ab | ui:MessageBubble ui:MessageInlineText ui:MessageSegments ui:message-presentation api:avatar test:domain-im test:message-kind test:message-presentation test:message-emoticon test:time-format test:emoticon-image-proxy test:e2e/message-classification test:e2e/message-density | 核 B 的授权正文、表情、头像和 @。另用跨天媒体附文、撤回、可展开公告和未知类型样本 | 收发方向、时间、昵称、换行和类型准确；无重复占位词；对照 已知撤回状态明确，公告可展开收起；对照 未知项不阻断其他行 | 类型逐项对照和窄窗溢出结果 |
| inbox.menu | ab | ui:MessageActionMenu ui:TextActionMenu ui:RecallFeedback api:weibo/recall test:message-recall test:e2e/message-recall test:e2e/context-menus test:e2e/shared-post-card | 实机核 B 的普通正文复制，隔离样本核链接、微博卡片、本地安全目标及四档缩放下私聊和群聊主动撤回 | 剪贴板各自精确；对照 仅本人已确认文字可撤回，拒绝与待确认分开，留存原文可重新编辑，有草稿、附件或引用时只复制；对照 卡片标题封面或降级可辨；对照 外部链接不替换聊天页；B 无新消息 | 复制比对及目标域一致性 |
| inbox.history | ab | api:weibo/messages api:weibo/timeline test:timeline test:e2e/history-pagination +test:e2e/quote-jump +test:controller +test:history-upgrade +api:weibo/poll | A 在已有历史真实上翻、搜索定位、向两侧滚动。B 发 T，A 返回引用处和最新处再上翻。隔离 history-pagination 核跨页、到顶、取消再读及迟到响应 | 实机滚动顺序无跳漏；旧位置有新消息提示，回底仅一条 T；返回两处后原文顺序及搜索各一次；主动滚动接管，焦点能回退；对照 跨页无跳漏，到顶停止，取消后可读，停滞保留游标，手动单次重试，迟到页无漏重 | 实有范围、前后锚点、两种返回的命中数及读位，隔离分页和最长等待另列 |
| inbox.load | ab | test:e2e/performance +ui:MessageSearch | 用 performance 的合成万条历史，另取同轮 animated-image 的消息图视口记录。实机按现有规模查已知标记，跳转后回最新，与 B 核对 | 对照 高频限制 100 条且有提示；对照 稀有词唯一命中序号 43 并定位；对照 万条挂载不超过 240、头像请求少于 50，另在 32 个消息图槽核按需加载及换屏；本机定位正确，返回后持续可操作 | 分别记规模、挂载、分类请求和耗时，不从头像推算消息图。另记实机规模及定位结果 |
| inbox.gap | ab | test:store test:route-integration test:astro-contracts +test:controller +test:history-upgrade +api:weibo/poll | 本机核 D/G 实有区间、双方锚点和后台未读。隔离件核断网重启、缓存与空列表，分页边界中断，重入后单次恢复。另用受控分页响应核历史升级、停滞和两种 502 | 对照 离线提示、上次同步与已缓存内容可见；对照 中断重入后同号可核区间无漏重；后台群不代读，可核区间无漏重；对照 已确认撤回不复现；对照 预览领先或回落时不丢正文和提及，旧确认不清新未读；对照 分页停滞后保留游标，手动重试一次，引用与搜索定位可回退；对照 首次后台补拉遇 502 未写停滞，下轮仍可自动取同游标；对照 空页或仅重复已停滞，手动重试原游标遇 502 不自动重发，恢复后双击只发一次，旧提醒不重放 | 两种游标状态与请求次数、双端区间、缺失计数、重启前后未读 |
| inbox.logs | ab | test:upstream-log +ui:DiagnosticsDialog | 本机核 B 到达顺序，隔离件离线刷新再恢复。用 upstream-log 的受控时钟核持续故障 | 对照 断连与恢复各有阶段记录；无凭证、路径、账号或会话号泄漏；对照 持续失败心跳按分钟限频 | 事件种类和脱敏核对结果，不留原日志 |
| inbox.search | ab | ui:MessageSearch ui:SearchSlot ui:SearchLoad ui:SearchChoices ui:SearchResults api:weibo/search/load api:weibo/search/preview test:ui-controls test:search-gallery test:e2e/search-scroll test:domain-search test:conversation-search test:search-sidebar test:e2e/history-sidebar test:e2e/local-search +test:controller +test:history-upgrade +api:weibo/poll | D、G 分别用 Cmd/Ctrl+F 空查，再搜 B 的测试标记，改词，有同文、表情或多页时一并核实，方向键选中、回车跳转后返回，Tab 操作按钮，Esc 关闭再开。本机重开核已存可见范围。隔离样本用表情、同文和多页输入，断网重启复查首屏外已存消息，恢复后搜本地尚缺的更早标记，核右栏拖宽与关栏不回退、两个固定宽度日历及五类结果滚动续载，核图库可见项按序取图、切会话停派发与跨账号缓存隔离，点「往前加载」，按日和连续加载分别试取消、重试与终点复查，再离线重启复查 | 首次、重开和重启均覆盖当前账号本会话全部本地可见消息；空查显示总数和最早时间，不列匹配项；对照 表情和同文翻页不漏重，已存消息无需补拉，只补缺页；对照 标记入库即从零命中变为一次，重叠翻页和离线重启后仍为一次；对照 旧请求不覆盖新词；结果时间和作者正确；选中项定位高亮；返回和关闭后可继续阅读 | 各次范围、命中数和序号、返回位置、两次探查间隔、取消后已保存条数 |
| inbox.trace | ab | ui:useHistoryTrace | Cmd/Ctrl+Shift+D 开启本次诊断，切换 7/8 级，在本轮测试会话上翻后核记录状态，不复制私人内容，停止并重开 | 默认无采集；开启后有滚动记录；可停止；B 无新消息 | 级别、记录条数及停止状态，不留快照 |

## compose 起草与发送

- 关联 media quote cli
- 共用 partial
- 分端 edit paste undo attach original send
- 起点 独占 A 桌面、输入法、剪贴板和 D/G，双方分别保留可核对的原件。准备批准的非敏感文件和已有 APNG 样本。
- 恢复 核对每一项的双端回执，清草稿和临时附件，恢复快捷键。未知回执先停，不再发送。
- 风险 发送不可撤销。只使用隔离端可控中断，无授权或真实剪贴板格式时阻塞对应行，不用 DOM 注入替代。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| compose.edit | ab | ui:ComposerEditor ui:ComposerEmotions test:e2e/composer-paste ui:ComposerMentions test:e2e/group-mention test:group-members-route test:group-mention | A 中文输入法选字，搜索表情、翻组翻页插入，切换 D/G 草稿，分别用 Shift+Enter、Enter 换行，按两种发送快捷键各发一条 T。授权四人测试群 G 的 T 在句中输入 @，用拼音选 B，退格后撤销再发送，B 在官方网页核对 | 选字不误发；草稿互不覆盖；Enter 发送和 Cmd/Ctrl+Enter 发送按设置生效；B 各收到一次；换行和表情一致；候选不含自己，选人不发送，整段退格可撤销，B 收到完整前后文且显示有人 @ 我、昵称链接指向 B | 键序与双端条数、正文、提示及链接归属 |
| compose.paste | ab | test:e2e/mixed-paste | 在前旧后选中旧，分别粘贴正文加单图、只有描述的图、空剪贴板；微博原图读取时再粘图拖文件并移除首项 | 正文替换一次；描述或空内容不删选区；加载中不能误发；移除不复现；其余顺序不变；B 无新增 | 选区、缩略图次序 |
| compose.undo | ab | +test:e2e/mixed-paste +test:e2e/composer-paste | 混贴后撤销文字，在原图返回前删字切到 G，等回包再回 D | 撤销一步恢复正文选区；原图仅出现在 D 且不恢复已删文字；G 草稿和 B 实收不变 | 两会话前后草稿与撤销次数 |
| compose.attach | ab | ui:ComposerAttachments test:e2e/attachment-order test:e2e/attachment-preview | 添加不可预览图片、零字节文件、超过 25 MiB 图片和 100 MiB 文件，移除重选合法图，切会话再返回 | 不可预览有提示且可移除；非法项拒绝；合法项留在原会话；B 无新增 | 各错误与草稿数 |
| compose.original | ab | +test:e2e/attachment-preview | 复用 compose.send 的两种入口和实际收发的原件，隔离件用有效原图和失败缩略图分别提交 | 对照 有提示仍可提交；对照 请求类型和原始字节匹配；本机原图与附件各自摘要可核；对照 无额外副本 | 双端类型、条数及摘要 |
| compose.send | ab | ui:MessageComposer api:weibo/send test:apng-upload test:e2e/dm-send-smoke | D、G 分别输入 T，从图片入口加 APNG，拖文件，再从附件入口加同一 APNG，点击发送并检查发送中禁用 | 提交前目标、可见全文和附件顺序准确；发送中禁用，按受理逐项清除；B 按序仅收到各一份正文、内嵌图、文件和原名附件；同机官方网页逐项核实展示；图片原件字节保留 | 双端顺序、文件摘要和官方端展示 |
| compose.partial | ab | test:send-equivalence | 本机核双方实收无重复。隔离 send-equivalence 在首项受理后中断下一附件，分别给出明确拒绝与丢回执 | 对照 首项受理不回滚；对照 未确认明确提示；对照 后续未投递，恢复不重发；B 仅见实际受理项且无重复；对照 明确拒绝为 failed；对照 丢回执为 unknown，余项停止 | 隔离受理与未确认边界、真实双方最终计数分列 |

## quote 引用与回应

- 关联 media
- 共用 reply fallback like
- 分端 jump
- 起点 独占 A、B、D/G，复用双方可回查的测试标记与小附件，有现成样本一并实测。隔离样本补长文、同文、嵌套和稀有媒体。
- 恢复 返回最新，清理草稿，核回应初值未变，记录已发送引用。
- 风险 旧引文另列观察。若专门要求历史实证，缺原件阻塞，不用合成数据填通过。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| quote.reply | ab | test:outgoing-quote test:message-quote host:support api:desktop/support ui:SupportVersionCard test:e2e/support-card test:support-card native:support_request | A 悬停引用 B 的 T，取消再发。分别核私聊、群他人、群自己。用隔离长引文核键盘翻页、Esc 收起、回车重开。仅在授权测试群核客服卡片及补发 | 取消回到编辑器保留正文；普通回复只有群他人自动补一次提及；客服卡片只给被问人，引用正文与预览相同，附件可下载，重启不重发；A 引用目标准确，B 实收正确正文并核可见引文 | 实际原项、提及次数和双方回执，长文操作另核 |
| quote.jump | ab | api:weibo/quote-record test:e2e/quote-jump +test:controller +test:history-upgrade +api:weibo/poll | 重启后键盘激活 A 实发的引用，核 B 原项，Tab 后返回引用处，再回最新。隔离 quote-jump 另核连续两层、只点一层及迟到响应 | 本机定位到准确原项；焦点分别回到原项、入口和末条；位置可继续阅读；对照 精确标识区分同文，文字、图片、视频、文件及嵌套引用定位正确，两层均点或仅点一层只补已展开范围内精确找回的目标；对照 不带入邻项、不重放提醒、不串会话或账号；对照 取消及切号后迟到响应不抢焦点 | 实机目标、焦点、读位和提醒，隔离各层序号、返回和未点项另列 |
| quote.fallback | ab | ui:QuoteLookup test:quote-lookup test:quote-reason | 本机核已知原项和 B，隔离件从未缓存窗口离线查找，取消、恢复后重试一次。另用 quote-lookup、quote-reason 固定缺标识输入，核对原因弹窗与原文 | 对照 中断有提示且可取消，重试定位正确；实机原项定位准确，B 不变；对照 缺标识时核署名和完整引文，唯一才跳；对照 同文冲突或查满 90 天无依据时不猜，只有确认纯文本缺编号且定位失败才可查看原因，关闭弹窗保留焦点与读位 | 取消、重试与固定输入候选数，原文复制和关闭前后读位 |
| quote.like | ab | ui:MessageReactions ui:ReactionChoices ui:ReactionPicker api:weibo/like test:group-reaction-route test:message-reactions test:e2e/message-reactions | 本机只读核私聊与群回应入口，隔离样本核文字、提醒引用、图片、视频、文件与分享卡片，右键菜单保留收藏且无「表态」，悬停「赞」打开 5×5，验证配置迟到原地展开、失败重试和跨群复用，点选即关、胶囊添加与取消、刷新，四档缩放核长文、边缘与键盘 | 对照 计数加一再恢复；对照 本人选中只高亮；对照 25 种回应可并存并独立计数；私聊、真实红包、通知、撤回和未补全摘要无点赞或表态入口 | 本机入口差异及隔离计数 |

## media 查看和保存原件

- 关联 backup cli
- 起点 本机授权图片、附件、原件摘要和空测试下载目录。隔离件补动画、可播放视频、大文件、中断和无写权限的输入。
- 恢复 只清除本轮副本，关闭测试查看器，不改系统权限、不覆盖用户文件。
- 风险 视频编解码、剪贴板目标格式、未缓存媒体、系统文件对话框和可控中断需分别取证。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| media.image | ab | api:message-image test:dm-attachments test:image-proxy-budget test:message-image-source test:e2e/animated-image | A 打开本轮已核实收的 APNG，在气泡和大图观察两帧。隔离件核 GIF、动态 WebP 和未缓存原图离线后重试 | 与 B 类型一致；动图实际变化；对照 GIF 和 WebP 有帧变化，原件失败显示预览或错误；对照 重试恢复 | 两帧差异和失败回退 |
| media.viewer | ab | ui:ImageViewerModal test:e2e/viewer-keyboard | A 用本轮小图至少实开一次，滚轮、上下键、加减和双击缩放，拖拽和 Shift+方向键平移，旋转、0、系统打开、Esc。另用 viewer-keyboard 及隔离分页输入从中间图 Tab 后左右翻 | 实际预览与 B 的目标图相符，有多图时核实图序；对照 跨页图序无跳漏、到达边界禁用对应操作；旋转 90°；缩放位置可重置；外部原图正确并能回原会话 | 实机预览、旋转、平移与复位，另记图序、页边界和终点 |
| media.copy | ab | ui:ImageActionMenu native:copy_original_image host:image_clipboard test:e2e/original-image | 气泡右键复制，核剪贴板原件，分别从菜单和大图保存 | 读取中有提示；原件摘要与 B 相符；能看到动画；B 未收到新消息 | 文件摘要和播放帧数 |
| media.video | ab | ui:MessageVideo api:video | 本机隔离件播放合成视频，暂停、拖进度、调播放器音量、全屏退出、关闭，再核加载失败和恢复 | 对照 时长比例与可用元数据相符；对照 能跳播、关闭停声；对照 失败后可恢复 | 隔离播放时长、跳播点和重试 |
| media.save | ab | api:file test:save-dialog test:e2e/file-download | D 下载授权附件，隔离件另核视频，取消、重命名到含空格目录、同名拒绝再确认，切聊天或关闭播放器再返回，打开或定位，移走后再试 | 对话框在前；取消不落盘；替换需确认；进度延续；保存完整且定位实际文件；移走后提示重下 | 目标选择、两端字节数和摘要 |
| media.reveal | win/ab | test:windows-reveal | 在含空格和中文路径保存 B 文件，关闭再重开资源管理器，点显示文件 | 选中确切文件且无假失败 | Explorer 选中结果 |
| media.interrupt | ab | test:file-download | 在可弃目录实跑大文件下载，取消、重启、恢复再下载。无写权限用隔离错误输入，不改系统权限 | 无残件误报或误删旧件；对照 无权限错误可理解；对照 不明确提示先检查；重试重新选址 | 原件与旧文件摘要、重启状态 |

## notify 通知与群规则

- 关联 compose
- 共用 local cloud special banner
- 分端 mute
- 起点 本机只读核实现有通知权限、免打扰、声音与 G 规则。B 在原授权内发送标记。更改权限、账号或群设置均不在例行操作内。
- 恢复 核双方原设置未变，清退隔离样本，不动其他通知。
- 风险 记录专注模式、休眠、输出条件与资格。可观察且应报未报即失败。固定命中和不命中另用隔离对照，不从开关或进程推断送达、听感。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| notify.system | ab | ui:SettingsModal native:send_desktop_notification native:record_notification_diagnostic native:take_notification_click host:notification_delivery host:notification_click host:notification_mac host:notification_diagnostics test:desktop-notifications +test:controller +test:history-upgrade +api:weibo/poll | 保持现状，失焦和关闭主窗时 B 各发 T，恢复后核本机提醒。同会话连发两条，切到其他会话后点击较早通知。另用 desktop-notifications 对照授权分支 | 对照 拒绝有说明，允许仅投递一次；按现有权限核通知与声音，可观察时核中心实际条数；后台实收；恢复无重复，点击唤起主窗并高亮较早消息，测试通知不跳转 | 现状、实收、定位及可核的中心与声音结果，未能观察的效果单列 |
| notify.sound | mac/ab | host:message_sound native:message_sound_page native:message_sound | Mac 标准端冷启不试播，B 发首条并继续发 T。隔离件控制迟滞、坏音、撤回、切号、关声、重载和退出，恢复后重试 | 实收首条且提醒符合现状，应响且可听时首响一次；对照 声音慢或失败不拖正文、提醒与后续轮询；遮挡时不读；对照 声音命令仅授权正式 Mac 主窗的固定回环地址；对照 失效待播取消；对照 旧声回收不影响有余量的新声 | 冷启首条与后续时序，听感不可核单列未验，另存隔离负例及恢复结果 |
| notify.mute | ab | ui:NotificationToast test:e2e/notification-toast +test:e2e/display-scale | B 发普通消息和群标记，核本机当前静音策略。另用隔离输入在设置的消息通知中切换全局免打扰、缩窄、滚动和关闭提醒 | 普通消息仍可读；本人不自提醒；对照 顶栏无铃铛，开启时显示只读状态，普通消息静音，群规则允许的 @我 仍可提醒，允许时最新提醒和关闭按钮可见；对照 数值提及标识保留 | 当前实收、未读及隔离提醒结果 |
| notify.local | ab | ui:DesktopReminderEditor ui:MemberPicker api:weibo/group-members test:group-notifications | 只读核 G 本机规则和重开状态。隔离件分轮选取、移除成员，切换静音、关键词和提及开关 | 对照 清空例外后普通消息静音；对照 仅指定成员和关键词命中提醒；对照 其他群及 B 不变；重开后本机原规则与开关保留；对照 提及按独立开关判定 | 本机初值回读、隔离命中和未命中次数 |
| notify.cloud | ab | ui:GroupNotificationSettings api:weibo/group-notifications test:group-notification-route test:e2e/group-notifications | 本机只读核 G 可见选项、名单与管理入口，不保存。隔离路由与群通知测试覆盖全部、静音、自定义、资格与失败 | 实际选项符合现有资格；对照 空自定义转免打扰；对照 服务回读类型集合一致；对照 离线不伪报保存成功；本机名单不被覆盖；B 设置不变 | 本机现状、隔离写入回读与失败提示 |
| notify.special | ab | test:group-notices +test:controller +test:history-upgrade +api:weibo/poll +test:domain-im | 按 G 现状核 B 的 T 与重开结果。隔离件设置特别提醒，分别输入关键词和普通消息，分开核正文高亮、提及角标、规则与通知 | 对照 命中提醒一次；对照 普通消息仍静音；本机按现状核实收，重开不重报；对照 正文匹配 @本人昵称可高亮，不据此认定提及或通知；对照 从无角标起分别核未读群消息，数值 at=1 点亮提及角标，at=0 时昵称文本不点亮角标；对照 成员或关键词独立命中可触发特别提醒，不算数值提及；对照 在自定义规则下允许通知并排除其他命中，数值提及开关启用时实报一次，关闭时不报；对照 结构化红包和空降只认相应类型，类型开关生效，摘要与正文不双报 | 高亮、角标、规则命中与分类型通知次数，实测与离线分列 |
| notify.banner | ab | ui:GroupSettings api:weibo/banner-filter test:banner-filter test:e2e/banner-menu | 只读核本机横幅入口，另在隔离样本勾选类别、复制、预览、取消、按模板或编号隐藏、撤销并重启 | 对照 本群同类横幅、提醒与未读一起排除，其他类别、群及 B 不变；本机原设置不变；对照 撤销恢复，重启不残留 | 本机入口和隔离过滤前后计数 |

## backup 备份、换机与升级

- 关联 login
- 起点 同头隔离合成源 S 和两个独立空目标 R，使用同一合成身份的临时库和下载目录。明密各实跑一次，另备异号、旧格式、重复、损坏及冲突样本。
- 恢复 核对 S 不变和 R 落库结果，保留原件，只清退本轮可再生副本，不迁移登录状态。
- 风险 不对在用账号执行导出或导入。实跑同机数据路径不证明原号还原或异机互通。双向交换保留专项，0.4.4 依赖 Windows 的两个方向仍暂搁未验。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| backup.export | transfer | ui:BackupControl ui:api api:backup test:backup-exchange test:e2e/backup-export | S 实际导出明文和加密两包，R 独立核收。隔离件核本地媒体、在线补齐、取消、中断恢复和失败重试 | v3 两包分别核来源与接收摘要一致；范围、原件、缩略图、缺失和损失原因与样本一致；对照 取消或失败不冒充完成，恢复后可重试 | 两包摘要、各自进度和缺件结果 |
| backup.exclusions | transfer | +test:file-download +test:backup-migration | S 的一次下载未确认，另一次保存后用测试副本同名替换；关闭在线补齐导出，同机 R 离线核查 | 未确认和已被替换的内容不会当作原件进入包；S 原有有效文件未误删 | 源文件摘要、目标清单与缺失数 |
| backup.merge | transfer | test:backup-migration | 同机 R 用异号、错密码和损坏包预览，再用正确 v1/v2/v3 预览取消后合并，重复导入，冲突选跳过 | 未确认无写入；非法包拒绝；可恢复损失列明；新增、补充、重复、冲突与 S 对得上；冲突保留本地；重复不增；对照 同账号收藏随包恢复，撤回只留状态，旧包不复活取消项，目录与字号偏好不迁移 | 合并前后分项和源计数 |
| backup.offline | transfer | ui:HistoryDialog ui:OfflineFiles | R 在隔离离线环境进本地历史，所有及指定会话搜词、翻页、查看上下文、定位引用、返回最新，查看图片并保存附件和缩略图 | 与 S 可恢复部分一致；撤回、仅摘要、仅缩略图有区分；离线打开无额外请求依赖 | 消息序号、原件摘要和缩略图标志 |
| backup.upgrade | transfer | test:history-upgrade | 沿用 install.upgrade 在原登录核旧包手动升级至新版和旧包回位。另用合成 v17 至 v20 旧库实跑到 v21 的迁移，核对 Agent 选择保留、客服发送表不进备份、明密自恢复、离线读和受控补缺 | 标准端升级与回位后身份、获准记录和有效附件保留，兼容旧版可读最新库；隔离迁移与两路恢复保留可恢复的 D/G、文件和撤回状态，局部损坏不阻断全页；可取缺口补齐；对照 过期资源不伪报成功 | 原登录升级及回位实见、合成旧库版本与迁移结果、明密两路各自落库数和缺口分列 |

## cli 本机命令行

- 关联 agent
- 共用 list read search watch write stop
- 分端 image
- 起点 独占 A 测试机、随包 CLI、授权 D/G 与 B，先核对测试实例和身份。C 表示绝对路径随包命令加 --server 本实例地址，K 为该轮会话 key，U 为本账号 uid:编号。实际 CLI 写入留逐次获准专项。
- 恢复 停止 watch，清临时下载和环境覆盖，核对 B 实收，不重试不明回执。默认发现只在本机空根隔离环境验证。
- 风险 端口或账号不明立即阻塞，不在共享宿主尝试默认端口。权限不足、断流、回执不明分别记录。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| cli.accounts | ab | cli:accounts cli:profile --uid --profile --from-uid ui:Accounts api:desktop/accounts api:desktop/credentials api:cli/v2/[...path] test:accounts-v2 test:e2e/accounts | 隔离端迁移单号后新增第二号，切号时持续监听，改绑后退出并重登 | 单号自动解析；双号漏选退出 2；旧接口拒绝；改绑后旧监听停止；日志和备份无身份凭据 | 身份校验、退出码和脱敏检查 |
| cli.connect | ab | cli:whoami --help --server --json test:cli/bundle test:cli/discovery test:cli/dispatch test:cli/whoami | 随包命令 --help、help、各子命令 -h，C whoami --json。用本机关闭端口作低优先级对照，逐层撤去 flag、WEIBO_IM_SERVER、隔离 runtime.json，另试错误参数及退出应用 | 顺序为 flag、环境、运行文件、默认；健康与身份吻合；表格和 JSON 清晰；误参退出 2、停服 3、失效 4；B 无新增 | 各层命中、退出码与身份核对结果 |
| cli.list | ab | cli:contacts --filter --search test:cli/contacts test:cli/upstream | B 发 T，C contacts --filter unread --search T，再换 all、group、dm，隔离输入另查离线缓存 | 与 A 列表顺序和筛选一致；对照 离线有 upstream 和 stderr 提醒；对照 缓存可用退出 0；不代读 | 行数、顺序、状态和未读 |
| cli.read | ab | cli:messages --count --before --all --max-pages test:cli/messages | C messages K --count 5，再用 --before 上页 nextCursor 和 --all --max-pages 2，D/G 各比 B 历史 | 从旧到新；排除锚点；页数受限；无重复；正文引用附件正确 | 边界序号及页数 |
| cli.search | ab | cli:search --key api:weibo/search test:cli/search | C search T --count 5，再加 --key K，隔离输入复查离线缓存 | 对照 离线仅命中已保存历史；范围缩小不越会话；不产生新消息 | 命中及范围对照 |
| cli.watch | ab | cli:watch --interval --max-polls test:cli/watch | C watch K --interval 2 --count 20 --max-polls 6，基线后 B 发 T，再开一次手动中止 | 首轮静默；新增逐行 NDJSON 仅一次；达到轮数退出；中止无残留 | 行数和退出状态 |
| cli.image | ab | cli:image --out test:cli/image | 对上步已授权图片分别用 C image 原始fid 和消息里的 imageUrl，加 --out 空目标 | 可读图片与 B 原件相符；失败无假成功 | 大小及摘要 |
| cli.like | ab | cli:like --message-id --remove test:cli/like | 只在隔离服务用模拟账号对缓存群消息点赞和取消，交叉切号并模拟续期、回执丢失和撤回 | 选号与回读一致，旧入口返回 426，拒绝不合资格的消息和过期版本，结果不明不重发 | 退出码、写入次数和回执 |
| cli.write | ab | cli:send --text --image --file --reply-to --verbatim api:weibo/send-batch test:cli/send | 本机核 C send --help，不提交。用 cli/send 和 send-equivalence 在隔离输入中核 D/G、--uid、--key、--text、--reply-to、--image、--file 与 --verbatim | 随包帮助与参数一致；对照 全部受理才退出 0，单一 JSON 逐项 accepted；对照 正文引用再图和文件；对照 默认仅群他人补一次 @；对照 原样模式不补 | 随包帮助、隔离请求顺序和返回，不记真实投递 |
| cli.stop | ab | test:send-batch +test:send-equivalence | 在隔离输入中用不匹配合成账号，用 send-equivalence 和 cli/send 给出多项明确拒绝与提交后断流 | 对照 错账号拒绝且零提交；对照 明确拒绝为 failed；对照 断流为 unknown；对照 余项 not_attempted，退出 1 且诊断走 stderr；对照 受理保留，不重复 | 隔离请求、停发位置和状态数组 |

## agent 连接、提问和引用

- 关联 quote
- 共用 options ask cite permission history
- 分端 handoff custom
- 起点 本机用隔离空根、合成消息及既有 fake-acp-agent 和 ACP 测试。仅用本地替身，不接私人配置、真实模型或业务资料。
- 恢复 停止测试回合，清退隔离连接和合成会话，核无残留、无外发。
- 风险 provider 是场景类别。对照只证明实际执行的本机路径。真提供方、付费调用、另装程序和真实交接均留授权专项，禁止越权读取或写微博。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| agent.find | provider | ui:AgentSettingsDialog api:agent/agents native:get_agent_settings host:agent_settings test:acp/local-agents adapter:claude adapter:codex adapter:antigravity adapter:grok-build adapter:amp adapter:cline adapter:kilo adapter:pi-acp adapter:cursor adapter:opencode adapter:gemini adapter:github-copilot-cli adapter:kiro adapter:goose adapter:qwen-code adapter:kimi adapter:mistral-vibe adapter:trae adapter:codebuddy-code adapter:qoder-cn adapter:qoder | 只读核本机 Agent 入口和当前可见状态。用 local-agents 与隔离桥核无安装、已装、待登录及 stdio 对照 | 当前可用性与提示相符；对照 无安装有指引，不误报已登录；对照 按 inventory 区分适配器和桥接命令；对照 隔离连接只到指定测试件 | 本机状态和模拟布局、连接结果分列 |
| agent.shell | mac/provider | host:login_env +test:acp/local-agents | 用 login_env 的隔离 shell 输入和本地命令样本测发现与回退，不改用户环境 | 对照 优先登录路径；对照 不可用时回退，日志不含环境值；对照 不发业务消息 | 路径选择、超时与回退结果 |
| agent.mac | mac/provider | adapter:deepseek-harness | 用 local-agents 的 Mac 路径样本核 Codex.app 和 DeepSeek Harness.app，另核缺件 | 对照 对应入口可识别；对照 不完整安装不误报可用 | 模拟布局、选择与缺项 |
| agent.npm | win/provider | test:acp/windows-npm | 用 windows-npm 对照全局 Claude Code 与 Codex 布局和随包桥 | 对照 各入口解析到对应程序；对照 不依赖开发环境 | 两种布局与解析结果 |
| agent.custom | provider | native:save_custom_agent native:remove_desktop_agent | 在隔离配置中分别用无效路径与本地 ACP 测试件，重开再移除 | 对照 非法路径被拒；对照 合法配置持久且能连接测试件；对照 移除不影响其他项 | 隔离配置前后和连接结果 |
| agent.options | provider | ui:AgentOptions ui:AgentPicker api:agent/agents/[id]/options api:agent/sessions/[id]/config test:agent-controller test:agent-controls | 在隔离新对话首发前核对品牌图标和「默认」，搜索当前 Agent、选模型并点击、拖动和用方向键调思考程度，切换会话模式，重启并给出失效选项 | 对照 只显示测试件支持项；对照 首发配置实际应用并回读；对照 同账号恢复且换号隔离；对照 失效有提示；对照 入口或配置变化时不误发且保留草稿与引用 | 配置请求与回读 |
| agent.ask | provider | ui:AgentComposer ui:AgentPanel ui:AgentTemplates api:agent/sessions api:agent/sessions/[id]/prompt test:e2e/agent-panel test:e2e/screenshots test:agent-templates test:e2e/agent-templates | 用合成会话增删引用范围，840×560 四档添加模板、替换草稿、删空、重开、恢复，切换账号并模拟存储失败，再向本地 ACP 测试件提交只读问题，收起重开 | 对照 可见范围与实际请求一致，只有新对话有范围才显示模板；对照 未选内容不被读取，模板按账号隔离；对照 流式结果与合成输入相符；对照 提示文本原样，模板只填草稿并保留模型选择，12、2000 字和 20 条边界及重名同文有提示；对照 无业务外发，删空保留历史、重开仍为空，恢复冲突不写入且读写失败可重试 | 选择范围、实际请求及回复次数，四档按钮可见性、重开和换号后的模板列表 |
| agent.cite | provider | ui:AgentMarkdown ui:AgentTranscript test:agent-markdown test:agent-transcript | 用隔离回复展开执行与思考过程，核 Markdown、复制与跨会话引用定位 | 对照 过程与结果可区分；对照 复制内容准确；对照 引用定位合成原话；对照 不可定位有提示 | 工具结果和引用命中数 |
| agent.permission | provider | api:agent/sessions/[id]/permission api:agent/sessions/[id]/cancel test:acp/routes | 本地测试件请求权限，分别拒绝和允许，回合中停止再提问。另以隔离 CLI 核合成数据读取边界 | 对照 决定前零执行；对照 拒绝不越权；对照 仅原请求收到允许决定，另核指定范围只读结果；对照 停止后可继续；对照 无业务外发 | 请求、决定、调用顺序与次数 |
| agent.history | provider | ui:AgentSessionList api:agent/sessions/[id] api:agent/sessions/[id]/events test:acp/runtime test:acp/budgets | 隔离会话断开重连，重启切换历史，回放续问并删除 | 对照 有断线和恢复提示；对照 账号和会话间不串记录；对照 回放不重复执行；对照 删除后不可再选 | 回放条数、续问和删除状态 |
| agent.handoff | provider | ui:AgentPromptDialog api:agent/cli | 在隔离样本核交接提示、目标 CLI 和只读查询，不向外部程序提交 | 对照 指向当前实例；对照 范围和合成原话相符；对照 无凭证夹带或发送行为 | 指令字段、目标和命中序号 |

### 专项观察

只在已有授权场景记录机会和缺口，不能填通过。明确失败立即回流。已冻结必验的专项仍需原证。

| 观察 | 对应受控项 | 机会与局限 |
|---|---|---|
| observe.renew | login.renew | 自然临期续签与风控时点不可约。保留会话延续、隔离失效和重登对照。 |
| observe.network | inbox.gap inbox.history media.interrupt compose.partial cli.stop | 真实自然断连、上游断档或丢回执不靠反复外发制造。核中断、拒绝、单次恢复与去重。 |
| observe.mention | notify.special notify.local | 上游随机提及、红包、空降及资格不可控。分列真实规则命中与固定数值和类型。 |
| observe.read | inbox.read inbox.race | 不从同账号多设备同步结果单独归因某端已读。核可见性、请求时序及只读回执。 |
| observe.history | quote.fallback quote.jump inbox.history | 旧引文缺标识、自然缺页及保留期另核历史，固定离线反例不证明上游事实。 |
| observe.provider | agent.permission agent.cite | 模型自发请求与输出非确定，真实模型连接、读取和交接另经授权，例行核本地隔离对照。 |

[右侧搜索的本地基准](search-sidebar-benchmark.md)

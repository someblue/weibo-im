# 桌面回归旅程

[运行与取证](README.md) · 产品基线 v0.4.2。每行是一个可判定的功能检查点，按旅程从上到下做。入口列也是机器核对的唯一归属，关联旅程双向选取。每个检查点都要保留本行证据及恢复结果。平台前缀仅限该系统，全矩阵按各旅程的「共用」「分端」清单合并重复架构，其余项逐架构实测。仅 0.4.4 的实机范围见[受限回执](README.md#044-受限回执)，仍冻结全部平台卡。预期按全角分号逐条取证。「对照」只验受控输入，不能抵消实测。普通文字中的 A 为被测端，B 为对照端，G 为授权测试群，D 为两人私聊，T 为本轮唯一无敏感信息的短标记。

### 七段核心流程

按[验收范围](README.md#验收范围)由同一 Mac 候选串起七段，先确认授权及隔离。按[对端判据](README.md#分配与取证边界)区分同头候选互测和官方对照，分别留证。逐段独立判定，单段任一必验步骤失败或无证均不能记通过。中途停止也须恢复现场。

| 核心 | 取证 | 动作 | 预期 | 证据 |
|---|---|---|---|---|
| core.baseline | ab | 确认对端角色、D 和 G，核候选来源、提交、运行构建和测试身份，记录历史与设置基线 | 同头互测时逐端核实候选，官方对照另列；分别核测试身份和会话；各自历史锚点与设置初值可复查 | 两侧身份别名、各候选 SHA 和构建、官方端版本（适用时）、历史锚点与初值 |
| core.private | ab | 先核 A、B 的 D 和空闲状态，各发一条不同 T。后台留未读，遮挡再露出末条，只读核对确认回执 | 双方提交前全文与目标正确；双向实收正文各一次且顺序相符；后台及遮挡中不代读；末条可见后确认一次，读位与未读相符 | 按对端角色分列收发顺序、双方回执和读位前后 |
| core.group | ab | 在 G 由 B 发唯一 T，A 选 B 提及并引用回复，分别核双端可见内容和受控成员规则通知。另跑 controller 与 group-notices 的数值提及和规则对照 | 目标成员与提及文字准确；双方引文与原项一致；成员规则命中一次，无重复；对照 正文昵称渲染、数值 at=1 的提及徽标、按用户规则提示分别核，文本 @ 不代替数值标志 | 双方提及与引文、实际次数及规则对照结果 |
| core.media | ab | 在授权范围收发图片与文件，预览图片并保存核对文件 | 双端图片预览与原件一致；文件可打开且摘要吻合 | 收取、预览和文件比对结果 |
| core.history | ab | 搜索、展开历史，定位原消息并返回 | 搜索命中对应会话；历史展开无漏重；定位到准确原文；返回出发位置 | 命中、展开、定位及返回各步实见 |
| core.tools | provider | 改一项可逆设置，用随包 CLI 和获准的 Agent 分别只读核对，再唤回原生窗口 | 可逆设置生效；随包 CLI 身份、目标与返回内容正确；Agent 仅读指定范围且结果可核；原生窗口可唤回继续操作 | 设置前后、两份工具回执和窗口实见分别留证 |
| core.restore | native | 正常退出、重入，确认同一受测构建和身份，核历史及上段改动值，再恢复初值并复查 | 无串号、无残留占用；重入后改动值仍保留且生效；复原后初值生效 | 退出与重入记录，设置改变、重入、复原三次实值与效果对照 |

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
- 起点 独占可还原 VM 和原生桌面，干净系统及上一版各一份，目标架构安装包、校验清单、批准的更新通道和空闲本机端口。
- 恢复 退出应用，核对服务已停，卸载临时安装并还原快照，保留升级前测试资料。
- 风险 无可用新版本或坏签名测试包则对应项阻塞。禁止在日常设备安装覆盖、改变信任策略或发出反馈。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| install.fresh | package | ui:BuildStamp host:runtime host:lib api:desktop/health test:desktop-runtime | 对照 SHA256SUMS，Mac 14+ 按 arm64/x86_64 拖入 DMG 内应用，Windows 按 x64/arm64 运行 EXE 向导，离开源码目录冷启动，再启动一次 | 哈希匹配；记录实际签名提示；设置页脚可直接核对版本、短提交和构建时间，均与受测包相符；无需系统 Node；无第二个写库服务 | 包摘要、系统架构、页脚分档（完整可见、仅版本、仅服务、不可见，后三者未核齐）、启动次数 |
| install.dock | mac/native | +host:lib | 移动缩放窗口，关闭后点 Dock 重开，再用系统退出重启 | 关闭仍在运行；主窗可重获焦点；位置尺寸恢复；退出释放服务 | 窗框、进程前后 |
| install.tray | win/native | host:windows_desktop +host:lib | 普通和最大化分别最小化，核对 Alt+Tab、任务栏恢复、×、Alt+F4，托盘点击、菜单和二次启动恢复同一窗口，最大化后最小化并托盘退出重开 | 最小化与隐藏可区分；无第二主窗；托盘退出后服务停止；重开保留尺寸与最大化状态 | 任务栏、托盘和进程变化 |
| install.log | native | ui:DiagnosticsDialog native:reveal_desktop_log host:desktop_log +test:upstream-log | 在诊断信息复制摘要，定位日志并重启再定位，核对反馈问题预填后关闭，不提交。空 VM 用受控空监听占端口再启动 | 摘要含版本、系统、CPU 和构建；日志轮转保留上次；冲突可诊断且不加载占位服务 | 摘要字段名、轮转结果和启动提示，不存原日志 |
| install.check | package | ui:DesktopUpdateControl native:check_desktop_update | 用获准通道对照最新版和旧版，仅隔离机关闭网络再恢复，等错误提示后重查 | 最新版提示已最新；旧版端列出正确目标；断网有可重试错误；恢复后能检查，不自行安装 | 三种提示和目标版本 |
| install.upgrade | package | native:install_desktop_update host:update | Mac 先验更新包签名，手动安装已核 DMG 并重启，不要求应用内自动升级。Windows 从旧版点安装并重启。核版本、更新检查与数据延续。另一空 VM 使用维护者提供的校验失败包，核安全回退 | 更新签名验证通过才进入新版；重启按 install.fresh 同档核对设置页脚与新包；坏签名包被拒，旧版未替换；冷启后能重新检查。数据延续见 backup.upgrade | 更新前后版本及失败后冷启 |

## login 登录、失效与账号切换

- 关联 inbox notify agent
- 起点 独占 A 原生桌面及授权测试身份 A、B。B 在独立设备留作核对，切号阶段由账号持有人另行交互登录。
- 恢复 退出测试身份并清理隔离用户，确认 B 原有设备状态，恢复网络。不迁移登录文件。
- 风险 扫码、短信及风控由持有人完成。只在可恢复的专用会话验证失效。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| login.entry | native | native:start_weibo_login host:login test:desktop-login | 无凭证冷启，点登录微博再取消，重新打开并断网恢复 | 无示例历史；官方窗口可取消重开；无法验证时不伪报成功 | 主窗和登录窗状态序列 |
| login.session | ab | host:login_flow host:login_validation api:weibo/profile test:account-profile | 持有人完成登录，核对本人头像昵称、D 和 G，重启，B 从 D 确认测试身份 | 验证成功后回到主窗；重启仍是 A；B 看到的对象相符 | 身份别名和重启结果 |
| login.renew | ab | native:renew_weibo_session | 在可回退测试会话重入收取 B 的 T，再由持有人明确使隔离会话失效，核提示并重新登录，刷新一次 | 有效时可收取；失效提示重新登录；旧提醒消失；恢复后同一 T 仅一次 | 失效前后提示、重登及双端 T 计数 |
| login.switch | ab | native:weibo_logout +test:controller +test:history-upgrade +api:weibo/poll | 留有提醒、草稿、搜索及 Agent 历史时从设置切到 B，失焦再恢复，退出，再登录 A | B 不见 A 正文、草稿、搜索、提醒或 Agent 会话；B 操作不串写 A 已读；退出不能读取；重登 A 历史保留且无 B 内容 | 双账号页面及未读对比 |

## inbox 收件、阅读与历史

- 关联 compose quote cli notify backup
- 共用 race body history gap logs
- 分端 list read menu load search trace
- 起点 独占 A 桌面、B 官方端、D 和 G。已有跨天多页历史、公告、同文不同消息、分享卡片和未读，只切断隔离测试端的网络。
- 恢复 恢复联网、窗口和筛选，停止诊断，清空测试剪贴板。已读不可回滚，记录消耗的未读。
- 风险 预备授权的撤回对照和首尾锚点。切勿为了补数据刷屏。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| inbox.list | ab | ui:ConversationList ui:WeiboAvatar ui:WorkspacePanels api:weibo/contacts test:controller | B 发 T，A 在全部、未读、群聊、私信间筛选，搜昵称、摘要和无结果词再清空，右键打开。拖动两侧分栏，1080×720 与 840×560 重开 | 顺序、头像、时间、摘要、@ 标记和未读对应 B；空态可退；窄窗控件可用；恢复布局 | 列表对照及两种宽度 |
| inbox.read | ab | ui:MessagePane api:weibo/read api:weibo/poll test:im-read-through test:e2e/weibo-im-p0 +test:e2e/history-pagination +test:controller +test:history-upgrade | 按手册「遮挡与已读」复核 D、G，短会话与长会话底部、文字菜单及末条离屏。只读核双方回执。在旧位置手动标已读，隔离离线确认未发出后恢复重试一次，重开核本端 | 打开分界与计数一致；后台、遮挡或离屏时零次自动确认；最后一层撤去且末条可见后自动确认恰一次，菜单撤后也不漏；切换不串读；手动失败可见，恢复重试后本端重开一致；B 消息无重复；对照 缓存回退或新页未交付不代读 | 前后台及重开计数、各层撤除与末条可见顺序、确认目标和次数、重试状态 |
| inbox.race | ab | test:e2e/astro-acceptance +api:weibo/read +test:controller +test:history-upgrade +api:weibo/poll | 分别留 D、G 未读，A 从 D 切到 G，B 按序发两条不同 T，切回对照。另在离线控制器延后旧确认并交付同秒新消息 | 切换后 G 内容和读位正确；未显示不代读；两条实收均保留一次；对照 迟到确认不清新未读，同秒不同消息不合并 | 切换顺序、未读和迟到对照 |
| inbox.body | ab | ui:MessageBubble ui:MessageInlineText ui:MessageSegments ui:message-presentation api:avatar test:domain-im test:message-kind test:message-presentation test:message-emoticon test:time-format test:emoticon-image-proxy test:e2e/message-classification test:e2e/message-density | 对照 B 的跨天长文本、表情、头像、@、媒体附文、撤回和群公告，另用 message-kind 测未知类型，展开收起公告 | 收发方向、时间、昵称、换行和类型准确；无重复占位词；撤回状态明确；对照 未知项不阻断其他行 | 类型逐项对照和窄窗溢出结果 |
| inbox.menu | ab | ui:MessageActionMenu ui:TextActionMenu test:e2e/context-menus test:e2e/shared-post-card | 对 B 的链接、微博卡片、普通正文右键，复制选区、全文、地址，打开已批准的安全链接 | 剪贴板各自精确；卡片标题封面或降级可辨；外部链接不替换聊天页；B 无新消息 | 复制比对及目标域一致性 |
| inbox.history | ab | api:weibo/messages api:weibo/timeline test:timeline test:e2e/history-pagination +test:e2e/quote-jump +test:controller +test:history-upgrade +api:weibo/poll | 从最新上翻跨页，搜索定位后向两侧翻，取消加载后再读。B 发 T，分别返回引用处和最新处再上翻，核普通列表与搜索。离线复核分页停滞和迟到响应 | 跨页无跳漏，到顶有边界；旧位置有新消息提示，回底仅一条 T；返回两处后原文顺序及搜索各一次；主动滚动接管，焦点能回退；对照 停滞保留游标，手动单次重试，迟到页无漏重 | 前后锚点序号、重复数、最长等待和两种返回的命中数 |
| inbox.load | ab | test:e2e/performance +ui:MessageSearch | 在已有万条历史的授权会话搜高频及稀有词，跳转首个旧命中再回最新 | 高频结果限制可见；稀有项与 B 序号相符；图片不随全部历史同时加载；持续可操作 | 已加载数量、检索耗时与资源变化，另记自动预算 |
| inbox.gap | ab | test:store test:route-integration test:astro-contracts +test:controller +test:history-upgrade +api:weibo/poll | 预备 B 可核的多页 D/G 区间，A 隔离断网重启，核缓存与空列表。恢复加载时在可控分页边界中断，重入后单次恢复，核对前后台和锚点。另用受控分页响应核历史升级、停滞和两种 502 | 离线提示、上次同步与已缓存内容可见；中断重入后同号可核区间无漏重；后台群不代读；已确认撤回不复现；对照 预览领先或回落时不丢正文和提及，旧确认不清新未读；对照 分页停滞后保留游标，手动重试一次，引用与搜索定位可回退；对照 首次后台补拉遇 502 未写停滞，下轮仍可自动取同游标；对照 空页或仅重复已停滞，手动重试原游标遇 502 不自动重发，恢复后双击只发一次，旧提醒不重放 | 两种游标状态与请求次数、双端区间、缺失计数、重启前后未读 |
| inbox.logs | ab | test:upstream-log +ui:DiagnosticsDialog | 隔离端离线刷新再联机，比对 B 到达顺序。用 upstream-log 的受控时钟核持续故障 | 断连与恢复各有阶段记录；无凭证、路径、账号或会话号泄漏；对照 持续失败心跳按分钟限频 | 事件种类和脱敏核对结果，不留原日志 |
| inbox.search | ab | ui:MessageSearch test:domain-search test:conversation-search test:e2e/local-search +test:controller +test:history-upgrade +api:weibo/poll | D、G 分别用 Cmd/Ctrl+F 空查，再搜 B 的表情与同文，改词、翻页，方向键选中、回车跳转后返回，Tab 操作按钮，Esc 关闭再开。完全退出后断网重启，复查首屏外已存消息。联网后搜本地尚缺的更早标记，点「继续搜索更早消息」，再断网重启复查 | 首次、重开和重启均覆盖当前账号本会话全部本地可见消息；空查显示总数和最早时间，不列匹配项；已存消息无需补拉，只补缺页；标记入库即从零命中变为一次，重叠翻页和离线重启后仍为一次；旧请求不覆盖新词；结果时间和作者正确；选中项定位高亮；返回和关闭后可继续阅读 | 各次范围、命中数和序号、返回位置 |
| inbox.trace | ab | ui:useHistoryTrace | Cmd/Ctrl+Shift+D 开启本次诊断，切换 7/8 级，上翻后生成复制快照，停止并重开 | 默认无采集；开启后有滚动记录；可停止；B 无新消息 | 级别、记录条数及停止状态，勿提交快照 |

## compose 起草与发送

- 关联 media quote cli
- 共用 partial
- 分端 edit paste undo attach original send
- 起点 独占 A 桌面、输入法、剪贴板和 D/G，B 可核对原件。准备批准的非敏感文件和已有 APNG 样本。
- 恢复 核对每一项的双端回执，清草稿和临时附件，恢复快捷键。未知回执先停，不再发送。
- 风险 发送不可撤销。只使用隔离端可控中断，无授权或真实剪贴板格式时阻塞对应行，不用 DOM 注入替代。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| compose.edit | ab | ui:ComposerEditor ui:ComposerEmotions test:e2e/composer-paste | A 中文输入法选字，搜索表情、翻组翻页插入，切换 D/G 草稿，分别用 Shift+Enter、Enter 换行，按两种发送快捷键各发一条 T | 选字不误发；草稿互不覆盖；Enter 发送和 Cmd/Ctrl+Enter 发送按设置生效；B 各收到一次；换行和表情一致 | 键序与双端条数 |
| compose.paste | ab | test:e2e/mixed-paste | 在前旧后选中旧，分别粘贴正文加单图、只有描述的图、空剪贴板；微博原图读取时再粘图拖文件并移除首项 | 正文替换一次；描述或空内容不删选区；加载中不能误发；移除不复现；其余顺序不变；B 无新增 | 选区、缩略图次序 |
| compose.undo | ab | +test:e2e/mixed-paste +test:e2e/composer-paste | 混贴后撤销文字，在原图返回前删字切到 G，等回包再回 D | 撤销一步恢复正文选区；原图仅出现在 D 且不恢复已删文字；G 草稿和 B 实收不变 | 两会话前后草稿与撤销次数 |
| compose.attach | ab | ui:ComposerAttachments test:e2e/attachment-order test:e2e/attachment-preview | 添加不可预览图片、零字节文件、超过 25 MiB 图片和 100 MiB 文件，移除重选合法图，切会话再返回 | 不可预览有提示且可移除；非法项拒绝；合法项留在原会话；B 无新增 | 各错误与草稿数 |
| compose.original | ab | +test:e2e/attachment-preview | 在 A 用已授权、原件有效但缩略图读取失败的图片，从图片和附件入口分别发送 | 有提示仍可发送；B 所见类型匹配；保存原件摘要与 A 一致；无额外副本 | 双端类型、条数及摘要 |
| compose.send | ab | ui:MessageComposer api:weibo/send test:apng-upload test:e2e/dm-send-smoke | D、G 分别输入 T，从图片入口加 APNG，拖文件，再从附件入口加同一 APNG，点击发送并检查发送中禁用 | 提交前目标、可见全文和附件顺序准确；发送中禁用，按受理逐项清除；B 按序仅收到各一份正文、内嵌图、文件和原名附件；官方网页与移动端分别核实展示；图片原件字节保留 | 双端顺序、文件摘要和官方端展示 |
| compose.partial | ab | test:send-equivalence | 仅在获准隔离会话中断下一附件传输，先确认首项已受理，恢复后只读核对。另以 send-equivalence 分别给出拒绝与丢回执 | 首项受理不回滚；未确认明确提示；后续未投递，恢复不重发；B 仅见受理项且无重复；对照 明确拒绝为 failed；对照 丢回执为 unknown，余项停止 | 受理与未确认边界、双方最终计数 |

## quote 引用与回应

- 关联 media
- 共用 reply fallback like
- 分端 jump
- 起点 独占 A、B、D/G，已有双方同文、嵌套回复、长文本和媒体，备齐可回查目标和引用关系。
- 恢复 返回最新，清理草稿，恢复点赞初值，记录已发送引用。
- 风险 旧引文另列观察。若专门要求历史实证，缺原件阻塞，不用合成数据填通过。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| quote.reply | ab | test:outgoing-quote test:message-quote | 悬停引用 B 长消息，键盘翻页、Esc 收起、回车重开、取消，重新引用发送，分别对比私聊、群他人、群自己 | 取消回到编辑器保留正文；只有群他人自动补一次提及；B 收到引用及正确正文 | 引文和提及次数 |
| quote.jump | ab | api:weibo/quote-record test:e2e/quote-jump +test:controller +test:history-upgrade +api:weibo/poll | 重启后键盘点文字、图片、视频、文件及嵌套引文，核对 B 原项，Tab 后返回引用处，再回最新。实测单条、连续两层及只点一层，另用离线 quote-jump 核迟到响应 | 精确标识可分辨同文；焦点分别回到原项、入口和末条；位置可继续阅读；只补已展开范围内精确找回的目标；不带入邻项、不重放提醒、不串会话或账号；对照 取消及切号后迟到响应不抢焦点 | 各层目标序号、焦点、未读和提醒变化 |
| quote.fallback | ab | ui:QuoteLookup test:quote-lookup | 对已知原项从未缓存窗口离线查找，取消、恢复后重试一次并核对 B。另用 quote-lookup 固定缺标识输入 | 中断有提示且可取消；重试定位正确原项，B 不变；对照 缺标识时核署名和完整引文，唯一才跳；对照 同文冲突或查满 90 天无依据时不猜 | 取消、重试与固定输入候选数 |
| quote.like | ab | ui:MessageReactions api:weibo/like test:message-reactions test:e2e/message-reactions | 群消息悬停点赞，B 刷新，再点回应条取消，核对其它表情回应与私聊 | 两端赞数随操作加一再恢复；自己的选态正确；其他回应计数可读；私聊无群点赞入口 | 两端前中后三个计数 |

## media 查看和保存原件

- 关联 backup cli
- 起点 独占 A 的原生桌面、剪贴板、默认查看器、空测试下载目录。B 持有 D/G 已发原件、摘要及可播放视频。
- 恢复 比对后仅清除本轮副本，关闭外部应用，还原测试网络和权限。禁止覆盖已有用户文件。
- 风险 视频编解码、剪贴板目标格式、未缓存媒体、系统文件对话框和可控中断需分别取证。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| media.image | ab | api:message-image test:dm-attachments test:image-proxy-budget test:message-image-source test:e2e/animated-image | 重开缓存私聊，点分享图片、GIF 表情、动态 WebP 和 APNG，在气泡和大图观察两帧。断网打开未缓存原图再恢复重试 | 与 B 类型一致；动图实际变化；原件失败显示预览或错误；重试恢复 | 两帧差异和失败回退 |
| media.viewer | ab | ui:ImageViewerModal test:e2e/viewer-keyboard | 从中间图打开，Tab 后左右翻至跨页，滚轮、上下键、加减和双击缩放，拖拽和 Shift+方向键平移，旋转、0、系统打开、Esc | B 图序无跳漏；边界禁用；旋转 90°；缩放位置可重置；外部原图正确并能回原会话 | 图序、旋转和复位状态 |
| media.copy | ab | ui:ImageActionMenu native:copy_original_image host:image_clipboard test:e2e/original-image | 气泡右键复制到支持动画的编辑器，分别从菜单和大图保存 | 读取中有提示；原件摘要与 B 相符；能看到动画；B 未收到新消息 | 文件摘要和播放帧数 |
| media.video | ab | ui:MessageVideo api:video | 点 B 视频封面，暂停、拖进度、调音量、全屏退出、关闭，断网打开另一条再重新播放 | 时长比例与可用元数据相符；能跳播、关闭停声；失败后可恢复 | 时长、跳播点和重试 |
| media.save | ab | api:file test:save-dialog test:e2e/file-download | D 旧文件与视频各下载，取消、重命名到含空格目录、同名拒绝再确认，切聊天或关闭播放器再返回，打开或定位，移走后再试 | 对话框在前；取消不落盘；替换需确认；进度延续；保存完整且定位实际文件；移走后提示重下 | 目标选择、两端字节数和摘要 |
| media.reveal | win/ab | test:windows-reveal | 在含空格和中文路径保存 B 文件，关闭再重开资源管理器，点显示文件 | 选中确切文件且无假失败 | Explorer 选中结果 |
| media.interrupt | ab | test:file-download | 在可弃目录对 B 大文件中断传输，另测无写权限，重启检查记录，恢复再下载 | 无残件误报或误删旧件；错误可理解；不明确提示先检查；重试重新选址 | 原件与旧文件摘要、重启状态 |

## notify 通知与群规则

- 关联 compose
- 共用 local cloud special banner
- 分端 mute
- 起点 独占 A 桌面、系统通知权限、音频、A 官方手机和 G 设置。B 可发普通与提及，另有授权对照群。先记下本机与账号初值。
- 恢复 逐项恢复本机、系统和微博规则，双方重新回读。清本轮通知，不创建交易或改他人设置。
- 风险 系统专注模式、客户端休眠和群资格会影响结果。使用受控命中与不命中对照，不以开关可见代替投递，不制造交易。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| notify.system | ab | ui:SettingsModal native:record_notification_diagnostic host:notification_diagnostics test:desktop-notifications +test:controller +test:history-upgrade +api:weibo/poll | A 设置中拒绝再允许系统通知，发送测试通知，切换提示音，失焦和关闭主窗时 B 各发 T，再恢复 | 拒绝状态有说明；允许时验证系统通知中心实际记录与声音；后台收到；恢复无重复 | 权限、声音和中心条数 |
| notify.sound | mac/ab | host:message_sound native:message_sound_page native:message_sound | Mac 标准端冷启不试播，B 发首条。另在隔离件模拟启动迟滞、撤回、切号、关声、重载和退出，恢复后再发 | 正常首响一次；声音慢或失败时正文、提醒及后续轮询不等声音；遮挡时不读；对照 声音命令仅授权正式 Mac 主窗的固定回环地址；失效待播取消；旧声回收不影响有余量的新声 | 两架构首响与正文时序、负例、回收及恢复记录 |
| notify.mute | ab | ui:NotificationToast test:e2e/notification-toast | A 切换私聊及全局免打扰，B 发普通消息与群关键词对照；恢复后在约定条数内核提醒，缩窄、滚动并关闭。另核数值提及 | 静音时普通消息仍可读；本人不自提醒；最新提醒与关闭按钮可见；对照 数值提及标识保留 | 分状态记录应用内、系统、声音和未读 |
| notify.local | ab | ui:DesktopReminderEditor ui:MemberPicker api:weibo/group-members test:group-notifications | 群设置选全部再静音，清例外，按昵称选 B 等多人再移除。分轮只保留成员、大小写关键词、提及开关，B 发命中及对照并重开。提及单独用固定输入 | 清空后普通消息静音；仅指定成员和关键词命中提醒；其他群和 B 不变；重开规则与开关保留；对照 提及按独立开关判定 | 每轮规则、命中数和对照 |
| notify.cloud | ab | ui:GroupNotificationSettings api:weibo/group-notifications test:group-notification-route test:e2e/group-notifications | 打开微博账号通知设置，依次保存全部、免打扰、自定义特别提醒和具备资格的类型，清空子项。重开及同账号手机核对，查看扫码管理入口，断网重读 | 实际可选项随群资格；空自定义转免打扰；服务回读类型集合一致；手机差异独记；本机名单不被覆盖；B 设置不变 | 桌面与手机回读、失败提示 |
| notify.special | ab | test:group-notices +test:controller +test:history-upgrade +api:weibo/poll +test:domain-im | 在获准 G 设置特别提醒，B 发关键词与普通对照，核通知中心及重开结果。另以固定消息分开核正文高亮、提及角标、规则与通知 | 命中实际提醒一次；普通对照仍静音；重开不重报；对照 正文匹配 @本人昵称可高亮，不据此认定提及或通知；对照 从无角标起分别核未读群消息，数值 at=1 点亮提及角标，at=0 时昵称文本不点亮角标；对照 成员或关键词独立命中可触发特别提醒，不算数值提及；对照 在自定义规则下允许通知并排除其他命中，数值提及开关启用时实报一次，关闭时不报；对照 结构化红包和空降只认相应类型，类型开关生效，摘要与正文不双报 | 高亮、角标、规则命中与分类型通知次数，实测与离线分列 |
| notify.banner | ab | ui:GroupSettings api:weibo/banner-filter test:banner-filter test:e2e/banner-menu | 从列表右键进入群设置，勾选类别，再右键横幅复制并隐藏模板或编号，预览示例后取消再确认，撤销并重启 | 本群同类横幅、提醒与本机未读一起排除；其他类别、群及 B 不变；撤销恢复 | 过滤前后示例和计数 |

## backup 备份、换机与升级

- 关联 login
- 起点 独占源 S、目标 R 两个可弃测试用户及下载目录，分别手动登录同一授权身份，另有异号拒绝对照。备齐真实 v1、旧版历史、重复及冲突记录。常规执行 Mac 与 Windows 双向互换。仅 0.4.4 保留 Apple 芯片 Mac 迁移、导出、自恢复和可独立核验的全部断言，双机部分仍核两端。依赖 Windows 的两个方向暂搁未验，Intel Mac 实机跳过。
- 恢复 只清本轮测试副本，核对源记录不变，退出两端，保留原始备份。传 ZIP 仅限授权隔离环境。
- 风险 无真实旧包、损坏副本或冲突就阻塞对应行。只在可弃测试资料上做失败验证，绝不复制身份或破坏原库。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| backup.export | transfer | ui:BackupControl ui:api api:backup test:backup-exchange test:e2e/backup-export | S 设置导出本地媒体无密码包，再带密码在线补齐。试取消、进度查询中断恢复和失败重试。R 校验接收文件 | v2 完整包摘要相同；显示范围、原件、缩略图、缺失和损失原因；取消或失败不冒充完成 | 两端摘要、协议、分类计数 |
| backup.exclusions | transfer | +test:file-download +test:backup-migration | S 的一次下载未确认，另一次保存后用测试副本同名替换；关闭在线补齐导出，R 离线核查 | 未确认和已被替换的内容不会当作原件进入包；S 原有有效文件未误删 | 源文件摘要、目标清单与缺失数 |
| backup.merge | transfer | test:backup-migration | R 用异号、错密码和损坏包预览，再用正确 v1/v2 预览取消后合并，重复导入，冲突选跳过 | 未确认无写入；非法包拒绝；可恢复损失列明；新增、补充、重复、冲突与 S 对得上；冲突保留本地；重复不增 | 合并前后分项和源计数 |
| backup.offline | transfer | ui:HistoryDialog ui:OfflineFiles | R 断网进本地历史，所有及指定会话搜词、翻页、查看上下文、定位引用、返回最新，查看图片并保存附件和缩略图 | 与 S 可恢复部分一致；撤回、仅摘要、仅缩略图有区分；离线打开无额外请求依赖 | 消息序号、原件摘要和缩略图标志 |
| backup.upgrade | transfer | test:history-upgrade | 在 S 记录旧版 D/G、文件、撤回与可控中断区间，原地升至目标版，先离线阅读再联网打开，对照 R 同账号可见记录 | 旧记录和有效附件保留；局部损坏不阻断全页；可取缺口补齐；对照 过期资源不伪报成功 | 版本、升级前后分类数量和剩余缺口 |

## cli 本机命令行

- 关联 agent
- 共用 list read search watch write stop
- 分端 image
- 起点 独占 A 测试机、随包 CLI、授权 D/G 与 B，先由持有人核对测试实例和身份。C 表示绝对路径随包命令加 --server 本实例地址，K 为该轮会话 key，U 为本账号 uid:编号。写操作逐次单独授权。
- 恢复 停止 watch，清临时下载和环境覆盖，核对 B 实收，不重试不明回执。默认发现只在无正式数据的独占测试机验证。
- 风险 端口或账号不明立即阻塞，不在共享宿主尝试默认端口。权限不足、断流、回执不明分别记录。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| cli.connect | ab | cli:whoami --help --server --json test:cli/bundle test:cli/discovery test:cli/dispatch test:cli/whoami | 随包命令 --help、help、各子命令 -h，C whoami --json。用本机关闭端口作低优先级对照，逐层撤去 flag、WEIBO_IM_SERVER、隔离 runtime.json，另试错误参数及退出应用 | 顺序为 flag、环境、运行文件、默认；健康与身份吻合；表格和 JSON 清晰；误参退出 2、停服 3、失效 4；B 无新增 | 各层命中、退出码与身份核对结果 |
| cli.list | ab | cli:contacts --filter --search test:cli/contacts test:cli/upstream | B 发 T，C contacts --filter unread --search T，再换 all、group、dm，断网重查已缓存列表 | 与 A 列表顺序和筛选一致；离线有 upstream 和 stderr 提醒；缓存可用退出 0；不代读 | 行数、顺序、状态和未读 |
| cli.read | ab | cli:messages --count --before --all --max-pages test:cli/messages | C messages K --count 5，再用 --before 上页 nextCursor 和 --all --max-pages 2，D/G 各比 B 历史 | 从旧到新；排除锚点；页数受限；无重复；正文引用附件正确 | 边界序号及页数 |
| cli.search | ab | cli:search --key api:weibo/search test:cli/search | C search T --count 5，再加 --key K，断网复查 | 仅命中已保存历史；范围缩小不越会话；不产生新消息 | 命中及范围对照 |
| cli.watch | ab | cli:watch --interval --max-polls test:cli/watch | C watch K --interval 2 --count 20 --max-polls 6，基线后 B 发 T，再开一次手动中止 | 首轮静默；新增逐行 NDJSON 仅一次；达到轮数退出；中止无残留 | 行数和退出状态 |
| cli.image | ab | cli:image --out test:cli/image | 对上步已授权图片分别用 C image 原始fid 和消息里的 imageUrl，加 --out 空目标 | 可读图片与 B 原件相符；失败无假成功 | 大小及摘要 |
| cli.write | ab | cli:send --text --image --file --reply-to --account --verbatim api:weibo/send-batch test:cli/send | C send --help 后逐次核对 U 和 K，D/G 各执行 send --account U --key K --text T --reply-to 原消息ID --image 图 --file 文件。群另测 --verbatim | 单一 JSON 逐项 accepted；退出 0；B 收到正文引用再图和文件；默认仅群他人补一次 @；原样模式不补 | 双端顺序、逐项状态、退出码 |
| cli.stop | ab | test:send-batch +test:send-equivalence | 在授权的拒绝场景使用不匹配测试账号并只读核对双方，另以 send-equivalence 和 cli/send 给出多项明确拒绝与提交后断流 | 错账号拒绝且双方无新增；对照 明确拒绝为 failed；对照 断流为 unknown；对照 余项 not_attempted，退出 1 且诊断走 stderr；对照 受理保留，不重复 | 双端核对、停发位置和状态数组 |

## agent 连接、提问和引用

- 关联 quote
- 共用 options ask cite permission history
- 分端 handoff custom
- 起点 独占 A 测试桌面、只含获准内容的账号和群、经批准的 ACP 提供方及预算。B 仅核对原消息。先确认允许发送给模型的范围，禁止 Agent 写微博。
- 恢复 停止回合，删除本次测试对话和自定义连接，恢复设置，关闭终端和测试进程，清剪贴板。
- 风险 缺少真实提供方、认证、权限请求或实际输出能力就列出缺口。模拟 ACP 不能证明真实连接和消息引用。

| 功能 | 取证 | 入口 | 动作 | 预期 | 证据 |
|---|---|---|---|---|---|
| agent.find | provider | ui:AgentSettingsDialog api:agent/agents native:get_agent_settings host:agent_settings test:acp/local-agents adapter:claude adapter:codex adapter:antigravity adapter:grok-build adapter:amp adapter:cline adapter:kilo adapter:pi-acp adapter:cursor adapter:opencode adapter:gemini adapter:github-copilot-cli adapter:kiro adapter:goose adapter:qwen-code adapter:kimi adapter:mistral-vibe adapter:trae adapter:codebuddy-code adapter:qoder-cn adapter:qoder | 在无 Agent、已装 Claude Code 与 Codex、已装其它支持 stdio 程序的测试用户中重新检查。逐项对照 inventory 的 adapter 清单，在可用者中实际连接 | 无安装有指引；名称、可用性、待登录或不可用原因符合环境；随包桥接可用；记录逐项实测和缺项 | 程序别名、版本、连接矩阵 |
| agent.shell | mac/provider | host:login_env +test:acp/local-agents | 隔离测试用户只在登录 shell 配置已批准 Agent 的路径，从 Finder 启动并重新检查，再用不可用 shell 测回退 | 首次能发现并连接；失败可回退启动且无环境值写入日志；B 无新消息 | 发现来源、连接状态与脱敏结果 |
| agent.mac | mac/provider | adapter:deepseek-harness | 分别在只有 Codex.app、DeepSeek Harness.app 的批准环境重新检查并连接 | 对应可执行入口可识别；失败给出原因 | 两种安装来源和连接状态 |
| agent.npm | win/provider | test:acp/windows-npm | 仅保留受支持的 npm 全局 Claude Code 与 Codex 安装，重新检查并各发只读问题 | 两者可经随包桥连接并回应；不依赖开发环境 | 安装布局和两次响应 |
| agent.custom | provider | native:save_custom_agent native:remove_desktop_agent | 自定义添加不存在路径，再输入有效名称、命令和逐行参数，重启验证再移除 | 非法路径被拒；合法项可连接、持久；移除不影响其他项 | 添加、重启和移除列表 |
| agent.options | provider | ui:AgentOptions api:agent/agents/[id]/options api:agent/sessions/[id]/config test:agent-controller | 新建前切换 Agent、模型和推理强度，进入会话设置调整模式，另测失效选项恢复默认 | 仅显示提供方支持项；实际应用并回读；失效时提示重选；不静默替换 | 请求和实际值别名 |
| agent.ask | provider | ui:AgentComposer ui:AgentPanel api:agent/sessions api:agent/sessions/[id]/prompt test:e2e/agent-panel test:e2e/screenshots | 展开问 Agent，新建，在当前会话试总结、提取待办和查找，输入 $ 搜索增删另一群，提交获准的只读问题，收起重开 | 范围可见且与实际读取一致；未选会话无读取；流式结果与授权原项相符；提示文本原样；B 无新消息 | 范围、读取目标和回复次数 |
| agent.cite | provider | ui:AgentMarkdown ui:AgentTranscript test:agent-markdown test:agent-transcript | 展开执行与思考过程，核对工具状态、Markdown 表格代码，复制提示和回复，点跨会话消息引用对照 B | 过程与结果可区分；复制内容准确；引用定位正确原话；不可定位有提示 | 工具结果及引用命中数 |
| agent.permission | provider | api:agent/sessions/[id]/permission api:agent/sessions/[id]/cancel test:acp/routes | 选能按约定触发只读请求的获准提供方，分别取消和允许，确认回合在执行后点停止，再提问。无法稳定触发记未验 | 决定前无执行；取消不越权；允许只做指定读取；停止后可继续；B 无新消息 | 决定顺序、执行次数和终态 |
| agent.history | provider | ui:AgentSessionList api:agent/sessions/[id] api:agent/sessions/[id]/events test:acp/runtime test:acp/budgets | 断开再重新连接，重启切当前会话与全部历史，回放续问，删除测试对话 | 有断线和恢复提示；历史按账号及会话过滤；回放不重复执行；删除后不可再选 | 回放条数、续问和删除状态 |
| agent.handoff | provider | ui:AgentPromptDialog api:agent/cli | 在用自己的 Agent 核对会话和问题，复制指令到批准的同机 Agent，先核对 CLI 身份，执行只读检索 | 指向当前实例；范围和 B 原话相符；无凭证夹带或发送行为 | 指令字段、命中序号和 B 确认 |

### 专项观察

只在已有授权场景记录机会和缺口，不能填通过。明确失败立即回流。已冻结必验的专项仍需原证。

| 观察 | 对应受控项 | 机会与局限 |
|---|---|---|
| observe.renew | login.renew | 自然临期续签与风控时点不可约。保留会话延续、主动失效和重登对照。 |
| observe.network | inbox.gap inbox.history media.interrupt compose.partial cli.stop | 真实自然断连、上游断档或丢回执不靠反复外发制造。核中断、拒绝、单次恢复与去重。 |
| observe.mention | notify.special notify.local | 上游随机提及、红包、空降及资格不可控。分列真实规则命中与固定数值和类型。 |
| observe.read | inbox.read inbox.race | 不从同账号多设备同步结果单独归因某端已读。核可见性、请求时序及只读回执。 |
| observe.history | quote.fallback quote.jump inbox.history | 旧引文缺标识、自然缺页及保留期另核历史，固定离线反例不证明上游事实。 |
| observe.provider | agent.permission agent.cite | 模型自发请求与输出非确定，改用有明确能力的获准提供方和已知原件。 |

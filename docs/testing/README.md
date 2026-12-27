# 产品回归入口

[旅程表](regression.md)同时是人读用例和执行器输入。以 v0.4.2（d378eeba）为初始清单。核对了 [下载与产品说明](../../README.md)、[逐版变化](../../CHANGELOG.md)、[群通知](../group-notifications.md)、[备份](../backup/README.md)、[历史](../adr/0006-history.md)、[CLI 帮助](../../src/cli/help.ts)、原生宿主、界面组件和现有测试。旧报告仅说明当时的证据，不能沿用结论。这里不调度研发任务，不控制 Windows 桌面。

## 换机开始

检出待验提交，在根目录使用官方 Node 22.20.0（含 node:sqlite）和 Git。清单、选取和记录只需 Node 内置模块。Mac 服务层还需系统 bash、tar、lsof 和 Corepack 提供的 pnpm 11.25.0（也可直接安装同版 pnpm）。首次不加 --offline，让锁定依赖进入本机缓存，此后可离线。只构建 HEAD 中的产品，确保产品改动均已提交。不要在有未提交产品代码的目录判定候选。

```sh
node scripts/qa/run.mjs audit
node scripts/qa/run.mjs inventory
node scripts/qa/run.mjs assertions
node --test scripts/qa/*.test.mjs
RUN=$(node scripts/qa/run.mjs dev pair)
node scripts/qa/run.mjs status "$RUN"
```

三个选择都生成权限受限的临时记录目录，标准输出只有目录名。PowerShell 用 `$RUN = node scripts/qa/run.mjs dev compose`。打开目录内 cards.md 按顺序执行，未选中的项不计入本次。dev 和 integration 选中本 Mac 的 pair.live 时立即运行双服务。release 只生成卡和证据模板，不登录、不发信、不启动测试。兼容旧写法末尾的 `--offline`，服务仍须另行执行 auto。

```sh
RUN=$(node scripts/qa/run.mjs dev compose.send mac-arm64)
RUN=$(node scripts/qa/run.mjs integration compose)
RUN=$(node scripts/qa/run.mjs release)
```

- dev 可给旅程、单项或 inventory 首列入口，例如 cli:watch。入口可关联多项，integration 先检查指定目标在该平台适用，再取所在旅程及双向一跳关联。默认本机，末尾可选 mac-arm64、mac-x64、win-arm64、win-x64。仅执行单项时先按所在旅程补起点状态。

## 验收范围

默认 `release` 选[七段核心流程](regression.md#七段核心流程)、本次变更专项和发行风险。共用逻辑在一台 Mac 上实测一次，按受测架构选 `--mac mac-arm64`（默认）或 `--mac mac-x64`。Windows 只补特有行为、安装更新和必要跨端，对具体桌面、架构和授权按[输入边界](../development-workflow.md#桌面验收的输入边界)逐项核实。工具通过不能抵消原生失败。

开轮前按冻结差异和风险清单在原单逐项确认平台、目标及依据。用可重复的 `--change 平台:目标` 和 `--risk 平台:目标` 追加专项及风险，目标语法同 dev，重叠项只取一次。四架构的安装验包、更新检查和升级（含验签与拒坏包）固定必验。未指定追加项不会自动推断代码影响，不能代替人工核对。缺项先补齐范围重开，不用 skip 裁减。示例仅演示选取，不授予操作权限。

```sh
RUN=$(node scripts/qa/run.mjs release --change mac-arm64:test:e2e/quote-jump --risk win-arm64:install.tray)
```

冻结要求全覆盖、风险评估需要全面复核或要交整版通过摘要时显式加 `--full`，在七段外展开四架构全部适用旅程。对选中的服务项在相应 Mac 执行 `node scripts/qa/run.mjs auto "$RUN" --offline`。跨机私下分发同一轮 run.json、模板和卡片，各机只交回分配的 results 新文件，拒绝同名覆盖。跨机迁移按目标机记一行，同时记源平台。最终在同一提交汇总。长轮次先移至仓库外受保护目录。

验收、排查、修复、复验分开计时，按[原预算](../development-workflow.md#按交付结果分工)累计复盘。15–20 分钟是优化目标，无硬时限，不能截断或豁免任何缺证。逐段核实[实际验收回执](../development-workflow.md#按交付结果分工)。复验另记，保留原失败。

release 人工卡的「输入至可见」和「取证耗时」填非负数和单位（毫秒、秒、分钟或 `ms`、`s`、`min`），如 `320ms`、`1.5 秒`。仅本来就没有可见反馈的步骤可在「输入至可见」写 `不适用：具体原因`，取证仍记实耗。应有反馈却未见时记观察时长与阻塞或失败，不得填不适用。其他模式在动作与实见中记录耗时。

### 遮挡与已读

`node scripts/qa/run.mjs dev test:e2e/history-pagination mac-arm64` 同选 `inbox.read` 和 `inbox.history`，按被测平台替换末参。已读请求只带账号和会话，不指定单条消息。按双方消息顺序，仅用别名和相对时间记录关层、正文露出、每次发起已读及当时的末条，不能只看累计次数。

**双端仅用授权测试账号。** 每次从未读为零开始。A 先开浮层，B 再发一条带新标记 T 的普通消息。确认浮层或背板挡住 T 正文中心后再关闭。

1. 在无滚动空间的短会话和停在底部的长会话中打开[「通知与系统偏好设置」（#87）](https://github.com/someblue/weibo-im/issues/87)，分别用 Esc 和鼠标关闭。另从「群设置」打开「微博账号通知设置」，逐层关闭。
2. 右击上一条文字打开[文字右键菜单（#90）](https://github.com/someblue/weibo-im/issues/90)，按 Esc 关闭。
3. 在长会话底部留一份草稿，展开「发送快捷键」下拉框，分别用 Esc 和点击外部收起。核对焦点回到触发按钮，草稿和快捷键不变。

遮挡期间（含只关内层或退出动画仍遮挡时）保留未读，自动确认零次。最后一层撤去且 T 正文可见后静置，观察两轮末条不变的正常轮询。应自动确认一次，未读归零且不重报。另在搜索或引用定位的旧位置关层，末条离屏时不自动确认，回到最新才确认。切会话或账号后，旧回调不得代读。

**以下时序仅在离线合成环境复核。** 三种浮层各测一遍。T 被挡时让下一条 U 入库，暂不交付页面，关层露出 T 仍须零次。另测轮询失败回退旧页、回前台只命中缓存，分别在关层前、退出动画中、关层后交付。即使接口返回成功也不自动确认，保留未读和 @。

记录从模拟上游实取当前会话最新页并交付页面的时点。同头 T 和新头 U 分开测，均须交付且末条正文可见后才自动确认一次。另在关层后、交付前滚离，让 U 始终不露出，全程零次。

任一分支抢读、漏报或重复均将 `inbox.read` 记 `fail`，手动恢复不能抵消。缺环境、未形成遮挡或无法核实请求时点记 `blocked` 待验，已确认的失败优先。

### 引用找回

用 `node scripts/qa/run.mjs dev test:e2e/quote-jump mac-arm64` 一次选出 `inbox.history` 和 `quote.jump`。连同搜索、切号、未读和通知一起复核时，用 `node scripts/qa/run.mjs integration inbox.history mac-arm64`。按实际架构替换末参，按[本轮范围](#验收范围)分别取证。换清单须新开一轮，旧记录留在原提交。

仅用已授权且自然出现缺项的历史。A 先上翻，在普通列表记下缺口两侧已加载的消息和阅读位置。B 在官方端核对原项、引用关系与顺序。用本轮别名记录，勿在真实群刷消息或改库造缺口。缺样本或无法确认范围记 blocked。[#83 的合成复现](https://github.com/someblue/weibo-im/issues/83)只供预演，不能替代原生 A/B 验收。

1. 单缺一条时激活引文，核对原项高亮。再取丙引用乙、乙引用甲且甲乙均缺的样本，从丙定位乙，再从乙定位甲，确认两层都找回。另取同类样本只定位到乙，即使引用窗口显示甲也不点。
2. 每种情况用独立样本分两次复核。一次用「返回引用处」逐层退回。键盘激活时，各层引用入口应重新获得焦点并恢复在视口中的相对位置。鼠标点击时核对目标高亮且在视口内，不要求转移焦点。另一次直接「回到最新」，核对末条后再上翻。定位前和返回后，先查已展开的普通列表，再仅在已加载消息中搜正文独有词，不刷新、重启或搜索更早消息。各目标正文在两处均从 0 条变为 1 条，列表顺序正确。未点且原先缺失的邻项在两处始终为 0。重复定位、正常轮询和切回会话后仍如此。区间外、仅摘要、已撤回或无法精确定位的消息不得借此补入。
3. 查找未完成时分别取消、切会话、切账号，迟到结果不能抢焦点、串入或触发已读。比较找回前后的未读、旧 @ 标记和应用内、系统提醒次数。定位所需请求与主动上翻、切回会话重取分开计。补回本身不加未读、不重报、不额外拉页，正常阅读和新消息另记。B 复核原项未变。

## 绑定和判定

创建成功只表示准备好。每轮都有随机 ID，绑定完整提交、版本、表摘要、模式、目标和平台。请先同步时钟。旧格式和跨轮记录不迁入。人工项在私有环境核实本次候选包来源和签名，逐平台绑定该包安装资源 runtime 下的 manifest.json，每平台一次。多机同平台先共享同一份绑定记录，保留原包供复核。命令只保存摘要和标识，拒绝错提交、错架构、dirty 和隔离变体。无法拿到候选包时记录 blocked。隔离服务有自己的构建和证据，不使用人工绑定。

```sh
node scripts/qa/run.mjs bind "$RUN" "$MANIFEST"
```

逐行填写 key.txt，保留轮次和检查点。取证填卡上类型。系统用 `macOS 26.0.1` 或 `Windows 11` 这类格式，架构用 `arm64` 或 `x64`，版本不带 v，提交和构建分别填实测包的完整 revision、buildId。再填动作、实见、对端或系统结果、私有证据编号及恢复情况。每项的阴性、取消、重试分支也需完成。以下四种记录方式互斥，确认失败优先，缺条件用 blocked，明确裁去用 skip。

```sh
node scripts/qa/run.mjs record "$RUN" mac-arm64.compose.send pass
node scripts/qa/run.mjs record "$RUN" mac-arm64.compose.send fail
node scripts/qa/run.mjs record "$RUN" mac-arm64.compose.send blocked '缺授权的 B 设备，预约后复验'
node scripts/qa/run.mjs record "$RUN" mac-arm64.compose.send skip '本次裁去该项，发布前重跑'
node scripts/qa/run.mjs status "$RUN"
```

汇总时将各机 results 中的平台绑定、判定和作废记录一并带回。写入和汇总复用校验器，重复记录不可覆盖，目录中有额外文件或非普通文件时报错。已通过后发现反例，运行 `node scripts/qa/run.mjs invalidate "$RUN" mac-arm64.compose.send '复验失败，见私有证据编号'` 追加失败，立即停止使用旧摘要，复查 status。修复后另开一轮，保留前次编号。

status 列出所有 key。退出码依优先级为失败 1、阻塞 2、跳过 3、未记录 4、当前范围全部通过 0，参数、清单或记录错误 64。通过只针对本轮选集。工具不能鉴别人工陈述或原件真伪，同权限人员也可改写文件。复核者须查私有原证。不要把账号、路径、令牌、原文、原图、日志或运行目录提交或外发。

## 交给发布复核

默认轮逐项核对执行卡、status 和原证，回原单记录本轮范围、结果与缺口。管理端不自动读取 status，不得将范围内通过填成整版通过。

需要对接研发框架的整版复核时，创建 release 前取当前 review round 及完整候选 SHA，核对本地 HEAD。不要使用管理端令牌。下列命令须分阶段执行，第一步之后完成上述真实操作、跨机汇总和逐项独立复核。ROUND 和 ACTOR 是对应轮次和验收者的 64 位小写十六进制摘要。只有验收者查过原始证据、候选和未测项后才能声明 --verified。

```sh
RUN=$(node scripts/qa/run.mjs release --full --round "$ROUND")
node scripts/qa/run.mjs status "$RUN"
node scripts/qa/run.mjs review "$RUN" "$ROUND" "$ACTOR" --verified
```

末条只输出与 7b61720 review 接口兼容的 candidate、round、regression 片段，包含真实回归类型、验收者、覆盖缺口数和本轮证据摘要。只有明确选择全矩阵且四份构建与完整必验集逐项通过才可交整版通过摘要。默认轮即使绑定四份构建且 status 为 0 也不具备该资格。有明确失败的发布轮可按原轮交回 fail（退出 1）。缺测、单独服务、定向、集成或旧轮不能生成通过摘要。该命令不提交任何决定，不生成审计、兼容性和实施者声明。由 Manager 另查当前轮次、角色独立性、变更、CI 和原证。若状态发生变化需重新取轮次，旧通过后发现失败要立即按[作废回流](../delivery.md#集成与发布)撤回。冻结旧轮保留原提交、原工具、范围和回执，不用新默认值重算。

## 分配与取证边界

1. service 可并行，独占本轮目录即可。package 在可还原机器用真实发行包，native 用实际原生窗口和系统行为。ab 需真实双端。七段核心按已定判据标明 B 的角色。同头互测须核 A、B 两份候选的来源、同一完整提交、各自平台、实际构建和测试身份，分列双方回执。官方对照另列 A 原生测试客户端与另机 B 官方客户端，手机和网页分别注明版本。原旅程 ab 及指定官方对照的场景仍须官方实测。两类证据不得互代，双重要求分别完成。transfer 需要真实双机。provider 需要真实 Agent 及获准的测试身份和内容。浏览器、单测、模拟、历史截图、回放、进程探针均不能替代后五类。
2. 除 service 外先登记独占的设备、桌面、系统用户、剪贴板、文件对话框、网络开关、账号、会话、群设置及模型额度。资源重叠就串行；无法取得则 blocked。遵守[桌面输入边界](../development-workflow.md#桌面验收的输入边界)。不碰日常环境，不复制身份、Cookie、登录库或 WebView，持有人在隔离设备独立登录。Cli 使用测试包的绝对路径，先核对该包 runtime.json、拥有端口的进程、健康构建和 whoami，禁止借用默认开发服务。
3. 真实 A/B 另约时间，逐次确认测试对象和允许的操作，禁止向无关会话或客服发送。预先核对 D、G 和 T，保存初值。用本轮编号代替 ID，同一事件两端各记一次顺序、数量及时间窗口。观察至双方刷新并重开，记录等待时长，未取得对端回执不推断成功。停发、复核、按卡恢复再释放互斥资源。对照端不应变化时也要记录。
4. 复用有出处的样本。[APNG 实发报告](2026-12-13-apng-upload.md)使用[双帧文件](../../tests/fixtures/red-blue.apng)，[横幅观察](2026-12-09-group-banner-filter.md)只证明文中场景，[混合粘贴](2026-12-17-mixed-paste.md)是输入对照。[历史漏拉](2026-12-19-history.md)、[换机恢复](2026-12-15-backup-recovery.md)和示例 ZIP 有模拟或虚构数据，不能列为真实样本。新增脱敏样本先记录真实来源、日期、批准范围、删改字段及保留的断言，缺授权则只写缺口。

## 扩展和防漏

优先在现有行补动作、预期和证据，只有新增独立判定才拆行。每项至少有一个入口，每个入口恰好一个主要归属，用 + 前缀在其他检查点复用同一入口。跨旅程影响只在一侧加关联。audit 从当前文件发现业务组件、API、Rust 模块、Tauri 命令、CLI 命令和长选项、ACP 程序及产品测试文件（排除研发管理器的四份 delivery 测试），拒绝漏项、失效、重复归属、相同动作和预期、无效关联；不按测试个数计算功能覆盖。现有文件内部新增的行为、语义近似、安装包及文案变化仍需人工对照发行说明、页面及帮助核查。

assertions 单独索引直接声明的 test/it 名称、位置及关联项。它不执行测试，无法展开动态生成的断言。参数化分支（如 `it.each`）须核对候选源码和实际测试的逐项结果。特别注意以下差异。

- e2e/screenshots 是默认跳过的模拟 Agent 截图工具。e2e/astro-acceptance 关注切换、旧已读确认和同秒去重。
- e2e/performance 的合成万条场景独立核对挂载上限、100 条搜索结果、头像代理（`/api/avatar?`）请求少于 50、导航少于 10 秒及稀有词检索少于 2 秒。消息图片请求不计入该上限，需单独统计。真实设备另外记录历史规模与时间，不能直接套用合成预算。
- upstream-log 核对故障、每分钟心跳、恢复与脱敏。host:login_env 涉及 Finder 启动的登录 shell 路径发现，须用可弃系统用户验证。
- 历史 Windows ARM64 现场只供定位。启动和窗口对应 install.log 与 install.tray，输入和 CLI 分别对应 compose.edit 和 cli.write，文件对应 media.save 与 media.reveal。历史记录不能导入 pass，CLI 发送也不能替代 compose.send。

## 双服务复验

另有[隐藏原生宿主复验](native-qa.md)，仅在需要检查 Tauri 打包与进程边界时使用，不能代替原生产品旅程。

可单独执行 `bash scripts/qa/parallel.sh --offline`。空间预检至少 4 GiB，用 git archive 白名单导出临时源码，复用 pnpm 缓存，一次生产构建复制两套 standalone、静态资源、启动器和带隔离检查的 CLI，使用当前官方 Node。无 Rust 编译。先核对 lsof 的监听 PID，再访问服务。临时构建给健康响应加入启动 UUID 和 PID。CLI 核验运行清单、父子进程、监听、候选和健康响应后，仅复用该连接。QA 预加载脚本限制 Node TCP 连接目的地，不提供系统沙箱。每端有独立 HOME、数据、会话空路径、下载、Node 缓存、日志、排他文件及运行清单。未登录不会创建业务账号，独立子进程调用产品数据库迁移和 Agent 工作目录助手写读随机标记，不生成消息。失败按 stderr 阶段查，进程正常或异常返回时清理本轮构建目录，强制杀死宿主后须先核对归属、停止遗留子进程再只清本轮树。

2026-12-23，macOS 26.0.1 arm64、Node 22.20.0、v0.4.2 d378eeba，用 dev pair --offline 取得 build kqQc072wQH4krUGDJNsvK。57400 和 57401 同时由各自子进程监听，首页及静态资源可读，联系人 401，两种 CLI 发现均退出 4 SESSION_MISSING，跨实例目标退出 3。SQLite schema 17、独立工作目录和缓存通过，删除 A 后 B 复查通过，两个进程和临时树清理完成。当时仅检查 QA 文件排他创建，此证据不含原生启动锁、原生多开、登录、实际聊天、安装更新、系统交互、真实 Agent 或 Windows，均按上表另行取证。

2026-12-23 再验 2e4cfd6，dev pair --offline 的 build 为 `mrRWFcK5eGpvzQfM-mFIu`。端口 65443 和 65444，SQLite schema 17，双向跨端拒绝、目标端 CLI 请求计数不变，过期属主无请求。同端口受控服务分别返回错误 buildId、revision、启动 UUID 和 PID，CLI 均退出 3，仅出现健康请求。相对 TMPDIR 下只留下执行记录，构建树已清理。schema 变更时同步更新校验和反例。

# 存量需求、重构与补验台账

[返回决策单](README.md) · [交互证据](interaction.md) · [历史与账号](history-accounts.md)

2026-12-23 核对 [全部 Issue](https://github.com/someblue/weibo-im/issues?q=is%3Aissue)、[全部 PR](https://github.com/someblue/weibo-im/pulls?q=is%3Apr)、讨论评论、开放条目关联时间线、Release 与远端标签。提交本次文档 PR 前共 40 个 Issue（11 个开放）、26 个 PR（25 个合入、1 个关闭未合）、111 条条目讨论评论。按目标和标题复查无标签条目。

主干 [d378eebaec0e0a524afdbb6d7f0276570d064bb5](https://github.com/someblue/weibo-im/commit/d378eebaec0e0a524afdbb6d7f0276570d064bb5) 与最新正式标签一致。下表对照 [CHANGELOG](../../../CHANGELOG.md)、合入记录和发布说明。发布可证明版本包含改动，不能替代逐项验收。

| 正式版 | 主干与发布证据 | 与本次相关的用户能力 |
| --- | --- | --- |
| [0.4.0](https://github.com/someblue/weibo-im/releases/tag/v0.4.0) · 12-13 | `c6733ea` · [#45](https://github.com/someblue/weibo-im/pull/45) | 诊断与日志、群横幅过滤、备份、引用回查、右键菜单。 |
| [0.4.1](https://github.com/someblue/weibo-im/releases/tag/v0.4.1) · 12-18 | `96c1bb1` · [#59](https://github.com/someblue/weibo-im/pull/59) · [发布回写](https://github.com/someblue/weibo-im/issues/58#issuecomment-7836089900) | 每次另存、下载保护、消息阅读与搜索提示、备份 v2。[#51](https://github.com/someblue/weibo-im/pull/51) 已含切号提醒和已读归属修复，未提供并行登录。 |
| [0.4.2](https://github.com/someblue/weibo-im/releases/tag/v0.4.2) · 12-20 | `d378eeb` · [#63](https://github.com/someblue/weibo-im/pull/63) | 补拉与群归档续传、CLI 发送、另存窗口置前与 Windows 定位修复。日期函数仅供服务内部调用。 |

## 五项需要产品选择

[字号 #65](https://github.com/someblue/weibo-im/issues/65)、[群聊 @ #64](https://github.com/someblue/weibo-im/issues/64)、[CLI 多账号 #67](https://github.com/someblue/weibo-im/issues/67) 已补齐 `enhancement` 和 `needs-triage` 标签，与[日期 #62](https://github.com/someblue/weibo-im/issues/62)、[多表情 #57](https://github.com/someblue/weibo-im/issues/57) 一样仍待评审。五项均无讨论评论、无版本里程碑。仅 #62 有本仓关联实现 PR #63，用户操作尚未交付。所提档位、范围和顺序均为建议。

## 已交付，按原约定补验

### #46　普通文件与视频原件另存为

[原范围与合入后清单](https://github.com/someblue/weibo-im/issues/46#issuecomment-7798335784)要求每次主动下载及重试都能选名和目录，取消不写入，不默认覆盖。[#56](https://github.com/someblue/weibo-im/pull/56) 合入 `896b4e0`。后续 [#60](https://github.com/someblue/weibo-im/pull/60) 合入 `4577912`，#63 又修了 macOS 遮挡。旧清单中的“待测”需结合后续记录阅读。

| 端 | 证据与仍应补的场景 |
| --- | --- |
| Windows | #60 在 Windows x64 隔离调试构建用合成数据实测原生另存、取消重选、206 重试、拒绝及同意替换。含空格目录和中文特殊文件名，普通文件及视频重启前后 Explorer 唯一选中 8/8。未覆盖正式安装升级、ARM64、受限环境和非本地盘。独立复验时标明包与环境。 |
| macOS | [12-17 记录](../../testing/2026-12-17-download-save-as.md)是离屏面板与模拟选择。后续项目交接确认最终候选之前做过原生另存，#63 也记录隔离桌面下载与重启。缺少逐场景对应的修订与结果，补对置前修复后的模态、替换确认次数、重启及 Finder 实际选中。 |
| 官方两端 | 旧网页同场景实测止于登录页。[双端图片原件保存](../../testing/2026-12-09-animated-media.md)不覆盖普通文件和视频。[公开脚本](interaction.md)的 `download` 生成按文件 ID 取件的链接交由浏览器处理，无法证明系统弹窗。Android 与网页均需同一发送来源、接收账号、普通文件和视频原件，区分预览、原件、保存位置和同名行为。实际下载、重试或替换需有独立写入许可。 |

**验收条件**　分平台复用有明确构建和操作记录的通过项，只补缺项。核对改名改目录、取消后重选、拒绝与接受覆盖、失败重试、重启后定位，确认预览、播放、仅定位不弹窗。保留 [#35](https://github.com/someblue/weibo-im/issues/35) 的保护，确认后换入的其他文件不得误删或误报成功。图片、后台媒体和备份导出不在此项。

### #15　Windows 安装版诊断

[12-09 确认](https://github.com/someblue/weibo-im/issues/15#issuecomment-7539590692)限定可预览摘要、手选回退、日志定位与两次启动留存，排除整包日志、自动上传和托管。[#23](https://github.com/someblue/weibo-im/pull/23) 合入 `ff82201`。[合入记录](https://github.com/someblue/weibo-im/issues/15#issuecomment-7578184789)确认 macOS 安装版通过，Windows 当轮只审查。另存为的 Explorer 证据不能替代日志定位。

按[原四步清单](../../testing/2026-12-10-log-diagnostics.md)记录 Windows build、架构、安装包和修订。核对摘要预览、复制、手选与表单草稿一致。确认实际日志目录和选中文件，测试文件缺失。完全退出重启两次核对只留本次与上次，占用时保护旧日志。关闭 App 后从下载页和反馈表单分别进入[启动指引](../../windows-startup-feedback.md)，只有旧日志和没有日志均能反馈。只记录结论，不提交草稿或原日志。[#14](https://github.com/someblue/weibo-im/issues/14) 启动问题已另案处理。

## 暂缓、流程和缺陷

- [#11 普通问候](https://github.com/someblue/weibo-im/issues/11#issuecomment-7539224428) 的 12-09 暂缓决定覆盖早期短语建议。保留开放，重新讨论前不动正文、提醒或未读。[#10](https://github.com/someblue/weibo-im/issues/10#issuecomment-7574317720) 只处理协议横幅，独立领取感谢样本与线上提醒仍有缺证。
- [#18 常驻规范](https://github.com/someblue/weibo-im/issues/18#issuecomment-7574423556) 的 12-10 更新替代旧固定分支要求。[#21](https://github.com/someblue/weibo-im/pull/21) 是历史过渡。按[协作流程](../../development-workflow.md)保留来源、确认日期、边界和验收缺口，区分收集、合入、验收和发布。常驻项只引用。
- [#55](https://github.com/someblue/weibo-im/issues/55#issuecomment-7833617100) 承诺重整消息管理。[历史重构](../../adr/0006-history.md)已统一分页、覆盖证据和恢复。模拟断网样本由 6/15 恢复至 15/15，[现场仍待新版复核](https://github.com/someblue/weibo-im/issues/55#issuecomment-7990625363)。先比较同账号官网历史与本地缺口，再决定是否修本地补拉。
- [#66](https://github.com/someblue/weibo-im/issues/66#issuecomment-7991581408) 有发送与接收双方官网历史不同的证据。[长文本复测](https://github.com/someblue/weibo-im/issues/66#issuecomment-7991787159)和[分段复核](https://github.com/someblue/weibo-im/issues/66#issuecomment-7992255969)未证实固定长度阈值。分开记录服务受理、发件历史与收件历史，避免自动重发。不能用 #55 补拉或 #67 并行登录宣称解决。

## 已关闭条目与重构去重

- [#12](https://github.com/someblue/weibo-im/issues/12) 经 [#24](https://github.com/someblue/weibo-im/pull/24)、[#50](https://github.com/someblue/weibo-im/pull/50) 交付备份和分项恢复。[#26](https://github.com/someblue/weibo-im/issues/26) 经 [#27](https://github.com/someblue/weibo-im/pull/27) 交付右键菜单。[#13 Android 客户端](https://github.com/someblue/weibo-im/issues/13#issuecomment-7515352066) 与 [#16 自动领红包](https://github.com/someblue/weibo-im/issues/16#issuecomment-7515272801) 均明确暂不支持。
- [#52 影分身](https://github.com/someblue/weibo-im/pull/52) 的 PR 描述曾称范围已确认，但[关闭评论](https://github.com/someblue/weibo-im/pull/52#issuecomment-7779642089)指出未经审查。未合入，主干未见相关入口。独立记录阅读位置和按日期取消息是两个目标。仅在重新确认需要独立阅读窗口时另案评估。
- [11 月重构记录](../../testing/2026-11-30-refactor.tsv)已有搜索查询共享、正文与渲染拆分、CLI 连接复用。其已读时序风险由 [#40](https://github.com/someblue/weibo-im/issues/40#issuecomment-7744708673) 跟进。[#19 引用查找](https://github.com/someblue/weibo-im/issues/19#issuecomment-7656253340) 经 [#25](https://github.com/someblue/weibo-im/pull/25) 合入。新增改造分别随 #62 的结果分页、#67 的登录与请求身份验收，避免重写已有消息库。

# 同一服务，两个账号同时收发 · [#67](https://github.com/someblue/weibo-im/issues/67) 提案

> 此页保留早期方案。实际选号、管理命令和输出以[多账号与 CLI v2](../../accounts.md)为准。

为了让林舟发言时许宁的脚本仍能监听同一个群，建议一个服务保留多个登录、桌面只显示当前账号，**请拍板是否要求启用多账号后旧脚本也必须用 `--as` 指定身份，以防错投。**

## 图 1　选桌面账号，不打断监听

![提案预览。林舟是当前账号，许宁已登录，两个账号都已开启 CLI 读写。](preview.png)

点左上角昵称旁新增的「账号管理」，按昵称和 UID 核对身份。「添加账号」打开独立的微博登录页，成功后仍留在林舟。新增账号默认关闭 CLI 读写，开启前说明本机程序将能读取、监听和发送，图中两人均已开启。

点「切换到许宁」，会话列表、未读和发送键旁的身份一起换成许宁，林舟的草稿不会带过去。两个脚本仍按原身份监听。设置里的「重新登录 / 切换账号」也进入此面板。

## 图 2　只退出许宁

![提案预览。确认框核对许宁的 UID，说明本地历史保留、许宁的脚本停止、林舟不受影响。](detail.png)

从图 1 点许宁行的「退出」。取消或按 Esc 回到原行。「仅退出许宁」清除该登录、撤销 CLI 读写并停止其监听和续期，重登同一 UID 才能再看本地历史。若退出的是当前账号，桌面清空并等用户选账号，不自动切给另一人。只想停脚本可单独关闭「CLI 读写」，保留登录。

## 脚本怎样指定身份

**拟议语义，尚未实现或执行。** 以下均为合成标识。同一服务内，两个终端先分别开始监听，第三个终端让林舟发言，再从许宁的视角回读。

```text
weibo-im watch group:303 --as uid:101
weibo-im watch group:303 --as uid:202
weibo-im send --as uid:101 --key group:303 --text "好啊，每人挑一段想读给大家听的文字。"
weibo-im messages group:303 --as uid:202 --count 20
```

- **现状。** [`--server`][help] 选择服务地址。[发送命令][send]省略 `--account` 会先查当前账号，传入时仅声明预期身份，[服务校验][guard]不符就拒绝。若改成直接选账号，桌面为林舟时原本会被拦下的 `send --account uid:202` 就可能真的发出。
- **建议。** 只用单账号时保留原参数、输出和校验。添加第二个不同 UID 前提示迁移脚本，成功后无参监听停止并提示补参数，重启或只剩一人在线也不恢复默认。查看身份、会话、历史、搜索、图片、监听和发送均需 `--as`。旧 `--account` 只作单账号校验，两参数混用、漏填、重复指定或格式错均拒绝。旧 CLI 连多账号服务、带 `--as` 连旧服务都应提示升级，不回退到当前账号。
- **核对身份。** 先用 `whoami --as uid:202` 与面板核对。显式模式的表格、JSON、每行监听和发送回执均标实际 `accountId`，区分观察者与消息作者。许宁听到林舟发言时，观察账号仍是 `uid:202`。目标未知、过期、已退出或未开放时，报出所选 UID 和原因，非零退出，不改投。

**替代方案**是让无参脚本长期绑定首个账号，只有其他账号需要补参数。迁移成本更小，但同一条无参命令在不同电脑上可能由不同人发出，且当事人无法从脚本看出身份，建议统一要求指定账号。

## 隔离边界与异常

| 环节 | 拟议规则 |
| --- | --- |
| 添加、重登与续期 | [宿主][login]目前会替换旧登录并清理旧存储，[服务][session]只读一份登录。改按已核验 UID 保存独立登录和浏览器存储，启动保留所有有效引用。取消、重复添加或重登错人均不覆盖。每个账号独立续期，退出先使旧请求失效，迟到续期不得恢复登录。清理失败提示重试，禁止复用。 |
| 读取与监听 | [多页读取][pages]目前合并后只报末页账号，[监听][watch]按消息 ID 去重。每页、每轮、[图片代理][image]均绑定同一 UID 和登录批次。切换桌面账号时丢弃旧界面响应，脚本不换身份。账号不符则整次停止。沿用[历史分区][history]，按账号和会话隔离缓存、私有附件、搜索、未读、监听进度和去重。首轮只建基线，不承诺跨进程补发。旧版[无 UID 历史][legacy]归属不明时单独保留，禁止首个读者自动认领。 |
| 权限与发送 | [本机服务][local]并不凭 UID 授权。桌面专用请求须有宿主验证，服务逐次检查脚本权限，禁止借旧接口绕过开关。引用、上传和批次每项提交前复核账号、会话及权限。离线或限流只影响本账号，显式在线操作报错，不拿缓存冒充新消息。已提交但[回执不明][receipt]时停下并提示核对，不自动重发。 |

不做多实例、聚合收件箱、跨账号助手上下文或凭据导出。关闭 CLI 只限制服务入口，不承诺隔离拥有本机文件权限的程序。

## 怎样算通过

以下均待验。macOS、Windows 各用同一候选版本、一个服务和两个授权测试账号，先验读，再单独获准验发。

1. 从单账号升级，原调用仍可用。取消添加不改变现状。添加第二人后重启，两个登录保留。桌面反复切换，两个监听对同群同一条新消息各输出一次，分页与私有图片各归其主，读历史不改另一方未读，归属不明的旧历史对两人均不可见。小窗下能核对 UID、切换和取消。
2. 验证两人各自续期，再分别模拟许宁断网、限流、过期、关 CLI 和退出。林舟持续可用，许宁的监听明确报错。同一人重登可读原历史，误选林舟须中止。退出后迟到的续期和重启均不能恢复登录。用合成上游核对漏参、错号或旧 CLI 的发送提交数均为零，上传后退出不再发消息，回执不明不重试。
3. 林舟从 CLI 向测试群发一条，许宁同步监听、独立回读并在官方收件端核对，再交换角色。分别记发件身份、服务受理和对端可见性，仅本机回显不算通过。若双登录互相挤出、权限或存储无法隔离，保留单账号模式。

## 证据与未知

- **既有实测。** [Android 16.11.2][mobile]经「我 → 设置 → 账号管理 → 添加账号」保留了原账号。[官方 WebIM][web]的两人使用独立浏览器配置。同一配置能否共存、独立续期和单独退出仍未知，两份记录均未证明单服务并行收发。
- **文档线索。** [GitHub CLI](https://cli.github.com/manual/gh_auth_switch) 切换主机的活动账号，[AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-files.html#cli-configure-files-using-profiles) 可逐条指定配置。借鉴后者，另设 `--as` 保住旧校验语义。
- **本轮静态核对。** 2026-12-23 查阅原单（无评论）、[前期预研][research]、[桌面布局][layout]、[账号入口][entry]和[明亮主题][theme]。本轮未登录，未运行产品或命令示例。[静态源稿](design.html)以 1280 × 840 打开，追加 `#logout` 查看图 2。

[help]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/cli/help.ts#L6-L80
[send]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/cli/commands/send.ts#L55-L75
[guard]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/weibo/mutation.ts#L12-L19
[login]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src-tauri/src/login.rs#L476-L550
[session]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/weibo/session.ts#L38-L78
[pages]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/cli/commands/messages.ts#L68-L104
[watch]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/cli/commands/watch.ts#L70-L114
[image]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/app/api/avatar/route.ts#L9-L19
[history]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/im/history.ts#L117-L133
[legacy]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/server/store/accounts.ts#L4-L12
[local]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/desktop-development.md#L37
[receipt]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/testing/2026-12-19-send-v2.1-acceptance.md#L25-L29
[mobile]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/testing/2026-12-10-quote-navigation.md#L56
[web]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/testing/2026-12-09-animated-media.md#L8-L12
[research]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/docs/product/research/history-accounts.md#L23-L43
[layout]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/WorkspacePanels.tsx#L11-L15
[entry]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/components/im/ConversationList.tsx#L317-L339
[theme]: https://github.com/someblue/weibo-im/blob/e6efce2c6e623c58641535b3ba6cd909c0b27fa0/src/app/globals.css#L68-L155

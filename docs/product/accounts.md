# 在一个桌面窗口使用多个微博账号

打开设置里的「微博账号」，点「添加账号」，在新窗口登录。已有账号各占一行，显示账号名、UID、登录状态和已绑定的本地别名。点「切换」只改变桌面正在看的账号，其他账号的终端监听继续运行。需要恢复登录时，在对应行点「重新登录」，扫码账号必须和这一行相同。

「退出登录」清除该号凭据，保留账号登记、别名和本地历史。退出当前号后请自行选择另一个账号。要移除登记，先退出，再运行 `weibo-im accounts remove --uid 101`。移除会释放别名，重新添加同一 UID 后才能重新使用该号历史。完全退出应用会中断所有监听。

## 终端选号

```sh
weibo-im accounts list
weibo-im accounts add
weibo-im profile bind a --uid 101
weibo-im whoami --profile a
weibo-im watch group:303 --uid 101
weibo-im messages group:303 --uid 202 --count 20
```

命令中的数字为示例。只登记一个账号可以省略选号。登记两个或更多账号时，即使只有一个在线，也须写 `--uid` 或 `--profile`。没有登记就先运行 `accounts add`。CLI 的添加、重登、退出、移除和别名修改需要本人在桌面确认。按 Esc 取消本次确认，后面的历史搜索保持打开。

### 脚本与 WeiboSupport 从 v1 升级

1. 暂停旧任务，同时升级应用和 CLI。用 `accounts list --json` 找到目标。长期任务明确写数字 UID。别名改绑后，新启动的任务会指向新主人。
2. `send --account uid:101` 原先检查桌面身份。若确实希望用 101 发送，改用 `send --uid 101`。旧提案中的 `--as` 不可用。发送前独立核对账号和会话。
3. `whoami contacts messages search watch image send like` 以及 `accounts login/logout` 适用同一选号规则。UID 为 1–20 位正整数，不能有前导零。`accounts remove` 和 `profile` 命令必须写数字 UID。命令行内不接受多次选号。
4. `accounts list` 表格列为 UID、NAME、PROFILE、LOGIN、ONLINE、DESKTOP，星号只代表桌面当前展示。JSON 的 accounts 数组每行含 `uid,name,profile,login,online,desktopCurrent`，未绑定别名为 null。登录状态为 signed_in、signed_out、expired 或 blocked，online 未知为 null。
5. 业务 JSON 顶层用 `uid` 字符串和 `profile` 替代 accountId。watch 首次在线取样后在 stderr 提示就绪，每条 NDJSON 都含 uid、profile、key、upstream 与消息字段。用 uid、key、id 联合去重。中断后用 messages 补查。senderId 是说话人。发送得到 accepted 只能证明上游接受，收到 unknown 要先核对原会话，禁止自动重发。
6. 退出码 0 成功，1 请求失败或结果不明，2 参数或选号错误，3 桌面服务不可用或版本不兼容，4 需重新登录。机器模式错误在 stderr 末行读取 error.code。多号漏选为 ACCOUNT_REQUIRED，已知过期为 SESSION_EXPIRED。旧 HTTP 入口返回 426，直连程序见[协议说明](../adr/0007-accounts.md)。

### 给一条群消息点赞

在本机读到这条群消息后，运行 `weibo-im like --key group:303 --message-id 456 --uid 101`。加 `--remove` 取消自己的赞。与桌面快捷点赞一样，只支持当前账号可以表态的群消息。未缓存、已撤回或仅有摘要的消息不能点赞。

命令会回读原消息，始终输出 JSON 回执。核对退出码 0、`ok`、`uid`、`conversationKey` 和 `messageId`。点赞成功时 `reactions` 里名为 `good` 的项带有 `selected: true`。取消时该标记消失。结果不明时先核对原消息，不要自动重试。脚本须先确认 health 声明 `like`，旧的 `/api/weibo/like` 仍拒绝外部直连。

### 管理别名

```sh
weibo-im profile bind a --uid 101
weibo-im profile rename a observer --uid 101
weibo-im profile rebind observer --from-uid 101 --uid 202
weibo-im profile unbind observer --uid 202
```

每个账号至多一个别名，每个别名只给一个账号。名称为 1–32 个小写英文字母、数字、短横线或下划线，以字母开头。保留 all、default、current、self、none、null、uid、profile、accounts、help、list。别名变更会停止相关旧任务，需核对后重新启动。

本机能连接服务的程序可使用已登录账号收发消息，请只运行可信脚本。

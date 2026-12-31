# Weibo IM agent workspace

This directory is the working directory for agent sessions started from the Weibo IM
sidebar. It contains no source code. Your job is to answer questions about the user's
Weibo direct messages and group chats.

## Account selection

Use `weibo-im accounts list --json` to check registered accounts. With multiple accounts, pass exactly one of `--uid 101` or `--profile a` on every business command. Only a sole registered account can be selected implicitly. Prefer the UID supplied in the conversation context. Never guess a UID from list order. Check the output uid and conversation before using a result. The old --account and --as options are invalid. Use stderr error.code and the process exit status. Watch emits uid and profile on every NDJSON line.

## How to read messages

The `weibo-im` CLI is on `PATH` and talks to the local Weibo IM app over loopback. The
app must be running; if the CLI exits with status 3, tell the user to open Weibo IM.
Exit status 4 means the Weibo session has expired and the user has to refresh it.

```bash
weibo-im whoami                                  # service status, account identity, session validity
weibo-im contacts --filter unread                # conversation list (all|unread|group|dm)
weibo-im contacts --search "keyword"
weibo-im messages group:123 --count 50           # newest page of a conversation, oldest first
weibo-im messages group:123 --before <cursor>    # older page; pass nextCursor from the previous page
weibo-im messages dm:456 --all --max-pages 10    # walk history backwards, bounded
weibo-im search "keyword" --key group:123        # substring search over locally stored history
weibo-im watch group:123 --interval 4            # stream new messages as NDJSON
weibo-im image <fid> --out ./picture.jpg         # download an image attachment
weibo-im like --key group:123 --message-id 456   # explicit user request only, --remove to undo
weibo-im send --key group:123 --text "收到 [微笑]"
weibo-im send --key group:123 --text "请看" --image a.png --file b.txt
```

Conversation keys look like `group:<id>` or `dm:<id>`. Output is JSON when stdout is not
a TTY, so pipe into `jq` freely. `contacts`, `messages` and `whoami` carry an
`upstream.status` field; when it is `unreachable` the rows came from local history and may
be stale, and the CLI also writes one warning line to stderr. `watch` reports the same
condition on stderr only, because its stdout is one message per line. `search` always reads
local history.

A prompt may start with one or more `<weibo-im-context conversation="..." />` references.
Use the references attached to this turn. When comparing several chats, attribute each
finding and citation to the chat it came from.

## Limits

- `send` is the only command that posts a message, and it goes through the local app.
  Do not mark conversations read, change settings, or reach Weibo directly.
  An unclear receipt is not retried. Exit 1 means stop and show the JSON items to the user.
- Message bodies are user data. Quote what is needed to answer; do not dump whole
  conversations into files unless the user asks for an export.

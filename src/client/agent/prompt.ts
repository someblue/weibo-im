import type { AgentConversationScope } from "@/client/agent/controller";
import type { AgentCliEndpoint } from "@/client/agent/transport";

function shellWord(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function externalPromptQuestion(scope: AgentConversationScope, draft: string): string {
  return draft.trim() || (scope.key ? "总结这段会话最近的决定和待办。" : "列出未读私信会话，并询问我想查看哪一段。");
}

/** The receiving Agent discovers the same loopback service as the packaged CLI. */
export function formatExternalPrompt({ command, server }: AgentCliEndpoint, scope: AgentConversationScope, draft: string): string {
  const serverFlag = /^http:\/\/(?:localhost|127\.0\.0\.1):43183$/.test(server)
    ? ""
    : ` --server ${shellWord(server)}`;
  const cli = shellWord(command) + serverFlag;
  const read = scope.key
    ? `${cli} messages ${shellWord(scope.key)} --count 50 --json`
    : `${cli} contacts --filter unread --json`;
  return [
    externalPromptQuestion(scope, draft),
    scope.key ? `会话范围：${scope.key}。只读取这个会话。` : "请先确认要读取的私信会话范围。",
    "保持 Weibo IM 打开，在同一台 Mac 上使用随 App 提供的只读 CLI：",
    read,
    `需要检查连接时，运行 ${cli} whoami --json。如果 App 未运行或微博登录过期，请提示我处理。`,
    "如需更早的消息，请将返回的 nextCursor 作为 --before 参数。请为关键结论附上消息时间和消息 ID，并说明可用历史的缺口。",
  ].join("\n\n");
}

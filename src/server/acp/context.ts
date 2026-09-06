import { listStoredContacts } from "@/server/store";
import { getServerSession } from "@/server/weibo/session";
import type { ConversationKey } from "@/types/api";
import type { WeiboContact } from "@/types/im";

/**
 * Context injection (ADR-0003 D7): the only thing added to a user message is the identity of
 * the conversation the user has open, as one tag plus one CLI hint. The name comes from the
 * contacts mirror in the store and is omitted when the store does not know the conversation;
 * message bodies never travel this way, the agent fetches them through the CLI.
 */
export function buildContextPrefix(conversationKey: ConversationKey): string {
  const kind = conversationKey.startsWith("group:") ? "group" : "dm";
  const name = lookupConversationName(conversationKey);
  const attributes = [`conversation="${escapeAttribute(conversationKey)}"`];
  if (name !== null) {
    attributes.push(`name="${escapeAttribute(name)}"`);
  }
  attributes.push(`kind="${kind}"`);
  return [
    `<weibo-im-context ${attributes.join(" ")} />`,
    `Fetch messages with \`weibo-im messages ${conversationKey}\`; see \`weibo-im --help\`.`,
  ].join("\n");
}

export function composePrompt(text: string, conversationKey: ConversationKey | null): string {
  if (conversationKey === null) {
    return text;
  }
  return `${buildContextPrefix(conversationKey)}\n${text}`;
}

function lookupConversationName(conversationKey: ConversationKey): string | null {
  const session = getServerSession();
  if (!session) {
    return null;
  }
  const row = listStoredContacts(session.accountId).find(
    (contact) => contact.conversationKey === conversationKey
  );
  if (!row) {
    return null;
  }
  try {
    const contact = JSON.parse(row.rawJson) as Partial<WeiboContact>;
    const name = contact.user?.screen_name ?? contact.user?.name;
    return typeof name === "string" && name.length > 0 ? name : null;
  } catch {
    return null;
  }
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

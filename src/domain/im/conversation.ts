import { WeiboContact, IMFilterType } from "@/types/im";

export function makeConversationKey(isGroup: boolean, id: string | number): string {
  return isGroup ? ("group:" + String(id)) : ("dm:" + String(id));
}

export function parseConversationKey(conversationKey: string): { isGroup: boolean; id: string } {
  const parts = conversationKey.split(":");
  const isGroup = parts[0] === "group";
  const id = parts.slice(1).join(":");
  return { isGroup, id };
}

export function getContactConversationKey(contact: WeiboContact): string {
  const isGroup = contact.user.type === 2;
  return makeConversationKey(isGroup, contact.user.id);
}

export function getConversationTestId(isGroup: boolean, id: string | number): string {
  return isGroup ? ("conversation-group-" + String(id)) : ("conversation-dm-" + String(id));
}

export function filterContacts(
  contacts: WeiboContact[],
  filter: IMFilterType,
  searchQuery: string
): WeiboContact[] {
  const trimmedQuery = searchQuery.trim().toLowerCase();

  return contacts.filter((contact) => {
    if (trimmedQuery.length > 0) {
      const contactName = (contact.user.name || contact.user.screen_name || "").toLowerCase();
      const messageText = (contact.message?.text || contact.message?.content || "").toLowerCase();
      const matchesName = contactName.includes(trimmedQuery);
      const matchesMessage = messageText.includes(trimmedQuery);
      if (!matchesName && !matchesMessage) {
        return false;
      }
    }

    if (filter === "unread") {
      return (contact.unread_count || 0) > 0 || Boolean(contact.hasMention);
    }
    if (filter === "group") {
      return contact.user.type === 2;
    }
    if (filter === "dm") {
      return contact.user.type === 1 || contact.user.type === undefined;
    }
    return true;
  });
}

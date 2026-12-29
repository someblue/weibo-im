import type { GroupMember } from "@/domain/im/group-mention";

export async function fetchGroupMembers(accountId: string, id: string, signal: AbortSignal): Promise<GroupMember[]> {
  const response = await fetch("/api/weibo/group-members?" + new URLSearchParams({ accountId, id }), { signal });
  const data = await response.json();
  if (!response.ok || data.accountId !== accountId || data.id !== id || !Array.isArray(data.members)) {
    throw new Error("暂时无法读取群成员");
  }
  return data.members;
}

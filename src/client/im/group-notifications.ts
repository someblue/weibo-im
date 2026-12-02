import type { GroupRules } from "@/domain/im/group-notifications";

function storageKey(account: string, key: string) {
  return `weibo-im:group-notifications:v1:${account}:${key}`;
}

export function savedRules(account: string, key: string): GroupRules | null {
  try {
    const raw = localStorage.getItem(storageKey(account, key));
    if (!raw) return null;
    const rules = JSON.parse(raw);
    return rules && ["all", "mute", "custom"].includes(rules.mode) &&
      typeof rules.special === "boolean" && typeof rules.redPackets === "boolean" &&
      typeof rules.keyword === "string" && Array.isArray(rules.members) &&
      rules.members.every((m: GroupRules["members"][number]) => m && typeof m.id === "string" &&
        typeof m.name === "string" && typeof m.avatar === "string") ? rules : null;
  } catch { return null; }
}

export function storeRules(account: string, key: string, rules: GroupRules) {
  localStorage.setItem(storageKey(account, key), JSON.stringify(rules));
}

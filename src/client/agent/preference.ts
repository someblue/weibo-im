import type { AgentDraftSession } from "./controller";

const key = (account: string) => `weibo-im.agent-selection.v1.${account}`;

export function savedSelection(account?: string): AgentDraftSession | null {
  if (!account) return null;
  try {
    const { agentId, model, effort } = JSON.parse(localStorage.getItem(key(account)) ?? "null");
    if (typeof agentId !== "string" || !agentId || ![model, effort].every(value =>
      value === null || (typeof value === "string" && value.trim() && value.length <= 200))) return null;
    return { agentId: agentId as AgentDraftSession["agentId"], model, effort };
  } catch {
    return null;
  }
}

export function saveSelection(account: string | undefined, selection: AgentDraftSession) {
  if (!account) return;
  try {
    localStorage.setItem(key(account), JSON.stringify(selection));
  } catch {
    // Storage may be disabled. A successful turn must never be resubmitted as a result.
  }
}

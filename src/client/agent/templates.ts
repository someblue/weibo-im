export interface AgentTemplate {
  id: string;
  title: string;
  prompt: string;
}

export const defaultTemplates: AgentTemplate[] = [
  { id: "summary", title: "总结聊天", prompt: "群里最近讨论了哪些核心议题？梳理各方的主要观点，并附上关键发言。" },
  { id: "todo", title: "提取待办", prompt: "这段聊天有哪些待办？列出事项、负责人和截止时间。" },
  { id: "search", title: "查找消息", prompt: "帮我找这段聊天里关于「」的消息。" },
];
export const templateLimit = 20;
export const titleLimit = 12;
export const promptLimit = 2000;

const graphemes = new Intl.Segmenter("zh", { granularity: "grapheme" });
function field(raw: string, label: string, limit: number) {
  const value = raw.trim().replace(/\r\n?/g, "\n").normalize("NFC");
  const count = Array.from(graphemes.segment(value), () => 1).length;
  const error = !/[^\s\p{C}\p{M}\p{Default_Ignorable_Code_Point}\u2800]/u.test(value) ? "请填写" + label
    : count > limit ? `超出 ${count - limit} 字` : "";
  return { value, count, error };
}

export function checkTemplate(items: AgentTemplate[], title: string, prompt: string) {
  const name = field(title, "标题", titleLimit);
  const text = field(prompt, "提问内容", promptLimit);
  if (/[\n\u2028\u2029]/.test(name.value)) name.error = "标题只能写一行";
  if (items.some(item => item.title === name.value)) name.error = "已有同名模板，请换个标题。";
  const same = items.find(item => item.prompt === text.value);
  if (same) text.error = `这段提问已保存为『${same.title}』。`;
  return { name, text, valid: !name.error && !text.error && items.length < templateLimit };
}

export function planRestore(items: AgentTemplate[]) {
  const missing = defaultTemplates.filter(d => !items.some(item => item.id === d.id));
  const conflicts = missing.flatMap(d => items
    .filter(item => item.title === d.title || item.prompt === d.prompt)
    .map(item => `『${d.title}』与『${item.title}』${item.title === d.title ? "重名" : "提问内容相同"}，请先处理冲突。`));
  const excess = items.length + missing.length - templateLimit;
  if (excess > 0) conflicts.push(`请先腾出 ${excess} 个位置。`);
  return { missing, conflicts };
}

// Keep absent, deliberately empty and unreadable preferences distinct.
export type TemplateState =
  | { status: "ready"; raw: string | null; items: AgentTemplate[] }
  | { status: "damaged"; raw: string }
  | { status: "unavailable" };

const key = (accountId: string) => "weibo-im:agent-templates:v1:" + accountId;

function parseTemplates(value: unknown): AgentTemplate[] | null {
  if (!Array.isArray(value) || value.length > templateLimit) return null;
  const items: AgentTemplate[] = [];
  for (const item of value) {
    if (!item || typeof item.id !== "string" || !item.id.trim() || items.some(t => t.id === item.id)
      || typeof item.title !== "string" || typeof item.prompt !== "string") return null;
    const { name, text, valid } = checkTemplate(items, item.title, item.prompt);
    const builtIn = defaultTemplates.find(t => t.id === item.id);
    if (!valid || name.value !== item.title || text.value !== item.prompt
      || (builtIn && (item.title !== builtIn.title || item.prompt !== builtIn.prompt))) return null;
    items.push({ id: item.id, title: item.title, prompt: item.prompt });
  }
  return items;
}

export function readTemplates(accountId: string): TemplateState {
  let raw;
  try {
    raw = localStorage.getItem(key(accountId));
  } catch {
    return { status: "unavailable" };
  }
  if (raw === null) return { status: "ready", raw, items: defaultTemplates };
  try {
    const items = parseTemplates(JSON.parse(raw));
    if (items) return { status: "ready", raw, items };
  } catch { /* A damaged record needs explicit confirmation before reset. */ }
  return { status: "damaged", raw };
}

export function writeTemplates(accountId: string, previous: TemplateState, items: AgentTemplate[]) {
  try {
    if (previous.status === "unavailable" || localStorage.getItem(key(accountId)) !== previous.raw) {
      return { status: "changed" } as const;
    }
    const raw = JSON.stringify(items);
    localStorage.setItem(key(accountId), raw);
    return { status: "ready", raw, items } as const;
  } catch {
    return { status: "failed" } as const;
  }
}

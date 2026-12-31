import Image from "next/image";

// Use the stable ACP id even when an adapter is offline and the display name is missing.
const brands = {
  claude: "claude", codex: "codex", antigravity: "antigravity", "grok-build": "grok",
  amp: "amp", cline: "cline", kilo: "kilocode", "pi-acp": "pi", cursor: "cursor",
  opencode: "opencode", gemini: "gemini", "github-copilot-cli": "githubcopilot",
  kiro: "kiro", goose: "goose", "qwen-code": "qwen", kimi: "kimi", "mistral-vibe": "mistral",
  trae: "trae", "codebuddy-code": "codebuddy", "qoder-cn": "qoder", qoder: "qoder",
  "deepseek-harness": "deepseek",
} as const;

const aliases = new Map<string, string>([
  ...Object.entries(brands),
  ["claude-code", "claude"], ["google-antigravity", "antigravity"], ["github-copilot", "githubcopilot"],
  ["copilot", "githubcopilot"], ["google-gemini", "gemini"], ["kimi-code", "kimi"],
  ["kilo-code", "kilocode"], ["openai", "openai"], ["anthropic", "anthropic"],
  ["deepseek", "deepseek"], ["qwen", "qwen"], ["mistral", "mistral"], ["codebuddy", "codebuddy"],
]);

export function AgentIcon({ id, name }: { id?: string | null; name: string }) {
  const slug = id?.replace(/^custom-detected-/, "");
  const label = name.trim().toLowerCase().replace(/\s+cli$/, "").replace(/\s+/g, "-");
  const brand = (slug && aliases.get(slug)) || aliases.get(label);
  if (!brand) {
    return <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-md border border-border bg-card text-2xs font-semibold text-secondary-foreground">
      {Array.from(name.trim())[0]?.toUpperCase() ?? "?"}
    </span>;
  }
  return <Image alt="" aria-hidden unoptimized src={`/agent-brands/${brand}.svg`} width={20} height={20}
    className="size-5 shrink-0 object-contain" />;
}

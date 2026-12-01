import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LocalAgentProfile } from "./profiles";

interface StdioAgent {
  slug: string;
  name: string;
  executable: string;
  args: readonly string[];
  macHomeBin?: string;
}

// Cursor's official installer exposes both agent and cursor-agent. Only the distinct
// executable name is suitable for discovery, since other software can also install agent.
const STDIO_AGENTS: readonly StdioAgent[] = [
  { slug: "cursor", name: "Cursor", executable: "cursor-agent", args: ["acp"], macHomeBin: ".local/bin" },
  { slug: "opencode", name: "OpenCode", executable: "opencode", args: ["acp"], macHomeBin: ".opencode/bin" },
  { slug: "gemini", name: "Gemini CLI", executable: "gemini", args: ["--acp"] },
  { slug: "github-copilot-cli", name: "GitHub Copilot CLI", executable: "copilot", args: ["--acp", "--stdio"] },
  { slug: "kiro", name: "Kiro CLI", executable: "kiro-cli", args: ["acp"], macHomeBin: ".local/bin" },
  { slug: "goose", name: "Goose", executable: "goose", args: ["acp"], macHomeBin: ".local/bin" },
  { slug: "qwen-code", name: "Qwen Code", executable: "qwen", args: ["--acp"] },
  { slug: "kimi", name: "Kimi Code", executable: "kimi", args: ["acp"], macHomeBin: ".local/bin" },
  { slug: "mistral-vibe", name: "Mistral Vibe", executable: "vibe-acp", args: [] },
];

interface DiscoveryEnvironment {
  searchPath?: string;
  homeDirectory?: string;
  platform?: NodeJS.Platform;
}

function isExecutableFile(filename: string): boolean {
  try {
    if (!fs.statSync(filename, { throwIfNoEntry: false })?.isFile()) return false;
    fs.accessSync(filename, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Resolves known local ACP commands without starting them or using an installer. */
export function discoverLocalAgents({
  searchPath = process.env.PATH ?? "",
  homeDirectory = os.homedir(),
  platform = process.platform,
}: DiscoveryEnvironment = {}): LocalAgentProfile[] {
  const pathDirectories = searchPath.split(path.delimiter).filter(path.isAbsolute);
  const agents: LocalAgentProfile[] = [];

  for (const entry of STDIO_AGENTS) {
    const directories = new Set(pathDirectories);
    if (platform === "darwin") {
      if (entry.macHomeBin && path.isAbsolute(homeDirectory)) {
        directories.add(path.join(homeDirectory, entry.macHomeBin));
      }
      directories.add("/opt/homebrew/bin");
      directories.add("/usr/local/bin");
    }
    for (const directory of directories) {
      const command = path.join(directory, entry.executable);
      if (!isExecutableFile(command)) continue;
      agents.push({
        id: `custom-detected-${entry.slug}`,
        name: entry.name,
        command,
        args: [...entry.args],
        env: {},
        version: "local",
      });
      break;
    }
  }

  return agents;
}

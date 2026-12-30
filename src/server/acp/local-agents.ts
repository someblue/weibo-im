import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deepSeekCandidates } from "./deepseek";
import { windowsAgentPath } from "./windows-environment";
import { acpGlobals } from "./globals";
import type { LocalAgentProfile } from "./profiles";

interface StdioAgent {
  slug: string;
  legacyId?: "claude" | "codex";
  name: string;
  executable: string;
  args: readonly string[];
  macHomeBin?: string;
}

const deepSeek = { slug: "deepseek-harness", name: "DeepSeek Harness", executable: "dsh", args: ["--profile", "acp"] } as const;
export const DEEPSEEK_ID = `custom-detected-${deepSeek.slug}` as const;

// Cursor's official installer exposes both agent and cursor-agent. Only the distinct
// executable name is suitable for discovery, since other software can also install agent.
const STDIO_AGENTS: readonly StdioAgent[] = [
  // Keep the stored session IDs when the user supplies the corresponding ACP executable.
  { slug: "claude", legacyId: "claude", name: "Claude Code", executable: "claude-agent-acp", args: [] },
  { slug: "codex", legacyId: "codex", name: "Codex", executable: "codex-acp", args: [] },
  { slug: "antigravity", name: "Google Antigravity", executable: "agy", args: ["acp"], macHomeBin: ".local/bin" },
  { slug: "grok-build", name: "Grok Build", executable: "grok", args: ["agent", "stdio"], macHomeBin: ".grok/bin" },
  { slug: "amp", name: "Amp", executable: "amp-acp", args: [] },
  { slug: "cline", name: "Cline", executable: "cline", args: ["--acp"] },
  { slug: "kilo", name: "Kilo", executable: "kilo", args: ["acp"] },
  { slug: "pi-acp", name: "pi ACP", executable: "pi-acp", args: [] },
  { slug: "cursor", name: "Cursor", executable: "cursor-agent", args: ["acp"], macHomeBin: ".local/bin" },
  { slug: "opencode", name: "OpenCode", executable: "opencode", args: ["acp"], macHomeBin: ".opencode/bin" },
  { slug: "gemini", name: "Gemini CLI", executable: "gemini", args: ["--acp"] },
  { slug: "github-copilot-cli", name: "GitHub Copilot CLI", executable: "copilot", args: ["--acp", "--stdio"] },
  { slug: "kiro", name: "Kiro CLI", executable: "kiro-cli", args: ["acp"], macHomeBin: ".local/bin" },
  { slug: "goose", name: "Goose", executable: "goose", args: ["acp"], macHomeBin: ".local/bin" },
  { slug: "qwen-code", name: "Qwen Code", executable: "qwen", args: ["--acp"] },
  { slug: "kimi", name: "Kimi Code", executable: "kimi", args: ["acp"], macHomeBin: ".local/bin" },
  { slug: "mistral-vibe", name: "Mistral Vibe", executable: "vibe-acp", args: [] },
  { slug: "trae", name: "TRAE CLI", executable: "traecli", args: ["acp", "serve"], macHomeBin: ".local/bin" },
  { slug: "codebuddy-code", name: "CodeBuddy Code", executable: "codebuddy", args: ["--acp"] },
  { slug: "qoder-cn", name: "Qoder CN CLI", executable: "qodercn", args: ["--acp"] },
  { slug: "qoder", name: "Qoder CLI", executable: "qoder", args: ["--acp"] },
  deepSeek,
];

interface DiscoveryEnvironment {
  searchPath?: string;
  homeDirectory?: string;
  platform?: NodeJS.Platform;
  applicationDirectories?: readonly string[];
  macSystemDirectories?: readonly string[];
  bridgeDirectory?: string;
}

function isAccessibleFile(filename: string, mode: number): boolean {
  try {
    if (!fs.statSync(filename, { throwIfNoEntry: false })?.isFile()) return false;
    fs.accessSync(filename, mode);
    return true;
  } catch {
    return false;
  }
}

function copilotStub(file: string): boolean {
  try {
    const real = fs.realpathSync(file);
    if ([file, real].some(name => /(?:^|[\\/])copilot-shim[\\/]/i.test(name))) return true;
    const size = fs.statSync(real).size;
    if (!size) return true;
    if (size > 65536) return false;
    const text = fs.readFileSync(real, "utf8");
    return /GitHub Copilot CLI was not found|Run copilot in a terminal to install it|\bgh\s+copilot\b|\bnpx\s+(?:-y\s+)?@github\/copilot\b/i.test(text);
  } catch {
    return true;
  }
}

// npm installs Node CLIs as .cmd launchers. Resolve their package entry point without a shell.
function windowsNodeEntry(directory: string, executable: string): string | undefined {
  try {
    const shim = path.join(directory, executable + ".cmd");
    const stat = fs.statSync(shim, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 16384) return undefined;
    const match = /"%(?:dp0%|~dp0)[\\/]?(node_modules[\\/][^"%\r\n]+\.(?:cjs|mjs|js))"\s+%\*/i.exec(fs.readFileSync(shim, "utf8"));
    if (!match) return undefined;
    const modules = path.join(directory, "node_modules");
    const script = path.resolve(directory, ...match[1].split(/[\\/]/));
    if (!script.startsWith(modules + path.sep) || !isAccessibleFile(script, fs.constants.R_OK)) return undefined;
    return script;
  } catch {
    return undefined;
  }
}

// Match only the two npm global layouts used by the shipped bridges. Never run the shim.
function windowsNpmCli(directory: string, id: "claude" | "codex"): string | undefined {
  const target = id === "claude"
    ? "node_modules/@anthropic-ai/claude-code/bin/claude.exe"
    : "node_modules/@openai/codex/bin/codex.js";
  try {
    const shim = path.join(directory, id + ".cmd");
    const stat = fs.statSync(shim, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 16384) return undefined;
    const line = fs.readFileSync(shim, "utf8").trimEnd().split(/\r?\n/).at(-1) ?? "";
    const invocation = id === "claude"
      ? /^\s*@?"%(?:dp0%|~dp0)[\\/]?([^"]+)"\s+%\*$/i
      : /(?:^|&\s*)"%_prog%"\s+"%(?:dp0%|~dp0)[\\/]?([^"]+)"\s+%\*$/i;
    if (invocation.exec(line)?.[1].replaceAll("\\", "/").toLowerCase() !== target) return undefined;
    const cli = path.join(directory, target);
    if (!isAccessibleFile(cli, id === "claude" ? fs.constants.X_OK : fs.constants.R_OK)) return undefined;
    const expected = path.join(fs.realpathSync(directory), target);
    if (!fs.statSync(cli).size || path.relative(expected, fs.realpathSync(cli)) !== "") return undefined;
    return cli;
  } catch {
    return undefined;
  }
}

/** Resolves known local ACP commands without starting them or using an installer. */
export function discoverLocalAgents({
  searchPath = windowsAgentPath(),
  homeDirectory = os.homedir(),
  platform = process.platform,
  applicationDirectories = platform === "win32" ? [
    acpGlobals().windows?.desktop ?? "",
    path.join(process.env.LOCALAPPDATA ?? "", "Programs", "DeepSeek Harness"),
    path.join(process.env.ProgramFiles ?? "", "DeepSeek Harness"),
  ] : ["/Applications", path.join(homeDirectory, "Applications")],
  macSystemDirectories = ["/opt/homebrew/bin", "/usr/local/bin"],
  bridgeDirectory = process.env.WEIBO_IM_BRIDGE_DIR ?? path.join(process.cwd(), "dist", "acp"),
}: DiscoveryEnvironment = {}): LocalAgentProfile[] {
  const pathDirectories = searchPath.split(path.delimiter).filter(path.isAbsolute);
  if (platform === "win32" && process.env.APPDATA && path.isAbsolute(process.env.APPDATA)) {
    pathDirectories.push(path.join(process.env.APPDATA, "npm"));
  }
  const common = new Set(pathDirectories);
  if (platform === "darwin") common.add(path.join(homeDirectory, ".local/bin"));
  const macDirectories = platform === "darwin" ? macSystemDirectories.filter(path.isAbsolute) : [];
  const agents: LocalAgentProfile[] = [];

  for (const entry of STDIO_AGENTS) {
    const directories = new Set(common);
    if (platform === "darwin") {
      if (entry.macHomeBin && path.isAbsolute(homeDirectory)) {
        directories.add(path.join(homeDirectory, entry.macHomeBin));
      }
      for (const directory of macDirectories) directories.add(directory);
    }
    if (entry === deepSeek) {
      for (const launch of deepSeekCandidates(directories, platform, applicationDirectories)) {
        agents.push({ ...launch, id: DEEPSEEK_ID, name: entry.name, args: [...launch.args, ...entry.args] });
      }
      continue;
    }
    if (entry.executable === "copilot") {
      // A launcher earlier on PATH must not mask a real npm or native install.
      for (const directory of directories) {
        const native = path.join(directory, platform === "win32" ? "copilot.exe" : "copilot");
        const script = platform === "win32" ? windowsNodeEntry(directory, "copilot") : undefined;
        for (const file of [native, script]) {
          if (!file || !isAccessibleFile(file, file === native ? fs.constants.X_OK : fs.constants.R_OK) || copilotStub(file)) continue;
          agents.push({ id: "custom-detected-github-copilot-cli", name: entry.name,
            command: file === native ? native : process.execPath,
            args: file === native ? [...entry.args] : [file, ...entry.args], env: {}, version: "local" });
        }
      }
      continue;
    }
    let command: string | undefined;
    let nodeEntry: string | undefined;
    for (const directory of directories) {
      const candidate = path.join(directory, platform === "win32" ? `${entry.executable}.exe` : entry.executable);
      if (isAccessibleFile(candidate, fs.constants.X_OK)) {
        command = candidate;
        break;
      }
      if (platform === "win32") {
        nodeEntry = windowsNodeEntry(directory, entry.executable);
        if (nodeEntry) {
          command = process.execPath;
          break;
        }
      }
    }
    const env: Record<string, string> = {};
    if (!command && entry.legacyId) {
      const id = entry.legacyId;
      const bridge = path.join(bridgeDirectory, id + ".mjs");
      const candidates = [...directories].map(directory => path.join(directory, platform === "win32" ? id + ".exe" : id));
      if (platform === "darwin" && id === "codex") {
        candidates.push(...applicationDirectories.map(directory => path.join(directory, "Codex.app/Contents/Resources/codex")));
      }
      if (!isAccessibleFile(bridge, fs.constants.R_OK)) continue;
      let cli = candidates.find(filename => isAccessibleFile(filename, fs.constants.X_OK));
      let variable = id === "codex" ? "CODEX_PATH" : "CLAUDE_CODE_EXECUTABLE";
      if (!cli && platform === "win32") {
        if (id === "codex") variable = "WEIBO_IM_CODEX_NODE_ENTRY";
        for (const directory of directories) {
          cli = windowsNpmCli(directory, id);
          if (cli) break;
        }
      }
      if (!cli) continue;
      command = process.execPath;
      nodeEntry = bridge;
      env[variable] = cli;
    }
    if (!command) continue;
    agents.push({
      id: entry.legacyId ?? `custom-detected-${entry.slug}`,
      name: entry.name,
      command,
      args: nodeEntry ? [nodeEntry, ...entry.args] : [...entry.args],
      env,
      version: "local",
    });
  }

  return agents;
}

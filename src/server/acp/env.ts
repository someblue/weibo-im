import fs from "node:fs";
import path from "node:path";
import { acpGlobals } from "./globals";

/**
 * Filesystem and environment wiring for adapter processes (ADR-0003 D7, D8).
 *
 * Paths derive from `process.cwd()` in development, which is the repository root under
 * `next dev`, `next build` and vitest. The packaged app overrides every location through the
 * environment variables below, because its working directory is the data directory.
 */

/** Variables that must never reach an adapter: the agent can read its own environment. */
const SECRET_VARIABLES = ["WEIBO_COOKIE", "WEIBO_SESSION_FILE", "WEIBO_IM_DB"] as const;

const AGENTS_FILE = "AGENTS.md";
const CLAUDE_FILE = "CLAUDE.md";

export function resolveDataDirectory(): string {
  const configured = process.env.WEIBO_IM_DATA_DIR?.trim();
  return configured && configured.length > 0 ? configured : path.join(process.cwd(), ".local");
}

export function resolveAgentWorkspace(): string {
  return path.join(resolveDataDirectory(), "agent");
}

/** The bundled `AGENTS.md`; `WEIBO_IM_AGENTS_TEMPLATE` lets the packaged app point at its copy. */
export function resolveAgentsTemplatePath(): string {
  const configured = process.env.WEIBO_IM_AGENTS_TEMPLATE?.trim();
  if (configured && configured.length > 0) {
    return configured;
  }
  return path.join(process.cwd(), "resources", "agent-workspace", AGENTS_FILE);
}

/** Directory holding the `weibo-im` shim; `WEIBO_IM_CLI_DIR` wins, development falls back to `dist/cli`. */
export function resolveCliDirectory(): string {
  const configured = process.env.WEIBO_IM_CLI_DIR?.trim();
  if (configured && configured.length > 0) {
    return configured;
  }
  return path.join(process.cwd(), "dist", "cli");
}

/** Loopback origin handed to the CLI inside agent processes. */
export function resolveServerUrl(): string {
  const configured = process.env.WEIBO_IM_SERVER?.trim();
  if (configured && configured.length > 0) {
    return configured;
  }
  const port = process.env.PORT?.trim();
  return `http://127.0.0.1:${port && /^\d{1,5}$/.test(port) ? port : "3000"}`;
}

/**
 * Writes the workspace once per server process: `AGENTS.md` is always overwritten from the
 * template so an upgraded app never runs against stale instructions, and `CLAUDE.md` is a
 * relative symlink to it (a copy on filesystems that refuse symlinks).
 */
export function ensureAgentWorkspace(): string {
  const workspace = resolveAgentWorkspace();
  const globals = acpGlobals();
  if (globals.preparedWorkspace === workspace) {
    return workspace;
  }
  fs.mkdirSync(workspace, { recursive: true });
  // The template location is runtime configuration; bundler tracing cannot pin it down.
  const template = fs.readFileSync(/* turbopackIgnore: true */ resolveAgentsTemplatePath(), "utf8");
  fs.writeFileSync(path.join(workspace, AGENTS_FILE), template, "utf8");
  linkClaudeInstructions(workspace);
  globals.preparedWorkspace = workspace;
  return workspace;
}

function linkClaudeInstructions(workspace: string): void {
  const linkPath = path.join(workspace, CLAUDE_FILE);
  try {
    const existing = fs.lstatSync(linkPath);
    if (existing.isSymbolicLink() && fs.readlinkSync(linkPath) === AGENTS_FILE) {
      return;
    }
    fs.rmSync(linkPath, { force: true, recursive: false });
  } catch {
    // Nothing to replace.
  }
  try {
    fs.symlinkSync(AGENTS_FILE, linkPath);
  } catch {
    fs.copyFileSync(path.join(workspace, AGENTS_FILE), linkPath);
  }
}

/**
 * Environment for an adapter process: the server's own environment (already the captured login
 * shell environment under the desktop app), the CLI directory prepended to `PATH`, the loopback
 * origin and data directory the CLI discovers, and the adapter-specific extras. Secrets that
 * only the server may hold are removed.
 */
export function buildChildEnvironment(extra: Record<string, string>): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...process.env };
  for (const name of SECRET_VARIABLES) {
    delete environment[name];
  }
  const cliDirectory = resolveCliDirectory();
  const currentPath = environment.PATH;
  environment.PATH =
    currentPath && currentPath.length > 0
      ? `${cliDirectory}${path.delimiter}${currentPath}`
      : cliDirectory;
  environment.WEIBO_IM_SERVER = resolveServerUrl();
  environment.WEIBO_IM_DATA_DIR = resolveDataDirectory();
  for (const [name, value] of Object.entries(extra)) {
    environment[name] = value;
  }
  return environment;
}

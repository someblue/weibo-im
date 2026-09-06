import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { AgentId } from "@/types/agent";
import { AgentUnavailableError } from "./errors";

/**
 * The two adapters this app ships (ADR-0003 D7). Both are Node programs, so they run under the
 * same Node binary as the server, which is the bundled one inside the desktop app.
 */
export interface AdapterSpec {
  id: AgentId;
  name: string;
  packageName: string;
  /** Entry point relative to the package root; the `bin` target of the package. */
  entry: string;
  /** ACP mode id the session is switched to after creation. */
  fullAccessModeId: string;
  /** Extra environment for the adapter process. */
  extraEnv: Record<string, string>;
}

export const ADAPTERS: readonly AdapterSpec[] = [
  {
    id: "claude",
    name: "Claude Code",
    packageName: "@agentclientprotocol/claude-agent-acp",
    entry: "dist/index.js",
    fullAccessModeId: "bypassPermissions",
    extraEnv: {},
  },
  {
    id: "codex",
    name: "Codex",
    packageName: "@agentclientprotocol/codex-acp",
    entry: "dist/index.js",
    fullAccessModeId: "agent-full-access",
    // The adapter reads this at startup, so the session starts in full access even before
    // `session/set_config_option` confirms it.
    extraEnv: { INITIAL_AGENT_MODE: "agent-full-access" },
  },
];

export interface ResolvedAdapter extends AdapterSpec {
  packageRoot: string;
  entryPath: string;
  version: string;
  source: "adapter-root" | "node-resolution";
}

export function getAdapterSpec(agentId: string): AdapterSpec | null {
  return ADAPTERS.find((spec) => spec.id === agentId) ?? null;
}

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === "string" && getAdapterSpec(value) !== null;
}

/**
 * Locates the adapter package. `WEIBO_IM_ADAPTER_ROOT` (the packaged `runtime/adapters`
 * tree) is authoritative when set; otherwise the package resolves from the repository's own
 * `node_modules`, anchored at the working directory rather than at a bundled chunk path.
 */
export function resolveAdapter(spec: AdapterSpec): ResolvedAdapter {
  const adapterRoot = process.env.WEIBO_IM_ADAPTER_ROOT?.trim();
  if (adapterRoot && adapterRoot.length > 0) {
    const packageRoot = path.join(adapterRoot, "node_modules", ...spec.packageName.split("/"));
    return describePackage(spec, packageRoot, "adapter-root");
  }

  const localRequire = createRequire(path.join(process.cwd(), "package.json"));
  let manifestPath: string;
  try {
    manifestPath = localRequire.resolve(`${spec.packageName}/package.json`);
  } catch {
    throw new AgentUnavailableError(`${spec.name} adapter package is not installed`);
  }
  return describePackage(spec, path.dirname(manifestPath), "node-resolution");
}

function describePackage(
  spec: AdapterSpec,
  packageRoot: string,
  source: ResolvedAdapter["source"]
): ResolvedAdapter {
  const manifestPath = path.join(packageRoot, "package.json");
  let manifest: { version?: unknown };
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { version?: unknown };
  } catch {
    throw new AgentUnavailableError(`${spec.name} adapter package was not found`);
  }
  const entryPath = path.join(packageRoot, spec.entry);
  if (!fs.existsSync(entryPath)) {
    throw new AgentUnavailableError(`${spec.name} adapter entry point is missing`);
  }
  return {
    ...spec,
    packageRoot,
    entryPath,
    version: typeof manifest.version === "string" ? manifest.version : "unknown",
    source,
  };
}

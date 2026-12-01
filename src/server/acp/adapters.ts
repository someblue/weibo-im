import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { AgentId } from "@/types/agent";
import { findNewerInstalledCodex } from "./codex-runtime";
import { AgentUnavailableError } from "./errors";
import { discoverLocalAgents } from "./local-agents";
import { isProfileId, readLocalAgentProfiles, type LocalAgentProfile } from "./profiles";

/**
 * The two adapters this app ships (ADR-0003 D7). Both are Node programs, so they run under the
 * same Node binary as the server, which is the bundled one inside the desktop app.
 */
interface BuiltinAdapterSpec {
  source: "builtin";
  id: "claude" | "codex";
  name: string;
  packageName: string;
  /** Entry point relative to the package root; the `bin` target of the package. */
  entry: string;
  /** ACP mode id the session is switched to after creation. */
  fullAccessModeId: string;
  /** Extra environment for the adapter process. */
  extraEnv: Record<string, string>;
}

interface LocalAdapterSpec extends LocalAgentProfile {
  source: "custom" | "registry" | "detected";
}

export type AdapterSpec = BuiltinAdapterSpec | LocalAdapterSpec;

export const ADAPTERS: readonly BuiltinAdapterSpec[] = [
  {
    source: "builtin",
    id: "claude",
    name: "Claude Code",
    packageName: "@agentclientprotocol/claude-agent-acp",
    entry: "dist/index.js",
    fullAccessModeId: "bypassPermissions",
    extraEnv: {},
  },
  {
    source: "builtin",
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

interface LaunchConfiguration {
  id: AgentId;
  name: string;
  command: string;
  args: readonly string[];
  extraEnv: Record<string, string>;
  version: string;
  runtimeVersion?: string;
}

export type ResolvedAdapter = LaunchConfiguration & (
  | { source: "builtin"; fullAccessModeId: string }
  | { source: "custom" | "registry" | "detected" }
);

export function listAdapterSpecs(): AdapterSpec[] {
  const profiles = readLocalAgentProfiles();
  const builtins = ADAPTERS.map((spec) => {
    if (spec.id !== "codex" || !profiles.codexPath) return spec;
    return { ...spec, extraEnv: { ...spec.extraEnv, CODEX_PATH: profiles.codexPath } };
  });
  const registeredNames = new Set(profiles.agents.map((profile) => profile.name.toLowerCase()));
  return [
    ...builtins,
    ...profiles.agents.map((profile): LocalAdapterSpec => ({
      ...profile,
      source: profile.id.startsWith("registry-") ? "registry" : "custom",
    })),
    ...discoverLocalAgents()
      .filter((profile) => !registeredNames.has(profile.name.toLowerCase()) &&
        !profiles.agents.some((registered) => registered.id === profile.id))
      .map((profile): LocalAdapterSpec => ({ ...profile, source: "detected" })),
  ];
}

export function getAdapterSpec(agentId: string): AdapterSpec | null {
  return listAdapterSpecs().find((spec) => spec.id === agentId) ?? null;
}

export function isAgentId(value: unknown): value is AgentId {
  return value === "claude" || value === "codex" || isProfileId(value);
}

export function resolutionFingerprint(adapter: ResolvedAdapter): string {
  const observedPath = adapter.extraEnv.CODEX_PATH ?? adapter.command;
  let observed: fs.Stats | undefined;
  try {
    if (path.isAbsolute(observedPath)) observed = fs.statSync(observedPath, { throwIfNoEntry: false });
  } catch {
    // Launch reports the actual error if the configured executable cannot be accessed.
  }
  return createHash("sha256")
    .update(JSON.stringify([adapter, observed?.ino, observed?.mtimeMs]))
    .digest("hex");
}

/**
 * Locates the adapter package. `WEIBO_IM_ADAPTER_ROOT` (the packaged `runtime/adapters`
 * tree) is authoritative when set; otherwise the package resolves from the repository's own
 * `node_modules`, anchored at the working directory rather than at a bundled chunk path.
 */
export function resolveAdapter(spec: AdapterSpec): ResolvedAdapter {
  if (spec.source !== "builtin") {
    return {
      id: spec.id,
      name: spec.name,
      source: spec.source,
      command: spec.command,
      args: spec.args,
      extraEnv: spec.env,
      version: spec.version,
    };
  }
  if (spec.id === "codex" && spec.extraEnv.CODEX_PATH) {
    try {
      fs.accessSync(spec.extraEnv.CODEX_PATH, fs.constants.X_OK);
      if (!fs.statSync(spec.extraEnv.CODEX_PATH).isFile()) throw new Error("not a file");
    } catch {
      throw new AgentUnavailableError("The configured Codex executable is unavailable");
    }
  }
  const adapterRoot = process.env.WEIBO_IM_ADAPTER_ROOT?.trim();
  if (adapterRoot && adapterRoot.length > 0) {
    const packageRoot = path.join(adapterRoot, "node_modules", ...spec.packageName.split("/"));
    return describePackage(spec, packageRoot);
  }

  const localRequire = createRequire(path.join(process.cwd(), "package.json"));
  let manifestPath: string;
  try {
    manifestPath = localRequire.resolve(`${spec.packageName}/package.json`);
  } catch {
    throw new AgentUnavailableError(`${spec.name} adapter package is not installed`);
  }
  return describePackage(spec, path.dirname(manifestPath));
}

function describePackage(
  spec: BuiltinAdapterSpec,
  packageRoot: string
): ResolvedAdapter {
  const manifestPath = path.join(packageRoot, "package.json");
  let manifest: unknown;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    throw new AgentUnavailableError(`${spec.name} adapter package was not found`);
  }
  const entryPath = path.join(packageRoot, spec.entry);
  if (!fs.existsSync(entryPath)) {
    throw new AgentUnavailableError(`${spec.name} adapter entry point is missing`);
  }
  const bundledVersion = spec.id === "codex" ? readCodexRuntimeVersion(manifestPath) : undefined;
  const configuredCodex = spec.id === "codex" && (spec.extraEnv.CODEX_PATH || process.env.CODEX_PATH?.trim());
  const preferredCodex = bundledVersion && !configuredCodex ? findNewerInstalledCodex(bundledVersion) : undefined;
  return {
    id: spec.id,
    name: spec.name,
    source: "builtin",
    command: process.execPath,
    args: [entryPath],
    extraEnv: preferredCodex ? { ...spec.extraEnv, CODEX_PATH: preferredCodex.command }
      : configuredCodex ? { ...spec.extraEnv, CODEX_PATH: configuredCodex } : spec.extraEnv,
    fullAccessModeId: spec.fullAccessModeId,
    runtimeVersion: configuredCodex ? undefined : preferredCodex?.version ?? bundledVersion,
    version: typeof manifest === "object" && manifest !== null && "version" in manifest &&
      typeof manifest.version === "string" ? manifest.version : "unknown",
  };
}

function readCodexRuntimeVersion(adapterManifest: string): string | undefined {
  try {
    const adapterRequire = createRequire(adapterManifest);
    const manifest: unknown = adapterRequire("@openai/codex/package.json");
    return typeof manifest === "object" && manifest !== null && "version" in manifest &&
      typeof manifest.version === "string" ? manifest.version : undefined;
  } catch {
    return undefined;
  }
}

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentId } from "@/types/agent";
import { acpGlobals } from "./globals";
import { discoverLocalAgents } from "./local-agents";
import { isProfileId, readLocalAgentProfiles, type LocalAgentProfile } from "./profiles";

export interface AdapterSpec extends LocalAgentProfile {
  source: "custom" | "registry" | "detected";
}

export type ResolvedAdapter = Omit<AdapterSpec, "env"> & { extraEnv: Record<string, string> };

export function listAdapterSpecs(): AdapterSpec[] {
  const profiles = readLocalAgentProfiles();
  const registeredNames = new Set(profiles.map((profile) => profile.name.toLowerCase()));
  return [
    ...profiles.map((profile): AdapterSpec => ({
      ...profile,
      source: profile.id.startsWith("registry-") ? "registry" : "custom",
    })),
    ...discoverLocalAgents()
      .filter((profile) => !registeredNames.has(profile.name.toLowerCase()) &&
        !profiles.some((registered) => registered.id === profile.id))
      .map((profile): AdapterSpec => ({ ...profile, source: "detected" })),
  ];
}

export function getAdapterSpec(agentId: string): AdapterSpec | null {
  const matches = listAdapterSpecs().filter(spec => spec.id === agentId);
  if (matches.length > 1) {
    const preferred = acpGlobals().preferred.get(matches[0].id);
    return matches.find(spec => resolutionFingerprint(resolveAdapter(spec)) === preferred) ?? matches[0];
  }
  if (matches.length) return matches[0];
  if (agentId === "claude" || agentId === "codex") {
    const installed = discoverLocalAgents().find((profile) => profile.id === agentId);
    if (installed) return { ...installed, source: "detected" };
  }
  return null;
}

export function isAgentId(value: unknown): value is AgentId {
  return value === "claude" || value === "codex" || isProfileId(value);
}

export function resolutionFingerprint(adapter: ResolvedAdapter): string {
  const files = [adapter.command];
  if (adapter.source === "detected" && adapter.command === process.execPath && adapter.args[0]) {
    files.push(adapter.args[0]);
  }
  for (const key of ["CODEX_PATH", "CLAUDE_CODE_EXECUTABLE", "WEIBO_IM_CODEX_NODE_ENTRY"]) {
    if (adapter.extraEnv[key]) files.push(adapter.extraEnv[key]);
  }
  const stamps = files.map(file => {
    try {
      if (!path.isAbsolute(file)) return;
      const stat = fs.statSync(file);
      return [stat.ino, stat.mtimeMs, stat.size];
    } catch {
      // Launch reports inaccessible executables.
    }
  });
  return createHash("sha256")
    .update(JSON.stringify([adapter, stamps]))
    .digest("hex");
}

export function resolveAdapter({ env, ...spec }: AdapterSpec): ResolvedAdapter {
  // Older Registry profiles used package runners. Reuse their local cache on upgrade.
  const extraEnv = { ...env };
  if (spec.source === "registry") {
    const executable = path.basename(spec.command);
    if (executable === "npx") extraEnv.NPM_CONFIG_OFFLINE = "true";
    if (executable === "uvx") extraEnv.UV_OFFLINE = "1";
  }
  return { ...spec, extraEnv };
}

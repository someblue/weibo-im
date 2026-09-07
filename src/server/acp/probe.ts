import type { AgentDescriptor } from "@/types/agent";
import { ADAPTERS, resolveAdapter, type AdapterSpec, type ResolvedAdapter } from "./adapters";
import { findConfigOption, selectOffersValue } from "./config";
import { ensureAgentWorkspace } from "./env";
import { AcpError } from "./errors";
import { acpGlobals } from "./globals";
import {
  createAgentSession,
  discardAgentSession,
  initializeAgent,
  retireProcess,
  spawnAgentProcess,
  waitForExit,
} from "./process";

/**
 * Availability probe (ADR-0003 "ACP runtime"): spawn the adapter, `initialize`, then open a
 * throwaway session to learn whether the full-access mode is offered. An agent that refuses to
 * offer it (Claude running as root, for example) is reported unavailable rather than silently
 * downgraded. Results are cached per adapter version until `refresh=1`.
 *
 * The throwaway session is handed back to the agent before the process dies, so a probe on
 * every server start does not accumulate empty sessions in the agent's own history.
 */
export async function listAgents(refresh: boolean): Promise<AgentDescriptor[]> {
  return Promise.all(ADAPTERS.map((spec) => describeAgent(spec, refresh)));
}

async function describeAgent(spec: AdapterSpec, refresh: boolean): Promise<AgentDescriptor> {
  const globals = acpGlobals();
  let adapter: ResolvedAdapter;
  try {
    adapter = resolveAdapter(spec);
  } catch (error: unknown) {
    const descriptor: AgentDescriptor = {
      id: spec.id,
      name: spec.name,
      adapterVersion: "unknown",
      agentVersion: null,
      available: false,
      reason: error instanceof Error ? error.message : "adapter package is missing",
      probedAt: nowSeconds(),
    };
    globals.probes.set(spec.id, descriptor);
    return descriptor;
  }

  const cached = globals.probes.get(spec.id);
  if (!refresh && cached && cached.adapterVersion === adapter.version) {
    return cached;
  }
  const inflight = globals.probing.get(spec.id);
  if (inflight) {
    return inflight;
  }
  const probe = runProbe(adapter).finally(() => {
    globals.probing.delete(spec.id);
  });
  globals.probing.set(spec.id, probe);
  const descriptor = await probe;
  globals.probes.set(spec.id, descriptor);
  return descriptor;
}

async function runProbe(adapter: ResolvedAdapter): Promise<AgentDescriptor> {
  const workspace = ensureAgentWorkspace();
  const managed = spawnAgentProcess({
    key: `probe:${adapter.id}`,
    sessionId: `probe:${adapter.id}`,
    adapter,
    cwd: workspace,
  });
  let agentVersion: string | null = null;
  let reason: string | null = null;
  try {
    const initialized = await initializeAgent(managed);
    agentVersion = initialized.agentInfo?.version ?? null;
    await createAgentSession(managed, workspace);
    if (!offersFullAccess(managed.configOptions, managed.modes, adapter.fullAccessModeId)) {
      reason = `${adapter.name} does not offer the ${adapter.fullAccessModeId} mode`;
    }
  } catch (error: unknown) {
    reason = error instanceof AcpError ? error.message : String(error);
  } finally {
    await discardAgentSession(managed);
    retireProcess(managed, "closed");
    await waitForExit(managed);
  }
  return {
    id: adapter.id,
    name: adapter.name,
    adapterVersion: adapter.version,
    agentVersion,
    available: reason === null,
    reason,
    probedAt: nowSeconds(),
  };
}

export function offersFullAccess(
  configOptions: Parameters<typeof findConfigOption>[0],
  modes: { availableModes: { id: string }[] } | null,
  fullAccessModeId: string
): boolean {
  const modeOption = findConfigOption(configOptions, "mode");
  if (modeOption && selectOffersValue(modeOption, fullAccessModeId)) {
    return true;
  }
  return modes?.availableModes.some((mode) => mode.id === fullAccessModeId) ?? false;
}

export function resetProbeCache(): void {
  acpGlobals().probes.clear();
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

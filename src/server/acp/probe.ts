import { DEEPSEEK_ID } from "./local-agents";
import { refreshWindowsEnvironment } from "./windows-environment";
import { sanitizeErrorMessage } from "@/server/weibo/errors";
import type { AgentDescriptor, AgentId } from "@/types/agent";
import { listAdapterSpecs, resolutionFingerprint, resolveAdapter, type AdapterSpec, type ResolvedAdapter } from "./adapters";
import { findConfigOption, selectOffersValue } from "./config";
import { ensureAgentWorkspace } from "./env";
import { AcpError, AgentUnavailableError } from "./errors";
import { acpGlobals } from "./globals";
import {
  createAgentSession,
  discardAgentSession,
  initializeAgent,
  retireProcess,
  setConfigOption,
  spawnAgentProcess,
  waitForExit,
} from "./process";

const PROBE_TTL_SECONDS = 120;

/**
 * Availability probe (ADR-0003 "ACP runtime"): spawn the adapter, `initialize`, then open a
 * throwaway session to learn which config it offers. Results are cached briefly per launch configuration.
 *
 * The throwaway session is handed back to the agent before the process dies, so a probe on
 * every server start does not accumulate empty sessions in the agent's own history.
 */
export async function listAgents(refresh: boolean): Promise<AgentDescriptor[]> {
  await refreshWindowsEnvironment(refresh);
  const globals = acpGlobals();
  const groups = new Map<AgentId, AdapterSpec[]>();
  for (const spec of listAdapterSpecs()) {
    const group = groups.get(spec.id) ?? [];
    group.push(spec);
    groups.set(spec.id, group);
  }
  for (const id of globals.preferred.keys()) {
    if (!groups.has(id)) globals.preferred.delete(id);
  }
  const active = new Set<string>();
  const descriptors = await Promise.all([...groups.values()].map(async candidates => {
    let failure: AgentDescriptor | undefined;
    for (const spec of candidates) {
      const descriptor = await describeAgent(spec, refresh, active);
      if (descriptor.available || spec.source !== "detected") return descriptor;
      if (spec.id === DEEPSEEK_ID && descriptor.reasonCode !== "AGENT_IDENTITY_MISMATCH") {
        const status = descriptor.reasonCode === "AUTH_REQUIRED" ? "需要登录" : "连接失败";
        failure ??= { ...descriptor, reason: `已找到 DeepSeek Harness，${status}：${descriptor.reason}` };
      }
    }
    return failure;
  }));
  for (const key of globals.probes.keys()) {
    if (!active.has(key)) globals.probes.delete(key);
  }
  return descriptors.filter((item): item is AgentDescriptor => !!item);
}

async function describeAgent(spec: AdapterSpec, refresh: boolean, active: Set<string>): Promise<AgentDescriptor> {
  const globals = acpGlobals();
  let adapter: ResolvedAdapter;
  try {
    adapter = resolveAdapter(spec);
  } catch (error: unknown) {
    const descriptor: AgentDescriptor = {
      id: spec.id,
      name: spec.name,
      source: spec.source,
      adapterVersion: "unknown",
      agentVersion: null,
      available: false,
      reason: error instanceof Error ? error.message : "adapter package is missing",
      reasonCode: error instanceof AcpError ? error.errorCode : undefined,
      probedAt: nowSeconds(),
    };
    return descriptor;
  }

  const fingerprint = resolutionFingerprint(adapter);
  active.add(fingerprint);
  const cached = globals.probes.get(fingerprint);
  const key = `probe:${spec.id}:${fingerprint}`;
  const inflight = globals.probing.get(key);
  if (inflight) return inflight;
  // Repeated forced refreshes must not relaunch a missing CLI. A replaced
  // executable or npm entry changes the fingerprint immediately.
  const ttl = !refresh ? PROBE_TTL_SECONDS :
    spec.source === "detected" && spec.id === "custom-detected-github-copilot-cli" && !cached?.available ? 30 : 0;
  if (cached && nowSeconds() - cached.probedAt < ttl) {
    if (cached.available) globals.preferred.set(spec.id, fingerprint);
    return cached;
  }
  const probe = runProbe(adapter, key).then(descriptor => {
    globals.probes.set(fingerprint, descriptor);
    if (descriptor.available) globals.preferred.set(spec.id, fingerprint);
    return descriptor;
  }).finally(() => globals.probing.delete(key));
  globals.probing.set(key, probe);
  return probe;
}

/** The picker needs a list of installed entries, not a background launch of every CLI. */
export async function installedAgents(refresh: boolean): Promise<AgentDescriptor[]> {
  await refreshWindowsEnvironment(refresh);
  const entries = new Map<AgentId, AgentDescriptor>();
  for (const { id, name, source, version } of listAdapterSpecs()) {
    if (!entries.has(id)) entries.set(id, {
      id, name, source, adapterVersion: version, agentVersion: null,
      available: true, unchecked: true, probedAt: 0, reason: null,
    });
  }
  return [...entries.values()];
}

export async function optionsForAgentModel(agentId: AgentId, model?: string, refresh = false) {
  const globals = acpGlobals();
  const candidates = listAdapterSpecs().filter(spec => spec.id === agentId);
  const preferred = globals.preferred.get(agentId);
  if (preferred) candidates.sort((a, b) =>
    Number(resolutionFingerprint(resolveAdapter(b)) === preferred) -
    Number(resolutionFingerprint(resolveAdapter(a)) === preferred));
  let failure: AgentDescriptor | undefined;
  for (const [key, cached] of globals.catalogs) {
    if (nowSeconds() - cached.probedAt >= PROBE_TTL_SECONDS) globals.catalogs.delete(key);
  }
  for (const spec of candidates) {
    const adapter = resolveAdapter(spec);
    const launchId = resolutionFingerprint(adapter);
    const key = "probe:" + JSON.stringify(["options", launchId, model ?? null]);
    const cached = globals.catalogs.get(key);
    const cooldown = agentId === "custom-detected-github-copilot-cli" && cached &&
      !cached.available && nowSeconds() - cached.probedAt < 30;
    let descriptor = (!refresh || cooldown) ? cached : undefined;
    if (!descriptor) {
      let pending = globals.probing.get(key);
      if (!pending) {
        globals.catalogs.delete(key);
        pending = runProbe(adapter, key, { model }).then(result => {
          if (result.available || agentId === "custom-detected-github-copilot-cli") globals.catalogs.set(key, result);
          return result;
        }).finally(() => globals.probing.delete(key));
        globals.probing.set(key, pending);
      }
      descriptor = await pending;
    }
    if (descriptor.available) {
      globals.preferred.set(agentId, launchId);
      return { launchId, configOptions: descriptor.configOptions ?? [], agentVersion: descriptor.agentVersion };
    }
    failure ??= descriptor;
    // Never switch installations to satisfy a specific model request.
    if (model !== undefined) break;
  }
  if (!failure) throw new AgentUnavailableError("找不到这个 Agent，请重新检查安装。");
  throw new AcpError(failure.reason ?? "无法读取模型", 422, failure.reasonCode ?? "MODEL_OPTIONS_UNAVAILABLE");
}

async function runProbe(adapter: ResolvedAdapter, key: string, catalog?: { model?: string }): Promise<AgentDescriptor> {
  const requestedModel = catalog?.model;
  const workspace = ensureAgentWorkspace();
  const managed = spawnAgentProcess({
    key,
    sessionId: `probe:${adapter.id}`,
    adapter,
    cwd: workspace,
  });
  let agentVersion: string | null = null;
  let reason: string | null = null;
  let reasonCode: string | undefined;
  try {
    const deepSeek = adapter.source === "detected" && adapter.id === DEEPSEEK_ID;
    const handshakeOnly = adapter.source === "detected" && !deepSeek && !catalog;
    const initialized = await initializeAgent(managed, deepSeek ? 20000 : handshakeOnly ? 8000 : undefined);
    agentVersion = initialized.agentInfo?.version ?? null;
    if (!handshakeOnly) await createAgentSession(managed, workspace);
    if (requestedModel !== undefined) {
      const option = findConfigOption(managed.configOptions, "model");
      if (!option || !selectOffersValue(option, requestedModel)) {
        throw new AcpError("The selected model is no longer available from this Agent", 422, "MODEL_UNAVAILABLE");
      }
      if (option.currentValue !== requestedModel) await setConfigOption(managed, option.id, requestedModel);
      if (findConfigOption(managed.configOptions, "model")?.currentValue !== requestedModel) {
        throw new AcpError("模型已变化，请刷新后重选。", 422, "MODEL_UNAVAILABLE");
      }
    }
  } catch (error: unknown) {
    reason = sanitizeErrorMessage(error instanceof Error ? error.message : String(error));
    reasonCode = error instanceof AcpError ? error.errorCode : undefined;
  } finally {
    await discardAgentSession(managed);
    retireProcess(managed, "closed");
    await waitForExit(managed);
  }
  return {
    id: adapter.id,
    name: adapter.name,
    source: adapter.source,
    adapterVersion: adapter.version,
    agentVersion,
    configOptions: reason === null && managed.acpSessionId ? managed.configOptions : undefined,
    available: reason === null,
    reason,
    reasonCode,
    probedAt: nowSeconds(),
  };
}

export function resetProbeCache(): void {
  acpGlobals().catalogs.clear();
  acpGlobals().probes.clear();
  acpGlobals().preferred.clear();
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

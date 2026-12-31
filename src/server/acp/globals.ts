import type { AgentDescriptor, AgentId } from "@/types/agent";
import type { ManagedProcess } from "./process";

/**
 * Process-wide ACP runtime state (ADR-0003 D7).
 *
 * It lives on `globalThis` for the same reason the store does: `next dev` re-evaluates server
 * modules on every hot reload, and a module-level map would orphan the adapter processes it
 * held. Each entry here owns a child process, so losing the map means leaking processes.
 */
export interface AcpGlobals {
  windows?: { machine: string; user: string; desktop: string };
  readingWindows?: Promise<void>;
  windowsAttempt?: number;
  /** App session id (or `probe:<agentId>`) -> the adapter process bound to it. */
  processes: Map<string, ManagedProcess>;
  catalogs: Map<string, AgentDescriptor>;
  probes: Map<string, AgentDescriptor>;
  preferred: Map<AgentId, string>;
  /** Launch key -> in-flight probe, so concurrent requests share one adapter spawn. */
  probing: Map<string, Promise<AgentDescriptor>>;
  /** Workspace path whose `AGENTS.md` and `CLAUDE.md` were written by this process. */
  preparedWorkspace: string | null;
  exitHookInstalled: boolean;
}

interface GlobalWithAcp {
  __weiboImAcpGlobals__?: AcpGlobals;
}

export function acpGlobals(): AcpGlobals {
  const holder = globalThis as unknown as GlobalWithAcp;
  if (!holder.__weiboImAcpGlobals__) {
    holder.__weiboImAcpGlobals__ = {
      processes: new Map(),
      catalogs: new Map(),
      probes: new Map(),
      preferred: new Map(),
      probing: new Map(),
      preparedWorkspace: null,
      exitHookInstalled: false,
    };
  }
  return holder.__weiboImAcpGlobals__;
}

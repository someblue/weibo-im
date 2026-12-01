import { isDesktopApp } from "./login";

export type DesktopAgent = {
  id: string;
  name: string;
  command: string;
  args: string[];
  version?: string;
};

export type DesktopAgentSettings = {
  agents: DesktopAgent[];
  codexPath: string | null;
};

export type RegistryAgent = {
  id: string;
  name: string;
  version: string;
  description: string;
  installable: boolean;
  installHint?: string;
};

type CustomAgentInput = Pick<DesktopAgent, "name" | "command" | "args">;

async function invokeAgentSettings<Result>(command: string, args?: Record<string, unknown>) {
  if (!isDesktopApp()) {
    throw new Error("请在 Weibo IM 桌面 App 中设置 Agent。");
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<Result>(command, args);
}

export function getDesktopAgentSettings() {
  return invokeAgentSettings<DesktopAgentSettings>("get_agent_settings");
}

export function listRegistryAgents() {
  return invokeAgentSettings<RegistryAgent[]>("list_acp_registry_agents");
}

export function installRegistryAgent(id: string, version: string) {
  return invokeAgentSettings<void>("install_acp_registry_agent", { id, version });
}

export function saveCustomAgent(input: CustomAgentInput) {
  return invokeAgentSettings<void>("save_custom_agent", { input });
}

export function saveCodexPath(path: string | null) {
  return invokeAgentSettings<void>("save_codex_path", { path });
}

export function removeDesktopAgent(id: string) {
  return invokeAgentSettings<void>("remove_desktop_agent", { id });
}

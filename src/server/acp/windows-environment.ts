import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { acpGlobals } from "./globals";

export function mergeWindowsPath(...sources: string[]): string {
  const unique = new Map<string, string>();
  for (const source of sources) {
    for (const item of source.split(";")) {
      const directory = item.trim().replace(/^"(.*)"$/, "$1");
      if (!/^(?:[a-z]:[\\/]|\\\\)/i.test(directory)) continue;
      const key = path.win32.normalize(directory).replace(/\\$/, "").toLowerCase();
      if (!unique.has(key)) unique.set(key, directory);
    }
  }
  return [...unique.values()].join(";");
}

// .NET expands REG_EXPAND_SZ and avoids parsing localized reg.exe output. No PATH
// content goes into the script, the parent environment or the diagnostic log.
const readRegistry = String.raw`[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$key='Software\Microsoft\Windows\CurrentVersion\Uninstall\1bf39983-50d0-5fe0-9ef4-cece76f67c5e'
@{
  machine=[Environment]::GetEnvironmentVariable('Path','Machine')
  user=[Environment]::GetEnvironmentVariable('Path','User')
  desktop=[Microsoft.Win32.Registry]::GetValue("HKEY_CURRENT_USER\$key",'InstallLocation','')
} | ConvertTo-Json -Compress`;

export function windowsAgentPath(): string {
  const inherited = process.env.PATH ?? "";
  if (process.platform !== "win32") return inherited;
  const registry = acpGlobals().windows;
  return mergeWindowsPath(inherited, registry?.machine ?? "", registry?.user ?? "");
}

export async function refreshWindowsEnvironment(force = false) {
  if (process.platform !== "win32" || !process.env.SystemRoot) return;
  const globals = acpGlobals();
  if (globals.readingWindows) return globals.readingWindows;
  if (globals.windowsAttempt && Date.now() - globals.windowsAttempt < (force ? 1000 : 30000)) return;
  globals.windowsAttempt = Date.now();
  const shell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  globals.readingWindows = promisify(execFile)(shell,
    ["-NoProfile", "-NonInteractive", "-Command", readRegistry],
    { windowsHide: true, timeout: 4000, encoding: "utf8" }
  ).then(({ stdout }) => {
    const { machine, user, desktop } = JSON.parse(stdout);
    const string = (value: unknown) => typeof value === "string" ? value : "";
    const previous = globals.windows;
    globals.windows = { machine: string(machine), user: string(user), desktop: string(desktop) };
    if (previous?.machine !== globals.windows.machine || previous?.user !== globals.windows.user) {
      console.info("[acp] Windows PATH: process + registry (Machine, User)");
    }
  }).catch(() => {
    console.warn("[acp] Windows registry unavailable, using inherited PATH and last known directories");
  }).finally(() => { delete globals.readingWindows; });
  return globals.readingWindows;
}

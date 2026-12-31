export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.WEIBO_DESKTOP_PARENT_PID) {
    const { closeDatabases } = await import("@/server/store/close");
    Object.defineProperty(process, "__imShutdown", { value: closeDatabases, configurable: true });
    process.once("exit", () => { void closeDatabases(); });
    if (process.platform === "win32") {
      const { refreshWindowsEnvironment } = await import("@/server/acp/windows-environment");
      await refreshWindowsEnvironment();
    }
    const { startGroupArchive } = await import("@/server/im/group-archive");
    startGroupArchive();
  }
}

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.WEIBO_DESKTOP_PARENT_PID) {
    if (process.platform === "win32") {
      const { refreshWindowsEnvironment } = await import("@/server/acp/windows-environment");
      await refreshWindowsEnvironment();
    }
    const { startGroupArchive } = await import("@/server/im/group-archive");
    startGroupArchive();
  }
}

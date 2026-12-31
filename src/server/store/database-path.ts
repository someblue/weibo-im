import path from "node:path";

export function resolveDatabasePath(): string {
  const explicitPath = process.env.WEIBO_IM_DB?.trim();
  if (explicitPath && explicitPath.length > 0) {
    return explicitPath;
  }
  const dataDirectory = process.env.WEIBO_IM_DATA_DIR?.trim();
  const baseDirectory =
    dataDirectory && dataDirectory.length > 0
      ? dataDirectory
      : path.join(process.cwd(), ".local");
  return path.join(baseDirectory, "weibo-im.sqlite");
}

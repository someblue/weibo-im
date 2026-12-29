import { randomUUID } from "node:crypto";
import { renameSync, unlinkSync, writeFileSync } from "node:fs";
import { access, constants, mkdtemp, readFile, rmdir, stat } from "node:fs/promises";
import path from "node:path";
import { resolveDatabasePath } from "@/server/store/db";
import { backupDownloadDirectory } from "./service";

// A local sidecar, independent of account data and the portable archive.
function preferencePath() {
  const db = resolveDatabasePath();
  const root = process.env.WEIBO_IM_DATA_DIR?.trim() || (db === ":memory:" ? null : path.dirname(db));
  return root && path.join(root, "save-directory.json");
}

async function usable(folder: string) {
  if (!path.isAbsolute(folder) || (process.platform === "win32" && !/^[a-z]:\\/i.test(folder))) return false;
  try {
    if (!(await stat(folder)).isDirectory()) return false;
    await access(folder, constants.R_OK | constants.W_OK | constants.X_OK);
    // Windows access() does not check ACLs. Verify the staging operation too.
    if (process.platform === "win32") {
      const probe = await mkdtemp(path.join(folder, "Weibo-Access-"));
      await rmdir(probe);
    }
    return true;
  } catch {
    return false;
  }
}

export async function initialDirectory() {
  const preference = preferencePath();
  if (preference) {
    try {
      const folder: unknown = JSON.parse(await readFile(preference, "utf8"));
      if (typeof folder === "string" && await usable(folder)) return folder;
    } catch {
      // A missing or inaccessible folder does not erase the last successful choice.
    }
  }
  const fallback = backupDownloadDirectory();
  return await usable(fallback) ? fallback : undefined;
}

// Keep completion order with the synchronous download registration.
export function rememberDirectory(folder: string) {
  const preference = preferencePath();
  if (!preference) return;
  const temp = preference + "." + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(folder), { flag: "wx", mode: 0o600 });
    renameSync(temp, preference);
  } catch {
    try { unlinkSync(temp); } catch { /* Best effort. The download already succeeded. */ }
  }
}

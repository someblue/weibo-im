import fs from "node:fs";
import path from "node:path";
import type { LocalAgentProfile } from "./profiles";

export const DEEPSEEK_ID = "custom-detected-deepseek-harness";
const CLI = "dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js";
const base = { id: DEEPSEEK_ID, name: "DeepSeek Harness" } as const;
const args = ["--profile", "acp"];

function installedFile(root: string, relative: string): string {
  const file = path.join(root, relative);
  if (path.relative(file, fs.realpathSync(file)) !== "" || !fs.statSync(file).isFile()) {
    throw new Error("Unexpected installation layout");
  }
  return file;
}

function readSmall(file: string): string {
  if (fs.statSync(file).size > 65536) throw new Error("Unexpected manifest size");
  return fs.readFileSync(file, "utf8");
}

// Inspect the ASAR index and package identity before starting Electron. Never
// execute a discovered shell script or load package code into the server.
let lastArchive: { key: string; version: string } | undefined;
function desktopVersion(archive: string): string | undefined {
  const stat = fs.statSync(archive);
  const key = JSON.stringify([archive, stat.ino, stat.size, stat.mtimeMs]);
  if (lastArchive?.key === key) return lastArchive.version;
  const fd = fs.openSync(archive, "r");
  try {
    const read = (offset: number, length: number) => {
      const buffer = Buffer.alloc(length);
      if (fs.readSync(fd, buffer, 0, length, offset) !== length) throw new Error("Incomplete ASAR");
      return buffer;
    };
    const header = read(0, 16);
    const size = header.readUInt32LE(12);
    if (size > 16 * 1024 * 1024) return;
    const index = JSON.parse(read(16, size).toString());
    const cli = CLI.split("/").reduce((dir, name) => dir?.files?.[name], index);
    const manifest = index.files?.["package.json"];
    if (!cli?.size || !manifest || !Number.isInteger(manifest.size) || manifest.size > 65536) return;
    const offset = 8 + header.readUInt32LE(4) + Number(manifest.offset);
    const pkg = JSON.parse(read(offset, manifest.size).toString());
    if (pkg.name !== "@deepseek-ai/dsh-desktop" || typeof pkg.version !== "string") return;
    lastArchive = { key, version: pkg.version };
    return pkg.version;
  } finally {
    fs.closeSync(fd);
  }
}

function desktop(root: string, windows: boolean): LocalAgentProfile | undefined {
  const contents = fs.realpathSync(root);
  const command = installedFile(contents, windows ? "DeepSeek Harness.exe" : "MacOS/DeepSeek Harness");
  fs.accessSync(command, fs.constants.X_OK);
  const resources = windows ? "resources" : "Resources";
  const archive = installedFile(contents, resources + "/app.asar");
  const version = desktopVersion(archive);
  if (!version) return;
  return { ...base, version, command, args: ["--expose-internals", path.join(archive, CLI), ...args],
    env: { ELECTRON_RUN_AS_NODE: "1" } };
}

function npm(directory: string, windows: boolean): LocalAgentProfile | undefined {
  let command = process.execPath;
  let script: string;
  if (windows) {
    if (!fs.existsSync(path.join(directory, "dsh.cmd"))) return;
    const prefix = fs.realpathSync(directory);
    const shim = readSmall(installedFile(prefix, "dsh.cmd")).replaceAll("\\", "/");
    if (!/"%(?:dp0%|~dp0)\/?node_modules\/@deepseek-ai\/dsh\/lib\/bin\.js"\s+%\*/i.test(shim)) return;
    script = installedFile(prefix, "node_modules/@deepseek-ai/dsh/lib/bin.js");
  } else {
    script = fs.realpathSync(path.join(directory, "dsh"));
    // Private Node installs sometimes expose a two-line exec wrapper. Resolve
    // only its adjacent npm prefix, without evaluating or running the wrapper.
    if (path.basename(script) === "dsh-launch") {
      const bin = path.join(path.dirname(script), "bin");
      command = installedFile(bin, "node");
      const link = path.join(bin, "dsh");
      if (readSmall(script).trim() !== '#!/bin/sh\nexec "' + command + '" "' + link + '" "$@"') return;
      script = installedFile(path.dirname(bin), "lib/node_modules/@deepseek-ai/dsh/lib/bin.js");
      if (fs.realpathSync(link) !== script) return;
    } else {
      const prefix = path.resolve(script, "../../../../../..");
      if (path.join(prefix, "bin") === directory && fs.existsSync(path.join(directory, "node"))) {
        command = fs.realpathSync(path.join(directory, "node"));
      }
    }
    if (!script.endsWith("/node_modules/@deepseek-ai/dsh/lib/bin.js") || !fs.statSync(script).isFile()) return;
  }
  const root = path.dirname(path.dirname(script));
  const pkg = JSON.parse(readSmall(installedFile(root, "package.json")));
  if (pkg.name !== "@deepseek-ai/dsh" || pkg.bin?.dsh !== "lib/bin.js" || typeof pkg.version !== "string") return;
  return { ...base, version: pkg.version, command, args: [script, ...args], env: {} };
}

export function deepSeekCandidates(directories: Set<string>, platform: NodeJS.Platform, applications: readonly string[]) {
  const candidates = new Map<string, LocalAgentProfile>();
  const windows = platform === "win32";
  const roots = new Set(applications.filter(path.isAbsolute).map(dir =>
    windows ? dir : path.join(dir, "DeepSeek Harness.app/Contents")));
  for (const directory of directories) {
    try {
      if (/(?:^|[\\/])resources[\\/]runtime[\\/]cli[\\/]bin$/i.test(directory)) {
        roots.add(path.resolve(directory, "../../../.."));
      }
      if (platform === "darwin" && fs.existsSync(path.join(directory, "dsh"))) {
        const target = fs.realpathSync(path.join(directory, "dsh"));
        if (target.endsWith("/Contents/Resources/runtime/cli/bin/dsh")) {
          roots.add(path.resolve(path.dirname(target), "../../../.."));
          continue;
        }
      }
      const profile = npm(directory, windows);
      if (profile) candidates.set(profile.args[0], profile);
    } catch {
      // Missing, unrelated or incomplete installs must not shadow the next one.
    }
  }
  if (windows || platform === "darwin") {
    for (const root of roots) {
      try {
        const profile = desktop(root, windows);
        if (profile) candidates.set(profile.command, profile);
      } catch {
        // Installation may be incomplete or in the middle of an update.
      }
    }
  }
  return [...candidates.values()];
}

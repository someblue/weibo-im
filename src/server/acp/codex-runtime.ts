import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildChildEnvironment } from "./env";

interface CodexExecutable {
  command: string;
  version: string;
}

const installedVersions = new Map<string, { modified: number; inode: number; version: string | null }>();
const RELEASE = /^(\d+)\.(\d+)\.(\d+)(?:-([A-Za-z0-9.-]+))?(?:\+[A-Za-z0-9.-]+)?$/;

function releaseParts(version: string) {
  const match = RELEASE.exec(version);
  return match ? {
    number: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4]?.split(".") ?? [],
  } : null;
}

function isNewer(candidate: NonNullable<ReturnType<typeof releaseParts>>, best: typeof candidate): boolean {
  const releaseIndex = candidate.number.findIndex((part, index) => part !== best.number[index]);
  if (releaseIndex !== -1) return candidate.number[releaseIndex] > best.number[releaseIndex];
  if (!candidate.prerelease.length || !best.prerelease.length) {
    return candidate.prerelease.length === 0 && best.prerelease.length > 0;
  }
  for (const [index, next] of candidate.prerelease.entries()) {
    const previous = best.prerelease[index];
    if (previous === undefined) return true;
    if (next === previous) continue;
    const nextIsNumber = /^\d+$/.test(next);
    const previousIsNumber = /^\d+$/.test(previous);
    if (nextIsNumber && previousIsNumber) return Number(next) > Number(previous);
    if (nextIsNumber !== previousIsNumber) return !nextIsNumber;
    return next > previous;
  }
  return false;
}

export function chooseNewerCodex(
  bundledVersion: string,
  installed: readonly CodexExecutable[],
): CodexExecutable | undefined {
  const bundled = releaseParts(bundledVersion);
  if (!bundled) return undefined;
  let winner: CodexExecutable | undefined;
  let best = bundled;
  for (const candidate of installed) {
    const parts = releaseParts(candidate.version);
    if (!parts) continue;
    if (isNewer(parts, best)) {
      winner = candidate;
      best = parts;
    }
  }
  return winner;
}

function inspectVersion(command: string): string | null {
  try {
    const info = fs.statSync(command, { throwIfNoEntry: false });
    if (!info?.isFile()) return null;
    fs.accessSync(command, fs.constants.X_OK);
    const cached = installedVersions.get(command);
    if (cached?.modified === info.mtimeMs && cached.inode === info.ino) return cached.version;
    let version: string | null = null;
    try {
      const output = execFileSync(command, ["--version"], {
        encoding: "utf8",
        env: buildChildEnvironment({}, false),
        timeout: 500,
        maxBuffer: 4096,
        killSignal: "SIGKILL",
        stdio: ["ignore", "pipe", "ignore"],
      });
      version = /^codex-cli (\S+)$/.exec(output.trim())?.[1] ?? null;
    } catch {
      // An unavailable CLI leaves the bundled executable as the fallback.
    }
    installedVersions.set(command, { modified: info.mtimeMs, inode: info.ino, version });
    return version;
  } catch {
    return null;
  }
}

export function findNewerInstalledCodex(bundledVersion: string): CodexExecutable | undefined {
  const commands = new Set<string>();
  if (process.platform === "darwin") {
    for (const applications of ["/Applications", path.join(os.homedir(), "Applications")]) {
      commands.add(path.join(applications, "ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"));
      commands.add(path.join(applications, "Codex.app/Contents/Resources/codex"));
    }
  }
  const cli = (process.env.PATH ?? "").split(path.delimiter).filter(path.isAbsolute)
    .map((directory) => path.join(directory, "codex"))
    .find((command) => fs.existsSync(command));
  if (cli) commands.add(cli);

  const installed: CodexExecutable[] = [];
  for (const command of commands) {
    const version = inspectVersion(command);
    if (version) installed.push({ command, version });
  }
  return chooseNewerCodex(bundledVersion, installed);
}

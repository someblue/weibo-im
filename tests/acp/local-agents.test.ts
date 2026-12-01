import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverLocalAgents } from "@/server/acp/local-agents";

describe("local ACP Agent discovery", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "weibo-im-acp-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function executable(directory: string, name: string): string {
    fs.mkdirSync(directory, { recursive: true });
    const filename = path.join(directory, name);
    fs.writeFileSync(filename, "intentionally not a runnable program", { mode: 0o700 });
    return filename;
  }

  it("finds installed executables in PATH order and uses fixed stdio arguments", () => {
    const primary = path.join(root, "primary path");
    const secondary = path.join(root, "secondary");
    const cursor = executable(primary, "cursor-agent");
    executable(secondary, "cursor-agent");
    const copilot = executable(secondary, "copilot");
    const gemini = executable(secondary, "gemini");

    expect(discoverLocalAgents({
      searchPath: [primary, secondary].join(path.delimiter),
      platform: "linux",
    })).toMatchObject([
      { id: "custom-detected-cursor", command: cursor, args: ["acp"], env: {} },
      { id: "custom-detected-gemini", command: gemini, args: ["--acp"], env: {} },
      { id: "custom-detected-github-copilot-cli", command: copilot, args: ["--acp", "--stdio"], env: {} },
    ]);
  });

  it("does not list generic aliases, missing commands, directories, or non-executables", () => {
    executable(root, "agent");
    fs.mkdirSync(path.join(root, "opencode"));
    fs.writeFileSync(path.join(root, "goose"), "not executable", { mode: 0o600 });
    fs.symlinkSync(path.join(root, "missing"), path.join(root, "kiro-cli"));

    expect(discoverLocalAgents({ searchPath: root, platform: "linux" })).toEqual([]);
  });

  it("checks documented macOS install locations when PATH omits them", () => {
    const homeDirectory = path.join(root, "home");
    const command = executable(path.join(homeDirectory, ".opencode", "bin"), "opencode");
    const agents = discoverLocalAgents({ searchPath: "", homeDirectory, platform: "darwin" });

    expect(agents.find(({ id }) => id === "custom-detected-opencode")).toMatchObject({
      command,
      args: ["acp"],
    });
  });
});

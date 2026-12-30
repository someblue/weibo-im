import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mergeWindowsPath } from "@/server/acp/windows-environment";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveAdapter } from "@/server/acp/adapters";
import { discoverLocalAgents } from "@/server/acp/local-agents";

describe("local ACP Agent discovery", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "weibo-im-acp-"));
    vi.stubEnv("APPDATA", root);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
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

  it("discovers Windows native executables and ignores extensionless scripts", () => {
    const command = executable(root, "codex-acp.exe");
    executable(root, "claude-agent-acp");
    expect(discoverLocalAgents({ searchPath: root, platform: "win32", applicationDirectories: [] })).toMatchObject([
      { id: "codex", command },
    ]);
  });

  it("uses the bundled Node to launch a Windows npm-installed ACP entry point", () => {
    const script = executable(path.join(root, "node_modules", "fake-agent"), "index.mjs");
    fs.writeFileSync(path.join(root, "codex-acp.cmd"), '"%_prog%" "%dp0%\\node_modules\\fake-agent\\index.mjs" %*');
    expect(discoverLocalAgents({ searchPath: root, platform: "win32", applicationDirectories: [] })).toMatchObject([
      { id: "codex", command: process.execPath, args: [script] },
    ]);
  });

  it.skipIf(process.platform === "win32")("does not list generic aliases, missing commands, directories, or non-executables", () => {
    executable(root, "agent");
    executable(root, "codex");
    executable(root, "claude");
    fs.mkdirSync(path.join(root, "opencode"));
    fs.writeFileSync(path.join(root, "goose"), "not executable", { mode: 0o600 });
    fs.symlinkSync(path.join(root, "missing"), path.join(root, "kiro-cli"));

    expect(discoverLocalAgents({ searchPath: root, bridgeDirectory: root, platform: "linux" })).toEqual([]);
  });

  it("pairs each shipped bridge with its installed CLI and prefers an installed ACP command", () => {
    const cli = executable(root, "claude");
    fs.writeFileSync(path.join(root, "claude.mjs"), "");
    fs.writeFileSync(path.join(root, "codex.mjs"), "");
    const discover = () => discoverLocalAgents({ searchPath: root, bridgeDirectory: root, platform: "linux" });
    expect(discover()).toMatchObject([{ id: "claude", command: process.execPath,
      args: [path.join(root, "claude.mjs")], env: { CLAUDE_CODE_EXECUTABLE: cli } }]);
    const native = executable(root, "claude-agent-acp");
    expect(discover()).toMatchObject([{ id: "claude", command: native, args: [], env: {} }]);
  });

  it("locates Grok and Antigravity in their default macOS directories outside PATH", () => {
    const grok = executable(path.join(root, ".grok/bin"), "grok");
    const agy = executable(path.join(root, ".local/bin"), "agy");
    expect(discoverLocalAgents({ searchPath: "", homeDirectory: root, platform: "darwin",
      applicationDirectories: [], macSystemDirectories: [] })).toMatchObject([
      { command: agy, args: ["acp"] }, { command: grok, args: ["agent", "stdio"] },
    ]);
  });

  it("reconnects historical IDs only when a local ACP bridge exists", () => {
    const codex = executable(root, "codex-acp");
    const claude = executable(root, "claude-agent-acp");
    expect(discoverLocalAgents({ searchPath: root, platform: "linux" })).toMatchObject([
      { id: "claude", command: claude, args: [] },
      { id: "codex", command: codex, args: [] },
    ]);
  });

  it.each([["npx", "NPM_CONFIG_OFFLINE", "true"], ["uvx", "UV_OFFLINE", "1"]])(
    "keeps previously registered %s packages offline", (runner, flag, value) => {
      const spec = { id: "registry-old", source: "registry", version: "1.0.0", name: "Old profile",
        command: path.join(root, runner), args: ["old-agent"], env: {} } as const;
      expect(resolveAdapter({ ...spec, args: [...spec.args] }).extraEnv[flag]).toBe(value);
    }
  );

  it("checks documented macOS install locations when PATH omits them", () => {
    const homeDirectory = path.join(root, "home");
    const command = executable(path.join(homeDirectory, ".opencode", "bin"), "opencode");
    const agents = discoverLocalAgents({
      searchPath: "",
      homeDirectory,
      platform: "darwin",
      applicationDirectories: [],
      macSystemDirectories: [],
    });

    expect(agents.find(({ id }) => id === "custom-detected-opencode")).toMatchObject({
      command,
      args: ["acp"],
    });
  });

  it("uses the documented stdio launch arguments for China Agent CLIs", () => {
    const trae = executable(root, "traecli");
    const codebuddy = executable(root, "codebuddy");
    const qodercn = executable(root, "qodercn");
    const qoder = executable(root, "qoder");
    executable(root, "dsh");
    executable(root, "workbuddy");
    executable(root, "zcode");

    expect(discoverLocalAgents({ searchPath: root, platform: "linux" })).toMatchObject([
      { id: "custom-detected-trae", command: trae, args: ["acp", "serve"] },
      { id: "custom-detected-codebuddy-code", command: codebuddy, args: ["--acp"] },
      { id: "custom-detected-qoder-cn", command: qodercn, args: ["--acp"] },
      { id: "custom-detected-qoder", command: qoder, args: ["--acp"] },
    ]);
  });

  it.each(["darwin", "win32"] as const)("checks desktop package and host before launching %s Electron", platform => {
    const win = platform === "win32";
    const contents = win ? root : path.join(root, "DeepSeek Harness.app/Contents");
    const host = win ? executable(contents, "DeepSeek Harness.exe") :
      executable(path.join(contents, "MacOS"), "DeepSeek Harness");
    const archive = executable(path.join(contents, win ? "resources" : "Resources"), "app.asar");
    const find = () => discoverLocalAgents({ platform, homeDirectory: root, searchPath: root,
      applicationDirectories: [root], macSystemDirectories: [] });
    executable(root, win ? "dsh.exe" : "dsh");
    expect(find()).toEqual([]);
    const cli = "dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js";
    function pack(name: string) {
      const manifest = JSON.stringify({ name, version: "1.2.3" });
      const files: Record<string, unknown> = { "package.json": { offset: "0", size: manifest.length } };
      let directory = files;
      for (const part of cli.split("/").slice(0, -1)) {
        const nested = {};
        directory[part] = { files: nested };
        directory = nested;
      }
      directory["cli.js"] = { size: 1 };
      const index = JSON.stringify({ files });
      const header = Buffer.alloc(16);
      header.writeUInt32LE(8 + index.length, 4);
      header.writeUInt32LE(index.length, 12);
      fs.writeFileSync(archive, Buffer.concat([header, Buffer.from(index + manifest)]));
    }
    pack("wrong");
    expect(find()).toEqual([]);
    pack("@deepseek-ai/dsh-desktop");
    expect(find()).toMatchObject([{ command: fs.realpathSync(host), version: "1.2.3",
      env: { ELECTRON_RUN_AS_NODE: "1" },
      args: ["--expose-internals", path.join(fs.realpathSync(archive), cli), "--profile", "acp"] }]);
  });

  function writeDshShim(prefix: string) {
    fs.writeFileSync(path.join(prefix, "dsh.cmd"), '"%_prog%" "%dp0%\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" %*');
  }

  it("skips unrelated dsh commands and validates the npm bin declaration", () => {
    const win = process.platform === "win32";
    const bin = path.join(root, "bin");
    executable(root, win ? "dsh.cmd" : "dsh");
    const prefix = win ? bin : path.join(root, "lib");
    const pkg = path.join(prefix, "node_modules/@deepseek-ai/dsh");
    const entry = executable(path.join(pkg, "lib"), "bin.js");
    if (win) {
      writeDshShim(bin);
    } else {
      fs.mkdirSync(bin);
      fs.symlinkSync(entry, path.join(bin, "dsh"));
    }
    const find = () => discoverLocalAgents({ platform: win ? "win32" : "darwin", homeDirectory: root,
      searchPath: [root, bin].join(path.delimiter), applicationDirectories: [], macSystemDirectories: [] });
    const manifest = path.join(pkg, "package.json");
    const meta = { name: "@deepseek-ai/dsh", version: "1", bin: { dsh: "other.js" } };
    fs.writeFileSync(manifest, JSON.stringify(meta));
    expect(find()).toEqual([]);
    meta.bin.dsh = "lib/bin.js";
    fs.writeFileSync(manifest, JSON.stringify(meta));
    expect(find()).toMatchObject([{ args: [fs.realpathSync(entry), "--profile", "acp"] }]);
  });

  it("uses the verified AppData npm target without PATH and rejects escaped links", () => {
    const prefix = path.join(root, "npm");
    const pkg = path.join(prefix, "node_modules/@deepseek-ai/dsh");
    const entry = executable(path.join(pkg, "lib"), "bin.js");
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({
      name: "@deepseek-ai/dsh", version: "2", bin: { dsh: "lib/bin.js" },
    }));
    writeDshShim(prefix);
    const find = () => discoverLocalAgents({ platform: "win32", searchPath: "", applicationDirectories: [] });
    expect(find()).toMatchObject([{ command: process.execPath, args: [fs.realpathSync(entry), "--profile", "acp"] }]);
    const outside = path.join(root, "unrelated");
    fs.renameSync(path.dirname(entry), outside);
    fs.symlinkSync(outside, path.dirname(entry), "junction");
    expect(fs.statSync(entry).isFile()).toBe(true);
    expect(find()).toEqual([]);
  });

  it("combines process, machine and user directories without duplicate or relative entries", () => {
    expect(mergeWindowsPath('C:\\Bin;.;"C:\\With Space"', "c:\\bin\\;D:\\Tools", "D:/tools;E:\\用户"))
      .toBe("C:\\Bin;C:\\With Space;D:\\Tools;E:\\用户");
  });

  it("skips editor and install shims while preserving a real Copilot npm entry", () => {
    const editor = path.join(root, "VS Code/bin/copilot-shim");
    executable(editor, "copilot.exe");
    fs.writeFileSync(executable(root, "copilot.exe"), "GitHub Copilot CLI was not found");
    const script = executable(path.join(root, "node_modules/@github/copilot"), "npm-loader.js");
    fs.writeFileSync(path.join(root, "copilot.cmd"), '"%dp0%\\node_modules\\@github\\copilot\\npm-loader.js" %*');
    const find = () => discoverLocalAgents({ platform: "win32", searchPath: [editor, root].join(path.delimiter),
      applicationDirectories: [] });
    expect(find()).toMatchObject([{ command: process.execPath, args: [script, "--acp", "--stdio"] }]);
    fs.writeFileSync(script, "gh copilot install");
    expect(find()).toEqual([]);
  });
});

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync, lstatSync, readlinkSync, realpathSync, chmodSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error("This release pipeline currently supports macOS arm64 only.");
}
// The payload carries this very binary, so a Node linked against libnode or Homebrew dylibs
// produces a bundle that only runs on the build machine. Homebrew builds set node_shared.
if (process.config.variables.node_shared) {
  throw new Error(`Refusing to bundle a dynamically linked Node (${process.execPath}); use an official self-contained build.`);
}
const root = process.cwd();
const runtime = path.join(root, "src-tauri/runtime");
const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
// Both ACP adapters ship at the exact versions pinned in package.json (ADR-0003 D7).
const ADAPTER_PACKAGES = ["@agentclientprotocol/claude-agent-acp", "@agentclientprotocol/codex-acp"];
// Each adapter pulls its native binaries from a platform-suffixed optional package; the suffix
// follows Node's platform-arch naming, so this is what npm must have kept for the bundled Node.
const ADAPTER_PLATFORM_PACKAGES = [
  `@openai/codex-${process.platform}-${process.arch}`,
  `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`,
];

rmSync(runtime, { recursive: true, force: true });
rmSync(path.join(root, ".next/standalone"), { recursive: true, force: true });
execFileSync("pnpm", ["build:cli"], { stdio: "inherit" });
execFileSync("pnpm", ["build"], { stdio: "inherit" });
mkdirSync(runtime, { recursive: true });
// Next traces runtime filesystem expressions conservatively. Ship only the compiled server,
// its dependencies and the single workspace template that the Agent reads at runtime.
const server = path.join(runtime, "server");
mkdirSync(server, { recursive: true });
for (const entry of [".next", "node_modules", "package.json", "server.js"]) {
  cpSync(path.join(".next/standalone", entry), path.join(server, entry), { recursive: true, verbatimSymlinks: true });
}
const template = "resources/agent-workspace/AGENTS.md";
mkdirSync(path.dirname(path.join(server, template)), { recursive: true });
cpSync(path.join(".next/standalone", template), path.join(server, template));
cpSync(".next/static", path.join(runtime, "server/.next/static"), { recursive: true });
cpSync("public", path.join(runtime, "server/public"), { recursive: true });
cpSync(process.execPath, path.join(runtime, "node"));
chmodSync(path.join(runtime, "node"), 0o755);
cpSync(path.join(path.dirname(process.execPath), "../LICENSE"), path.join(runtime, "NODE-LICENSE"));
cpSync("scripts/desktop-launcher.cjs", path.join(runtime, "launcher.cjs"));
copyCli();
const adapters = installAdapters();
const manifest = {
  revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  dirty: execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim().length > 0,
  buildId: readFileSync(".next/BUILD_ID", "utf8").trim(),
  // Surfaced in the app's corner so a running window can be told apart from an older copy at a
  // glance — the failure mode that cost a whole review round was two builds looking identical.
  builtAt: new Date().toISOString(),
  commitAt: execFileSync("git", ["show", "-s", "--format=%cI", "HEAD"], { encoding: "utf8" }).trim(),
  node: process.version,
  nodeEngines: packageJson.engines.node,
  platform: `${process.platform}-${process.arch}`,
  adapters,
  files: {},
};
const sessionFile = process.env.WEIBO_SESSION_FILE || ".local/weibo-session.json";
const privateCookie = process.env.WEIBO_COOKIE || (existsSync(sessionFile) ? JSON.parse(readFileSync(sessionFile, "utf8")).cookie : undefined);
function inventory(directory) {
  for (const entry of readdirSync(directory)) {
    const filename = path.join(directory, entry);
    if ([".local", ".git", "weibo-session.json", "weibo-mock-data.json"].includes(entry) || entry.startsWith(".env")) {
      throw new Error(`Private file entered desktop payload: ${path.relative(runtime, filename)}`);
    }
    if (lstatSync(filename).isSymbolicLink()) {
      if (!realpathSync(filename).startsWith(`${runtime}/`)) throw new Error("Symlink escapes desktop payload");
      manifest.files[path.relative(runtime, filename)] = `symlink:${readlinkSync(filename)}`;
    } else if (lstatSync(filename).isDirectory()) inventory(filename);
    else {
      let bytes = readFileSync(filename);
      // The manifest describes the exact bytes that ship, including nested Developer ID seals.
      if (process.env.APPLE_SIGNING_IDENTITY && bytes.length >= 4 &&
          ["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe", "cafebabf"].includes(bytes.subarray(0, 4).toString("hex")) &&
          execFileSync("file", ["-b", filename], { encoding: "utf8" }).includes("Mach-O")) {
        const jit = ["node", "claude", "bun"].includes(path.basename(filename));
        execFileSync("codesign", ["--force", "--options", "runtime", "--timestamp",
          ...(jit ? ["--entitlements", "src-tauri/runtime-entitlements.plist"] : []),
          "--sign", process.env.APPLE_SIGNING_IDENTITY, filename], { stdio: "inherit" });
        bytes = readFileSync(filename);
      }
      if (privateCookie && bytes.includes(Buffer.from(privateCookie))) throw new Error("Credential entered payload");
      manifest.files[path.relative(runtime, filename)] = createHash("sha256").update(bytes).digest("hex");
    }
  }
}
inventory(runtime);
writeFileSync(path.join(runtime, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`Desktop payload: ${manifest.buildId}; ${Object.keys(manifest.files).length} files`);

// The CLI bundle and its shim land on agent PATHs as runtime/cli (ADR-0003 D6, D10). The shim
// runs the bundle with ../node, so it only works from inside the payload layout.
function copyCli() {
  const destination = path.join(runtime, "cli");
  mkdirSync(destination);
  for (const name of ["cli.cjs", "weibo-im"]) {
    cpSync(path.join("dist/cli", name), path.join(destination, name));
    chmodSync(path.join(destination, name), 0o755);
  }
}

// Produces runtime/adapters: a plain node_modules tree holding both ACP adapters (ADR-0003 D7,
// D10). pnpm's layout is a web of symlinks into its virtual store, so npm builds the tree in a
// system temporary directory, outside the repository, where no parent node_modules can satisfy
// a require by accident. Returns the installed adapter versions for the manifest.
function installAdapters() {
  const requested = {};
  for (const name of ADAPTER_PACKAGES) {
    const version = packageJson.dependencies[name];
    if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
      throw new Error(`Adapter ${name} must be pinned to an exact version in package.json, found ${version}`);
    }
    requested[name] = version;
  }
  const staging = mkdtempSync(path.join(os.tmpdir(), "weibo-im-adapters-"));
  try {
    writeFileSync(
      path.join(staging, "package.json"),
      JSON.stringify({ name: "weibo-im-adapters", private: true, dependencies: requested }, null, 2),
    );
    execFileSync(process.execPath, [npmCli(), "install", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error"], {
      cwd: staging,
      stdio: "inherit",
    });
    const installed = {};
    for (const name of ADAPTER_PACKAGES) {
      const packageRoot = path.join(staging, "node_modules", name);
      installed[name] = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8")).version;
      if (installed[name] !== requested[name]) {
        throw new Error(`Adapter ${name} resolved to ${installed[name]}, expected ${requested[name]}`);
      }
      if (!existsSync(path.join(packageRoot, "dist/index.js"))) throw new Error(`Adapter entry missing: ${name}/dist/index.js`);
    }
    for (const name of ADAPTER_PLATFORM_PACKAGES) {
      if (!existsSync(path.join(staging, "node_modules", name, "package.json"))) {
        throw new Error(`Adapter platform package missing from the install: ${name}`);
      }
    }
    // package.json and package-lock.json travel with the tree so the resolved graph stays auditable.
    cpSync(staging, path.join(runtime, "adapters"), { recursive: true, verbatimSymlinks: true });
    return installed;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

// npm ships next to the Node being bundled. Running that copy through process.execPath keeps
// npm's platform filtering of optional dependencies tied to the same Node the payload carries.
function npmCli() {
  const shim = path.join(path.dirname(process.execPath), "npm");
  if (!existsSync(shim)) throw new Error(`npm not found next to ${process.execPath}; use an official Node distribution`);
  return realpathSync(shim);
}

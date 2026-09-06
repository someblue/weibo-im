import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, lstatSync, readlinkSync, realpathSync, chmodSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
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
rmSync(runtime, { recursive: true, force: true });
rmSync(path.join(root, ".next/standalone"), { recursive: true, force: true });
execFileSync("pnpm", ["build"], { stdio: "inherit" });
mkdirSync(runtime, { recursive: true });
cpSync(".next/standalone", path.join(runtime, "server"), { recursive: true, verbatimSymlinks: true });
cpSync(".next/static", path.join(runtime, "server/.next/static"), { recursive: true });
cpSync("public", path.join(runtime, "server/public"), { recursive: true });
cpSync(process.execPath, path.join(runtime, "node"));
chmodSync(path.join(runtime, "node"), 0o755);
cpSync(path.join(path.dirname(process.execPath), "../LICENSE"), path.join(runtime, "NODE-LICENSE"));
cpSync("scripts/desktop-launcher.cjs", path.join(runtime, "launcher.cjs"));
const manifest = {
  revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  dirty: execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim().length > 0,
  buildId: readFileSync(".next/BUILD_ID", "utf8").trim(),
  node: process.version,
  nodeEngines: JSON.parse(readFileSync("package.json", "utf8")).engines.node,
  platform: `${process.platform}-${process.arch}`,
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
      const bytes = readFileSync(filename);
      if (privateCookie && bytes.includes(Buffer.from(privateCookie))) throw new Error("Credential entered payload");
      manifest.files[path.relative(runtime, filename)] = createHash("sha256").update(bytes).digest("hex");
    }
  }
}
inventory(runtime);
writeFileSync(path.join(runtime, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`Desktop payload: ${manifest.buildId}; ${Object.keys(manifest.files).length} files`);

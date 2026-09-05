import { execFileSync } from "node:child_process";
import { cpSync, rmSync, readFileSync, readlinkSync, lstatSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const bundle = "src-tauri/target/release/bundle/macos/Weibo IM.app";
const destination = path.resolve(bundle, "Contents/Resources/runtime");
rmSync(destination, { recursive: true, force: true });
cpSync("src-tauri/runtime", destination, { recursive: true, verbatimSymlinks: true });
const manifest = JSON.parse(readFileSync(path.join(destination, "manifest.json"), "utf8"));
for (const [filename, expected] of Object.entries(manifest.files)) {
  const target = path.join(destination, filename);
  const symbolic = lstatSync(target).isSymbolicLink();
  if (symbolic && !realpathSync(target).startsWith(`${destination}/`)) throw new Error("Bundle symlink escapes runtime");
  const actual = symbolic ? `symlink:${readlinkSync(target)}` : createHash("sha256").update(readFileSync(target)).digest("hex");
  if (actual !== expected) throw new Error(`Bundle inventory mismatch: ${filename}`);
}
console.log(`Verified ${Object.keys(manifest.files).length} payload entries, including pnpm symlinks.`);
execFileSync("codesign", ["--force", "--sign", "-", "--timestamp=none", bundle], { stdio: "inherit" });
execFileSync("codesign", ["--verify", "--deep", "--strict", bundle], { stdio: "inherit" });
console.log("Local ad-hoc bundle seal verified; this is not Developer ID notarization.");

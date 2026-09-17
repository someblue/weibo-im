// Reproducible authentication gate; no production app/session or real account is used.
import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
mkdirSync("src-tauri/runtime", { recursive: true }); // Tauri's resource glob requires the directory.
execFileSync("cargo", ["test", "--manifest-path", "src-tauri/Cargo.toml", "--lib", "login"], { stdio: "inherit" });
execFileSync("pnpm", ["exec", "vitest", "run", "tests/desktop-login.test.ts", "tests/controller.test.ts", "tests/im-read-through.test.ts"], { stdio: "inherit" });
if (process.argv.includes("--native")) {
  if (process.platform !== "darwin") throw new Error("The native login gate requires macOS with a GUI session.");
  execFileSync("cargo", ["run", "--manifest-path", "src-tauri/Cargo.toml", "--example", "login-isolation"], { stdio: "inherit" });
} else {
  console.log("Native WebView gate not run. Use pnpm test:login --native on macOS before desktop acceptance.");
}

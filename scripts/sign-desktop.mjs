import { execFileSync } from "node:child_process";

const bundle = "src-tauri/target/release/bundle/macos/Weibo IM.app";
execFileSync("codesign", ["--force", "--sign", "-", "--timestamp=none", bundle], { stdio: "inherit" });
execFileSync("codesign", ["--verify", "--deep", "--strict", bundle], { stdio: "inherit" });
console.log("Local ad-hoc bundle seal verified; this is not Developer ID notarization.");

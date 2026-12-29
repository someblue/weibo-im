import { readFileSync } from "node:fs";
import { everyChange, lightChange } from "./backup-scope.mjs";

// Compare bytes outside the single canonical application version line.
// Never normalize dependencies, scripts, or other Cargo.lock entries.
const versions = new Map([
  ["package.json", /^\{\n  "name": "weibo-im",\n  "version": "\d+\.\d+\.\d+",\n/],
  ["src-tauri/Cargo.toml", /^\[package\]\nname = "weibo-im"\nversion = "\d+\.\d+\.\d+"\n/],
  ["src-tauri/Cargo.lock", /^\[\[package\]\]\nname = "weibo-im"\nversion = "\d+\.\d+\.\d+"\n/m],
]);

export function checksDiff(from, to) {
  return everyChange(from, to, (file, read) => {
    if (file.startsWith("docs/") || file === "CHANGELOG.md" ||
        file.startsWith("scripts/release/") || file === "tests/desktop_promotion.py") return true;
    const pattern = versions.get(file);
    if (!pattern) return false;
    const normalize = revision => {
      const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(read("show", revision + ":" + file));
      if (!pattern.test(source)) throw new Error("unrecognized version metadata");
      return source.replace(pattern, "<version>\n");
    };
    return normalize(from) === normalize(to);
  });
}

if (import.meta.main) {
  const { GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_SHA } = process.env;
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));
  console.log(lightChange(GITHUB_EVENT_NAME, event, GITHUB_SHA, checksDiff) ? "light" : "full");
}

import { readFileSync } from "node:fs";
import { everyChange, lightChange, versionOnly } from "./backup-scope.mjs";

export function checksDiff(from, to) {
  return everyChange(from, to, (file, read) => {
    if (file.startsWith("docs/") || file === "CHANGELOG.md" ||
        file.startsWith("scripts/release/") || file === "tests/desktop_promotion.py") return true;
    return versionOnly(file, from, to, read);
  });
}

if (import.meta.main) {
  const { GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_SHA } = process.env;
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8"));
  console.log(lightChange(GITHUB_EVENT_NAME, event, GITHUB_SHA, checksDiff) ? "light" : "full");
}

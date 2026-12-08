// Run from the repository root. With a stable tag, require a dated, finalized section.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const read = file => readFileSync(file, "utf8");
const { version } = JSON.parse(read("package.json"));
const tag = process.argv[2];
const releaseVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
if (!releaseVersion.test(version) || (tag !== undefined && tag !== "v" + version)) {
  throw new Error(`Expected a release version and matching tag v${version}`);
}
const metadata = JSON.parse(execFileSync("cargo", [
  "metadata", "--no-deps", "--locked", "--format-version", "1", "--manifest-path", "src-tauri/Cargo.toml",
], { encoding: "utf8" }));
if (metadata.packages.find(pkg => pkg.name === "weibo-im")?.version !== version ||
    JSON.parse(read("src-tauri/tauri.conf.json")).version !== undefined) {
  throw new Error("Keep package.json and Cargo.toml in sync. Tauri inherits the Cargo version.");
}
const lockedPackages = read("src-tauri/Cargo.lock").split(/^\[\[package\]\]$/m);
const appEntry = lockedPackages.find(entry => /^name = "weibo-im"$/m.test(entry));
if (appEntry?.match(/^version = "([^"]+)"$/m)?.[1] !== version) {
  throw new Error("Refresh the weibo-im package version in src-tauri/Cargo.lock");
}
const sections = read("CHANGELOG.md").split(/^## /m).slice(1);
const matches = sections.filter(section => {
  const heading = section.split("\n", 1)[0].trimEnd();
  return heading === version + "（待发布）" ||
    (heading.startsWith(version + " - ") && /^\d{4}-\d{2}-\d{2}$/.test(heading.slice(version.length + 3)));
});
if (matches.length !== 1) throw new Error(`Expected one CHANGELOG section for ${version}`);
if (tag && !matches[0].startsWith(version + " - ")) {
  throw new Error(`Finalize and date the CHANGELOG section before tagging ${tag}`);
}
const notes = matches[0].slice(matches[0].indexOf("\n") + 1).trim();
if (!/^- \S/m.test(notes)) throw new Error(`No release notes for ${version}`);
console.log(notes);

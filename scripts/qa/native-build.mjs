import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { join, resolve } from "node:path";
import { overlay, templates } from "./native-variant.mjs";

export function space(minimum) {
  const stat = fs.statfsSync(".");
  const gib = stat.bavail * stat.bsize / 2 ** 30;
  console.error("Available GiB", gib.toFixed(1));
  if (gib < minimum) throw Error("Insufficient space for QA build");
}

// Call only from an empty, private build tree populated by native.sh.
export function build(slots, revision, commitAt) {
  // The disposable profile must build without a Google Fonts request.
  const layout = "src/app/layout.tsx";
  for (const family of ["geist-latin", "geist-mono-latin"]) {
    fs.copyFileSync("node_modules/next/dist/next-devtools/server/font/" + family + ".woff2", "src/app/" + family + ".woff2");
  }
  fs.writeFileSync(layout, fs.readFileSync(layout, "utf8")
    .replace('import { Geist, Geist_Mono } from "next/font/google";', 'import localFont from "next/font/local";')
    .replace('Geist({', 'localFont({ src: "./geist-latin.woff2",')
    .replace('Geist_Mono({', 'localFont({ src: "./geist-mono-latin.woff2",')
    .replaceAll('subsets: ["latin"],', ''));
  const base = templates(".");
  const target = resolve("src-tauri/target/release/bundle/macos");
  const call = (program, ...args) => execFileSync(program, args, { stdio: ["ignore", 2, 2] });
  const node = (...args) => call(process.execPath, ...args);
  const runtime = "src-tauri/runtime/";
  fs.rmSync("src-tauri/capabilities", { recursive: true });
  fs.mkdirSync("src-tauri/capabilities");
  for (const [index, slot] of slots.entries()) {
    space(index ? 11 : 14);
    const files = overlay(base, slot, revision, commitAt);
    for (const [path, contents] of Object.entries(files)) fs.writeFileSync(path, contents);
    console.error("Building isolated QA host", index + 1);
    if (!index) {
      node("scripts/prepare-desktop.mjs");
    } else {
      // Reuse the Next build, bridges and Cargo dependencies. Only the host, launcher
      // and CLI carry instance-specific constants. Re-inventory the changed bytes.
      node("scripts/build-cli.mjs", runtime + "cli");
      fs.copyFileSync("scripts/desktop-launcher.cjs", runtime + "launcher.cjs");
      const manifest = JSON.parse(fs.readFileSync(runtime + "manifest.json"));
      for (const name of ["launcher.cjs", "cli/cli.cjs", "cli/weibo-im"]) {
        assert.ok(manifest.files[name]);
        manifest.files[name] = createHash("sha256").update(fs.readFileSync(runtime + name)).digest("hex");
      }
      fs.unlinkSync(runtime + "cli/weibo-im.cmd");
      fs.writeFileSync(runtime + "manifest.json", JSON.stringify(manifest, null, 2));
    }
    const pinned = JSON.parse(fs.readFileSync(runtime + "manifest.json"));
    pinned.qaSlot = slot.identifier;
    pinned.qaPort = slot.port;
    fs.writeFileSync(runtime + "manifest.json", JSON.stringify(pinned, null, 2));
    space(11);
    node("node_modules/@tauri-apps/cli/tauri.js", "build", "--ci", "--bundles", "app");
    const bundle = join(target, slot.name + ".app");
    const plist = join(bundle, "Contents/Info.plist");
    call("/usr/libexec/PlistBuddy", "-c", "Add :LSBackgroundOnly bool true", plist);
    node("scripts/sign-desktop.mjs");
    const get = key => execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :" + key, plist], { encoding: "utf8" }).trim();
    assert.equal(get("CFBundleIdentifier"), slot.identifier);
    assert.equal(get("LSBackgroundOnly"), "true");
    slot.bundle = resolve(slot.name + ".app");
    slot.binary = join(slot.bundle, "Contents/MacOS", get("CFBundleExecutable"));
    fs.renameSync(bundle, slot.bundle);
    assert.ok(fs.existsSync(slot.binary));
    space(9);
  }
}

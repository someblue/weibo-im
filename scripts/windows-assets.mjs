// Generate a compile-time allowlist. The guest server cannot translate a URL to a disk path.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const mime = { js: "text/javascript", css: "text/css", ico: "image/x-icon", woff2: "font/woff2" };
const index = "server/.next/server/app/index.html";

export function assets(root, revision) {
  const manifest = JSON.parse(readFileSync(join(root, "manifest.json")));
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.equal(manifest.revision, revision);
  assert.match(manifest.buildId, /^[a-zA-Z0-9_-]{8,64}$/);
  const lines = ['const BUILD: &str = "' + manifest.buildId + '";', 'const COMMIT: &str = "' + revision + '";',
    "static FILES: &[(&str, &str, &[u8])] = &["];
  for (const name of Object.keys(manifest.files).sort()) {
    if (name !== index && !name.startsWith("server/.next/static/")) continue;
    const url = name === index ? "/" : name.replace("server/.next/", "/_next/");
    const type = name === index ? "text/html; charset=utf-8" : mime[name.split(".").pop()];
    const buildFile = ["_buildManifest.js", "_clientMiddlewareManifest.js", "_ssgManifest.js"]
      .some(file => name === "server/.next/static/" + manifest.buildId + "/" + file);
    assert.ok(type && (name === index || buildFile ||
      /^server\/\.next\/static\/(chunks|media)\/[A-Za-z0-9_.-]+\.(js|css|woff2|ico)$/.test(name)));
    assert.ok(lstatSync(join(root, name)).isFile());
    assert.equal(sha256(readFileSync(join(root, name))), manifest.files[name]);
    lines.push('("' + url + '", "' + type + '", include_bytes!("../runtime/' + name + '")),');
  }
  for (const type of ["text/html", "text/javascript", "text/css"]) assert.ok(lines.some(line => line.includes(type)));
  return lines.join("\n") + "\n];\n";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.platform, "win32");
  assert.equal(process.env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(process.env.GITHUB_WORKFLOW, "Windows desktop packages");
  assert.equal(process.env.GITHUB_REF_TYPE, "branch");
  assert.match(process.env.GITHUB_REF_NAME, /^qa\/windows-probe-[0-9a-f]{16}$/);
  const response = readFileSync("src-tauri/target/qa-contacts.json");
  assert.equal(sha256(response), "ec6816976a450197528fe578aafee4d1c350cd668b782db730f68ab5fb958024");
  const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json"));
  const tag = process.env.GITHUB_REF_NAME.slice(-16);
  assert.equal(config.identifier, "com.someblue.weibo-im.qa-" + tag);
  assert.equal(config.mainBinaryName, "im-qa-" + tag);
  assert.equal(config.bundle.resources, undefined);
  const path = "src-tauri/runtime/manifest.json";
  const manifest = JSON.parse(readFileSync(path));
  manifest.qaSlot = config.identifier;
  manifest.dirty = true;
  writeFileSync(path, JSON.stringify(manifest, null, 2));
  const table = assets("src-tauri/runtime", process.env.GITHUB_SHA);
  writeFileSync("src-tauri/target/windows-assets.rs", table, { flag: "wx" });
  console.log("QA static inventory SHA256", sha256(table));
}

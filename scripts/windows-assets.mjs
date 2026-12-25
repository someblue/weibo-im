// Generate a compile-time allowlist. The guest server cannot translate a URL to a disk path.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const mime = { js: "text/javascript", css: "text/css", ico: "image/x-icon", woff2: "font/woff2" };
const index = "server/.next/server/app/index.html";

// Match the pinned Next printer. Unknown URL forms or a changed document layout
// need review before expanding the local server's allowlist.
export function checkPage(html, buildId, types) {
  assert.ok(html.includes(String.raw`\"b\":\"${buildId}\"`), "homepage build ID");
  let scripts = 0, styles = 0;
  for (const [, script, link] of html.replace(/<!--[\s\S]*?-->/g, "")
    .matchAll(/<script\b([^>]*)>[\s\S]*?<\/script\s*>|<link\b([^>]*)>/gi)) {
    const attrs = script ?? link;
    const attr = name => attrs.match(new RegExp('\\s' + name + '="([^"]*)"', "i"))?.[1];
    if (script !== undefined) {
      if (!/\ssrc\b/i.test(script)) continue;
      assert.equal(types.get(attr("src")), "text/javascript", "missing script");
      scripts++;
    } else if (attr("rel") === "stylesheet") {
      assert.equal(types.get(attr("href")), "text/css", "missing stylesheet");
      styles++;
    } else if (attr("rel") === "preload") {
      const type = { script: "text/javascript", font: "font/woff2", style: "text/css" }[attr("as")];
      assert.ok(type && types.get(attr("href")) === type, "missing preload");
    }
  }
  assert.ok(scripts && styles, "homepage requires script and stylesheet");
}

export function assets(root, revision, arch) {
  const manifest = JSON.parse(readFileSync(join(root, "manifest.json")));
  assert.ok(["arm64", "x64"].includes(arch), "unsupported target");
  assert.equal(manifest.platform, "win32-" + arch, "wrong target");
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.equal(manifest.revision, revision);
  assert.match(manifest.buildId, /^[a-zA-Z0-9_-]{8,64}$/);
  function checked(name) {
    assert.ok(lstatSync(join(root, name)).isFile());
    const bytes = readFileSync(join(root, name));
    assert.ok(bytes.length > 0 && sha256(bytes) === manifest.files[name], "asset integrity");
    return bytes;
  }
  assert.equal(checked("server/.next/BUILD_ID").toString().trim(), manifest.buildId, "wrong BUILD_ID");
  const types = new Map();
  let html;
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
    const bytes = checked(name);
    if (name === index) html = bytes.toString();
    types.set(url, type);
    lines.push('("' + url + '", "' + type + '", include_bytes!("../runtime/' + name + '")),');
  }
  assert.ok(html, "missing homepage");
  checkPage(html, manifest.buildId, types);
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
  const table = assets("src-tauri/runtime", process.env.GITHUB_SHA, process.arch);
  writeFileSync("src-tauri/target/windows-assets.rs", table, { flag: "wx" });
  console.log("QA static inventory SHA256", sha256(table));
}

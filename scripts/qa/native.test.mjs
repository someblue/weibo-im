import test from "node:test";
import assert from "node:assert/strict";
import { root } from "./catalog.mjs";
import { overlay, templates, variant } from "./native-variant.mjs";

test("only the QA archive has a private origin, hidden WebView and no sensitive handlers", () => {
  const source = templates(root);
  const first = variant(50101), second = variant(50102);
  assert.notEqual(first.identifier, second.identifier);
  assert.throws(() => variant(43183));
  for (const slot of [first, second]) {
    const files = overlay(source, slot, "a".repeat(40), "timestamp");
    const lib = files["src-tauri/src/lib.rs"];
    assert.match(lib, /let mut app = builder/);
    assert.match(lib, /!view.configuration\(\).websiteDataStore\(\).isPersistent\(\)/);
    assert.match(lib, /ActivationPolicy::Prohibited[\s\S]+app\.run/);
    assert.match(lib, /\.focused\(false\)\s+\.incognito\(true\)/);
    assert.match(lib, /\.visible\(false\)/);
    assert.doesNotMatch(lib, /\.show\(|activate_existing_instance|runModal|start_renewal|invoke_handler|plugin_updater|plugin_notification/);
    const runtime = files["src-tauri/src/runtime.rs"];
    assert.match(runtime, /command.env_clear/);
    assert.doesNotMatch(runtime, /login_env::capture|download_dir\(|43183/);
    const acl = JSON.parse(files["src-tauri/capabilities/qa.json"]);
    assert.deepEqual(acl.remote.urls, ["http://127.0.0.1:" + slot.port]);
    assert.deepEqual(acl.permissions, ["core:window:allow-is-visible"]);
    const conf = JSON.parse(files["src-tauri/tauri.conf.json"]);
    assert.equal(conf.identifier, slot.identifier);
    assert.deepEqual(conf.plugins, {});
    assert.ok(files["src/cli/client.ts"].includes('baseUrl !== "' + acl.remote.urls[0] + '"'));
    assert.doesNotMatch(files["src/cli/discovery.ts"], /43183/);
    assert.doesNotMatch(files["scripts/prepare-desktop.mjs"], /execFileSync\("git"/);
  }
  assert.deepEqual(source, templates(root));
  source["src-tauri/src/runtime.rs"] = "";
  assert.throws(() => overlay(source, first, "a".repeat(40), "timestamp"), /QA seam/);
});

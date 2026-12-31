import test from "node:test";
import { runInNewContext } from "node:vm";
import { PassThrough } from "node:stream";
import { foregroundCheck } from "./native-verify.mjs";
import assert from "node:assert/strict";
import { root } from "./catalog.mjs";
import { overlay, templates, variant, stressPipes } from "./native-variant.mjs";

test("only the QA archive has a private origin, hidden WebView and no sensitive handlers", () => {
  const source = templates(root);
  const first = variant(50101), second = variant(50102);
  assert.notEqual(first.identifier, second.identifier);
  assert.throws(() => variant(43183));
  for (const slot of [first, second]) {
    const files = overlay(source, slot, "a".repeat(40), "timestamp");
    const lib = files["src-tauri/src/lib.rs"];
    assert.match(lib, /generate_handler!\[support::read_desktop_log\]/);
    assert.match(lib, /readQaLog\('stale'\).*readQaLog\('qa'\)/);
    assert.doesNotMatch(files["src/app/api/desktop/support/route.ts"], /await supportReply/);
    assert.match(lib, /let mut app = builder/);
    assert.match(lib, /!view.configuration\(\).websiteDataStore\(\).isPersistent\(\)/);
    assert.match(lib, /ActivationPolicy::Prohibited[\s\S]+app\.run/);
    assert.match(lib, /\.focused\(false\)\s+\.incognito\(true\)/);
    assert.match(lib, /\.visible\(false\)/);
    assert.doesNotMatch(lib, /\.show\(|activate_existing_instance|runModal|start_renewal|support_request|plugin_updater|plugin_notification/);
    const runtime = files["src-tauri/src/runtime.rs"];
    assert.match(runtime, /command.env_clear/);
    assert.doesNotMatch(runtime, /login_env::capture|download_dir\(|43183/);
    const acl = JSON.parse(files["src-tauri/capabilities/qa.json"]);
    assert.deepEqual(acl.remote.urls, ["http://127.0.0.1:" + slot.port]);
    assert.deepEqual(acl.permissions, ["core:window:allow-is-visible", "allow-read-desktop-log"]);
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

test("only explicit L2 builds can show the isolated window after hidden verification", () => {
  const source = templates(root);
  const slot = variant(50103);
  const hidden = overlay(source, slot, "b".repeat(40), "timestamp");
  const visible = overlay(source, { ...slot, foreground: true }, "b".repeat(40), "timestamp");
  const host = "src-tauri/src/lib.rs";
  assert.match(visible[host], /if show_requested[\s\S]+ActivationPolicy::Accessory[\s\S]+window.show\(\)/);
  assert.doesNotMatch(visible[host], /support_request|start_renewal|activate_existing_instance/);
  assert.doesNotMatch(hidden[host], /show_requested/);
  assert.deepEqual({ ...visible, [host]: hidden[host] }, hidden);
});

test("L2 requires an interactive handoff and ends after two minutes", async t => {
  const closed = new Promise(() => {});
  const pipe = new PassThrough();
  pipe.end("show\n");
  assert.equal(await foregroundCheck(pipe, closed, assert.fail), false);
  const terminal = () => Object.assign(new PassThrough(), { isTTY: true });
  const skip = terminal();
  const skipped = foregroundCheck(skip, closed, assert.fail);
  skip.end("\n");
  assert.equal(await skipped, false);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const input = terminal();
  const ready = Promise.withResolvers();
  const shown = foregroundCheck(input, closed, ready.resolve);
  input.write("show\n");
  await ready.promise;
  t.mock.timers.tick(120000);
  assert.equal(await shown, true);
  input.end();
});

test("QA waits for both synthetic writes before the service can signal ready", () => {
  const code = stressPipes('require(path.join(__dirname, "server/server.js"));');
  for (const first of ["stdout", "stderr"]) {
    const done = {};
    const pipe = name => ({ write(_chunk, callback) { done[name] = callback; } });
    let started = 0;
    runInNewContext(code, {
      __dirname: "", path: { join: () => "test" }, require: () => started++,
      process: { stdout: pipe("stdout"), stderr: pipe("stderr") },
    });
    assert.equal(started, 0);
    done[first]();
    assert.equal(started, 0);
    done[first === "stdout" ? "stderr" : "stdout"]();
    assert.equal(started, 1);
  }
});

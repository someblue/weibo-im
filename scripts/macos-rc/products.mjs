import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";

// A version is not a build identity. Only these complete Git commits were reviewed.
export const base = "d378eebaec0e0a524afdbb6d7f0276570d064bb5";
export const previous = "463bfad0da3ecff9308122a999368a85f84596db";
export const quotes = "b9a65ccbb0ac7e6814d8a83878bb154639eb04ae";
const products = new Map([
  [base, { version: "0.4.2", tree: "b01a1361e5ab092efe4e725762980e56db2021c5" }],
  [previous, { version: "0.4.3", tree: "b0f1a98a58e778ad438e189799cd7993fc0211ea" }],
  [quotes, { version: "0.4.3", tree: "5fa62f1dd2eef69c581088863baad4bfb9c21746" }],
]);

export function reviewedProduct(revision) {
  const product = products.get(revision);
  if (!product) throw Error("Unreviewed product commit");
  return Object.freeze(product);
}

// Check the same payload before either verifier can start a process. Never
// follow a nested directory link or accept a manifest that omits a file.
export function checkedRuntime(input, revision) {
  const { version } = reviewedProduct(revision);
  const runtime = realpathSync(input);
  const read = name => readFileSync(join(runtime, name), "utf8");
  assert.ok(lstatSync(join(runtime, "manifest.json")).isFile());
  const manifest = JSON.parse(read("manifest.json"));
  assert.equal(manifest.revision, revision);
  assert.equal(manifest.dirty, true);
  assert.equal(manifest.platform, "darwin-arm64");
  assert.ok(manifest.buildId);
  const files = new Map(Object.entries(manifest.files));
  for (const name of ["node", "launcher.cjs", "cli/weibo-im", "cli/cli.cjs", "server/.next/BUILD_ID", "server/package.json"]) {
    assert.ok(files.has(name), "Missing runtime entry: " + name);
  }
  function check(parent) {
    for (const entry of readdirSync(join(runtime, parent), { withFileTypes: true })) {
      const name = join(parent, entry.name);
      const file = join(runtime, name);
      assert.ok(realpathSync(file).startsWith(runtime + "/"));
      if (entry.isDirectory()) check(name);
      else if (name === "manifest.json") assert.ok(entry.isFile());
      else {
        assert.ok(entry.isFile() || entry.isSymbolicLink());
        assert.equal(entry.isSymbolicLink() ? "symlink:" + readlinkSync(file)
          : createHash("sha256").update(readFileSync(file)).digest("hex"), files.get(name), name);
        files.delete(name);
      }
    }
  }
  check("");
  assert.equal(files.size, 0);
  assert.equal(manifest.buildId, read("server/.next/BUILD_ID").trim());
  assert.equal(JSON.parse(read("server/package.json")).version, version);
  return { runtime, manifest, version };
}

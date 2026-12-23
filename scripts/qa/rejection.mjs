import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

function cli(s) {
  return s.cli ?? join(s.payload, "cli/weibo-im");
}
function options(s) {
  return { cwd: s.cwd ?? s.home, env: s.env, timeout: 10000, encoding: "utf8" };
}
function counter(s) {
  const file = join(s.data ?? s.cwd, "qa-cli-count");
  assert.ok(existsSync(file), "positive control missing CLI requests");
  return readFileSync(file).length;
}

export function rejectCross(a, b) {
  for (const [source, target] of [[a, b], [b, a]]) {
    const before = counter(target);
    const result = spawnSync(cli(source), ["whoami", "--server", "http://127.0.0.1:" + target.port], options(source));
    assert.equal(result.status, 3);
    assert.match(result.stderr, /QA wrong destination/);
    assert.equal(counter(target), before);
  }
}

// Only after the owned server has exited. First leave stale metadata intact,
// then bind it to this controlled listener to independently exercise health checks.
export async function rejectRebound(s) {
  const file = join(s.data ?? s.cwd, "runtime.json");
  const old = JSON.parse(readFileSync(file));
  const paths = [];
  let health;
  const server = createServer((req, res) => {
    paths.push(req.url);
    res.end(JSON.stringify(health));
  });
  server.listen(s.port, "127.0.0.1");
  await once(server, "listening");
  try {
    const probe = async (reason, expected) => {
      paths.length = 0;
      const child = spawn(cli(s), ["whoami", "--json"], options(s));
      let err = "";
      child.stderr.on("data", data => err += data);
      const [code] = await once(child, "close");
      assert.equal(code, 3, err);
      assert.match(err, reason);
      assert.deepEqual(paths, expected);
    };
    await probe(/QA missing or stale owner/, []);
    const owner = { ...old, serverPid: process.pid, parentPid: process.ppid };
    writeFileSync(file, JSON.stringify(owner));
    for (const key of ["buildId", "revision", "instance", "serverPid"]) {
      health = { service: "weibo-im-desktop", ...owner, [key]: "other" };
      await probe(/QA wrong candidate/, ["/api/desktop/health"]);
    }
  } finally {
    server.close();
    writeFileSync(file, JSON.stringify(old));
  }
}

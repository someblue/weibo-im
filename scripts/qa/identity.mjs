// Only applied to a temporary archive. Each CLI is paired with its adjacent manifest.
// The health route is shared between both packaged variants, with a new UUID per boot.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function once(text, from, to) {
  const count = typeof from === "string" ? text.split(from).length - 1 :
    [...text.matchAll(new RegExp(from.source, "g"))].length;
  assert.equal(count, 1, "check QA seam " + from);
  return text.replace(from, to);
}

const client = "src/cli/client.ts", http = "src/cli/http.ts", health = "src/app/api/desktop/health/route.ts";
export const identityFiles = [client, http, health];

export function identity(base, revision, slot) {
  assert.match(revision, /^[a-f0-9]{40}$/);
  const expected = slot ? `"${slot.identifier}"` : "manifest.qaSlot";
  const profile = slot ? `join(homedir(), "Library/Application Support", ${expected})` : "join(__dirname, '../data')";
  const target = slot ? `"http://127.0.0.1:${slot.port}"` : '"http://127.0.0.1:" + manifest.qaPort';
  const guard = `
import { ServiceUnavailableError } from "./errors";
import { readFileSync } from "node:fs";
import { join } from "node:path";
${slot ? 'import { homedir } from "node:os";' : ""}
import { execFileSync } from "node:child_process";

function qaOwner(baseUrl: string) {
  let reason = "QA missing or stale owner";
  try {
    const manifest = JSON.parse(readFileSync(join(__dirname, "../manifest.json"), "utf8"));
    if (baseUrl !== ${target}) {
      reason = "QA wrong destination";
      throw Error();
    }
    const rt = JSON.parse(readFileSync(join(${profile}, "runtime.json"), "utf8"));
    if (rt.port !== manifest.qaPort || !Number.isInteger(rt.port) || rt.port < 49152 || rt.port > 65535 ||
        !rt.qaSlot || rt.qaSlot !== ${expected} || rt.qaSlot !== manifest.qaSlot ||
        !/^[a-f0-9-]{36}$/.test(rt.instance) || manifest.revision !== "${revision}" ||
        rt.revision !== manifest.revision || !manifest.buildId || rt.buildId !== manifest.buildId ||
        !Number.isSafeInteger(rt.parentPid) || rt.parentPid < 2 ||
        !Number.isSafeInteger(rt.serverPid) || rt.serverPid < 2) throw Error();
    const run = (command: string, ...args: string[]) => execFileSync(command, args,
      { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] });
    const pid = String(rt.serverPid);
    if (Number(run("/bin/ps", "-o", "ppid=", "-p", pid)) !== rt.parentPid ||
        !run("/usr/sbin/lsof", "-nP", "-a", "-p", pid, "-iTCP:" + rt.port, "-sTCP:LISTEN", "-Fn")
          .split("\\n").includes("n127.0.0.1:" + rt.port)) throw Error();
    return rt;
  } catch {
    throw new ServiceUnavailableError(reason);
  }
}
`;
  const guarded = once(base[client], "const client = new ApiClient(baseUrl);",
    "const owner = qaOwner(baseUrl);\n  const client = new ApiClient(baseUrl);");
  // Verify ownership before /resolve, even when the replacement listener
  // advertises an older protocol or the real registry has no accounts.
  const check = once(
    once(guarded, "await client.probeHealth()", "await client.probeHealth(owner)"),
    "async probeHealth()", "async probeHealth(owner: ReturnType<typeof qaOwner>)"
  );
  let transport = once(base[http], /const agent = isSecure[\s\S]*?new http.Agent\(\{ keepAlive: false \}\);/,
    "const agent = qaConnection;");
  // Business requests may only reuse the socket which actually answered health.
  transport = once(transport, 'response.on("end", () => {\n          agent.destroy();',
    `response.on("end", () => {
          agent.createConnection = () => { throw Error("QA connection closed"); };`);
  return {
    [health]: once(base[health], 'service: "weibo-im-desktop",',
      'service: "weibo-im-desktop", instance: process.env.WEIBO_QA_INSTANCE, serverPid: process.pid,'),
    [client]: guard + once(check, 'if (health?.service !== DESKTOP_SERVICE_NAME)', `if (health?.instance !== owner.instance || health.serverPid !== owner.serverPid ||
        health.revision !== owner.revision || health.buildId !== owner.buildId ||
        qaOwner(this.baseUrl).instance !== owner.instance) throw new ServiceUnavailableError("QA wrong candidate");
    if (health?.service !== DESKTOP_SERVICE_NAME)`),
    [http]: transport + "\nconst qaConnection = new http.Agent({ keepAlive: true, maxSockets: 1 });\n",
  };
}

export function installServiceGuard(revision) {
  const source = Object.fromEntries(identityFiles.map(path => [path, readFileSync(path, "utf8")]));
  for (const [path, text] of Object.entries(identity(source, revision))) writeFileSync(join(process.cwd(), path), text);
}

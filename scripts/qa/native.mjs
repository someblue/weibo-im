import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { basename } from "node:path";
import { build } from "./native-build.mjs";
import { variant } from "./native-variant.mjs";

const [revision, stamp, ...args] = process.argv.slice(2);
assert.match(revision, /^[a-f0-9]{40}$/);
assert.match(basename(process.cwd()), /^im-native\.[a-zA-Z0-9]{8}$/);
assert.equal(process.platform, "darwin");
assert.ok(!(args.includes("--build-only") && args.includes("--hold")));
const foreground = args.includes("--foreground");
assert.ok(!foreground || !args.some(arg => ["--pair", "--hold", "--build-only"].includes(arg)),
  "--foreground requires a single interactive host");
const slots = [];
try {
  for (let index = 0; index < (args.includes("--pair") ? 2 : 1); index++) {
    const socket = createServer(c => c.destroy());
    socket.listen(0, "127.0.0.1");
    await once(socket, "listening");
    slots.push({ ...variant(socket.address().port), socket, foreground });
  }
  build(slots, revision, stamp);
  if (!args.includes("--build-only")) {
    const { verify } = await import("./native-verify.mjs");
    await verify(slots, revision, args.includes("--hold"));
  }
} finally {
  for (const { socket } of slots) if (socket.listening) socket.close();
}

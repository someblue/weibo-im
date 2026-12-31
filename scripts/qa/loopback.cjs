// Loaded only in the two QA services and their CLI. Refuse discovery fallback
// (including the release port) BEFORE opening a socket.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- synchronous CommonJS preload before any sockets open
const { Socket } = require("node:net");
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (options?.host !== "127.0.0.1" || String(options.port) !== process.env.PORT ||
      !Number(options.port) || [3000, 43183, 43184].includes(Number(options.port))) {
    throw new Error("QA refused an unexpected socket destination");
  }
  return connect.apply(this, args);
};

// Count requests from the CLI without recording headers, URLs or bodies.
if (process.argv[1]?.endsWith("/launcher.cjs")) {
  const { Server } = process.getBuiltinModule("node:http");
  const emit = Server.prototype.emit;
  Server.prototype.emit = function (event, ...args) {
    if (event === "request" && args[0].url === "/qa-log-check") {
      const digest = args[0].headers["x-qa-digest"];
      if (/^[0-9a-f]{64}$/.test(digest)) {
        process.getBuiltinModule("node:fs").writeFileSync(process.env.WEIBO_IM_DATA_DIR + "/qa-log-check", digest);
      }
      args[1].end();
      return true;
    }
    if (event === "request" && args[0].headers["user-agent"] === "weibo-im-cli") {
      process.getBuiltinModule("node:fs").appendFileSync(process.env.WEIBO_IM_DATA_DIR + "/qa-cli-count", ".");
    }
    return emit.call(this, event, ...args);
  };
}

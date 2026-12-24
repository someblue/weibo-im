// Only loaded by verify-package.mjs in its child. The fixture never opens an outbound socket.
const fs = process.getBuiltinModule("node:fs");
const net = process.getBuiltinModule("node:net");
const path = process.getBuiltinModule("node:path");
const log = label => fs.appendFileSync(path.join(process.env.HOME, "requests"), label + "\n");
function forbidden() {
  log("forbidden");
  throw Error("Network operation blocked by QA fixture");
}
net.Socket.prototype.connect = forbidden;
const { WEIBO_QA_OWNER: owner, WEIBO_QA_PEER: peer } = process.env;
const scenario = process.env.QA_MOCK_CASE;
if (scenario) {
  const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[1]), "manifest.json"), "utf8"));
  if (!process.env.QA_FIXTURE_REVISION || manifest.revision !== process.env.QA_FIXTURE_REVISION) forbidden();
}

// An incomplete initial DM page. The first probe also discovers an unvisited
// neighbour, plus the next exact target only in the context case.
function quoteHistory(cursor) {
  let ids;
  if (cursor === "0") {
    log("latest");
    ids = Array.from({ length: 23 }, (_, i) => 23 - i).filter(id => ![9, 12, 14, 16].includes(id));
  } else if (cursor === "15") {
    log("lookup-14");
    ids = scenario === "quote-context" ? [14, 12, 9] : [14, 12];
  } else if (cursor === "10" && scenario === "quote-probe") {
    log("lookup-9");
    ids = [9];
  } else return forbidden();
  return Response.json({ direct_messages: ids.map(n => ({
    id: String(n), text: "offline-row-" + n + ".", time: 1700000000 + n,
    sender_id: n % 2 ? owner : peer, recipient_id: n % 2 ? peer : owner,
    ...(n === 23 && { source_msg_id: "14" }), ...(n === 14 && { source_msg_id: "9" }),
  })) });
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input.url ?? input);
  const headers = new Headers(init.headers ?? input.headers);
  const method = init.method ?? input.method ?? "GET";
  if (!headers.has("cookie")) return forbidden();
  if (url.href === "https://weibo.com/" && method === "GET") {
    log("verify");
    const idstr = fs.readFileSync(path.join(process.env.HOME, "identity"), "utf8");
    const config = scenario === "home-duplicate" ? '{"user":{"idstr":"23","idstr":"21"}}'
      : JSON.stringify({ user: { id: scenario === "home-conflict" ? "23" : idstr, idstr } });
    return new Response('<script>window.$CONFIG = ' + config + ';</script>');
  }
  if (url.origin !== "https://api.weibo.com") return forbidden();
  const prefix = "/webim/2/direct_messages/";
  const q = url.searchParams;
  const quotes = scenario === "quote-context" || scenario === "quote-probe";
  if (quotes && method !== "GET") return forbidden();
  if (url.pathname === prefix + "conversation.json" && method === "GET" &&
      q.getAll("uid").length === 1 && q.get("uid") === peer && q.get("is_include_group") === "0") {
    if (quotes) return quoteHistory(q.get("max_id"));
    const before = Number(q.get("max_id")) || 81;
    log(before === 81 ? "latest" : "older");
    // Kill only this synthetic service after the hidden test window has reached the designated DM.
    if (scenario === "native-exit") setTimeout(() => process.exit(67), 600);
    const direct_messages = [];
    for (let n = before - 1; n > 0 && direct_messages.length < Number(q.get("count")); n--) {
      const sender = n % 2 ? owner : peer;
      direct_messages.push({
        id: String(n), text: "fixture-row-" + n, time: 1700000000 + n, sender_id: sender,
        recipient_id: sender === owner ? peer : owner, ...(n === 80 && { source_msg_id: "79" }),
      });
    }
    if (scenario === "history-duplicate") {
      return new Response('{"direct_messages":[{"id":80,"sender_id":23,"sender_id":22,"recipient_id":21}]}');
    }
    if (scenario === "history-alias") direct_messages[0].sender = { id: peer, idstr: "23" };
    if (scenario === "history-recipient") direct_messages[0].recipient = { id: "23" };
    if (scenario === "history-id") direct_messages[0].idstr = "79";
    if (scenario === "history-group") return Response.json({ gid: "23", direct_messages });
    return Response.json({ direct_messages });
  }
  if (url.pathname === prefix + "new.json" && method === "POST") {
    const body = new URLSearchParams(init.body ?? await input.text());
    if (body.getAll("uid").length !== 1 || body.get("uid") !== peer ||
        body.get("text") !== "fixture-text" || body.get("source") !== "209678993" || body.get("is_encoded") !== "0" ||
        body.get("decodetime") !== "1" || body.has("fids") || body.has("id")) return forbidden();
    const reference = body.get("source_msg_id");
    if (body.get("extensions") !== JSON.stringify({ clientid: "", ...(reference && { source_msg_id: reference }) })) return forbidden();
    log("send");
    if (scenario === "ack-timeout") throw Error("simulated lost receipt");
    if (scenario === "ack-duplicate") return new Response('{"id":81,"sender_id":23,"sender_id":21,"recipient_id":22}');
    if (scenario === "ack-only-id") return Response.json({ id: "81" });
    if (scenario === "ack-accepted") return Response.json({ id: "81", result: true, recipient_id: peer });
    if (scenario === "ack-sender") return Response.json({ id: "81", sender_id: "23", recipient_id: peer });
    if (scenario === "ack-group") return Response.json({ id: "81", sender_id: owner, recipient_id: peer, gid: peer });
    if (scenario === "ack-reversed") return Response.json({ id: "81", sender_id: peer, recipient_id: owner });
    return Response.json({ id: "81", recipient_id: peer, sender_id: owner });
  }
  return forbidden();
};

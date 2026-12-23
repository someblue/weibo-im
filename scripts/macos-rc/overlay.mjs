import { readFileSync } from "node:fs";

const template = name => readFileSync(new URL(name + ".in", import.meta.url), "utf8");

// Reuse the product's lossless ID handling and duplicate-key detector, including escaped keys.
export function parser(source) {
  const body = source.slice(source.indexOf("const messageIdFields"), source.indexOf("async function readMessageJson"));
  if (!body.includes("if (wireKeys !== parsedKeys) onDuplicateKeys();")) throw Error("Review the wire parser");
  return body.replace("function parseMessageJson", "export function parseMessageJson") +
    'export function strictJson(text: string) {\n  return parseMessageJson(text, () => { throw Error("Ambiguous JSON"); });\n}\n';
}

export function overlay({ commit, git, edit, put, replace }) {
  const caps = git(["ls-tree", "-r", "--name-only", commit, "--", "src-tauri/capabilities"]).trim().split("\n");
  git(["update-index", "--force-remove", "--", ...caps.filter(path => !path.endsWith("/default.json"))]);
  edit("src-tauri/capabilities/default.json", () => JSON.stringify({
    identifier: "default", windows: ["main"], permissions: [],
  }, null, 2) + "\n");
  edit("src-tauri/src/lib.rs", () => replace(template("lib.rs"), "__PRODUCT_SHA__", commit));
  edit("src/instrumentation.ts", () => "export function register() {}\n");
  edit("src/cli/main.ts", () => template("cli.ts"));
  edit("src/cli/discovery.ts", text => replace(replace(text.slice(0, text.indexOf("  if (serverFlag !== undefined)")),
    "43183", "43242"), "com.someblue.weibo-im", "com.someblue.weibo-im.rc2.local") +
    '  throw new UsageError("No CLI connections in QA");\n}\n');
  edit("src/app/api/desktop/health/route.ts", text => replace(text, 'service: "weibo-im-desktop",',
    'service: "weibo-im-desktop",\n    instance: process.env.WEIBO_QA_INSTANCE, serverPid: process.pid,'));
  edit("src/app/page.tsx", source => {
    const page = template("page.tsx");
    return source.includes("retryPollGap") ? page : replace(page, "retryPollGap, ", "")
      .replace(/^(?: +)(?:historyError|pollGap|retryingGap|onRetryGap|backfillRevision)=.*\n/gm, "");
  });
  edit("src/proxy.ts", () => template("proxy.ts"));
  edit("scripts/build-cli.mjs", source => replace(source,
    "directory=$(dirname \"$0\")", 'unset NODE_OPTIONS NODE_PATH\ndirectory=$(/usr/bin/dirname "$0")')
    .replace(/# The packaged payload[\s\S]*?exec node .*?\n/, 'exec "$directory/../node" "$directory/cli.cjs" "$@"\n'));
  edit("src/client/im/transport.ts", text => replace(text, "await fetch(", "await scopedFetch(") + "\n" + template("transport.ts"));
  edit("src/components/im/MessageComposer.tsx", text => {
    const noFiles = text.replace(/  async function pasteWeiboImage[\s\S]*?\n  }\n/, "  async function pasteWeiboImage() {}\n")
      .replace(/  function attach\([\s\S]*?\n  }\n/, "  function attach(_files: FileList | File[]) {}\n")
      .replace(/          <ComposerEmotions [\s\S]*?(?=          <div className="ml-auto)/, "");
    if (noFiles.includes('type="file"') || noFiles.includes("await fetchPastedImage")) throw Error("Unexpected file input");
    return replace(noFiles, "event.preventDefault();\n    if (pending.current.has(conversationKey)",
      'event.preventDefault();\n    if (draft.attachments.length) return;\n    if (pending.current.has(conversationKey)');
  });
  put("src/server/dm-scope.ts", template("scope.ts"));
  put("src/server/qa-profile.ts", template("profile.ts"));
  edit("src/server/weibo/session.ts", text => {
    const parsed = replace(text, 'JSON.parse(fs.readFileSync(resolveSessionFilePath(), "utf8"))', "strictJson(readPrivateSession(resolveSessionFilePath()))");
    const guarded = replace(parsed, "return credentialFrom(record.cookie, record.uid);",
      'if (record.uid !== process.env.WEIBO_QA_OWNER || Object.keys(record).some(k => !["uid", "cookie", "store"].includes(k))) return null;\n    return credentialFrom(record.cookie, record.uid);');
    return 'import { strictJson } from "@/server/qa-json";\nimport { readPrivateSession } from "@/server/qa-profile";\n' +
      replace(replace(guarded, "return credentialFrom(process.env.WEIBO_COOKIE, process.env.WEIBO_ACCOUNT_ID);", "return null;"),
        "if (!credential) {", "if (!credential || credential.uid !== process.env.WEIBO_QA_OWNER) {");
  });
  edit("src/app/api/weibo/contacts/route.ts", () => template("contacts.ts"));
  const routes = ["messages", "poll", "timeline", "quote-record", "send"];
  const allowed = new Set(["src/app/api/desktop/health/route.ts",
    ...["contacts", ...routes].map(route => "src/app/api/weibo/" + route + "/route.ts")]);
  // Do not rely on the proxy for isolation. Strip disabled handlers and their imports.
  for (const file of git(["ls-tree", "-r", "--name-only", commit, "--", "src/app/api"]).trim().split("\n")) {
    if (!file.endsWith("/route.ts") || allowed.has(file)) continue;
    edit(file, source => {
      const names = [...source.matchAll(/^export (?:async )?function (GET|POST|DELETE)\(/gm)];
      if (source.includes("export { serve as GET, serve as HEAD };")) names.push(["", "GET"], ["", "HEAD"]);
      if (!names.length) throw Error("Unexpected API route: " + file);
      return names.map(([signature, name]) => (signature.includes("async") ? "export async function " : "export function ") + name +
        "(_request?: Request, _context?: unknown) { return new Response(null, { status: 403 }); }\n").join("");
    });
  }
  for (const route of routes) {
    const start = "export async function " + (route === "send" ? "POST" : "GET") + "(request: NextRequest) {";
    edit("src/app/api/weibo/" + route + "/route.ts", text =>
      'import { reject, finish } from "@/server/dm-scope";\n' + replace(text, start,
        start + '\n  const blocked = await reject(request, "' + route + '");\n  if (blocked) return blocked;\n' +
        '  return finish(await handle(request), ' + (route === "send") + ');\n}\n\nasync function handle(request: NextRequest) {'));
  }
  edit("src/server/weibo/service.ts", text => {
    put("src/server/qa-json.ts", parser(text));
    const shared = text.replace(/const messageIdFields[\s\S]*?async function readMessageJson/, "async function readMessageJson");
    const strict = replace(shared, "return parseMessageJson(await response.text());",
      'try { return strictJson(await response.text()); } catch { return stop(); }');
    const history = replace(strict, "const targetUrl = params.isGroup",
      'if (params.isGroup) stop();\n  assertTarget(cookie, params.id);\n  const targetUrl = params.isGroup');
    const rows = replace(history, "return extractMessages(payload, params.isGroup, params.id);",
      "assertTarget(cookie, params.id);\n  try {\n    assertThread(payload);\n    const rows = extractMessages(payload, params.isGroup, params.id);\n    rows.forEach(row => assertMembers(row));\n    return rows;\n  } catch { return stop(); }");
    const checked = replace(rows, 'response = await fetch(targetUrl, {',
      'assertUpstream(targetUrl, cookie, form);\n    if (form) beginAttempt();\n    response = await fetch(targetUrl, {');
    const noReads = replace(checked, "response = await fetch(requestConfig.url, {",
      "assertUpstream(requestConfig.url, cookie);\n    response = await fetch(requestConfig.url, {");
    const sessionChecked = replace(noReads, "throw new SessionExpiredError();", "stop();");
    const receipt = replace(sessionChecked, "checkBusinessError(payload);\n  const receipt = payload as Record<string, unknown>;",
      "const receipt = payload as Record<string, unknown>;\n  assertTarget(cookie, id, true);\n  confirmAttempt(receipt, ambiguousKeys, replyTo);\n  checkBusinessError(payload);");
    return 'import { parseMessageJson, strictJson } from "@/server/qa-json";\n' +
      'import { assertMembers, assertTarget, assertThread, assertUpstream, beginAttempt, confirmAttempt, stop } from "@/server/dm-scope";\n' +
      replace(receipt, 'const group = kind === "group";', 'if (String(kind) !== "dm" || Boolean(attachment)) stop();\n  assertTarget(cookie, id, true);\n  const group = kind === "group";');
  });
}

import { closeDatabases } from "@/server/store/close";
import { cachedHistory } from "@/server/im/history";
import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getData, POST as postBatch } from "@/app/api/cli/v2/[...path]/route";
import { registry,instanceId } from "@/server/accounts/registry";
import {capabilities} from "@/domain/accounts";
import { POST as postOne } from "@/app/api/weibo/send/route";
import { transportReceiptUnclear } from "@/domain/im/send-batch";
import { readMessages, settleBackfillsForTests } from "@/server/im/read-through";
import { getDatabase, resetStoreForTests } from "@/server/store/db";
import { countMessages, upsertMessages } from "@/server/store/messages";

const execFileAsync = promisify(execFile);
const session = { accountId: "uid:19", ownUserId: "19", cookie: "fictional" };
let directory = "";
let cliDirectory: string;
let cliPath: string;

beforeAll(async () => {
  cliDirectory = mkdtempSync(join(tmpdir(), "weibo-send-cli-"));
  cliPath = join(cliDirectory, "cli.cjs");
  await execFileAsync(process.execPath, ["scripts/build-cli.mjs", cliDirectory]);
}, 30_000);

afterAll(() => {
  if (cliDirectory) rmSync(cliDirectory, { recursive: true, force: true });
});
let upstreamMode: "ok" | "file-unconfirmed" | "drop-receipt" | "rejected" = "ok";
const calls: { url: string; body: string }[] = [];

function storeQuote() {
  upsertMessages(session.accountId, "group:30", [{
    messageId: "20",
    ord: BigInt(20),
    time: 1,
    rawJson: JSON.stringify({
      id: "20", mid: "20", content: "原话", time: 1, from_uid: 8, sender_screen_name: "小明",
    }),
    isRecalled: false,
    bodyText: "原话",
    imageUrl: null,
  }], 1, false);
}

function installUpstream() {
  calls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
    const target = String(url);
    let body = "";
    if (init?.body instanceof URLSearchParams) body = init.body.toString();
    else if (typeof init?.body === "string") body = init.body;
    else if (init?.body instanceof FormData) {
      const file = init.body.get("blob") ?? init.body.get("file");
      body = file instanceof File ? `file:${file.name}:${file.size}` : [...init.body.keys()].join(",");
    }
    calls.push({ url: target, body });
    if (target.includes("contacts.json")) return Response.json({ contacts: [] });
    if (target.includes("query_messages")) {
      return Response.json({
        messages: [{ id: "20", mid: "20", content: "原话", time: 1, from_uid: 8, sender_screen_name: "小明", gid: 30 }],
      });
    }
    if (upstreamMode === "drop-receipt" && /(?:send_message|direct_messages\/new)\.json/.test(target)) {
      throw new TypeError("socket hang up");
    }
    if (upstreamMode === "rejected" && /(?:send_message|direct_messages\/new)\.json/.test(target)) {
      return Response.json({ error_code: "20101", error: "rejected" });
    }
    if (target.includes("fileplatform/init")) return Response.json({ fileToken: "tok", length: 1024 });
    if (target.includes("uploadx")) {
      if (upstreamMode === "file-unconfirmed" && calls.filter((call) => call.url.includes("uploadx")).length > 1) {
        return Response.json({});
      }
      return Response.json({ fid: "fid-1" });
    }
    if (target.includes("groupchat")) return Response.json({ mid: "50", gid: 30, result: true });
    if (target.includes("direct_messages")) return Response.json({ id: "50", recipient_id: 123, result: true });
    return Response.json({});
  }));
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

const servers = new Set<ReturnType<typeof createServer>>();
function closeServer(server: ReturnType<typeof createServer>) {
  return new Promise<void>((resolve, reject) => server.close((error) => {
    servers.delete(server);
    if (error) reject(error);
    else resolve();
  }));
}

async function startApp() {
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const host = request.headers.host ?? "127.0.0.1";
    const url = `http://${host}${request.url ?? "/"}`;
    if (request.url === "/api/desktop/health") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({
        service: "weibo-im-desktop", cliProtocol:2, instanceId,capabilities:[...capabilities, "like"], version: "test", buildId: "test", revision: "test",
      }));
      return;
    }
    const body = await readBody(request);
    const headers = new Headers();
    for (const [key, value] of Object.entries(request.headers)) {
      if (typeof value === "string") headers.set(key, value);
    }
    const next = new NextRequest(url, {
      method: request.method,
      headers,
      body: body.length ? new Uint8Array(body) : undefined,
    });
    const answered = await (request.method === "GET" ? getData(next) : postBatch(next));
    response.statusCode = answered.status;
    answered.headers.forEach((value, key) => response.setHeader(key, value));
    response.end(Buffer.from(await answered.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.add(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => closeServer(server),
  };
}

function signatures() {
  return calls
    .filter((call) => call.url.includes("weibo.com"))
    .map((call) => `${call.url.split("?")[0]} ${call.body}`);
}

async function desktopSequence(
  image: Buffer,
  file: Buffer,
  conversationKey = "group:30",
  textBody = "@小明 请看",
  replyTo: string | undefined = "20",
) {
  const text = await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
    method: "POST",
    headers: { origin: "http://127.0.0.1", host: "127.0.0.1", "content-type": "application/json" },
    body: JSON.stringify({
      accountId: session.accountId,
      conversationKey,
      text: textBody,
      ...(replyTo ? { replyTo } : {}),
    }),
  }));
  expect(text.status).toBe(200);
  const imageForm = new FormData();
  imageForm.set("accountId", session.accountId);
  imageForm.set("conversationKey", conversationKey);
  imageForm.set("kind", "image");
  imageForm.set("file", new File([new Uint8Array(image)], "a.png", { type: "image/png" }));
  const imageResponse = await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
    method: "POST",
    headers: { origin: "http://127.0.0.1", host: "127.0.0.1" },
    body: imageForm,
  }));
  const fileForm = new FormData();
  fileForm.set("accountId", session.accountId);
  fileForm.set("conversationKey", conversationKey);
  fileForm.set("kind", "file");
  fileForm.set("file", new File([new Uint8Array(file)], "b.txt", { type: "text/plain" }));
  let fileStatus = 0;
  if (imageResponse.ok) {
    const fileResponse = await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
      method: "POST",
      headers: { origin: "http://127.0.0.1", host: "127.0.0.1" },
      body: fileForm,
    }));
    fileStatus = fileResponse.status;
  }
  return { imageStatus: imageResponse.status, fileStatus };
}

describe("CLI entry and desktop send the same upstream sequence", () => {
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "weibo-send-eq-"));
    vi.stubEnv("WEIBO_IM_DATA_DIR",directory);
    registry().change({action:"add"},{uid:session.ownUserId,cookie:session.cookie,store:"a".repeat(32)});
    vi.stubEnv("WEIBO_IM_DB", join(directory, "store.sqlite"));
    vi.stubEnv("WEIBO_ACCOUNT_ID", session.ownUserId);
    vi.stubEnv("WEIBO_COOKIE", session.cookie);
    resetStoreForTests();
    storeQuote();
    upstreamMode = "ok";
    installUpstream();
  });

  afterEach(async () => {
    await Promise.all(Array.from(servers, closeServer));
    await settleBackfillsForTests();
    await closeDatabases();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("uses only the resolved account to like and read back a cached group message", async () => {
    const app = await startApp();
    const db = registry();
    const writes: string[] = [];
    let selected = false;
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const cookie = new Headers(init?.headers).get("cookie");
      if (cookie !== "fictional") throw Error("wrong account");
      const target = String(url);
      if (target.includes("query_primary_info"))
        return Response.json({ attitude_config: { attitudes: ["good"] } });
      if (target.includes("attitude.json")) {
        const form = new URLSearchParams(String(init?.body));
        selected = form.get("type") === "1";
        writes.push(["gid", "mid", "attitude", "type"].map(k => form.get(k)).join("/"));
        return Response.json({ result: true });
      }
      if (!target.includes("query_messages")) throw Error("unexpected request");
      return Response.json({ messages: [{
        id: "20", mid: "20", time: 1, gid: 30, content: "hello", from_uid: 8,
        attitude_info: { attitudes: [{ name: "good", count: 2, selected: Number(selected) }] },
      }] });
    });
    const run = (...args: string[]) => execFileAsync(process.execPath, [
      cliPath, "--server", app.url, "like", "--key=group:30", "--message-id", "20", ...args, "--json",
    ]);
    try {
      const report = JSON.parse((await run()).stdout);
      expect(report).toMatchObject({ ok: true, uid: "19", profile: null, conversationKey: "group:30",
        messageId: "20", reactions: [{ name: "good", selected: true }] });
      expect(report).not.toHaveProperty("accountId");
      db.change({ action: "add" }, { uid: "29", cookie: "second", store: "b".repeat(32) });
      db.select(db.resolve({ uid: "29" }));
      await expect(run()).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining("ACCOUNT_REQUIRED") });
      await expect(run("--uid=29")).rejects.toMatchObject({ code: 2 });
      db.change({ action: "bind", target: db.resolve({ uid: "19" }), name: "day" });
      const removed = JSON.parse((await run("--profile=day", "--remove")).stdout);
      expect(removed).toMatchObject({ uid: "19", profile: "day", reactions: [{ name: "good", count: 2 }] });
      expect(removed.reactions[0].selected).toBeUndefined();
      expect(writes).toEqual(["30/20/good/1", "30/20/good/2"]);
    } finally {
      await app.close();
    }
  });

  it("pins concurrent CLI readers, watchers and writers to their own login through a desktop switch", async () => {
    const db = registry();
    db.change({ action: "add" }, { uid: "29", cookie: "second", store: "b".repeat(32) });
    db.change({ action: "bind", target: db.resolve({ uid: "29" }), name: "night" });
    const app = await startApp();
    const seen = new Set<string>();
    const sent: string[] = [];
    let advance = false;
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const cookie = new Headers(init?.headers).get("cookie");
      const uid = cookie === "second" ? "29" : cookie === "fictional" ? "19" : null;
      if (!uid) throw Error("wrong cookie");
      const target = String(url);
      if (target.includes("contacts.json")) return Response.json({ contacts: [] });
      if (target.includes("send_message.json")) {
        sent.push(uid + "/" + new URLSearchParams(String(init?.body)).get("content"));
        return Response.json({ mid: "50", gid: 30, result: true });
      }
      if (!target.includes("query_messages")) throw Error("unexpected request");
      seen.add(uid);
      const id = advance ? "42" : "41";
      return Response.json({messages:[{ id, mid:id, time: 5, from_uid: 8, gid:30, content:"private"+uid }]});
    });
    const run = (uid: string, ...args: string[]) => execFileAsync(process.execPath, [
      cliPath, "--server", app.url, ...args, uid === "19" ? "--uid=19" : "--profile=night", "--json"
    ]);
    try {
      const uids = ["19","29"];
      const watchers = Promise.all(uids.map(uid => run(uid,"watch","group:30","--interval=2","--max-polls=2")));
      await vi.waitFor(() => expect(seen.size).toBe(2), { timeout: 5000 });
      db.select(db.resolve({uid:"29"}));
      advance = true;
      await Promise.all(uids.map(async uid => {
        for (const args of [["contacts"],["messages","group:30"],["search","private"+uid],["send","--key=group:30","--text=hi"+uid]]) {
          const {stdout} = await run(uid,...args);
          expect(JSON.parse(stdout)).toMatchObject({ uid,profile:uid === "19" ? null : "night" });
          expect(stdout).not.toContain(uid === "19" ? "private29" : "private19");
          if (args[0] === "messages") expect(stdout).toContain("private"+uid);
        }
      }));
      expect(sent.sort()).toEqual(["19/hi19","29/hi29"]);
      (await watchers).forEach(({ stdout }, index) => {
        expect(JSON.parse(stdout)).toMatchObject({ uid:uids[index],key:"group:30",id:"42" });
        expect(stdout).toContain("private"+uids[index]);
      });
    } finally {
      await app.close();
    }
  }, 20000);

  it.each([
    ["cli", true], ["cli", false], ["desktop", true], ["desktop", false],
  ] as const)("syncs %s receipts into durable dated history (group=%s)", async (client, isGroup) => {
    const thread = { id: isGroup ? "30" : "123", isGroup };
    const key = isGroup ? "group:30" : "dm:123";
    let interrupted = false;
    const ids = Array.from({ length: 15 }, (_, i) => String(36 + i));
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      if (target.includes(isGroup ? "send_message.json" : "direct_messages/new.json")) {
        sent.push(new URLSearchParams(String(init?.body)).get(isGroup ? "content" : "text")!);
        return Response.json(isGroup ? { mid: "50", gid: 30 } : { id: "50", recipient_id: 123 });
      }
      if (!target.includes(isGroup ? "query_messages" : "conversation.json")) throw Error(target);
      const query = new URL(target).searchParams;
      const anchor = Number(query.get(isGroup ? "max_mid" : "max_id"));
      if (sent.length && anchor && !interrupted) {
        interrupted = true;
        throw new TypeError("offline");
      }
      const available = sent.length ? ids : ids.slice(0, 1);
      const rows = available.filter(id => !anchor || Number(id) <= anchor)
        .reverse().slice(0, Number(query.get("count"))).map(id => {
          const content = id === "50" ? sent[0] : "消息" + id;
          return {
            id, mid: id, content, text: content, time: 1699999950 + Number(id),
            from_uid: 19, sender_id: 19, recipient_id: 123, ...(isGroup ? { gid: 30 } : {}),
          };
        });
      return Response.json(isGroup ? { messages: rows } : { direct_messages: rows });
    });
    const refresh = () => readMessages(session, { ...thread, before: null, count: 5 });
    await refresh();
    if (client === "cli") {
      const app = await startApp();
      try {
        await execFileAsync(process.execPath, [
          cliPath, "send", "--server", app.url, "--uid", session.ownUserId,
          "--key", key, "--text", "联合回读",
        ]);
      } finally {
        await app.close();
      }
    } else {
      const response = await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
        method: "POST",
        headers: { origin: "http://127.0.0.1", host: "127.0.0.1", "content-type": "application/json" },
        body: JSON.stringify({ accountId: session.accountId, conversationKey: key, text: "联合回读" }),
      }));
      expect(response.status).toBe(200);
    }
    expect(sent).toEqual(["联合回读"]);
    await refresh();
    await settleBackfillsForTests();
    resetStoreForTests();
    expect(interrupted).toBe(true);
    const read = () => cachedHistory(session, thread, 1700000000, 1700000001).messages;
    expect(read().map(row => String(row.id))).toEqual(["50"]);
    expect(JSON.stringify(read())).toContain("联合回读");
    await refresh();
    await settleBackfillsForTests();
    resetStoreForTests();
    const page = cachedHistory(session, thread, 1699999986, 1700000001);
    expect(page.messages.map(row => String(row.id))).toEqual(ids);
    expect(read()).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it("matches order and payload, then still reads the stored history", async () => {
    const image = Buffer.from([1, 2, 3, 4]);
    const file = Buffer.from("log-bytes");
    writeFileSync(join(directory, "a.png"), image);
    writeFileSync(join(directory, "b.txt"), file);
    const app = await startApp();
    const cli = await execFileAsync(process.execPath, [
      cliPath, "send", "--server", app.url, "--uid", session.ownUserId,
      "--key", "group:30", "--reply-to", "20", "--text", "请看",
      "--image", join(directory, "a.png"), "--file", join(directory, "b.txt"),
    ], { cwd: process.cwd() });
    expect(cli.stderr).toBe("");
    const report = JSON.parse(cli.stdout);
    expect(report.items.map((item: { status: string }) => item.status)).toEqual(["accepted", "accepted", "accepted"]);
    const fromCli = signatures();
    await app.close();

    resetStoreForTests();
    storeQuote();
    installUpstream();
    const desktop = await desktopSequence(image, file);
    expect(desktop).toEqual({ imageStatus: 200, fileStatus: 200 });
    expect(signatures()).toEqual(fromCli);

    const before = countMessages(session.accountId, "group:30");
    const page = await readMessages(session, { id: "30", isGroup: true, before: null, count: 20 });
    expect(countMessages(session.accountId, "group:30")).toBeGreaterThanOrEqual(before);
    expect(page.messages.map((message) => String(message.id))).toContain("20");
    const quotes = getDatabase().prepare(
      "select message_id, source_id from outgoing_quote_receipts"
    ).all();
    expect(quotes).toEqual([{ message_id: "50", source_id: "20" }]);
  });

  it("matches a direct-message CLI send with the desktop route and does not add a mention", async () => {
    upsertMessages(session.accountId, "dm:123", [{
      messageId: "20",
      ord: BigInt(20),
      time: 1,
      rawJson: JSON.stringify({ id: "20", mid: "20", content: "原话", time: 1, from_uid: 8, sender_screen_name: "小明" }),
      isRecalled: false,
      bodyText: "原话",
      imageUrl: null,
    }], 1, false);
    const image = Buffer.from([9, 8, 7]);
    const file = Buffer.from("dm-log");
    writeFileSync(join(directory, "a.png"), image);
    writeFileSync(join(directory, "b.txt"), file);
    const app = await startApp();
    const cli = await execFileAsync(process.execPath, [
      cliPath, "send", "--server", app.url, "--uid", session.ownUserId,
      "--key", "dm:123", "--reply-to", "20", "--text", "收到 [微笑]",
      "--image", join(directory, "a.png"), "--file", join(directory, "b.txt"),
    ], { cwd: process.cwd() });
    const report = JSON.parse(cli.stdout);
    expect(report.conversationKey).toBe("dm:123");
    expect(report.items.map((item: { status: string }) => item.status)).toEqual(["accepted", "accepted", "accepted"]);
    const fromCli = signatures();
    expect(fromCli[0]).toContain("direct_messages/new.json");
    expect(fromCli[0]).toContain("%E6%94%B6%E5%88%B0+%5B%E5%BE%AE%E7%AC%91%5D");
    expect(fromCli[0]).not.toContain("%40");
    expect(fromCli.some((line) => line.includes("file:a.png:3"))).toBe(true);
    expect(fromCli.some((line) => line.includes("file:b.txt:6"))).toBe(true);
    await app.close();

    resetStoreForTests();
    upsertMessages(session.accountId, "dm:123", [{
      messageId: "20",
      ord: BigInt(20),
      time: 1,
      rawJson: JSON.stringify({ id: "20", mid: "20", content: "原话", time: 1, from_uid: 8, sender_screen_name: "小明" }),
      isRecalled: false,
      bodyText: "原话",
      imageUrl: null,
    }], 1, false);
    installUpstream();
    const desktop = await desktopSequence(image, file, "dm:123", "收到 [微笑]", "20");
    expect(desktop).toEqual({ imageStatus: 200, fileStatus: 200 });
    expect(signatures()).toEqual(fromCli);
  });

  it("stops the real CLI and the desktop loop on the same unconfirmed file", async () => {
    upstreamMode = "file-unconfirmed";
    const image = Buffer.from([1, 2, 3]);
    const file = Buffer.from("b");
    const later = Buffer.from([9]);
    writeFileSync(join(directory, "a.png"), image);
    writeFileSync(join(directory, "b.txt"), file);
    writeFileSync(join(directory, "c.png"), later);
    const app = await startApp();
    const result = await execFileAsync(process.execPath, [
      cliPath, "send", "--server", app.url, "--uid", session.ownUserId,
      "--key", "group:30", "--text", "请看",
      "--image", join(directory, "a.png"), "--file", join(directory, "b.txt"),
      "--image", join(directory, "c.png"),
    ], { cwd: process.cwd() }).then(
      (ok) => ({ code: 0, stdout: ok.stdout, stderr: ok.stderr }),
      (error: { code?: number; stdout?: string; stderr?: string }) => ({
        code: error.code ?? 1,
        stdout: error.stdout ?? "",
        stderr: error.stderr ?? "",
      }),
    );
    expect(result.code).toBe(1);
    const report = JSON.parse(result.stdout);
    expect(report.items.map((item: { status: string }) => item.status)).toEqual([
      "accepted", "accepted", "unknown", "not_attempted",
    ]);
    const fromCli = signatures();
    expect(fromCli.some((line) => line.includes("c.png"))).toBe(false);
    await app.close();

    resetStoreForTests();
    storeQuote();
    installUpstream();
    const imageForm = new FormData();
    imageForm.set("accountId", session.accountId);
    imageForm.set("conversationKey", "group:30");
    imageForm.set("kind", "image");
    imageForm.set("file", new File([new Uint8Array(image)], "a.png", { type: "image/png" }));
    await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
      method: "POST",
      headers: { origin: "http://127.0.0.1", host: "127.0.0.1", "content-type": "application/json" },
      body: JSON.stringify({ accountId: session.accountId, conversationKey: "group:30", text: "请看" }),
    }));
    const imageResponse = await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
      method: "POST",
      headers: { origin: "http://127.0.0.1", host: "127.0.0.1" },
      body: imageForm,
    }));
    expect(imageResponse.status).toBe(200);
    const fileForm = new FormData();
    fileForm.set("accountId", session.accountId);
    fileForm.set("conversationKey", "group:30");
    fileForm.set("kind", "file");
    fileForm.set("file", new File([new Uint8Array(file)], "b.txt"));
    const failed = await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
      method: "POST",
      headers: { origin: "http://127.0.0.1", host: "127.0.0.1" },
      body: fileForm,
    }));
    expect(failed.ok).toBe(false);
    expect(signatures().some((line) => line.includes("c.png"))).toBe(false);
    expect(signatures().length).toBe(fromCli.length);
  });

  it("stops a direct-message CLI send and the desktop route on an unconfirmed file", async () => {
    upstreamMode = "file-unconfirmed";
    const image = Buffer.from([1, 2, 3]);
    const file = Buffer.from("b");
    const later = Buffer.from([9]);
    writeFileSync(join(directory, "a.png"), image);
    writeFileSync(join(directory, "b.txt"), file);
    writeFileSync(join(directory, "c.png"), later);
    const app = await startApp();
    const result = await execFileAsync(process.execPath, [
      cliPath, "send", "--server", app.url, "--uid", session.ownUserId,
      "--key", "dm:123", "--text", "收到 [微笑]",
      "--image", join(directory, "a.png"), "--file", join(directory, "b.txt"),
      "--image", join(directory, "c.png"),
    ], { cwd: process.cwd() }).then(
      (ok) => ({ code: 0, stdout: ok.stdout, stderr: ok.stderr }),
      (error: { code?: number; stdout?: string; stderr?: string }) => ({
        code: error.code ?? 1,
        stdout: error.stdout ?? "",
        stderr: error.stderr ?? "",
      }),
    );
    expect(result.code).toBe(1);
    const report = JSON.parse(result.stdout);
    expect(report.conversationKey).toBe("dm:123");
    expect(report.items.map((item: { status: string }) => item.status)).toEqual([
      "accepted", "accepted", "unknown", "not_attempted",
    ]);
    const fromCli = signatures();
    expect(fromCli.some((line) => line.includes("direct_messages"))).toBe(true);
    expect(fromCli.some((line) => line.includes("c.png"))).toBe(false);
    await app.close();

    resetStoreForTests();
    installUpstream();
    await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
      method: "POST",
      headers: { origin: "http://127.0.0.1", host: "127.0.0.1", "content-type": "application/json" },
      body: JSON.stringify({ accountId: session.accountId, conversationKey: "dm:123", text: "收到 [微笑]" }),
    }));
    const imageForm = new FormData();
    imageForm.set("accountId", session.accountId);
    imageForm.set("conversationKey", "dm:123");
    imageForm.set("kind", "image");
    imageForm.set("file", new File([new Uint8Array(image)], "a.png", { type: "image/png" }));
    expect((await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
      method: "POST",
      headers: { origin: "http://127.0.0.1", host: "127.0.0.1" },
      body: imageForm,
    }))).status).toBe(200);
    const fileForm = new FormData();
    fileForm.set("accountId", session.accountId);
    fileForm.set("conversationKey", "dm:123");
    fileForm.set("kind", "file");
    fileForm.set("file", new File([new Uint8Array(file)], "b.txt"));
    expect((await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
      method: "POST",
      headers: { origin: "http://127.0.0.1", host: "127.0.0.1" },
      body: fileForm,
    }))).ok).toBe(false);
    expect(signatures().some((line) => line.includes("c.png"))).toBe(false);
    expect(signatures().length).toBe(fromCli.length);
  });

  it("keeps a dropped receipt unknown for a direct message and a group", async () => {
    writeFileSync(join(directory, "a.png"), Buffer.from([1, 2, 3]));
    for (const key of ["dm:123", "group:30"] as const) {
      upstreamMode = "drop-receipt";
      installUpstream();
      const app = await startApp();
      const result = await execFileAsync(process.execPath, [
        cliPath, "send", "--server", app.url, "--uid", session.ownUserId,
        "--key", key, "--text", "收到 [微笑]", "--image", join(directory, "a.png"),
      ], { cwd: process.cwd() }).then(
        (ok) => ({ code: 0, stdout: ok.stdout }),
        (error: { code?: number; stdout?: string }) => ({ code: error.code ?? 1, stdout: error.stdout ?? "" }),
      );
      expect(result.code).toBe(1);
      const report = JSON.parse(result.stdout);
      expect(report.ok).toBe(false);
      expect(report.items.map((item: { status: string }) => item.status)).toEqual(["unknown", "not_attempted"]);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toContain(key.startsWith("dm:") ? "direct_messages/new.json" : "send_message.json");
      await app.close();

      installUpstream();
      const desktop = await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
        method: "POST",
        headers: { origin: "http://127.0.0.1", host: "127.0.0.1", "content-type": "application/json" },
        body: JSON.stringify({ accountId: session.accountId, conversationKey: key, text: "收到 [微笑]" }),
      }));
      expect(desktop.ok).toBe(false);
      expect(desktop.status).toBe(502);
      const body = await desktop.json();
      expect(body.ok).not.toBe(true);
      expect(body.error.code).toBe("UPSTREAM_UNCONFIRMED");
      expect(transportReceiptUnclear(body.error)).toBe(true);
      expect(calls).toHaveLength(1);
    }
  });

  it("keeps an explicit Weibo rejection failed for the composer and the CLI", async () => {
    writeFileSync(join(directory, "a.png"), Buffer.from([4, 5, 6]));
    upstreamMode = "rejected";
    installUpstream();
    const app = await startApp();
    const result = await execFileAsync(process.execPath, [
      cliPath, "send", "--server", app.url, "--uid", session.ownUserId,
      "--key", "dm:123", "--text", "收到 [微笑]", "--image", join(directory, "a.png"),
    ], { cwd: process.cwd() }).then(
      (ok) => ({ code: 0, stdout: ok.stdout }),
      (error: { code?: number; stdout?: string }) => ({ code: error.code ?? 1, stdout: error.stdout ?? "" }),
    );
    expect(result.code).toBe(1);
    const report = JSON.parse(result.stdout);
    expect(report.items.map((item: { status: string }) => item.status)).toEqual(["failed", "not_attempted"]);
    expect(calls).toHaveLength(1);
    await app.close();

    installUpstream();
    const desktop = await postOne(new NextRequest("http://127.0.0.1/api/weibo/send", {
      method: "POST",
      headers: { origin: "http://127.0.0.1", host: "127.0.0.1", "content-type": "application/json" },
      body: JSON.stringify({ accountId: session.accountId, conversationKey: "dm:123", text: "收到 [微笑]" }),
    }));
    const body = await desktop.json();
    expect(body.error.code).toBe("20101");
    expect(transportReceiptUnclear(body.error)).toBe(false);
    expect(transportReceiptUnclear({ code: "UPSTREAM_ERROR", message: "Weibo rejected the operation" })).toBe(false);
    expect(calls).toHaveLength(1);
  });
});

import { historyRequest } from "@/server/im/history-queue";
import { bindSearchDownload } from "@/server/store/downloads";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/weibo/search/load/route";
import { startSearchLoad } from "@/client/im/load-search";
import { conversationSearchRows } from "@/server/store/messages";
import { visibleMessage } from "@/server/im/history";
import { messageMatches } from "@/domain/im/search";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { currentSchemaVersion, getDatabase, resetStoreForTests } from "@/server/store/db";
import { upsertMessages } from "@/server/store/messages";
import { closeSearchWorker } from "@/server/store/search-worker";
import { toUpsert } from "@/server/im/history";
import { historyStatus } from "@/server/store/history-state";
import { searchConversation } from "@/server/im/conversation-search";
import { loadSearchHistory, type LoadGoal } from "@/server/im/search-load";
import { localDate, priorMonth, dayFilter, galleryGroup } from "@/domain/im/search-calendar";
import type { ConversationKey, SearchFilter, SearchProgress } from "@/types/api";
import { weiboFileUrl } from "@/domain/im/message";

const session = { accountId: "uid:901", ownUserId: "901", cookie: "synthetic" };
const account = session.accountId;
const key = "group:101";
const row = (i: number, content = "示例") => ({
  id: String(i),
  time: 1700000000 + i,
  content,
  sender_id: String(100 + (i % 2)),
});
const read = (filter?: SearchFilter, q = "", signal = new AbortController().signal) =>
  searchConversation(session, key, q, null, signal, filter);
const upstream = vi.fn<(url: string) => Promise<Response>>();
const run = (
  goal: LoadGoal,
  thread: ConversationKey = key,
  signal = new AbortController().signal,
  publish = (p: SearchProgress) => void p,
) => loadSearchHistory(session, thread, goal, signal, publish, () => {});
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sidebar-"));
  vi.stubEnv("WEIBO_IM_DB", join(dir, "fixture.sqlite"));
  resetStoreForTests();
  upstream.mockReset();
  vi.stubGlobal("fetch", upstream);
});
afterEach(async () => {
  await closeSearchWorker();
  vi.stubEnv("WEIBO_IM_DB", ":memory:");
  resetStoreForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it("subtracts a calendar month and groups each local day only once", () => {
  for (const [date, expected] of [
    ["2026-11-18", "2026-10-18"],
    ["2024-03-31", "2024-02-29"],
    ["2025-03-31", "2025-02-28"],
    ["2025-01-31", "2024-12-31"],
  ])
    expect(localDate(priorMonth(new Date(date + "T12:00")))).toBe(expected);
  const now = new Date(2026, 11, 31, 12);
  expect(
    [now, new Date(2026, 11, 30), new Date(2026, 11, 12), new Date(2026, 10, 1), new Date(2025, 10, 1)].map((d) =>
      galleryGroup(+d / 1000, now),
    ),
  ).toEqual(["今天", "本周", "本月", "11 月", "2025 年 11 月"]);
});

it("upgrades v21 without a startup scan, rebuilds on demand and checks owner before using file names", async () => {
  const db = getDatabase();
  const rows = [
    { ...row(1, "说明"), media_type: 5, fids: ["501"] },
    { ...row(2, "海报.pdf"), media_type: 5, fids: ["502"] },
    { ...row(3), media_type: 10, fids: ["503"] },
    { ...row(4), media_type: 1, fids: ["504"] },
    row(5),
  ];
  upsertMessages(account, key, rows.map(toUpsert), 1);
  for (const { name } of db
    .prepare("select name from sqlite_master where type='trigger' and name glob 'search_index_*'")
    .all())
    db.exec("drop trigger " + name);
  db.exec("drop table search_index; update schema_version set version=21");
  resetStoreForTests();
  expect(currentSchemaVersion()).toBe(23);
  expect(getDatabase().prepare("select * from search_index").all()).toHaveLength(0);
  expect(await read({ kind: "file" })).toMatchObject({ matchCount: 2, unknownFiles: 1 });
  expect(await read({ kind: "file" }, ".PDF")).toMatchObject({ matchCount: 1, hits: [{ filename: "海报.pdf" }] });
  expect(await read({ kind: "file" }, "说明")).toMatchObject({ matchCount: 0 });
  const url = weiboFileUrl("501");
  getDatabase()
    .prepare(
      "insert into downloaded_files(message_id,attachment_url,local_path,filename,byte_length,content_type,saved_at) values('1',?,'hidden','合同.txt',129,'text/plain',1)",
    )
    .run(url);
  getDatabase().prepare("insert into backup_download_owners values('1',?,'uid:2')").run(url);
  expect((await read({ kind: "file" }, "合同")).matchCount).toBe(0);
  getDatabase().prepare("update backup_download_owners set account_id=?").run(account);
  expect((await read({ kind: "file" }, "合同")).matchCount).toBe(0);
  bindSearchDownload(account, key, "1", url);
  expect(await read({ kind: "file" }, "合同")).toMatchObject({
    matchCount: 1,
    hits: [{ filename: "合同.txt", bytes: 129 }],
  });
  expect(await read({ kind: "media" }, "ignored")).toMatchObject({
    matchCount: 2,
    hits: [{ media: "image" }, { media: "video" }],
  });
  expect(await read({ kind: "sender", uid: "101" })).toMatchObject({ matchCount: 3 });
  const date = new Date(1700000000000);
  expect(await read(dayFilter(date), "missing")).toMatchObject({ days: [date.getDate()], matchCount: 0 });
  expect(await read({ kind: "date", start: 1700000002, end: 1700000004 })).toMatchObject({ matchCount: 2 });
  expect(upstream).not.toHaveBeenCalled();
});

for (const thread of [key, "dm:101"] as const) {
  const group = thread === key;
  const payload = (messages: ReturnType<typeof row>[]) =>
    Response.json(group ? { messages } : { direct_messages: messages });
  it(
    thread + " uses actual upstream budgets despite short, overlapping, duplicated pages",
    async () => {
      let id = 100;
      upstream.mockImplementation(async (url) => {
        const params = new URL(url).searchParams;
        expect(params.get("count")).toBe(group ? "50" : "20");
        expect(params.get(group ? "max_mid" : "max_id")).toBe(id === 100 ? "0" : String(id));
        const previous = id--;
        return payload([row(previous), row(id), row(id)]);
      });
      const limit = group ? 10 : 15;
      expect(await run("batch", thread)).toMatchObject({ stopped: "budget", added: limit + 1 });
      expect(upstream).toHaveBeenCalledTimes(limit);
    },
    10000,
  );
  it(
    thread + " checks an empty page and repeated anchor independently, never certifies the range",
    async () => {
      const times: number[] = [];
      upstream.mockImplementation(async () => {
        times.push(Date.now());
        return payload(
          times.length === 1 ? [row(5)] : times.length === 2 ? [] : times.length === 3 ? [row(5)] : [row(3)],
        );
      });
      expect(await run("all", thread)).toMatchObject({ stopped: "earliest", added: 1 });
      expect(times[2] - times[1]).toBeGreaterThanOrEqual(2000);
      expect(historyStatus(account, thread)).toMatchObject({ earliest: false, status: "unknown" });
      expect(await run("batch", thread)).toMatchObject({ added: 1, stopped: "stalled" });
    },
    10000,
  );
}

it("does not cross a known gap or mistake an empty latest page for the beginning", async () => {
  upstream.mockResolvedValueOnce(Response.json({ messages: [] }));
  expect((await run("all")).stopped).toBe("stalled");
  upsertMessages(account, key, [toUpsert(row(1))], 1);
  upstream
    .mockResolvedValueOnce(Response.json({ messages: [row(9)] }))
    .mockResolvedValueOnce(Response.json({ messages: [row(9)] }));
  expect(await run("all")).toMatchObject({ stopped: "stalled", edge: { connected: false } });
  expect(upstream).toHaveBeenCalledTimes(3);
});

it("crosses strictly before the target and persists complete pages", async () => {
  upstream
    .mockResolvedValueOnce(Response.json({ messages: [row(3)] }))
    .mockResolvedValueOnce(Response.json({ messages: [row(2), row(1)] }));
  expect(await run(1700000003)).toMatchObject({ added: 3, stopped: "crossed" });
});

for (const failure of ["cancelled", "failed", "limited"] as const)
  it("retains first page when second is " + failure, async () => {
    const cancel = new AbortController();
    upstream.mockResolvedValueOnce(Response.json({ messages: [row(5)] })).mockImplementationOnce(async () => {
      if (failure === "cancelled") cancel.abort();
      if (failure === "failed") throw new Error("offline");
      return failure === "limited" ? new Response("", { status: 429 }) : Response.json({ messages: [row(4)] });
    });
    expect(await run("all", key, cancel.signal)).toMatchObject({ added: 1, stopped: failure });
    expect((await read()).total).toBe(1);
  });

it("settles a cancellation received before the start POST without dispatch", async () => {
  vi.stubEnv("WEIBO_COOKIE", "mock");
  vi.stubEnv("WEIBO_ACCOUNT_ID", "901");
  const submit = (cancel: boolean) =>
    POST(
      new NextRequest("http://localhost/api/weibo/search/load", {
        method: "POST",
        headers: { origin: "http://localhost", host: "localhost" },
        body: JSON.stringify({ cancel, accountId: account, conversationKey: key, job: "reverse", goal: "all" }),
      }),
    );
  expect((await submit(true)).ok).toBe(true);
  const lines = (await (await submit(false)).text()).trim().split("\n");
  expect(JSON.parse(lines.at(-1)!)).toMatchObject({ added: 0, stopped: "cancelled" });
  expect(upstream).not.toHaveBeenCalled();
});

it("aborts the stream if a cancel POST fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((_url, options) =>
      JSON.parse(options.body).cancel
        ? Promise.resolve(new Response(null, { status: 409 }))
        : new Promise((_, reject) =>
            options.signal.addEventListener("abort", () => reject(options.signal.reason)),
          ),
    ),
  );
  const task = startSearchLoad(account, key, "all", () => {});
  task.cancel();
  await expect(task.done).rejects.toMatchObject({ name: "AbortError" });
});

it("a downloaded name cannot migrate to another conversation with an identical attachment", async () => {
  const file = toUpsert({ ...row(1, "原名.pdf"), media_type: 5, fids: ["501"] });
  upsertMessages(account, key, [file], 1);
  const db = getDatabase();
  const url = weiboFileUrl("501");
  db.prepare(
    "insert into downloaded_files(message_id,attachment_url,local_path,filename,byte_length,content_type,saved_at) values('1',?,'hidden','另存.pdf',129,'text/plain',1)",
  ).run(url);
  db.prepare("insert into backup_download_owners values('1',?,?)").run(url, account);
  bindSearchDownload(account, key, "1", url);
  expect((await read({ kind: "file" }, "原名")).hits[0]).toMatchObject({
    filename: "原名.pdf",
    alternate: "另存为 另存.pdf",
  });
  expect((await read({ kind: "file" }, "另存")).matchCount).toBe(1);
  upsertMessages(account, "dm:101", [file], 1);
  expect((await read({ kind: "file" }, "另存")).matchCount).toBe(1);
  db.prepare("delete from messages where conversation_key=?").run(key);
  expect(
    (await searchConversation(session, "dm:101", "另存", null, new AbortController().signal, { kind: "file" }))
      .matchCount,
  ).toBe(0);
});

it("recomputes terminal evidence after an intervening change", async () => {
  upstream
    .mockResolvedValueOnce(Response.json({ messages: [row(6), row(5), row(4)] }))
    .mockResolvedValueOnce(Response.json({ messages: [] }))
    .mockResolvedValueOnce(Response.json({ messages: [] }));
  const p = await run("all");
  expect(p.stopped).toBe("earliest");
  expect((await read()).revision).toBe(p.revision);
  upsertMessages(account, key, [toUpsert({ ...row(5), time: 1 })], 1);
  const changed = await read();
  expect(changed.revision).not.toBe(p.revision);
  getDatabase().prepare("delete from history_progress").run();
  expect((await read()).revision).not.toBe(changed.revision);
});

it.runIf(process.env.IM_BENCH_SIDEBAR === "1")(
  "measures a mixed local history with no network",
  async () => {
    const n = process.env.IM_BENCH_ROWS === "100000" ? 100000 : 12000;
    const mixed = Array.from({ length: n }, (_, i) => {
      const m = row(i + 1, i % 10 === 0 ? "海报.pdf" : "书单 " + i);
      return toUpsert(i % 10 < 3 ? { ...m, fids: [String(100000 + i)], media_type: [5, 1, 10][i % 10] } : m);
    });
    upsertMessages(account, key, mixed, 1);
    const db = getDatabase();
    const pages = () => Number(db.prepare("pragma page_count").get()?.page_count);
    const before = pages();
    const baseline = performance.now();
    const match = messageMatches("书单");
    let found = 0;
    for await (const rows of conversationSearchRows(account, key, new AbortController().signal)) {
      for (const source of rows) {
        const m = visibleMessage(source, session.ownUserId);
        if (m && match(m)) found++;
      }
    }
    const rawMs = performance.now() - baseline;
    const lag = monitorEventLoopDelay({ resolution: 1 });
    lag.enable();
    const started = performance.now();
    await read();
    const cold = performance.now();
    const hot = await read(undefined, "书单");
    const filtered = performance.now();
    const next = await searchConversation(session, key, "书单", hot.next, new AbortController().signal);
    const paged = performance.now();
    expect(next.offset).toBe(100);
    expect(hot.matchCount).toBe(found);
    const burstStart = performance.now();
    const obsolete = Array.from({ length: 8 }, async (_, i) => {
      const c = new AbortController();
      const result = read(undefined, "书单 " + i, c.signal);
      await new Promise((resolve) => setImmediate(resolve));
      c.abort();
      await result.catch((err: Error) => expect(err.name).toBe("AbortError"));
    });
    await Promise.all(obsolete);
    expect((await read(undefined, "书单")).matchCount).toBe(found);
    const burstMs = performance.now() - burstStart;
    lag.disable();
    const storage = (pages() - before) * Number(db.prepare("pragma page_size").get()?.page_size);
    getDatabase().exec("delete from search_index");
    const controller = new AbortController();
    const cancelStart = performance.now();
    const task = read(undefined, "海报", controller.signal);
    controller.abort();
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
    const cancelled = performance.now();
    const resumed = await read({ kind: "media" });
    expect(resumed.matchCount).toBe(n / 5);
    expect(upstream).not.toHaveBeenCalled();
    process.stdout.write(
      JSON.stringify({
        n,
        rawMs,
        burstMs,
        storage,
        maxLoopMs: lag.max / 1e6,
        coldMs: cold - started,
        hotMs: filtered - cold,
        pageMs: paged - filtered,
        cancelMs: cancelled - cancelStart,
      }) + "\n",
    );
  },
  120000,
);

it("continues if the second probe makes progress", async () => {
  upstream
    .mockResolvedValueOnce(Response.json({ messages: [row(5)] }))
    .mockResolvedValueOnce(Response.json({ messages: [] }))
    .mockResolvedValueOnce(Response.json({ messages: [row(3)] }));
  expect(await run(1700000004)).toMatchObject({ added: 2, stopped: "crossed" });
  expect(upstream).toHaveBeenCalledTimes(3);
}, 10000);

it("cancels between probes without a third dispatch", async () => {
  const controller = new AbortController();
  upstream.mockResolvedValueOnce(Response.json({ messages: [row(5)] })).mockImplementationOnce(async () => {
    setTimeout(() => controller.abort(), 100);
    return Response.json({ messages: [] });
  });
  expect(await run("all", key, controller.signal)).toMatchObject({ stopped: "cancelled", added: 1 });
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("never infers a legacy download's thread from the only survivor or a late transfer", async () => {
  const file = toUpsert({ ...row(1, "原名.pdf"), media_type: 5, fids: ["501"] });
  upsertMessages(account, key, [file], 1);
  upsertMessages(account, "dm:101", [file], 1);
  const db = getDatabase();
  const url = weiboFileUrl("501");
  db.prepare("delete from messages where conversation_key=?").run("dm:101");
  db.prepare(
    "insert into downloaded_files(message_id,attachment_url,local_path,filename,byte_length,content_type,saved_at) values('1',?,'hidden','私聊另存.pdf',129,'text/plain',1)",
  ).run(url);
  db.prepare("insert into backup_download_owners values('1',?,?)").run(url, account);
  for (const { name } of db
    .prepare("select name from sqlite_master where type='trigger' and name glob 'search_index_*'")
    .all())
    db.exec("drop trigger " + name);
  db.exec(
    "drop table search_download_scope;drop table search_index;drop table search_build;drop table search_pending;update schema_version set version=21",
  );
  resetStoreForTests();
  expect((await read({ kind: "file" }, "私聊另存")).matchCount).toBe(0);
  bindSearchDownload(account, "dm:101", "1", url);
  expect(getDatabase().prepare("select * from search_download_scope").all()).toHaveLength(0);
  expect((await read({ kind: "file" }, "原名")).matchCount).toBe(1);
});

for (const goal of ["all", 1700000090] as const)
  it("pauses when the newest page is below a stored head " + goal, async () => {
    upsertMessages(account, key, [toUpsert(row(100))], 1);
    upstream.mockResolvedValueOnce(Response.json({ messages: [row(80), row(70)] }));
    expect(await run(goal)).toMatchObject({ stopped: "stalled", reason: "gap", added: 2, edge: { head: null } });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

it("does not skip a new head that arrived during a request", async () => {
  upstream.mockResolvedValueOnce(Response.json({ messages: [row(100)] })).mockImplementationOnce(async () => {
    upsertMessages(account, key, [toUpsert(row(110))], 1);
    return Response.json({ messages: [row(70)] });
  });
  expect(await run(1700000090)).toMatchObject({ stopped: "stalled", reason: "gap" });
  expect(upstream).toHaveBeenCalledTimes(2);
});

for (const evidence of ["archive", "summary", "timestamp"])
  it("checks displayed time before confirming " + evidence, async () => {
    upstream.mockResolvedValueOnce(Response.json({ messages: [row(6), row(5), row(4)] }));
    expect((await run(1700000005)).stopped).toBe("crossed");
    const db = getDatabase();
    if (evidence === "archive")
      db.prepare("update messages set is_recalled=1,original_json=? where message_id='5'").run(
        JSON.stringify({ ...row(5), time: 1 }),
      );
    if (evidence === "summary") db.exec("update messages set raw_json='{}' where message_id='4'");
    if (evidence === "timestamp")
      db.prepare("update messages set raw_json=? where message_id='5'").run(
        JSON.stringify({ ...row(5), time: 1 }),
      );
    const page = await read();
    if (evidence === "summary") expect(page.edge?.time).toBe(0);
    else expect(page.earliest).toBe(1);
    upstream.mockResolvedValueOnce(Response.json({ messages: [] }));
    expect((await run("all")).stopped).toBe("stalled");
    expect(upstream).toHaveBeenCalledTimes(2);
  });

it("settles a queued cancellation before a slow foreground page returns", async () => {
  let release!: () => void;
  const blocker = historyRequest(
    account,
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  try {
    const controller = new AbortController();
    const waiting = run("all", key, controller.signal);
    controller.abort();
    expect(await waiting).toMatchObject({ stopped: "cancelled", added: 0 });
    expect(upstream).not.toHaveBeenCalled();
  } finally {
    release();
    await blocker;
  }
});

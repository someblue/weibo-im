import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as contacts } from "@/app/api/weibo/contacts/route";
import { POST as read } from "@/app/api/weibo/read/route";
import { saveBannerFilter } from "@/server/im/banner-filter";
import { emptyBannerFilter } from "@/domain/im/banner-filter";
import { listStoredContacts, resetStoreForTests, storeGlobals } from "@/server/store";

let directory: string;
let latest: string;
let offline: boolean;
let confirm: () => Promise<Response>;
let attempts: number;
const accountId = "uid:9001";
const success = async () => Response.json({ result: true });

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "group-read-"));
  vi.stubEnv("WEIBO_IM_DB", join(directory, "test.sqlite"));
  vi.stubEnv("WEIBO_COOKIE", "synthetic");
  vi.stubEnv("WEIBO_ACCOUNT_ID", "9001");
  vi.stubEnv("WEIBO_SESSION_FILE", join(directory, "session.json"));
  resetStoreForTests();
  latest = "5";
  offline = false;
  confirm = success;
  attempts = 0;
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    if (init.method === "POST") {
      attempts++;
      return confirm();
    }
    if (offline) throw new Error("offline");
    const message = { id: latest, mid: latest, content: "mention", from_uid: 7,
      time: 1700000000, group_chat_xinfo: { at: 1 } };
    if (String(input).includes("contacts.json")) {
      return Response.json({ contacts: [101, 102].map(id => ({
        user: { id, type: 2, name: String(id) }, message, unread_count: 1,
      })) });
    }
    return Response.json({ messages: [message], last_read_mid: "4" });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetStoreForTests();
  rmSync(directory, { recursive: true, force: true });
});

function acknowledge(latestId?: string) {
  return read(new NextRequest("http://localhost/api/weibo/read", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountId, id: "101", isGroup: true, latestId }),
  }));
}

async function refresh() {
  storeGlobals().lastFetchMs.clear();
  const response = await contacts();
  expect(response.status).toBe(200);
  return (await response.json()).contacts;
}

const unread = { unread_count: 1, hasMention: true };
const cleared = { unread_count: 0, hasMention: false };

it("keeps a confirmed group head read across late snapshots and offline reopen", async () => {
  vi.stubEnv("WEIBO_ACCOUNT_ID", "9002");
  await refresh();
  vi.stubEnv("WEIBO_ACCOUNT_ID", "9001");
  expect(await refresh()).toMatchObject([unread, unread]);
  confirm = async () => Response.json({ result: false });
  expect((await acknowledge("5")).ok).toBe(false);
  resetStoreForTests();
  offline = true;
  expect(await refresh()).toMatchObject([unread, unread]);

  offline = false;
  confirm = success;
  expect((await acknowledge("5")).ok).toBe(true);
  await refresh(); // stale upstream still reports one unread
  resetStoreForTests();
  offline = true;
  expect(await refresh()).toMatchObject([cleared, unread]);
  const [row] = listStoredContacts(accountId);
  expect(row.unreadCount).toBe(0);
  expect(JSON.parse(row.rawJson).unread_count).toBe(0);
  expect(listStoredContacts("uid:9002")[0].unreadCount).toBe(1);
  expect(attempts).toBe(2);

  offline = false;
  expect(await refresh()).toMatchObject([cleared, unread]);
  latest = "6";
  expect(await refresh()).toMatchObject([unread, unread]);
});

it("clears the saved badge even with a previous banner checkpoint and no refresh", async () => {
  saveBannerFilter(accountId, "101", { enabled: true, keys: ["known:join"] }, emptyBannerFilter);
  expect(await refresh()).toMatchObject([unread, unread]);
  expect((await acknowledge("5")).ok).toBe(true);
  resetStoreForTests();
  offline = true;
  expect(await refresh()).toMatchObject([cleared, unread]);
  expect(attempts).toBe(1);
});

it("does not infer the target from the database before or after the upstream request", async () => {
  await refresh();
  await acknowledge();
  await acknowledge("4");
  expect(listStoredContacts(accountId)[0].unreadCount).toBe(1);
  confirm = async () => {
    latest = "6";
    await refresh();
    return success();
  };
  expect((await acknowledge("5")).ok).toBe(true);
  resetStoreForTests();
  offline = true;
  expect(await refresh()).toMatchObject([unread, unread]);
});

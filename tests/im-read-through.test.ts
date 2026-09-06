import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readContacts,
  readMessages,
  searchMessages,
  settleBackfillsForTests,
} from "@/server/im/read-through";
import { resolveAccountId } from "@/server/im/account";
import {
  countMessages,
  listRanges,
  mergeRange,
  messageOrdFromId,
  resetStoreForTests,
  upsertMessages,
} from "@/server/store";
import type { MessageUpsert } from "@/server/store";
import type { ServerSession } from "@/server/weibo/session";

const SESSION: ServerSession = {
  cookie: "synthetic-cookie-only",
  accountId: "uid:9001",
  ownUserId: "9001",
};
const KEY = "group:101";

interface RawUpstreamMessage {
  id: string;
  mid: string;
  content: string;
  time: number;
  from_uid: number;
  type?: number;
  recall_status?: number;
}

function makeHistory(total: number): RawUpstreamMessage[] {
  return Array.from({ length: total }, (unusedValue, index) => {
    const ordinal = index + 1;
    return {
      id: String(1000 + ordinal),
      mid: String(1000 + ordinal),
      content: `message-${1000 + ordinal}`,
      time: 1700000000 + ordinal,
      from_uid: 9001,
    };
  });
}

interface UpstreamHarness {
  calls: URL[];
  messageCalls: () => URL[];
}

function installUpstream(
  history: RawUpstreamMessage[],
  options: { contacts?: unknown[]; status?: number } = {}
): UpstreamHarness {
  const calls: URL[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = new URL(String(input));
      calls.push(url);
      if (options.status && options.status !== 200) {
        return new Response("", { status: options.status });
      }
      if (url.pathname.includes("contacts.json")) {
        return Response.json({ contacts: options.contacts ?? [] });
      }
      const maxMid = url.searchParams.get("max_mid") ?? url.searchParams.get("max_id") ?? "0";
      const count = Number(url.searchParams.get("count") ?? "20");
      const page = history
        .filter((item) => maxMid === "0" || BigInt(item.id) <= BigInt(maxMid))
        .sort((first, second) => (BigInt(first.id) < BigInt(second.id) ? 1 : -1))
        .slice(0, count);
      return Response.json({ messages: page });
    })
  );
  return {
    calls,
    messageCalls: () => calls.filter((url) => !url.pathname.includes("contacts.json")),
  };
}

function seed(ids: string[], overrides: Partial<MessageUpsert> = {}): void {
  const records = ids.map((id) => ({
    messageId: id,
    ord: messageOrdFromId(id),
    time: 1700000000 + Number(id),
    rawJson: JSON.stringify({ id, mid: id, content: `message-${id}`, time: 1700000000 + Number(id), from_uid: 9001 }),
    isRecalled: false,
    bodyText: `message-${id}`,
    imageUrl: null,
    ...overrides,
  }));
  upsertMessages(SESSION.accountId, KEY, records, 1700000000);
}

function ids(messages: { id: string | number }[]): string[] {
  return messages.map((message) => String(message.id));
}

beforeEach(() => {
  resetStoreForTests();
});

afterEach(async () => {
  await settleBackfillsForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("account identity", () => {
  it("prefers the configured uid and falls back to a cookie hash", () => {
    const previous = process.env.WEIBO_ACCOUNT_ID;
    try {
      process.env.WEIBO_ACCOUNT_ID = "9001";
      expect(resolveAccountId("cookie-value")).toBe("uid:9001");
      delete process.env.WEIBO_ACCOUNT_ID;
      const fallback = resolveAccountId("cookie-value");
      expect(fallback.startsWith("cookie:")).toBe(true);
      expect(fallback).not.toContain("cookie-value");
      expect(resolveAccountId("cookie-value")).toBe(fallback);
      expect(resolveAccountId("other-cookie")).not.toBe(fallback);
    } finally {
      if (previous === undefined) delete process.env.WEIBO_ACCOUNT_ID;
      else process.env.WEIBO_ACCOUNT_ID = previous;
    }
  });
});

describe("latest page read-through", () => {
  it("stores the upstream page, serves it oldest first, and honours the 2 second TTL", async () => {
    const upstream = installUpstream(makeHistory(3));

    const first = await readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 20 });
    expect(ids(first.messages)).toEqual(["1001", "1002", "1003"]);
    expect(first.conversationKey).toBe("group:101");
    expect(first.hasMore).toBe(false);
    expect(first.nextCursor).toBe("1001");
    expect(first.upstream.status).toBe("ok");
    expect(typeof first.upstream.fetchedAt).toBe("number");
    expect(upstream.messageCalls()).toHaveLength(1);

    const second = await readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 20 });
    expect(ids(second.messages)).toEqual(["1001", "1002", "1003"]);
    expect(upstream.messageCalls()).toHaveLength(1);
  });

  it("shares one upstream call between concurrent readers of the same page", async () => {
    const upstream = installUpstream(makeHistory(3));

    const [first, second, third] = await Promise.all([
      readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 20 }),
      readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 20 }),
      readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 20 }),
    ]);

    expect(upstream.messageCalls()).toHaveLength(1);
    expect(ids(first.messages)).toEqual(ids(second.messages));
    expect(ids(second.messages)).toEqual(ids(third.messages));
  });

  it("filters system notices at read time but still pages from the raw window", async () => {
    const upstream = installUpstream([
      { id: "1001", mid: "1001", content: "粉丝群通知", time: 1700000001, from_uid: 0, type: 12 },
      { id: "1002", mid: "1002", content: "粉丝群通知", time: 1700000002, from_uid: 0, type: 12 },
    ]);

    const result = await readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 2 });
    await settleBackfillsForTests();

    expect(result.messages).toEqual([]);
    expect(result.nextCursor).toBe("1001");
    expect(result.hasMore).toBe(true);
    expect(countMessages(SESSION.accountId, KEY)).toBe(2);
    expect(upstream.messageCalls().length).toBeGreaterThanOrEqual(1);
  });

  it("re-normalizes isSelf from the current configuration instead of the stored record", async () => {
    installUpstream(makeHistory(1));

    const asOwner = await readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 20 });
    expect(asOwner.messages[0].isSelf).toBe(true);

    const asOther = await readMessages(
      { ...SESSION, ownUserId: "4242" },
      { id: "101", isGroup: true, before: null, count: 20 }
    );
    expect(asOther.messages[0].isSelf).toBe(false);
  });
});

describe("older page coverage", () => {
  it("serves from the store when the covering interval already holds enough rows below the cursor", async () => {
    const upstream = installUpstream(makeHistory(10));
    seed(["1001", "1002", "1003", "1004", "1005", "1006", "1007", "1008", "1009", "1010"]);
    mergeRange(SESSION.accountId, KEY, { minOrd: BigInt(1001), maxOrd: BigInt(1010), reachedStart: false });

    const covered = await readMessages(SESSION, { id: "101", isGroup: true, before: "1006", count: 3 });
    expect(ids(covered.messages)).toEqual(["1003", "1004", "1005"]);
    expect(covered.hasMore).toBe(true);
    expect(covered.nextCursor).toBe("1003");
    expect(upstream.messageCalls()).toHaveLength(0);

    // Only two rows sit below 1003 inside the interval, so a five-row page is not covered.
    await readMessages(SESSION, { id: "101", isGroup: true, before: "1003", count: 5 });
    expect(upstream.messageCalls()).toHaveLength(1);
  });

  it("stops asking upstream once the interval is marked as the conversation start", async () => {
    const upstream = installUpstream(makeHistory(10));
    seed(["1001", "1002", "1003"]);
    mergeRange(SESSION.accountId, KEY, { minOrd: BigInt(1001), maxOrd: BigInt(1003), reachedStart: true });

    const result = await readMessages(SESSION, { id: "101", isGroup: true, before: "1002", count: 10 });
    expect(ids(result.messages)).toEqual(["1001"]);
    expect(result.hasMore).toBe(false);
    expect(upstream.messageCalls()).toHaveLength(0);
  });

  it("rejects a cursor beyond the 64-bit ordering range", async () => {
    installUpstream(makeHistory(3));
    await expect(
      readMessages(SESSION, { id: "101", isGroup: true, before: "9223372036854775808", count: 5 })
    ).rejects.toMatchObject({ errorCode: "INVALID_PARAMS", statusCode: 400 });
  });
});

describe("asynchronous backfill", () => {
  it("closes the gap after a disjoint latest page and stops at the conversation start", async () => {
    const upstream = installUpstream(makeHistory(10));

    const result = await readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 5 });
    expect(ids(result.messages)).toEqual(["1006", "1007", "1008", "1009", "1010"]);
    // The response does not wait for the backfill.
    expect(countMessages(SESSION.accountId, KEY)).toBe(5);

    await settleBackfillsForTests();

    expect(countMessages(SESSION.accountId, KEY)).toBe(10);
    expect(listRanges(SESSION.accountId, KEY)).toEqual([
      { minOrd: BigInt(1001), maxOrd: BigInt(1010), reachedStart: true },
    ]);
    // Latest page plus two backfill pages; the walk stops as soon as upstream returns a short page.
    expect(upstream.messageCalls()).toHaveLength(3);
  });

  it("does not backfill when the latest page overlaps history the store already has", async () => {
    const upstream = installUpstream(makeHistory(10));
    seed(["1004", "1005", "1006", "1007", "1008"]);
    mergeRange(SESSION.accountId, KEY, { minOrd: BigInt(1004), maxOrd: BigInt(1008), reachedStart: false });

    await readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 5 });
    await settleBackfillsForTests();

    expect(upstream.messageCalls()).toHaveLength(1);
    expect(listRanges(SESSION.accountId, KEY)).toEqual([
      { minOrd: BigInt(1004), maxOrd: BigInt(1010), reachedStart: false },
    ]);
  });

  it("caps the walk at five pages", async () => {
    const upstream = installUpstream(makeHistory(60));

    await readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 5 });
    await settleBackfillsForTests();

    expect(upstream.messageCalls()).toHaveLength(6);
    expect(countMessages(SESSION.accountId, KEY)).toBeLessThan(60);
  });
});

describe("upstream failure branches", () => {
  it("returns 401-shaped errors when nothing is stored locally", async () => {
    installUpstream(makeHistory(3), { status: 401 });
    await expect(
      readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 20 })
    ).rejects.toMatchObject({ errorCode: "SESSION_EXPIRED", statusCode: 401 });
  });

  it("serves stored history and marks the upstream unreachable when the session expires", async () => {
    seed(["1001", "1002"]);
    mergeRange(SESSION.accountId, KEY, { minOrd: BigInt(1001), maxOrd: BigInt(1002), reachedStart: false });
    installUpstream(makeHistory(3), { status: 401 });

    const result = await readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 20 });
    expect(ids(result.messages)).toEqual(["1001", "1002"]);
    expect(result.upstream.status).toBe("unreachable");
    expect(result.upstream.error?.code).toBe("SESSION_EXPIRED");
  });

  it("reports any other upstream failure the same way once local rows exist", async () => {
    seed(["1001"]);
    mergeRange(SESSION.accountId, KEY, { minOrd: BigInt(1001), maxOrd: BigInt(1001), reachedStart: false });
    installUpstream(makeHistory(3), { status: 503 });

    const result = await readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 20 });
    expect(result.upstream.status).toBe("unreachable");
    expect(result.upstream.error?.code).toBe("UPSTREAM_ERROR");
    expect(ids(result.messages)).toEqual(["1001"]);
  });
});

describe("recall handling across reads", () => {
  it("restores the captured body under the recall tombstone", async () => {
    vi.useFakeTimers();
    try {
      const original = makeHistory(1);
      const upstream = installUpstream(original);
      await readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 20 });
      expect(upstream.messageCalls()).toHaveLength(1);

      // Past the 2 second TTL the same identity comes back as a recall.
      vi.advanceTimersByTime(5000);
      installUpstream([{ ...original[0], content: "对方撤回了一条消息", recall_status: 1 }]);

      const result = await readMessages(SESSION, { id: "101", isGroup: true, before: null, count: 20 });
      expect(result.messages[0].isRecalled).toBe(true);
      expect(result.messages[0].content).toBe("message-1001");
      expect(
        searchMessages(SESSION, { query: "message-1001", conversationKey: null, count: 10 })
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("contacts read-through", () => {
  const contactRecord = (id: string, type: number, unread: number) => ({
    user: { id, type, name: `contact-${id}`, screen_name: `contact-${id}`, profile_image_url: "" },
    message: { id: `9${id}`, mid: `9${id}`, content: "最新一条", time: 1700000500, from_uid: Number(id) },
    unread_count: unread,
  });

  it("mirrors the latest snapshot and drops conversations it no longer contains", async () => {
    vi.useFakeTimers();
    try {
      const upstream = installUpstream([], {
        contacts: [contactRecord("101", 2, 3), contactRecord("303", 1, 1)],
      });

      const first = await readContacts(SESSION);
      expect(first.contacts.map((contact) => String(contact.user.id))).toEqual(["303", "101"]);
      expect(first.upstream.status).toBe("ok");
      expect(upstream.calls).toHaveLength(1);

      // Inside the 3 second TTL the store answers without touching upstream.
      await readContacts(SESSION);
      expect(upstream.calls).toHaveLength(1);

      vi.advanceTimersByTime(4000);
      installUpstream([], { contacts: [contactRecord("101", 2, 9)] });

      const second = await readContacts(SESSION);
      expect(second.contacts.map((contact) => String(contact.user.id))).toEqual(["101"]);
      expect(second.contacts[0].unread_count).toBe(9);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps serving the mirror and flags the upstream when the refresh fails", async () => {
    vi.useFakeTimers();
    try {
      installUpstream([], { contacts: [contactRecord("101", 2, 3)] });
      await readContacts(SESSION);

      vi.advanceTimersByTime(4000);
      installUpstream([], { status: 503 });

      const result = await readContacts(SESSION);
      expect(result.contacts).toHaveLength(1);
      expect(result.upstream.status).toBe("unreachable");
      expect(result.upstream.error?.code).toBe("UPSTREAM_ERROR");
    } finally {
      vi.useRealTimers();
    }
  });

  it("propagates the failure when the mirror is still empty", async () => {
    installUpstream([], { status: 503 });
    await expect(readContacts(SESSION)).rejects.toMatchObject({ errorCode: "UPSTREAM_ERROR" });
  });
});

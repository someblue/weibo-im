import { createHash } from "node:crypto";
import { Page, Route, Request } from "@playwright/test";
import { groupReactions } from "../../../src/domain/im/group-reactions";
import { mergeMessages } from "../../../src/domain/im/message";
import type { WeiboMessage } from "../../../src/types/im";
import {
  SYNTHETIC_ACCOUNT_ID,
  SYNTHETIC_CONTACTS_RESPONSE,
  SYNTHETIC_MESSAGES_GROUP_101,
  SYNTHETIC_MESSAGES_GROUP_202,
  SYNTHETIC_MESSAGES_DM_303,
  SYNTHETIC_UPSTREAM_OK,
} from "../../fixtures/synthetic-data";

export interface RecordedReadCall {
  id: string;
  isGroup: boolean;
  time: number;
}

export interface NetworkMockOptions {
  contactsResponse?: Record<string, unknown>;
  messagesMap?: Record<string, Record<string, unknown>>;
  savedMessages?: Record<string, WeiboMessage[]>;
  historyMessagesMap?: Record<string, Record<string, unknown>>;
  pollResponseMap?: Record<string, Record<string, unknown>>;
  readFailureIds?: Set<string>;
  onReadCall?: (record: RecordedReadCall) => void;
}

/** Read-through routes always answer with `ok` and `upstream`; fixtures may override either. */
function withEnvelope(payload: Record<string, unknown>): Record<string, unknown> {
  return { ok: true, upstream: SYNTHETIC_UPSTREAM_OK, ...payload };
}

export async function setupDeterministicMocks(
  page: Page,
  options: NetworkMockOptions = {}
) {
  const recordedReads: RecordedReadCall[] = [];
  await page.route("**/api/weibo/like", route => {
    const { accountId, action } = route.request().postDataJSON();
    return action === "choices" ? route.fulfill({ json: { accountId, names: groupReactions } }) : route.abort();
  });

  const defaultMessagesMap: Record<string, Record<string, unknown>> = {
    "101": SYNTHETIC_MESSAGES_GROUP_101,
    "202": SYNTHETIC_MESSAGES_GROUP_202,
    "303": SYNTHETIC_MESSAGES_DM_303,
    ...(options.messagesMap || {}),
  };

  /*
   * Stand-in bytes for the image proxy.
   *
   * This used to be a 40x40 rectangle filled with `#E5DFD5` — the same value as the border token,
   * so a loaded image was indistinguishable from an empty box in a screenshot, and nobody could
   * tell a working proxy from a broken one by looking (S-45). The replacement is deliberately
   * loud, carries the requested filename, and is sized from the target: an avatar comes back
   * square, a message attachment comes back landscape. A screenshot now shows whether the bytes
   * arrived, and `naturalWidth` in the specs proves the browser actually decoded them.
   */
  await page.route(/\/api\/(?:avatar|message-image)\?/, async (route: Route, requestItem: Request) => {
    const target = new URL(requestItem.url()).searchParams.get("url") ?? "";
    const label = decodeURIComponent(target).split("/").pop()?.split("?")[0] ?? "image";
    const isAttachment = /msget|\.(jpg|jpeg|png|gif|webp)$/i.test(label);
    const width = isAttachment ? 480 : 96;
    const height = isAttachment ? 300 : 96;
    await route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}" viewBox="0 0 ${String(width)} ${String(height)}">`,
        `<rect width="${String(width)}" height="${String(height)}" fill="#7c8ea8"/>`,
        `<path d="M0 0 L${String(width)} ${String(height)} M${String(width)} 0 L0 ${String(height)}" stroke="#ffffff" stroke-width="6" opacity="0.55"/>`,
        `<text x="50%" y="52%" fill="#ffffff" font-family="monospace" font-size="${isAttachment ? "22" : "14"}" text-anchor="middle">${label.slice(0, 24)}</text>`,
        "</svg>",
      ].join(""),
    });
  });

  await page.route("**/api/weibo/profile", route => route.fulfill({
    json: {
      ok: true,
      accountId: SYNTHETIC_ACCOUNT_ID,
      profile: { name: "测试账号", screen_name: "测试账号", avatar: "https://tvax1.sinaimg.cn/test-self.jpg" },
    },
  }));

  await page.route("**/api/weibo/contacts*", async (route: Route) => {
    const payload = options.contactsResponse || SYNTHETIC_CONTACTS_RESPONSE;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(withEnvelope(payload)),
    });
  });

  const saved = new Map<string, WeiboMessage[]>();
  const cursors = new Map<string, string | null>();
  for (const payload of Object.values(defaultMessagesMap)) {
    const key = String(payload.conversationKey);
    saved.set(key, options.savedMessages?.[key] ?? payload.messages as WeiboMessage[]);
    cursors.set(key, payload.hasMore ? String(payload.nextCursor) : null);
  }
  await page.route("**/api/weibo/search/load", route => {
    const {conversationKey:key} = route.request().postDataJSON();
    const older = options.historyMessagesMap?.[key.split(":")[1]];
    const before = saved.get(key) ?? [];
    const added = older?.messages as WeiboMessage[] | undefined;
    const rows = [...new Map([...(added ?? []),...before].map(m=>[m.id,m])).values()];
    saved.set(key,rows);
    cursors.set(key,older?.hasMore ? String(older.nextCursor) : null);
    const edge={cursor:String(rows[0]?.id),time:rows[0]?.time,head:String(rows.at(-1)?.id),connected:true};
    return route.fulfill({contentType:"application/x-ndjson",
      body: JSON.stringify({edge,added:rows.length-before.length,stopped:"budget"})+"\n"});
  });
  await page.route("**/api/weibo/search", route => {
    const { accountId, conversationKey, query, cursor, revisionOnly } = route.request().postDataJSON();
    const rows = saved.get(conversationKey) ?? [];
    const revision = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
    const response = { ok: true, accountId, conversationKey, revision };
    if (revisionOnly) return route.fulfill({ json: response });
    const hits = query ? rows.filter(m => (m.text || m.content || "").toLowerCase().includes(query.toLowerCase())).reverse() : [];
    const boundary = hits.findIndex(hit => String(hit.id) === cursor?.messageId);
    const end = cursor?.direction === "newer" ? boundary : Math.min(hits.length, boundary + 101);
    const offset = cursor?.direction === "newer" ? Math.max(0, end - 100) : boundary + 1;
    const edge = (direction: string, m: WeiboMessage) => ({ direction, time: m.time, messageId: m.id });
    return route.fulfill({ json: { ...response, total: rows.length, offset,
      previous: offset ? edge("newer", hits[offset]) : null, next: end < hits.length ? edge("older", hits[end - 1]) : null,
      earliest: rows[0]?.time ?? 0, matchCount: hits.length, olderCursor: cursors.get(conversationKey) ?? null,
      hits: hits.slice(offset, end).map(m => ({ messageId: m.id, time: m.time,
        text: m.text || m.content, sender: m.sender_screen_name || "成员" })) } });
  });

  await page.route("**/api/weibo/timeline", route => {
    const { accountId, conversationKey, ids } = route.request().postDataJSON();
    const rows = saved.get(conversationKey) ?? [];
    const revision = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
    return route.fulfill({ json: { ok: true, accountId, conversationKey, revision,
      messages: rows.filter(row => ids.includes(String(row.id))) } });
  });

  await page.route("**/api/weibo/timeline?*", route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("localOnly") !== "true") return route.fallback();
    const conversationKey = params.get("conversationKey")!;
    const rows = saved.get(conversationKey) ?? [];
    const index = rows.findIndex(row => String(row.id) === params.get("messageId"));
    return route.fulfill({ json: { ok: true, accountId: SYNTHETIC_ACCOUNT_ID, conversationKey,
      page: index < 0 ? null : { messages: rows.slice(Math.max(0, index - 24), index + 25),
        older: null, newer: null } } });
  });

  await page.route("**/api/weibo/messages*", async (route: Route, requestItem: Request) => {
    const urlObject = new URL(requestItem.url());
    const targetId = urlObject.searchParams.get("id") || "";
    const maxMid = urlObject.searchParams.get("maxMid") || "0";

    if (maxMid !== "0" && options.historyMessagesMap?.[targetId]) {
      const older = options.historyMessagesMap[targetId];
      const key = String(older.conversationKey);
      const rows = [...older.messages as WeiboMessage[], ...(saved.get(key) ?? [])];
      saved.set(key, [...new Map(rows.map(m => [m.id, m])).values()]);
      cursors.set(key, older.hasMore ? String(older.nextCursor) : null);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(withEnvelope({ ...older, searchCursor: cursors.get(key) })),
      });
      return;
    }

    const conversationPayload = defaultMessagesMap[targetId];

    if (conversationPayload) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(withEnvelope(conversationPayload)),
      });
    } else {
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: { code: "NOT_FOUND", message: "Conversation not found" },
        }),
      });
    }
  });

  await page.route("**/api/weibo/poll*", async (route: Route, requestItem: Request) => {
    const urlObject = new URL(requestItem.url());
    const activeId = urlObject.searchParams.get("activeId") || "";
    const pollCustom = options.pollResponseMap?.[activeId];

    const defaultPoll = {
      ok: true,
      accountId: SYNTHETIC_ACCOUNT_ID,
      conversationKey: activeId ? ("group:" + activeId) : "",
      newMessages: [],
      upstream: SYNTHETIC_UPSTREAM_OK,
    };

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(withEnvelope(pollCustom || defaultPoll)),
    });
  });

  await page.route("**/api/weibo/read*", async (route: Route, requestItem: Request) => {
    let parsedBody: { id?: string; isGroup?: boolean } = {};
    try {
      parsedBody = JSON.parse(requestItem.postData() || "{}");
    } catch {
      parsedBody = {};
    }

    const targetId = String(parsedBody.id || "");
    const targetIsGroup = Boolean(parsedBody.isGroup);

    const callRecord: RecordedReadCall = {
      id: targetId,
      isGroup: targetIsGroup,
      time: Date.now(),
    };
    recordedReads.push(callRecord);
    options.onReadCall?.(callRecord);

    if (options.readFailureIds?.has(targetId)) {
      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: { code: "UPSTREAM_ERROR", message: "Mocked read failure" },
        }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        accountId: SYNTHETIC_ACCOUNT_ID,
        conversationKey: (targetIsGroup ? "group:" : "dm:") + targetId,
      }),
    });
  });

  return {
    getRecordedReads: () => [...recordedReads],
    // Custom poll and quote routes persist a successful page before replying,
    // just like the routes that supply the local search and timeline APIs.
    saveMessages(key: string, rows: Pick<WeiboMessage, "id" | "time" | "text" | "content">[]) {
      saved.set(key, mergeMessages(saved.get(key) ?? [], rows));
    },
  };
}

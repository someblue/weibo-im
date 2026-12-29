import { afterEach, expect, it, vi } from "vitest";
import { navigateQuote } from "@/client/im/quote-navigation";
import { fetchQuoteRecord } from "@/client/im/transport";
import { reasonDescription } from "@/components/im/QuoteLookup";
import { groupReplyDivider } from "@/domain/im/message-quote";
import type { WeiboMessage } from "@/types/im";

const reply = { id: "99", time: 123, content: "Answer", quote: { sender: "", text: "Question" } };
const explanation = { reason: "plain_text_without_id" as const, rawText: "「Question" + groupReplyDivider + "Answer" };
const accountId = "uid:1", conversationKey = "group:2";
afterEach(() => { vi.unstubAllGlobals(); });

it("only names the web client on confirmed provenance", () => {
  expect(reasonDescription(false)).toBe("这条回复的引用内容只是普通文字，没有附上原消息的编号。桌面端可以还原引用样式，但无法确定它对应哪条消息。");
  expect(reasonDescription(true)).toBe("这条回复来自微博网页版。引用内容只是普通文字，没有附上原消息的编号。桌面端可以还原引用样式，但无法确定它对应哪条消息。");
});

it.each([{}, { rawText: "" }, { rawText: 7 }, { rawText: "「Other" + groupReplyDivider + "Answer" }, { reason: "other" }, { inferredSourceId: "33" }])(
  "limits the explanation to a valid upstream reply miss %j", async overrides => {
    vi.stubGlobal("fetch", async () => Response.json({
      ok: true, accountId, conversationKey, messages: [reply], ...explanation, ...overrides,
    }));
    const read = (upstream: boolean, resolve: boolean) =>
      fetchQuoteRecord(accountId, conversationKey, reply.id, upstream, resolve, new AbortController().signal);
    expect((await read(false, true)).explanation).toBeUndefined();
    expect((await read(true, false)).explanation).toBeUndefined();
    expect((await read(true, true)).explanation).toEqual(Object.keys(overrides).length ? undefined : explanation);
  });

it.each([
  { content: "New answer" }, { quote: { ...reply.quote, text: "Different" } },
  { quote: { ...reply.quote, id: "12" } }, { isRecalled: true }, { summaryOnly: true }, { media_type: 1 },
])("discards a stale explanation when polling changes the reply %j", async change => {
  let current: WeiboMessage = reply;
  const result = await navigateQuote(reply, {
    messages: () => [current], current: () => true, canReveal: () => false, recoverExact: vi.fn(),
    probe: async (id, upstream) => {
      if (upstream) current = { ...reply, ...change };
      return { messages: id === reply.id ? [reply] : [], explanation: upstream ? explanation : undefined };
    },
  });
  expect(result).toBeNull();
});

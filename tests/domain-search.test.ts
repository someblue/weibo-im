import { describe, it, expect } from "vitest";
import { searchLoadedMessages, highlightRanges } from "@/domain/im/search";
import { WeiboMessage } from "@/types/im";
import { getConversationPreview } from "@/domain/im/conversation";

const message = (id: string, text: string, time = 10): WeiboMessage => ({ id, time, text });

describe("In-conversation message search", () => {
  it("uses the withdrawal notice in the visible search and the conversation preview", () => {
    const archived: WeiboMessage = {
      id: "19", type: 344, sub_type: 101, recall_status: 0,
      text: "Archived text", recallNotice: "成员甲 撤回了一条消息",
    };
    expect(getConversationPreview(archived)).toBe(archived.recallNotice);
    expect(searchLoadedMessages([archived], "Archived")).toHaveLength(0);
    expect(searchLoadedMessages([archived], "撤回")).toHaveLength(1);
    const article = {
      id: "20", text: "官方账号分享", recall_status: 1, media_type: 13,
      url_objects: [{ url_ori: "https://weibo.com/example" }],
    };
    expect(getConversationPreview(article)).toBe("官方账号分享");
    expect(searchLoadedMessages([article], "分享")).toHaveLength(1);
  });

  it("returns matches newest first with the index into the searched array", () => {
    const messages = [
      message("1", "deploy the store", 1),
      message("2", "unrelated", 2),
      message("3", "Store is down", 3),
    ];

    const matches = searchLoadedMessages(messages, "store");

    expect(matches.map(match => match.messageId)).toEqual(["3", "1"]);
    expect(matches.map(match => match.index)).toEqual([2, 0]);
  });

  it("matches case-insensitively and reports every occurrence as ranges into the original text", () => {
    const matches = searchLoadedMessages([message("1", "Store the store in a STORE")], "store");

    expect(matches).toHaveLength(1);
    expect(matches[0].ranges).toEqual([
      { start: 0, end: 5 },
      { start: 10, end: 15 },
      { start: 21, end: 26 },
    ]);
    expect("Store the store in a STORE".slice(21, 26)).toBe("STORE");
  });

  it("falls back to content when text is absent and searches CJK bodies", () => {
    const messages: WeiboMessage[] = [
      { id: "1", time: 1, content: "明天上午的发布会改期了" },
      { id: "2", time: 2, text: "", content: "发布流程见文档" },
    ];

    const matches = searchLoadedMessages(messages, "发布");

    expect(matches.map(match => match.messageId)).toEqual(["2", "1"]);
    expect(matches[1].ranges).toEqual([{ start: 5, end: 7 }]);
  });

  it("treats an empty or whitespace-only query as no search at all", () => {
    const messages = [message("1", "anything")];

    expect(searchLoadedMessages(messages, "")).toEqual([]);
    expect(searchLoadedMessages(messages, "   \n\t ")).toEqual([]);
    expect(highlightRanges("anything", "  ")).toEqual([]);
  });

  it("does not overlap ranges for a repeated-character query", () => {
    expect(highlightRanges("aaaa", "aa")).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });

  it("keeps highlight offsets aligned for code points that expand when lowercased", () => {
    const text = "İstanbul meeting";

    expect(highlightRanges(text, "meeting")).toEqual([{ start: 9, end: 16 }]);
    expect(text.slice(9, 16)).toBe("meeting");
  });

  it("highlights the same trimmed query the search matched on", () => {
    const messages = [message("1", "release notes")];
    const matches = searchLoadedMessages(messages, "  release ");

    expect(matches[0].ranges).toEqual([{ start: 0, end: 7 }]);
    expect(highlightRanges("release notes", "  release ")).toEqual(matches[0].ranges);
  });

  it("skips messages without a body and returns nothing when no message matches", () => {
    const messages: WeiboMessage[] = [{ id: "1", time: 1 }, message("2", "hello")];

    expect(searchLoadedMessages(messages, "hello").map(match => match.messageId)).toEqual(["2"]);
    expect(searchLoadedMessages(messages, "absent")).toEqual([]);
  });

  it("bounds high-cardinality results to the requested newest-first window", () => {
    const messages = Array.from({ length: 1_000 }, (_, index) =>
      message(String(index), `common term ${index}`, index)
    );

    const matches = searchLoadedMessages(messages, "common", 101);

    expect(matches).toHaveLength(101);
    expect(matches[0]).toMatchObject({ messageId: "999", index: 999 });
    expect(matches.at(-1)).toMatchObject({ messageId: "899", index: 899 });
  });

  it("treats a non-positive result limit as an empty result window", () => {
    expect(searchLoadedMessages([message("1", "match")], "match", 0)).toEqual([]);
  });
});

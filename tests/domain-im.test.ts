import { describe, it, expect } from "vitest";
import {
  makeConversationKey,
  parseConversationKey,
  getConversationTestId,
  filterContacts,
} from "@/domain/im/conversation";
import {
  mergeMessages,
  isMessageMention,
  isMessageRecalled,
  resolveImageUrl,
} from "@/domain/im/message";
import { WeiboContact, WeiboMessage } from "@/types/im";

describe("Domain Conversation Rules", () => {
  it("formats and parses group and direct message conversation keys", () => {
    const groupKey = makeConversationKey(true, "101");
    expect(groupKey).toBe("group:101");
    expect(parseConversationKey(groupKey)).toEqual({ isGroup: true, id: "101" });

    const directMessageKey = makeConversationKey(false, "303");
    expect(directMessageKey).toBe("dm:303");
    expect(parseConversationKey(directMessageKey)).toEqual({ isGroup: false, id: "303" });
  });

  it("builds consistent test identifiers for conversation items", () => {
    expect(getConversationTestId(true, "101")).toBe("conversation-group-101");
    expect(getConversationTestId(false, "303")).toBe("conversation-dm-303");
  });

  it("filters contacts by tab categories and search keywords", () => {
    const sampleContacts: WeiboContact[] = [
      {
        user: {
          id: "101",
          name: "河湾读书群",
          type: 2,
          profile_image_url: "",
          verified: false,
        },
        message: { id: "1", text: "今日书单" },
        unread_count: 2,
      },
      {
        user: {
          id: "202",
          name: "操作分享群",
          type: 2,
          profile_image_url: "",
          verified: false,
        },
        message: { id: "2", text: "午后观察" },
        unread_count: 0,
      },
      {
        user: {
          id: "303",
          name: "投资伙伴",
          type: 1,
          profile_image_url: "",
          verified: true,
        },
        message: { id: "3", text: "私信问候" },
        unread_count: 1,
      },
    ];

    expect(filterContacts(sampleContacts, "all", "")).toHaveLength(3);
    expect(filterContacts(sampleContacts, "unread", "")).toHaveLength(2);
    expect(filterContacts(sampleContacts, "group", "")).toHaveLength(2);
    expect(filterContacts(sampleContacts, "dm", "")).toHaveLength(1);
    expect(filterContacts(sampleContacts, "all", "书单")).toHaveLength(1);
    expect(filterContacts(sampleContacts, "all", "不存在")).toHaveLength(0);
  });
});

describe("Domain Message Rules", () => {
  it("deduplicates messages by id and preserves order", () => {
    const originalMessages: WeiboMessage[] = [
      { id: "1001", time: 1700000010, text: "最初消息" },
      { id: "1002", time: 1700000020, text: "次要消息" },
    ];
    const incomingMessages: WeiboMessage[] = [
      { id: "1002", time: 1700000020, text: "次要消息更新" },
      { id: "1003", time: 1700000030, text: "全新消息" },
    ];

    const mergedResult = mergeMessages(originalMessages, incomingMessages);
    expect(mergedResult).toHaveLength(3);
    expect(mergedResult[0].id).toBe("1001");
    expect(mergedResult[1].id).toBe("1002");
    expect(mergedResult[2].id).toBe("1003");
  });

  it("handles same-second messages with tie-break ordering", () => {
    const firstSameSecond: WeiboMessage = { id: "alpha", time: 1700000050, text: "第一个同秒" };
    const secondSameSecond: WeiboMessage = { id: "beta", time: 1700000050, text: "第二个同秒" };

    const mergedResult = mergeMessages([], [secondSameSecond, firstSameSecond]);
    expect(mergedResult).toHaveLength(2);
    expect(mergedResult[0].id).toBe("alpha");
    expect(mergedResult[1].id).toBe("beta");
  });

  it("updates recall status while preserving previous text if incoming text is blank", () => {
    const existingMessage: WeiboMessage = {
      id: "9001",
      time: 1700000060,
      text: "重要历史文本",
      isRecalled: false,
    };
    const incomingRecall: WeiboMessage = {
      id: "9001",
      time: 1700000060,
      text: "",
      isRecalled: true,
    };

    const mergedResult = mergeMessages([existingMessage], [incomingRecall]);
    expect(mergedResult).toHaveLength(1);
    expect(mergedResult[0].isRecalled).toBe(true);
    expect(mergedResult[0].text).toBe("重要历史文本");
  });

  it("resolves image url from fid array when imageUrl is absent", () => {
    const messageWithFid: WeiboMessage = {
      id: "5001",
      fids: ["fid_stream_4444"],
    };
    expect(resolveImageUrl(messageWithFid)).toContain("fid_stream_4444");

    const messageWithDirectUrl: WeiboMessage = {
      id: "5002",
      imageUrl: "https://custom.example.com/photo.jpg",
    };
    expect(resolveImageUrl(messageWithDirectUrl)).toBe("https://custom.example.com/photo.jpg");
  });

  it("does not report a group system tip as recalled", () => {
    // The reported defect: sub_type 101 used to be recall evidence, so this rendered "已撤回".
    const antiFraudTip: WeiboMessage = {
      id: "7001",
      time: 1700000100,
      sub_type: 101,
      text: "涉及资金问题请务必提高警惕，谨防诈骗。查看案例",
    };
    expect(isMessageRecalled(antiFraudTip)).toBe(false);
  });

  it("reports a real recall and ignores a chat message that only mentions the phrase", () => {
    expect(isMessageRecalled({ id: "7002", recall_status: 1, text: "" })).toBe(true);
    expect(isMessageRecalled({ id: "7003", type: 344, text: "" })).toBe(true);
    expect(isMessageRecalled({ id: "7004", text: "对方撤回了一条消息" })).toBe(true);
    expect(
      isMessageRecalled({ id: "7005", text: "他刚才撤回了一条消息，我没看清内容" })
    ).toBe(false);
  });

  it("never lets a sticky recall flag override a system notice while merging", () => {
    const stored: WeiboMessage = {
      id: "7006",
      time: 1700000110,
      sub_type: 101,
      text: "涉及资金问题请务必提高警惕，谨防诈骗。查看案例",
      isRecalled: true,
    };
    const refetched: WeiboMessage = { ...stored, isRecalled: false };

    const [merged] = mergeMessages([stored], [refetched]);
    expect(merged.kind).toBe("system-notice");
    expect(merged.isRecalled).toBe(false);
  });

  it("keeps the merged recall flag and kind in agreement", () => {
    const existing: WeiboMessage = { id: "7007", time: 1700000120, text: "原始正文" };
    const tombstone: WeiboMessage = {
      id: "7007",
      time: 1700000120,
      text: "对方撤回了一条消息",
      recall_status: 1,
    };

    const [merged] = mergeMessages([existing], [tombstone]);
    expect(merged.kind).toBe("recalled");
    expect(merged.isRecalled).toBe(true);
    expect(merged.text).toBe("原始正文");
  });

  it("detects mentions for user screen name and group metadata", () => {
    const directMentionMessage: WeiboMessage = {
      id: "6001",
      text: "请问 @DemoMember 今天读哪一章",
    };
    expect(isMessageMention(directMentionMessage, "DemoMember")).toBe(true);

    const metadataMentionMessage: WeiboMessage = {
      id: "6002",
      group_chat_xinfo: { at: 1 },
    };
    expect(isMessageMention(metadataMentionMessage)).toBe(true);
  });
});

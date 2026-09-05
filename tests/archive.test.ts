import { describe, it, expect } from "vitest";
import {
  applyArchiveToMessageList,
  ArchivedMessageRecord,
} from "@/client/im/archive";
import { WeiboMessage } from "@/types/im";

describe("Archive Rules", () => {
  it("restores archived text for recalled message when archived", () => {
    const recalledMessage: WeiboMessage = {
      id: "9001",
      time: 1700000060,
      text: "成员撤回了一条消息",
      isRecalled: true,
    };

    const archiveRecordMap: Record<string, ArchivedMessageRecord> = {
      "9001": {
        text: "撤回前保存的重要信息",
      },
    };

    const restoredList = applyArchiveToMessageList([recalledMessage], archiveRecordMap);
    expect(restoredList).toHaveLength(1);
    expect(restoredList[0].isRecalled).toBe(true);
    expect(restoredList[0].text).toBe("撤回前保存的重要信息");
  });

  it("does not fabricate content when recalled message has no archive", () => {
    const recalledWithoutArchive: WeiboMessage = {
      id: "9002",
      time: 1700000070,
      text: "成员撤回了一条消息",
      isRecalled: true,
    };

    const emptyArchiveRecordMap: Record<string, ArchivedMessageRecord> = {};
    const restoredList = applyArchiveToMessageList([recalledWithoutArchive], emptyArchiveRecordMap);
    expect(restoredList).toHaveLength(1);
    expect(restoredList[0].isRecalled).toBe(true);
    expect(restoredList[0].text).toBe("成员撤回了一条消息");
  });
});

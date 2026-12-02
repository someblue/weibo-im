import { describe, expect, it } from "vitest";
import { defaultGroupRules, groupException } from "@/domain/im/group-notifications";

describe("custom group notifications", () => {
  const rules = { ...defaultGroupRules(true), mode: "custom" as const, keyword: "开会",
    members: [{ id: "11", name: "小林", avatar: "" }], redPackets: true };
  it("matches members by identity and keywords independently", () => {
    expect(groupException(rules, { id: "1", from_uid: 11 })).toBe("特别提醒");
    expect(groupException(rules, { id: "2", sender_screen_name: "小林" })).toBeNull();
    expect(groupException(rules, { id: "3", text: "明天开会" })).toBe("特别提醒");
    expect(groupException({ ...rules, special: false }, { id: "4", from_uid: 11 })).toBeNull();
    expect(groupException({ ...rules, mode: "mute" }, { id: "5", from_uid: 11 })).toBeNull();
    expect(groupException(rules, { id: "6", from_uid: 11, kind: "recalled" })).toBeNull();
  });
  it("uses the red packet card target from WebIM", () => {
    const card = (url: string) => ({ id: "1", url_objects: [{ url_ori: "", object: { object: { url } } }] });
    expect(groupException(rules, card("https://hongbao.weibo.com/example"))).toBe("红包通知");
    expect(groupException(rules, card("https://example.org/hongbao.weibo.com"))).toBeNull();
    expect(groupException(rules, { id: "2", text: "发红包了" })).toBeNull();
  });
});

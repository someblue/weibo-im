import { reactionCases, excludedCases } from "./fixtures/reaction-matrix";
import { canReactToMessage, configuredReactions, groupReactions } from "@/domain/im/group-reactions";
import { describe, expect, it } from "vitest";
import { mergeMessages } from "@/domain/im/message";
import { getWeiboEmotionUrl } from "@/domain/im/weibo-emotions";
import { normalizeMessage } from "@/server/weibo/normalize";
import { validateImageUrl } from "@/server/image-proxy/validator";

describe("Weibo reactions", () => {
  it("keeps valid aggregate counts in order, including unknown and selected reactions", () => {
    const message = normalizeMessage({ id: "123", attitude_info: { attitudes: [
      { name: "good", count: 2, selected: 1 },
      { name: "New reaction", count: 1 },
      { name: "Removed", count: 0 }, { name: "", count: 1 },
      { name: "Invalid", count: 1.5 }, null,
    ] } });
    expect(message.reactions).toEqual([
      { name: "good", count: 2, selected: true }, { name: "New reaction", count: 1 },
    ]);
  });

  it("clears the last reaction when the next same-ID snapshot omits attitude_info", () => {
    const record = { id: "123", time: 1 };
    const first = normalizeMessage({ ...record, attitude_info: { attitudes: [{ name: "good", count: 1 }] } });
    const next = JSON.parse(JSON.stringify(normalizeMessage(record)));
    expect(mergeMessages([first], [next])[0].reactions).toEqual([]);
  });

  it("accepts only catalogued expression images on the public emotion host", () => {
    const good = getWeiboEmotionUrl("good");
    expect(good).toBe("https://face.t.sinajs.cn/t4/appstyle/expression/ext/normal/7e/201810_good_mobile.png");
    expect(validateImageUrl(good!).category).toBe("public-avatar");
    expect(() => validateImageUrl(good! + "?unexpected")).toThrow();
    expect(() => validateImageUrl(good!.replace("good_mobile.png", "unknown.png"))).toThrow();
    expect(getWeiboEmotionUrl("constructor")).toBeUndefined();
  });
});

it("keeps the official order, all three likes and 25 distinct icons in the proxy allowlist", () => {
  expect(groupReactions).toHaveLength(25);
  const icons = groupReactions.map(name => getWeiboEmotionUrl(name)!);
  expect(new Set(icons).size).toBe(25);
  for (const url of icons) expect(validateImageUrl(url).category).toBe("public-avatar");
  expect(configuredReactions(["good", "赞啊", "未知", "点赞", "good"])).toEqual(["点赞", "good", "赞啊"]);
  expect(configuredReactions(undefined)).toEqual([]);
  expect(configuredReactions([])).toEqual([]);
});

it.each(reactionCases)("allows both authors of a group %s but never a DM, archive or summary", (_, raw) => {
  const message = normalizeMessage({ id: "5", ...raw });
  for (const isSelf of [true, false]) expect(canReactToMessage("group:101", { ...message, isSelf })).toBe(true);
  expect(canReactToMessage("dm:101", message)).toBe(false);
  expect(canReactToMessage("group:101", { ...message, summaryOnly: true })).toBe(false);
  expect(canReactToMessage("group:101", { ...message, isRecalled: true, hasRecallArchive: true })).toBe(false);
});

it.each(excludedCases)("rejects %s including when kind must be inferred", (_, raw) => {
  const message = normalizeMessage({ id: "5", ...raw });
  expect(canReactToMessage("group:101", message)).toBe(false);
  expect(canReactToMessage("group:101", { ...message, kind: undefined })).toBe(false);
});

it("replaces all summary fields on upgrade without reviving a withdrawn message", () => {
  const summary = { ...normalizeMessage({ id: "5", media_type: 13, is_redenvelope: 1,
    url_objects: [{ object: { object: { url: "https://hongbao.weibo.com/example" } } }] }), summaryOnly: true };
  const full = JSON.parse(JSON.stringify(normalizeMessage({ id: "5", content: "reply" })));
  const [upgraded] = mergeMessages([summary], [full]);
  expect(upgraded).toEqual(full);
  expect(canReactToMessage("group:101", upgraded)).toBe(true);
  const [withdrawn] = mergeMessages([{ ...summary, isRecalled: true, kind: "recalled" }], [full]);
  expect(withdrawn.kind).toBe("recalled");
  expect(canReactToMessage("group:101", withdrawn)).toBe(false);
});

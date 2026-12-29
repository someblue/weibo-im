import { describe, expect, it, vi } from "vitest";
import { isComposing, mentionEdit, searchMembers, updateQuery } from "@/domain/im/group-mention";
import { fetchGroupMembers } from "@/client/im/group-members";

describe("group mention", () => {
  it("ranks prefixes, substrings and ordered subsequences, preserving ties and duplicate names", () => {
    const members = ["许安宁", "宁安许", "小许宁", "许宁读书", "许宁", "许宁"].map((name, i) => ({ name, id: String(i) }));
    const found = searchMembers([...members, members[4]], "许宁");
    expect(found.map(m => m.member.id)).toEqual(["3", "4", "5", "2", "0"]);
    expect(found.at(-1)?.hit.positions).toEqual([0, 2]);
  });

  it("uses the best field, prefers nickname within a tier, and highlights actual letters", () => {
    const members = [
      { id: "1", name: "许宁", qp: "XuNing", jp: "XN" },
      { id: "2", name: "Xn读书" },
      { id: "3", name: "小xn" },
      { id: "4", name: "许安宁", qp: "xuanNing" },
    ];
    const found = searchMembers(members, "xN");
    expect(found.map(m => m.member.id)).toEqual(["2", "1", "3", "4"]);
    expect(found[1].hit).toMatchObject({ field: "jp", positions: [0, 1] });
    expect(found[3].hit.positions).toEqual([0, 3]);
    expect(searchMembers(members, "XUNI")[0].hit).toMatchObject({ field: "qp", positions: [0, 1, 2, 3] });
    expect(searchMembers(members, "ning")[0].hit.positions).toEqual([2, 3, 4, 5]);
  });

  it("anchors the query to this insertion and skips mail and links", () => {
    for (const left of ["abc@", "https://example.org/@", "www.a.com/@"]) {
      expect(updateQuery(null, left, "", "@")).toBeNull();
    }
    const start = updateQuery(null, "想请@", "带大家读", "@");
    const filtered = updateQuery(start, "想请@xn", "带大家读", "n");
    expect(filtered?.keyword).toBe("xn");
    expect(updateQuery(filtered, "想请@x", "带大家读", null)?.keyword).toBe("x");
    expect(updateQuery(filtered, "想请", "带大家读", null)).toBeNull();
    expect(updateQuery(filtered, "想请@xn带", "大家读", null)).toBeNull();
  });

  it.each(["正文", " 正文"])("backspace removes only inserted text before %s", after => {
    const edit = mentionEdit({ before: "请", keyword: "xn", after }, "许宁");
    const draft = "请" + edit.text + ("@xn" + after).slice(edit.replace.length);
    expect(draft).toBe("请@许宁 正文");
    expect(draft.replace(edit.backspace.remove, "")).toBe("请" + after);
  });

  it("defers keys throughout composition, including WebKit's final key", () => {
    expect(isComposing(true, { isComposing: false, keyCode: 13 })).toBe(true);
    expect(isComposing(false, { isComposing: true, keyCode: 40 })).toBe(true);
    expect(isComposing(false, { isComposing: false, keyCode: 229 })).toBe(true);
    expect(isComposing(false, { isComposing: false, keyCode: 13 })).toBe(false);
  });

  it("rejects failures and stale groups but accepts a partial roster on retry", async () => {
    const data = { id: "101", accountId: "a", members: [{ id: "1", name: "许宁" }], truncated: true };
    const fetcher = vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(Response.json({ ...data, id: "202" }))
      .mockResolvedValueOnce(Response.json(data));
    try {
      const load = () => fetchGroupMembers("a", "101", new AbortController().signal);
      await expect(load()).rejects.toThrow("offline");
      await expect(load()).rejects.toThrow("暂时无法读取群成员");
      await expect(load()).resolves.toEqual(data.members);
    } finally { fetcher.mockRestore(); }
  });
});

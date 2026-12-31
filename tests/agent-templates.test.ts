import { afterEach, expect, it, vi } from "vitest";
import { checkTemplate, defaultTemplates, planRestore, readTemplates, writeTemplates } from "@/client/agent/templates";

afterEach(() => vi.unstubAllGlobals());

it("counts graphemes after trimming, preserves line breaks and rejects invisible fields", () => {
  const glyph = "👨‍👩‍👧";
  expect(checkTemplate([], glyph.repeat(12), glyph.repeat(2000)).valid).toBe(true);
  expect(checkTemplate([], glyph.repeat(13), "x").valid).toBe(false);
  expect(checkTemplate([], "a", glyph.repeat(2001)).valid).toBe(false);
  expect(checkTemplate([], "a\nb", "x").valid).toBe(false);
  expect(checkTemplate([], "x", "  a\r\nb  ").text.value).toBe("a\nb");
  for (const blank of ["", " \t\n　", "\u200b\u200d", "\uFE0F", "\u3164", "\u2800"]) {
    expect(checkTemplate([], blank, "x").valid).toBe(false);
    expect(checkTemplate([], "x", blank).valid).toBe(false);
  }
});

it("rejects NFC duplicates by either field and the 21st template", () => {
  const items = [...defaultTemplates, { id: "x", title: "Café", prompt: "é" }];
  expect(checkTemplate(items, " Cafe\u0301 ", "x").name.error).toContain("同名");
  expect(checkTemplate(items, "x", "e\u0301").text.error).toContain("Café");
  expect(checkTemplate(items, "café", "É").valid).toBe(true);
  expect(checkTemplate(items, "x", items[0].prompt).valid).toBe(false);
  const list = Array.from({ length: 20 }, (_, i) => ({ id: String(i), title: "t" + i, prompt: "p" + i }));
  expect(checkTemplate(list.slice(1), "t", "p").valid).toBe(true);
  expect(checkTemplate(list, "t", "p").valid).toBe(false);
  expect(planRestore(list).conflicts).toEqual(["请先腾出 3 个位置。"]);
  expect(planRestore([items[1], { ...list[0], title: items[0].title, prompt: items[2].prompt }]).conflicts).toHaveLength(2);
  expect(planRestore([items[1]]).missing).toEqual([items[0], items[2]]);
});

it("keeps account preferences isolated and distinguishes missing from intentionally empty", () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  const before = readTemplates("a");
  expect(before).toMatchObject({ items: defaultTemplates });
  expect(writeTemplates("a", before, [])).toMatchObject({ items: [] });
  expect(storage.get("weibo-im:agent-templates:v1:a")).toBe("[]");
  expect(readTemplates("a")).toMatchObject({ items: [] });
  expect(readTemplates("b")).toMatchObject({ items: defaultTemplates });
  expect(writeTemplates("a", before, defaultTemplates).status).toBe("changed");
  expect(readTemplates("a")).toMatchObject({ items: [] });
});

it("never silently overwrites damaged, duplicate or inaccessible records", () => {
  const setItem = vi.fn();
  const item = defaultTemplates[0];
  for (const raw of ["{", "null", "[{}]", JSON.stringify([item, item]),
    JSON.stringify([{ ...item, title: "changed" }]), JSON.stringify([item, { ...item, id: "other" }])]) {
    vi.stubGlobal("localStorage", { getItem: () => raw, setItem });
    expect(readTemplates("a").status).toBe("damaged");
  }
  vi.stubGlobal("localStorage", { getItem() { throw new Error(); }, setItem });
  expect(readTemplates("a").status).toBe("unavailable");
  expect(setItem).not.toHaveBeenCalled();
});

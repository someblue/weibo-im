import { expect, test } from "vitest";
import { favoritePattern, matchesFavorite } from "@/client/im/favorite-search";

test("收藏短语保留内部空格、大小写和相邻命中，符号按字面处理", () => {
  const phrase = favoritePattern("  a.b [c]+  ")!;
  expect("A.b [C]+a.b [c]+".split(phrase)).toEqual(["", "A.b [C]+", "", "a.b [c]+", ""]);
  expect(phrase.test("aXb c")).toBe(false);
  expect(phrase.test("a.b  [c]+")).toBe(false);
  expect(favoritePattern("   ")).toBeNull();
  expect("<SCRIPT>alert(1)</script>".split(favoritePattern("<script>")!)[1]).toBe("<SCRIPT>");
});

test("不可用收藏只匹配保留的来源和发送者", () => {
  const row = {
    key: "dm:5",
    id: "1",
    sent: 1,
    changed: 2,
    active: true,
    hideQuote: true,
    name: "Team",
    sender: "Rui",
    unavailable: "recalled" as const,
  };
  for (const query of ["", "team", "RUI"]) expect(matchesFavorite(row, favoritePattern(query))).toBe(true);
  expect(matchesFavorite(row, favoritePattern("原文"))).toBe(false);
});

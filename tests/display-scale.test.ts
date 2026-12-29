import { afterEach, expect, it, vi } from "vitest";
import { applyScale, displaySizes, readScale, saveScale, watchScale } from "@/client/im/display-scale";

afterEach(() => { vi.unstubAllGlobals(); });

it("accepts only the four device preferences and round trips them outside account data", () => {
  let stored: string | null = null;
  vi.stubGlobal("localStorage", {
    getItem: () => stored,
    setItem(key: string, value: string) {
      expect(key).toBe("weibo-im.display-scale");
      stored = value;
    },
  });
  for (const invalid of [null, "140px", "0", "120", " 90", "NaN"]) {
    stored = invalid;
    expect(readScale()).toBe(100);
  }
  for (const { percent } of displaySizes) {
    expect(saveScale(percent)).toBe(true);
    expect(readScale()).toBe(percent);
  }
});

it("keeps scaling in memory if storage fails and captures every pane before reflow", () => {
  const fail = () => { throw new Error("storage denied"); };
  vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });
  expect(readScale()).toBe(100);
  expect(saveScale(140)).toBe(false);
  const style = { fontSize: "100%" };
  vi.stubGlobal("document", { documentElement: { style } });
  const sizes: string[] = [];
  const stop = [1, 2].map(() => watchScale(() => {
    sizes.push(style.fontSize);
    return () => { sizes.push(style.fontSize); };
  }));
  applyScale(140);
  stop.forEach(unsubscribe => unsubscribe());
  applyScale(100);
  expect(sizes).toEqual(["100%", "100%", "140%", "140%"]);
});

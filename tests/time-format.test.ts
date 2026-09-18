import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dayKeyOf,
  formatClockTime,
  formatDayLabel,
  formatSmartTime,
  parseTimeInput,
} from "@/lib/utils";

/**
 * The dense message layout reads one instant three ways — the clock in the bubble corner, the day
 * label on the separator, and the day key that decides where a run of messages ends. They are only
 * consistent because they share `parseTimeInput`, and the parts that are actually easy to get
 * wrong (seconds vs milliseconds, a local midnight boundary) are exercised here.
 *
 * Every timestamp is built with `new Date(y, m, d, ...)` and handed over in milliseconds, so the
 * expectations hold in whatever zone the suite runs in.
 */

/** Local wall-clock time as the epoch milliseconds the helpers accept. */
function localTime(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): number {
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("parseTimeInput", () => {
  it("reads a small number as unix seconds and a large one as milliseconds", () => {
    const milliseconds = localTime(2026, 9, 17, 13, 24);
    const bySeconds = parseTimeInput(Math.floor(milliseconds / 1000));
    const byMilliseconds = parseTimeInput(milliseconds);

    expect(bySeconds?.getTime()).toBe(milliseconds);
    expect(byMilliseconds?.getTime()).toBe(milliseconds);
  });

  it("reads a numeric string with the same rule", () => {
    const milliseconds = localTime(2026, 9, 17, 13, 24);
    expect(parseTimeInput(String(Math.floor(milliseconds / 1000)))?.getTime()).toBe(milliseconds);
  });

  it("returns null for a value no rule can turn into an instant", () => {
    expect(parseTimeInput("13:24")).toBeNull();
    expect(parseTimeInput("")).toBeNull();
    expect(parseTimeInput(undefined)).toBeNull();
  });
});

describe("formatClockTime", () => {
  it("prints a zero-padded local clock and nothing else, whatever the day", () => {
    expect(formatClockTime(localTime(2026, 9, 17, 9, 5))).toBe("09:05");
    // Two years back: still just the clock — the day is the separator's job, not the bubble's.
    expect(formatClockTime(localTime(2024, 1, 2, 23, 59))).toBe("23:59");
  });

  it("echoes an unparseable value rather than leaving the corner blank", () => {
    expect(formatClockTime("13:24")).toBe("13:24");
    expect(formatClockTime(undefined)).toBe("");
  });
});

describe("dayKeyOf", () => {
  it("is stable within a local day and changes across local midnight", () => {
    const beforeMidnight = dayKeyOf(localTime(2026, 9, 17, 23, 59, 45));
    const afterMidnight = dayKeyOf(localTime(2026, 9, 18, 0, 0, 15));

    expect(beforeMidnight).toBe("2026-09-17");
    expect(dayKeyOf(localTime(2026, 9, 17, 0, 0, 1))).toBe(beforeMidnight);
    // 30 seconds apart, yet a different day: a run of messages has to break here.
    expect(afterMidnight).not.toBe(beforeMidnight);
  });

  it("gives an unparseable timestamp an empty key, which never equals another one", () => {
    expect(dayKeyOf("13:24")).toBe("");
    expect(dayKeyOf(undefined)).toBe("");
  });
});

describe("formatDayLabel", () => {
  it("names today and yesterday relative to the current day, not to a 24-hour window", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(localTime(2026, 9, 18, 0, 30)));

    expect(formatDayLabel(localTime(2026, 9, 18, 23, 50))).toBe("今天");
    // 40 minutes ago, but on the previous calendar day.
    expect(formatDayLabel(localTime(2026, 9, 17, 23, 50))).toBe("昨天");
  });

  it("spells an older day out, and adds the year once it leaves this one", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(localTime(2026, 9, 18, 12, 0)));

    expect(formatDayLabel(localTime(2026, 9, 4, 17, 28))).toBe("9月4日");
    expect(formatDayLabel(localTime(2025, 8, 19, 14, 20))).toBe("2025年8月19日");
    expect(formatDayLabel("13:24")).toBe("");
  });
});

describe("formatSmartTime", () => {
  it("still answers as it did before the parser was extracted", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(localTime(2026, 9, 18, 12, 0)));

    expect(formatSmartTime(localTime(2026, 9, 18, 17, 28))).toBe("17:28");
    expect(formatSmartTime(localTime(2026, 9, 4, 17, 28))).toBe("9月4日 17:28");
    expect(formatSmartTime(localTime(2025, 8, 19, 14, 20))).toBe("2025年8月19日 14:20");
    expect(formatSmartTime("13:24")).toBe("13:24");
    expect(formatSmartTime(undefined)).toBe("");
  });
});

import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * The one place a wire timestamp becomes a `Date`.
 *
 * Upstream spells a time three ways — unix seconds, unix milliseconds, and a date string — and the
 * dense layout now needs three different renderings of the same instant (clock, day label, day
 * key). Parsing once here is what keeps those three from drifting apart. Returns `null` for
 * anything unparseable, so a caller can decide whether to echo the raw value or say nothing.
 */
export function parseTimeInput(timeInput?: number | string): Date | null {
  if (!timeInput) return null;
  let date: Date;

  if (typeof timeInput === "number") {
    date = new Date(timeInput > 1e11 ? timeInput : timeInput * 1000);
  } else if (!isNaN(Number(timeInput)) && !timeInput.includes(":") && !timeInput.includes("-") && !timeInput.includes("/")) {
    const num = Number(timeInput);
    date = new Date(num > 1e11 ? num : num * 1000);
  } else {
    date = new Date(timeInput);
  }

  return isNaN(date.getTime()) ? null : date;
}

export function formatSmartTime(timeInput?: number | string): string {
  if (!timeInput) return "";
  const date = parseTimeInput(timeInput);

  if (!date) {
    return String(timeInput);
  }

  const now = new Date();
  const isSameYear = date.getFullYear() === now.getFullYear();
  const isSameMonth = isSameYear && date.getMonth() === now.getMonth();
  const isToday = isSameMonth && date.getDate() === now.getDate();

  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const timePart = `${hours}:${minutes}`;

  // 1. 如果是当天：仅渲染时间 "17:28"
  if (isToday) {
    return timePart;
  }

  const month = date.getMonth() + 1;
  const day = date.getDate();
  const datePart = `${month}月${day}日`;

  // 2. 如果是去年和之前：年份 + 日期 + 时间 "2025年8月19日 14:20"
  if (!isSameYear) {
    return `${date.getFullYear()}年${datePart} ${timePart}`;
  }

  // 3. 更早的时间（今年其他日期）：日期 + 时间 "9月4日 17:28"
  return `${datePart} ${timePart}`;
}

/**
 * Just the clock, `17:28`, for the timestamp that now rides in the corner of every bubble.
 *
 * The date is deliberately absent: the day a message belongs to is carried once by the day
 * separator above its run, so repeating it on every row would spend the width the dense layout is
 * trying to reclaim. An unparseable value falls back to whatever upstream sent, same as
 * `formatSmartTime`, rather than printing an empty corner.
 */
export function formatClockTime(timeInput?: number | string): string {
  if (!timeInput) return "";
  const date = parseTimeInput(timeInput);
  if (!date) {
    return String(timeInput);
  }
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/**
 * The local calendar day a timestamp falls on, `2026-09-17`.
 *
 * Grouping compares these strings rather than raw offsets: "the same day" is a local-calendar
 * question, so two messages 30 seconds apart across midnight have to land in different groups.
 * Empty string for an unparseable value — an unknown day never equals another unknown day, which
 * is what keeps a timestamp-less row from silently joining the run above it.
 */
export function dayKeyOf(timeInput?: number | string): string {
  const date = parseTimeInput(timeInput);
  if (!date) return "";
  return (
    String(date.getFullYear()) +
    "-" +
    String(date.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(date.getDate()).padStart(2, "0")
  );
}

/** The day separator's label: `今天` / `昨天` / `9月17日` / `2025年8月19日`. */
export function formatDayLabel(timeInput?: number | string): string {
  const date = parseTimeInput(timeInput);
  if (!date) return "";

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayDistance = Math.round((startOfToday.getTime() - startOfDate.getTime()) / 86400000);

  if (dayDistance === 0) return "今天";
  if (dayDistance === 1) return "昨天";

  const datePart = `${String(date.getMonth() + 1)}月${String(date.getDate())}日`;
  return date.getFullYear() === now.getFullYear()
    ? datePart
    : `${String(date.getFullYear())}年${datePart}`;
}

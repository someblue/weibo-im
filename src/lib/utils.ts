import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatSmartTime(timeInput?: number | string): string {
  if (!timeInput) return "";
  let date: Date;

  if (typeof timeInput === "number") {
    date = new Date(timeInput > 1e11 ? timeInput : timeInput * 1000);
  } else if (!isNaN(Number(timeInput)) && !timeInput.includes(":") && !timeInput.includes("-") && !timeInput.includes("/")) {
    const num = Number(timeInput);
    date = new Date(num > 1e11 ? num : num * 1000);
  } else {
    const parsed = new Date(timeInput);
    if (!isNaN(parsed.getTime())) {
      date = parsed;
    } else if (String(timeInput).includes(":")) {
      return String(timeInput);
    } else {
      return String(timeInput);
    }
  }

  if (isNaN(date.getTime())) {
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

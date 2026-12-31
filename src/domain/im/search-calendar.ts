export function localDate(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
}

export function priorMonth(date: Date) {
  return new Date(
    date.getFullYear(),
    date.getMonth() - 1,
    Math.min(date.getDate(), new Date(date.getFullYear(), date.getMonth(), 0).getDate()),
  );
}

export function monthDays(date: Date) {
  const year = date.getFullYear(),
    month = date.getMonth();
  return Array.from(
    { length: new Date(year, month + 1, 0).getDate() + 1 },
    (_, i) => new Date(year, month, i + 1).getTime() / 1000,
  );
}

export function dayFilter(date: Date) {
  const days = monthDays(date);
  return { kind: "date" as const, days, start: days[date.getDate() - 1], end: days[date.getDate()] };
}

export function galleryGroup(time: number, now: Date) {
  const date = new Date(time * 1000);
  const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  if (!time) return "时间未知";
  if (localDate(date) === localDate(now)) return "今天";
  if (date >= week && date < now) return "本周";
  const year = date.getFullYear() === now.getFullYear();
  if (year && date.getMonth() === now.getMonth()) return "本月";
  return (year ? "" : date.getFullYear() + " 年 ") + (date.getMonth() + 1) + " 月";
}

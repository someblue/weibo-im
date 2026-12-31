"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { isComposing } from "@/domain/im/group-mention";
import { localDate, monthDays } from "@/domain/im/search-calendar";

export function chineseDate(date: Date) {
  const [year, month, day] = localDate(date).split("-");
  return year + "年" + month + "月" + day + "日";
}

type Props = {
  anchor: HTMLElement | null;
  month: Date;
  selected?: Date;
  onMonth: (month: Date) => void;
  onPick: (date: Date) => void;
  onDismiss: (restoreFocus: boolean) => void;
  disabled?: (date: Date) => boolean;
  children?: ReactNode;
  suspended?: boolean;
  autoFocus?: boolean;
};

export function CalendarPopover({
  anchor,
  month,
  selected,
  onMonth,
  onPick,
  onDismiss,
  disabled,
  children,
  suspended,
  autoFocus = true,
}: Props) {
  const popup = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(() => selected ?? month);
  const today = new Date();
  const year = month.getFullYear(),
    m = month.getMonth();
  const days = monthDays(month)
    .slice(0, -1)
    .map((t) => new Date(t * 1000));
  const current = cursor.getFullYear() === year && cursor.getMonth() === m ? cursor : days[0];
  const focus = useRef(autoFocus);

  useLayoutEffect(() => {
    const el = popup.current;
    if (!el || !anchor || suspended) return;
    const position = () => {
      const box = anchor.getBoundingClientRect();
      const left = Math.min(innerWidth - el.offsetWidth - 8, box.right - el.offsetWidth);
      const above = box.top - el.offsetHeight - 6;
      const below = box.bottom + 6;
      const top =
        below + el.offsetHeight <= innerHeight - 8
          ? below
          : above >= 8
            ? above
            : innerHeight - el.offsetHeight - 8;
      el.style.left = Math.max(8, left) + "px";
      el.style.top = Math.max(8, top) + "px";
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    observer.observe(anchor);
    if (anchor.parentElement) observer.observe(anchor.parentElement);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [anchor, suspended]);

  useLayoutEffect(() => {
    if (focus.current && !suspended) {
      popup.current?.querySelector<HTMLElement>('[data-cursor="true"]')?.focus({ preventScroll: true });
      focus.current = false;
    }
  });

  const dismiss = useEffectEvent(onDismiss);
  useEffect(() => {
    if (suspended) return;
    function outside(event: PointerEvent) {
      const target = event.target as Node;
      if (target instanceof Element && target.closest('[data-slot="resizable-handle"]')) return;
      if (!anchor?.contains(target) && !popup.current?.contains(target)) dismiss(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.repeat || event.defaultPrevented || isComposing(false, event)) return;
      if (document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]')) return;

      event.preventDefault();
      dismiss(true);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [anchor, suspended]);

  function move(next: Date, keyboard = false) {
    if (next > today) next = today;
    focus.current = keyboard;
    setCursor(next);
    if (next.getFullYear() !== year || next.getMonth() !== m) onMonth(next);
  }
  function turn(delta: number, keyboard = false) {
    move(
      new Date(year, m + delta, Math.min(current.getDate(), new Date(year, m + delta + 1, 0).getDate())),
      keyboard,
    );
  }
  const nav = (delta: number, title: string, icon: ReactNode) => (
    <button
      type="button"
      aria-label={title}
      className="grid size-7 place-items-center rounded-md hover:bg-muted disabled:opacity-25"
      disabled={new Date(year, m + delta, 1) > today}
      onClick={() => turn(delta)}
    >
      {icon}
    </button>
  );
  return (
    <div
      ref={popup}
      hidden={suspended}
      role="group"
      aria-label="选择日期"
      data-testid="calendar-popover"
      className="fixed z-40 max-h-[calc(100dvh-16px)] w-[19rem] max-w-[calc(100vw-16px)] overflow-auto rounded-xl border bg-card p-3 text-xs shadow-lg"
    >
      <div className="flex items-center justify-between">
        {nav(-12, "上一年", <ChevronsLeft className="size-4" />)}
        {nav(-1, "上个月", <ChevronLeft className="size-4" />)}
        <strong aria-live="polite" className="text-sm">
          {year}年{m + 1}月
        </strong>
        {nav(1, "下个月", <ChevronRight className="size-4" />)}
        {nav(12, "下一年", <ChevronsRight className="size-4" />)}
      </div>
      <div className="my-2 grid grid-cols-7 justify-items-center gap-y-1 text-center">
        {[..."一二三四五六日"].map((day) => (
          <span key={day} className="py-1 text-muted-foreground">
            {day}
          </span>
        ))}
        {days.map((date, i) => {
          const unavailable = date > today || !!disabled?.(date);
          const active = current.getDate() === i + 1;
          return (
            <button
              type="button"
              key={i}
              tabIndex={active ? 0 : -1}
              data-cursor={active}
              style={!i ? { gridColumnStart: ((date.getDay() + 6) % 7) + 1 } : undefined}
              aria-pressed={selected?.getTime() === date.getTime()}
              aria-disabled={unavailable}
              aria-label={year + "年" + (m + 1) + "月" + (i + 1) + "日"}
              className="size-8 rounded-full hover:bg-muted focus-visible:ring-2 focus-visible:ring-primary aria-disabled:cursor-default aria-disabled:opacity-30 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
              onClick={() => {
                if (!unavailable) onPick(date);
              }}
              onKeyDown={(e) => {
                if (isComposing(false, e.nativeEvent)) return;
                const delta = { ArrowUp: -7, ArrowDown: 7, ArrowLeft: -1, ArrowRight: 1 }[e.key];
                if (delta !== undefined) move(new Date(year, m, i + 1 + delta), true);
                else if (e.key === "PageUp" || e.key === "PageDown")
                  turn((e.shiftKey ? 12 : 1) * (e.key === "PageUp" ? -1 : 1), true);
                else if (e.key === "Home" || e.key === "End")
                  move(e.key === "Home" ? days[0] : days[days.length - 1], true);
                else return;
                e.preventDefault();
              }}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
      {children}
    </div>
  );
}

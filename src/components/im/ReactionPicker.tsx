"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ContextMenu } from "@base-ui/react/context-menu";
import { menuItemStyle } from "./MessageActionMenu";
import { useReactionChoices } from "./ReactionChoices";
import { ChevronRight, ThumbsUp } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ReactionIcon, reactionLabel, selectedStyle, type ReactionActions } from "./MessageReactions";

export function ReactionPicker({ actions }: { actions: ReactionActions }) {
  const { names } = useReactionChoices();
  const { pending, reactions, toggle } = actions;
  const liked = reactions.some(item => item.name === "good" && item.selected);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const keyboard = useRef(false);

  function keep() {
    window.clearTimeout(timer.current);
  }
  function leave() {
    keep();
    timer.current = window.setTimeout(() => {
      if (!panel.current?.contains(document.activeElement)) setOpen(false);
    }, 300);
  }
  function focusCell(index: number) {
    const cells = panel.current?.querySelectorAll("button");
    cells?.[Math.max(0, index)]?.focus({ preventScroll: true });
    cells?.[Math.max(0, index)]?.scrollIntoView({ block: "nearest" });
  }
  function show(byKeyboard: boolean) {
    keep();
    keyboard.current = byKeyboard;
    if (open && byKeyboard) focusCell(names.indexOf("good"));
    setOpen(true);
  }
  function choose(name: string) {
    if (pending.includes(name)) return;
    setOpen(false);
    anchor.current?.focus({ preventScroll: true });
    if (names.includes(name)) void toggle(name);
  }

  useLayoutEffect(() => {
    const button = anchor.current;
    const box = panel.current;
    if (!open || !button || !box) return;
    const dismiss = () => setOpen(false);
    document.dispatchEvent(new Event("open-reaction-picker"));
    document.addEventListener("open-reaction-picker", dismiss);
    const outside = (event: Event) => {
      if (!box.contains(event.target as Node) && !button.contains(event.target as Node)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      button.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    const observer = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) dismiss(); });
    observer.observe(button);

    // Track layout shifts too (new messages, late images, panel resizing). The transparent
    // padding spans the entire gap, including diagonal paths to the outer columns.
    let frame: number;
    const place = () => {
      const rect = button.getBoundingClientRect();
      const menu = box;
      const above = rect.top - 8;
      const below = innerHeight - rect.bottom - 8;
      const grid = menu.firstElementChild as HTMLElement;
      const fullHeight = grid.scrollHeight + menu.offsetHeight - grid.clientHeight;
      const up = above >= fullHeight || above > below;
      const space = up ? above : below;
      menu.style.maxHeight = space + "px";
      menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8,
        rect.left + (rect.width - menu.offsetWidth) / 2)) + "px";
      menu.style.top = (up ? rect.top - menu.offsetHeight : rect.bottom) + "px";
      frame = requestAnimationFrame(place);
    };
    place();
    return () => {
      keep();
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("open-reaction-picker", dismiss);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open]);

  // Updating the list must not cancel a pending mouse-leave or revive a dismissed panel.
  useLayoutEffect(() => {
    if (open && keyboard.current && !panel.current?.contains(document.activeElement)) {
      focusCell(names.indexOf("good"));
    }
  }, [open, names]);

  const label = !names.includes("good") ? "选择表情回应" : liked ? "取消点赞" : "点赞";
  return <>
    <button ref={anchor} type="button" data-slot="button"
      title={label} aria-label={label} aria-pressed={liked} aria-expanded={open}
      className={cn(buttonVariants({ variant: "ghost", size: "icon-xs" }),
        liked && "bg-orange-100 text-orange-600 hover:bg-orange-100 aria-expanded:bg-orange-100")}
      onMouseEnter={() => show(false)} onMouseLeave={leave}
      onKeyDown={event => {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          show(true);
        } else if (event.key === "Tab") setOpen(false);
      }}
      onClick={() => names.includes("good") ? choose("good") : show(true)}><ThumbsUp /></button>
    {open && createPortal(
      <div ref={panel} role="group" aria-label="选择表情回应" onMouseEnter={keep} onMouseLeave={leave}
        className="fixed z-50 flex w-[min(13.5rem,calc(100vw-16px))] flex-col py-1.5"
        onKeyDown={event => {
          if (event.key === "Tab") {
            setOpen(false);
            anchor.current?.focus({ preventScroll: true });
            return;
          }
          const index = Number((event.target as HTMLElement).dataset.index);
          const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -5, ArrowDown: 5 };
          const step = steps[event.key];
          if (!step) return;
          event.preventDefault();
          const next = index + step;
          if (next >= 0 && next < names.length && (Math.abs(step) === 5 || Math.floor(index / 5) === Math.floor(next / 5))) focusCell(next);
        }}>
        <div className="grid grid-cols-5 gap-1 overflow-auto rounded-xl border bg-popover p-2 shadow-lg motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:duration-150">
          {!names.length && <ReactionStatus />}
          {names.map((name, index) => {
            const item = reactions.find(entry => entry.name === name);
            const description = reactionLabel(name, item);
            return <Tooltip key={name}>
              <TooltipTrigger type="button" tabIndex={-1} data-index={index} aria-label={description}
                aria-pressed={Boolean(item?.selected)} aria-disabled={pending.includes(name)}
                onClick={() => choose(name)}
                className={cellStyle(item?.selected)}>
                <ReactionIcon name={name} large />
              </TooltipTrigger>
              <TooltipContent className="pointer-events-none">{description}</TooltipContent>
            </Tooltip>;
          })}
        </div>
      </div>, document.body)}
  </>;
}

function cellStyle(selected?: boolean) {
  return cn("flex aspect-square items-center justify-center rounded-lg border text-3xs leading-tight focus-visible:outline-2 focus-visible:outline-ring",
    selected ? selectedStyle : "border-transparent hover:bg-muted data-highlighted:bg-muted");
}

function ReactionStatus({ submenu = false }: { submenu?: boolean }) {
  const { failed, retry } = useReactionChoices();
  const style = "cursor-pointer rounded px-2 py-1 text-primary underline data-highlighted:bg-accent";
  return <div className="col-span-full text-center text-sm" role="status">
    {failed ? <>表情加载失败
      {submenu ? <ContextMenu.Item className={style} closeOnClick={false} onClick={retry}>重试</ContextMenu.Item>
        : <button type="button" className={style} onClick={retry}>重试</button>}
    </> : "正在加载表情…"}
  </div>;
}

export function ReactionSubmenu({ actions }: { actions: ReactionActions }) {
  const { names } = useReactionChoices();
  return <ContextMenu.SubmenuRoot>
    <ContextMenu.SubmenuTrigger openOnHover delay={0} closeDelay={200} className={menuItemStyle}>
      表态<ChevronRight className="ml-auto size-4" />
    </ContextMenu.SubmenuTrigger>
    <ContextMenu.Portal className="pointer-events-none! fixed inset-0 z-[71] transform-gpu [&>*]:pointer-events-auto">
      <ContextMenu.Positioner sideOffset={2} collisionPadding={4}>
        <ContextMenu.Popup data-slot="reaction-submenu"
          className="grid max-h-[var(--available-height)] w-[min(13.5rem,calc(100vw-16px))] grid-cols-5 gap-1 overflow-auto overscroll-contain rounded-xl border bg-popover p-2 text-popover-foreground shadow-lg">
          {!names.length && <ReactionStatus submenu />}
          {names.map(name => {
            const item = actions.reactions.find(entry => entry.name === name);
            const label = reactionLabel(name, item);
            return <ContextMenu.Item key={name} aria-label={label} title={label} disabled={actions.pending.includes(name)}
              className={cellStyle(item?.selected)} onClick={() => actions.toggle(name)}>
              <ReactionIcon name={name} large />
            </ContextMenu.Item>;
          })}
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>
  </ContextMenu.SubmenuRoot>;
}

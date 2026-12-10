"use client";

import { ContextMenu } from "@base-ui/react/context-menu";
import { useRef, useState, type ReactNode } from "react";
import type { BannerExample } from "@/domain/im/banner-filter";
import { MessageActionMenu, menuItemStyle } from "./MessageActionMenu";

export function NoticeActionMenu({ children, choice, hidden, onToggle }: {
  children: ReactNode; choice?: BannerExample; hidden: boolean; onToggle: (choice: BannerExample) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const beforeContext = useRef<Range | null | undefined>(undefined);
  const [selection, setSelection] = useState("");
  const [error, setError] = useState("");
  function selectedRange() {
    const current = window.getSelection();
    if (!current || current.isCollapsed || !current.rangeCount) return null;
    const range = current.getRangeAt(0);
    return row.current?.contains(range.commonAncestorContainer) ? range : null;
  }
  function captureContext() {
    const prior = beforeContext.current;
    beforeContext.current = undefined;
    // WebKit selects the word under a secondary click between mousedown and contextmenu.
    const range = prior === undefined ? selectedRange() : prior;
    if (prior !== undefined && selectedRange()) {
      const current = window.getSelection();
      current?.removeAllRanges();
      if (range) current?.addRange(range);
    }
    setSelection(range?.toString() || "");
    setError("");
  }
  async function copy() {
    try { await navigator.clipboard.writeText(selection || row.current?.innerText.trim() || ""); }
    catch { setError("复制失败，请选择消息文字后复制。"); }
  }
  return <>
    <MessageActionMenu label="横幅操作" trigger={<div ref={row} tabIndex={-1} onMouseDownCapture={event => {
      if (event.button === 2 || (event.button === 0 && event.ctrlKey)) {
        const range = selectedRange();
        const atSelection = range && Array.from(range.getClientRects()).some(rect =>
          event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom);
        beforeContext.current = atSelection ? range.cloneRange() : null;
      } else beforeContext.current = undefined;
    }} onContextMenuCapture={captureContext}>{children}</div>}>
      <ContextMenu.Item className={menuItemStyle} onClick={copy}>{selection ? "复制所选文字" : "复制消息文字"}</ContextMenu.Item>
      {choice && <ContextMenu.Item className={menuItemStyle} onClick={() => onToggle(choice)}>
        {hidden ? "恢复显示" : "在本群隐藏"}{choice.kind === "known" ? choice.label : "这种横幅…"}
      </ContextMenu.Item>}
    </MessageActionMenu>
    {error && <p role="alert" className="text-center text-xs text-destructive">{error}</p>}
  </>;
}

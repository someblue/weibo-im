"use client";

import { useContext, useEffect, useRef, useState, type ReactElement } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { Copy, Download } from "lucide-react";
import { copyMessageImage, prepareClipboardImage, saveMessageImage } from "@/client/im/image-actions";
import type { MessageImageSource } from "@/domain/im/message-image";
import { MessageImageAccount, messageImageUrl } from "@/client/im/message-image";

export function useImageActions(source: MessageImageSource) {
  const accountId = useContext(MessageImageAccount);
  const url = messageImageUrl(source, accountId);
  const pending = useRef<AbortController | null>(null);
  const [prepared, setPrepared] = useState<{ url: string; blob: Blob } | null>(null);
  const [prepareError, setPrepareError] = useState(false);
  useEffect(() => () => pending.current?.abort(), [url]);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => setFeedback(""), 4500);
    return () => window.clearTimeout(timeout);
  }, [feedback]);

  function menuChanged(open: boolean) {
    pending.current?.abort();
    setPrepared(null);
    setPrepareError(false);
    if (!open) return;
    // Clipboard.write must start in the click gesture even when downloading the original takes seconds.
    const controller = new AbortController();
    pending.current = controller;
    void prepareClipboardImage(url, controller.signal).then(blob => {
      if (!controller.signal.aborted) setPrepared({ url, blob });
    }).catch(() => {
      if (!controller.signal.aborted) setPrepareError(true);
    });
  }

  async function copy() {
    if (prepared?.url !== url) return;
    try {
      await copyMessageImage(prepared.blob);
      setFeedback("图片已复制");
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "复制图片失败");
    }
  }

  async function save() {
    try {
      const name = await saveMessageImage(source, accountId);
      setFeedback(`已保存到下载文件夹 · ${name}`);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "保存图片失败");
    }
  }

  return { copy, save, feedback, menuChanged, canCopy: prepared?.url === url, prepareError };
}

export function ImageActionMenu({ trigger, actions }: {
  trigger: ReactElement;
  actions: ReturnType<typeof useImageActions>;
}) {
  const itemStyle = "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground";
  return (
    <ContextMenu.Root onOpenChange={actions.menuChanged}>
      <ContextMenu.Trigger render={trigger} />
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-[70]" sideOffset={2}>
          <ContextMenu.Popup aria-label="图片操作" className="min-w-32 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg">
            <ContextMenu.Item className={itemStyle} disabled={!actions.canCopy} onClick={actions.copy}>
              <Copy className="size-4" />{actions.canCopy ? "复制图片" : actions.prepareError ? "原图读取失败，请重新打开菜单" : "正在读取原图…"}
            </ContextMenu.Item>
            <ContextMenu.Item className={itemStyle} onClick={actions.save}><Download className="size-4" />保存图片</ContextMenu.Item>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

"use client";

import { useEffect, useState, type ReactElement } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { Copy, Download } from "lucide-react";
import { copyMessageImage, saveMessageImage } from "@/client/im/image-actions";

export function useImageActions(url: string) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const timeout = window.setTimeout(() => setFeedback(""), 4500);
    return () => window.clearTimeout(timeout);
  }, [feedback]);

  async function copy() {
    try {
      await copyMessageImage(url);
      setFeedback("图片已复制");
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "复制图片失败");
    }
  }

  async function save() {
    try {
      const name = await saveMessageImage(url);
      setFeedback(`已保存到下载文件夹 · ${name}`);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "保存图片失败");
    }
  }

  return { copy, save, feedback };
}

export function ImageActionMenu({ trigger, actions }: {
  trigger: ReactElement;
  actions: ReturnType<typeof useImageActions>;
}) {
  const itemStyle = "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground";
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger render={trigger} />
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-[70]" sideOffset={2}>
          <ContextMenu.Popup aria-label="图片操作" className="min-w-32 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg">
            <ContextMenu.Item className={itemStyle} onClick={actions.copy}><Copy className="size-4" />复制图片</ContextMenu.Item>
            <ContextMenu.Item className={itemStyle} onClick={actions.save}><Download className="size-4" />保存图片</ContextMenu.Item>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

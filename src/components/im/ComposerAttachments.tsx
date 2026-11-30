import { useCallback } from "react";
import { FileText, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { UploadKind } from "@/domain/im/upload";

export type ComposerAttachment = { id: string; kind: UploadKind; file: File };

function AttachmentPreview({ attachment }: { attachment: ComposerAttachment }) {
  const imageRef = useCallback((image: HTMLImageElement | null) => {
    if (!image) return;
    const url = URL.createObjectURL(attachment.file);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [attachment.file]);

  if (attachment.kind === "image") {
    // The thumbnail only exists in the local draft and never goes through the image optimizer.
    // eslint-disable-next-line @next/next/no-img-element
    return <img ref={imageRef} alt="" className="size-12 shrink-0 rounded-md bg-muted object-cover" />;
  }
  return <FileText className="size-8 shrink-0 text-muted-foreground" />;
}

export function ComposerAttachments({ items, disabled, onRemove }: {
  items: ComposerAttachment[];
  disabled: boolean;
  onRemove: (id: string) => void;
}) {
  return (
    <ul aria-label="待发送附件" className="flex gap-2 overflow-x-auto px-2 pt-2">
      {items.map(item => (
        <li key={item.id} className="flex max-w-56 shrink-0 items-center gap-2 rounded-lg border border-border bg-surface-raised py-1 pl-1.5 pr-1">
          <AttachmentPreview attachment={item} />
          <span className="truncate text-sm" title={item.file.name}>{item.file.name}</span>
          <Button type="button" variant="ghost" size="icon-xs" disabled={disabled}
            aria-label={`移除 ${item.file.name}`} title="移除" onClick={() => onRemove(item.id)}>
            <X />
          </Button>
        </li>
      ))}
    </ul>
  );
}

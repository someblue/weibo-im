"use client";

import React, { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, ExternalLink, RotateCcw, RotateCw, X, ZoomIn, ZoomOut } from "lucide-react";
import { ImageActionMenu, useImageActions } from "./ImageActionMenu";
import { openOriginalMessageImage } from "@/client/im/image-actions";
import { Spinner } from "@/components/ui/spinner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

interface ImageViewerModalProps {
  images: readonly { id: string; url: string }[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
  onLoadPrevious?: () => void;
  loadingPrevious?: boolean;
  previousError?: string | null;
}

const MIN_SCALE = 0.25;
const MAX_SCALE = 8;
/** Keyboard nudge, in viewport pixels, for one arrow-key press. */
const PAN_STEP = 40;

function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** Icon-only viewer control: the tooltip and the accessible name are always the same string. */
function ViewerAction({
  label,
  onClick,
  children,
  disabled,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            onClick={onClick}
            disabled={disabled}
            className="rounded-full text-background/80 hover:bg-background/15 hover:text-background"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function ImageViewerContent({ imageUrl, onClose, previous, next, index, total, loadingPrevious, previousError }: {
  imageUrl: string; onClose: () => void; previous?: () => void; next?: () => void; index: number; total: number;
  loadingPrevious?: boolean; previousError?: string | null;
}) {
  const actions = useImageActions(imageUrl);
  const [original, setOriginal] = useState<{ url: string; busy: boolean; error?: string } | null>(null);
  const openingOriginal = original?.url === imageUrl && original.busy;
  const [scale, setScale] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [rotation, setRotation] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const pressedMask = useRef(false);
  // Keep the dialog and its focused controls mounted while resetting the next photo's transform.
  const [viewedUrl, setViewedUrl] = useState(imageUrl);
  if (viewedUrl !== imageUrl) {
    setViewedUrl(imageUrl);
    setScale(1);
    setRotation(0);
    setPosition({ x: 0, y: 0 });
    setIsDragging(false);
  }

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || (event.target instanceof Element && event.target.closest('[role="menu"]'))) return;
    const pan = event.shiftKey;
    switch (event.key) {
      case "ArrowLeft":
        if (pan) setPosition(point => ({ ...point, x: point.x + PAN_STEP }));
        else if (!loadingPrevious) previous?.();
        break;
      case "ArrowRight":
        if (pan) setPosition(point => ({ ...point, x: point.x - PAN_STEP }));
        else next?.();
        break;
      case "ArrowUp":
        if (pan) { setPosition(point => ({ ...point, y: point.y + PAN_STEP })); break; }
        setScale(value => clampScale(value * 1.25));
        break;
      case "ArrowDown":
        if (pan) { setPosition(point => ({ ...point, y: point.y - PAN_STEP })); break; }
        setScale(value => clampScale(value / 1.25));
        break;
      case "+": case "=": setScale(value => clampScale(value * 1.25)); break;
      case "-": setScale(value => clampScale(value / 1.25)); break;
      case "0": handleReset(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  });

  useEffect(() => {
    // WebKit can move focus to the document when a paging button is disabled or disappears.
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Trackpad pinch arrives as a wheel event with `ctrlKey`; it needs a gentler step than a mouse.
  const handleWheel = useCallback((event: React.WheelEvent) => {
    event.stopPropagation();
    const zoomFactor = event.ctrlKey ? 1.05 : 1.15;
    setScale((previous) =>
      clampScale(event.deltaY < 0 ? previous * zoomFactor : previous / zoomFactor)
    );
  }, []);

  const handleMouseDown = (event: React.MouseEvent) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    setIsDragging(true);
    dragStartRef.current = {
      x: event.clientX - position.x,
      y: event.clientY - position.y,
    };
  };

  const handleMouseMove = (event: React.MouseEvent) => {
    if (!isDragging) {
      return;
    }
    event.preventDefault();
    setPosition({
      x: event.clientX - dragStartRef.current.x,
      y: event.clientY - dragStartRef.current.y,
    });
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleReset = () => {
    setScale(1);
    setPosition({ x: 0, y: 0 });
    setRotation(0);
  };

  const handleDoubleClick = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (scale > 1.2) {
      handleReset();
    } else {
      setScale(2);
    }
  };

  const proxiedUrl = `/api/avatar?url=${encodeURIComponent(imageUrl)}`;
  async function openOriginal() {
    const pending = { url: imageUrl, busy: true };
    setOriginal(pending);
    try {
      await openOriginalMessageImage(imageUrl);
      setOriginal(current => current === pending ? null : current);
    } catch (error) {
      setOriginal(current => current === pending ? {
        url: imageUrl, busy: false, error: error instanceof Error ? error.message : "打开原图失败",
      } : current);
    }
  }
  const feedback = (original?.url === imageUrl && original.error) || previousError || actions.feedback;

  return (
    <DialogContent
      showCloseButton={false}
      onWheel={handleWheel}
      // A lightbox is the whole viewport, so the popup's centred card geometry is replaced
      // wholesale. The scrim lives on the popup itself because it covers the backdrop entirely.
      className="fixed inset-0 z-50 size-full max-w-none translate-x-0 translate-y-0 items-center justify-center gap-0 overflow-hidden rounded-none border-0 bg-foreground/80 p-0 shadow-none backdrop-blur-md select-none sm:max-w-none"
    >
      <DialogTitle className="sr-only">图片预览</DialogTitle>
      <DialogDescription className="sr-only">
        左右方向键切换图片，滚轮或 +/- 缩放，拖拽平移，双击切换缩放，Esc 关闭。
      </DialogDescription>

      <div className="absolute top-4 right-4 z-50 flex items-center gap-2">
        <ViewerAction
          label="在预览中打开原图"
          onClick={openOriginal}
          disabled={openingOriginal}
        >
          {openingOriginal ? <Spinner /> : <ExternalLink className="size-4" />}
        </ViewerAction>
        <ViewerAction label="关闭 (ESC)" onClick={onClose}>
          <X className="size-5" />
        </ViewerAction>
      </div>

      <div className="absolute inset-0 flex items-center justify-center overflow-hidden"
        onPointerDownCapture={event => { pressedMask.current = event.target === event.currentTarget; }}
        onClick={event => { if (pressedMask.current && event.target === event.currentTarget) onClose(); }}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
      >
        <div
          style={{
            transform: `translate3d(${String(position.x)}px, ${String(position.y)}px, 0px) scale(${String(scale)}) rotate(${String(rotation)}deg)`,
            transition: isDragging ? "none" : "transform 150ms cubic-bezier(0.2, 0, 0, 1)",
          }}
          className="pointer-events-none flex max-h-full max-w-full items-center justify-center will-change-transform"
        >
          <ImageActionMenu actions={actions} trigger={
            // eslint-disable-next-line @next/next/no-img-element -- authenticated message image
            <img
            src={proxiedUrl}
            alt="图片预览"
            draggable={false}
            onMouseDown={handleMouseDown}
            onDoubleClick={handleDoubleClick}
            className="pointer-events-auto max-h-[85vh] max-w-[85vw] cursor-grab rounded-lg object-contain shadow-2xl active:cursor-grabbing"
            />
          } />
        </div>
      </div>

      {(previous || loadingPrevious) && <div className="absolute top-1/2 left-4 -translate-y-1/2 rounded-full bg-foreground/80">
        <ViewerAction label={loadingPrevious ? "正在查找更早的图片" : "上一张"} disabled={loadingPrevious} onClick={() => previous?.()}>
          {loadingPrevious ? <Spinner /> : <ChevronLeft />}
        </ViewerAction>
      </div>}
      {next && <div className="absolute top-1/2 right-4 -translate-y-1/2 rounded-full bg-foreground/80">
        <ViewerAction label="下一张" onClick={next}><ChevronRight /></ViewerAction>
      </div>}
      <div className="absolute bottom-6 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border/20 bg-foreground/90 px-4 py-2 text-background shadow-2xl backdrop-blur-md">
        {total > 1 && <span aria-live="polite" className="whitespace-nowrap font-mono text-xs">{index + 1} / {total}</span>}
        <span className="min-w-12 px-2 py-0.5 text-center font-mono text-sm font-semibold text-background/80">
          {Math.round(scale * 100)}%
        </span>

        <Separator orientation="vertical" className="mx-1 h-4 bg-border/30" />

        <ViewerAction
          label="放大 (+)"
          onClick={() => {
            setScale((previous) => clampScale(previous * 1.25));
          }}
        >
          <ZoomIn className="size-4" />
        </ViewerAction>
        <ViewerAction
          label="缩小 (-)"
          onClick={() => {
            setScale((previous) => clampScale(previous * 0.8));
          }}
        >
          <ZoomOut className="size-4" />
        </ViewerAction>
        <ViewerAction label="重置缩放与位置 (0)" onClick={handleReset}>
          <RotateCcw className="size-4" />
        </ViewerAction>
        <ViewerAction
          label="顺时针旋转 90°"
          onClick={() => {
            setRotation((previous) => (previous + 90) % 360);
          }}
        >
          <RotateCw className="size-4" />
        </ViewerAction>

        <Separator orientation="vertical" className="mx-1 h-4 bg-border/30" />

        <ViewerAction label="保存图片" onClick={actions.save}><Download className="size-4" /></ViewerAction>
      </div>
      {feedback && <p role="status" className="pointer-events-none absolute bottom-20 left-1/2 -translate-x-1/2 rounded-lg bg-foreground/90 px-3 py-1.5 text-sm text-background">{feedback}</p>}
    </DialogContent>
  );
}

export function ImageViewerModal({ images, selectedId, onSelect, onClose, onLoadPrevious, loadingPrevious, previousError }: ImageViewerModalProps) {
  const index = images.findIndex(image => image.id === selectedId);
  if (index < 0) return null;

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      <ImageViewerContent imageUrl={images[index].url} onClose={onClose}
        index={index} total={images.length}
        previous={index > 0 ? () => onSelect(images[index - 1].id) : onLoadPrevious}
        loadingPrevious={loadingPrevious} previousError={previousError}
        next={index + 1 < images.length ? () => onSelect(images[index + 1].id) : undefined} />
    </Dialog>
  );
}

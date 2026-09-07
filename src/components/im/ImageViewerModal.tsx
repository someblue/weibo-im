"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Move, RotateCcw, RotateCw, X, ZoomIn, ZoomOut } from "lucide-react";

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
  isOpen: boolean;
  imageUrl: string | null;
  onClose: () => void;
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
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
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

function ImageViewerContent({ imageUrl, onClose }: { imageUrl: string; onClose: () => void }) {
  const [scale, setScale] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [rotation, setRotation] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });

  // Zoom, pan and reset shortcuts. Escape is deliberately absent: the dialog owns dismissal.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "+" || event.key === "=") {
        setScale((previous) => clampScale(previous * 1.25));
      } else if (event.key === "-") {
        setScale((previous) => clampScale(previous * 0.8));
      } else if (event.key === "0") {
        setScale(1);
        setPosition({ x: 0, y: 0 });
      } else if (event.key === "ArrowLeft") {
        setPosition((previous) => ({ ...previous, x: previous.x + PAN_STEP }));
      } else if (event.key === "ArrowRight") {
        setPosition((previous) => ({ ...previous, x: previous.x - PAN_STEP }));
      } else if (event.key === "ArrowUp") {
        setPosition((previous) => ({ ...previous, y: previous.y + PAN_STEP }));
      } else if (event.key === "ArrowDown") {
        setPosition((previous) => ({ ...previous, y: previous.y - PAN_STEP }));
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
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
        滚轮或 +/- 缩放，拖拽或方向键平移，双击切换缩放，0 键复位，ESC 关闭。
      </DialogDescription>

      <div className="absolute top-4 right-4 z-50 flex items-center gap-2">
        <ViewerAction
          label="在新标签页中打开原图"
          onClick={() => {
            window.open(proxiedUrl, "_blank");
          }}
        >
          <ExternalLink className="size-4" />
        </ViewerAction>
        <ViewerAction label="关闭 (ESC)" onClick={onClose}>
          <X className="size-5" />
        </ViewerAction>
      </div>

      <div
        className="flex size-full cursor-grab items-center justify-center overflow-hidden active:cursor-grabbing"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onDoubleClick={handleDoubleClick}
      >
        <div
          style={{
            transform: `translate3d(${String(position.x)}px, ${String(position.y)}px, 0px) scale(${String(scale)}) rotate(${String(rotation)}deg)`,
            transition: isDragging ? "none" : "transform 150ms cubic-bezier(0.2, 0, 0, 1)",
          }}
          className="flex max-h-full max-w-full items-center justify-center will-change-transform"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={proxiedUrl}
            alt="图片预览"
            draggable={false}
            className="pointer-events-none max-h-[85vh] max-w-[85vw] rounded-lg object-contain shadow-2xl"
          />
        </div>
      </div>

      <div className="absolute bottom-6 z-50 flex items-center gap-1.5 rounded-full border border-border/20 bg-foreground/90 px-4 py-2 text-background shadow-2xl backdrop-blur-md">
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

        <span className="flex items-center gap-1 px-1 text-xs text-background/70">
          <Move className="size-3" />
          <span>滚轮缩放 · 拖拽平移</span>
        </span>
      </div>
    </DialogContent>
  );
}

export function ImageViewerModal({ isOpen, imageUrl, onClose }: ImageViewerModalProps) {
  if (!isOpen || !imageUrl) {
    return null;
  }

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
    >
      {/* Remounted per image so zoom, pan and rotation never carry over from the previous one. */}
      <ImageViewerContent key={imageUrl} imageUrl={imageUrl} onClose={onClose} />
    </Dialog>
  );
}

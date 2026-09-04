"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  X,
  ZoomIn,
  ZoomOut,
  RotateCw,
  RotateCcw,
  ExternalLink,
  Move
} from "lucide-react";

interface ImageViewerModalProps {
  isOpen: boolean;
  imageUrl: string | null;
  onClose: () => void;
}

function ImageViewerContent({
  imageUrl,
  onClose,
}: {
  imageUrl: string;
  onClose: () => void;
}) {
  const [scale, setScale] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [rotation, setRotation] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement>(null);

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "+" || e.key === "=") {
        setScale((s) => Math.min(s * 1.25, 8));
      } else if (e.key === "-") {
        setScale((s) => Math.max(s * 0.8, 0.25));
      } else if (e.key === "0") {
        setScale(1);
        setPosition({ x: 0, y: 0 });
      } else if (e.key === "ArrowLeft") {
        setPosition((p) => ({ ...p, x: p.x + 40 }));
      } else if (e.key === "ArrowRight") {
        setPosition((p) => ({ ...p, x: p.x - 40 }));
      } else if (e.key === "ArrowUp") {
        setPosition((p) => ({ ...p, y: p.y + 40 }));
      } else if (e.key === "ArrowDown") {
        setPosition((p) => ({ ...p, y: p.y - 40 }));
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  // Mouse wheel / trackpad pinch zoom handler
  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const zoomFactor = e.ctrlKey ? 1.05 : 1.15;
    if (e.deltaY < 0) {
      setScale((prev) => Math.min(prev * zoomFactor, 8));
    } else {
      setScale((prev) => Math.max(prev / zoomFactor, 0.25));
    }
  }, []);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setIsDragging(true);
    dragStartRef.current = {
      x: e.clientX - position.x,
      y: e.clientY - position.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging) return;
    e.preventDefault();
    setPosition({
      x: e.clientX - dragStartRef.current.x,
      y: e.clientY - dragStartRef.current.y,
    });
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (scale > 1.2) {
      setScale(1);
      setPosition({ x: 0, y: 0 });
    } else {
      setScale(2);
    }
  };

  const handleReset = () => {
    setScale(1);
    setPosition({ x: 0, y: 0 });
    setRotation(0);
  };

  const handleRotate = () => {
    setRotation((r) => (r + 90) % 360);
  };

  const proxiedUrl = `/api/avatar?url=${encodeURIComponent(imageUrl)}`;

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md select-none animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === containerRef.current) {
          onClose();
        }
      }}
    >
      {/* Top Bar with Title & Close */}
      <div className="absolute top-4 right-4 z-50 flex items-center gap-2">
        <button
          onClick={() => window.open(proxiedUrl, "_blank")}
          className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white/80 hover:text-white transition-colors cursor-pointer"
          title="在新标签页中打开原图"
        >
          <ExternalLink className="h-4 w-4" />
        </button>
        <button
          onClick={onClose}
          className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white/80 hover:text-white transition-colors cursor-pointer"
          title="关闭 (ESC)"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Main Image Viewport with Drag & Zoom */}
      <div
        className="w-full h-full flex items-center justify-center overflow-hidden cursor-grab active:cursor-grabbing"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onDoubleClick={handleDoubleClick}
      >
        <div
          style={{
            transform: `translate3d(${position.x}px, ${position.y}px, 0px) scale(${scale}) rotate(${rotation}deg)`,
            transition: isDragging ? "none" : "transform 150ms cubic-bezier(0.2, 0, 0, 1)",
          }}
          className="will-change-transform max-w-full max-h-full flex items-center justify-center"
        >
          <img
            src={proxiedUrl}
            alt="图片预览"
            draggable={false}
            className="max-h-[85vh] max-w-[85vw] object-contain rounded-lg shadow-2xl pointer-events-none"
          />
        </div>
      </div>

      {/* Bottom Floating Control Bar */}
      <div className="absolute bottom-6 z-50 flex items-center gap-1.5 px-4 py-2 rounded-full bg-stone-900/90 border border-stone-700/80 text-white shadow-2xl backdrop-blur-md">
        <span className="text-xs font-mono px-2 py-0.5 text-stone-300 min-w-12 text-center font-semibold">
          {Math.round(scale * 100)}%
        </span>

        <div className="w-px h-4 bg-stone-700 mx-1" />

        <button
          onClick={() => setScale((s) => Math.min(s * 1.25, 8))}
          className="p-1.5 rounded-full hover:bg-white/15 text-stone-200 hover:text-white transition-colors cursor-pointer"
          title="放大 (+)"
        >
          <ZoomIn className="h-4 w-4" />
        </button>

        <button
          onClick={() => setScale((s) => Math.max(s * 0.8, 0.25))}
          className="p-1.5 rounded-full hover:bg-white/15 text-stone-200 hover:text-white transition-colors cursor-pointer"
          title="缩小 (-)"
        >
          <ZoomOut className="h-4 w-4" />
        </button>

        <button
          onClick={handleReset}
          className="p-1.5 rounded-full hover:bg-white/15 text-stone-200 hover:text-white transition-colors cursor-pointer"
          title="重置缩放与位置 (0)"
        >
          <RotateCcw className="h-4 w-4" />
        </button>

        <button
          onClick={handleRotate}
          className="p-1.5 rounded-full hover:bg-white/15 text-stone-200 hover:text-white transition-colors cursor-pointer"
          title="顺时针旋转 90°"
        >
          <RotateCw className="h-4 w-4" />
        </button>

        <div className="w-px h-4 bg-stone-700 mx-1" />

        <span className="text-[11px] text-stone-400 flex items-center gap-1 px-1">
          <Move className="h-3 w-3 text-stone-400" />
          <span>滚轮缩放 · 拖拽平移</span>
        </span>
      </div>
    </div>
  );
}

export function ImageViewerModal({
  isOpen,
  imageUrl,
  onClose,
}: ImageViewerModalProps) {
  if (!isOpen || !imageUrl) return null;
  return <ImageViewerContent key={imageUrl} imageUrl={imageUrl} onClose={onClose} />;
}

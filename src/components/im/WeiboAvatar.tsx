"use client";

import React, { useState, useRef } from "react";
import { Users } from "lucide-react";

interface WeiboAvatarProps {
  src?: string;
  name?: string;
  size?: "xs" | "sm" | "default" | "lg";
  isGroup?: boolean;
  verified?: boolean;
  verifiedType?: number;
  className?: string;
}

const PALETTES = [
  { bg: "bg-orange-100", text: "text-orange-800", border: "border-orange-200" },
  { bg: "bg-amber-100", text: "text-amber-800", border: "border-amber-200" },
  { bg: "bg-emerald-100", text: "text-emerald-800", border: "border-emerald-200" },
  { bg: "bg-teal-100", text: "text-teal-800", border: "border-teal-200" },
  { bg: "bg-sky-100", text: "text-sky-800", border: "border-sky-200" },
  { bg: "bg-blue-100", text: "text-blue-800", border: "border-blue-200" },
  { bg: "bg-indigo-100", text: "text-indigo-800", border: "border-indigo-200" },
  { bg: "bg-rose-100", text: "text-rose-800", border: "border-rose-200" },
];

function getInitials(name?: string, isGroup?: boolean): { text: string; isIcon: boolean } {
  if (!name) {
    return { text: "微", isIcon: false };
  }
  if (isGroup) {
    return { text: name.slice(0, 1), isIcon: false };
  }
  const clean = name.trim();
  if (/^[A-Za-z]/.test(clean)) {
    const letters = clean.replace(/[^A-Za-z]/g, "");
    return { text: letters.slice(0, 2).toUpperCase(), isIcon: false };
  }
  return { text: clean.slice(0, 1), isIcon: false };
}

function getPalette(name?: string) {
  if (!name) {
    return PALETTES[0];
  }
  let hashValue = 0;
  for (let charIndex = 0; charIndex < name.length; charIndex++) {
    hashValue = name.charCodeAt(charIndex) + ((hashValue << 5) - hashValue);
  }
  const paletteIndex = Math.abs(hashValue) % PALETTES.length;
  return PALETTES[paletteIndex];
}

function getProxyUrl(rawUrl?: string): string | undefined {
  if (!rawUrl) {
    return undefined;
  }
  if (rawUrl.startsWith("/") || rawUrl.startsWith("data:")) {
    return rawUrl;
  }
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
    return "/api/avatar?url=" + encodeURIComponent(rawUrl);
  }
  return rawUrl;
}

const SIZE_CLASSES = {
  xs: "h-6 w-6 text-[10px]",
  sm: "h-8 w-8 text-xs",
  default: "h-9 w-9 text-xs",
  lg: "h-10 w-10 text-sm font-semibold",
};

export function WeiboAvatar({
  src,
  name,
  size = "default",
  isGroup = false,
  verified = false,
  verifiedType,
  className = "",
}: WeiboAvatarProps) {
  const [prevSrc, setPrevSrc] = useState(src);
  const [imgFailed, setImgFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  if (prevSrc !== src) {
    setPrevSrc(src);
    setImgFailed(false);
  }

  const proxySrc = getProxyUrl(src);
  const palette = getPalette(name);
  const initials = getInitials(name, isGroup);
  const sizeCls = SIZE_CLASSES[size] || SIZE_CLASSES.default;
  const showFallback = !proxySrc || imgFailed;

  return (
    <div className={"relative inline-flex flex-shrink-0 select-none " + className}>
      <div
        className={
          sizeCls +
          " rounded-full flex items-center justify-center overflow-hidden border " +
          (showFallback
            ? palette.bg + " " + palette.border + " " + palette.text
            : "border-[#E2DBD0] bg-stone-100") +
          " shadow-2xs"
        }
      >
        {showFallback ? (
          isGroup ? (
            <div className="flex items-center justify-center w-full h-full bg-gradient-to-br from-orange-400 to-amber-500 text-white">
              <Users className="h-4 w-4" />
            </div>
          ) : (
            <span className="font-semibold tracking-tight">{initials.text}</span>
          )
        ) : (
          <img
            ref={imgRef}
            src={proxySrc}
            alt={name || "用户头像"}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover"
          />
        )}
      </div>

      {verified && (
        <span
          className={
            "absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full flex items-center justify-center text-[8px] font-bold text-white border-2 border-white shadow-xs " +
            (verifiedType === 0 ? "bg-amber-500" : "bg-blue-500")
          }
          title={verifiedType === 0 ? "个人认证" : "官方/企业机构认证"}
        >
          V
        </span>
      )}
    </div>
  );
}

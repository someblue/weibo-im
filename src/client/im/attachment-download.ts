"use client";

import type { DownloadProgress } from "@/domain/im/file-download";
import { createContext } from "react";

export const DownloadScope = createContext("");

type SavedFile = { filename: string; byteLength: number; selected?: boolean };
type DownloadUpdate =
  | { state: "downloading"; progress?: DownloadProgress }
  | { state: "idle" }
  | { state: "saved"; file: SavedFile }
  | { state: "failed"; error: string };
type Listener = (update: DownloadUpdate) => void;

// Only in-flight work outlives its views. A later mount must check the file on disk again.
const pending = new Map<string, DownloadUpdate>();
const listeners = new Map<string, Set<Listener>>();

export function observeDownload(key: string, listener: Listener) {
  const observers = listeners.get(key) ?? new Set<Listener>();
  listeners.set(key, observers);
  observers.add(listener);
  const current = pending.get(key);
  if (current) listener(current);
  return () => {
    observers.delete(listener);
    if (!observers.size) listeners.delete(key);
  };
}

export async function startDownload(key: string, save: () => Promise<SavedFile | null>, progressUrl?: string) {
  if (pending.has(key)) return;
  function update(progress?: DownloadProgress) {
    const status = { state: "downloading", progress } as const;
    pending.set(key, status);
    listeners.get(key)?.forEach(notify => notify(status));
  }
  update();
  const controller = new AbortController();
  const { signal } = controller;
  let timer: number | undefined;
  async function poll(url: string) {
    try {
      const response = await fetch(url, { signal });
      const { progress } = await response.json();
      if (progress && !signal.aborted) update(progress);
    } catch { /* The save request alone determines success. */ }
    if (!signal.aborted) timer = window.setTimeout(() => poll(url), 400);
  }
  if (progressUrl) timer = window.setTimeout(() => poll(progressUrl), 400);
  let result: DownloadUpdate;
  try {
    const file = await save();
    result = file ? { state: "saved", file } : { state: "idle" };
  } catch (cause) {
    result = { state: "failed", error: cause instanceof Error ? cause.message : "文件下载失败，请稍后重试" };
  }
  controller.abort();
  window.clearTimeout(timer);
  pending.delete(key);
  listeners.get(key)?.forEach(notify => notify(result));
}

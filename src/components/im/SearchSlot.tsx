"use client";
import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const SearchSlot = createContext<{
  target: HTMLElement | null;
  setOpen: (open: boolean) => void;
  paused: boolean;
  switcher: ReactNode;
} | null>(null);

export function SearchPortal({ children }: { children: ReactNode }) {
  const slot = useContext(SearchSlot);
  const setOpen = slot?.setOpen;
  useLayoutEffect(() => {
    setOpen?.(true);
    return () => setOpen?.(false);
  }, [setOpen]);
  return slot?.target ? createPortal(children, slot.target) : null;
}

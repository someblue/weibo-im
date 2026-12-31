"use client";
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const SearchSlot = createContext<{
  target: HTMLElement | null;
  paused: boolean;
  switcher: ReactNode;
} | null>(null);

export function SearchPortal({ children }: { children: ReactNode }) {
  const slot = useContext(SearchSlot);
  return slot?.target ? createPortal(children, slot.target) : null;
}

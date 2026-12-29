"use client";

import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { ReactNode } from "react";

/** Keep the workspace mounted underneath the same focus and read barrier as nested dialogs. */
export function FullscreenPage({
  open,
  close,
  title,
  navigation,
  horizontal,
  children,
}: {
  open: boolean;
  close: () => void;
  title: string;
  navigation: ReactNode;
  horizontal?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        data-fullscreen=""
        className={`h-dvh max-w-none gap-0 rounded-none border-0 bg-background p-0 select-none sm:max-w-none ${horizontal ? "flex-col" : "flex-row"}`}
      >
        <aside
          className={
            horizontal
              ? "flex shrink-0 items-center gap-2 p-3"
              : "flex w-[clamp(9rem,20vw,14rem)] shrink-0 flex-col gap-4 border-r bg-secondary p-3"
          }
        >
          <DialogClose render={<Button variant="outline" size="sm" className="self-start" />}>
            <ArrowLeft />
            返回
          </DialogClose>
          <DialogTitle className="shrink-0 px-2 text-xl">{title}</DialogTitle>
          <nav
            aria-label={title}
            className={
              horizontal
                ? "min-w-0 flex-1 truncate text-sm text-muted-foreground"
                : "min-h-0 space-y-1 overflow-y-auto"
            }
          >
            {navigation}
          </nav>
        </aside>
        {children}
      </DialogContent>
    </Dialog>
  );
}

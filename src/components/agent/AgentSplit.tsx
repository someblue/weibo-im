"use client";

import React, { useCallback, useState } from "react";
import type { Layout } from "react-resizable-panels";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";

const MAIN_PANE_ID = "main";
const AGENT_PANE_ID = "agent";
const STORAGE_KEY = "weibo-im:agent-split";
const DEFAULT_LAYOUT: Layout = { [MAIN_PANE_ID]: 72, [AGENT_PANE_ID]: 28 };

function readStoredLayout(): Layout {
  if (typeof window === "undefined") {
    return DEFAULT_LAYOUT;
  }
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null");
    const main = parsed?.[MAIN_PANE_ID];
    const agent = parsed?.[AGENT_PANE_ID];
    if (typeof main === "number" && typeof agent === "number") {
      return { [MAIN_PANE_ID]: main, [AGENT_PANE_ID]: agent };
    }
  } catch {
    // A corrupt or unavailable entry only costs the remembered width.
  }
  return DEFAULT_LAYOUT;
}

interface AgentSplitProps {
  main: React.ReactNode;
  panel: React.ReactNode;
}

/**
 * The draggable divider between the conversation and the agent panel.
 *
 * The stored width is read when this mounts rather than restored afterwards: the group reports
 * its starting layout as soon as it mounts, so an imperative restore races that report and the
 * default overwrites what the user had dragged to. This component only ever mounts on the client,
 * because the panel starts closed, so reading storage during render cannot desynchronise
 * hydration.
 */
export function AgentSplit({ main, panel }: AgentSplitProps) {
  const [initialLayout] = useState<Layout>(readStoredLayout);

  const persist = useCallback((layout: Layout) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // Storage being full or disabled must not break resizing itself.
    }
  }, []);

  return (
    <ResizablePanelGroup
      orientation="horizontal"
      defaultLayout={initialLayout}
      onLayoutChanged={persist}
      className="flex-1"
    >
      <ResizablePanel id={MAIN_PANE_ID} minSize="40" className="flex min-w-0 flex-col">
        {main}
      </ResizablePanel>
      {/* The library mirrors a separator's `id` into `data-testid`, so naming it here is what
          makes the divider addressable instead of carrying a generated id. */}
      <ResizableHandle withHandle id="agent-panel-resizer" />
      <ResizablePanel
        id={AGENT_PANE_ID}
        minSize="20"
        maxSize="60"
        className="flex min-w-0 flex-col border-l border-[#E5DFD5]"
      >
        {panel}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

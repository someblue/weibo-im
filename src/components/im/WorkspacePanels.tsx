"use client";

import type { WeiboContact } from "@/types/im";

import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { usePanelRef, type PanelImperativeHandle } from "react-resizable-panels";
import { AgentPanel } from "@/components/agent/AgentPanel";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import type { ConversationKey } from "@/types/api";

const CONTACT_WIDTH = { key: "weibo-im.contacts.width-px", min: 264, max: 480, initial: 352 };
const AGENT_WIDTH = { key: "weibo-im.agent-panel.width-percent", min: 20, max: 60, initial: 41 };
const AGENT_MIN_WIDTH = 260;
const MESSAGE_MIN_WIDTH = 300;
const AGENT_OPEN_KEY = "weibo-im.agent-panel.open";
const PANEL_STYLE = { overflow: "hidden" } as const;

function readSetting(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function saveSetting(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The layout remains usable when browser storage is unavailable.
  }
}

function storedWidth({ key, min, max, initial }: typeof CONTACT_WIDTH): number {
  const stored = readSetting(key);
  const width = stored?.trim() ? Number(stored) : NaN;
  return Number.isFinite(width) ? Math.min(max, Math.max(min, width)) : initial;
}

type WorkspaceHandleProps = ComponentProps<typeof ResizableHandle> & {
  panel: RefObject<PanelImperativeHandle | null>;
  side: "contacts" | "agent";
};

function WorkspaceHandle({ panel, side, ...props }: WorkspaceHandleProps) {
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  return (
    <ResizableHandle
      {...props}
      onPointerDown={event => {
        if (!panel.current || !event.isPrimary || event.button !== 0) return;
        drag.current = { pointerId: event.pointerId, x: event.clientX, width: panel.current.getSize().inPixels };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onLostPointerCapture={event => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null;
      }}
      onPointerUp={event => {
        const start = drag.current;
        if (!panel.current || !start || start.pointerId !== event.pointerId) return;
        drag.current = null;
        // The library sizes on pointermove. WebKit can deliver a release at a new position
        // without an intervening move, so commit the final position using the same constraints.
        const delta = event.clientX - start.x;
        const target = start.width + (side === "contacts" ? delta : -delta);
        if (Math.abs(panel.current.getSize().inPixels - target) < 1) return;
        panel.current.resize(target);
        const percent = panel.current.getSize().asPercentage;
        if (side === "agent") {
          saveSetting(AGENT_WIDTH.key, percent.toFixed(2));
        } else {
          const separator = event.currentTarget;
          const available = separator.parentElement!.clientWidth - separator.offsetWidth;
          saveSetting(CONTACT_WIDTH.key, String(Math.round(available * percent / 100)));
        }
      }}
    />
  );
}

type WorkspacePanelsProps = {
  accountId: string;
  scale: number;
  contacts: WeiboContact[];
  conversations: ReactNode;
  children: ReactNode;
  conversationKey: ConversationKey | null;
  conversationName: string | null;
  onOpenMessage: (key: ConversationKey, messageId: string) => void;
};

export default function WorkspacePanels({ accountId, scale, contacts, conversations, children, conversationKey, conversationName, onOpenMessage }: WorkspacePanelsProps) {
  const [contactWidth] = useState(() => storedWidth(CONTACT_WIDTH));
  const [agentWidth, setAgentWidth] = useState(() => storedWidth(AGENT_WIDTH));
  const [agentOpen, setAgentOpen] = useState(() => readSetting(AGENT_OPEN_KEY) === "true");
  const group = useRef<HTMLDivElement>(null);
  const divider = useRef<HTMLDivElement>(null);
  const contactsPanel = usePanelRef();
  const agentPanel = usePanelRef();

  const [width, setWidth] = useState(() => window.innerWidth);
  const factor = Math.max(1, scale / 100);
  const messageMin = Math.round(MESSAGE_MIN_WIDTH * factor);
  const agentMin = Math.round(AGENT_MIN_WIDTH * factor);
  const contactsMin = Math.round(CONTACT_WIDTH.min * factor);
  const workspaceMin = agentOpen ? messageMin + agentMin + 4 : messageMin + Math.round(40 * factor);
  const compact = agentOpen && width < contactsMin + workspaceMin + 2;
  const maxContacts = compact ? 0 : Math.max(0, Math.min(CONTACT_WIDTH.max, width - workspaceMin - 1));

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(group.current!);
    return () => observer.disconnect();
  }, []);

  // A temporary clamp is not a drag. Restore the preferred widths when space returns.
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      contactsPanel.current?.resize(Math.min(maxContacts, storedWidth(CONTACT_WIDTH)));
      agentPanel.current?.resize(storedWidth(AGENT_WIDTH) + "%");
    });
    return () => cancelAnimationFrame(frame);
  }, [maxContacts, scale, agentOpen, contactsPanel, agentPanel]);

  function toggleAgent() {
    if (!agentOpen) setAgentWidth(storedWidth(AGENT_WIDTH));
    saveSetting(AGENT_OPEN_KEY, String(!agentOpen));
    setAgentOpen(!agentOpen);
  }

  const agent = (
    <AgentPanel
      accountId={accountId}
      contacts={contacts}
      open={agentOpen}
      onToggle={toggleAgent}
      conversationKey={conversationKey}
      conversationName={conversationName}
      onOpenMessage={onOpenMessage}
    />
  );

  return (
    <ResizablePanelGroup
      orientation="horizontal"
      elementRef={group}
      onLayoutChanged={(layout, { isUserInteraction }) => {
        if (compact || !isUserInteraction || !group.current || !divider.current) return;
        const panelSpace = group.current.clientWidth - divider.current.offsetWidth;
        saveSetting(CONTACT_WIDTH.key, String(Math.round(panelSpace * layout.contacts / 100)));
      }}
    >
      <ResizablePanel
        id="contacts"
        panelRef={contactsPanel}
        defaultSize={Math.min(maxContacts, contactWidth)}
        minSize={Math.min(contactsMin, maxContacts)}
        maxSize={maxContacts}
        groupResizeBehavior="preserve-pixel-size"
        style={PANEL_STYLE}
      >
        <div inert={compact} className="h-full">{conversations}</div>
      </ResizablePanel>
      <WorkspaceHandle
        panel={contactsPanel}
        disabled={compact}
        side="contacts"
        id="contacts-resize-handle"
        elementRef={divider}
        aria-label="调整会话列表宽度"
        className="z-10 after:w-3 hover:bg-primary/40 focus-visible:bg-primary"
      />
      <ResizablePanel id="workspace" minSize={Math.min(workspaceMin, width - 1)} className="flex min-w-0" style={PANEL_STYLE}>
        <ResizablePanelGroup
          orientation="horizontal"
          className="min-w-0 flex-1"
          onLayoutChanged={(layout, { isUserInteraction }) => {
            const width = layout["agent-side-panel"];
            if (isUserInteraction && typeof width === "number") saveSetting(AGENT_WIDTH.key, width.toFixed(2));
          }}
        >
          <ResizablePanel id="im-main-panel" minSize={messageMin} className="flex min-h-0 min-w-0 flex-col" style={PANEL_STYLE}>
            {children}
          </ResizablePanel>
          {agentOpen && (
            <>
              <WorkspaceHandle
                panel={agentPanel}
                side="agent"
                withHandle
                id="agent-panel-resize-handle"
                aria-label="调整 Agent 面板宽度"
                className="z-10 w-1 after:w-3 hover:bg-primary/40 focus-visible:bg-primary"
              />
              <ResizablePanel
                id="agent-side-panel"
                panelRef={agentPanel}
                defaultSize={`${agentWidth}%`}
                minSize={agentMin}
                maxSize={`${AGENT_WIDTH.max}%`}
                className="flex min-w-0"
                style={PANEL_STYLE}
              >
                {agent}
              </ResizablePanel>
            </>
          )}
        </ResizablePanelGroup>
        {!agentOpen && agent}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

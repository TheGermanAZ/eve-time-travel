"use client";

import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer";
import type { UseEveAgentReturn } from "eve/react";
import dynamic from "next/dynamic";
import type { ReactNode } from "react";

// The chat, approvals and generative briefing pull in Streamdown and json-render: load them on first open.
const AgentPane = dynamic(() => import("./agent-pane").then((mod) => mod.AgentPane), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center">
      <span className="tt-busy">
        <i aria-hidden />
        Opening the session…
      </span>
    </div>
  ),
});

export function preloadAgentPane() {
  void import("./agent-pane");
}

/** The live eve session in a sheet beside the timeline: scenarios, chat, approvals, the briefing. */
export function SessionSheet({
  open,
  onOpenChange,
  agent,
  onNewSession,
  onInspectTurn,
  briefing,
  mounted,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly agent: UseEveAgentReturn;
  readonly onNewSession: () => void;
  readonly onInspectTurn?: () => void;
  readonly briefing: ReactNode;
  /** Once opened, the pane stays mounted so a draft and the scroll position survive closing it. */
  readonly mounted: boolean;
}) {
  return (
    <Drawer side="right" open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DrawerBackdrop className="tt-sheet-backdrop" />
      <DrawerContent className="tt-session" keepMounted={mounted} initialFocus="#composer">
        <DrawerTitle className="tt-sr">Live session</DrawerTitle>
        {mounted ? (
          <AgentPane
            agent={agent}
            onNewSession={onNewSession}
            onInspectTurn={onInspectTurn}
            briefing={briefing}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}

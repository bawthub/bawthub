"use client";

import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { PopupShell } from "@/lib/ui";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { X, Check, Loader2, Zap, Minus } from "lucide-react";
import { ChildToolCallsContext } from "../toolMeta";
import { AgentSubagentBody } from "../ClaudeToolCallCard";
import type { ToolActivityCall } from "../activity/agentActivity";
import type { AgentDockEntry } from "./useAgentDock";
import { useChatScrollLock } from "../viewport/useChatScrollLock";
import { NATURAL_CONTENT_STYLE } from "../viewport/contentFloor";
import ScrollToBottomButton from "../viewport/ScrollToBottomButton";
import { ToolFullViewContext } from "../toolFullView";

interface SubagentModalProps {
  entries: AgentDockEntry[];
  /** id of the tab to open initially. */
  initialId?: string;
  onClose: () => void;
}

/** Tabbed fullscreen inspector for docked sub-agents (TASK-390). One tab per
 *  agent; each tab renders AgentSubagentBody — the exact single-agent view —
 *  inside a scoped ChildToolCallsContext so its nested tool cards resolve. */
export default function SubagentModal({ entries, initialId, onClose }: SubagentModalProps) {
  const [activeId, setActiveId] = useState<string>(
    () => initialId ?? entries[0]?.id ?? "",
  );

  // If the active tab disappears (rare), fall back to the first entry.
  const active = entries.find((e) => e.id === activeId) ?? entries[0];
  useBackClosesViewer(!!active);
  const scrollRef = useRef<HTMLDivElement>(null);
  // TASK-2367: the main chat's scroll owner — follow-tail, locked reading
  // that holds the reader's anchor while cards expand, and jump-to-tail.
  const scroll = useChatScrollLock({ scrollContainerRef: scrollRef, liveTurn: !!active?.active });
  const { unlockAndFollow } = scroll;

  // Open each tab at the newest activity.
  useLayoutEffect(() => {
    unlockAndFollow();
  }, [active?.id, unlockAndFollow]);

  // Scope children to just the active agent so AgentSubagentBody resolves its
  // nested tool cards from context exactly as the inline renderer does.
  const childCtx = useMemo(() => {
    const m = new Map<string, ToolActivityCall[]>();
    if (active?.call.toolUseId) m.set(active.call.toolUseId, active.children);
    return m;
  }, [active]);

  if (!active) return null;

  return (
    <PopupShell onClose={onClose} label="Agent activity"
      overlayClassName="bg-black/60 backdrop-blur-md"
      panelClassName="sm:max-w-none sm:rounded-none sm:border-0" presentation="fullscreen"
      dataAttribute="subagent-activity"
    >
      {/* Header + tab bar */}
      <div className="flex flex-col border-b border-white/15 bg-slate-900/95 shrink-0 shadow-2xl">
        <div className="flex items-center gap-3 px-4 py-2.5">
          <span className="inline-flex items-center gap-1.5 rounded bg-violet-500/20 px-2 py-1 text-caption font-semibold text-violet-200">
            <Zap className="h-3 w-3" />
            {entries.length === 1 ? "Agent" : `${entries.length} Agents`}
          </span>
          <div className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            className="flex items-center justify-center rounded-lg p-1.5 text-white/40 transition-colors hover:bg-white/[0.08] hover:text-white/70"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {entries.length > 1 && (
          <div className="flex gap-1 overflow-x-auto px-3 pb-2">
            {entries.map((e) => {
              const isActive = e.id === active.id;
              return (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => setActiveId(e.id)}
                  className={`flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-caption font-medium transition-colors ${
                    isActive
                      ? "bg-violet-500/20 text-violet-100"
                      : "text-white/45 hover:bg-white/[0.06] hover:text-white/70"
                  }`}
                  title={e.title}
                >
                  <StatusDot active={e.active} failed={e.failed} interrupted={e.call.status === "interrupted"} />
                  <span className="max-w-[180px] truncate">{e.title}</span>
                  {e.toolCount > 0 && (
                    <span className="tabular-nums text-white/30">{e.toolCount}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <style>{`.subagent-modal pre { max-height: none !important; }`}</style>

      <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={scroll.handleScroll}
        onWheelCapture={scroll.noteUserScrollIntent}
        onTouchMoveCapture={scroll.noteUserScrollIntent}
        className="min-h-0 flex-1 overflow-auto overscroll-contain bg-slate-900/95 subagent-modal"
        style={{ overflowAnchor: "none" }}
      >
        <div>
        <div data-chat-natural-content="true" style={NATURAL_CONTENT_STYLE} className="mx-auto max-w-6xl p-3 sm:p-5">
          <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="text-body font-medium text-white/80">{active.title}</span>
            <span className="text-caption tabular-nums text-white/45">
              {active.toolCount} tools · {active.tokens == null ? "usage not reported" : `${active.tokensPartial ? "at least " : ""}${active.tokens.toLocaleString()} tokens used`}
            </span>
            {active.failureReason && (
              <span className="text-caption text-rose-300/90">Timed out: {active.failureReason}</span>
            )}
          </div>
          <ChildToolCallsContext.Provider value={childCtx}>
            {/* A portal keeps the card's context; the viewer has its own limits. */}
            <ToolFullViewContext.Provider value={false}>
              <AgentSubagentBody call={active.call} expanded resultFirst />
            </ToolFullViewContext.Provider>
          </ChildToolCallsContext.Provider>
        </div>
        </div>
      </div>
      <ScrollToBottomButton show={scroll.showScrollButton} isLocked={scroll.isLocked} onClick={unlockAndFollow} bottomOffset={8} />
      </div>
    </PopupShell>
  );
}

function StatusDot({ active, failed, interrupted }: { active: boolean; failed: boolean; interrupted: boolean }) {
  if (interrupted) return <Minus className="h-3 w-3 text-white/60" aria-label="Interrupted; outcome unknown" />;
  if (active) return <Loader2 className="h-3 w-3 animate-spin text-cyan-400/70" />;
  if (failed)
    return (
      <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-rose-500/20">
        <X className="h-2 w-2 text-rose-400" />
      </span>
    );
  return (
    <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-emerald-500/20">
      <Check className="h-2 w-2 text-emerald-400" />
    </span>
  );
}

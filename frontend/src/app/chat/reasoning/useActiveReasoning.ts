"use client";

import React from "react";
import type { ToolActivityCall } from "../activity/agentActivity";
import type { ReasoningSegment } from "../interleave";
import { useChatStream } from "../stream/ChatStreamContext";
import {
  isActiveReasoningFresh,
  REASONING_IDLE_MS,
  selectActiveReasoning,
  selectLatestReasoning,
} from "./activeReasoning";
import { useLiveReasoningFeed } from "./liveReasoningFeed";

export interface ActiveReasoningView {
  userMessageId: string;
  live: boolean;
  terminalError?: boolean;
  turnId?: string;
  reasoning: string;
  reasoningUpdatedAt: number;
  reasoningBreakOffsets: number[];
  reasoningSegments?: ReasoningSegment[];
  pendingActivity?: ToolActivityCall[];
}

/** Current pane's freshest live reasoning across both the initiating HTTP stream
 * and the app-wide unified SSE stream used by refreshed/secondary dev clients. */
export function useActiveReasoning(
  botId: string,
  sessionId: string | null,
  holdVisible = false,
): ActiveReasoningView | null {
  const { streams } = useChatStream();
  const feed = useLiveReasoningFeed();
  const local = holdVisible
    ? selectLatestReasoning(streams, botId, sessionId)
    : selectActiveReasoning(streams, botId, sessionId);
  // Unified reasoning events do not currently carry session_id. Use them only
  // for continuous chat; selected historical threads stay strictly scoped.
  const remote = sessionId === null
    ? Object.values(feed)
        .filter((entry) => entry.botId === botId && entry.reasoning.trim().length > 0)
        .sort((a, b) => b.updatedAt - a.updatedAt || b.userMessageId.localeCompare(a.userMessageId))[0]
    : undefined;

  const localUpdatedAt = local?.reasoningUpdatedAt ?? Number.NEGATIVE_INFINITY;
  const remoteUpdatedAt = remote?.updatedAt ?? Number.NEGATIVE_INFINITY;
  const selected: ActiveReasoningView | null =
    remote && remoteUpdatedAt > localUpdatedAt
      ? {
          userMessageId: remote.userMessageId,
          live: true,
          turnId: remote.turnId,
          reasoning: remote.reasoning,
          reasoningUpdatedAt: remote.updatedAt,
          reasoningBreakOffsets: remote.reasoningBreakOffsets,
        }
      : local?.reasoningUpdatedAt != null
        ? {
            userMessageId: local.userMessageId,
            live: local.status === "streaming",
            terminalError: local.status === "error",
            reasoning: local.reasoning,
            reasoningUpdatedAt: local.reasoningUpdatedAt,
            reasoningBreakOffsets: local.reasoningBreakOffsets,
            reasoningSegments: local.reasoningSegments,
            pendingActivity: local.pendingActivity[local.userMessageId],
          }
        : null;
  const updatedAt = selected?.reasoningUpdatedAt ?? null;
  const [clock, setClock] = React.useState(() => Date.now());

  React.useEffect(() => {
    if (updatedAt == null || holdVisible) return;
    const remaining = REASONING_IDLE_MS - (Date.now() - updatedAt);
    const timer = window.setTimeout(
      () => setClock(Date.now()),
      Math.max(0, remaining),
    );
    return () => window.clearTimeout(timer);
  }, [holdVisible, updatedAt]);

  if (!selected || (!holdVisible && !isActiveReasoningFresh(updatedAt, clock))) return null;
  return selected;
}

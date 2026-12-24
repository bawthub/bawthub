"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useChatStream } from "./stream/ChatStreamContext";
import { useChatStore } from "./useChatStore";
import { formatTurnElapsed } from "./composerStatusFormat";
import { useSideChats } from "./sideChat/sideChatStore";
import type { ChatLane } from "./sideChat/lanes";

const NO_RESUMED_STARTS: Record<string, number> = {};

function ElapsedTimer({ startedAt }: { startedAt: number }): React.ReactElement {
  const [elapsed, setElapsed] = useState(() => Date.now() - startedAt);
  useEffect(() => {
    const tick = () => setElapsed(Date.now() - startedAt);
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const formatted = formatTurnElapsed(elapsed);
  return (
    <span className="whitespace-nowrap tabular-nums" title={`Turn active for ${formatted}`} aria-label={`Turn active for ${formatted}`} role="timer">
      {formatTurnElapsed(elapsed, true)}
    </span>
  );
}

/** The whole turn's elapsed time, as plain text inside the composer's Stop
 * button (TASK-3130; restored by TASK-3227 after it briefly moved into the
 * status chip). Counts from the earliest live stream or resumed turn start. */
export default function ActiveTurnTimer({ selectedBot, lane }: { selectedBot: string; lane?: ChatLane }): React.ReactElement | null {
  const sideMessages = useSideChats((s) => s.sideMessages);
  const { streams } = useChatStream();
  const resumedStarts = useChatStore(
    (state) => state.bots[selectedBot]?.partialStartedAtByUserMsgId ?? NO_RESUMED_STARTS,
  );
  const startedAt = useMemo(() => {
    // TASK-3888: with a side chat open, each chat's Stop times its own reply.
    const mine = (messageId: string) => !lane || !!sideMessages[messageId] === (lane === "side");
    const candidates = Object.values(streams)
      .filter((stream) => stream.botId === selectedBot && stream.status === "streaming" && mine(stream.userMessageId))
      .map((stream) => stream.startedAt);
    candidates.push(...Object.entries(resumedStarts).filter(([id]) => mine(id)).map(([, at]) => at));
    return candidates.length > 0 ? Math.min(...candidates) : null;
  }, [resumedStarts, selectedBot, streams, lane, sideMessages]);
  return startedAt == null ? null : <ElapsedTimer key={startedAt} startedAt={startedAt} />;
}

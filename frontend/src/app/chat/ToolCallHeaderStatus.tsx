"use client";

import React, { useEffect, useState } from "react";
import { isWritingArgs, type ToolActivityCall } from "./activity/agentActivity";
import { isToolQueued, toolRunStartIso } from "./activity/toolTiming";
import { formatMessageTimestamp } from "./chatTimestamps";

/** Start time stays on the right so the tool badge remains near the left edge. */
export function ToolCallTimestamp({ call }: { call: ToolActivityCall }) {
  const timestamp = formatMessageTimestamp(call.createdAt, { includeSeconds: true });
  return timestamp ? (
    <time dateTime={call.createdAt} title={timestamp.full} className="hidden whitespace-nowrap text-caption tabular-nums text-white/38 sm:inline">
      {timestamp.short}
    </time>
  ) : null;
}

/** Only pending cards tick; completed history doesn't rerender every second. */
function RunningToolTimer({ createdAt }: { createdAt: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const start = Date.parse(createdAt);
  const seconds = now !== null && Number.isFinite(start)
    ? Math.max(0, Math.floor((now - start) / 1000)) : null;
  if (seconds === null) return null;
  const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <span role="timer" aria-label={`Tool running for ${elapsed}`} title="Elapsed time is not a progress estimate" className="shrink-0 whitespace-nowrap text-caption tabular-nums text-amber-200">
      {elapsed}
    </span>
  );
}

/** Live and final elapsed time lead the right-hand meta group (TASK-1979). */
export function ToolCallElapsed({ call }: { call: ToolActivityCall }) {
  // Nothing waits in line yet: the header already says the call is being written.
  if (isToolQueued(call) && isWritingArgs(call)) return null;
  if (isToolQueued(call)) return (
    <span title="Emitted; waiting for earlier tools in the batch to finish" className="shrink-0 whitespace-nowrap text-caption text-white/50">
      queued
    </span>
  );
  // TASK-1095: the clock starts at execution, never at emit — queue wait is not run time.
  if (call.status === "pending") return <RunningToolTimer key={toolRunStartIso(call)} createdAt={toolRunStartIso(call)} />;
  const ms = call.durationMs;
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  const duration = ms < 1000 ? `${Math.round(ms)} ms` : `${Math.round(ms / 1000)} s`;
  return (
    <span aria-label={`Tool duration: ${duration}`} className="shrink-0 whitespace-nowrap text-caption tabular-nums text-white/75">
      {duration}
    </span>
  );
}

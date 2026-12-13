"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Timer } from "lucide-react";
import { useChatStream } from "./stream/ChatStreamContext";
import { useChatStore } from "./useChatStore";
import { formatTurnElapsed } from "./composerStatusFormat";

interface ActiveTurnTimerProps {
  selectedBot: string;
  inline?: boolean;
  compact?: boolean;
  /** TASK-3130: plain text for the composer Stop button, after `prefix`. */
  bare?: boolean;
  prefix?: string;
  /** Hides the prefix by container width (TASK-3130). */
  prefixClassName?: string;
  fallback?: React.ReactNode;
}

const NO_RESUMED_STARTS: Record<string, number> = {};

function ElapsedTimer({
  startedAt,
  inline = false,
  compact = false,
  bare = false,
  prefix = "",
  prefixClassName,
}: {
  startedAt: number;
  inline?: boolean;
  compact?: boolean;
  bare?: boolean;
  prefix?: string;
  prefixClassName?: string;
}): React.ReactElement {
  const [elapsed, setElapsed] = useState(() => Date.now() - startedAt);

  useEffect(() => {
    const tick = () => setElapsed(Date.now() - startedAt);
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const formatted = formatTurnElapsed(elapsed);
  if (bare) {
    return (
      <span className="whitespace-nowrap tabular-nums" title={`Turn active for ${formatted}`} aria-label={`Turn active for ${formatted}`} role="timer">
        {prefixClassName && prefix ? <span className={prefixClassName}>{prefix}</span> : prefix}{formatTurnElapsed(elapsed, true)}
      </span>
    );
  }
  if (compact) {
    return (
      <span
        className="block min-w-9 whitespace-nowrap text-center font-mono text-caption font-medium leading-[14px] tabular-nums text-cyan-100"
        title={`Turn active for ${formatted}`}
        aria-label={`Turn active for ${formatted}`}
        role="timer"
      >
        {formatTurnElapsed(elapsed, true)}
      </span>
    );
  }
  if (inline) {
    return (
      <span
        className="inline-flex items-center gap-1 border-l border-cyan-400/20 pl-1.5 font-mono text-caption tabular-nums text-cyan-300/85"
        title={`Turn active for ${formatted}`}
        aria-label={`Turn active for ${formatted}`}
        role="timer"
      >
        <Timer className="h-3 w-3" aria-hidden="true" />
        <span>{formatted}</span>
      </span>
    );
  }

  return (
    <span
      className="inline-flex h-7 min-w-[4.75rem] items-center justify-center gap-1.5 rounded-full border border-cyan-300/20 bg-slate-950/55 px-2 text-cyan-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_4px_14px_rgba(6,182,212,0.10)] backdrop-blur-md"
      title={`Turn active for ${formatted}`}
      aria-label={`Turn active for ${formatted}`}
      role="timer"
    >
      <span className="relative flex h-3.5 w-3.5 items-center justify-center" aria-hidden="true">
        <span className="absolute inset-0 rounded-full bg-cyan-300/20" />
        <Timer className="relative h-3 w-3 text-cyan-200/90" strokeWidth={2.25} />
      </span>
      <span className="min-w-[2.7rem] text-center font-mono text-caption font-semibold leading-none tabular-nums tracking-tight">
        {formatted}
      </span>
    </span>
  );
}

export default function ActiveTurnTimer({
  selectedBot,
  inline = false,
  compact = false,
  bare = false,
  prefix,
  prefixClassName,
  fallback = null,
}: ActiveTurnTimerProps): React.ReactElement | null {
  const { streams } = useChatStream();
  const resumedStarts = useChatStore(
    (state) => state.bots[selectedBot]?.partialStartedAtByUserMsgId ?? NO_RESUMED_STARTS,
  );
  const startedAt = useMemo(() => {
    const candidates = Object.values(streams)
      .filter((stream) => stream.botId === selectedBot && stream.status === "streaming")
      .map((stream) => stream.startedAt);
    candidates.push(...Object.values(resumedStarts));
    return candidates.length > 0 ? Math.min(...candidates) : null;
  }, [resumedStarts, selectedBot, streams]);
  return startedAt == null ? (
    <>{fallback}</>
  ) : (
    <ElapsedTimer key={startedAt} startedAt={startedAt} inline={inline} compact={compact} bare={bare} prefix={prefix} prefixClassName={prefixClassName} />
  );
}

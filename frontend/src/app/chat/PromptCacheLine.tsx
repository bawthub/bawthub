"use client";

import React from "react";
import { formatCacheRemaining } from "./CacheAgeTimer";
import { useCacheCountdown } from "./useCacheCountdown";
import { usePromptCacheStatus, type PromptCacheStatus } from "./usage/promptCacheStatus";

const WORDS: Record<Exclude<PromptCacheStatus["kind"], "until">, string> = {
  "in-use": "in use. The countdown starts when the reply ends.",
  "not-started": "starts with the next reply.",
  unknown: "time left unknown for the last reply.",
};

/** One line on the bot's prompt cache for a usage pop-up; nothing for bots without one. */
export default function PromptCacheLine({ botId, className = "" }: {
  botId: string; className?: string;
}): React.ReactElement | null {
  const status = usePromptCacheStatus(botId);
  const remaining = useCacheCountdown(status?.kind === "until" ? status.untilMs : null);
  if (!status) return null;
  return (
    <div className={className} data-prompt-cache-line={status.kind}>
      {status.kind !== "until" ? <>Prompt cache: {WORDS[status.kind]}</>
        : remaining != null && remaining > 0
          ? <>Prompt cache: <span className="font-mono tabular-nums">{formatCacheRemaining(remaining)}</span> left</>
          : <span className="text-amber-300/90">Prompt cache expired</span>}
    </div>
  );
}

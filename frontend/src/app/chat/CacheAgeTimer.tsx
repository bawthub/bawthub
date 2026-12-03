"use client";

import React from "react";
import { Clock3 } from "lucide-react";
import { useCacheCountdown } from "./useCacheCountdown";

export function formatCacheRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** Prompt-cache countdown for the latest turn; amber clock without digits once expired. */
function CacheAgeTimer({
  untilMs,
  divider = true,
}: {
  /** End of the reuse window from the turn's recorded cache TTL. */
  untilMs: number;
  /** Left border separating it from neighbouring pill content. */
  divider?: boolean;
}): React.ReactElement | null {
  const remainingMs = useCacheCountdown(untilMs);
  if (remainingMs == null) return null;
  const expired = remainingMs <= 0;
  const label = formatCacheRemaining(remainingMs);

  return (
    <span
      data-cache-expired={expired}
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-caption tabular-nums ${
        divider ? "border-l pl-1.5" : ""
      } ${
        expired
          ? "border-amber-400/25 text-amber-300/90"
          : "border-cyan-400/20 text-cyan-300/75"
      }`}
      title={
        expired
          ? "Prompt cache expired — this turn's reuse window has passed"
          : `Prompt cache reuse window: ${label} remaining`
      }
      aria-label={expired ? "Prompt cache expired" : `Prompt cache expires in ${label}`}
    >
      <Clock3 className="h-3 w-3" aria-hidden="true" />
      {!expired && <span>{label}</span>}
    </span>
  );
}

export default React.memo(CacheAgeTimer);

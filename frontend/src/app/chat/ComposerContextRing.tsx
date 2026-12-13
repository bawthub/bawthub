"use client";

import React, { useRef, useState } from "react";
import AnchoredPopover from "../AnchoredPopover";
import type { Message } from "./useChatStore";
import { useComposerUsage } from "./usage/liveTurnUsage";
import { cacheReuseUntilMs } from "./usage/promptCache";
import { compactionLine, contextRingState, type ContextRingTone } from "./usage/contextRing";
import { formatCompactContext } from "./composerStatusFormat";
import { useCacheCountdown } from "./useCacheCountdown";
import { formatCacheRemaining } from "./CacheAgeTimer";

const STROKE: Record<ContextRingTone, string> = { cyan: "#67e8f9", amber: "#fbbf24", red: "#f87171" };
const TEXT: Record<ContextRingTone, string> = {
  cyan: "text-cyan-300/85", amber: "text-amber-300", red: "text-red-300",
};
const CIRCUMFERENCE = 2 * Math.PI * 8;

/** The timer that used to sit in the stats chip: the prompt-cache reuse window. */
function PromptCacheLine({ untilMs }: { untilMs: number }): React.ReactElement | null {
  const remaining = useCacheCountdown(untilMs);
  if (remaining == null) return null;
  return (
    <div className="text-white/60" data-prompt-cache-line>
      {remaining > 0
        ? <>Prompt cache: <span className="font-mono tabular-nums">{formatCacheRemaining(remaining)}</span> left</>
        : "Prompt cache expired"}
    </div>
  );
}

/**
 * TASK-3130: the composer's context ring, filled to the share of the bot's
 * context window in use, with the number beside it. Tapping opens the details.
 */
function ComposerContextRing({
  messages, selectedBot, showNumber, narrowNumber = true,
}: {
  messages: Message[];
  selectedBot: string;
  /** Phones drop the number while a reply runs to make room for Stop. */
  showNumber: boolean;
  /** False hides the number on a narrow (<40rem) composer only, so Stop fits. */
  narrowNumber?: boolean;
}): React.ReactElement | null {
  const selected = useComposerUsage(selectedBot, messages);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const usage = selected?.usage;
  if (!usage) return null;
  const ring = contextRingState(usage);
  if (ring.tokens <= 0) return null;
  const cacheUntil = ring.estimated ? null : cacheReuseUntilMs(usage.prompt_cache, selected?.completedAt);
  const number = `${ring.estimated ? "~" : ""}${formatCompactContext(ring.tokens)}`;
  const fill = ring.pct != null ? (ring.pct / 100) * CIRCUMFERENCE : 0;
  const summary = ring.limit != null && ring.pct != null
    ? `${number} of ${formatCompactContext(ring.limit)} used (${Math.round(ring.pct)}%)`
    : `${number} used`;
  const compactText = compactionLine(ring);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        onMouseDown={(event) => event.preventDefault()}
        aria-label={`Context: ${summary}. Show details`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={`Context: ${summary}`}
        data-context-ring={ring.tone}
        className={`touch-manipulation inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-lg px-1 text-caption tabular-nums transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300 ${TEXT[ring.tone]}`}
      >
        <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="8" fill="none" stroke="rgba(255,255,255,.12)" strokeWidth="2.5" />
          {fill > 0 && (
            <circle cx="10" cy="10" r="8" fill="none" stroke={STROKE[ring.tone]} strokeWidth="2.5" strokeLinecap="round"
              strokeDasharray={`${fill} ${CIRCUMFERENCE}`} transform="rotate(-90 10 10)" />
          )}
        </svg>
        {showNumber && <span className={narrowNumber ? undefined : "hidden @[40rem]/composer:inline"}>{number}</span>}
      </button>
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        direction="above"
        align="center"
        shieldOutsideClicks
        offset={8}
        className="floating-glass-surface z-[100] w-[230px] max-w-[calc(100vw-1rem)] rounded-xl border px-3 py-2.5 text-label leading-relaxed"
      >
        <div role="dialog" aria-label="Context size">
          <div className="font-semibold text-white">{summary}</div>
          {compactText != null && <div className="text-white/60" data-compaction-line>{compactText}</div>}
          {cacheUntil != null && <PromptCacheLine untilMs={cacheUntil} />}
        </div>
      </AnchoredPopover>
    </>
  );
}

export default React.memo(ComposerContextRing);

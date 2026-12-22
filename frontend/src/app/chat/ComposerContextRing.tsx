"use client";

import React, { useRef, useState } from "react";
import AnchoredPopover from "../AnchoredPopover";
import { UsagePopover } from "./ContextPill";
import type { Message } from "./useChatStore";
import { useComposerUsage } from "./usage/liveTurnUsage";
import { usePromptCacheStatus } from "./usage/promptCacheStatus";
import { compactionLine, contextRingState, type ContextRingTone } from "./usage/contextRing";
import { formatCompactContext } from "./composerStatusFormat";
import CacheAgeTimer from "./CacheAgeTimer";
import PromptCacheLine from "./PromptCacheLine";
import { useChatVoicePrefs } from "./voice/useChatVoicePrefs";

const STROKE: Record<ContextRingTone, string> = { cyan: "#67e8f9", amber: "#fbbf24", red: "#f87171" };
const TEXT: Record<ContextRingTone, string> = {
  cyan: "text-cyan-300/85", amber: "text-amber-300", red: "text-red-300",
};
const CIRCUMFERENCE = 2 * Math.PI * 8;

/**
 * TASK-3130: the composer's context ring, filled to the share of the bot's
 * context window in use, with the number beside it. Tapping opens the details.
 * TASK-3789: between replies the prompt cache's time left sits beside the
 * number while the row has room; the details always say where the cache stands.
 */
function ComposerContextRing({
  messages, selectedBot, narrowNumber = true,
}: {
  messages: Message[];
  selectedBot: string;
  /** False hides the number on a narrow (<40rem) composer only, so Stop and
   * the call controls fit. From 40rem the number always shows (TASK-3227). */
  narrowNumber?: boolean;
}): React.ReactElement | null {
  const selected = useComposerUsage(selectedBot, messages);
  const cache = usePromptCacheStatus(selectedBot);
  const { enabled: speakOn } = useChatVoicePrefs(selectedBot);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const usage = selected?.usage;
  if (!usage) return null;
  const ring = contextRingState(usage);
  if (ring.tokens <= 0) return null;
  const number = `${ring.estimated ? "~" : ""}${formatCompactContext(ring.tokens)}`;
  const fill = ring.pct != null ? (ring.pct / 100) * CIRCUMFERENCE : 0;
  const summary = ring.limit != null && ring.pct != null
    ? `${number} of ${formatCompactContext(ring.limit)} used (${Math.round(ring.pct)}%)`
    : `${number} used`;
  const compactText = compactionLine(ring);
  // The row width from which every fixed-width control still fits beside the timer:
  // Speak on adds a button; audio, a call or Stop needs the narrow row to itself.
  const timerFrom = !narrowNumber ? "@[48rem]/composer:inline-flex"
    : speakOn ? "@[24rem]/composer:inline-flex" : "@[22rem]/composer:inline-flex";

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
        <span className={narrowNumber ? undefined : "hidden @[40rem]/composer:inline"}>{number}</span>
        {cache?.kind === "until" && (
          <span data-cache-timer aria-hidden="true" className={`hidden ${timerFrom}`}><CacheAgeTimer untilMs={cache.untilMs} divider={false} /></span>
        )}
      </button>
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        direction="above"
        align="center"
        shieldOutsideClicks
        offset={8}
        className="z-[100]"
      >
        <div role="dialog" aria-label="Context size">
          {/* TASK-3607: the full breakdown the old stats pill showed, under the size summary. */}
          <UsagePopover
            usage={usage}
            selectedBot={selectedBot}
            model={selected?.model ?? null}
            className=""
            summary={(
              <div className="text-label leading-relaxed">
                <div className="font-semibold text-white">{summary}</div>
                {compactText != null && <div className="text-white/60" data-compaction-line>{compactText}</div>}
                <PromptCacheLine botId={selectedBot} className="text-white/60" />
              </div>
            )}
          />
        </div>
      </AnchoredPopover>
    </>
  );
}

export default React.memo(ComposerContextRing);

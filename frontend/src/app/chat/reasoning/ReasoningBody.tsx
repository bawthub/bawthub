import React from "react";
import { ReasoningText } from "@/lib/MarkdownRenderer";

/** Bound actual live parse/DOM work, not just the scroll container's height. */
export const LIVE_REASONING_MAX_CHARS = 8_000;

export function liveReasoningTail(reasoning: string): string {
  const start = Math.max(0, reasoning.length - LIVE_REASONING_MAX_CHARS);
  // Do not split a UTF-16 surrogate pair at the start of the visible tail.
  const lowSurrogate = reasoning.charCodeAt(start);
  return reasoning.slice(start > 0 && lowSurrogate >= 0xdc00 && lowSurrogate <= 0xdfff ? start + 1 : start);
}

/** Live reasoning split into its status lines (blank lines dropped). Only the
 *  last few get their own block; anything older stays one dim block, so the
 *  markup stays within the live budget. */
const LIVE_SEGMENT_LIMIT = 12;
/** Opacity of a line that is no longer the current thought (live or settled). */
const SETTLED_OPACITY = "opacity-55";
export function liveReasoningSegments(text: string): string[] {
  const segments = text.split(/\n+/).filter((s) => s.trim());
  if (!segments.length) return [text];
  if (segments.length <= LIVE_SEGMENT_LIMIT) return segments;
  const cut = segments.length - (LIVE_SEGMENT_LIMIT - 1);
  return [segments.slice(0, cut).join("\n"), ...segments.slice(cut)];
}

/** Display-only: the stream/store keep all reasoning. Reasoning is plain text
 * both live and completed, with no Markdown parsing on either path.
 * The single canonical tail also bounds the aggregate of all reasoning bursts. */
export const ReasoningBody = React.memo(function ReasoningBody({
  reasoning,
  reasoningBursts,
  streaming,
  className,
}: {
  reasoning: string;
  reasoningBursts?: string[];
  streaming: boolean;
  className: string;
}) {
  if (streaming) {
    // TASK-3129: each status line is its own segment with a hairline between;
    // only the newest stays bright, so the reader can see where it is.
    const segments = liveReasoningSegments(liveReasoningTail(reasoning));
    return (
      <div className={className}>
        {segments.map((segment, index) => {
          const current = index === segments.length - 1;
          return (
            <div
              key={index}
              data-reasoning-segment={current ? "current" : "prior"}
              className={current ? "" : `mb-1.5 border-b border-white/10 pb-1.5 ${SETTLED_OPACITY}`}
            >
              <ReasoningText content={segment} />
            </div>
          );
        })}
      </div>
    );
  }
  // TASK-3167: a finished thought settles at the same dim weight the older
  // lines had while streaming; nothing re-brightens once the turn is done.
  // TASK-3172: and it keeps the same per-line rows and hairlines it streamed
  // with, so finishing the turn doesn't redraw it as one merged block.
  const text = reasoningBursts && reasoningBursts.length > 1 ? reasoningBursts.join("\n") : reasoning;
  const lines = liveReasoningSegments(text);
  if (lines.length <= 1) return <ReasoningText content={reasoning} className={`${className} ${SETTLED_OPACITY}`} />;
  return (
    <div className={className} data-reasoning-settled="">
      {lines.map((line, index) => (
        <div
          key={index}
          data-reasoning-segment="prior"
          className={`${SETTLED_OPACITY}${index === lines.length - 1 ? "" : " mb-1.5 border-b border-white/10 pb-1.5"}`}
        >
          <ReasoningText content={line} />
        </div>
      ))}
    </div>
  );
});

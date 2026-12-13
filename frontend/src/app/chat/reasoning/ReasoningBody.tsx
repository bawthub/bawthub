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
              className={current ? "" : "mb-1.5 border-b border-white/10 pb-1.5 opacity-55"}
            >
              <ReasoningText content={segment} />
            </div>
          );
        })}
      </div>
    );
  }
  if (reasoningBursts && reasoningBursts.length > 1) {
    return (
      <div className="space-y-3">
        {reasoningBursts.map((burst, index) => {
          const current = index === reasoningBursts.length - 1;
          return (
            <ReasoningText
              key={`${index}:${current ? "current" : "prior"}`}
              content={burst}
              className={`${className} ${current ? "opacity-100" : "border-b border-white/10 pb-3 font-normal opacity-45"}`}
            />
          );
        })}
      </div>
    );
  }
  return <ReasoningText content={reasoning} className={className} />;
});

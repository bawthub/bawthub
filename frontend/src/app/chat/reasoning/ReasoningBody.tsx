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
    const tail = liveReasoningTail(reasoning);
    return (
      <div className={className}>
        {tail.length < reasoning.length && (
          <p className="mb-2 text-caption text-white/60">
            Showing the latest part while thinking. Full reasoning remains in the transcript after completion.
          </p>
        )}
        <ReasoningText content={tail} />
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

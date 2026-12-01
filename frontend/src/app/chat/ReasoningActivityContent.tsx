import React from "react";
import { ReasoningText } from "@/lib/MarkdownRenderer";
import { toolCallFailed } from "./activity/agentActivity";
import { REASONING_BODY_BASE_CLASS } from "./reasoning/reasoningBodyStyle";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import type { TurnActivity, TurnActivityPart } from "./reasoning/turnActivity";

function preview(value: unknown): string {
  if (value == null) return "";
  let text: string;
  try { text = typeof value === "string" ? value : JSON.stringify(value, null, 2); }
  catch { return "Result cannot be previewed"; }
  return text.length > 1600 ? `${text.slice(0, 1600)}…` : text;
}

function ActivityItem({ part, bodyClass }: { part: TurnActivityPart; bodyClass: string }) {
  if (part.kind === "reasoning") {
    return <ReasoningText content={part.text} className={bodyClass} />;
  }
  const { call } = part;
  const failed = toolCallFailed(call);
  const name = call.name.split("__").pop()?.replace(/_/g, " ") || "Tool";
  const outcome = call.status === "pending" ? "Running" :
    call.status === "interrupted" ? "Interrupted" : failed ? "Failed" : "Done";
  const args = preview(call.arguments);
  const result = call.status === "completed" ? preview(call.result) : "";
  return (
    <details className={`group/tool min-w-0 rounded-lg border border-white/10 bg-black/10 ${call.parentToolUseId ? "ml-3" : ""}`}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 text-body text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-200/70 [&::-webkit-details-marker]:hidden">
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${failed ? "bg-red-300" : call.status === "pending" ? "bg-sky-300" : "bg-white/50"}`} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <span className="shrink-0 text-caption text-white/70">{outcome}</span>
        <span className="text-white/50" aria-hidden="true">⌄</span>
      </summary>
      <div className="space-y-2 border-t border-white/10 px-3 py-2 text-caption text-white/80">
        {args && <div><div className="mb-1 text-white/60">Input</div><pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all font-mono">{args}</pre></div>}
        {result && <div><div className="mb-1 text-white/60">Result preview</div><pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all font-mono">{result}</pre></div>}
        {!args && !result && <span>Full tool card is in the chat transcript.</span>}
      </div>
    </details>
  );
}

/** Read-only mirror: approvals and questions remain interactive only in chat. */
export default function ReasoningActivityContent({ activity }: { activity: TurnActivity }) {
  const bubbleSize = useChatBubbleSizeClasses();
  const bodyClass = `${REASONING_BODY_BASE_CLASS} ${bubbleSize.reasoningBody}`;
  const hasReasoning = activity.parts.some((part) => part.kind === "reasoning");
  const hasTools = activity.calls.length > 0;
  return (
    <div className="space-y-3">
      {!activity.ordered && hasReasoning && hasTools && (
        <p className="text-caption text-white/60">Precise order between thoughts and tools is unavailable.</p>
      )}
      <div className="space-y-3 border-l border-white/15 pl-4">
        {activity.parts.map((part) => (
          <div key={part.key} className="relative min-w-0">
            <span className={`absolute -left-[1.19rem] top-3 h-1.5 w-1.5 rounded-full ${part.kind === "tool" ? "bg-sky-300/80" : "bg-white/45"}`} aria-hidden="true" />
            <ActivityItem part={part} bodyClass={bodyClass} />
          </div>
        ))}
      </div>
    </div>
  );
}

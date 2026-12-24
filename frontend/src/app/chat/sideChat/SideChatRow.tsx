import { GitBranch } from "lucide-react";
import type { SideMarker } from "./sideTimeline";

const time = (at: number) => new Date(at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** The timeline's "Side chat started" and "Side chat ended" rows (TASK-3888). */
export function SideChatRow({ marker }: { marker: SideMarker }) {
  const label = marker.kind === "end" ? "Side chat ended"
    : marker.mainReplyAt != null ? `Side chat started from Main’s last reply at ${time(marker.mainReplyAt)}` : "Side chat started";
  return (
    <div data-side-chat-row={marker.kind} role="separator" aria-label={label}
      className="mb-2 flex w-full min-w-0 items-center gap-3 text-caption text-slate-300">
      <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-violet-400/30" />
      <span className="inline-flex min-h-8 min-w-0 max-w-[80%] items-center gap-1.5 px-1 text-center">
        <GitBranch aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-violet-300" />
        <span className="min-w-0">{label}</span>
      </span>
      <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-violet-400/30" />
    </div>
  );
}

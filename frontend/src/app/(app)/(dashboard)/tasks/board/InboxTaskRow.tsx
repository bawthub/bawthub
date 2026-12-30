import { ChevronRight } from "lucide-react";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import type { AllTasksRow } from "../_components/useTasksGrid";

/** Compact row for the Waiting lane; the shared task popup holds full details and actions. */
export function InboxTaskRow({ task, onOpen }: { task: AllTasksRow; onOpen: (id: string) => void }) {
  const botIcon = useBotIcon();
  return (
    <button
      type="button"
      onClick={() => onOpen(task.id)}
      className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.035] px-3 py-2 text-left hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-caption font-medium tracking-wide text-white/60">{task.shortId}{task.agentBotId && <> · {botIcon(task.agentBotId)} {task.agentBotId}</>}</span>
        <span className="line-clamp-2 text-label font-semibold text-white/90 [overflow-wrap:anywhere]" title={task.title}>{task.title}</span>
        {task.waitingReason && <span className="flex min-w-0 items-center gap-1 text-caption text-sky-200">
          <span className="truncate" title={task.waitingReason}>{task.waitingReason}</span>
        </span>}
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-white/55" aria-hidden />
    </button>
  );
}

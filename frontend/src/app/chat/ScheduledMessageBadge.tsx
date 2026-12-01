import { Clock3 } from "lucide-react";
import { normalizeSchedulerOrigin } from "./history/schedulerOrigin";
import type { Message } from "./messageTypes";

export function ScheduledMessageBadge({ message }: { message: Message }) {
  const origin = message.role === "user" ? normalizeSchedulerOrigin(message.scheduler) : null;
  if (!origin) return null;
  const detail = `Scheduled for ${new Date(origin.scheduled_for).toLocaleString()} · Schedule ${origin.schedule_id} · Run ${origin.occurrence_id}`;
  return (
    <span className="mb-2 flex w-fit max-w-full items-center gap-1 text-caption text-white/80" title={detail} aria-label={detail}>
      <Clock3 className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>Scheduled</span>
    </span>
  );
}

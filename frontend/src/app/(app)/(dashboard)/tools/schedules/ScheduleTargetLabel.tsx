import { Phone, Route } from "lucide-react";
import { RoutingBotLabel } from "@/app/tools/routing/RoutingBotLabel";
import type { PromptSchedule } from "./api";

/** Which bot runs it, and whether it phones instead of sending a message. */
export default function ScheduleTargetLabel({ schedule }: { schedule: Pick<PromptSchedule, "target_mode" | "bot_id" | "ring"> }) {
  return <>
    {schedule.target_mode === "auto" ? <span className="inline-flex items-center gap-1.5 text-caption text-cyan-200"><Route size={13} />Automatic · oldest first</span>
      : schedule.bot_id ? <RoutingBotLabel botId={schedule.bot_id} /> : <span className="text-caption text-white/60">No recipient</span>}
    {schedule.ring && <span className="inline-flex items-center gap-1.5 text-caption text-cyan-200"><Phone size={13} aria-hidden="true" />Phone call</span>}
  </>;
}

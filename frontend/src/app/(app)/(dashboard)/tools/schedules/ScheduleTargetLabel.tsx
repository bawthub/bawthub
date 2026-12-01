import { Route } from "lucide-react";
import { RoutingBotLabel } from "@/app/tools/routing/RoutingBotLabel";
import type { PromptSchedule } from "./api";

export default function ScheduleTargetLabel({ schedule }: { schedule: Pick<PromptSchedule, "target_mode" | "bot_id"> }) {
  if (schedule.target_mode === "auto") return <span className="inline-flex items-center gap-1.5 text-caption text-cyan-200"><Route size={13} />Automatic · oldest first</span>;
  return schedule.bot_id ? <RoutingBotLabel botId={schedule.bot_id} /> : <span className="text-caption text-white/60">No recipient</span>;
}

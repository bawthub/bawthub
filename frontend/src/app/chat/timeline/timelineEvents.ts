import { emitAppEvent } from "@/lib/appEvents";
export function notifyTimelineWrite(botId?: string, userId?: string | null): void {
  if (typeof window === "undefined") return;
  emitAppEvent("app:timeline-write", { botId, userId: userId || undefined });
}

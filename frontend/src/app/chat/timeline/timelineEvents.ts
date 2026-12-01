export function notifyTimelineWrite(botId?: string, userId?: string | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("app:timeline-write", {
    detail: { botId, userId: userId || undefined },
  }));
}

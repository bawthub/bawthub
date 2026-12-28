import { useState } from "react";
import type { Notification, NotificationEvent } from "@/lib/notifications/useNotificationStore";

/**
 * TASK-4562: the one notice screen readers are told about: the newest to arrive
 * while live events are on screen. Once its banner goes (dismissed or expired)
 * there is none, and an older notice never takes its place: that would read it
 * out again. Events that never had a banner stay until the next one.
 */
export function useAnnouncedNotice({ notifications, history, botMessages, shown }: {
  notifications: Notification[]; history: NotificationEvent[]; botMessages: boolean; shown: boolean;
}): NotificationEvent | undefined {
  const [said, setSaid] = useState({ upTo: 0, sequence: 0, hadBanner: false });
  const hasBanner = (event: NotificationEvent) => notifications.some((n) => n.id === event.id);
  const allowed = (event: NotificationEvent) => botMessages || !event.relay;

  // Hidden bot messages count as passed, so showing them later doesn't read old ones out.
  const upTo = history.reduce((max, event) => Math.max(max, event.sequence), said.upTo);
  if (upTo > said.upTo) {
    const latest = history.findLast(allowed);
    const arrived = shown && latest && latest.sequence > said.upTo;
    setSaid(arrived ? { upTo, sequence: latest.sequence, hadBanner: hasBanner(latest) } : { ...said, upTo });
  }

  const event = history.find((e) => e.sequence === said.sequence);
  return event && allowed(event) && (!said.hadBanner || hasBanner(event)) ? event : undefined;
}

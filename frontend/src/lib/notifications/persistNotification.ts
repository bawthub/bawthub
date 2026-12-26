import { useAppStore } from "../useAppStore";
import { backgroundRequest } from "../backgroundRequest";
import type { Notification, NotifyOptions } from "./useNotificationStore";
import { emitAppEvent } from "@/lib/appEvents";

/** Optional second channel. The live notice has already been published before
 * this runs; a missing context or failed write must never remove or replace it.
 */
export async function persistNotification(
  notification: Notification,
  context: Pick<NotifyOptions, "entityId" | "botId">,
): Promise<void> {
  if (typeof window === "undefined") return;
  const app = useAppStore.getState();
  const entityId = (context.entityId ?? app.selectedUser).trim();
  const botId = (context.botId ?? app.selectedBot).trim();
  if (!entityId || !botId) return;

  try {
    const response = await fetch("/api/notifications", backgroundRequest({
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        entityId,
        botId,
        // Repeated/coalesced notices update their one bell entry.
        // TASK-3708: a dedupeKey owns one bell row across reloads, too.
        turnId: `toast-${notification.dedupeKey ?? notification.id}`,
        title: notification.title || notification.message,
        body: notification.message,
        severity: notification.tone === "error" ? "CRITICAL"
          : notification.tone === "warning" ? "WARNING" : "INFO",
        metadata: {
          type: "toast",
          source: notification.source ?? "notification",
          tone: notification.tone,
          ...(notification.dedupeKey ? { dedupeKey: notification.dedupeKey } : {}),
          count: notification.count,
          lastAt: notification.createdAt,
        },
      }),
    }));
    if (!response.ok) throw new Error(`Notification POST failed (${response.status})`);
    emitAppEvent("notifications:refresh");
  } catch (error) {
    // No recursive notify(): retain the original toast even if the bell is down.
    console.warn("[notifications] persistence failed; live notice remains available", error);
  }
}

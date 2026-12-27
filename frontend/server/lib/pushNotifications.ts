/**
 * Validation for phone-push bell entries (TASK-2002). Pure; no database.
 */
import type { NotificationSeverity } from "@/lib/notificationSeverity";

const ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const SEVERITY: Record<string, NotificationSeverity> = { normal: "INFO", high: "WARNING" };

export type PushNotification = {
  entityId: string;
  botId: string;
  turnId: string;
  title: string;
  body: string;
  severity: NotificationSeverity;
  kind: "push";
  metadata: { type: "push"; pushId: string; urgency: string; result: string; link: string | null };
};

/** An app-relative path a browser can't reinterpret as another origin. */
export function isAppPath(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2000 && value.startsWith("/")
    && !value.startsWith("//") && !/[\\\u0000-\u001f\u007f]/.test(value);
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  // Code points, like the Python caller's max_length; not UTF-16 units.
  return trimmed && [...trimmed].length <= max ? trimmed : null;
}

/** Validate one push receipt into a bell row, or explain why it is refused. */
export function parsePushNotification(raw: unknown): PushNotification | { error: string } {
  const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const pushId = text(body.pushId, 64);
  const botId = text(body.botId, 64);
  const userId = text(body.userId, 128);
  if (!pushId || !ID.test(pushId) || !botId || !ID.test(botId) || !userId) {
    return { error: "pushId, botId and userId are required identifiers" };
  }
  const title = text(body.title, 200);
  const message = text(body.message, 1000);
  if (!title || !message) return { error: "title and message are required" };
  const urgency = typeof body.urgency === "string" ? body.urgency : "";
  const severity = SEVERITY[urgency];
  if (!severity) return { error: "urgency must be normal or high" };
  const result = text(body.result, 64);
  // Two are recorded before their push: a reminder, pushed only if it stays unread
  // (TASK-4087), and a notice, which must be found even with no phone set up (TASK-4090).
  if (!result || !(["sent", "reminder", "notice"].includes(result) || result.startsWith("partial:"))) {
    return { error: "only delivered pushes (sent or partial), reminders and notices are recorded" };
  }
  let link: string | null = null;
  if (body.link !== undefined && body.link !== null) {
    link = text(body.link, 2000);
    // In-app navigation only: an app-relative path, never another origin.
    if (!isAppPath(link)) {
      return { error: "link must be an app-relative path" };
    }
  }
  return {
    entityId: userId, botId, turnId: `push-${pushId}`, title, body: message, severity, kind: "push",
    metadata: { type: "push", pushId, urgency, result, link },
  };
}

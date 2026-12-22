/**
 * Grafana alert bell entries (TASK-2066). Client-safe helpers for the bell.
 */
import { formatDuration } from "../(app)/(dashboard)/tools/_lib/dates";

type AlertMetadata = { type?: unknown; link?: unknown; status?: unknown; startsAt?: unknown; endsAt?: unknown } | null | undefined;

export function isAlertEntry(metadata: AlertMetadata): boolean {
  return metadata?.type === "alert";
}

/** The alert's Grafana link (http/https only), opened in a new tab; or null. */
export function alertEntryLink(metadata: AlertMetadata): string | null {
  if (!isAlertEntry(metadata) || typeof metadata?.link !== "string") return null;
  try {
    const url = new URL(metadata.link);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function alertResolved(metadata: AlertMetadata): boolean {
  return isAlertEntry(metadata) && metadata?.status === "resolved";
}

/** "Resolved after 5m", readable even when a narrow title is cut off; null while firing or without both times. */
export function alertLasted(metadata: AlertMetadata): string | null {
  if (!alertResolved(metadata) || typeof metadata?.startsAt !== "string" || typeof metadata.endsAt !== "string") return null;
  const seconds = (Date.parse(metadata.endsAt) - Date.parse(metadata.startsAt)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? `Resolved after ${formatDuration(seconds)}` : null;
}

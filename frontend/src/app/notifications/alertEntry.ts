/**
 * Grafana alert bell entries (TASK-2066). Client-safe helpers for the bell.
 */
type AlertMetadata = { type?: unknown; link?: unknown; status?: unknown } | null | undefined;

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

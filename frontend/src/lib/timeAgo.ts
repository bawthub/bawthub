/**
 * "just now" / "5m ago" / "3h ago" / "2d ago" from an ISO timestamp.
 * Shared by task rows, the task detail view and Playground; returns "" for an
 * unparseable date.
 */
export function timeAgo(iso: string, now = Date.now()): string {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

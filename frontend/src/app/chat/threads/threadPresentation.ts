import type { ThreadMeta } from "./useThreadStore";
import { modelSlug } from "../modelLabel";

export interface ThreadGroup {
  label: string;
  threads: ThreadMeta[];
}

function parseDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatExactDateTime(iso: string): string {
  const date = parseDate(iso);
  if (!date) return "Unknown time";
  return date.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatRelativeTime(iso: string, now = Date.now()): string {
  const date = parseDate(iso);
  if (!date) return "";
  const seconds = Math.max(0, Math.floor((now - date.getTime()) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 7 * 86400) return `${Math.floor(seconds / 86400)}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatThreadDuration(thread: ThreadMeta): string | null {
  const start = parseDate(thread.firstMessageAt ?? thread.startedAt);
  const end = parseDate(thread.lastActivityAt ?? thread.endedAt);
  if (!start || !end) return null;
  const minutes = Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000));
  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
}

export function formatModelName(model: string | null): string | null {
  if (!model) return null;
  return modelSlug(model).replace(/^claude-/, "") || model;
}

function cleanSummary(summary: string): string {
  return summary
    .replace(/^\[HISTORICAL SUMMARY\]\s*/i, "")
    .replace(/^Summary:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function threadPreview(thread: ThreadMeta): string | null {
  if (thread.summary) return cleanSummary(thread.summary);
  const latest = thread.lastUserMessage?.trim();
  if (latest && latest.toLowerCase() !== thread.title.toLowerCase()) return latest;
  const first = thread.firstUserMessage?.trim();
  if (first && first.toLowerCase() !== thread.title.toLowerCase()) return first;
  return null;
}

export function matchesThread(thread: ThreadMeta, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [
    thread.title,
    thread.firstMessageText,
    thread.summary,
    thread.firstUserMessage,
    thread.lastUserMessage,
    thread.model,
    formatExactDateTime(thread.lastActivityAt),
  ].some((value) => value?.toLowerCase().includes(normalized));
}

/** TASK-3002: a private conversation is listed only while it's open; once
 *  left it's gone for good, so it never shows in the lists again. */
export function listedThreads(threads: ThreadMeta[], openThreadId: string | null): ThreadMeta[] {
  return threads.some((thread) => thread.private && thread.id !== openThreadId)
    ? threads.filter((thread) => !thread.private || thread.id === openThreadId)
    : threads;
}

export function groupThreads(threads: ThreadMeta[], now = new Date()): ThreadGroup[] {
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86400_000;
  const startWeek = startToday - 7 * 86400_000;
  const buckets = new Map<string, ThreadMeta[]>();

  for (const thread of threads) {
    const activity = parseDate(thread.lastActivityAt)?.getTime() ?? 0;
    const label = thread.status === "active"
      ? "Current"
      : activity >= startToday
        ? "Today"
        : activity >= startYesterday
          ? "Yesterday"
          : activity >= startWeek
            ? "Previous 7 days"
            : "Older";
    const bucket = buckets.get(label) ?? [];
    bucket.push(thread);
    buckets.set(label, bucket);
  }

  return ["Current", "Today", "Yesterday", "Previous 7 days", "Older"]
    .map((label) => ({ label, threads: buckets.get(label) ?? [] }))
    .filter((group) => group.threads.length > 0);
}

/**
 * TASK-4360: the last days' topic reports of every bot, as llm-bawt's
 * GET /v1/topic-reports/reports/recent and its `topic_report_saved` events
 * show them, and the words the Reports page uses for what each one cost.
 */
import { readJson } from "./apiClient";
import { failureShownByCaller } from "./backgroundRequest";
import { formatTokens, formatUsd } from "./format";
import type { BadgeTone } from "./ui/Badge";
import { failedLine, NO_SOURCES_LINE, type ReportItem, type ReportStatus } from "./topicReports";

export interface ReportUsage {
  model: string | null;
  seconds: number;
  /** Everything sent to the model, cached input included. */
  tokens_in: number;
  tokens_out: number;
  cached_in: number;
  billing: "local" | "subscription" | "billed" | "unknown";
  /** What was charged; null when nothing was, or nobody recorded it. */
  cost_usd: number | null;
  /** Searches made with a paid key, by service. Their price isn't known here. */
  paid_searches: Record<string, number>;
}

export interface SavedReport {
  id: string;
  bot_id: string;
  bot_name: string;
  topic: string;
  label: string;
  status: Exclude<ReportStatus, "collecting" | "writing">;
  at: string;
  day: string;
  timezone: string;
  turn_id: string | null;
  message_id: string | null;
  opened: boolean;
  stories: ReportItem[];
  sources: { id: string; label: string; found: number; error: string | null }[];
  missing: string[];
  /** What the bot said in the chat, word for word. */
  reply: string | null;
  error: string | null;
  usage: ReportUsage | null;
}

export const reportsKey = (user: string) => ["topic-reports", "recent", user] as const;
export const reportHref = (id: string) => `/ops/reports?id=${encodeURIComponent(id)}`;

const newestFirst = (reports: SavedReport[]) =>
  [...reports].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id));

export async function fetchSavedReports(user: string, signal?: AbortSignal): Promise<SavedReport[]> {
  const response = await fetch(`/api/chat/proxy/v1/topic-reports/reports/recent?user_id=${encodeURIComponent(user)}`,
    failureShownByCaller({ cache: "no-store", signal }));
  return newestFirst((await readJson<{ reports: SavedReport[] }>(response)).reports);
}

/** One frame carries one report of one person. */
export function parseReportSaved(detail: unknown): { user_id: string; report: SavedReport } | null {
  const raw = detail as { _type?: unknown; user_id?: unknown; report?: SavedReport } | null;
  if (raw?._type !== "topic_report_saved" || typeof raw.user_id !== "string" || typeof raw.report?.id !== "string") return null;
  return { user_id: raw.user_id, report: raw.report };
}

/** The list with this report in it, in place of its earlier version. */
export const withReport = (reports: SavedReport[], report: SavedReport): SavedReport[] =>
  newestFirst([...reports.filter((other) => other.id !== report.id), report]);

/** What came of a report, where it isn't simply written. */
export function outcomeBadge(status: SavedReport["status"]): { label: string; tone: BadgeTone } | null {
  switch (status) {
    case "headlines": return { label: "Headlines only", tone: "warn" };
    case "nothing_new": return { label: "Nothing new", tone: "stale" };
    case "no_sources": return { label: "No sources answered", tone: "bad" };
    case "failed": return { label: "Failed", tone: "bad" };
    default: return null;
  }
}

/** What to say where there is no reply to show. */
export function noReplyLine(report: SavedReport): string {
  if (report.status === "failed") return `${failedLine(report.bot_name)}.`;
  if (report.status === "no_sources") return `${NO_SOURCES_LINE}.`;
  if (report.stories.length) return `${report.bot_name} didn’t write this one up. These are the headlines it found.`;
  return report.status === "nothing_new" ? "Nothing new was found." : "The text of this report wasn’t kept.";
}

/** The cost of one report. A subscription or a local model has no price per report, so none is made up. */
export function costLabel(usage: ReportUsage | null): string {
  if (usage?.billing === "local") return "Local model";
  if (usage?.billing === "subscription") return "Subscription";
  return usage?.cost_usd == null ? "Not recorded" : formatUsd(usage.cost_usd);
}

export interface WeekTotal { cost: string; tokens: string; note: string | null }

const counted = (count: number, text: string) => count ? [`${count} ${text}`] : [];

/** What the listed reports used together, and what the cost leaves out. */
export function weekTotal(reports: SavedReport[]): WeekTotal {
  const used = reports.flatMap(({ usage }) => usage ? [usage] : []);
  const priced = used.filter((usage) => usage.cost_usd != null);
  const sum = (pick: (usage: ReportUsage) => number) => used.reduce((total, usage) => total + pick(usage), 0);
  const how = (billing: ReportUsage["billing"]) => used.filter((usage) => usage.billing === billing).length;
  const subscription = how("subscription"), local = how("local");
  const left = [
    ...counted(subscription, "on a subscription"), ...counted(local, "on a local model"),
    ...counted(reports.length - priced.length - subscription - local, "with no cost recorded"),
  ];
  const searches = sum((usage) => Object.values(usage.paid_searches).reduce((total, count) => total + count, 0));
  const missing = [left.join(", "), searches ? `the price of ${searches} paid ${searches === 1 ? "search" : "searches"}` : ""].filter(Boolean);
  return {
    cost: priced.length ? formatUsd(priced.reduce((total, usage) => total + usage.cost_usd!, 0)) : "None recorded",
    tokens: `${formatTokens(sum((usage) => usage.tokens_in))} in, ${formatTokens(sum((usage) => usage.tokens_out))} out`,
    note: missing.length ? `Not in the cost: ${missing.join("; ")}.` : null,
  };
}

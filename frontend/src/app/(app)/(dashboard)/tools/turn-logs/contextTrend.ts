import type { ContextTrendCoverage, ContextTrendSnapshot, TurnLogDetailResponse } from "@/app/tools/api";
import { contextSegments, type ContextSegment } from "@/app/chat/usage/contextBreakdown";

// CSS flex-col-reverse places this first segment at the bottom of a column.
const STACK_ORDER = [
  "Skills", "MCP tools", "System prompt", "Memory files", "Messages",
  "System tools", "Agents", "Other",
];

export function trendSegments(row: ContextTrendSnapshot): ContextSegment[] {
  const segments = contextSegments(row.categories.map((item) => ({
    name: item.name, tokens: item.tokens, isDeferred: item.is_deferred,
  })));
  return segments.sort((a, b) => STACK_ORDER.indexOf(a.name) - STACK_ORDER.indexOf(b.name));
}

export function trendTotal(row: ContextTrendSnapshot): number {
  return trendSegments(row).reduce((sum, item) => sum + item.tokens, 0);
}

export function trendCategory(row: ContextTrendSnapshot, name: string): number {
  return trendSegments(row).find((item) => item.name === name)?.tokens ?? 0;
}

/** Shown even at 0 so rows line up; the rest appear only when a snapshot has them. */
const ALWAYS_SHOWN = new Set(["Skills", "MCP tools", "System prompt", "Memory files", "Messages", "System tools"]);

/** Categories for the values row and table, in stack order, so they add up to the bar (TASK-1595). */
export function valueCategories(rows: readonly ContextTrendSnapshot[]): string[] {
  const present = new Set(rows.flatMap((row) => trendSegments(row).map((item) => item.name)));
  const known = STACK_ORDER.filter((name) => ALWAYS_SHOWN.has(name) || present.has(name));
  const unknown = [...present].filter((name) => !STACK_ORDER.includes(name));
  return [...known, ...unknown];
}

const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

export interface TrendCoverageText {
  /** Short header range, e.g. "since Oct 27" or "last 90 days". */
  range: string;
  /** Plain sentences on what is and isn't charted. */
  lines: string[];
  /** Label for the marked gap left of the oldest bar; null when nothing older is missing. */
  gap: string | null;
}

/**
 * Say what the chart covers (TASK-1677): bars are only verified SDK starts
 * since the metric existed, never a full history of the window.
 */
export function trendCoverage(coverage: ContextTrendCoverage | undefined, days: number,
  formatDate: (iso: string) => string): TrendCoverageText {
  if (!coverage) {
    return {
      range: `in the last ${days} days`,
      lines: ["Coverage unknown: only turns marked as a session's first turn are charted, so this isn't a complete history."],
      gap: null,
    };
  }
  if (!coverage.tracking_since) {
    return { range: `in the last ${days} days`, lines: ["No session-start markers have been recorded yet."], gap: null };
  }
  const partial = new Date(coverage.tracking_since) > new Date(coverage.window_start);
  const since = formatDate(partial ? coverage.tracking_since : coverage.window_start);
  const lines: string[] = [];
  const atLeast = coverage.eligible_is_lower_bound ? "at least " : "";
  lines.push(coverage.shown < coverage.eligible || coverage.eligible_is_lower_bound
    ? `Showing the newest ${coverage.shown.toLocaleString()} of ${atLeast}${plural(coverage.eligible, "verified first turn")} since ${since}.`
    : `${plural(coverage.eligible, "verified first turn")} since ${since}.`);
  if (partial) {
    const untracked = coverage.untracked_turns ?? 0;
    lines.push(untracked > 0
      ? `Tracking began ${since}. ${plural(untracked, "earlier turn")} from this bot in the last ${days} days came before that and can't be charted.`
      : `Tracking began ${since}; nothing earlier can be charted.`);
  }
  const olderOmitted = coverage.shown < coverage.eligible || coverage.eligible_is_lower_bound;
  const gap = olderOmitted ? "Older starts not shown"
    : partial && (coverage.untracked_turns ?? 0) > 0 ? `Not tracked before ${since}` : null;
  return { range: partial ? `since ${since}` : `in the last ${days} days`, lines, gap };
}

/** Link a chart snapshot to the navigator's existing deep-link selection path. */
export function trendTurnSearch(params: URLSearchParams, row: Pick<ContextTrendSnapshot, "bot_id" | "turn_id">): string {
  const next = new URLSearchParams(params);
  next.delete("filter"); // the chart's first turn might not match the list filter
  next.set("bot", row.bot_id);
  next.set("turn_id", row.turn_id);
  return next.toString();
}

/** Switching the page bot invalidates a turn deep link and its list filter. */
export function botTurnSearch(params: URLSearchParams, botId: string): string {
  const next = new URLSearchParams(params);
  next.set("bot", botId);
  next.delete("turn_id");
  next.delete("filter");
  return next.toString();
}

/** Never pin or display a detail returned for a different (or unknown) bot. */
export function turnBelongsToBot(detail: TurnLogDetailResponse, botId: string): boolean {
  return detail.bot_id === botId;
}

/** Chart and navigator follow the one bot selected for the entire page. */
export function pickTrendBot<T extends { slug: string }>(bots: readonly T[], pageBot: string | null): T | undefined {
  return bots.find((bot) => bot.slug === pageBot);
}

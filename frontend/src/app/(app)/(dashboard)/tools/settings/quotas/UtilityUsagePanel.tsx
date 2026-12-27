"use client";

import { failureInWords } from "@/lib/requestError";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { formatUsd } from "@/app/chat/usage/providerQuota";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { BarValue, ColumnLabels, DetailDialog, formatTokens, Pairs, ReportRow, RowChevron, Sheet, SheetFooter, SheetNote } from "./usageParts";

/** One UTC day x caller row from GET /v1/usage/utility (TASK-1538). */
export interface UtilityUsageRow {
  day: string;
  caller: string;
  calls: number;
  input_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  estimated_calls: number;
  failed_calls: number;
  /** Dollars of the priced calls only. Absent on a server older than TASK-3841. */
  cost_usd?: number;
  unpriced_calls?: number;
}

export interface CallerTotals {
  caller: string;
  calls: number;
  input: number;
  cached: number;
  output: number;
  estimated: number;
  failed: number;
  cost: number;
  /** Calls whose price is unknown; never counted as $0. */
  unpriced: number;
}

/** Sum the per-day rows into per-caller totals, busiest caller first. */
export function totalsByCaller(rows: UtilityUsageRow[]): CallerTotals[] {
  const map = new Map<string, CallerTotals>();
  for (const r of rows) {
    const t = map.get(r.caller) ?? { caller: r.caller, calls: 0, input: 0, cached: 0, output: 0, estimated: 0, failed: 0, cost: 0, unpriced: 0 };
    t.calls += r.calls;
    t.input += r.input_tokens;
    t.cached += r.cache_read_tokens + r.cache_write_tokens;
    t.output += r.output_tokens;
    t.estimated += r.estimated_calls;
    t.failed += r.failed_calls;
    t.cost += r.cost_usd ?? 0;
    t.unpriced += r.unpriced_calls ?? r.calls;
    map.set(r.caller, t);
  }
  return [...map.values()].sort((a, b) => b.input + b.output - (a.input + a.output) || a.caller.localeCompare(b.caller));
}

/** Dollars for a job. "+" means some calls had no known price, so the real cost is higher. */
export function costText({ cost, unpriced }: Pick<CallerTotals, "cost" | "unpriced">): string {
  if (cost <= 0) return unpriced > 0 ? "Unpriced" : formatUsd(0);
  return `${cost < 0.001 ? "<$0.001" : formatUsd(cost)}${unpriced > 0 ? "+" : ""}`;
}

const CALLER_NAMES: Record<string, string> = {
  recall: "Recall",
  title: "Chat titles",
  "guidance-run": "Guidance",
  "stt-cleanup": "Speech cleanup",
  image_captions: "Image descriptions",
  history_summarization: "Chat summaries",
  history_summary_rebuild: "Summary rebuilds",
  session_seed_summary: "Session recaps",
  profile_maintenance: "Profile upkeep",
};

/** Plain name for a caller id; a caller added later still reads as words. */
export function callerName(caller: string): string {
  const words = caller.replace(/[-_]+/g, " ").trim();
  return CALLER_NAMES[caller] ?? (words ? words[0].toUpperCase() + words.slice(1) : caller);
}

export const helperRangeText = (days: number) => days === 1 ? "Today · UTC" : `${days} days · UTC`;

async function fetchUtilityUsage(days: number): Promise<UtilityUsageRow[]> {
  const res = await fetch(`/api/chat/proxy/v1/usage/utility?days=${days}`, { cache: "no-store" });
  if (!res.ok) throw failureInWords(res, new Error(`Helper usage request failed (${res.status})`));
  const json = (await res.json()) as { rows?: UtilityUsageRow[] };
  return json.rows ?? [];
}

const COLUMNS = "grid-cols-[6.75rem_minmax(0,1fr)_2.75rem_3.75rem_1rem] @[28rem]:grid-cols-[7.5rem_minmax(0,1fr)_3.5rem_3.5rem_4rem_1rem]";

/** Helper-model (utility) calls per caller: recall synthesis, titles, maintenance jobs. */
export function UtilityUsagePanel({ days, className }: { days: number; className?: string }) {
  const [rankBy, setRankBy] = useState<"input" | "calls">("input");
  const [opened, setOpened] = useState<string | null>(null);
  const [about, setAbout] = useState(false);
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useQuery({
    queryKey: ["utility-usage", days],
    queryFn: () => fetchUtilityUsage(days),
  });
  // No timer (TASK-1184): every recorded utility call publishes the
  // `utility_usage` topic, including calls outside turns (Studio prompt
  // expansion); app:resync repairs gaps.
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: ["utility-usage"] }); }, {
    stateTopics: ["utility_usage"],
  });
  const totals = totalsByCaller(data ?? []);
  const sum = totals.reduce((a, t) => ({ calls: a.calls + t.calls, input: a.input + t.input, output: a.output + t.output, estimated: a.estimated + t.estimated, cost: a.cost + t.cost, unpriced: a.unpriced + t.unpriced }),
    { calls: 0, input: 0, output: 0, estimated: 0, cost: 0, unpriced: 0 });
  const ranked = [...totals].sort((a, b) => b[rankBy] - a[rankBy] || a.caller.localeCompare(b.caller));
  const top = ranked[0];
  const share = top && sum[rankBy] > 0 ? Math.round((100 * top[rankBy]) / sum[rankBy]) : null;
  const detail = totals.find((t) => t.caller === opened);

  return (
    <Sheet title="Helper model" label="Helper model usage" about={() => setAbout(true)} aside={helperRangeText(days)} className={className}>
      {error && <SheetNote alert>{error instanceof Error ? error.message : "Could not load helper usage"}</SheetNote>}
      {isLoading && <SheetNote>Loading…</SheetNote>}
      {data && totals.length === 0 && <SheetNote>No helper calls in this range.</SheetNote>}

      {totals.length > 0 && (
        <>
          <p className="flex flex-wrap gap-x-5 px-3 pb-2.5 text-caption text-white/65 @[28rem]:px-4">
            {([[sum.calls.toLocaleString(), "calls"], [formatTokens(sum.input), "in"], [formatTokens(sum.output), "out"], [costText(sum), "cost"]] as const).map(([value, unit]) => (
              <span key={unit} className="whitespace-nowrap"><b className="text-title font-semibold tabular-nums text-white">{value}</b> {unit}</span>
            ))}
          </p>
          <ColumnLabels columns={COLUMNS}>
            <span>Caller</span>
            <span>{rankBy === "input" ? "Input tokens" : "Calls"}</span>
            <span className="text-right">{rankBy === "input" ? "Calls" : "In"}</span>
            <span className="hidden text-right @[28rem]:block">Out</span>
            <span className="text-right">Cost</span>
            <span />
          </ColumnLabels>
          {ranked.map((t) => (
            <ReportRow key={t.caller} columns={COLUMNS} onOpen={() => setOpened(t.caller)}
              label={`${callerName(t.caller)} · ${t.calls.toLocaleString()} calls · ${formatTokens(t.input)} in · ${formatTokens(t.output)} out · ${costText(t)}${t.failed ? ` · ${t.failed} failed` : ""}`}>
              <span className="line-clamp-2 leading-tight">{callerName(t.caller)}</span>
              <BarValue value={t[rankBy]} max={top[rankBy]} />
              <span className="text-right tabular-nums">{rankBy === "input" ? t.calls.toLocaleString() : formatTokens(t.input)}</span>
              <span className="hidden text-right tabular-nums @[28rem]:block">{formatTokens(t.output)}</span>
              <span className="truncate text-right tabular-nums">{costText(t)}</span>
              <RowChevron />
            </ReportRow>
          ))}
          <SheetFooter onClick={() => setRankBy(rankBy === "input" ? "calls" : "input")}
            aside={share == null ? undefined : `${callerName(top.caller)}: ${share}% of ${rankBy === "input" ? "input" : "calls"}`}>
            {rankBy === "input" ? "Compare calls" : "Compare input tokens"}
          </SheetFooter>
        </>
      )}

      {detail && (
        <DetailDialog title={`${callerName(detail.caller)} · ${helperRangeText(days)}`} onClose={() => setOpened(null)}>
          <Pairs rows={[
            ["Caller", detail.caller],
            ["Calls", detail.calls.toLocaleString()],
            ["Input tokens", formatTokens(detail.input)],
            ["Output tokens", formatTokens(detail.output)],
            ["Cache reads + writes", formatTokens(detail.cached)],
            ["Estimated calls", detail.estimated.toLocaleString()],
            ["Failed calls", detail.failed.toLocaleString()],
            ["Cost", costText(detail)],
            ["Calls without a price", detail.unpriced.toLocaleString()],
          ]} />
          <p>{detail.estimated > 0
            ? `Token counts are provider-reported, except ${detail.estimated} estimated call${detail.estimated === 1 ? "" : "s"} where the provider gave none.`
            : "Provider-reported token counts."}</p>
        </DetailDialog>
      )}
      {about && (
        <DetailDialog title="Helper model usage" onClose={() => setAbout(false)}>
          <p>Background calls to your job models, such as image descriptions, chat summaries, recall answers and titles. Days start at midnight UTC.</p>
          <p>Input and output are counted separately from cache tokens. {sum.estimated > 0
            ? `${sum.estimated} call${sum.estimated === 1 ? " is" : "s are"} estimated because the provider gave no count.`
            : "All token counts are provider-reported."}</p>
          <p>Cost is what the provider reported, or its listed price. {sum.unpriced > 0
            ? `${sum.unpriced} call${sum.unpriced === 1 ? " has" : "s have"} no known price, so a figure marked + is a minimum.`
            : "Every call has a price."}</p>
        </DetailDialog>
      )}
    </Sheet>
  );
}

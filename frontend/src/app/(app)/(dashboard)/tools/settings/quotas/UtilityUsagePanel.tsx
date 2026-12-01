"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";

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
}

export interface CallerTotals {
  caller: string;
  calls: number;
  input: number;
  cached: number;
  output: number;
  estimated: number;
  failed: number;
}

/** Sum the per-day rows into per-caller totals, busiest caller first. */
export function totalsByCaller(rows: UtilityUsageRow[]): CallerTotals[] {
  const map = new Map<string, CallerTotals>();
  for (const r of rows) {
    const t = map.get(r.caller) ?? { caller: r.caller, calls: 0, input: 0, cached: 0, output: 0, estimated: 0, failed: 0 };
    t.calls += r.calls;
    t.input += r.input_tokens;
    t.cached += r.cache_read_tokens + r.cache_write_tokens;
    t.output += r.output_tokens;
    t.estimated += r.estimated_calls;
    t.failed += r.failed_calls;
    map.set(r.caller, t);
  }
  return [...map.values()].sort((a, b) => b.input + b.output - (a.input + a.output) || a.caller.localeCompare(b.caller));
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

const RANGES = [
  { days: 1, label: "Today" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
] as const;

async function fetchUtilityUsage(days: number): Promise<UtilityUsageRow[]> {
  const res = await fetch(`/api/chat/proxy/v1/usage/utility?days=${days}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Helper usage request failed (${res.status})`);
  const json = (await res.json()) as { rows?: UtilityUsageRow[] };
  return json.rows ?? [];
}

/** Helper-model (utility) calls per caller: recall synthesis, titles, maintenance jobs. */
export function UtilityUsagePanel() {
  const [days, setDays] = useState<number>(1);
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
  const sum = totals.reduce((a, t) => ({ calls: a.calls + t.calls, input: a.input + t.input, output: a.output + t.output, estimated: a.estimated + t.estimated }),
    { calls: 0, input: 0, output: 0, estimated: 0 });

  return (
    <section className="mt-6 rounded-xl border border-white/10 p-4" aria-label="Helper model usage">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-body font-semibold text-white/80">Helper model usage</h2>
          <p className="text-caption text-white/50">
            Background calls to the utility model, such as recall answers and chat titles. Days are UTC.
          </p>
        </div>
        <div className="flex gap-1" role="group" aria-label="Range">
          {RANGES.map((r) => (
            <button
              key={r.days}
              type="button"
              aria-pressed={days === r.days}
              onClick={() => setDays(r.days)}
              className={`min-h-11 rounded-lg px-3 text-caption transition-colors focus-visible:outline-2 focus-visible:outline-cyan-300 ${
                days === r.days ? "bg-white/15 text-white" : "text-white/60 hover:bg-white/10"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {error && <p role="alert" className="text-body text-red-300">{error instanceof Error ? error.message : "Could not load helper usage"}</p>}
      {isLoading && <p className="text-body text-white/40">Loading…</p>}
      {data && totals.length === 0 && <p className="text-body text-white/40">No helper calls in this range.</p>}

      {totals.length > 0 && (
        <>
          <p className="mb-2 text-body text-white/75">
            {sum.calls.toLocaleString()} calls · {formatTokens(sum.input)} in · {formatTokens(sum.output)} out
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-caption">
              <thead className="text-white/45">
                <tr>
                  <th className="py-1 pr-3 font-normal">Caller</th>
                  <th className="py-1 pr-3 text-right font-normal">Calls</th>
                  <th className="py-1 pr-3 text-right font-normal">In</th>
                  <th className="py-1 pr-3 text-right font-normal">Out</th>
                  <th className="py-1 text-right font-normal">Notes</th>
                </tr>
              </thead>
              <tbody className="text-white/80">
                {totals.map((t) => (
                  <tr key={t.caller} className="border-t border-white/5">
                    <td className="py-1.5 pr-3">{t.caller}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{t.calls.toLocaleString()}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">
                      {formatTokens(t.input)}
                      {t.cached > 0 && <span className="text-white/40"> (+{formatTokens(t.cached)} cache)</span>}
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{formatTokens(t.output)}</td>
                    <td className="py-1.5 text-right text-white/50">
                      {[t.estimated > 0 && `${t.estimated} estimated`, t.failed > 0 && `${t.failed} failed`].filter(Boolean).join(", ") || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-caption text-white/40">
            {sum.estimated > 0
              ? `Token counts are provider-reported, except ${sum.estimated} estimated call${sum.estimated === 1 ? "" : "s"} where the provider gave none.`
              : "All token counts are provider-reported."}
          </p>
        </>
      )}
    </section>
  );
}

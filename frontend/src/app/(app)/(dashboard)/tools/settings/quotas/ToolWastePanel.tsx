"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { formatTokens } from "./UtilityUsagePanel";

/** Per-bot totals from GET /v1/usage/tool-waste (TASK-1614). */
export interface ToolWasteBot {
  bot_id: string;
  calls: number;
  verified_tokens: number;
  unverified_tokens: number;
  calls_without_tokens: number;
  calls_without_hash: number;
  worker_calls: number;
  worker_verified_tokens: number;
  refetch_candidates: number;
  refetch_candidate_tokens: number;
  exposure_tokens: number;
  exposure_unknown_calls: number;
}

export interface ToolWasteRow {
  tool_name: string;
  bot_id: string;
  calls: number;
  ranked_calls: number;
  hash_coverage: number;
  verified_tokens: number;
  exposure_tokens: number;
  refetch_candidates: number;
  p95_verified_tokens: number | null;
  classes: string[];
  owner: string | null;
  low_sample: boolean;
}

export interface ToolWasteReport {
  days: number;
  bots: ToolWasteBot[];
  ranked: ToolWasteRow[];
  low_sample: ToolWasteRow[];
}

/** Exposure is unknown when no call for the bot had a linked response record. */
export function botExposure(b: ToolWasteBot): string {
  if (b.exposure_unknown_calls >= b.calls) return "unknown";
  return formatTokens(b.exposure_tokens);
}

export function coverageNotes(b: ToolWasteBot): string {
  return [
    b.exposure_unknown_calls > 0 && b.exposure_unknown_calls < b.calls && `${b.exposure_unknown_calls} calls without exposure`,
    b.calls_without_tokens > 0 && `${b.calls_without_tokens} without tokens`,
    b.calls_without_hash > 0 && `${b.calls_without_hash} without hash`,
    b.worker_calls > 0 && `${b.worker_calls} worker`,
  ].filter(Boolean).join(", ") || "—";
}

const RANGES = [
  { days: 1, label: "24 hours" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
] as const;

async function fetchToolWaste(days: number): Promise<ToolWasteReport> {
  const res = await fetch(`/api/chat/proxy/v1/usage/tool-waste?days=${days}`, { cache: "no-store" });
  if (res.status === 503) throw new Error("Tool waste report unavailable");
  if (!res.ok) throw new Error(`Tool waste request failed (${res.status})`);
  const json = (await res.json()) as Partial<ToolWasteReport>;
  return { days, bots: json.bots ?? [], ranked: json.ranked ?? [], low_sample: json.low_sample ?? [] };
}

const th = "py-1 pr-3 font-normal";
const num = "py-1.5 pr-3 text-right tabular-nums";

function RowItem({ r }: { r: ToolWasteRow }) {
  return (
    <li className="flex flex-col gap-1 border-t border-white/5 py-1.5 @md:flex-row @md:items-center @md:gap-3">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="break-all text-white/80" title={r.tool_name}>{r.tool_name}</span>
        <span className="text-white/45">{r.bot_id}</span>
      </span>
      <span className="tabular-nums text-white/60">{r.calls.toLocaleString()} calls · {Math.round(r.hash_coverage * 100)}% hashed · {formatTokens(r.exposure_tokens)} exposure</span>
      {r.classes.length > 0 && (
        <span className="flex flex-wrap gap-1">
          {r.classes.map((c) => (
            <span key={c} className="rounded-full bg-white/10 px-2 py-0.5 text-white/75">{c}</span>
          ))}
        </span>
      )}
      {r.owner && <span className="text-white/45">{r.owner}</span>}
    </li>
  );
}

/** Tool results carried in later requests, per bot and per tool x bot. */
export function ToolWastePanel() {
  const [days, setDays] = useState<number>(7);
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useQuery({
    queryKey: ["tool-waste", days],
    queryFn: () => fetchToolWaste(days),
  });
  // No timer: loads when the page opens and refreshes on app:resync.
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: ["tool-waste"] }); }, {});
  const empty = data && data.bots.length === 0 && data.ranked.length === 0 && data.low_sample.length === 0;

  return (
    <section className="@container mt-6 rounded-xl border border-white/10 p-4" aria-label="Tool waste">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-body font-semibold text-white/80">Tool waste</h2>
          <p className="text-caption text-white/50">
            Exposure is estimated token-request exposure (assumes cache reads), not billing or savings.
            Backends without linked responses show exposure unknown.
          </p>
        </div>
        <div className="flex gap-1" role="group" aria-label="Tool waste range">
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

      {error && <p role="alert" className="text-body text-red-300">{error instanceof Error ? error.message : "Tool waste report unavailable"}</p>}
      {isLoading && <p className="text-body text-white/40">Loading…</p>}
      {empty && <p className="text-body text-white/40">No tool calls in this range.</p>}

      {data && data.bots.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-caption">
            <thead className="text-white/45">
              <tr>
                <th className={th}>Bot</th>
                <th className={`${th} text-right`}>Verified</th>
                <th className={`${th} text-right`}>Unverified</th>
                <th className={`${th} text-right`}>Refetch</th>
                <th className={`${th} text-right`}>Exposure</th>
                <th className="hidden py-1 text-right font-normal @lg:table-cell">Coverage</th>
              </tr>
            </thead>
            <tbody className="text-white/80">
              {data.bots.map((b) => (
                <tr key={b.bot_id} className="border-t border-white/5">
                  <td className="py-1.5 pr-3">{b.bot_id}</td>
                  <td className={num}>{formatTokens(b.verified_tokens)}</td>
                  <td className={num}>{formatTokens(b.unverified_tokens)}</td>
                  <td className={num}>{formatTokens(b.refetch_candidate_tokens)}</td>
                  <td className={num}>{botExposure(b)}</td>
                  <td className="hidden py-1.5 text-right text-white/50 @lg:table-cell">{coverageNotes(b)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && data.ranked.length > 0 && (
        <>
          <h3 className="mt-4 mb-1 text-caption font-semibold text-white/60">Top tools by exposure</h3>
          <ol className="text-caption">{data.ranked.map((r) => <RowItem key={`${r.tool_name}:${r.bot_id}`} r={r} />)}</ol>
        </>
      )}
      {data && data.low_sample.length > 0 && (
        <details className="mt-3 text-caption">
          <summary className="min-h-11 cursor-pointer py-2 text-white/50">Low sample ({data.low_sample.length})</summary>
          <ul>{data.low_sample.map((r) => <RowItem key={`${r.tool_name}:${r.bot_id}`} r={{ ...r, classes: [], owner: null }} />)}</ul>
        </details>
      )}
    </section>
  );
}

"use client";

import { ChevronDown } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import "@/app/chat/usage/contextBreakdown.css";
import { toolsApi, type ContextTrendResponse, type ContextTrendSnapshot } from "@/app/tools/api";
import { getPalette } from "@/lib/botColorUtils";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { useBots, type BotRecord } from "@/lib/useBots";
import { useAppStore } from "@/lib/useAppStore";
import { pickTrendBot, trendCategory, trendCoverage, trendSegments, valueCategories } from "./contextTrend";
import { TrendColumns } from "./TrendChart";
import { switchFormat, useDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { toEpochMs } from "@/lib/dates";

const EXPANDED_FORMAT = switchFormat("true", "false", false);
const number = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
const shortDate = (value: string) => new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
}).format(new Date(toEpochMs(value) ?? NaN));
const dayDate = (value: string) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(toEpochMs(value) ?? NaN));
const isClaude = (bot: BotRecord) => bot.agent_backend === "claude-code";
const EMPTY_SERIES: ContextTrendSnapshot[] = [];

function BotLabel({ bot }: { bot: BotRecord }) {
  const colors = useBotColors();
  return <BotChip name={bot.name} palette={getPalette(colors, bot.color)}
    avatar={bot.avatar} avatarRender={bot.avatar_render} size="xs" variant="plain" />;
}

function SnapshotValues({ row, categories }: { row: ContextTrendSnapshot; categories: readonly string[] }) {
  return <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-caption @[32rem]:grid-cols-4 @[60rem]:grid-cols-8">
    {categories.map((name) => <div key={name} className="flex justify-between gap-2 @[32rem]:block">
      <span className="text-white/55">{name}</span>
      <span className="font-mono tabular-nums text-white/85 @[32rem]:block">{number(trendCategory(row, name))}</span>
    </div>)}
    <div className="flex justify-between gap-2 @[32rem]:block">
      <span className="text-white/55">Tool results¹</span>
      <span className="font-mono tabular-nums text-white/85 @[32rem]:block">{number(row.tool_result_tokens)}</span>
    </div>
    <div className="flex justify-between gap-2 @[32rem]:block">
      <span className="text-white/55">Resident total</span>
      <span className="font-mono tabular-nums text-white/85 @[32rem]:block">{number(row.resident_tokens)}</span>
    </div>
  </div>;
}

export default function ContextTrendPanel({ pageBot, onSelectTurn }: {
  pageBot: string | null; onSelectTurn: (row: ContextTrendSnapshot) => void;
}) {
  const selectedUser = useAppStore((state) => state.selectedUser);
  const { bots } = useBots();
  const savedOrder = useBotOrder();
  const orderedBots = useMemo(() => sortBySavedOrder(bots, savedOrder), [bots, savedOrder]);
  const selectedBot = pickTrendBot(orderedBots, pageBot);
  const [expanded, setExpanded] = useDevicePreference(DEVICE_PREF_KEYS.contextTrendExpanded, EXPANDED_FORMAT);
  const { data, isLoading, error } = useQuery<ContextTrendResponse>({
    queryKey: ["context-trend", selectedUser, selectedBot?.slug],
    queryFn: ({ signal }) => toolsApi.getContextTrend(selectedBot!.slug, selectedUser, signal),
    enabled: expanded && !!selectedUser && !!selectedBot?.slug,
  });
  const [selectedTurn, setSelectedTurn] = useState<string | null>(null);
  const chartRef = useRef<HTMLDivElement>(null);

  const toggle = () => setExpanded(!expanded);
  const series = data && data.bot_id === selectedBot?.slug ? data.series : EMPTY_SERIES;
  const coverage = trendCoverage(data && data.bot_id === selectedBot?.slug ? data.coverage : undefined,
    data?.days ?? 90, dayDate);
  const latest = new Map(data?.latest.map((row) => [row.bot_id, row]) ?? []);
  const missingClaudeText = data?.truncated
    ? "No verified first turn in scanned history; older turns may be missing"
    : "No verified first turn";
  const selected = series.find((row) => row.turn_id === selectedTurn) ?? series.at(-1);
  const latestRows = useMemo(() => data?.latest ?? [], [data]);
  const categories = useMemo(() => valueCategories([...series, ...latestRows]), [series, latestRows]);
  const legendItems = new Map(series.flatMap((row) => trendSegments(row)).map((item) => [item.name, item]));
  const legend = categories.flatMap((name) => legendItems.get(name) ?? []);

  useEffect(() => {
    if (series.length && chartRef.current) chartRef.current.scrollLeft = chartRef.current.scrollWidth;
  }, [series]);

  return <section className="context-breakdown rounded-2xl border border-white/10 bg-slate-900/60 px-3 py-2.5 sm:px-4" aria-label="First-turn context trend">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" onClick={toggle} aria-expanded={expanded}
        className="flex min-h-11 items-center gap-2 rounded-lg text-left text-white/90 focus-visible:outline-2 focus-visible:outline-cyan-300">
        <ChevronDown className={`h-4 w-4 text-cyan-300 transition-transform ${expanded ? "" : "-rotate-90"}`} />
        <span><strong className="text-body font-semibold">First-turn context</strong>
          <span className="ml-2 text-caption font-normal text-white/55">One bar per verified SDK session · {data ? coverage.range : "last 90 days"}</span></span>
      </button>
    </div>
    {expanded && <div className="@container space-y-3 pb-1">
      <p className="text-caption leading-relaxed text-white/60">Each bar is one SDK session&apos;s first turn, measured at its end. A chat thread can span several SDK sessions, and resumed turns aren&apos;t charted. Includes initial recall, board and skill reads; seeded starts include the continuity seed in Messages.</p>
      {data && selectedBot && isClaude(selectedBot) && <ul aria-label="Chart coverage" className="space-y-0.5 text-caption leading-relaxed text-white/75">
        {coverage.lines.map((line) => <li key={line}>{line}</li>)}
      </ul>}
      {data?.truncated && <p role="status" className="text-caption text-amber-200/85">This view reached its scan limit. Older first turns may be missing.</p>}
      {error ? <p role="status" className="text-body text-amber-200/85">First-turn trend is unavailable from the backend.</p> : isLoading && !data ?
        <p role="status" className="text-body text-white/55">Loading first-turn snapshots…</p> : <>
          {selectedBot && !isClaude(selectedBot) ?
            <p className="text-body text-white/60">{selectedBot.agent_backend === "codex" ? "Codex backend" : "This harness"}: category counts not available.</p> :
            series.length ? <>
              <div ref={chartRef} className="overflow-x-auto rounded-xl border border-white/10 bg-slate-950/50 px-2 py-2" aria-label={`${selectedBot?.name ?? "Bot"} first-turn context chart`}>
                <TrendColumns series={series} selectedId={selected?.turn_id} gap={coverage.gap} onSelect={(row) => {
                  setSelectedTurn(row.turn_id);
                  onSelectTurn(row);
                }} />
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1" aria-label="Context category legend">
                {legend.map((item) => <span key={item.name} className="flex items-center gap-1 text-caption text-white/70">
                  <span className={`context-breakdown-key context-breakdown-${item.color} h-2.5 w-2.5 rounded-[2px]`} />{item.name}
                </span>)}
              </div>
              {selected && <div aria-live="polite" className="space-y-2 rounded-xl border border-cyan-300/15 bg-cyan-300/[0.04] p-3">
                <p className="text-caption text-white/75"><strong className="text-white/90">{shortDate(selected.created_at)}</strong> · {selected.session_start} start
                  {selected.resident_source !== "claude_sdk_context" && <span className="ml-2 text-amber-200/80">CLI category estimates; resident total from provider</span>}
                </p>
                <SnapshotValues row={selected} categories={categories} />
              </div>}
            </> : <p className="text-body text-white/55">{data?.truncated ?
              "No first turn found within the scan limit; older results may be omitted." :
              `No verified first turn for this bot ${coverage.range}.`}</p>}
          <details className="group border-t border-white/10 pt-1">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-lg text-white/75 focus-visible:outline-2 focus-visible:outline-cyan-300 [&::-webkit-details-marker]:hidden">
              <span className="text-caption font-semibold uppercase tracking-wide">Latest first turn by bot</span>
              <span className="flex items-center gap-1 text-caption text-white/45">All bots <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" /></span>
            </summary>
            <div className="mt-2 hidden overflow-x-auto @[56rem]:block">
              <table className="w-full min-w-[880px] text-left text-caption">
                <thead className="text-white/55"><tr>
                  {['Bot', 'Start', ...categories, 'Tool results¹', 'Resident'].map((label) =>
                    <th key={label} scope="col" className="px-2 py-1.5 font-medium">{label}</th>)}
                </tr></thead>
                <tbody>{orderedBots.map((bot) => {
                  const row = isClaude(bot) ? latest.get(bot.slug) : null;
                  return <tr key={bot.slug} className="border-t border-white/10 align-top text-white/80">
                    <th scope="row" className="px-2 py-2 font-normal"><BotLabel bot={bot} /></th>
                    {row ? <>
                      <td className="whitespace-nowrap px-2 py-2">{shortDate(row.created_at)}<span className="block text-caption text-white/50">{row.session_start}</span></td>
                      {categories.map((name) => <td key={name} className="px-2 py-2 font-mono tabular-nums">{number(trendCategory(row, name))}</td>)}
                      <td className="px-2 py-2 font-mono tabular-nums">{number(row.tool_result_tokens)}</td>
                      <td className="px-2 py-2 font-mono tabular-nums">{number(row.resident_tokens)}{row.resident_source !== "claude_sdk_context" && <span className="block text-caption text-amber-200/75">CLI est. categories</span>}</td>
                    </> : <td colSpan={categories.length + 3} className="px-2 py-2 text-white/50">{isClaude(bot) ? missingClaudeText : "Not available for this harness"}</td>}
                  </tr>;
                })}</tbody>
              </table>
            </div>
            <div className="mt-2 grid gap-2 @[56rem]:hidden">{orderedBots.map((bot) => {
              const row = isClaude(bot) ? latest.get(bot.slug) : null;
              return <div key={bot.slug} className="space-y-2 rounded-xl border border-white/10 bg-white/[0.025] p-3">
                <div className="flex flex-wrap items-center justify-between gap-1"><BotLabel bot={bot} />
                  {row && <span className="text-caption text-white/55">{shortDate(row.created_at)} · {row.session_start}</span>}</div>
                {row ? <><SnapshotValues row={row} categories={categories} />{row.resident_source !== "claude_sdk_context" &&
                  <p className="text-caption text-amber-200/80">CLI category estimates; resident total from provider.</p>}</> :
                  <p className="text-caption text-white/50">{isClaude(bot) ? missingClaudeText : "Not available for this harness"}</p>}
              </div>;
            })}</div>
            <p className="mt-2 text-caption text-white/45">¹ Tool results are included in Messages and shown separately, not added to the stack.</p>
          </details>
        </>}
    </div>}
  </section>;
}

"use client";

import { failureInWords } from "@/lib/requestError";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { getPalette } from "@/lib/botColorUtils";
import { Select } from "@/lib/ui/Select";
import { useBots, type BotRecord } from "@/lib/useBots";
import { BarValue, ColumnLabels, DetailDialog, dialogButton, formatTokens, Pairs, ReportRow, RowChevron, Sheet, SheetFooter, SheetNote, type Pair } from "./usageParts";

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

/** Null when no call for the bot had a linked response record: unknown, not zero. */
export function botExposure(b: ToolWasteBot): number | null {
  return b.exposure_unknown_calls >= b.calls ? null : b.exposure_tokens;
}

type Metric = "carried" | "repeated" | "verified" | "unverified";
const METRICS: Record<Metric, { option: string; column: string; meta: string; value: (b: ToolWasteBot) => number | null }> = {
  carried: { option: "Carried forward", column: "Carried forward", meta: "Estimated tokens in later requests, not charges", value: botExposure },
  repeated: { option: "Repeat results", column: "Repeated", meta: "Tokens in possible repeat lookups", value: (b) => b.refetch_candidate_tokens },
  verified: { option: "Verified results", column: "Verified", meta: "Verified tool output tokens", value: (b) => b.verified_tokens },
  unverified: { option: "Unverified", column: "Unverified", meta: "Tokens with older or missing accounting", value: (b) => b.unverified_tokens },
};
const METRIC_OPTIONS = (Object.keys(METRICS) as Metric[]).map((value) => ({ value, label: METRICS[value].option }));

/** Highest first; bots with no known value go last, never among the zeros. */
export function rankBots(bots: ToolWasteBot[], metric: Metric): ToolWasteBot[] {
  const value = (b: ToolWasteBot) => METRICS[metric].value(b) ?? -1;
  return [...bots].sort((a, b) => value(b) - value(a) || a.bot_id.localeCompare(b.bot_id));
}

/** `mcp__server__tool` reads as `tool`; the full name is in the row's details. */
export function toolLabel(name: string): string {
  return name.replace(/^mcp__.+?__/, "") || name;
}

export const toolRangeText = (days: number) => days === 1 ? "24 hours" : `${days} days`;

async function fetchToolWaste(days: number): Promise<ToolWasteReport> {
  const res = await fetch(`/api/chat/proxy/v1/usage/tool-waste?days=${days}`, { cache: "no-store" });
  if (res.status === 503) throw new Error("Tool waste report unavailable");
  if (!res.ok) throw failureInWords(res, new Error(`Tool waste request failed (${res.status})`));
  const json = (await res.json()) as Partial<ToolWasteReport>;
  return { days, bots: json.bots ?? [], ranked: json.ranked ?? [], low_sample: json.low_sample ?? [] };
}

const BOT_COLUMNS = "grid-cols-[5.5rem_minmax(0,1fr)_3.5rem_1rem] @[28rem]:grid-cols-[7rem_minmax(0,1fr)_4rem_4rem_1rem]";
const TOOL_COLUMNS = "grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_3rem_1rem] @[28rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_3.5rem_1rem]";
const TOP_BOTS = 9;
const TOP_TOOLS = 5;

type Explain = "bots" | "tools" | null;

/** Tool results carried in later requests: one report, ranked by bot and by tool. */
export function ToolWastePanel({ days, botsClassName, toolsClassName }: { days: number; botsClassName?: string; toolsClassName?: string }) {
  const [metric, setMetric] = useState<Metric>("carried");
  const [allBots, setAllBots] = useState(false);
  const [allTools, setAllTools] = useState(false);
  const [openBot, setOpenBot] = useState<string | null>(null);
  const [openTool, setOpenTool] = useState<string | null>(null);
  const [explain, setExplain] = useState<Explain>(null);
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useQuery({
    queryKey: ["tool-waste", days],
    queryFn: () => fetchToolWaste(days),
  });
  // No timer: loads when the page opens and refreshes on app:resync.
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: ["tool-waste"] }); }, {});
  const { bots: roster } = useBots({ includeInactive: true });
  const colors = useBotColors();
  const botIcon = useBotIcon();
  const record = (id: string): BotRecord | undefined => roster.find((b) => b.slug === id);
  const botName = (id: string) => record(id)?.name || id;

  const range = toolRangeText(days);
  const bots = rankBots(data?.bots ?? [], metric);
  const shownBots = allBots ? bots : bots.slice(0, TOP_BOTS);
  const botMax = bots.length ? METRICS[metric].value(bots[0]) ?? 0 : 0;
  const unknown = bots.filter((b) => botExposure(b) == null).length;
  // The second and third columns complete the picture without repeating the bar.
  const second: Metric = metric === "repeated" ? "verified" : "repeated";
  const third: Metric = metric === "carried" ? "verified" : "carried";
  const cell = (b: ToolWasteBot, m: Metric) => { const v = METRICS[m].value(b); return v == null ? "Unknown" : formatTokens(v); };

  const ranked = data?.ranked ?? [];
  const low = data?.low_sample ?? [];
  const shownTools = allTools ? ranked : ranked.slice(0, TOP_TOOLS);
  const toolKey = (r: ToolWasteRow) => `${r.tool_name}:${r.bot_id}`;
  const toolMax = Math.max(0, ...ranked.map((r) => r.exposure_tokens), ...low.map((r) => r.exposure_tokens));
  const bot = data?.bots.find((b) => b.bot_id === openBot);
  const tool = [...ranked, ...low].find((r) => toolKey(r) === openTool);

  const status = error
    ? <SheetNote alert>{error instanceof Error ? error.message : "Tool waste report unavailable"}</SheetNote>
    : isLoading ? <SheetNote>Loading…</SheetNote> : null;

  const toolRow = (r: ToolWasteRow) => (
    <ReportRow key={toolKey(r)} columns={TOOL_COLUMNS} onOpen={() => setOpenTool(toolKey(r))}
      label={`${toolLabel(r.tool_name)} · ${botName(r.bot_id)} · ${formatTokens(r.exposure_tokens)} estimated carried forward · ${r.calls.toLocaleString()} calls${r.classes.length ? ` · ${r.classes.join(", ")}` : ""}`}>
      <span className="flex min-w-0 flex-col py-1 leading-tight @[28rem]:flex-row @[28rem]:items-baseline @[28rem]:gap-1.5">
        <span className="truncate leading-normal">{toolLabel(r.tool_name)}</span>
        <span className="shrink-0 text-caption text-white/65">{botIcon(r.bot_id)} {botName(r.bot_id)}</span>
      </span>
      <BarValue value={r.exposure_tokens} max={toolMax} />
      <span className="text-right tabular-nums">{formatTokens(r.calls)}</span>
      <RowChevron />
    </ReportRow>
  );

  return (
    <>
      <Sheet title="Tool waste by bot" label="Tool waste by bot" about={() => setExplain("bots")} className={botsClassName}
        aside={<div role="group" aria-label="Rank bots by">
          <Select value={metric} onChange={setMetric} options={METRIC_OPTIONS} size="sm" align="end" menuMinWidth={170} triggerClassName="min-h-9 pointer-coarse:min-h-11" />
        </div>}>
        {status}
        {data && bots.length === 0 && <SheetNote>No tool calls in this range.</SheetNote>}
        {bots.length > 0 && <>
          <p className="px-3 pb-2.5 text-caption text-white/65 @[28rem]:px-4">{range} · {METRICS[metric].meta}</p>
          <ColumnLabels columns={BOT_COLUMNS}>
            <span>Bot</span>
            <span>{METRICS[metric].column}</span>
            <span className="text-right">{METRICS[second].column}</span>
            <span className="hidden text-right @[28rem]:block">{third === "carried" ? "Carried" : METRICS[third].column}</span>
            <span />
          </ColumnLabels>
          {shownBots.map((b) => {
            const known = record(b.bot_id);
            return (
              <ReportRow key={b.bot_id} columns={BOT_COLUMNS} onOpen={() => setOpenBot(b.bot_id)}
                label={`${botName(b.bot_id)} · ${[metric, second, third].map((m) => `${METRICS[m].option}: ${cell(b, m).toLowerCase() === "unknown" ? "unknown" : cell(b, m)}`).join(" · ")} · Open for coverage`}>
                <span className="flex min-w-0 items-center gap-1.5 font-medium">
                  <BotAvatar avatar={known?.avatar} avatarRender={known?.avatar_render} palette={getPalette(colors, known?.display_color ?? known?.color)} size="sm" variant="rail" />
                  <span className="truncate">{botName(b.bot_id)}</span>
                </span>
                <BarValue value={METRICS[metric].value(b)} max={botMax} />
                <span className="text-right tabular-nums">{cell(b, second)}</span>
                <span className="hidden text-right tabular-nums @[28rem]:block">{cell(b, third)}</span>
                <RowChevron />
              </ReportRow>
            );
          })}
          {bots.length > TOP_BOTS && (
            <SheetFooter onClick={() => setAllBots(!allBots)} expanded={allBots} aside={unknown ? `${unknown} without carried-forward data` : undefined}>
              {allBots ? `Show top ${TOP_BOTS}` : `Show all ${bots.length} bots`}
            </SheetFooter>
          )}
        </>}
      </Sheet>

      <Sheet title="Top tools" label="Top tools by exposure" about={() => setExplain("tools")} aside={range} className={toolsClassName}>
        {status}
        {data && ranked.length === 0 && <SheetNote>{low.length ? "No tool has enough calls to rank." : "No ranked tools in this range."}</SheetNote>}
        {ranked.length + low.length > 0 && (
          <ColumnLabels columns={TOOL_COLUMNS}>
            <span>Tool · bot</span>
            <span>Carried forward</span>
            <span className="text-right">Calls</span>
            <span />
          </ColumnLabels>
        )}
        {shownTools.map(toolRow)}
        {allTools && low.length > 0 && <>
          <p className="border-t border-white/10 bg-black/15 px-3 py-2 text-caption text-white/65 @[28rem]:px-4">Low sample: too few calls to rank</p>
          {low.map(toolRow)}
        </>}
        {(ranked.length > TOP_TOOLS || low.length > 0) && (
          <SheetFooter onClick={() => setAllTools(!allTools)} expanded={allTools} aside={low.length ? `${low.length} low sample` : undefined}>
            {allTools ? (ranked.length ? `Show top ${Math.min(TOP_TOOLS, ranked.length)}` : "Hide low sample") : `Show all ${ranked.length + low.length} rows`}
          </SheetFooter>
        )}
      </Sheet>

      {bot && !explain && (
        <DetailDialog title={`${botName(bot.bot_id)} · ${range}`} onClose={() => setOpenBot(null)}
          footer={<button type="button" className={dialogButton} onClick={() => setExplain("bots")}>How these are counted</button>}>
          <Pairs rows={[
            ["Tool calls", bot.calls.toLocaleString()],
            ["Carried forward (estimate)", cell(bot, "carried")],
            ["Verified result tokens", cell(bot, "verified")],
            ["Unverified result tokens", cell(bot, "unverified")],
            ["Possible repeat tokens", cell(bot, "repeated")],
          ]} />
          <Pairs title="Coverage" rows={[
            ["Calls without carried-forward data", bot.exposure_unknown_calls >= bot.calls ? "All" : bot.exposure_unknown_calls.toLocaleString()],
            ["Without token counts", bot.calls_without_tokens.toLocaleString()],
            ["Without a result hash", bot.calls_without_hash.toLocaleString()],
            ["Worker calls", bot.worker_calls.toLocaleString()],
          ]} />
        </DetailDialog>
      )}
      {tool && (
        <DetailDialog title={`${toolLabel(tool.tool_name)} · ${botName(tool.bot_id)}`} onClose={() => setOpenTool(null)}>
          <Pairs rows={[
            ...(toolLabel(tool.tool_name) !== tool.tool_name ? [["Full name", tool.tool_name] as Pair] : []),
            ["Period", range],
            ["Carried forward (estimate)", formatTokens(tool.exposure_tokens)],
            ["Calls", tool.calls.toLocaleString()],
            ["Calls with carried-forward data", tool.ranked_calls.toLocaleString()],
            ["Results with a hash", `${Math.round(tool.hash_coverage * 100)}%`],
            ["Verified result tokens", formatTokens(tool.verified_tokens)],
            ["Possible repeat calls", tool.refetch_candidates.toLocaleString()],
            ["Large result (95th percentile)", tool.p95_verified_tokens == null ? "Unknown" : `${formatTokens(tool.p95_verified_tokens)} tokens`],
            ...(tool.classes.length ? [["Flagged as", tool.classes.join(", ")] as Pair] : []),
            ...(tool.owner ? [["Owner", tool.owner] as Pair] : []),
          ]} />
          <p>{tool.low_sample ? "Low sample: too few calls to rank. " : ""}Estimated tokens carried into later requests, not an amount billed.</p>
        </DetailDialog>
      )}
      {explain === "bots" && (
        <DetailDialog title="How to read tool waste" onClose={() => setExplain(null)}>
          <p><b className="text-white">Carried forward</b> estimates how often tool output appears in later requests: verified result tokens × later responses before compaction or a session boundary. It assumes cache reads. It is not billing or savings.</p>
          <p><b className="text-white">Verified</b> results use current token counting. <b className="text-white">Unverified</b> results use older or missing accounting.</p>
          <p><b className="text-white">Repeated</b> results are possible repeat lookups of the same tool and result, not necessarily avoidable.</p>
          <p><b className="text-white">Unknown</b> means no linked responses. Missing calls are left out, not counted as zero. Open a bot for its coverage.</p>
        </DetailDialog>
      )}
      {explain === "tools" && (
        <DetailDialog title="Top tools by bot" onClose={() => setExplain(null)}>
          <p>Each row pairs a tool with the bot that used it. Bars rank estimated tokens carried into later requests (assumes cache reads), not money.</p>
          <p>Only calls with a linked response count toward the estimate. Tools with too few calls are listed separately as low sample. Open a row for coverage, flags and owner.</p>
        </DetailDialog>
      )}
    </>
  );
}

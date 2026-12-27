"use client";

/**
 * Completed-turn metrics on the left; provider and current quota on the right.
 * Both groups stay on one line; optional details appear as space permits.
 * Each group is its own tap target and opens its own panel above itself:
 * metrics → this turn's token/cost breakdown, provider → current plan windows.
 */
import React, { useRef, useState } from "react";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import PromptCacheLine from "./PromptCacheLine";
import { TurnUsageDetails, USAGE_PANEL_CLASS } from "./ContextPill";
import { ProviderQuota } from "./ProviderQuota";
import {
  STATS_GROUP_BUTTON,
  STATS_GROUP_OPEN,
  STATS_DOTS,
  STATS_DOTS_WRAP,
  STATS_METRICS_ROW,
  STATS_PROVIDER_NAME_INLINE,
  STATS_BALANCE_ROOM,
  STATS_CONTEXT_PCT_INLINE,
  STATS_FACT_GAP,
  STATS_NARROW_CHROME,
  STATS_NARROW_PILLS,
  STATS_PROVIDER_GAP,
  statsShortWeek,
  statsShowFrom,
  statsTextWidth,
} from "./turnStatsLayout";
import { fmtCost, useTurnCost } from "./useTurnCost";
import {
  contextFillTone,
  contextPercent,
  contextTokens,
  normalizeContextUsage,
} from "./usage/contextUsage";
import { useTurnProvider } from "./usage/turnProvider";
import { DEFAULT_SHOW_CHAT_MODEL, SHOW_CHAT_MODEL_KEY, visibleModelSlug } from "./modelLabel";
import { usePreference } from "@/lib/preferences";
import { useMinimumTextSize } from "@/lib/minimumTextSize";
import type { QuotaSnapshot, TokenUsage } from "./messageTypes";
import { hasContextEnrichment } from "./usage/contextBreakdown";
import { useLiveTurnUsageForMessage } from "./usage/liveTurnUsage";
import { parsePromptCache } from "./usage/promptCache";
import { formatTokens } from "@/lib/format";


function CostValue({ usage, selectedBot, model }: { usage: TokenUsage; selectedBot: string; model: string | null }) {
  const cost = useTurnCost(usage, selectedBot, model);
  if (cost.usd == null || cost.usd <= 0) return null;
  return (
    <span
      className="hidden shrink-0 text-emerald-300/80 @min-[36rem]/stats:inline"
      title={cost.estimated ? "Estimated from model pricing" : "Recorded turn cost"}
      aria-label={`Cost: ${fmtCost(cost.usd)}${cost.estimated ? " estimated" : ""}`}
    >
      {fmtCost(cost.usd)}{cost.estimated ? "*" : ""}
    </span>
  );
}

export function TurnStats({
  model: turnModel,
  durationLabel,
  usage: savedUsage,
  liveQuota = true,
  quotaSnapshot = null,
  selectedBot,
  userMessageId,
  live = false,
  timestamp = null,
}: {
  /** The reply is still running: always render the bar, with this turn's model
   *  and context as they are reported (TASK-3082). */
  live?: boolean;
  /** False on older turns: render the stored quota snapshot, not live quota, and no cache countdown. */
  liveQuota?: boolean;
  quotaSnapshot?: QuotaSnapshot | null;
  /** The turn's catalog ref — slug, provider and costing derive from it. */
  model: string | null;
  durationLabel: string;
  usage: TokenUsage | null;
  selectedBot: string;
  /** Assistant row's triggering user UUID for the post-DONE CLI update. */
  userMessageId?: string;
  /** When the reply finished, or while live when it was asked; leads the facts. */
  timestamp?: { short: string; full: string; withDay: string; day: string | null; time: string } | null;
}) {
  // The panels stay inside the whole reply row, buttons included: the line of
  // facts alone can be narrower than a panel (TASK-3614).
  const boundsRef = useRef<HTMLElement>(null);
  const metricsRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [showModel] = usePreference(SHOW_CHAT_MODEL_KEY, DEFAULT_SHOW_CHAT_MODEL);
  const [minimumTextSize] = useMinimumTextSize();
  const lateUsage = useLiveTurnUsageForMessage(selectedBot, userMessageId);
  const model = (live ? lateUsage?.model : null) ?? turnModel;
  const rawUsage = savedUsage ?? (live ? lateUsage?.usage ?? null : null);
  const modelLabel = visibleModelSlug(model, showModel);
  // A CLI breakdown (or the reason it failed) is published after
  // turn_complete. Keep the persisted row authoritative once it has the
  // enrichment; bridge the handoff in between.
  const withBreakdown = lateUsage?.completedAt &&
    hasContextEnrichment(lateUsage.usage) &&
    !hasContextEnrichment(rawUsage)
    ? { ...rawUsage, ...lateUsage.usage, access_path: rawUsage?.access_path ?? lateUsage.usage.access_path } : rawUsage;
  const provider = useTurnProvider(model, withBreakdown?.access_path);
  const usage = withBreakdown ? normalizeContextUsage(withBreakdown) : null;
  const ctxTokens = usage ? contextTokens(usage) : 0;
  const ctxPct = usage ? contextPercent(usage) : null;
  // Turn metadata can exist without a context measurement.
  const hasCacheTtl = parsePromptCache(usage?.prompt_cache) != null;
  const interactive = !!timestamp || ctxTokens > 0 || usage?.usage_status === "totals_only" || hasCacheTtl;
  // TASK-3013: a live turn keeps the bar even before it has anything to show,
  // so it doesn't appear (and push the transcript) when the reply is saved.
  if (!live && !modelLabel && !provider && !durationLabel && !interactive && !timestamp) return null;

  // TASK-3614: what fits on a narrow line, most important first: time and quota,
  // then tokens, "week" over "wk", the date, a second quota window, the model.
  const textScale = Math.max(1, minimumTextSize / 13);
  const metered = provider?.billingMode === "metered";
  const quota = metered ? STATS_BALANCE_ROOM : "week 00%";
  const tokensText = ctxTokens > 0 ? formatTokens(ctxTokens) : "";
  // "Cache TTL" stands in for missing tokens and never hides.
  const timeRoom = (timestamp ? statsTextWidth(timestamp.time) : 0) + (!tokensText && hasCacheTtl ? statsTextWidth("Cache TTL") + STATS_FACT_GAP : 0);
  const tokensAt = timeRoom + (tokensText ? statsTextWidth(tokensText) + STATS_FACT_GAP : 0);
  const metricsRoom = tokensAt + (timestamp?.day ? statsTextWidth(`${timestamp.day} `) : 0);
  const showFrom = (room: number, quotaText = quota) => statsShowFrom((room + statsTextWidth(quotaText) + STATS_PROVIDER_GAP) * textScale + STATS_NARROW_CHROME);

  return (
    <>
      <div className="@container/stats w-full min-w-0">
        <div
          ref={(bar) => { boundsRef.current = bar?.closest<HTMLElement>("[data-turn-receipt]") ?? bar; }}
          data-turn-stats
          // TASK-3062: one muted line of facts in words, no box, no monospace.
          // TASK-3614: 13 px medium at white 65% (7.8:1) so it reads on every device; respects a larger minimum text size.
          className={`flex w-full min-w-0 flex-nowrap items-center justify-end text-left text-label font-medium leading-4 tabular-nums text-white/65 ${STATS_DOTS_WRAP} ${STATS_NARROW_PILLS}`}
        >
          <button
            ref={metricsRef}
            type="button"
            data-turn-metrics
            disabled={!interactive}
            aria-haspopup={interactive ? "dialog" : undefined}
            aria-expanded={interactive ? open : undefined}
            aria-label={interactive ? "Turn metrics. Show this turn's usage" : "Turn metrics"}
            onClick={() => setOpen((value) => !value)}
            className={`${STATS_GROUP_BUTTON} gap-x-1 ${STATS_DOTS} ${STATS_METRICS_ROW} ${open ? STATS_GROUP_OPEN : ""}`}
          >
          {/* TASK-3613: the day shows whenever the row has room; narrow rows show "10:15 PM", with "12/19" before it on another day when it fits. */}
          {/* TASK-3944: both formats sit in one item, so the dots count one date and never lead the line. */}
          {timestamp && (
            <span data-stats-date className="shrink-0 whitespace-nowrap" title={live ? `Started ${timestamp.full}` : timestamp.full}>
              <span className="@min-[34rem]/stats:hidden">{timestamp.day && <span className={showFrom(metricsRoom)}>{timestamp.day} </span>}{timestamp.time}</span>
              <span className="hidden @min-[34rem]/stats:inline">{timestamp.withDay}</span>
            </span>
          )}
          {durationLabel && <span className="hidden shrink-0 whitespace-nowrap @min-[28.5rem]/stats:inline" title="Prompt to reply" aria-label={`Duration: ${durationLabel}`}>{durationLabel}</span>}
          {ctxTokens > 0 && (
            <span
              className={`shrink-0 whitespace-nowrap ${showFrom(tokensAt, statsShortWeek(quota))} ${contextFillTone(ctxPct)}`}
              aria-label={`Context: ${formatTokens(ctxTokens)} tokens${ctxPct != null ? `, ${Math.round(ctxPct)} percent` : ""}`}
              title={`Context: ${ctxTokens.toLocaleString()} tokens${usage?.context_window ? ` of ${usage.context_window.toLocaleString()}` : ""}${ctxPct != null ? ` (${Math.round(ctxPct)}%)` : ""}`}
            >
              <span className={STATS_PROVIDER_NAME_INLINE}>context </span>{tokensText}{ctxPct != null && <span className={STATS_CONTEXT_PCT_INLINE}>, {Math.round(ctxPct)}%</span>}
            </span>
          )}
          {ctxTokens <= 0 && hasCacheTtl && <span className="shrink-0">Cache TTL</span>}
          {usage && !live && <CostValue usage={usage} selectedBot={selectedBot} model={model} />}
          </button>
          <ProviderQuota model={model} modelLabel={modelLabel} selectedBot={selectedBot} provider={provider} boundsRef={boundsRef}
            live={liveQuota} snapshot={quotaSnapshot} running={live} userMessageId={userMessageId}
            timeRoom={timeRoom} tokensRoom={tokensAt} metricsRoom={metricsRoom} textScale={textScale} />
        </div>
      </div>
      {interactive && (
        <AnchoredPopover
          open={open}
          onClose={() => setOpen(false)}
          anchorRef={metricsRef}
          boundsRef={boundsRef}
          direction="above"
          align="center"
          shieldOutsideClicks
          offset={8}
        >
          <div className={USAGE_PANEL_CLASS}>
            {liveQuota && <PromptCacheLine botId={selectedBot} className="text-caption text-white/70" />}
            {/* TASK-3614: everything a narrow line leaves out. */}
            <dl data-turn-facts className="space-y-1.5 text-caption">
              {([[live ? "Started" : "Finished", timestamp && `${timestamp.withDay}`], ["Took", durationLabel], ["Model", modelLabel]] as const).map(([label, value]) => value && (
                <div key={label} className="flex items-baseline justify-between gap-3">
                  <dt className="shrink-0 text-white/45">{label}</dt>
                  <dd className="min-w-0 break-words text-right tabular-nums text-white/80">{value}</dd>
                </div>
              ))}
            </dl>
            {usage && <TurnUsageDetails usage={usage} selectedBot={selectedBot} model={model} />}
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

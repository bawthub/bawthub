"use client";

/**
 * Completed-turn metrics on the left; provider and current quota on the right.
 * Both groups stay on one line; optional details appear as space permits.
 * Each group is its own tap target and opens its own panel above itself:
 * metrics → this turn's token/cost breakdown, provider → current plan windows.
 */
import React, { useRef, useState } from "react";
import AnchoredPopover from "../AnchoredPopover";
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
  STATS_CONTEXT_PCT_INLINE,
} from "./turnStatsLayout";
import { fmtCost, useTurnCost } from "./useTurnCost";
import {
  contextFillTone,
  contextPercent,
  contextTokens,
  fmtTokens,
  normalizeContextUsage,
} from "./usage/contextUsage";
import { useTurnProvider } from "./usage/turnProvider";
import { DEFAULT_SHOW_CHAT_MODEL, SHOW_CHAT_MODEL_KEY, visibleModelSlug } from "./modelLabel";
import { usePreference } from "@/lib/preferences";
import type { QuotaSnapshot, TokenUsage } from "./messageTypes";
import { hasContextEnrichment } from "./usage/contextBreakdown";
import { useLiveTurnUsageForMessage } from "./usage/liveTurnUsage";
import { parsePromptCache } from "./usage/promptCache";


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
  model,
  durationLabel,
  usage: rawUsage,
  liveQuota = true,
  quotaSnapshot = null,
  selectedBot,
  userMessageId,
  live = false,
  timestamp = null,
}: {
  /** The reply is still running: always render the bar to reserve its height. */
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
  /** When the reply finished; leads the facts. */
  timestamp?: { short: string; full: string; withDay: string; compact: string } | null;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const metricsRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [showModel] = usePreference(SHOW_CHAT_MODEL_KEY, DEFAULT_SHOW_CHAT_MODEL);
  const modelLabel = visibleModelSlug(model, showModel);
  const lateUsage = useLiveTurnUsageForMessage(selectedBot, userMessageId);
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
  const interactive = ctxTokens > 0 || usage?.usage_status === "totals_only" || hasCacheTtl;
  // TASK-3013: a live turn keeps the bar even before it has anything to show,
  // so it doesn't appear (and push the transcript) when the reply is saved.
  if (!live && !modelLabel && !provider && !durationLabel && !interactive && !timestamp) return null;

  return (
    <>
      <div className="@container/stats w-full min-w-0">
        <div
          ref={barRef}
          data-turn-stats
          // TASK-3062: one muted line of facts in words, no box, no monospace.
          // TASK-3614: 13 px medium at white 65% (7.8:1) so it reads on every device; respects a larger minimum text size.
          className={`flex w-full min-w-0 flex-nowrap items-center justify-end text-left text-label font-medium leading-4 tabular-nums text-white/65 ${STATS_DOTS_WRAP}`}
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
          {/* TASK-3613: the day shows whenever the row has room; narrow rows show the compact "12/19 10:15 PM"; the model label truncates to make room. */}
          {timestamp && <span className="shrink-0 whitespace-nowrap @min-[34rem]/stats:hidden" title={timestamp.full}>{timestamp.compact}</span>}
          {timestamp && <span className="hidden shrink-0 whitespace-nowrap @min-[34rem]/stats:inline" title={timestamp.full}>{timestamp.withDay}</span>}
          {durationLabel && <span className="hidden shrink-0 whitespace-nowrap @min-[28.5rem]/stats:inline" title="Prompt to reply" aria-label={`Duration: ${durationLabel}`}>{durationLabel}</span>}
          {ctxTokens > 0 && (
            <span
              className={`shrink-0 whitespace-nowrap ${contextFillTone(ctxPct)}`}
              aria-label={`Context: ${fmtTokens(ctxTokens)} tokens${ctxPct != null ? `, ${Math.round(ctxPct)} percent` : ""}`}
              title={`Context: ${ctxTokens.toLocaleString()} tokens${usage?.context_window ? ` of ${usage.context_window.toLocaleString()}` : ""}${ctxPct != null ? ` (${Math.round(ctxPct)}%)` : ""}`}
            >
              <span className={STATS_PROVIDER_NAME_INLINE}>context </span>{fmtTokens(ctxTokens)}{ctxPct != null && <span className={STATS_CONTEXT_PCT_INLINE}>, {Math.round(ctxPct)}%</span>}
            </span>
          )}
          {ctxTokens <= 0 && hasCacheTtl && <span className="shrink-0">Cache TTL</span>}
          {usage && <CostValue usage={usage} selectedBot={selectedBot} model={model} />}
          </button>
          <ProviderQuota model={model} modelLabel={modelLabel} selectedBot={selectedBot} provider={provider} boundsRef={barRef}
            live={liveQuota} snapshot={quotaSnapshot} running={live} userMessageId={userMessageId} />
        </div>
      </div>
      {usage && interactive && (
        <AnchoredPopover
          open={open}
          onClose={() => setOpen(false)}
          anchorRef={metricsRef}
          boundsRef={barRef}
          direction="above"
          align="center"
          shieldOutsideClicks
          offset={8}
          className="z-[100]"
        >
          <div className={USAGE_PANEL_CLASS}>
            {liveQuota && <PromptCacheLine botId={selectedBot} className="text-caption text-white/70" />}
            <TurnUsageDetails usage={usage} selectedBot={selectedBot} model={model} />
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

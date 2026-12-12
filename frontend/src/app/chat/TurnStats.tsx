"use client";

/**
 * Completed-turn metrics on the left; provider and current quota on the right.
 * Both groups stay on one line; optional details appear as space permits.
 * Each group is its own tap target and opens its own panel above itself:
 * metrics → this turn's token/cost breakdown, provider → current plan windows.
 */
import React, { useRef, useState } from "react";
import { Wrench } from "lucide-react";
import AnchoredPopover from "../AnchoredPopover";
import { TurnUsageDetails, USAGE_PANEL_CLASS } from "./ContextPill";
import { ProviderQuota } from "./ProviderQuota";
import {
  STATS_GROUP_BUTTON,
  STATS_GROUP_OPEN,
  STATS_METRICS_ROW,
  STATS_WIDE_INLINE_FLEX,
} from "./turnStatsLayout";
import { fmtCost, useTurnCost } from "./useTurnCost";
import {
  cacheHitPercent,
  contextFillTone,
  contextPercent,
  contextTokens,
  fmtTokens,
  normalizeContextUsage,
} from "./usage/contextUsage";
import { useTurnProvider } from "./usage/turnProvider";
import { DEFAULT_SHOW_CHAT_MODEL, SHOW_CHAT_MODEL_KEY, visibleModelSlug } from "./modelLabel";
import { usePreference } from "@/lib/preferences";
import type { ToolActivityCall } from "./activity/agentActivity";
import type { QuotaSnapshot, TokenUsage } from "./messageTypes";
import { hasContextEnrichment } from "./usage/contextBreakdown";
import { useLiveTurnUsageForMessage } from "./usage/liveTurnUsage";
import { parsePromptCache } from "./usage/promptCache";
import CacheAgeTimer from "./CacheAgeTimer";

/** Tools a turn called itself — sub-agent children roll up under their parent. */
export function topLevelToolCount(calls: readonly ToolActivityCall[] | null | undefined): number {
  return calls?.filter((call) => !call.parentToolUseId).length ?? 0;
}

/** Historical share only: a cache hit does not prove a live reuse window. */
function CacheValue({ usage }: { usage: TokenUsage }) {
  const hit = cacheHitPercent(usage);
  if (hit == null) return null;
  const percent = Math.round(hit);
  return (
    <span className="text-white/50" title={`${percent}% of this turn's context read from cache`}>
      {percent}% cached
    </span>
  );
}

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
  cacheUntilMs = null,
  liveQuota = true,
  quotaSnapshot = null,
  selectedBot,
  userMessageId,
  toolCount,
  live = false,
}: {
  /** The reply is still running: always render the bar to reserve its height. */
  live?: boolean;
  /** False on older turns: render the stored quota snapshot, not live quota. */
  liveQuota?: boolean;
  quotaSnapshot?: QuotaSnapshot | null;
  /** The turn's catalog ref — slug, provider and costing derive from it. */
  model: string | null;
  durationLabel: string;
  usage: TokenUsage | null;
  /** Latest turn only: end of its prompt-cache window from the recorded TTL. */
  cacheUntilMs?: number | null;
  selectedBot: string;
  /** Assistant row's triggering user UUID for the post-DONE CLI update. */
  userMessageId?: string;
  toolCount: number;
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
  if (!live && !modelLabel && !provider && !durationLabel && !interactive) return null;

  return (
    <>
      <div className="@container/stats w-full min-w-0">
        <div
          ref={barRef}
          data-turn-stats
          className="flex w-full min-w-0 flex-nowrap items-center gap-x-1 rounded-lg border border-white/[0.06] px-1 py-0 text-left font-mono text-caption leading-4 tabular-nums text-white/65 @min-[48rem]/stats:text-caption"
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
            className={`${STATS_GROUP_BUTTON} gap-x-1.5 @min-[48rem]/stats:gap-x-2.5 ${STATS_METRICS_ROW} ${open ? STATS_GROUP_OPEN : ""}`}
          >
          {ctxTokens > 0 && (
            <span
              className="shrink-0 whitespace-nowrap text-cyan-200/90"
              aria-label={`Context: ${fmtTokens(ctxTokens)} tokens${ctxPct != null ? `, ${Math.round(ctxPct)} percent` : ""}`}
              title={`Context: ${ctxTokens.toLocaleString()} tokens${usage?.context_window ? ` of ${usage.context_window.toLocaleString()}` : ""}`}
            >
              {fmtTokens(ctxTokens)}
              {ctxPct != null && <span className={`ml-1.5 ${contextFillTone(ctxPct)}`}>{Math.round(ctxPct)}%</span>}
            </span>
          )}
          {ctxTokens <= 0 && hasCacheTtl && <span className="shrink-0">Cache TTL</span>}
          {durationLabel && <span className="shrink-0 whitespace-nowrap" title="Prompt to reply" aria-label={`Duration: ${durationLabel}`}>{durationLabel}</span>}
          {cacheUntilMs != null && <CacheAgeTimer untilMs={cacheUntilMs} divider={false} />}
          {usage && <CostValue usage={usage} selectedBot={selectedBot} model={model} />}
          {usage && ctxTokens > 0 && (
            <span className="hidden shrink-0 whitespace-nowrap @min-[48rem]/stats:inline">
              <CacheValue usage={usage} />
            </span>
          )}
          {toolCount > 0 && (
            <span className={`${STATS_WIDE_INLINE_FLEX} shrink-0 items-center gap-1 whitespace-nowrap text-white/50`} title={`${toolCount} tool calls`} aria-label={`${toolCount} tool calls`}>
              <Wrench className="h-3 w-3" aria-hidden="true" />{toolCount}
            </span>
          )}
          </button>
          <ProviderQuota model={model} modelLabel={modelLabel} selectedBot={selectedBot} provider={provider} boundsRef={barRef}
            live={liveQuota} snapshot={quotaSnapshot} />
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
            <TurnUsageDetails usage={usage} selectedBot={selectedBot} model={model} />
          </div>
        </AnchoredPopover>
      )}
    </>
  );
}

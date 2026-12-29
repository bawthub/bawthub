"use client";

import { isClaudeAccountId, splitNumbered } from "@/app/providers/useProviders";
import React, { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Layers } from "lucide-react";
import ProviderBalanceControl from "@/app/providers/ProviderBalanceControl";
import type { Message } from "./useChatStore";
import { balanceWithheld, canSetManualBalance, providerReportedTotal, reportName, useUsage, type ProviderUsage, type UsageLimit } from "./useUsage";
import { useInactiveUsageProviders } from "@/app/providers/useInactiveUsageProviders";
import ProviderIcon from "../models/ProviderIcon";
import { isLocalAccess, isOllamaCloudModel } from "../models/modelProviders";
import ClaudeUsageReconnect from "./ClaudeUsageReconnect";
import { useBotModel } from "./useBotModel";
import { useTurnCost, fmtCost } from "./useTurnCost";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { formatCompactContext } from "./composerStatusFormat";
import {
  contextPercent,
  contextTokens as ctxTotal,
  normalizeContextUsage,
  isEstimatedContext,
  contextUsageLabel,
  reasoningShare,
} from "./usage/contextUsage";
import { modelSlug } from "./modelLabel";
import { parseTurnRequestTotals, TOTALS_ONLY_STATUS } from "./usage/turnUsageEvent";
import { parsePromptCache } from "./usage/promptCache";
import CacheAgeTimer from "./CacheAgeTimer";
import { formatUsd, uncountedTurns, usageAccessPath } from "./usage/providerQuota";
import { useTurnProvider } from "./usage/turnProvider";
import ContextBreakdownDetails from "./usage/ContextBreakdownDetails";
import { exceedsPricingThreshold, pricingThresholdNote, usePricingThreshold } from "./usage/longContextPricing";
import type { TurnAccessPath, TurnRequestTotals } from "./messageTypes";
import { formatTokens as fmt } from "@/lib/format";
import { emitAppEvent } from "@/lib/appEvents";
import { busyClick } from "@/lib/pressFeedback";

type Usage = NonNullable<Message["tokenUsage"]>;

/* ------------------------------- helpers -------------------------------- */

function relReset(ts: number | null): string {
  if (!ts) return "";
  const ms = ts * 1000 - Date.now();
  if (ms <= 0) return "now";
  const mins = Math.floor(ms / 60000);
  const hrs = Math.floor(mins / 60);
  const days = Math.floor(hrs / 24);
  if (days >= 1) return `in ${days}d ${hrs % 24}h`;
  if (hrs >= 1) return `in ${hrs}h ${mins % 60}m`;
  return `in ${Math.max(1, mins)}m`;
}

/** Absolute wall-clock reset time — the headline. Same-day shows just the
 *  time; multi-day shows weekday + time so weekly windows aren't ambiguous. */
function absReset(ts: number | null): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return time;
  const day = d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  return `${day}, ${time}`;
}

function limitColor(pct: number | null, severity: string | null): string {
  const p = pct ?? 0;
  if (severity === "critical" || p >= 90) return "bg-red-400/70";
  if (p >= 65) return "bg-yellow-400/70";
  return "bg-cyan-400/60";
}

function statusNote(s: ProviderUsage): string {
  switch (s.status) {
    case "stale":
      return "Usage credential expired.";
    case "usage_stale":
      return "Usage data is temporarily stale — showing cached values.";
    case "unauthorized":
      return "Usage credential not configured.";
    case "rate_limited":
      return "Rate-limited upstream — showing last cached values.";
    case "error":
      return "Couldn't reach the usage service.";
    default:
      return "";
  }
}

/** True when this provider is pay-per-token API (no plan windows to show). */
function isApiOnlyUsage(data: ProviderUsage | null): boolean {
  if (!data) return false;
  if (data.provider === "xai" || data.provider === "grok") return true;
  // Generic: ok + empty limits = nothing useful in the subscription section.
  return (
    data.status === "ok" &&
    data.available &&
    (data.limits?.length ?? 0) === 0
  );
}

/* ------------------------------ popover panel ---------------------------- */

function LimitRow({ l }: { l: UsageLimit }): React.ReactElement {
  const pct = l.used_pct ?? 0;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-caption">
        <span className="flex items-center gap-1.5 text-white/80">
          {l.label}
          {l.active && (
            <span className="rounded border border-cyan-400/30 px-1 text-caption uppercase tracking-wide text-cyan-300/70">
              active
            </span>
          )}
        </span>
        <span className="font-mono tabular-nums text-white/90">{pct.toFixed(0)}%</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
        <div
          className={`h-full ${limitColor(l.used_pct, l.severity)}`}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
      {l.resets_at != null && (
        <div className="flex items-baseline gap-1.5 text-caption">
          <span className="text-white/40">resets</span>
          <span className="font-mono tabular-nums font-medium text-white/85">
            {absReset(l.resets_at)}
          </span>
          <span className="text-white/35">{relReset(l.resets_at)}</span>
        </div>
      )}
    </div>
  );
}

/** Shell shared by every usage panel (combined composer popover and the split banner panels). */
export const USAGE_PANEL_CLASS =
  "pointer-events-auto z-40 w-72 max-w-[calc(100vw-2rem)] space-y-3 rounded-2xl border border-white/15 bg-slate-900/95 p-3 shadow-xl backdrop-blur-md";

/** Route a historical turn by its frozen path, never by its model vendor. */
function useTurnProviderUsage(
  selectedBot: string, model: string | null | undefined,
  frozen?: TurnAccessPath | null, accessPathOverride?: string | null,
) {
  // Only a turn with no recorded model asks the turn log (TASK-3179).
  const botLatestModel = useBotModel(model ? null : selectedBot);
  const turnModel = model ?? botLatestModel;
  const accessPath = accessPathOverride ?? usageAccessPath(model, frozen?.key);
  const turnProvider = useTurnProvider(model, frozen);
  const usage = useUsage(selectedBot, null, accessPath);
  const { inactive } = useInactiveUsageProviders();
  const data = usage.data;
  return {
    ...usage,
    turnModel,
    hidden: inactive.has(data?.provider ?? ""),
    iconProvider: turnProvider?.vendor ?? data?.provider ?? null,
    apiOnly: isApiOnlyUsage(data),
    /** Runs on the user's own hardware, so there is no account to report on. */
    local: !isOllamaCloudModel(turnModel) &&
      (turnProvider?.vendor === "local" || isLocalAccess({ key: accessPath ?? data?.access_path_key })),
  };
}

/** Sums across every upstream request this turn; the rows above are the final request only. */
function TurnRequestTotalsDetails({ totals }: { totals: TurnRequestTotals | null }): React.ReactElement | null {
  if (!totals) return null;
  const hit = totals.input_tokens > 0 ? (totals.cache_read_tokens / totals.input_tokens) * 100 : null;
  const rows: Array<[string, string]> = [
    ["Requests", totals.requests_with_cache_read != null
      ? `${totals.requests.toLocaleString()} (${totals.requests_with_cache_read.toLocaleString()} cached)`
      : totals.requests.toLocaleString()],
    ["Total input", totals.input_tokens.toLocaleString()],
    ["Cached", totals.cache_read_tokens.toLocaleString()],
    ["Cache hit rate", hit != null ? `${hit.toFixed(0)}%` : "—"],
  ];
  return (
    <div className="space-y-1.5 border-t border-white/10 pt-1.5">
      <div className="text-caption text-white/80">Turn totals · all requests</div>
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between text-caption">
          <span className="text-white/45">{label}</span>
          <span className="font-mono tabular-nums text-white/70">{value}</span>
        </div>
      ))}
    </div>
  );
}

/** This turn's measured context breakdown and cost — frozen per turn. */
export function TurnUsageDetails({ usage, selectedBot, model }: {
  usage: Usage;
  selectedBot: string;
  model?: string | null;
}): React.ReactElement {
  const normalizedUsage = normalizeContextUsage(usage);
  const cost = useTurnCost(normalizedUsage, selectedBot, model);
  const totalIn = ctxTotal(normalizedUsage);
  const pct = contextPercent(normalizedUsage);
  const synthetic = isEstimatedContext(normalizedUsage) || normalizedUsage.usage_status === "reset";
  // Cancelled/errored before final-request usage: totals only, context unknown.
  const totalsOnly = normalizedUsage.usage_status === TOTALS_ONLY_STATUS;
  const turnProvider = useTurnProvider(model, normalizedUsage.access_path);
  // Only Anthropic bills cache writes; a zero row on another vendor's turn
  // reads as a measurement it never made. Unknown vendors keep the row.
  const showCacheWrite = normalizedUsage.cache_creation_tokens > 0
    || turnProvider == null || turnProvider.vendor === "anthropic";
  const rows: Array<[string, number]> = synthetic || totalsOnly ? [] : [
    ["Fresh input", normalizedUsage.input_tokens],
    ["Cache read", normalizedUsage.cache_read_tokens],
    ...(showCacheWrite ? [["Cache write", normalizedUsage.cache_creation_tokens] as [string, number]] : []),
    ["Output", normalizedUsage.output_tokens],
  ];
  const reasoning = reasoningShare(normalizedUsage);
  const promptCache = parsePromptCache(normalizedUsage.prompt_cache);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-caption">
        <span className="text-white/80">{contextUsageLabel(normalizedUsage)}</span>
        {!totalsOnly && <span className="font-mono tabular-nums text-cyan-300/90">
          {fmt(totalIn)}
          {pct != null ? ` · ${pct.toFixed(0)}%` : ""}
        </span>}
      </div>
      {rows.length > 0 && normalizedUsage.turn_request_totals ? <div className="text-caption text-white/45">Last request</div> : null}
      {rows.map(([label, n]) => (
        <div key={label} className="flex items-center justify-between text-caption">
          <span className="text-white/45">{label}</span>
          <span className="font-mono tabular-nums text-white/70">{n.toLocaleString()}</span>
        </div>
      ))}
      {rows.length > 0 && reasoning && (
        <div className="flex items-center justify-between text-caption" title={reasoning.exact
          ? "Reasoning tokens reported by the provider, for the whole turn."
          : "Estimated: output minus visible text and tool calls, for the whole turn."}>
          <span className="text-white/45">
            Reasoning <span className="text-white/35">{reasoning.exact ? "exact" : "est."}</span>
          </span>
          <span className="font-mono tabular-nums text-white/70">
            {reasoning.tokens.toLocaleString()} · {reasoning.pct.toFixed(0)}%
          </span>
        </div>
      )}
      {!synthetic && promptCache && (
        <div className="space-y-0.5 text-caption text-white/70">
          <div>SDK cache TTL: {promptCache.ttl === "unset" ? "Not set" :
            promptCache.ttl === "not_applicable" ? "Not applicable on this route" : promptCache.ttl}</div>
          {promptCache.estimateMs != null && (
            <div>
              Observed write: estimated reuse until {new Date(promptCache.estimateMs).toLocaleString()}.
              This does not show the session’s current cache state.
            </div>
          )}
        </div>
      )}
      {!synthetic && <TurnRequestTotalsDetails totals={parseTurnRequestTotals(normalizedUsage.turn_request_totals)} />}
      {synthetic && <p className="text-caption leading-relaxed text-white/60">{isEstimatedContext(normalizedUsage)
        ? "Estimated from restored messages, not a model measurement. Full context and cache usage appear after the model reports them."
        : "A fresh session. No model usage has been reported yet."}</p>}
      {!synthetic && !totalsOnly && <ContextBreakdownDetails usage={normalizedUsage} />}
      {!synthetic && !totalsOnly && cost.usd != null && (
        <div className="flex items-center justify-between text-caption">
          <span className="text-white/45">Cost{cost.estimated ? " (est.)" : ""}</span>
          <span className="font-mono tabular-nums text-white/70">{fmtCost(cost.usd)}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Current subscription/plan windows for the turn's provider. Shares the quota
 * query with completed-turn banners (two-minute freshness, no polling); manual
 * refresh bypasses the server cache and updates every consumer.
 * `withIcon` puts the brand mark on the heading when no model header sits above it.
 */
export function ProviderUsageDetails({ selectedBot, model, accessPath, frozen, withIcon = false }: {
  selectedBot: string;
  model?: string | null;
  accessPath?: string | null;
  frozen?: TurnAccessPath | null;
  withIcon?: boolean;
}): React.ReactElement | null {
  const { data, loading, error, refresh, hidden, apiOnly, iconProvider, local } = useTurnProviderUsage(selectedBot, model, frozen, accessPath);
  const isAdmin = useIsAdmin();
  const queryClient = useQueryClient();
  async function onBalanceSaved() {
    const current = await refresh({ afterWrite: true });
    if (!current?.balance) throw new Error("Balance saved, but current credit could not be refreshed.");
    void queryClient.invalidateQueries({ queryKey: ["provider-usage"] });
    emitAppEvent("app:provider-balance-saved");
  }
  // Nothing to report is not a fault: one plain line, no warning and nothing to refresh.
  if (local || data?.status === "not_implemented") {
    return (
      <div className="flex items-center gap-2 text-caption leading-snug text-white/80">
        {withIcon && <ProviderIcon provider={local ? "local" : iconProvider} className="h-4 w-4 shrink-0 text-white/90" />}
        <p>{local ? "Runs free on your own hardware." : "No account usage to show for this model."}</p>
      </div>
    );
  }
  if (hidden) return null;
  if (apiOnly && data?.kind !== "spend" && data?.kind !== "balance") {
    return withIcon ? <div className="text-caption text-white/45">Pay-per-token API — balance needs the llm-bawt update.</div> : null;
  }
  const note = data ? statusNote(data) : "";
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-caption font-medium text-white/80">
          {withIcon && <ProviderIcon provider={iconProvider} className="h-4 w-4 shrink-0 text-white/90" />}
          <span className="truncate">{data?.provider === "unavailable" ? "Account" : data ? reportName(data) : "Account"} {data?.kind === "spend" || data?.kind === "balance" ? "balance" : "usage"}</span>
        </span>
        <button
          type="button"
          onClick={(event) => busyClick(event, () => refresh())}
          className="shrink-0 rounded px-2 py-1 text-caption text-white/60 transition-colors hover:text-white/90 focus-visible:outline-2 focus-visible:outline-cyan-300"
        >
          {loading ? "…" : "refresh"}
        </button>
      </div>
      {error && <div className="text-caption text-red-400/80">{error}</div>}
      {data?.error && <div className="text-caption text-amber-300/90">{data.error}</div>}
      {note && <div className="text-caption text-amber-400/80">{note}</div>}
      {(data?.status === "stale" || data?.status === "unauthorized") && isClaudeAccountId(data?.provider) && (
        <ClaudeUsageReconnect providerId={data?.provider} onReconnected={() => void refresh()} />
      )}
      {(data?.status === "stale" || data?.status === "unauthorized") && !isClaudeAccountId(data?.provider) && (
        <a
          href={splitNumbered(data?.provider ?? "").base === "anthropic_api" ? "/settings/models" : "/ops/limits"}
          className="inline-block text-caption font-medium leading-snug text-cyan-300/80 underline-offset-2 hover:underline"
        >
          {splitNumbered(data?.provider ?? "").base === "anthropic_api" ? "Connect usage reporting key" : `Reconnect ${data?.provider === "codex" ? "ChatGPT" : "provider"}`} →
        </a>
      )}
      {data?.kind === "spend" || data?.kind === "balance" ? <>
        {data.balance ? <div className="space-y-1 font-mono text-caption tabular-nums text-white/85">
          <div className="flex justify-between gap-3"><span className="font-sans text-white/60">API credit left</span><span>{uncountedTurns(data.balance) > 0 ? "≈ " : ""}{formatUsd(data.balance.remaining_usd)}</span></div>
          {data.balance.source === "provider_reported"
            ? providerReportedTotal(data.balance) != null ? <>
              <div className="flex justify-between gap-3"><span className="font-sans text-white/60">Total credit</span><span>{formatUsd(data.balance.amount_usd ?? 0)}</span></div>
              <div className="flex justify-between gap-3"><span className="font-sans text-white/60">Used</span><span>{formatUsd(data.balance.used_usd ?? 0)}</span></div>
              <p className="font-sans text-caption leading-snug text-white/60">Reported by the provider for the whole account.</p>
            </> : <p className="font-sans text-caption leading-snug text-white/60">Reported by the provider; original deposit and account-wide charges are unknown.</p>
            : <>
              <div className="flex justify-between gap-3"><span className="font-sans text-white/60">Since balance set</span><span>−{formatUsd(data.balance.used_usd ?? 0)}</span></div>
              <p className="font-sans text-caption leading-snug text-white/60">From {formatUsd(data.balance.amount_usd ?? 0)} set {new Date((data.balance.as_of ?? 0) * 1000).toLocaleString()}; subtracts this app’s recorded API turns, not account-wide charges.</p>
            </>}
        </div> : data.error ? <p className="text-caption text-amber-300">API balance unavailable.</p>
          : balanceWithheld(data, isAdmin) ? <p className="text-caption text-white/60">Only an admin can see this balance.</p>
          : data.balance_supported ? <div>
              {!canSetManualBalance(data) && data.manual_balance_supported !== false &&
                <p className="text-caption text-amber-300">API balance needs the llm-bawt update.</p>}
              {(canSetManualBalance(data) || data.manual_balance_supported === false) &&
                <ProviderBalanceControl provider={data} compact focusOnMount={withIcon} onSaved={onBalanceSaved} />}
              <a href={`/ops/limits#balance-${encodeURIComponent(data.provider)}`}
                className="mt-3 inline-flex min-h-11 items-center text-caption text-cyan-300 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-cyan-300">
                Manage balance in Limits →
              </a>
            </div>
          : <p className="text-caption text-amber-300">API balance needs the llm-bawt update.</p>}
        {data.balance_supported && data.spend && <>
          <div className="space-y-1.5 font-mono text-caption tabular-nums text-white/75">
            {([["Today", data.spend.today_usd], ["7 days", data.spend.seven_day_usd], ["This month", data.spend.month_usd]] as const).map(([label, usd]) => (
              <div key={label} className="flex justify-between gap-3"><span className="font-sans text-white/60">{label} spent</span><span>{formatUsd(usd)}</span></div>
            ))}
          </div>
          <p className="text-caption leading-snug text-white/60">{data.spend.source === "anthropic_reported" ? "Anthropic-reported organization spend, in UTC daily buckets (not used to debit the balance)" : "Estimated spend from this app’s verified API turns since the connection or balance anchor"}. Not a provider-reported credit balance.</p>
        </>}
      </> : <>
        {data?.limits?.map((l) => <LimitRow key={l.id} l={l} />)}
        {!error && !loading && (data?.limits?.length ?? 0) === 0 && !note && (
          <div className="text-caption text-white/40">No usage data.</div>
        )}
      </>}
      {data?.fetched_at != null && <div className="text-caption text-white/45">Fetched {new Date(data.fetched_at * 1000).toLocaleString()}{data.cached ? " · cached" : ""}</div>}
    </div>
  );
}

/**
 * The composer pill's combined click-popover: model header, this turn's context
 * breakdown, then current plan usage. Mounted ONLY while open.
 */
export function UsagePopover({
  usage,
  selectedBot,
  model,
  className,
  summary,
}: {
  usage: Usage;
  selectedBot: string;
  /** Model that ran this turn (exact); null falls back to bot latest. */
  model?: string | null;
  className: string;
  /** Lines shown above the model header (the context ring's size summary). */
  summary?: React.ReactNode;
}): React.ReactElement {
  const { turnModel, data, iconProvider, hidden, apiOnly } = useTurnProviderUsage(selectedBot, model, usage.access_path);
  const turnSlug = modelSlug(turnModel);
  const showAccountUsage = !hidden && (!apiOnly || data?.kind === "spend" || data?.kind === "balance");
  return (
    <div className={`${USAGE_PANEL_CLASS} ${className}`}>
      {summary}
      <div className="flex items-center gap-2.5 border-b border-white/10 pb-2.5">
        <ProviderIcon provider={iconProvider} className="h-6 w-6 shrink-0 text-white/90" />
        <span className="truncate text-title font-semibold leading-tight text-white/95">
          {turnSlug || data?.display_name || "Usage"}
        </span>
      </div>
      <TurnUsageDetails usage={usage} selectedBot={selectedBot} model={model} />
      {showAccountUsage && (
        <>
          <div className="border-t border-white/10" />
          <ProviderUsageDetails selectedBot={selectedBot} model={model} frozen={usage.access_path} />
        </>
      )}
    </div>
  );
}

/* -------------------------------- component ------------------------------ */

/**
 * Per-response context-size pill, mounted in the lower-right of an assistant
 * turn's footer. The face shows ONE number: the tokens shipped to the model on
 * that turn (fresh input + cache reads + cache writes). Click opens the usage
 * popover (turn breakdown + plan usage). Plan/percent live in the popover only,
 * never on the face.
 */
function ContextPill({
  usage,
  selectedBot,
  model,
  cacheUntilMs,
  renderStatus,
  showCostOnFace = true,
  compact = false,
}: {
  usage: Usage;
  selectedBot: string;
  /** Model that ran this specific turn (exact); null falls back to bot latest. */
  model?: string | null;
  /** End of the latest turn's prompt-cache window (recorded TTL); null hides the countdown. */
  cacheUntilMs?: number | null;
  /** Active-turn status; receives the cache countdown to show when no turn is running. */
  renderStatus?: (cacheStatus: React.ReactNode) => React.ReactNode;
  /** Cost remains available in the expanded usage popover when hidden here. */
  showCostOnFace?: boolean;
  /** Composer mobile face: one button's width, context above active turn time. */
  compact?: boolean;
}): React.ReactElement | null {
  const normalizedUsage = normalizeContextUsage(usage);
  const estimated = isEstimatedContext(normalizedUsage);
  const contextLabel = estimated ? "Estimated restored context" : "Context";
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);

  const totalIn = ctxTotal(normalizedUsage);
  const cost = useTurnCost(normalizedUsage, selectedBot, model);
  const pricingThreshold = usePricingThreshold(model);
  const overPricing = pricingThreshold != null && exceedsPricingThreshold(totalIn, pricingThreshold);
  const pricingNote = overPricing ? pricingThresholdNote(pricingThreshold) : null;
  const faceTitle = `${contextLabel}: ${totalIn.toLocaleString()} tokens${pricingNote ? `. ${pricingNote}` : ""}`;
  const cacheStatus = !estimated && cacheUntilMs != null ? <CacheAgeTimer untilMs={cacheUntilMs} /> : null;
  if (totalIn <= 0) return compact && renderStatus ? <>{renderStatus(null)}</> : null;

  if (compact) {
    return (
      <>
        <button
          ref={anchorRef}
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-label={`${faceTitle}. Show usage details`}
          aria-expanded={open}
          title={faceTitle}
          className="flex flex-col items-center justify-center rounded-md border border-white/5 bg-transparent px-0.5 py-0.5 font-mono text-caption leading-[14px] tabular-nums text-white/75 transition-colors hover:bg-white/5 has-[[role=timer]]:bg-[linear-gradient(to_top,rgba(34,211,238,0.14),transparent_70%)] focus-visible:outline-2 focus-visible:outline-cyan-300"
        >
          <span className={`text-caption ${overPricing ? "text-red-400" : "text-white/60"}`}>{estimated ? "~" : ""}{formatCompactContext(totalIn)}{overPricing ? "$" : ""}</span>
          {renderStatus?.(null)}
        </button>
        <AnchoredPopover
          open={open}
          onClose={() => setOpen(false)}
          anchorRef={anchorRef}
          direction="above"
          shieldOutsideClicks
          align="right"
          offset={8}
        >
          <UsagePopover usage={normalizedUsage} selectedBot={selectedBot} model={model} className="" />
        </AnchoredPopover>
      </>
    );
  }

  return (
    <div className="relative shrink-0">
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={pricingNote ? `${pricingNote} — click for usage` : `${contextLabel} — click for usage`}
        className="flex items-center gap-1.5 rounded-md border border-white/5 bg-transparent px-2 py-0.5 transition-colors hover:bg-white/5"
      >
        <Layers className={`h-3.5 w-3.5 ${overPricing ? "text-red-400" : "text-cyan-400/70"}`} />
        <span className={`text-label font-mono tabular-nums ${overPricing ? "text-red-400" : "text-white/75"}`}>
          {estimated ? "~" : ""}{fmt(totalIn)}
        </span>
        {overPricing ? (
          <span className="rounded bg-red-500/15 px-1 text-caption font-medium text-red-300" aria-label={pricingNote ?? undefined}>
            long $
          </span>
        ) : null}
        {!estimated && showCostOnFace && cost.usd != null && (
          <span
            className="text-label font-mono tabular-nums text-emerald-300/75"
            title={
              cost.estimated
                ? "Estimated from model pricing"
                : "Recorded turn cost"
            }
          >
            {fmtCost(cost.usd)}
            {cost.estimated ? "*" : ""}
          </span>
        )}
        {renderStatus ? renderStatus(cacheStatus) : cacheStatus}
      </button>
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        direction="above"
        align="right"
        offset={8}
        shieldOutsideClicks
      >
        <UsagePopover usage={normalizedUsage} selectedBot={selectedBot} model={model} className="" />
      </AnchoredPopover>
    </div>
  );
}

export default React.memo(ContextPill);

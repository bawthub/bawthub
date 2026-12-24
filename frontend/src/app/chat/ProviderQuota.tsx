import React, { useRef, useState, type RefObject } from "react";
import { useInactiveUsageProviders } from "@/app/providers/useInactiveUsageProviders";
import AnchoredPopover from "../AnchoredPopover";
import { ProviderUsageDetails, USAGE_PANEL_CLASS } from "./ContextPill";
import ProviderIcon from "./ProviderIcon";
import { useChatStore } from "./useChatStore";
import { canSetManualBalance, providerReportedTotal, useUsage, type ProviderUsage, type UsageLimit } from "./useUsage";
import type { QuotaSnapshot } from "./messageTypes";
import { bannerQuotas, quotaWindowWord, formatUsd, uncountedTurnsNote, usageAccessPath } from "./usage/providerQuota";
import type { TurnProvider } from "./usage/turnProvider";
import { STATS_GROUP_BUTTON, STATS_GROUP_OPEN, STATS_CONTEXT_PCT_INLINE, STATS_PROVIDER_NAME_INLINE, STATS_PROVIDER_ROUTE, STATS_PROVIDER_ROW, STATS_WIDE_INLINE, STATS_NARROW_CHROME, STATS_PROVIDER_GAP, compactStatsRoute, statsShowFrom, statsTextWidth } from "./turnStatsLayout";

type ProviderQuotaProps = {
  model: string | null;
  /** Visible model slug, or null when the show-model preference is off. */
  modelLabel: string | null;
  selectedBot: string;
  provider: TurnProvider | null;
  /** The banner the details panel stays inside. */
  boundsRef?: RefObject<HTMLElement | null>;
  /** The reply is still streaming. */
  running?: boolean;
  /** The turn's triggering user message, to tell a turn that finished in this
   * window from one loaded with the page. */
  userMessageId?: string;
  /** Width the time and tokens (then also the date) take on a narrow line, and the reader's text scale (TASK-3614). */
  tokensRoom?: number;
  metricsRoom?: number;
  textScale?: number;
};

/** Which quota windows and whether the model fit on a narrow line: the fuller window stays longest, the model goes first. */
function narrowFit(quotas: UsageLimit[], quotaText: string | null, model: string | null, tokensRoom: number, metricsRoom: number, textScale: number) {
  const words = quotas.map((q) => `${quotaWindowWord(q.window)}${Math.round(q.used_pct!)}%`);
  const main = quotas.reduce((best, q, i) => (q.used_pct! > quotas[best].used_pct! ? i : best), 0);
  const gap = (text: string) => (text ? statsTextWidth(text) + STATS_PROVIDER_GAP : 0);
  const from = (room: number) => statsShowFrom(room * textScale + STATS_NARROW_CHROME);
  const at = (room: number) => from(metricsRoom + room);
  const all = quotaText != null ? gap(quotaText) : gap(words.join(" · "));
  return { week: from(tokensRoom + gap(words[main] ?? "")), quota: quotas.map((_, i) => (i === main ? "" : at(all))), model: at(all + gap(model ?? "")) };
}

/**
 * Right-hand banner group. The newest turn reads live account quota; an older
 * turn shows only the reading stored with it (TASK-1501), never today's value.
 */
export function ProviderQuota({ live = true, snapshot = null, ...props }: ProviderQuotaProps & {
  live?: boolean;
  snapshot?: QuotaSnapshot | null;
}) {
  return live ? <LiveProviderQuota {...props} /> : <StoredProviderQuota {...props} snapshot={snapshot} />;
}

/** "week ", or "wk " where a narrow line needs the room for the token count. */
function WindowWord({ window, full }: { window: string | null | undefined; full: string }) {
  return window === "7d" ? <>w<span className={full}>ee</span>k </> : <>{quotaWindowWord(window)}</>;
}

function snapshotTime(fetchedAt: number): string {
  return new Date(fetchedAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** An older turn: its stored quota reading labeled with its time, or no quota. */
function StoredProviderQuota({ modelLabel, provider, snapshot, tokensRoom = 0, metricsRoom = 0, textScale = 1 }: ProviderQuotaProps & { snapshot: QuotaSnapshot | null }) {
  const name = provider ? `${provider.name} · ${provider.route}` : snapshot?.display_name?.split(" · ")[0];
  if (!name && !modelLabel) return null;
  const asUsage = snapshot ? { ...snapshot, available: true } as unknown as ProviderUsage : null;
  const quotas = bannerQuotas(asUsage);
  const balance = snapshot?.balance ?? null;
  const at = snapshot ? snapshotTime(snapshot.fetched_at) : null;
  const caveat = snapshot
    ? ` · cached reading from ${new Date(snapshot.fetched_at * 1000).toLocaleString()}, the last reading cached when this turn finished (it can predate the turn), so use it for trends, not exact per-turn change`
    : "";
  const pctText = (limit: UsageLimit) => `${Math.round(limit.used_pct!)}%`;
  const title = balance
    ? `Account balance at ${at}: ${formatUsd(balance.remaining_usd)} left${caveat}`
    : quotas.length
      ? `Account quota at ${at} · ${quotas.map((q) => `${q.label}: ${pctText(q)} used`).join(" · ")}${caveat}`
      : null;
  const shortModel = modelLabel?.replace(/^claude-/, "") ?? null;
  const fit = narrowFit(quotas, balance ? `API ${formatUsd(balance.remaining_usd)}` : null, shortModel, tokensRoom, metricsRoom, textScale);
  return (
    <span data-provider-quota data-quota-stored className={`${STATS_GROUP_BUTTON} gap-x-1.5 ${STATS_PROVIDER_ROW}`}>
      {name && (
        <span className="inline-flex min-w-3.5 shrink items-center gap-1.5" title={name}>
          <ProviderIcon provider={provider?.vendor ?? snapshot?.provider} className="h-3.5 w-3.5 shrink-0" />
          {provider ? <span className={STATS_PROVIDER_ROUTE}><span className={STATS_PROVIDER_NAME_INLINE}>{provider.name} </span>{compactStatsRoute(provider.route)}</span>
            : <span className={STATS_WIDE_INLINE}>{name}</span>}
        </span>
      )}
      {name && modelLabel && <span aria-hidden="true" className={`shrink-0 text-white/35 ${fit.model}`} data-stats-separator>·</span>}
      {modelLabel && (
        <span className={`min-w-8 shrink-[999] truncate ${fit.model}`} title={modelLabel}>{shortModel}</span>
      )}
      {title && (name || modelLabel) && <span aria-hidden="true" className="shrink-0 text-white/35" data-stats-separator>·</span>}
      {title && (
        <span className="shrink-0 whitespace-nowrap text-white/65" title={title} aria-label={title}>
          {balance ? <>API {formatUsd(balance.remaining_usd)}</> : quotas.map((q, i) => (
            <React.Fragment key={q.id}>
              {i > 0 && <span className={`text-white/35 ${fit.quota.find(Boolean) ?? ""}`}> · </span>}
              <span className={fit.quota[i]}><WindowWord window={q.window} full={fit.week} />{pctText(q)}</span>
            </React.Fragment>
          ))}
        </span>
      )}
    </span>
  );
}

/** The newest turn: current account quota, tap for the provider's full plan windows. */
/** turn_complete for this user message arrived in this window. */
export function turnCompletedInWindow(
  s: Pick<ReturnType<typeof useChatStore.getState>, "bots" | "turnCompletions">,
  botId: string, userMessageId: string | undefined,
): boolean {
  if (!userMessageId) return false;
  const mapping = s.bots[botId]?.turnToMessageId ?? {};
  return Object.entries(mapping).some(([turnId, messageId]) =>
    messageId === userMessageId && !!s.turnCompletions[`${botId}:${turnId}`]);
}

function LiveProviderQuota({ model, modelLabel, selectedBot, provider, boundsRef, running = false, userMessageId, tokensRoom = 0, metricsRoom = 0, textScale = 1 }: ProviderQuotaProps) {
  const accessPath = usageAccessPath(model, provider?.key);
  const { inactive } = useInactiveUsageProviders();
  // TASK-3179: a finishing turn's footer mounts before turn_complete names
  // its route; wait for it rather than reading the bot's account meanwhile.
  // A turn running or finished in this window never reads: the server's
  // provider_usage push fills even a route the cache hasn't seen yet.
  const completedHere = useChatStore((s) => turnCompletedInWindow(s, selectedBot, userMessageId));
  const { data, loading, error } = useUsage(accessPath ? selectedBot : null, null, accessPath,
    { read: !running && !completedHere });
  const hidden = inactive.has(data?.provider ?? "");
  const quotas = hidden ? [] : bannerQuotas(data);
  const isApiBalance = !hidden && (data?.kind === "balance" || data?.kind === "spend");
  const apiNeedsUpdate = error === "API balance needs the llm-bawt update." || (isApiBalance && data?.balance_supported !== true);
  const balance = isApiBalance && !apiNeedsUpdate ? data?.balance : null;
  const needsAnchor = isApiBalance && !apiNeedsUpdate && !balance && data != null && canSetManualBalance(data) && !data.error;
  const name = provider ? `${provider.name} · ${provider.route}` : data?.display_name?.split(" · ")[0];
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (!name && !modelLabel) return null;
  const canOpen = !hidden;
  const stale = !!error || (data != null && data.status !== "ok");
  const pctText = (limit: UsageLimit) => `${Math.round(limit.used_pct!)}%`;
  const lowBalance = balance != null && balance.remaining_usd <= Math.max(10, (balance.amount_usd ?? 0) * 0.1);
  const uncounted = balance ? uncountedTurnsNote(balance) : null;
  const fetched = data?.fetched_at ? new Date(data.fetched_at * 1000).toLocaleString() : "not fetched";
  const quotaTitle = apiNeedsUpdate ? "API balance needs the llm-bawt update."
    : isApiBalance
      ? balance ? balance.source === "provider_reported"
          ? providerReportedTotal(balance) != null
            ? `Provider-reported credit: ${formatUsd(balance.remaining_usd)} left of ${formatUsd(balance.amount_usd ?? 0)} · fetched ${fetched}`
            : `Provider-reported credit left · fetched ${fetched}`
          : `Estimated prepaid balance from this app's turns · anchored ${new Date((balance.as_of ?? 0) * 1000).toLocaleString()} · fetched ${fetched}`
        : data?.error || (needsAnchor ? "Open to set your API balance now" : "API balance unavailable; open to refresh")
    : quotas.length
      ? `Current account quota · ${quotas.map((q) => `${q.label}: ${pctText(q)} used`).join(" · ")}${stale ? " (cached; refresh in details)" : ""}`
      : "Current account usage unavailable";
  const shortModel = modelLabel?.replace(/^claude-/, "") ?? null;
  const quotaText = apiNeedsUpdate ? "API balance needs update"
    : isApiBalance ? balance ? `API ${uncounted ? "≈ " : ""}${formatUsd(balance.remaining_usd)}` : "API: set balance"
      : quotas.length || hidden ? null : loading ? "Usage …" : "Usage unavailable";
  const fit = narrowFit(quotas, quotaText, shortModel, tokensRoom, metricsRoom, textScale);
  return (
    <>
    <button
      ref={anchorRef}
      type="button"
      data-provider-quota
      disabled={!canOpen}
      aria-haspopup={canOpen ? "dialog" : undefined}
      aria-expanded={canOpen ? open : undefined}
      aria-label={[name, modelLabel, canOpen ? (needsAnchor ? "Set API balance" : isApiBalance ? "Show API balance" : "Show current account usage") : null].filter(Boolean).join(" · ")}
      onClick={() => setOpen((value) => !value)}
      className={`${STATS_GROUP_BUTTON} gap-x-1.5 ${STATS_PROVIDER_ROW} ${open ? STATS_GROUP_OPEN : ""}`}
    >
      {name && (
        <span className="inline-flex min-w-3.5 shrink items-center gap-1.5" title={name}>
          <ProviderIcon provider={provider?.vendor ?? data?.provider} className="h-3.5 w-3.5 shrink-0" />
          {provider ? <span className={STATS_PROVIDER_ROUTE}><span className={STATS_PROVIDER_NAME_INLINE}>{provider.name} </span>{compactStatsRoute(provider.route)}</span>
            : <span className={STATS_WIDE_INLINE}>{name}</span>}
        </span>
      )}
      {name && modelLabel && <span aria-hidden="true" className={`shrink-0 text-white/35 ${fit.model}`} data-stats-separator>·</span>}
      {modelLabel && (
        <span className={`min-w-8 shrink-[999] truncate ${fit.model}`} title={modelLabel}>{shortModel}</span>
      )}
      {!hidden && (name || modelLabel) && (isApiBalance || quotas.length > 0 || loading || error || (data && data.status !== "not_implemented" && data.status !== "ok")) && <span aria-hidden="true" className="shrink-0 text-white/35" data-stats-separator>·</span>}
      {!hidden && (isApiBalance || quotas.length > 0 || loading || error || (data && data.status !== "not_implemented" && data.status !== "ok")) && (
        <span className={`shrink-0 whitespace-nowrap ${needsAnchor ? "font-medium text-cyan-300 underline decoration-cyan-300/60 underline-offset-2" : "text-white/65"}`} title={quotaTitle} aria-label={quotaTitle}>
          {apiNeedsUpdate ? "API balance needs update" : isApiBalance ? balance ? <>
            <span>API </span>
            <span className={balance.remaining_usd <= 0 ? "text-red-300" : lowBalance ? "text-amber-300" : "text-emerald-300"}>{uncounted ? "≈ " : ""}{formatUsd(balance.remaining_usd)}</span>
            <span className={STATS_CONTEXT_PCT_INLINE}> left</span>
          </> : needsAnchor ? "API: set balance" : "API: unavailable" : quotas.length ? <>
            {quotas.map((q, i) => (
              <React.Fragment key={q.id}>
                {i > 0 && <span className={`text-white/35 ${fit.quota.find(Boolean) ?? ""}`}> · </span>}
                <span className={`${fit.quota[i]} ${stale || q.used_pct! >= 65 ? "text-amber-300/90" : ""}`}>
                  <WindowWord window={q.window} full={fit.week} />{pctText(q)}
                </span>
              </React.Fragment>
            ))}
            {stale ? "*" : ""}
          </> : loading ? "Usage …" : "Usage unavailable"}
        </span>
      )}
    </button>
    {canOpen && (
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        boundsRef={boundsRef}
        direction="above"
        align="center"
        shieldOutsideClicks
        offset={8}
        className="z-[100]"
      >
        <div className={USAGE_PANEL_CLASS}>
          {modelLabel && <div className="break-all font-mono text-caption text-white/80">{modelLabel}</div>}
          <ProviderUsageDetails selectedBot={selectedBot} model={model} accessPath={accessPath} withIcon />
          {provider && <div className="text-caption text-white/40">This turn: {provider.name} · {provider.route}</div>}
        </div>
      </AnchoredPopover>
    )}
    </>
  );
}

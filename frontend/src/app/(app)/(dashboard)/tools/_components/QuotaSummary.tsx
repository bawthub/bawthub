"use client";

import { isClaudeAccountId } from "@/app/providers/useProviders";
import clsx from "clsx";
import { AlertTriangle } from "lucide-react";
import Link from "@/lib/AppLink";
import { onAppResync } from "@/lib/appResync";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { useCallback, useEffect, useRef, useState } from "react";
import ClaudeUsageReconnect from "@/app/chat/ClaudeUsageReconnect";
import { canSetManualBalance, reportsOwnBalance, type ProviderUsage, type UsageLimit } from "@/app/chat/useUsage";
import { formatUsd, uncountedTurnsNote } from "@/app/chat/usage/providerQuota";
import BalanceCostNotice from "@/app/chat/usage/BalanceCostNotice";
import { useQuotaWarningAcknowledgment } from "@/app/chat/usage/quotaWarningDismissals";
import { mergeProviderBalance, mergeRecentBalanceUpdates } from "@/app/chat/usage/balanceEvents";
import ProviderBalanceControl from "@/app/providers/ProviderBalanceControl";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { DetailDialog } from "../settings/quotas/usageParts";
import { useInactiveUsageProviders } from "@/app/providers/useInactiveUsageProviders";
import { isUsageProblem, quotaCards, quotaLimitLabel } from "./quotaCards";
import { readCachedUsage, writeCachedUsage, type AllUsage } from "./quotaSnapshotCache";
import { onAppEvent } from "@/lib/appEvents";

/* ── Reset-time formatting — same treatment as the chat context popover
   (ContextPill): an absolute wall-clock headline + a relative "in Xh Ym". ── */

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

function statusDot(status: string, limits: UsageLimit[]): string {
  if (status === "error" || status === "unauthorized") return "bg-red-400";
  if (status === "rate_limited" || status === "stale" || status === "usage_stale") return "bg-amber-400";
  if (limits.some((limit) => limit.severity === "critical" || (limit.used_pct ?? 0) >= 90)) return "bg-red-400";
  if (limits.some((limit) => (limit.used_pct ?? 0) >= 65)) return "bg-amber-400";
  return "bg-emerald-400";
}

/** One provider card with its related windows side by side when space allows. */
export default function QuotaSummary({ className }: { className?: string }) {
  const { inactive } = useInactiveUsageProviders();
  const isAdmin = useIsAdmin();
  const [data, setData] = useState<AllUsage | null>(() => readCachedUsage()?.data ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (force: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const url = `/api/chat/proxy/v1/usage${force ? "?force=true" : ""}`;
      const res = await fetch(url, failureShownByCaller({ cache: "no-store" }));
      if (!res.ok) throw new Error(`Usage request failed (${res.status})`);
      const json = (await res.json()) as AllUsage;
      setData({ ...json, providers: json.providers.map(mergeRecentBalanceUpdates) });
      writeCachedUsage(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to fetch usage");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Persisted subscription windows may paint immediately. API balances must
    // be fetched on page open, never served from that cache or a two-minute timer.
    // Return-to-tab is an app:resync (TASK-1184), not a raw visibility listener.
    const initial = window.setTimeout(() => void load(false), 0);
    const offResync = onAppResync(() => void load(false));
    return () => {
      window.clearTimeout(initial);
      offResync();
    };
  }, [load]);

  useEffect(() => {
    return onAppEvent("app:provider-balance", (update) => {
      setData((current) => current ? {
        ...current, providers: current.providers.map((report) => mergeProviderBalance(report, update)),
      } : current);
    });
  }, []);

  const shown = quotaCards(data?.providers ?? [], inactive);

  if (!error && shown.length === 0) return null;

  return (
    <section className={clsx("rounded-xl border border-white/[0.07] bg-white/[0.02] px-4 py-3.5 backdrop-blur-md", className)}>
      <header className="mb-3 flex items-center justify-between">
        <h2 className="text-caption font-semibold uppercase tracking-[0.14em] text-white/55">
          <Link href="/ops/usage" className="rounded-sm transition-colors hover:text-white/90 focus-visible:outline-2 focus-visible:outline-cyan-300" title="View all quota details and provider settings">Quotas</Link>
        </h2>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={loading}
          className="text-caption font-medium text-white/40 transition-colors hover:text-white/70 disabled:opacity-40"
          title="Refresh quotas"
        >
          {loading ? "…" : "refresh"}
        </button>
      </header>

      {error && (
        <div className="flex items-center gap-2 text-caption text-red-300/90">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
          {error}
        </div>
      )}

      {shown.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] items-start gap-3">
          {shown.map(({ provider, limits }) => (
            <QuotaProviderCard
              key={provider.provider}
              provider={provider}
              limits={limits}
              onReconnected={() => void load(true)}
              canSetBalance={isAdmin}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function QuotaProviderCard({
  provider,
  limits,
  onReconnected,
  canSetBalance = false,
}: {
  provider: ProviderUsage;
  limits: UsageLimit[];
  onReconnected?: () => void;
  /** Whether this person may enter a balance; otherwise the card only shows it. */
  canSetBalance?: boolean;
}) {
  const acknowledgment = useQuotaWarningAcknowledgment(provider);
  // Which opening of the balance popup is on screen (0: none), so a slow save
  // from one that was closed can't close the next.
  const [opening, setOpening] = useState(0);
  const lastOpening = useRef(0);
  const manual = canSetManualBalance(provider) && !reportsOwnBalance(provider);
  const editable = manual && canSetBalance;
  const updateLabel = provider.balance || provider.error ? "Update balance" : "Set balance";
  const isProblem = isUsageProblem(provider.status);
  const claudeReconnect = isClaudeAccountId(provider.provider) &&
    (provider.status === "stale" || provider.status === "unauthorized");

  return (
    <div className="min-w-0 rounded-lg border border-white/[0.06] bg-white/[0.015] px-3 py-3">
      <div className="mb-2 flex items-center gap-2">
        <span className={clsx("h-2 w-2 shrink-0 rounded-full", statusDot(provider.status, limits))} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-label font-semibold text-white/85" title={provider.display_name}>
          {provider.display_name}
        </span>
        {isProblem && (
          <span
            className={clsx(
              "shrink-0 rounded px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wide",
              provider.status === "usage_stale" || provider.status === "rate_limited"
                ? "bg-amber-500/15 text-amber-300"
                : "bg-red-500/15 text-red-300",
            )}
          >
            {provider.status === "rate_limited"
              ? "limited"
              : provider.status === "usage_stale"
                ? "usage stale"
                : provider.status}
          </span>
        )}
      </div>
      {provider.kind === "balance" || provider.kind === "spend" ? (
        <>
        <div className="flex items-baseline justify-between gap-2 text-caption text-white/70">
          <span>API credit left</span>
          <div className="flex items-baseline gap-3">
            {/* The tap area reaches past the text, so the row keeps its height. */}
            {editable && (
              <button type="button" onClick={() => setOpening(++lastOpening.current)} aria-haspopup="dialog"
                aria-label={`${updateLabel} for ${provider.display_name}`}
                className="relative shrink-0 text-cyan-300 underline-offset-2 before:absolute before:-inset-x-2 before:-inset-y-3.5 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300">
                {provider.balance || provider.error ? "Update" : "Set balance"}
              </button>
            )}
            {provider.balance ? <span className="text-right">
                <span className="font-mono text-title font-semibold tabular-nums text-white/90">{uncountedTurnsNote(provider.balance) ? "≈ " : ""}{formatUsd(provider.balance.remaining_usd)}</span>
                {!acknowledgment.acknowledged && uncountedTurnsNote(provider.balance) && <span className="block text-amber-300/90">{uncountedTurnsNote(provider.balance)}</span>}
              </span>
              : provider.error || !manual ? <span className="text-amber-300">Unavailable</span>
                : !editable && <span className="text-white/60">Not set</span>}
          </div>
        </div>
        {provider.balance && <BalanceCostNotice balance={provider.balance} acknowledgment={acknowledgment} />}
        {opening > 0 && editable && (
          <DetailDialog key={opening} title={provider.display_name} onClose={() => setOpening(0)}>
            {/* Alone in the popup, the form needs no divider from what's above it. */}
            <div className="[&>form]:mt-0 [&>form]:border-t-0 [&>form]:pt-0">
              <ProviderBalanceControl provider={provider} focusOnMount onSaved={() => setOpening((now) => now === opening ? 0 : now)} />
            </div>
          </DetailDialog>
        )}
        </>
      ) : limits.length > 0 ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-x-4 gap-y-2">
          {limits.map((limit) => <LimitRow key={limit.id} limit={limit} />)}
        </div>
      ) : <p className="text-caption text-white/60">Usage unavailable</p>}
      {claudeReconnect && (
        <div className="mt-2">
          <ClaudeUsageReconnect providerId={provider.provider} onReconnected={onReconnected} />
        </div>
      )}
    </div>
  );
}

/* Mirrors ContextPill.LimitRow so the Tools quotas read identically to the
   chat context popover. */
function LimitRow({ limit }: { limit: UsageLimit }) {
  if (limit.id === "credit_balance" && limit.limit != null) {
    const amount = limit.unit === "USD"
      ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(limit.limit)
      : `${limit.limit.toFixed(2)} ${limit.unit ?? ""}`.trim();
    return (
      <div className="flex items-baseline justify-between gap-2 text-caption text-white/70">
        <span>{limit.label}</span>
        <span className="font-mono text-title font-semibold tabular-nums text-white/90">{amount}</span>
      </div>
    );
  }
  const pct = limit.used_pct ?? 0;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-caption">
        <span className="flex items-center gap-1.5 text-white/80">
          {quotaLimitLabel(limit)}
          {limit.active && (
            <span className="rounded border border-cyan-400/30 px-1 text-caption uppercase tracking-wide text-cyan-300/70">
              active
            </span>
          )}
        </span>
        <span className="shrink-0 font-mono tabular-nums text-white/90">{pct.toFixed(0)}% <span className="font-sans text-caption text-white/55">used</span></span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
        <div
          className={`h-full ${limitColor(limit.used_pct, limit.severity)}`}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
      {limit.resets_at != null && (
        <div className="flex items-baseline gap-1.5 text-caption">
          <span className="text-white/40">resets</span>
          <span className="font-mono tabular-nums font-medium text-white/85">{absReset(limit.resets_at)}</span>
          <span className="text-white/35">{relReset(limit.resets_at)}</span>
        </div>
      )}
    </div>
  );
}

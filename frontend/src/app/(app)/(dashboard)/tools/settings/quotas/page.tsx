"use client";

import clsx from "clsx";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Clock, Loader2, RefreshCw, Shield, Wifi, WifiOff } from "lucide-react";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import SectionHeader from "../_components/SectionHeader";
import ClaudeUsageReconnect from "@/app/chat/ClaudeUsageReconnect";
import { DeviceOauthFlow, HealthLine } from "@/app/providers/ProviderConnections";
import { isClaudeAccountId, useProviderHealth, useProviders, type ProviderHealthEntry, type ProviderDescriptor } from "@/app/providers/useProviders";
import { useInactiveUsageProviders } from "@/app/providers/useInactiveUsageProviders";
import type { UsageLimit, ProviderUsage } from "@/app/chat/useUsage";
import { balanceLeftText, formatUsd, uncountedTurns } from "@/app/chat/usage/providerQuota";
import BalanceCostNotice from "@/app/chat/usage/BalanceCostNotice";
import { useQuotaWarningAcknowledgment } from "@/app/chat/usage/quotaWarningDismissals";
import { BALANCE_CHANGED_EVENT, BALANCE_SAVED_EVENT, mergeProviderBalance, mergeRecentBalanceUpdates, type BalanceUpdate } from "@/app/chat/usage/balanceEvents";
import ProviderBalanceControl from "@/app/providers/ProviderBalanceControl";
import { formatDuration } from "../../_lib/dates";
import { UtilityUsagePanel } from "./UtilityUsagePanel";
import { ToolWastePanel } from "./ToolWastePanel";

// ── Types ──────────────────────────────────────────────────────────────

interface AllUsage {
  fetched_at: number;
  providers: ProviderUsage[];
}

// ── Helpers ────────────────────────────────────────────────────────────

/** Countdown to a reset, e.g. "2h 5m"; "now" once it has passed. */
function formatTimeUntil(unixSeconds: number): string {
  const diff = unixSeconds - Date.now() / 1000;
  return diff <= 0 ? "now" : formatDuration(diff);
}

function formatTimeAgo(unixSeconds: number): string {
  const diff = Date.now() / 1000 - unixSeconds;
  return diff < 5 ? "just now" : `${formatDuration(diff)} ago`;
}

function progressColor(pct: number, severity: string | null): string {
  if (severity === "critical") return "bg-red-500";
  if (pct >= 80) return "bg-red-500";
  if (pct >= 50) return "bg-amber-500";
  return "bg-emerald-500";
}

function progressTrackColor(pct: number, severity: string | null): string {
  if (severity === "critical") return "bg-red-500/10";
  if (pct >= 80) return "bg-red-500/10";
  if (pct >= 50) return "bg-amber-500/10";
  return "bg-emerald-500/10";
}

function statusBadge(status: string) {
  const styles: Record<string, string> = {
    ok: "bg-emerald-500/15 text-emerald-400",
    stale: "bg-amber-500/15 text-amber-400",
    usage_stale: "bg-amber-500/15 text-amber-400",
    unauthorized: "bg-red-500/15 text-red-400",
    rate_limited: "bg-amber-500/15 text-amber-400",
    not_implemented: "bg-zinc-500/15 text-zinc-400",
    error: "bg-red-500/15 text-red-400",
  };
  return styles[status] ?? "bg-zinc-500/15 text-zinc-400";
}

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    ok: "OK",
    stale: "Credential Stale",
    usage_stale: "Usage Stale",
    unauthorized: "Unauthorized",
    rate_limited: "Rate Limited",
    not_implemented: "Not Implemented",
    error: "Error",
  };
  return labels[status] ?? status;
}

// ── Sub-components ─────────────────────────────────────────────────────

function LimitRow({ limit }: { limit: UsageLimit }) {
  const pct = limit.used_pct ?? 0;
  const isActive = limit.active !== false;

  return (
    <div className={clsx("space-y-1", !isActive && "opacity-40")}>
      <div className="flex items-center justify-between text-caption">
        <span className="font-medium text-white/80">{limit.label}</span>
        <div className="flex items-center gap-2 text-caption text-white/50">
          {limit.window && (
            <span className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-caption">
              {limit.window}
            </span>
          )}
          {limit.resets_at && (
            <span className="flex items-center gap-1">
              <Clock className="h-3 w-3" />
              {formatTimeUntil(limit.resets_at)}
            </span>
          )}
          {limit.used_pct != null && (
            <span className="tabular-nums font-medium">{Math.round(limit.used_pct)}%</span>
          )}
        </div>
      </div>

      {limit.used_pct != null ? (
        <div className={clsx("h-2 w-full overflow-hidden rounded-full", progressTrackColor(pct, limit.severity))}>
          <div
            className={clsx("h-full rounded-full transition-all duration-500", progressColor(pct, limit.severity))}
            style={{ width: `${Math.min(pct, 100)}%` }}
          />
        </div>
      ) : (
        <div className="h-2 w-full rounded-full bg-white/5" />
      )}

      {!isActive && (
        <p className="text-caption text-white/30 italic">Inactive</p>
      )}
    </div>
  );
}

/** usage-provider id → connect-adapter id (for credential health lookup). */
export const USAGE_TO_ADAPTER: Record<string, string> = {
  claude: "claude",
  openai_chatgpt: "codex",
  anthropic_api: "anthropic-api",
  openai_api: "openai-api",
};

export function ProviderCard({
  provider,
  health,
  descriptor,
  onReconnected,
  onBalanceSaved,
  onDeactivate,
  deactivating,
}: {
  provider: ProviderUsage;
  health?: ProviderHealthEntry;
  descriptor?: ProviderDescriptor;
  onReconnected?: () => void;
  onBalanceSaved: () => void | Promise<void>;
  onDeactivate: () => void;
  deactivating: boolean;
}) {
  const acknowledgment = useQuotaWarningAcknowledgment(provider);
  const [showDeviceFlow, setShowDeviceFlow] = useState(false);
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);
  const connected = descriptor?.connection.connected ?? provider.available;
  // Old services may still label a connected API-key account as windows.
  // Show its balance control (disabled until the API supports it), not a
  // misleading subscription quota or an absent form.
  const apiBalance = provider.kind === "balance" || provider.kind === "spend" ||
    (connected && descriptor?.auth_methods.includes("api_key") && descriptor.category !== "search");
  const isOk = provider.status === "ok";
  const hasLimits = provider.limits.length > 0;
  // A non-critical provider check raises no reconnect warning (TASK-2104).
  const needsReconnect =
    (health?.state === "broken" || health?.state === "warning") && health.critical !== false;
  const claudeReconnect =
    isClaudeAccountId(provider.provider) &&
    (needsReconnect || provider.status === "stale" || provider.status === "unauthorized");
  const supportsDeviceOauth =
    descriptor?.auth_methods.includes("device_oauth") ?? false;

  return (
    <details open={openOverride ?? connected} onToggle={(event) => setOpenOverride(event.currentTarget.open)}
      className="group rounded-xl border border-[var(--border-default)] bg-[var(--surface-0)] backdrop-blur-sm p-4">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-cyan-300 [&::-webkit-details-marker]:hidden">
        <div className="flex items-center gap-2 min-w-0">
          {provider.available ? (
            <Wifi className="h-4 w-4 shrink-0 text-emerald-400" />
          ) : (
            <WifiOff className="h-4 w-4 shrink-0 text-red-400" />
          )}
          <h3 className="text-body font-semibold text-white truncate">
            {provider.display_name}
          </h3>
          {provider.backend && (
            <span className="text-caption text-white/30 font-mono truncate">
              {provider.backend}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {provider.cached && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-caption font-medium text-amber-400">
              cached
            </span>
          )}
          <span
            className={clsx(
              "rounded px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider",
              statusBadge(provider.status),
            )}
          >
            {statusLabel(provider.status)}
          </span>
          {apiBalance && provider.balance && <span className="whitespace-nowrap font-mono text-body tabular-nums text-emerald-300" aria-label="API credit left">
            {acknowledgment.acknowledged
              ? `≈ ${formatUsd(provider.balance.remaining_usd)} left`
              : balanceLeftText(provider.balance)}
          </span>}
          <span className="text-caption text-white/50 group-open:rotate-180" aria-hidden="true">⌄</span>
        </div>
      </summary>
      <div className="mt-3">
        <button
          type="button"
          onClick={onDeactivate}
          disabled={deactivating}
          aria-label={`Hide ${provider.display_name} quota`}
          title="Hide this provider from quota screens (inference stays enabled)"
          className="min-h-11 rounded-lg px-2 text-caption text-white/50 transition-colors hover:bg-white/10 hover:text-white/80 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40"
        >Hide</button>

      {/* Error message */}
      {provider.error && (
        <div
          className={clsx(
            "mt-3 flex items-start gap-2 rounded-lg px-3 py-2",
            provider.status === "usage_stale"
              ? "border border-amber-500/20 bg-amber-500/10"
              : "border border-red-500/20 bg-red-500/10",
          )}
        >
          <AlertTriangle
            className={clsx(
              "h-3.5 w-3.5 shrink-0 mt-0.5",
              provider.status === "usage_stale" ? "text-amber-400" : "text-red-400",
            )}
          />
          <p className={clsx("text-caption", provider.status === "usage_stale" ? "text-amber-300" : "text-red-300")}>
            {provider.error}
          </p>
        </div>
      )}

      {/* Unauthorized hint */}
      {provider.status === "unauthorized" && !provider.error && (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2">
          <Shield className="h-3.5 w-3.5 shrink-0 text-red-400 mt-0.5" />
          <p className="text-caption text-red-300">Authentication failed or API key missing</p>
        </div>
      )}

      {/* Claude usage credential re-mint */}
      {claudeReconnect && (
        <div className="mt-3">
          <ClaudeUsageReconnect providerId={provider.provider} onReconnected={onReconnected} />
        </div>
      )}

      {/* Device OAuth reconnect (codex / ChatGPT, github, etc.). Always offered:
          health can read "ok" while upstream still rejects the credential, and
          the chat credential card needs a reachable manual reconnect. */}
      {!claudeReconnect && supportsDeviceOauth && descriptor && (
        <div className="mt-3">
          {showDeviceFlow ? (
            <DeviceOauthFlow
              providerId={descriptor.id}
              onDone={() => {
                // Let "Connected." show for 2s, then refresh everything
                onReconnected?.();
                setTimeout(() => setShowDeviceFlow(false), 2000);
              }}
              onCancel={() => setShowDeviceFlow(false)}
            />
          ) : (
            <button
              type="button"
              onClick={() => setShowDeviceFlow(true)}
              className="min-h-9 rounded-md border border-cyan-400/30 bg-cyan-400/10 px-3 text-caption font-medium text-cyan-300 transition-colors hover:bg-cyan-400/20"
            >
              Reconnect
            </button>
          )}
        </div>
      )}

      {/* TASK-637: credential health — expiry countdown + refresh status */}
      {health && <HealthLine health={health} authMethod={descriptor?.connection.auth_method} />}

      {/* Limits */}
      {hasLimits && !apiBalance && (
        <div className="mt-3 space-y-3">
          {provider.limits.map((limit) => (
            <LimitRow key={limit.id} limit={limit} />
          ))}
        </div>
      )}

      {apiBalance && <div className="mt-3 space-y-1 text-caption text-white/75">
        {provider.balance ? <>
          <div className="flex justify-between gap-3 font-medium"><span>API credit left</span><span className="font-mono tabular-nums">{uncountedTurns(provider.balance) > 0 ? "≈ " : ""}{formatUsd(provider.balance.remaining_usd)}</span></div>
          {provider.balance.source === "provider_reported"
            ? provider.balance.amount_usd == null
              ? <p className="text-white/60">Provider-reported credit. Original deposit and account-wide charges are unknown.</p>
              : <p className="text-white/60">Provider-reported {formatUsd(provider.balance.amount_usd)} total credit{provider.balance.used_usd == null
                ? "; account-wide charges are not reported"
                : ` · ${formatUsd(provider.balance.used_usd)} used`}.</p>
            : <p className="text-white/60">From {formatUsd(provider.balance.amount_usd ?? 0)} as of {new Date((provider.balance.as_of ?? 0) * 1000).toLocaleString()} · minus {formatUsd(provider.balance.used_usd ?? 0)} from this app’s API turns.</p>}
          <BalanceCostNotice balance={provider.balance} acknowledgment={acknowledgment}>
            {connected && <ProviderBalanceControl provider={provider} anchorId={`balance-${provider.provider}`} onSaved={onBalanceSaved} />}
          </BalanceCostNotice>
        </> : <p className="text-white/60">{provider.error || provider.manual_balance_supported === false ? "Balance unavailable." : provider.balance_supported ? "No balance set yet." : "API balance needs the llm-bawt update."}</p>}
        {!provider.balance && connected && <ProviderBalanceControl provider={provider} anchorId={`balance-${provider.provider}`} onSaved={onBalanceSaved} />}
        {provider.balance_supported && provider.spend && <div className="space-y-1 border-t border-white/10 pt-3 text-white/60">
          <div className="flex justify-between gap-3"><span>Today spent</span><span className="font-mono tabular-nums">{formatUsd(provider.spend.today_usd)}</span></div>
          <div className="flex justify-between gap-3"><span>7 days spent</span><span className="font-mono tabular-nums">{formatUsd(provider.spend.seven_day_usd)}</span></div>
          <div className="flex justify-between gap-3"><span>This month spent</span><span className="font-mono tabular-nums">{formatUsd(provider.spend.month_usd)}</span></div>
          <p>{provider.spend.source === "anthropic_reported" ? "Provider-reported organization spend in daily buckets, separate from the balance." : "Estimated app-recorded spend, separate from the balance."}</p>
        </div>}
      </div>}

      {/* No limits */}
      {isOk && !hasLimits && !apiBalance && !provider.error && (
        <p className="mt-3 text-caption text-white/30">No usage limits reported</p>
      )}

      {/* Not implemented */}
      {provider.status === "not_implemented" && (
        <p className="mt-3 text-caption text-white/30">Usage tracking not available for this provider</p>
      )}

      {/* Fetched at */}
      {provider.fetched_at && (
        <p className="mt-3 text-caption text-white/40">
          Fetched {formatTimeAgo(provider.fetched_at)}
        </p>
      )}
      </div>
    </details>
  );
}

// ── Main page ──────────────────────────────────────────────────────────

function QuotasPage() {
  const queryClient = useQueryClient();
  const [data, setData] = useState<AllUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [visibilityError, setVisibilityError] = useState<string | null>(null);
  const [updatingProvider, setUpdatingProvider] = useState<string | null>(null);
  const focusedAnchor = useRef<string | null>(null);
  const { inactive, error: inactiveError, setInactive } = useInactiveUsageProviders();

  const updateVisibility = async (provider: string, value: boolean) => {
    setUpdatingProvider(provider);
    setVisibilityError(null);
    try {
      await setInactive(provider, value);
    } catch (e) {
      setVisibilityError(e instanceof Error ? e.message : "Could not update provider visibility");
    } finally {
      setUpdatingProvider(null);
    }
  };

  const load = useCallback(async (force: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams();
      if (force) q.set("force", "true");
      const qs = q.toString();
      const url = `/api/chat/proxy/v1/usage${qs ? `?${qs}` : ""}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`Usage request failed (${res.status})`);
      const json = (await res.json()) as AllUsage;
      setData({ ...json, providers: json.providers.map(mergeRecentBalanceUpdates) });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to fetch usage data");
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(false), 0);
    return () => clearTimeout(t);
  }, [load]);

  useEffect(() => {
    const onBalance = (event: Event) => {
      const update = (event as CustomEvent<BalanceUpdate>).detail;
      setData((current) => current ? {
        ...current, providers: current.providers.map((report) => mergeProviderBalance(report, update)),
      } : current);
    };
    const onSaved = () => void load(true);
    window.addEventListener(BALANCE_CHANGED_EVENT, onBalance);
    window.addEventListener(BALANCE_SAVED_EVENT, onSaved);
    return () => {
      window.removeEventListener(BALANCE_CHANGED_EVENT, onBalance);
      window.removeEventListener(BALANCE_SAVED_EVENT, onSaved);
    };
  }, [load]);

  const { health, refresh: refreshHealth } = useProviderHealth();
  const healthById: Record<string, ProviderHealthEntry> = {};
  for (const h of health ?? []) healthById[h.id] = h;

  const { providers: descriptors, refresh: refreshProviders } = useProviders();
  useEffect(() => {
    const focusLinkedBalance = () => {
      let hash: string;
      try { hash = decodeURIComponent(window.location.hash.slice(1)); } catch { return; }
      if (!hash.startsWith("balance-") || focusedAnchor.current === hash) return;
      const form = document.getElementById(hash);
      const input = form?.querySelector("input[type=number]");
      if (!(input instanceof HTMLInputElement)) return;
      // The acknowledged cost notice also contains the balance form.
      for (let card = form?.closest("details"); card; card = card.parentElement?.closest("details")) {
        card.open = true;
      }
      focusedAnchor.current = hash;
      requestAnimationFrame(() => {
        input.scrollIntoView({ block: "center" });
        input.focus({ preventScroll: true });
      });
    };
    focusLinkedBalance();
    const onHashChange = () => { focusedAnchor.current = null; focusLinkedBalance(); };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [data, descriptors]);
  const descriptorById: Record<string, ProviderDescriptor> = {};
  for (const d of descriptors ?? []) descriptorById[d.id] = d;

  /** Refresh everything after a reconnect — usage, health, and provider descriptors.
   *  Also fires the global event so the Home "Needs you" banner updates. */
  const handleReconnected = useCallback(() => {
    void load(true);
    void refreshHealth();
    void refreshProviders();
    window.dispatchEvent(new Event("providers:health-refresh"));
  }, [load, refreshHealth, refreshProviders]);

  const visibleProviders = data?.providers.filter((p) => !inactive.has(p.provider)) ?? [];
  const hiddenProviders = data?.providers.filter((p) => inactive.has(p.provider)) ?? [];
  const providerCount = visibleProviders.length;
  const activeLimits = visibleProviders.reduce(
    (sum, p) => sum + p.limits.filter((l) => l.active !== false).length,
    0,
  );

  // Sort: errors/rate-limited first, then by name
  const sorted = [...visibleProviders].sort((a, b) => {
        const errorOrder = (s: string) => {
          if (s === "error" || s === "unauthorized") return 0;
          if (s === "rate_limited" || s === "stale" || s === "usage_stale") return 1;
          if (s === "ok") return 2;
          return 3;
        };
        const diff = errorOrder(a.status) - errorOrder(b.status);
        if (diff !== 0) return diff;
        return a.display_name.localeCompare(b.display_name);
      });

  return (
    <>
      <SectionHeader
        title="Quotas"
        description={
          data
            ? `${providerCount} provider${providerCount !== 1 ? "s" : ""} · ${activeLimits} active limit${activeLimits !== 1 ? "s" : ""}`
            : "LLM provider usage and quota tracking"
        }
        rightSlot={
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-caption font-medium text-white hover:bg-white/15 disabled:opacity-40"
          >
            <RefreshCw className={clsx("h-3.5 w-3.5", loading && "animate-spin")} />
            Refresh
          </button>
        }
      />
      {/* Loading state */}
      {loading && !data && (
        <div className="flex items-center justify-center gap-2 py-16 text-body text-white/40">
          <Loader2 className="h-5 w-5 animate-spin" />
          Loading usage data...
        </div>
      )}

      {/* Error state */}
      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-red-400" />
            <p className="text-body text-red-300">{error}</p>
          </div>
          {data && <p className="mt-2 text-body text-red-300">Showing the last loaded values; refresh did not succeed.</p>}
          <button
            type="button"
            onClick={() => void load(false)}
            className="mt-2 text-caption text-red-400 underline underline-offset-2 hover:text-red-300"
          >
            Try again
          </button>
        </div>
      )}

      {(visibilityError || inactiveError) && (
        <p role="alert" className="mb-4 text-body text-red-300">
          {visibilityError || "Could not load inactive providers; showing all quotas."}
        </p>
      )}

      {/* Provider cards */}
      {sorted.length > 0 && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {sorted.map((provider) => (
            <ProviderCard
              key={provider.provider}
              provider={provider}
              health={healthById[USAGE_TO_ADAPTER[provider.provider] ?? provider.provider]}
              descriptor={descriptorById[USAGE_TO_ADAPTER[provider.provider] ?? provider.provider]}
              onReconnected={handleReconnected}
              onBalanceSaved={async () => {
                void queryClient.invalidateQueries({ queryKey: ["provider-usage"] });
                if (!await load(true)) throw new Error("Current credit could not be refreshed.");
              }}
              onDeactivate={() => void updateVisibility(provider.provider, true)}
              deactivating={updatingProvider !== null}
            />
          ))}
        </div>
      )}

      {hiddenProviders.length > 0 && (
        <section className="mt-6 rounded-xl border border-white/10 p-4" aria-label="Inactive quota providers">
          <h2 className="mb-2 text-body font-semibold text-white/80">Inactive providers</h2>
          <p className="mb-3 text-caption text-white/50">Hidden from quota screens; models and credentials remain available.</p>
          <div className="flex flex-wrap gap-2">
            {hiddenProviders.map((provider) => (
              <button
                key={provider.provider}
                type="button"
                disabled={updatingProvider !== null}
                onClick={() => void updateVisibility(provider.provider, false)}
                className="min-h-11 rounded-lg border border-white/15 px-3 text-body text-white/75 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40"
              >
                Show {provider.display_name}
              </button>
            ))}
          </div>
        </section>
      )}

      <UtilityUsagePanel />
      <ToolWastePanel />

      {/* Empty state */}
      {data && sorted.length === 0 && hiddenProviders.length === 0 && (
        <div className="flex items-center justify-center py-16 text-body text-white/30">
          No providers found
        </div>
      )}
    </>
  );
}

export default function QuotasPageWrapper() {
  return (
    <Suspense>
      <QuotasPage />
    </Suspense>
  );
}

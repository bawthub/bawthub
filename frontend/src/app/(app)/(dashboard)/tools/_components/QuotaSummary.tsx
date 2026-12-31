"use client";

import { AlertTriangle, Gauge, X } from "lucide-react";
import clsx from "clsx";
import Link from "@/lib/AppLink";
import { onAppResync } from "@/lib/appResync";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { useCallback, useEffect, useState } from "react";
import { mergeProviderBalance, mergeRecentBalanceUpdates } from "@/app/chat/usage/balanceEvents";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useInactiveUsageProviders } from "@/app/providers/useInactiveUsageProviders";
import { useMinuteNow } from "@/lib/useMinuteNow";
import { useHeldPlace, useLastKnown } from "@/lib/lastKnown";
import { isApiCredit, timeAgo } from "../settings/quotas/accounts";
import { HomeIdleLine } from "../../HomeIdleLine";
import { AccountTiles } from "../settings/quotas/AccountTiles";
import { quotaProviders } from "./quotaCards";
import { lastKnownUsage, readCachedUsage, rememberUsage, writeCachedUsage, type AllUsage } from "./quotaSnapshotCache";
import { onAppEvent } from "@/lib/appEvents";

/** API credit and subscription limits, one tile per account, on Home and in the Limits popup. */
export default function QuotaSummary({ className, idle = false, onClose }: {
  className?: string;
  /** Says so when there are no limits, instead of taking no room. */
  idle?: boolean;
  /**
   * Set in the Limits popup: the header gets a close button and stays in view,
   * the last known numbers show while new ones load, and there is always
   * something to see.
   */
  onClose?: () => void;
}) {
  const { inactive: hidden, isLoading: hiddenLoading, error: hiddenError } = useInactiveUsageProviders();
  const lastHidden = useLastKnown("hidden-limits", hiddenLoading || hiddenError ? undefined : [...hidden].join("\n"));
  const inactive = hiddenLoading && lastHidden !== undefined ? new Set(lastHidden.split("\n")) : hidden;
  const isAdmin = useIsAdmin();
  const now = useMinuteNow();
  const [data, setData] = useState<AllUsage | null>(() => {
    if (!onClose) return readCachedUsage()?.data ?? null;
    const last = lastKnownUsage();
    return last && { ...last, providers: last.providers.map(mergeRecentBalanceUpdates) };
  });
  /** Whether usage has been read since this opened. */
  const [read, setRead] = useState(false);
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
      rememberUsage(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to fetch usage");
    } finally {
      setRead(true);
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

  const ready = read && !hiddenLoading;
  const known = hiddenLoading && lastHidden === undefined ? [] : quotaProviders(data?.providers ?? [], inactive);
  // On Home, what isn't read yet keeps the room it had last time (TASK-4753).
  // API credit is never remembered and sits among the subscriptions, so with
  // any, all the accounts wait and are drawn together.
  const hadCredit = useLastKnown("limits-credit", ready && !error ? known.some((provider) => isApiCredit({ provider })) : undefined);
  const shown = !onClose && !ready && hadCredit ? [] : known;
  const [placeRef, held] = useHeldPlace<HTMLElement>(onClose ? null : "limits", { ready, present: shown.length > 0 });

  if (!onClose && !error && shown.length === 0 && !held) return idle
    ? <HomeIdleLine icon={Gauge} title="Limits" text={ready ? "No accounts report a limit yet" : null} /> : null;

  return (
    <section ref={placeRef} className={className}>
      <header className={clsx("flex items-center gap-1", onClose ? "sticky top-0 z-10 min-h-12 bg-slate-900" : "mb-1.5 min-h-9")}>
        <h2 className="text-caption font-semibold uppercase tracking-[0.14em] text-white/55">
          <Link href="/ops/limits" onClick={onClose} className="rounded-sm transition-colors hover:text-white/90 focus-visible:outline-2 focus-visible:outline-cyan-300" title="All limits and account settings">Limits</Link>
        </h2>
        {data && <span className="ml-auto text-caption text-white/60">Updated {timeAgo(data.fetched_at, now)}</span>}
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={loading}
          className={clsx("min-h-9 px-2 text-caption font-medium text-[#a5e9f5] transition-colors hover:text-white disabled:opacity-60", !data && "ml-auto", onClose ? "pointer-coarse:min-h-11" : "-mr-2")}
          title="Refresh limits"
        >
          {loading ? "Refreshing…" : "Refresh"}
        </button>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close"
            className="flex min-h-9 min-w-9 items-center justify-center rounded-lg text-white/75 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 pointer-coarse:min-h-11 pointer-coarse:min-w-11">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </header>

      {error && (
        <div className="flex items-center gap-2 text-caption text-red-300/90">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
          {error}
        </div>
      )}

      {onClose && !error && shown.length === 0 && (
        <p role="status" className="flex min-h-72 items-center justify-center text-body text-white/65">
          {data ? "No accounts report a balance or limit yet." : "Loading limits…"}
        </p>
      )}

      {shown.length > 0 && (
        <AccountTiles accounts={shown.map((provider) => ({ provider }))} readOnly={!isAdmin} onLeave={onClose}
          onReconnected={() => void load(true)} onRenamed={() => load(true)} />
      )}
    </section>
  );
}

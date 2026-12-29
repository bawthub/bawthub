"use client";

import { AlertTriangle } from "lucide-react";
import clsx from "clsx";
import Link from "@/lib/AppLink";
import { onAppResync } from "@/lib/appResync";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { useCallback, useEffect, useState } from "react";
import { mergeProviderBalance, mergeRecentBalanceUpdates } from "@/app/chat/usage/balanceEvents";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useInactiveUsageProviders } from "@/app/providers/useInactiveUsageProviders";
import { AccountLists } from "../settings/quotas/accounts";
import { quotaProviders } from "./quotaCards";
import { readCachedUsage, writeCachedUsage, type AllUsage } from "./quotaSnapshotCache";
import { onAppEvent } from "@/lib/appEvents";

/** API credit and subscription limits at a glance: one row per key and per limit. */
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

  const shown = quotaProviders(data?.providers ?? [], inactive);

  if (!error && shown.length === 0) return null;

  return (
    <section className={clsx("@container", className)}>
      <header className="mb-1.5 flex min-h-9 items-center justify-between">
        <h2 className="text-caption font-semibold uppercase tracking-[0.14em] text-white/55">
          <Link href="/ops/limits" className="rounded-sm transition-colors hover:text-white/90 focus-visible:outline-2 focus-visible:outline-cyan-300" title="All limits and account settings">Limits</Link>
        </h2>
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={loading}
          className="min-h-9 px-1 text-caption font-medium text-white/65 transition-colors hover:text-white disabled:opacity-40"
          title="Refresh limits"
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
        <AccountLists accounts={shown.map((provider) => ({ provider }))} readOnly={!isAdmin}
          onReconnected={() => void load(true)} onRenamed={() => load(true)} />
      )}
    </section>
  );
}

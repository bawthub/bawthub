"use client";

import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { applyBalanceUpdate, applyPushedUsage, validBalanceUpdate, type BalanceUpdate, type ProviderUsagePush } from "./balanceEvents";
import { onAppResync } from "@/lib/appResync";
import { onAppEvent } from "@/lib/appEvents";

/** A committed balance applies at once. A `refresh` update (a provider-reported
 * credit only the provider knows) is not fetched here: the server reads it
 * once and pushes it as `provider_usage` (TASK-3179). */
export function handleProviderBalanceEvent(client: QueryClient, update: BalanceUpdate): void {
  if (!validBalanceUpdate(update) || update.refresh) return;
  // A pending fetch can finish with an older snapshot; the read-side version
  // guard overlays the pushed balance without abandoning the only request.
  applyBalanceUpdate(client, update);
}

/** One account-level subscriber, mounted beside the global SSE: turn balances
 * and pushed usage reports write into the usage cache; nothing refetches. */
export function useProviderBalanceEvents(): void {
  const client = useQueryClient();
  useEffect(() => {
    const offBalance = onAppEvent("app:usage-balance-update", (detail) =>
      handleProviderBalanceEvent(client, detail));
    const offUsage = onAppEvent("app:provider-usage", (detail) => {
      applyPushedUsage(client, detail as ProviderUsagePush | null | undefined);
    });
    // Pushes missed while disconnected or asleep: mounted views re-read once.
    // A view that waits on pushes (`read: false`) is disabled, so it is
    // fetched directly: invalidate alone would skip it.
    const offResync = onAppResync(() => {
      for (const query of client.getQueryCache().findAll({ queryKey: ["provider-usage"] })) {
        if (query.getObserversCount() > 0) void query.fetch().catch(() => undefined);
        else void client.invalidateQueries({ queryKey: query.queryKey, exact: true });
      }
    }, undefined, { spread: true });
    return () => {
      offBalance();
      offUsage();
      offResync();
    };
  }, [client]);
}

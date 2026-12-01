"use client";

import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { fetchUsageForAccessPath } from "../useUsage";
import { applyBalanceUpdate, BALANCE_UPDATE_EVENT, refreshBalanceProvider, validBalanceUpdate, type BalanceUpdate } from "./balanceEvents";

/** Manual updates must not cancel a first fetch with no cached report. */
export function handleProviderBalanceEvent(
  client: QueryClient, pending: Map<string, ReturnType<typeof setTimeout>>, update: BalanceUpdate,
): void {
  if (!validBalanceUpdate(update)) return;
  if (update.refresh) {
    const old = pending.get(update.provider);
    if (old) clearTimeout(old);
    pending.set(update.provider, setTimeout(() => {
      pending.delete(update.provider);
      void refreshBalanceProvider(client, update, fetchUsageForAccessPath).catch(() => {
        // No fabricated credit on remote failure; a subsequent page open or
        // manual refresh retries the provider's real balance endpoint.
      });
    }, 300));
    return;
  }
  // A pending fetch can finish with an older snapshot; the read-side version
  // guard overlays the pushed balance without abandoning the only request.
  applyBalanceUpdate(client, update);
}

/** One account-level subscriber, mounted beside the global SSE. Manual
 * balances are applied immediately from the committed event; a native balance
 * endpoint is refreshed once after a short provider-scoped debounce. */
export function useProviderBalanceEvents(): void {
  const client = useQueryClient();
  useEffect(() => {
    const pending = new Map<string, ReturnType<typeof setTimeout>>();
    const onComplete = (raw: Event) =>
      handleProviderBalanceEvent(client, pending, (raw as CustomEvent<BalanceUpdate>).detail);
    window.addEventListener(BALANCE_UPDATE_EVENT, onComplete);
    return () => {
      window.removeEventListener(BALANCE_UPDATE_EVENT, onComplete);
      for (const timer of pending.values()) clearTimeout(timer);
    };
  }, [client]);
}

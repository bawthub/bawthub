import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { APP_RESYNC_EVENT } from "@/app/chat/stream/appResync";
import { STATE_CHANGED_WINDOW_EVENT, stateTopicsOf } from "@/app/notifications/liveRefresh";
import { backgroundRequest } from "./backgroundRequest";
import { systemApiCall as call } from "./systemApi";
import {
  isSystemFreeze,
  parseSystemFreezeStatus,
  type FreezeInput,
  type SystemFreeze,
  type SystemFreezeStatus,
} from "./systemGate";

function freezeFrom(body: unknown): SystemFreeze {
  const freeze = body && typeof body === "object" ? (body as { freeze?: unknown }).freeze : null;
  if (!isSystemFreeze(freeze)) throw new Error("Invalid freeze response");
  return freeze;
}

export const FREEZE_QUERY_KEY = ["system-freeze"] as const;

/** The status poll: a background request, so a failure never toasts (the panel shows it inline). */
export const fetchSystemFreeze = async () =>
  parseSystemFreezeStatus(await call("/api/system/freeze", backgroundRequest()));

export const freezeSystem = async (input: FreezeInput) =>
  freezeFrom(await call("/api/system/freeze", { method: "POST", body: JSON.stringify(input) }));

export const thawFreeze = async (gateId: number, override: boolean) =>
  freezeFrom(await call(`/api/system/freeze/${gateId}/thaw`, {
    method: "POST", body: JSON.stringify(override ? { override: true } : {}),
  }));

export const systemFreezeQueryOptions = {
  queryKey: FREEZE_QUERY_KEY,
  queryFn: fetchSystemFreeze,
  staleTime: 15_000,
  retry: false, // the next event is the retry
};

/** Window events already turned into an invalidation by some consumer. */
const handledEvents = new WeakSet<Event>();

/**
 * The live freeze status query, shared by the banner and the operations panel.
 * No timer (TASK-1184): freeze and thaw publish state_changed `freeze`,
 * app:resync repairs anything missed, and a live freeze is re-read once at its
 * own deadline (time passing, not change detection).
 */
export function useSystemFreeze() {
  const queryClient = useQueryClient();
  const query = useQuery(systemFreezeQueryOptions);
  useEffect(() => {
    const refresh = (event: Event) => {
      if (event.type === STATE_CHANGED_WINDOW_EVENT && !stateTopicsOf((event as CustomEvent).detail).includes("freeze")) return;
      if (handledEvents.has(event)) return; // one request per event across consumers
      handledEvents.add(event);
      void queryClient.invalidateQueries({ queryKey: FREEZE_QUERY_KEY, exact: true });
    };
    const events = [STATE_CHANGED_WINDOW_EVENT, APP_RESYNC_EVENT];
    for (const name of events) window.addEventListener(name, refresh);
    return () => { for (const name of events) window.removeEventListener(name, refresh); };
  }, [queryClient]);
  const nextExpiry = query.data?.freezes.reduce<number | null>((soonest, freeze) => {
    const at = Date.parse(freeze.expiresAt);
    return Number.isFinite(at) && (soonest === null || at < soonest) ? at : soonest;
  }, null) ?? null;
  useEffect(() => {
    if (nextExpiry === null) return;
    const expiry = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: FREEZE_QUERY_KEY, exact: true });
    }, Math.max(0, nextExpiry - Date.now()) + 250);
    return () => window.clearTimeout(expiry);
  }, [nextExpiry, queryClient]);
  return query;
}

/**
 * The status to show, or undefined when it's unknown. React Query keeps the
 * last good data through a failed refetch, so a freeze that lapsed during an
 * outage would stay announced; only the latest successful poll counts.
 */
export function currentFreezeStatus(query: { status: "pending" | "error" | "success"; data?: SystemFreezeStatus }) {
  return query.status === "success" ? query.data : undefined;
}

export function useFreezeActions() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: FREEZE_QUERY_KEY });
  const freeze = useMutation({ mutationFn: freezeSystem, onSettled: refresh });
  const thaw = useMutation({
    mutationFn: ({ gateId, override }: { gateId: number; override: boolean }) => thawFreeze(gateId, override),
    onSettled: refresh,
  });
  return { freeze, thaw };
}

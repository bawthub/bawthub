"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { onAppEvent } from "@/lib/appEvents";
import { AWAY_API, parseAwayShared, type AwayPath, type AwayStep, type AwayView } from "@/lib/awayAccess";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { requestApi } from "@/lib/opsApi";

const KEY = ["away-access"] as const;

/** What is set up for using BawtHub away from home: read once, then kept by its event. */
export function useAwayAccess() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: () => requestApi<AwayView>(AWAY_API), staleTime: Infinity });
  useEffect(() => onAppEvent("app:away-network-changed", (detail) => {
    const next = parseAwayShared((detail as { view?: unknown } | null)?.view);
    if (next) client.setQueryData<AwayView>(KEY, (old) => old && { ...old, ...next });
  }), [client]);
  useLiveRefresh(() => { void client.invalidateQueries({ queryKey: KEY }); }, {});
  const send = async (method: string, path: string, body?: object, signal?: AbortSignal) => {
    const view = await requestApi<AwayView>(`${AWAY_API}${path}`, { method, body: body && JSON.stringify(body), signal });
    client.setQueryData(KEY, view);
    return view;
  };
  return {
    view: query.data,
    failed: query.isError && !query.data,
    load: query,
    /** Starts a setup, by `botId` or by hand, or moves it to a step. */
    setUp: (botId: string | null, step: AwayStep) => send("PUT", "/setup", { botId, step }),
    cancel: () => send("DELETE", "/setup"),
    /** Tells BawtHub this phone reached it: reaching it is the test. */
    passed: (path: AwayPath, signal: AbortSignal) => send("POST", "/check", { path }, signal),
  };
}

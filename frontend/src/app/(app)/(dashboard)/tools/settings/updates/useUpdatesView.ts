"use client";

import { useQuery } from "@tanstack/react-query";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { requestApi } from "@/lib/opsApi";
import type { UpdatesView } from "./updatesView";

export const UPDATES_API = "/api/system/updates";
export const UPDATES_KEY = ["system-updates"];

/** The installed release and this install's address. Opening it never asks GitHub. */
export function useUpdatesView() {
  const query = useQuery({ queryKey: UPDATES_KEY, queryFn: () => requestApi<UpdatesView>(UPDATES_API, failureShownByCaller()) });
  // The server's scheduled check marks release_updates when its result moves.
  useLiveRefresh(() => { void query.refetch(); }, { stateTopics: ["release_updates"] });
  return query;
}

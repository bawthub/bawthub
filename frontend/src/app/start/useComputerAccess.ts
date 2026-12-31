"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { onAppEvent } from "@/lib/appEvents";
import { useAppStore } from "@/lib/useAppStore";
import { dismissComputerRequest, fetchComputerAccess, parseComputerAccess, setComputerAccess, type ComputerAccess, type ComputerAccessView } from "@/lib/computerAccess";

const KEY = ["computer-access"] as const;

/** The newest change heard. A read that was already under way may answer with the state before it. */
let heard: ComputerAccess | null = null;

async function read(): Promise<ComputerAccessView> {
  const before = heard;
  const view = await fetchComputerAccess();
  return heard && heard !== before ? { ...view, ...heard } : view;
}

/** Whether bots may use this computer: read once, then kept by its event. */
export function useComputerAccess() {
  const client = useQueryClient();
  const userId = useAppStore((state) => state.selectedUser).trim();
  const query = useQuery({ queryKey: KEY, queryFn: read, staleTime: Infinity });
  useEffect(() => {
    return onAppEvent("app:computer-access-changed", (detail) => {
      const access = parseComputerAccess((detail as { access?: unknown } | null)?.access);
      if (!access) return;
      heard = access;
      client.setQueryData<ComputerAccessView>(KEY, (old) => old && { ...old, ...access });
    });
  }, [client]);
  useLiveRefresh(() => { void client.invalidateQueries({ queryKey: KEY }); }, {});
  // Only a read names the computer, so an answer to a change keeps what is known.
  const keep = (next: ComputerAccessView) => client.setQueryData<ComputerAccessView>(KEY, (old) => ({ ...old, ...next }));
  return {
    access: query.data,
    /** What bots asked this person for. */
    mine: query.data?.requests.filter((request) => request.userId === userId) ?? [],
    failed: query.isError && !query.data,
    /** Answered once, or failed to: nothing need wait for its retries. */
    tried: query.data !== undefined || query.failureCount > 0 || query.isError,
    set: async (allowed: boolean) => { keep(await setComputerAccess(allowed)); },
    /** "Not now" to what those turns asked; false if any of them had nothing left to put off. */
    dismiss: async (turnIds: readonly string[]) => {
      let saved = true;
      for (const turnId of turnIds) {
        const { dismissed, ...access } = await dismissComputerRequest(turnId);
        keep(access);
        saved &&= dismissed === true;
      }
      return saved;
    },
  };
}

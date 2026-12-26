"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { onAppEvent } from "@/lib/appEvents";
import { fetchComputerAccess, parseComputerAccess, setComputerAccess, type ComputerAccessView } from "@/lib/computerAccess";

const KEY = ["computer-access"] as const;

/** Whether bots may use this computer: read once, then kept by its event. */
export function useComputerAccess() {
  const client = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: fetchComputerAccess, staleTime: Infinity });
  useEffect(() => {
    return onAppEvent("app:computer-access-changed", (detail) => {
      const access = parseComputerAccess((detail as { access?: unknown } | null)?.access);
      if (access) client.setQueryData<ComputerAccessView>(KEY, (old) => old && { ...old, ...access });
    });
  }, [client]);
  useLiveRefresh(() => { void client.invalidateQueries({ queryKey: KEY }); }, {});
  return {
    access: query.data,
    failed: query.isError && !query.data,
    set: async (allowed: boolean) => { client.setQueryData(KEY, await setComputerAccess(allowed)); },
  };
}

import { useQuery } from "@tanstack/react-query";

import { requestJson } from "@/lib/apiClient";
import { useAppStore } from "@/lib/useAppStore";

/** Said on a page whose controls are hidden from someone who isn't an admin. */
export const ADMIN_ONLY_NOTE = "Only an admin can change this.";

/**
 * Whether this person may use admin-only controls (TASK-4300, TASK-4308).
 * False only once the server says no: until then, and if the check fails,
 * screens show their controls, so an admin never sees them pop in.
 */
export function useIsAdmin(): boolean {
  return useAdminCheck().isAdmin;
}

/**
 * {@link useIsAdmin} plus whether the check has finished (answered or failed),
 * for a background read that should wait rather than ask and be refused.
 */
export function useAdminCheck(): { isAdmin: boolean; checked: boolean } {
  const user = useAppStore((state) => state.selectedUser);
  const { data, isPending } = useQuery({
    queryKey: ["admin-access", user],
    queryFn: ({ signal }) => requestJson<{ isAdmin?: unknown }>("/api/admin-access", { signal, cache: "no-store" }, "Couldn't check whether you're an admin"),
    staleTime: Infinity,
    retry: false,
    // "Focus" is the app's existing resync event, not a polling timer.
    refetchOnWindowFocus: "always",
  });
  return { isAdmin: data?.isAdmin !== false, checked: !isPending };
}

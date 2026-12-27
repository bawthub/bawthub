import { useQuery } from "@tanstack/react-query";

import { mediaApi } from "@/app/(app)/(dashboard)/studio/_lib/mediaApi";

/** The providers BawtHub can make pictures and video with, and whether each has its key. */
export function useMediaProviders() {
  return useQuery({
    queryKey: ["media-providers"],
    queryFn: () => mediaApi.providers(),
    // Re-read each time a screen that needs it opens, inside the app-wide
    // freshness window too: a key added in Settings turns a provider on.
    staleTime: 0,
    refetchOnMount: "always",
  });
}

import { useQuery } from "@tanstack/react-query";
import { backgroundRequest } from "@/lib/backgroundRequest";
import { INSTALL_FEATURES, type InstallCapabilities, type InstallFeature } from "@/lib/installCapabilities";

export const INSTALL_CAPABILITIES_QUERY_KEY = ["install-capabilities"] as const;

/** "off" is a definite answer: this install lacks the feature. "unknown" means the check itself failed. */
export type FeatureState = "checking" | "on" | "off" | "unknown";

async function fetchInstallCapabilities(signal?: AbortSignal): Promise<InstallCapabilities> {
  const response = await fetch("/api/system/capabilities", backgroundRequest({ cache: "no-store", signal }));
  if (!response.ok) throw new Error(`Install capabilities check failed (${response.status})`);
  const payload = await response.json() as Partial<InstallCapabilities> | null;
  if (!payload || INSTALL_FEATURES.some((feature) => typeof payload[feature] !== "boolean")) {
    throw new Error("Invalid install capabilities response");
  }
  return payload as InstallCapabilities;
}

export function useInstallFeature(feature: InstallFeature): FeatureState {
  const { data, isError } = useQuery({
    queryKey: INSTALL_CAPABILITIES_QUERY_KEY,
    queryFn: ({ signal }) => fetchInstallCapabilities(signal),
    staleTime: Infinity,
    retry: false,
    // "Focus" is the app's existing resync event, not a polling timer.
    refetchOnWindowFocus: "always",
  });
  // A failed recheck keeps the last answer.
  if (data) return data[feature] ? "on" : "off";
  return isError ? "unknown" : "checking";
}

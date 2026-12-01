import { createContext, useContext, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { backgroundRequest } from "@/lib/backgroundRequest";
import { usesVoiceProxy } from "./voiceProxyMode";

// Direct local voice development has no Hono voice proxy to query.
const VoiceConfiguredContext = createContext(true);

export function useVoiceConfigured(): boolean {
  return useContext(VoiceConfiguredContext);
}

export async function fetchVoiceConfigured(fetcher: typeof fetch, signal?: AbortSignal): Promise<boolean> {
  const response = await fetcher("/api/chat/voice-capability", backgroundRequest({ cache: "no-store", signal }));
  if (!response.ok) throw new Error(`Voice capability check failed (${response.status})`);
  const payload = await response.json() as { configured?: unknown } | null;
  if (typeof payload?.configured !== "boolean") throw new Error("Invalid voice capability response");
  return payload.configured;
}

function ProxiedVoiceCapability({ children }: { children: ReactNode }) {
  const capability = useQuery({
    queryKey: ["voice-capability"],
    queryFn: ({ signal }) => fetchVoiceConfigured(fetch, signal),
    staleTime: Infinity,
    retry: false,
    // "Focus" is the app's existing resync event, not a polling timer.
    refetchOnWindowFocus: "always",
  });
  // Don't start any voice requests before the proxy confirms it is configured.
  return <VoiceConfiguredContext.Provider value={capability.data === true}>{children}</VoiceConfiguredContext.Provider>;
}

export function VoiceCapabilityProvider({ children }: { children: ReactNode }) {
  return usesVoiceProxy() ? <ProxiedVoiceCapability>{children}</ProxiedVoiceCapability> : children;
}

import { createContext, useContext, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { backgroundRequest } from "@/lib/backgroundRequest";
import { usesVoiceProxy } from "./voiceProxyMode";

/** "off" is a definite answer: this install has no voice. "unknown" means the check itself failed. */
export type VoiceCapability = "checking" | "on" | "off" | "unknown";

// Direct local voice development has no Hono voice proxy to query.
const VoiceCapabilityContext = createContext<VoiceCapability>("on");

export function useVoiceCapability(): VoiceCapability {
  return useContext(VoiceCapabilityContext);
}

export function useVoiceConfigured(): boolean {
  return useVoiceCapability() === "on";
}

/**
 * Whether a screen that lists voices should ask the voice backend. A failed
 * check still asks, so a real failure is reported instead of passing for "off".
 */
export function useVoiceListWanted(): boolean {
  const capability = useVoiceCapability();
  return capability === "on" || capability === "unknown";
}

/** Shown where voice controls would be on an install without voice. */
export function VoiceOffNote({ className = "" }: { className?: string }) {
  return (
    <p className={`text-body text-white/70 ${className}`}>
      Voice is off on this install. To turn it on, run the BawtHub installer again and choose Change settings.
    </p>
  );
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
  // A failed recheck keeps the last answer.
  const value: VoiceCapability = capability.data !== undefined
    ? (capability.data ? "on" : "off")
    : capability.isError ? "unknown" : "checking";
  return <VoiceCapabilityContext.Provider value={value}>{children}</VoiceCapabilityContext.Provider>;
}

export function VoiceCapabilityProvider({ children }: { children: ReactNode }) {
  return usesVoiceProxy() ? <ProxiedVoiceCapability>{children}</ProxiedVoiceCapability> : children;
}

import { createContext, useContext, type ReactNode } from "react";
import { useInstallFeature, type FeatureState } from "./installCapabilitiesQuery";
import { usesVoiceProxy } from "./voiceProxyMode";

// Direct local voice development has no Hono voice proxy to query.
const VoiceCapabilityContext = createContext<FeatureState>("on");

export function useVoiceCapability(): FeatureState {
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

function ProxiedVoiceCapability({ children }: { children: ReactNode }) {
  // Don't start any voice requests before the proxy confirms it is configured.
  const value = useInstallFeature("voice");
  return <VoiceCapabilityContext.Provider value={value}>{children}</VoiceCapabilityContext.Provider>;
}

export function VoiceCapabilityProvider({ children }: { children: ReactNode }) {
  return usesVoiceProxy() ? <ProxiedVoiceCapability>{children}</ProxiedVoiceCapability> : children;
}

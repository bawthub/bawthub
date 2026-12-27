import { failureInWords } from "@/lib/requestError";
import { useEffect, useState } from "react";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import { useVoiceListWanted } from "@/app/VoiceCapability";
import { asSentence } from "@/lib/asSentence";

/**
 * The multi-provider voice catalog for the bot editor (TASK-1762). An install
 * without voice never asks for it (TASK-3770); a failed read is reported
 * through `onFailure`, which must be stable.
 */
export function useBotVoiceList(onFailure: (notice: string) => void): MultiProviderVoice[] {
  const backendServerUrl = useBackendServerUrl();
  const wanted = useVoiceListWanted();
  const [voices, setVoices] = useState<MultiProviderVoice[]>([]);
  useEffect(() => {
    if (!backendServerUrl || !wanted) return;
    const run = async () => {
      try {
        const response = await fetch(`${backendServerUrl}/v1/tts/voices`, { cache: "no-store" });
        if (!response.ok) throw failureInWords(response, new Error(`HTTP ${response.status}`));
        const data = (await response.json()) as MultiProviderVoice[] | { voices?: MultiProviderVoice[] };
        setVoices(Array.isArray(data) ? data : (data.voices ?? []));
      } catch (err) {
        // Non-fatal: the editor still works, but say why the voice list is empty.
        const reason = err instanceof Error ? err.message : "request failed";
        onFailure(`Couldn't load the voice list: ${asSentence(reason)}`);
      }
    };
    void run();
  }, [backendServerUrl, wanted, onFailure]);
  return voices;
}

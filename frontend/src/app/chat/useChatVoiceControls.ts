"use client";

/**
 * useChatVoiceControls — backing state for the chat streaming-voice control
 * (availability + voice picker, follow-up to TASK-263).
 *
 * Three concerns, all backend-facing so the voice UI (voice/) stays pure
 * chrome:
 *  1. Proactive availability — polls provider health and reports the selected
 *     voice's provider, not the legacy Moshi-only /v1/health `tts_up` flag.
 *     A healthy Pocket worker must not be marked offline when Moshi is down.
 *  2. Voice catalog — fetches /v1/tts/voices, the multi-provider endpoint
 *     (Moshi + Azure + Grok), so the picker offers every configured TTS
 *     backend rather than just Moshi. Its Moshi ids are the resolver-native
 *     ids (e.g. "vctk-p233-mira"), matching bot `default_voice` values, so
 *     the bot default is always a real row in the list.
 *  3. Per-bot override — a `chat-voice-override` preference (slug → voiceId)
 *     lets a user pick a voice per bot in chat without editing the bot's
 *     `default_voice`. Effective voice = override ?? bot voice, where the
 *     bot voice is llm-bawt's effective_voice (bot ?? global; voice/botVoice.ts).
 */

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePreference, usePreferences } from "@/lib/preferences";
import { chatVoiceId } from "./voice/botVoice";
import { useBackendServerUrl } from "../useBackendServerUrl";
import { useVoiceConfigured } from "../VoiceCapability";
import { useLiveRefresh } from "../notifications/liveRefresh";
import { HEALTH_CHANGED_WINDOW_EVENT } from "@/lib/systemHealthApi";
import type { MultiProviderVoice } from "../BawtHubConfigurator";
import { selectedVoiceProviderUp, selectedVoiceUnavailableReason, type CatalogVoice } from "./voiceProviderAvailability";

export const VOICE_OVERRIDE_PREF_KEY = "chat-voice-override";

/** Mounts and chat switches within this window reuse the last probe. */
const HEALTH_STALE_MS = 20000;
const NO_VOICES: CatalogVoice[] = [];

type ProviderHealth = { name: string; healthy: boolean };
export type TtsHealth = { providers: ProviderHealth[]; voiceOwners: CatalogVoice[] };

async function probeTtsHealth(backendServerUrl: string, signal?: AbortSignal): Promise<TtsHealth> {
  // The picker intentionally hides unavailable providers. Resolve ownership
  // from the unfiltered catalog so a down Moshi voice is shown as offline.
  const [health, catalog] = await Promise.allSettled([
    fetch(`${backendServerUrl}/v1/tts/providers`, { cache: "no-store", signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { providers?: ProviderHealth[] };
        if (!Array.isArray(data.providers)) throw new Error("Invalid provider health response");
        return data.providers;
      }),
    fetch(`${backendServerUrl}/v1/tts/voices?only_available=false`, { cache: "no-store", signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { voices?: CatalogVoice[] };
        if (!Array.isArray(data.voices)) throw new Error("Invalid voice catalog response");
        return data.voices;
      }),
  ]);
  // Failed probes never claim another provider's availability; resolving
  // (not throwing) also means a failure replaces the last good result.
  return {
    providers: health.status === "fulfilled" ? health.value : [],
    voiceOwners: catalog.status === "fulfilled" ? catalog.value : [],
  };
}

/** Shared provider-health query; exported for tests. */
export function ttsHealthQueryOptions(backendServerUrl: string | null) {
  return {
    queryKey: ["chat-tts-health", backendServerUrl] as const,
    // Only runs once `enabled`, i.e. with a backend URL.
    queryFn: ({ signal }: { signal?: AbortSignal }) => probeTtsHealth(backendServerUrl ?? "", signal),
    enabled: !!backendServerUrl,
    staleTime: HEALTH_STALE_MS,
    // No timer (TASK-1184): "focus" is app:resync (bindQueryFocusToResync);
    // health verdict changes invalidate it in useChatVoiceControls.
    refetchOnWindowFocus: true,
    retry: false,
  };
}

/**
 * Health events within this window of the last refresh reuse it. The server
 * also sends health_changed on every ops change (container restarts, gates),
 * which can arrive every few seconds; the voice picker needn't follow each one.
 */
const HEALTH_EVENT_COALESCE_MS = 30_000;
let lastHealthRefresh = -Infinity;
let trailingHealthRefresh: ReturnType<typeof setTimeout> | null = null;

/**
 * TASK-2740: every mounted useChatVoiceControls (engine, speaker, voice row,
 * popover, both split panes) hears the same health event. Refresh the shared
 * query once per burst, and join an in-flight probe instead of cancelling it:
 * cancelled probes were the 499s and each mount's restart was another pair.
 * Events inside the window leave one trailing refresh, so the last verdict of
 * a flapping burst is still read. Exported for tests.
 */
export function refreshTtsHealthOnEvent(
  queryClient: Pick<ReturnType<typeof useQueryClient>, "invalidateQueries">,
  now = Date.now(),
): "now" | "trailing" | "coalesced" {
  const wait = lastHealthRefresh + HEALTH_EVENT_COALESCE_MS - now;
  if (wait > 0) {
    if (trailingHealthRefresh) return "coalesced";
    trailingHealthRefresh = setTimeout(() => {
      trailingHealthRefresh = null;
      refreshTtsHealthOnEvent(queryClient);
    }, wait);
    return "trailing";
  }
  lastHealthRefresh = now;
  void queryClient.invalidateQueries({ queryKey: ["chat-tts-health"] }, { cancelRefetch: false });
  return "now";
}

/** Test reset for the module-level coalescing state. */
export function resetTtsHealthEventCoalescing(): void {
  if (trailingHealthRefresh) clearTimeout(trailingHealthRefresh);
  trailingHealthRefresh = null;
  lastHealthRefresh = -Infinity;
}

export interface ChatVoiceControls {
  /** Selected voice provider reachable. null until its owner can be resolved. */
  ttsUp: boolean | null;
  /** The selected voice can't be spoken although its provider may be up
   *  (TASK-1791: Moshi voice without an embedding). Null otherwise. */
  voiceUnavailableReason: string | null;
  /** Catalog from /v1/tts/voices across all configured providers. */
  voices: MultiProviderVoice[];
  voicesLoading: boolean;
  /** Voice identity is unresolved until the saved override and bot record load. */
  voiceLoading: boolean;
  /** This bot's override voiceId, or null when following the bot default. */
  overrideVoiceId: string | null;
  /** What will actually be spoken: override ?? bot default. */
  effectiveVoiceId: string | null;
  /** Set (voiceId) or clear (null / === default) the override for this bot. */
  setOverrideVoiceId: (voiceId: string | null) => void;
  /** Refetch the catalog (after adding a voice); resolves to the new list. */
  reloadVoices: () => Promise<MultiProviderVoice[]>;
}

export function useChatVoiceControls(
  selectedBot: string,
  botDefaultVoice: string | null,
  botLoading: boolean,
): ChatVoiceControls {
  const voiceConfigured = useVoiceConfigured();
  const backendUrl = useBackendServerUrl();
  const backendServerUrl = voiceConfigured ? backendUrl : null;
  const { loading: preferencesLoading } = usePreferences();
  const [overrides, setOverrides] = usePreference<Record<string, string>>(
    VOICE_OVERRIDE_PREF_KEY,
    {},
  );
  const queryClient = useQueryClient();

  const fetchVoices = useCallback(async (): Promise<MultiProviderVoice[]> => {
    const res = await fetch(`${backendServerUrl}/v1/tts/voices`, { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    const data = (await res.json()) as MultiProviderVoice[] | { voices?: MultiProviderVoice[] };
    return Array.isArray(data) ? data : (data.voices ?? []);
  }, [backendServerUrl]);

  // One cached catalog for the row, drill-in, engine and manual speaker.
  // A rename/add refresh updates every consumer atomically instead of leaving
  // independently mounted hooks with stale display names.
  const voiceCatalog = useQuery({
    queryKey: ["chat-tts-voices", backendServerUrl],
    queryFn: fetchVoices,
    enabled: !!backendServerUrl,
    staleTime: 5 * 60_000,
    gcTime: 10 * 60_000,
  });
  const voices = voiceCatalog.data ?? [];
  const voicesLoading = !!backendServerUrl && voiceCatalog.isPending;

  /** Refetch after a voice is added or renamed; update all mounted consumers. */
  const reloadVoices = useCallback(async () => {
    const list = await fetchVoices();
    queryClient.setQueryData(["chat-tts-voices", backendServerUrl], list);
    return list;
  }, [fetchVoices, queryClient, backendServerUrl]);

  /* ── Provider-aware availability ──────────────────────────────────── */
  // One shared query for every mounted instance (engine, manual speaker, voice
  // row/popover, both split panes); remounts within the stale window reuse it
  // (TASK-2035). It re-reads on app:resync and on a health verdict change.
  const health = useQuery(ttsHealthQueryOptions(backendServerUrl));
  useLiveRefresh(() => { refreshTtsHealthOnEvent(queryClient); }, {
    windowEvents: [HEALTH_CHANGED_WINDOW_EVENT],
    resync: false, // refetchOnWindowFocus already follows app:resync
    enabled: !!backendServerUrl,
  });
  const providers = health.data?.providers ?? null;
  const voiceOwners = health.data?.voiceOwners ?? NO_VOICES;

  const voiceLoading = preferencesLoading || botLoading;
  const overrideVoiceId = voiceLoading ? null : overrides[selectedBot] ?? null;
  const effectiveVoiceId = voiceConfigured ? chatVoiceId(overrideVoiceId, botDefaultVoice, voiceLoading) : null;
  const ttsUp = selectedVoiceProviderUp(effectiveVoiceId, voiceOwners, providers);
  const voiceUnavailableReason = selectedVoiceUnavailableReason(effectiveVoiceId, voiceOwners);

  // usePreference's setter takes a value (no functional updater), so derive the
  // next map from the current `overrides` snapshot. Selecting the bot default
  // clears the override rather than pinning a redundant value.
  const setOverrideVoiceId = useCallback(
    (voiceId: string | null) => {
      const next = { ...overrides };
      if (voiceId === null || voiceId === botDefaultVoice) {
        delete next[selectedBot];
      } else {
        next[selectedBot] = voiceId;
      }
      setOverrides(next);
    },
    [overrides, selectedBot, botDefaultVoice, setOverrides],
  );

  return {
    ttsUp,
    voiceUnavailableReason,
    voices,
    voicesLoading,
    voiceLoading,
    overrideVoiceId,
    effectiveVoiceId,
    setOverrideVoiceId,
    reloadVoices,
  };
}

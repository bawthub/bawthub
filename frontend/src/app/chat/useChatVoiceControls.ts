"use client";

/**
 * useChatVoiceControls — backing state for the chat streaming-voice control
 * (availability + voice picker, follow-up to TASK-263).
 *
 * Three concerns, all backend-facing so the voice UI (voice/) stays pure
 * chrome:
 *  1. Proactive availability — reads provider health from the pushed system
 *     health verdict (TASK-3208) and reports the selected voice's provider,
 *     not the legacy Moshi-only /v1/health `tts_up` flag.
 *     A healthy Pocket worker must not be marked offline when Moshi is down.
 *  2. Voice catalog — fetches /v1/tts/voices, the multi-provider endpoint
 *     (Moshi + Azure + Grok), so the picker offers every configured TTS
 *     backend rather than just Moshi. Its Moshi ids are the resolver-native
 *     ids (e.g. "vctk-p233-mira"), matching bot `default_voice` values, so
 *     the bot default is always a real row in the list.
 *  3. The voice in use. A bot has one saved voice, its `default_voice`: an
 *     admin's pick in chat saves there, the same value the bot editor shows
 *     (TASK-4666). Someone who can't edit bots keeps a pick of their own in
 *     the `chat-voice-override` preference (slug → voiceId). Effective voice =
 *     own pick ?? bot voice, where the bot voice is llm-bawt's
 *     effective_voice (bot ?? global; voice/botVoice.ts).
 */

import { useCallback, useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { toolsApi } from "@/app/tools/api";
import { notify } from "@/lib/notifications/notify";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { BOTS_QUERY_KEY, useBots } from "@/lib/useBots";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { usePreference, usePreferences } from "@/lib/preferences";
import { botVoice, chatVoiceId } from "./voice/botVoice";
import { useBackendServerUrl } from "../useBackendServerUrl";
import { useVoiceConfigured } from "../VoiceCapability";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { useSystemHealth } from "@/app/system/useSystemHealth";
import type { SystemHealthPayload } from "@/lib/systemHealth";
import type { MultiProviderVoice } from "../BawtHubConfigurator";
import { selectedVoiceProviderUp, selectedVoiceUnavailableReason, type CatalogVoice } from "./voiceProviderAvailability";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

const NO_VOICES: CatalogVoice[] = [];
const NO_CATALOG: MultiProviderVoice[] = [];
const NO_OVERRIDES: Record<string, string> = {};
const NO_SPEEDS: Record<string, number> = {};

/** Voices on their way to being saved, by bot; in use until the bot list has them. */
const useVoiceSaves = create<Record<string, string | undefined>>()(() => ({}));
/** Per bot, its last save: they run in order, and one a newer pick replaced is skipped. */
const lastSave = new Map<string, Promise<void>>();

/** Save the voice a bot speaks with; null follows the app's default. */
function saveBotVoice(client: QueryClient, slug: string, voiceId: string | null): Promise<void> {
  const before = lastSave.get(slug);
  const isLast = () => lastSave.get(slug) === save;
  const save: Promise<void> = (async () => {
    await before?.catch(() => {});
    if (!isLast()) return;
    try {
      await toolsApi.patchBotProfile(slug, { default_voice: voiceId });
      await client.invalidateQueries({ queryKey: BOTS_QUERY_KEY });
    } finally {
      if (isLast()) {
        lastSave.delete(slug);
        useVoiceSaves.setState({ [slug]: undefined });
      }
    }
  })();
  lastSave.set(slug, save);
  useVoiceSaves.setState({ [slug]: voiceId ?? undefined });
  return save;
}

type ProviderHealth = { name: string; healthy: boolean };

/**
 * TASK-3208: TTS provider health from the pushed system-health verdict. The
 * voice backend reports each configured provider as a `tts.<name>` child of
 * the Voice pipeline row, and `health_changed` carries the verdict, so the
 * chat needs no TTS read after load. A pipeline row that is down reads as no
 * healthy provider. Null when the verdict has no provider children (an older
 * voice backend, a retargeted row): the caller then reads /v1/tts/providers
 * once, on load and app:resync. Exported for tests.
 */
export function providersFromHealth(health: SystemHealthPayload | undefined | null): ProviderHealth[] | null {
  if (!health) return null;
  const voice = health.checks.filter((check) => check.group === "Voice");
  const children = voice.flatMap((check) => (check.children ?? []).filter((child) => child.name.startsWith("tts.")));
  if (children.length) {
    // Status alone decides (Codex r2): asleep on purpose (Moshi idle sleep) is
    // ok and wakes on the next use, and the server publishes a new verdict
    // only when a status moves, so chat never shows a state the frame lacks.
    return children.map((child) => ({ name: child.name.slice(4), healthy: child.status === "ok" }));
  }
  if (voice.some((check) => check.slug === "voice.pipeline" && check.status === "down")) return [];
  return null;
}

/** Fallback provider read for a verdict without provider children; exported for tests. */
export function ttsProvidersQueryOptions(backendServerUrl: string | null, enabled = true) {
  return {
    queryKey: ["chat-tts-providers", backendServerUrl] as const,
    queryFn: async ({ signal }: { signal?: AbortSignal }): Promise<ProviderHealth[]> => {
      // A failed read never claims a provider's availability; resolving (not
      // throwing) also means a failure replaces the last good result.
      try {
        const res = await fetch(`${backendServerUrl ?? ""}/v1/tts/providers`, { cache: "no-store", signal });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { providers?: ProviderHealth[] };
        if (!Array.isArray(data.providers)) throw new Error("Invalid provider health response");
        return data.providers;
      } catch {
        return [];
      }
    },
    enabled: !!backendServerUrl && enabled,
    // Load and app:resync only (TASK-1184, TASK-3208): no event refetch.
    staleTime: Infinity,
    retry: false,
  };
}

/**
 * Which provider owns each voice, from the unfiltered catalog (the picker
 * hides unavailable providers, but a down Moshi voice must read offline).
 * Ownership moves only when voices are added or removed: load, app:resync
 * and reloadVoices read it, never a health frame. Exported for tests.
 */
export function ttsOwnersQueryOptions(backendServerUrl: string | null) {
  return {
    queryKey: ["chat-tts-owners", backendServerUrl] as const,
    queryFn: async ({ signal }: { signal?: AbortSignal }): Promise<CatalogVoice[]> => {
      try {
        const res = await fetch(`${backendServerUrl ?? ""}/v1/tts/voices?only_available=false`, { cache: "no-store", signal });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { voices?: CatalogVoice[] };
        if (!Array.isArray(data.voices)) throw new Error("Invalid voice catalog response");
        return data.voices;
      } catch {
        return [];
      }
    },
    enabled: !!backendServerUrl,
    staleTime: Infinity,
    retry: false,
  };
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
  /** The catalog couldn't be read and none is cached. */
  voicesFailed: boolean;
  /** Voice identity is unresolved until the saved override and bot record load. */
  voiceLoading: boolean;
  /** The person's own pick for this bot, or null when they hear the bot's voice. */
  overrideVoiceId: string | null;
  /** What will actually be spoken: own pick ?? bot voice. */
  effectiveVoiceId: string | null;
  /** Change the bot's voice, or this person's own if they can't edit bots. Null goes back
   * to the voice underneath. A failed save is reported, then rejects. */
  setVoice: (voiceId: string | null) => Promise<void>;
  /** TASK-4523: this bot's own speech speed; null follows its voice's. */
  speed: number | null;
  setSpeed: (speed: number | null) => void;
  /** Refetch the catalog (after adding a voice); resolves to the new list. */
  reloadVoices: () => Promise<MultiProviderVoice[]>;
}

/** The picker's voice catalog and its refresh, shared by chat and the voice browser. */
export function useVoiceCatalog(backendServerUrl: string | null) {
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
  const voices = voiceCatalog.data ?? NO_CATALOG;
  const voicesLoading = !!backendServerUrl && voiceCatalog.isPending;
  const voicesFailed = voiceCatalog.isError && !voiceCatalog.data;

  /** Refetch after a voice is added or renamed; update all mounted consumers. */
  const reloadVoices = useCallback(async () => {
    const list = await fetchVoices();
    queryClient.setQueryData(["chat-tts-voices", backendServerUrl], list);
    // A new voice needs its owner for the availability check.
    void queryClient.invalidateQueries({ queryKey: ["chat-tts-owners", backendServerUrl] });
    return list;
  }, [fetchVoices, queryClient, backendServerUrl]);

  return { voices, voicesLoading, voicesFailed, reloadVoices };
}

/** Drop these voices from every bot's chat pick (they were removed). */
export function useClearVoiceOverrides() {
  const [overrides, setOverrides] = usePreference<Record<string, string>>(ACCOUNT_PREF_KEYS.voiceOverrides, NO_OVERRIDES);
  return useCallback((voiceIds: ReadonlySet<string>) => {
    const kept = Object.entries(overrides).filter(([, id]) => !voiceIds.has(id));
    if (kept.length < Object.keys(overrides).length) setOverrides(Object.fromEntries(kept));
  }, [overrides, setOverrides]);
}

/** TASK-4894: whether the engine a bot speaks with is down. False while that isn't known. */
export function useBotVoiceDown(): (botId: string) => boolean {
  const backendServerUrl = useBackendServerUrl();
  const { data: health } = useSystemHealth();
  const { bots } = useBots({ includeInactive: true });
  const [overrides] = usePreference<Record<string, string>>(ACCOUNT_PREF_KEYS.voiceOverrides, NO_OVERRIDES);
  const { data: owners = NO_VOICES } = useQuery(ttsOwnersQueryOptions(backendServerUrl));
  const providers = providersFromHealth(health);
  return (botId) => {
    if (!providers || owners.length === 0) return providers?.length === 0;
    const voice = overrides[botId] ?? botVoice(bots.find((bot) => bot.slug === botId)).voice;
    return selectedVoiceUnavailableReason(voice, owners) === null && selectedVoiceProviderUp(voice, owners, providers) === false;
  };
}

export function useChatVoiceControls(
  selectedBot: string,
  botDefaultVoice: string | null,
  botLoading: boolean,
): ChatVoiceControls {
  const voiceConfigured = useVoiceConfigured();
  const backendUrl = useBackendServerUrl();
  const backendServerUrl = voiceConfigured ? backendUrl : null;
  const { loading: preferencesLoading, setEntry } = usePreferences();
  const [overrides] = usePreference<Record<string, string>>(ACCOUNT_PREF_KEYS.voiceOverrides, NO_OVERRIDES);
  const isAdmin = useIsAdmin();
  const savingVoiceId = useVoiceSaves((saves) => saves[selectedBot]);
  const [speeds] = usePreference<Record<string, number>>(ACCOUNT_PREF_KEYS.voiceSpeeds, NO_SPEEDS);
  const queryClient = useQueryClient();
  const { voices, voicesLoading, voicesFailed, reloadVoices } = useVoiceCatalog(backendServerUrl);

  /* ── Provider-aware availability ──────────────────────────────────── */
  // TASK-3208: provider health rides the pushed system-health verdict (the
  // app-wide query every consumer shares), so a health frame updates it with
  // no request. Only a verdict without provider children falls back to one
  // shared /v1/tts/providers read. Ownership is a separate shared read.
  const systemHealth = useSystemHealth();
  const pushedProviders = backendServerUrl ? providersFromHealth(systemHealth.data) : null;
  // Not while a health read is in flight: app:resync re-reads health at once
  // and resets the decision 250 ms later, so the decision waits for that
  // read's completed snapshot instead of latching the stale one (Codex r3).
  const healthReady = (systemHealth.isSuccess || systemHealth.isError) && !systemHealth.isFetching;
  // Whether to use the fallback read is decided on mount and on app:resync
  // only, never because a pushed verdict changed shape (Codex r2): a frame
  // must not start a request. Decided during render once health is known.
  const [fallbackDecision, setFallbackDecision] = useState<boolean | null>(null);
  if (fallbackDecision === null && healthReady && backendServerUrl) setFallbackDecision(pushedProviders === null);
  const fallbackOn = fallbackDecision === true;
  const fallback = useQuery(ttsProvidersQueryOptions(backendServerUrl, fallbackOn));
  const owners = useQuery(ttsOwnersQueryOptions(backendServerUrl));
  // Both reads are staleTime: Infinity, so re-read them on app:resync
  // explicitly (refetchOnWindowFocus skips fresh queries).
  useLiveRefresh(() => {
    setFallbackDecision(null);
    // Every mount hears the resync: join an in-flight read, never cancel it.
    void queryClient.invalidateQueries({ queryKey: ["chat-tts-owners", backendServerUrl] }, { cancelRefetch: false });
    void queryClient.invalidateQueries({ queryKey: ["chat-tts-providers", backendServerUrl] }, { cancelRefetch: false });
  }, { resync: true, enabled: !!backendServerUrl });
  const providers = pushedProviders ?? (fallbackOn ? fallback.data ?? null : null);
  const voiceOwners = owners.data ?? NO_VOICES;

  const voiceLoading = preferencesLoading || botLoading;
  const overrideVoiceId = voiceLoading ? null : overrides[selectedBot] ?? null;
  const effectiveVoiceId = voiceConfigured ? chatVoiceId(savingVoiceId ?? overrideVoiceId, botDefaultVoice, voiceLoading) : null;
  const ttsUp = selectedVoiceProviderUp(effectiveVoiceId, voiceOwners, providers);
  const voiceUnavailableReason = selectedVoiceUnavailableReason(effectiveVoiceId, voiceOwners);

  const savedSpeed = voiceLoading ? undefined : speeds[selectedBot];
  const speed = typeof savedSpeed === "number" && savedSpeed >= 0.5 && savedSpeed <= 2 ? savedSpeed : null;
  const setSpeed = useCallback(
    (next: number | null) => setEntry(ACCOUNT_PREF_KEYS.voiceSpeeds, selectedBot, next),
    [setEntry, selectedBot],
  );

  const setVoice = useCallback(
    async (voiceId: string | null) => {
      const clearOwn = () => { if (overrideVoiceId !== null) setEntry(ACCOUNT_PREF_KEYS.voiceOverrides, selectedBot, null); };
      const isBotVoice = voiceId === botDefaultVoice && !lastSave.has(selectedBot);
      if (isBotVoice || (voiceId === null && overrideVoiceId !== null)) return clearOwn();
      if (!isAdmin) return setEntry(ACCOUNT_PREF_KEYS.voiceOverrides, selectedBot, voiceId);
      try {
        await saveBotVoice(queryClient, selectedBot, voiceId);
      } catch (err) {
        if (!serverErrorAlreadyShown(err)) notify.error(err instanceof Error ? err.message : "Couldn't save the voice.");
        throw err;
      }
      clearOwn();
    },
    [overrideVoiceId, selectedBot, botDefaultVoice, isAdmin, queryClient, setEntry],
  );

  return {
    ttsUp,
    voiceUnavailableReason,
    voices,
    voicesLoading,
    voicesFailed,
    voiceLoading,
    overrideVoiceId,
    effectiveVoiceId,
    setVoice,
    speed,
    setSpeed,
    reloadVoices,
  };
}

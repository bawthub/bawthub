"use client";

import { useCallback, useEffect, useState } from "react";
import { createTtsSettingsApi, type TtsConfig, type VoiceProvider } from "@/app/(app)/(dashboard)/tools/tts/ttsSettingsApi";
import type { MultiProviderVoice } from "../../BawtHubConfigurator";
import type { RuntimeSettingsResponse } from "@/app/tools/api";
import { useClearVoiceOverrides } from "../useChatVoiceControls";
import { fetchBots, type BotRecord } from "@/lib/useBots";

export function canRenameVoice(voice: MultiProviderVoice): boolean {
  return ["moshi", "azure", "grok", "pocket"].includes(voice.provider);
}

type SavedVoice = { provider: VoiceProvider; id: string; enabled: boolean; config: object };

/** The saved (added) row behind a picker voice, or null for an uncurated catalog voice. */
export function savedVoiceRow(voice: MultiProviderVoice, config: TtsConfig): SavedVoice | null {
  if (!canRenameVoice(voice)) return null;
  const provider = voice.provider as VoiceProvider;
  const section = config.providers[provider];
  // The exact row first: two saved Moshi voices can share one recording.
  const saved = section?.voices.find((row) => row.id === voice.id) ?? section?.voices.find((row) =>
    (provider === "moshi" && row.config && "path_on_server" in row.config && row.config.path_on_server === voice.extras?.path_on_server));
  return saved ? { provider, id: saved.id, enabled: saved.enabled, config: saved.config } : null;
}

/** Rename only saved voices, preserving their provider-specific configuration. */
export function renameTarget(voice: MultiProviderVoice, config: TtsConfig): SavedVoice {
  if (!canRenameVoice(voice)) throw new Error("This voice cannot be renamed here");
  const saved = savedVoiceRow(voice, config);
  if (saved) return saved;
  // PUT on an uncurated voice would create the first curated row. The picker
  // would then hide every other provider voice; naming must not curate.
  throw new Error("Add this voice first, then rename it in chat");
}

/**
 * Every voice ID something speaks with by default: the global default plus
 * each bot's own and effective voice, inactive bots included. Removing one
 * would silence whatever inherits it.
 */
export function defaultVoiceIds(globalDefault: string | null, bots: readonly Pick<BotRecord, "default_voice" | "effective_voice">[]): string[] {
  const ids = [globalDefault, ...bots.flatMap((b) => [b.default_voice, b.effective_voice])];
  return [...new Set(ids.filter((id): id is string => !!id))];
}

/**
 * Protected identities in both spellings: the raw default IDs and the saved
 * rows they resolve to through the catalog (a Moshi catalog seed maps to its
 * saved row by path), so an alias can't reach a protected row.
 */
export function protectedVoiceIds(defaultIds: readonly string[], catalog: readonly MultiProviderVoice[], config: TtsConfig): Set<string> {
  const ids = new Set(defaultIds);
  for (const id of defaultIds) {
    for (const voice of catalog) {
      if (voice.id !== id) continue;
      const saved = savedVoiceRow(voice, config);
      if (saved) ids.add(saved.id);
    }
  }
  return ids;
}

const DEFAULT_MESSAGE = "It's a default voice: the global default or some bot's own voice. Pick another default there first.";

/**
 * Remove only added voices (TASK-2138). A provider's built-in catalog voice
 * has no saved row to delete, and no default (global, or any bot's) can be
 * pulled out from under what inherits it: change the default first.
 */
export function deleteTarget(voice: MultiProviderVoice, config: TtsConfig, protectedIds: ReadonlySet<string>): SavedVoice {
  if (protectedIds.has(voice.id)) throw new Error(DEFAULT_MESSAGE);
  const saved = canRenameVoice(voice) ? savedVoiceRow(voice, config) : null;
  if (!saved) throw new Error("Only voices you added can be removed");
  if (protectedIds.has(saved.id)) throw new Error(DEFAULT_MESSAGE);
  return saved;
}

export function removeBlockReason(voice: MultiProviderVoice, config: TtsConfig, protectedIds: ReadonlySet<string>): string | null | undefined {
  if (!savedVoiceRow(voice, config)) return undefined;
  try { deleteTarget(voice, config, protectedIds); return null; } catch (err) { return (err as Error).message; }
}

async function fetchGlobalDefaultVoice(): Promise<string | null> {
  const res = await fetch("/api/chat/proxy/v1/settings?scope_type=global", { cache: "no-store" });
  if (!res.ok) throw new Error("Could not check the default voice");
  const data = (await res.json()) as RuntimeSettingsResponse;
  const value = data.settings?.find((setting) => setting.key === "default_voice")?.value;
  return typeof value === "string" && value ? value : null;
}

/** Fresh config plus protected IDs; throws when either can't be verified. */
async function loadDeleteGuard(backendServerUrl: string, catalog: readonly MultiProviderVoice[]) {
  const api = createTtsSettingsApi(backendServerUrl);
  const [config, globalDefault, bots] = await Promise.all([api.getConfig(), fetchGlobalDefaultVoice(), fetchBots()]);
  return { api, config, protectedIds: protectedVoiceIds(defaultVoiceIds(globalDefault, bots), catalog, config) };
}

/**
 * Whether a voice can be removed: null when it can, the reason when it's a
 * default, undefined when it isn't an added voice or that isn't known yet.
 * Re-checks the saved config and defaults whenever the voice list changes
 * (open, add, rename, delete); the delete itself always checks afresh.
 */
export function useRemovableVoices(
  backendServerUrl: string | null,
  voices: readonly MultiProviderVoice[],
): (voice: MultiProviderVoice) => string | null | undefined {
  const [guard, setGuard] = useState<{ config: TtsConfig; protectedIds: Set<string> } | null>(null);
  useEffect(() => {
    if (!backendServerUrl) return;
    let live = true;
    loadDeleteGuard(backendServerUrl, voices)
      .then(({ config, protectedIds }) => { if (live) setGuard({ config, protectedIds }); })
      .catch(() => { if (live) setGuard(null); });
    return () => { live = false; };
  }, [backendServerUrl, voices]);
  return useCallback((voice: MultiProviderVoice) => {
    return guard ? removeBlockReason(voice, guard.config, guard.protectedIds) : undefined;
  }, [guard]);
}

/** Every ID that speaks with this saved row: its own and its catalog aliases. */
export function savedVoiceAliases(target: { provider: string; id: string }, catalog: readonly MultiProviderVoice[], config: TtsConfig): Set<string> {
  return new Set([target.id, ...catalog.filter((v) => v.provider === target.provider && savedVoiceRow(v, config)?.id === target.id).map((v) => v.id)]);
}

/**
 * Delete an added voice after a fresh default check, then refresh the list.
 * Every chat that picked it is cleared, so those bots fall back to their default.
 */
export function useDeleteVoice(
  backendServerUrl: string | null,
  reloadVoices: () => Promise<MultiProviderVoice[]>,
  voices: readonly MultiProviderVoice[],
) {
  const clearOverrides = useClearVoiceOverrides();
  return useCallback(async (voice: MultiProviderVoice) => {
    if (!backendServerUrl) throw new Error("Voice settings are unavailable");
    const { api, config, protectedIds } = await loadDeleteGuard(backendServerUrl, voices);
    const target = deleteTarget(voice, config, protectedIds);
    await api.deleteVoice(target.provider, target.id);
    clearOverrides(savedVoiceAliases(target, voices, config));
    await reloadVoices();
  }, [backendServerUrl, reloadVoices, voices, clearOverrides]);
}

export function useRenameVoice(backendServerUrl: string | null, reloadVoices: () => Promise<MultiProviderVoice[]>) {
  return useCallback(async (voice: MultiProviderVoice, label: string) => {
    const name = label.trim();
    if (!name || name.length > 128) throw new Error("Enter a name up to 128 characters");
    if (!backendServerUrl) throw new Error("Voice settings are unavailable");
    const api = createTtsSettingsApi(backendServerUrl);
    const target = renameTarget(voice, await api.getConfig());
    await api.putVoice(target.provider, target.id, { name, enabled: target.enabled, config: target.config });
    await reloadVoices();
  }, [backendServerUrl, reloadVoices]);
}

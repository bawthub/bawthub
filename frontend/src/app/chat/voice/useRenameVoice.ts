"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createTtsSettingsApi, type TtsConfig, type VoiceProvider } from "@/app/(app)/(dashboard)/tools/tts/ttsSettingsApi";
import { engineVoiceArg, type MultiProviderVoice } from "../../BawtHubConfigurator";
import { toolsApi } from "@/app/tools/api";
import { runtimeSetting } from "@/app/tools/runtimeSettings";
import { useClearVoiceOverrides } from "../useChatVoiceControls";
import { fetchBots, type BotRecord } from "@/lib/useBots";
import { forgetListedClips } from "@/app/voiceCatalog/useVoiceAudition";
import type { ManagedVoice } from "./VoiceRow";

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

/**
 * The saved row a Rename or Delete panel was opened on. Only that ID counts:
 * looking the voice up again could land on another row with its recording.
 */
function openedRow(voice: MultiProviderVoice, config: TtsConfig, savedId: string): SavedVoice {
  const saved = savedVoiceRow({ ...voice, id: savedId, extras: {} as MultiProviderVoice["extras"] }, config);
  if (!saved) throw new Error("This voice was already deleted.");
  return saved;
}

/** Rename only saved voices, preserving their provider-specific configuration. */
export function renameTarget(voice: MultiProviderVoice, config: TtsConfig, savedId?: string): SavedVoice {
  if (!canRenameVoice(voice)) throw new Error("This voice cannot be renamed here");
  const saved = savedId === undefined ? savedVoiceRow(voice, config) : openedRow(voice, config, savedId);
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

const DEFAULT_MESSAGE = "This voice is in use: it's the default, or a bot speaks with it. Choose another there first.";

/**
 * A saved mix that would lose this ingredient, or null. A mix names its voices
 * by recording, so another saved voice on the same recording still covers it.
 */
export function mixUsing(saved: { provider: string; id: string }, config: TtsConfig): string | null {
  if (saved.provider !== "moshi") return null;
  const rows = config.providers.moshi.voices;
  const target = rows.find((row) => row.id === saved.id);
  if (!target || target.config.mix?.length) return null;
  const path = target.config.path_on_server;
  if (rows.some((row) => row.id !== saved.id && !row.config.mix?.length && row.config.path_on_server === path)) return null;
  return rows.find((row) => row.config.mix?.some((part) => part.path === path))?.name ?? null;
}

/**
 * Delete only added voices (TASK-2138). A provider's built-in catalog voice
 * has no saved row to delete, and neither a default (global, or any bot's) nor
 * a saved mix's ingredient can be pulled out from under what uses it.
 */
export function deleteTarget(voice: MultiProviderVoice, config: TtsConfig, protectedIds: ReadonlySet<string>, savedId?: string): SavedVoice {
  if (protectedIds.has(voice.id)) throw new Error(DEFAULT_MESSAGE);
  const saved = !canRenameVoice(voice) ? null : savedId === undefined ? savedVoiceRow(voice, config) : openedRow(voice, config, savedId);
  if (!saved) throw new Error("Only voices you added can be deleted");
  if (protectedIds.has(saved.id)) throw new Error(DEFAULT_MESSAGE);
  const mix = mixUsing(saved, config);
  if (mix) throw new Error(`Your mix “${mix}” uses this voice. Change or delete that mix first.`);
  return saved;
}

export function removeBlockReason(voice: MultiProviderVoice, config: TtsConfig, protectedIds: ReadonlySet<string>): string | null | undefined {
  if (!savedVoiceRow(voice, config)) return undefined;
  try { deleteTarget(voice, config, protectedIds); return null; } catch (err) { return (err as Error).message; }
}

async function fetchGlobalDefaultVoice(): Promise<string | null> {
  const data = await toolsApi.getRuntimeSettings("global").catch(() => { throw new Error("Could not check the default voice"); });
  const value = runtimeSetting(data, "default_voice");
  return typeof value === "string" && value ? value : null;
}

/** Every listed voice, unavailable engines included, so an alias of a sleeping engine still resolves. */
async function fetchFullCatalog(backendServerUrl: string): Promise<MultiProviderVoice[]> {
  const res = await fetch(`${backendServerUrl}/v1/tts/voices?only_available=false`, { cache: "no-store" });
  if (!res.ok) throw new Error("Could not check which voices are in use");
  const data = (await res.json()) as { voices?: MultiProviderVoice[] };
  if (!Array.isArray(data.voices)) throw new Error("Could not check which voices are in use");
  return data.voices;
}

type DeleteGuard = { config: TtsConfig; catalog: MultiProviderVoice[]; protectedIds: Set<string> };

/** Fresh config, catalog and protected IDs; throws when any can't be verified. `onConfig` gets the config as soon as it's in. */
async function loadDeleteGuard(
  backendServerUrl: string, onConfig?: (config: TtsConfig) => void,
): Promise<DeleteGuard & { api: ReturnType<typeof createTtsSettingsApi> }> {
  const api = createTtsSettingsApi(backendServerUrl);
  const [config, catalog, globalDefault, bots] = await Promise.all([
    api.getConfig().then((read) => { onConfig?.(read); return read; }), fetchFullCatalog(backendServerUrl), fetchGlobalDefaultVoice(), fetchBots()]);
  return { api, config, catalog, protectedIds: protectedVoiceIds(defaultVoiceIds(globalDefault, bots), catalog, config) };
}

/** Every ID that speaks with this saved row: its own and its catalog aliases. */
export function savedVoiceAliases(target: { provider: string; id: string }, catalog: readonly MultiProviderVoice[], config: TtsConfig): Set<string> {
  return new Set([target.id, ...catalog.filter((v) => v.provider === target.provider && savedVoiceRow(v, config)?.id === target.id).map((v) => v.id)]);
}

type MoshiRows = TtsConfig["providers"]["moshi"]["voices"];

/** The saved voice whose speed a reply uses: as in voice_speed.py, an enabled one on this recording first. */
export function speakingRow(voices: MoshiRows, path: string) {
  const rows = voices.filter((v) => v.config.path_on_server === path);
  return rows.find((v) => v.enabled) ?? rows[0] ?? null;
}

/** The saved voice a reply on this recording uses, with its speed; null when nobody saved it. */
async function readMoshiSpeed(backendServerUrl: string, path: string): Promise<{ id: string; name: string; speed: number } | null> {
  const row = speakingRow((await createTtsSettingsApi(backendServerUrl).getConfig()).providers.moshi.voices, path);
  return row && { id: row.id, name: row.name, speed: row.config.speed ?? 1 };
}

/** A voice's own speed, for a bot with none of its own: only a Moshi voice saves one. Null when it can't be read. */
export async function voiceOwnSpeed(backendServerUrl: string | null, moshiPath: string | undefined): Promise<number | null> {
  if (!moshiPath) return 1;
  if (!backendServerUrl) return null;
  return readMoshiSpeed(backendServerUrl, moshiPath).then((saved) => saved?.speed ?? 1, () => null);
}

/** Save one voice's speed over its latest saved row, so a rename made meanwhile is kept. */
async function saveMoshiSpeed(backendServerUrl: string, savedId: string, speed: number) {
  const api = createTtsSettingsApi(backendServerUrl);
  const rows = (await api.getConfig()).providers.moshi.voices;
  const row = rows.find((v) => v.id === savedId);
  if (!row) throw new Error("This voice was already deleted.");
  const saved = await api.putVoice<typeof row.config>("moshi", row.id, {
    name: row.name, enabled: row.enabled, config: { ...row.config, speed: speed === 1 ? undefined : speed },
  });
  forgetListedClips();
  return { rows, saved };
}

export interface VoiceManagement {
  /** The saved row behind a voice: only those can be renamed or deleted. Null until that's known. */
  savedId: (voice: MultiProviderVoice) => string | null;
  /** The global default, or some bot's own voice. */
  inUse: (voice: MultiProviderVoice) => boolean;
  /** Why a saved voice can't be deleted; null when it can. */
  deleteBlocked: (voice: MultiProviderVoice) => string | null;
  /** These act on `savedId`, the row the panel was opened on, or fail if it's gone. */
  rename: (voice: MultiProviderVoice, name: string, savedId: string) => Promise<void>;
  remove: (voice: MultiProviderVoice, savedId: string) => Promise<void>;
  /** The saved playback speed, 1 being normal. */
  speed: (savedId: string) => number;
  setSpeed: (voice: MultiProviderVoice, speed: number, savedId: string) => Promise<void>;
  /** The saved row whose speed this voice's replies use; null when it has none to set. */
  speaking: (voice: MultiProviderVoice) => { savedId: string; name: string } | null;
}

/** What the shared row offers for a saved voice. Only Moshi keeps a speed per voice (TASK-3838). */
export const voiceActions = (manage: VoiceManagement, voice: MultiProviderVoice, savedId: string): ManagedVoice => ({
  savedId,
  onRename: (name, id) => manage.rename(voice, name, id),
  onDelete: (id) => manage.remove(voice, id),
  ...(voice.provider === "moshi" && {
    speed: manage.speed(savedId),
    onSpeed: (speed: number, id: string) => manage.setSpeed(voice, speed, id),
  }),
});

/**
 * TASK-3829: Rename, Delete and Speed for every voice list, with one set of rules.
 * What a row may offer is re-read whenever `voices` changes (open, add,
 * rename, delete); a delete always checks afresh first. Deleting clears every
 * chat that picked the voice, so those bots fall back to their default.
 * `reload` refreshes the caller's list.
 */
export function useVoiceManagement(
  backendServerUrl: string | null, voices: readonly MultiProviderVoice[], reload: () => Promise<unknown>,
): VoiceManagement {
  const clearOverrides = useClearVoiceOverrides();
  const [guard, setGuard] = useState<DeleteGuard | null>(null);
  // Speeds don't wait for the guard's slower bot and default checks, and a read
  // that began before a save can't put the old speed back.
  const [moshi, setMoshi] = useState<MoshiRows | null>(null);
  const speedRead = useRef(0);
  useEffect(() => {
    if (!backendServerUrl) return;
    let live = true;
    const read = ++speedRead.current;
    loadDeleteGuard(backendServerUrl, (config) => { if (live && read === speedRead.current) setMoshi(config.providers.moshi.voices); })
      .then((next) => { if (live) setGuard(next); })
      .catch(() => { if (live) setGuard(null); });
    return () => { live = false; };
  }, [backendServerUrl, voices]);

  const rename = useCallback(async (voice: MultiProviderVoice, label: string, savedId: string) => {
    const name = label.trim();
    if (!name || name.length > 128) throw new Error("Enter a name up to 128 characters");
    if (!backendServerUrl) throw new Error("Voice settings are unavailable");
    const api = createTtsSettingsApi(backendServerUrl);
    const target = renameTarget(voice, await api.getConfig(), savedId);
    await api.putVoice(target.provider, target.id, { name, enabled: target.enabled, config: target.config });
    await reload();
  }, [backendServerUrl, reload]);

  const setSpeed = useCallback(async (voice: MultiProviderVoice, speed: number, savedId: string) => {
    if (!backendServerUrl) throw new Error("Voice settings are unavailable");
    if (voice.provider !== "moshi") throw new Error("This voice was already deleted.");
    const { rows, saved } = await saveMoshiSpeed(backendServerUrl, savedId, speed);
    // Show it now: a list whose voices look the same isn't read again.
    speedRead.current++;
    setMoshi((shown) => (shown ?? rows).map((v) => (v.id === saved.id ? saved : v)));
    await reload();
  }, [backendServerUrl, reload]);

  const remove = useCallback(async (voice: MultiProviderVoice, savedId: string) => {
    if (!backendServerUrl) throw new Error("Voice settings are unavailable");
    const { api, config, catalog, protectedIds } = await loadDeleteGuard(backendServerUrl);
    const target = deleteTarget(voice, config, protectedIds, savedId);
    await api.deleteVoice(target.provider, target.id);
    clearOverrides(savedVoiceAliases(target, catalog, config));
    await reload();
  }, [backendServerUrl, reload, clearOverrides]);

  return useMemo(() => {
    const savedOf = (voice: MultiProviderVoice) => (guard ? savedVoiceRow(voice, guard.config) : null);
    return {
      savedId: (voice) => savedOf(voice)?.id ?? null,
      inUse: (voice) => !!guard && (guard.protectedIds.has(voice.id) || guard.protectedIds.has(savedOf(voice)?.id ?? "")),
      deleteBlocked: (voice) => (guard ? removeBlockReason(voice, guard.config, guard.protectedIds) ?? null : null),
      speed: (savedId) => moshi?.find((row) => row.id === savedId)?.config.speed ?? 1,
      speaking: (voice) => {
        const row = voice.provider === "moshi" && moshi ? speakingRow(moshi, engineVoiceArg(voice)) : null;
        return row && { savedId: row.id, name: row.name };
      },
      rename, remove, setSpeed,
    };
  }, [guard, moshi, rename, remove, setSpeed]);
}

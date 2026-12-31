"use client";

/**
 * Backing state for the chat Add voice sheet (TASK-1797): what can be added
 * (shared voice library + Azure catalog), what is already curated, and the
 * save itself through the same TTS settings API as Tools → TTS.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { createTtsSettingsApi, type TtsConfig } from "@/app/(app)/(dashboard)/tools/tts/ttsSettingsApi";
import { buildAddableVoices, fetchGrokCatalog, findDisabledVoice, findSavedVoice, savedOnlyRows, type AddableVoice, type AddProvider, type GrokCatalogVoice } from "@/app/voiceCatalog/addableVoices";
import { pocketCloneForm, pocketVoiceId } from "@/app/voiceCatalog/moshiVoiceLibrary";
import { useVoiceLibrary } from "@/app/voiceCatalog/useVoiceLibrary";

export type AddedVoice = { provider: AddProvider; id: string; path?: string };

/** An already-added row as the voice the picker should look for (its "Use"). */
export function addedFromRow(row: AddableVoice): AddedVoice {
  if ("saved" in row) return { provider: row.provider, id: row.saved.id, path: row.saved.path };
  return row.provider === "azure" ?{ provider: "azure", id: row.azure.id }
    : row.provider === "grok" ? { provider: "grok", id: row.grok.id }
      : row.provider === "pocket" ? { provider: "pocket", id: `pocket:${pocketVoiceId(row.entry)}` }
        : { provider: "moshi", id: row.entry.id, path: row.entry.path };
}

type ProviderStatus = {
  name: string; configured?: boolean; healthy?: boolean; extras?: { cloning?: unknown; power?: unknown; paused?: unknown };
};

/**
 * TASK-2658: which add sources this install can run, from /v1/tts/providers,
 * and one plain sentence for each it can't. `providers` null (status unknown)
 * keeps Moshi offered and says nothing, rather than guessing it away.
 */
export function addSources(providers: ProviderStatus[] | null, pocketOn: boolean) {
  const status = (name: string) => providers?.find((p) => p.name === name);
  const moshi = status("moshi");
  // An idle-sleeping Moshi reports unhealthy but wakes on the next use.
  const moshiAsleep = typeof moshi?.extras?.power === "string" && moshi.extras.power !== "awake";
  const moshiOn = providers === null || (!!moshi?.configured && (!!moshi.healthy || moshiAsleep));
  // Older voice backends don't report cloning; keep offering it there.
  const cloning = status("pocket")?.extras?.cloning;
  const pocketCloneOn = pocketOn && cloning !== false;
  const azure = status("azure");
  const azureOn = !!azure?.configured && !!azure.healthy;
  // Connected, but the Azure plan's call quota ran out: only Azure's reset or a bigger plan helps.
  const azurePaused = !!azure?.extras?.paused;
  const grok = status("grok");
  const grokOn = !!grok?.configured && !!grok.healthy;
  const unavailable: string[] = [];
  /** Per source that's off: what a saved voice of it needs before it can play. */
  const needs: Partial<Record<AddProvider, string>> = {};
  if (providers !== null) {
    if (!moshiOn) unavailable.push("Moshi voices need a Moshi voice server. To use one on another machine, add it in Settings › Integrations › Moshi server.");
    // TASK-2664: Pocket without cloning keeps its chip; the sheet links to turning cloning on.
    if (!azureOn) unavailable.push(!azure?.configured ? "Azure voices need Azure Speech connected first."
      : azurePaused ? "Azure voices can't speak right now: your Azure plan is out of calls. They come back when Azure resets it, or sooner on a bigger plan."
        : "Azure voices aren't reachable right now.");
    if (!moshiOn) needs.moshi = moshi?.configured ? "Moshi isn't reachable right now" : "Needs a Moshi voice server";
    if (!pocketOn) needs.pocket = "Pocket is turned off";
    if (!azureOn) needs.azure = !azure?.configured ? "Needs Azure Speech connected"
      : azurePaused ? "Your Azure plan is out of calls right now" : "Azure isn't reachable right now";
    if (!grokOn) needs.grok = grok?.configured ? "Grok isn't reachable right now" : "Needs xAI connected";
    if (!grokOn) unavailable.push(grok?.configured ? "Grok voices aren't reachable right now." : "Grok voices need xAI connected first.");
  }
  return { moshiOn, pocketCloneOn, azureOn, grokOn, unavailable, needs };
}

/** The Voices page's own config and provider status: rows, counts and its
 *  settings windows then all read and write one copy, and Refresh TTS
 *  reaches the rows too (TASK-3845). */
export type SharedTtsConfig = {
  config: TtsConfig; setConfig: (config: TtsConfig) => void;
  /** Null while unread (`providersRead` false) or when the read gave no usable answer. */
  providers: ProviderStatus[] | null; providersRead: boolean;
};

/** TASK-3711: every source this install can run loads at once; the browser
 *  shows them grouped by provider. */
export function useAddVoice(backendServerUrl: string, shared?: SharedTtsConfig, { showHidden = false }: {
  /** List saved voices that are switched off in pickers too, marked `hidden`. */
  showHidden?: boolean;
} = {}) {
  const api = useMemo(() => createTtsSettingsApi(backendServerUrl), [backendServerUrl]);
  const [ownConfig, setOwnConfig] = useState<TtsConfig | null>(null);
  const config = shared?.config ?? ownConfig;
  const setShared = shared?.setConfig;
  const isShared = !!shared;
  const [ownProvidersRead, setProvidersRead] = useState(false);
  const refresh = useCallback(async () => { (setShared ?? setOwnConfig)(await api.getConfig()); }, [api, setShared]);
  const [ownProviders, setProviders] = useState<ProviderStatus[] | null>(null);
  const providers = shared ? shared.providers : ownProviders;
  const providersRead = shared ? shared.providersRead : ownProvidersRead;
  const [grokVoices, setGrokVoices] = useState<GrokCatalogVoice[] | null>(null);
  const [grokError, setGrokError] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  useEffect(() => {
    if (!backendServerUrl || isShared) return;
    let cancelled = false;
    void Promise.all([
      api.getConfig(),
      fetch(`${backendServerUrl}/v1/tts/providers`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null) as Promise<{ providers?: ProviderStatus[] } | null>)
        .catch(() => null),
    ]).then(([cfg, status]) => {
      if (cancelled) return;
      setOwnConfig(cfg);
      setProvidersRead(true);
      setProviders(Array.isArray(status?.providers) ? status.providers : null);
    }).catch((err: unknown) => {
      if (!cancelled) setConfigError(err instanceof Error ? err.message : "Could not load TTS settings");
    });
    return () => { cancelled = true; };
  }, [api, backendServerUrl, isShared]);

  const pocketEnabled = config?.providers.pocket?.settings.enabled === true;
  const { moshiOn, pocketCloneOn: pocketOn, azureOn, grokOn, unavailable, needs } = useMemo(
    () => addSources(providers, pocketEnabled), [providers, pocketEnabled]);

  useEffect(() => {
    if (!grokOn || grokVoices !== null) return;
    let cancelled = false;
    void fetchGrokCatalog(backendServerUrl)
      .then((voices) => { if (!cancelled) setGrokVoices(voices); })
      .catch((err: unknown) => { if (!cancelled) { setGrokError(err instanceof Error ? err.message : "Grok voices unavailable"); setGrokVoices([]); } });
    return () => { cancelled = true; };
  }, [backendServerUrl, grokOn, grokVoices]);

  const wantLibraries = !!config && (moshiOn || pocketOn);
  const library = useVoiceLibrary({
    backendServerUrl,
    embeddingSuffix: config?.moshi_embedding_suffix ?? null,
    wantAzure: azureOn,
    wantLibraries,
  });

  const existing = useMemo(() => {
    if (!config) return null;
    const on = <T extends { enabled: boolean }>(list: T[]) => list.filter((v) => v.enabled);
    return {
      moshiPaths: new Set(on(config.providers.moshi.voices).map((v) => v.config.path_on_server)),
      azureIds: new Set(on(config.providers.azure.voices).map((v) => v.id)),
      grokIds: new Set(on(config.providers.grok.voices).map((v) => v.id)),
      pocketIds: new Set(on(config.providers.pocket?.voices ?? []).map((v) => v.id)),
    };
  }, [config]);
  const markHidden = useCallback((row: AddableVoice): AddableVoice =>
    showHidden && config && !row.added && findDisabledVoice(row, config.providers) ? { ...row, hidden: true } : row, [showHidden, config]);
  const rows = useMemo<AddableVoice[]>(() => {
    if (!existing || !config) return [];
    const built = buildAddableVoices(library.libraries, library.azureVoices, { pocketOn, existing, grokVoices: grokVoices ?? [] }).map(markHidden);
    const { moshi, pocket, azure, grok } = config.providers;
    const saved = [
      ...moshi.voices.map((v) => ({ provider: "moshi" as const, id: v.id, name: v.name, path: v.config.path_on_server, enabled: v.enabled })),
      ...([["pocket", pocket?.voices ?? []], ["azure", azure.voices], ["grok", grok.voices]] as const)
        .flatMap(([provider, voices]) => voices.map((v) => ({ provider, id: v.id, name: v.name, enabled: v.enabled }))),
    ];
    // Shown voices first: one of those is what a shared catalog row stands for.
    const listed = [...saved.filter((v) => v.enabled), ...(showHidden ? saved.filter((v) => !v.enabled) : [])];
    return [...built, ...savedOnlyRows(built, listed)];
  }, [existing, config, library.libraries, library.azureVoices, pocketOn, grokVoices, markHidden, showHidden]);
  /** Local library recordings (TASK-2133) as Pocket clone rows. */
  const pocketIds = useMemo(() => existing?.pocketIds ?? new Set<string>(), [existing]);

  /** Curate the voice; resolves to what the picker should look for. */
  const add = useCallback(async (row: AddableVoice): Promise<AddedVoice> => {
    let added: AddedVoice;
    const stale = config ? (row.hidden ? findSavedVoice : findDisabledVoice)(row, config.providers) : null;
    if (stale) {
      // Re-enable the curated entry as stored; a Pocket clone can't be re-registered under its id.
      const provider = row.provider, voice = stale;
      await api.putVoice(provider, voice.id, { name: voice.name, enabled: true, config: voice.config });
      added = { provider, id: voice.id, path: (voice.config as { path_on_server?: string }).path_on_server };
    } else if ("saved" in row) {
      return addedFromRow(row);
    } else if (row.provider === "azure") {
      await api.putVoice("azure", row.azure.id, { name: row.azure.name || row.azure.id, enabled: true, config: {} });
      added = { provider: "azure", id: row.azure.id };
    } else if (row.provider === "grok") {
      await api.putVoice("grok", row.grok.id, { name: row.grok.name || row.grok.id, enabled: true, config: {} });
      added = { provider: "grok", id: row.grok.id };
    } else if (row.provider === "pocket") {
      const saved = await api.registerPocketVoice(await pocketCloneForm(row.entry));
      added = { provider: "pocket", id: saved.id };
    } else {
      const { entry } = row;
      await api.putVoice("moshi", entry.id, { name: entry.label, enabled: true, config: { path_on_server: entry.path } });
      added = { provider: "moshi", id: entry.id, path: entry.path };
    }
    // Refresh the curated set so the row reads "Added" without a reload.
    await refresh();
    return added;
  }, [api, config, refresh]);
  const registerPocket = useCallback(async (body: FormData) => {
    const saved = await api.registerPocketVoice(body);
    await refresh();
    return saved;
  }, [api, refresh]);
  const savedOf = useCallback((row: AddableVoice) => config ? findSavedVoice(row, config.providers) : null, [config]);

  const configLoading = !config && !configError;
  const loadingBy: Record<AddProvider, boolean> = {
    moshi: configLoading || library.loading,
    pocket: configLoading || library.loading,
    azure: configLoading || (azureOn && library.azureVoices === null && !library.azureError),
    grok: configLoading || (grokOn && grokVoices === null && !grokError),
  };
  const libraryFailed = Object.values(library.libraryErrors).some(Boolean);
  /** The provider's voices couldn't be read, so "none" would be a guess. */
  const failedBy: Record<AddProvider, boolean> = {
    moshi: !!configError || libraryFailed,
    pocket: !!configError || libraryFailed,
    azure: !!configError || !!library.azureError,
    grok: !!configError || !!grokError,
  };
  const errors = [configError, library.azureError, grokError, ...Object.values(library.libraryErrors)].filter(Boolean) as string[];
  // `pocketOn` here means Pocket can copy a voice: every Pocket row in this sheet is a clone.
  const counted = (on: boolean): Record<AddProvider, number> => {
    const count = (list: { enabled: boolean }[] = []) => list.filter((v) => v.enabled === on).length;
    const p = config?.providers;
    return { moshi: count(p?.moshi.voices), pocket: count(p?.pocket?.voices), azure: count(p?.azure.voices), grok: count(p?.grok.voices) };
  };
  return { rows, markHidden, pocketIds, loadingBy, failedBy, azureLoading: library.azureLoading, errors, moshiOn, azureOn, grokOn, pocketOn, unavailable, needs, sourcesKnown: !!config && providersRead, add, registerPocket, savedOf, refresh, pocketNeedsCloning: pocketEnabled && !pocketOn && providers !== null,
    /** Curated voices per provider (enabled), for the page's "N added". */
    addedCount: counted(true),
    /** Saved but switched off in pickers; none unless `showHidden`. */
    hiddenCount: showHidden ? counted(false) : null };
}

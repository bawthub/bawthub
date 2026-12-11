"use client";

/**
 * Backing state for the chat Add voice sheet (TASK-1797): what can be added
 * (shared voice library + Azure catalog), what is already curated, and the
 * save itself through the same TTS settings API as Tools → TTS.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { createTtsSettingsApi, type TtsConfig } from "@/app/(app)/(dashboard)/tools/tts/ttsSettingsApi";
import { buildAddableVoices, fetchGrokCatalog, findDisabledVoice, type AddableVoice, type AddProvider, type GrokCatalogVoice } from "@/lib/voiceCatalog/addableVoices";
import { pocketCloneForm } from "@/lib/voiceCatalog/moshiVoiceLibrary";
import { useVoiceLibrary } from "@/lib/voiceCatalog/useVoiceLibrary";

export type AddedVoice = { provider: AddProvider; id: string; path?: string };

type ProviderStatus = {
  name: string; configured?: boolean; healthy?: boolean; extras?: { cloning?: unknown; power?: unknown };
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
  const azureOn = !!status("azure")?.configured;
  const grok = status("grok");
  const grokOn = !!grok?.configured && !!grok.healthy;
  const unavailable: string[] = [];
  if (providers !== null) {
    if (!moshiOn) unavailable.push("Moshi voices need a Moshi voice server. To use one on another machine, add it in Settings › Integrations › Moshi server.");
    // TASK-2664: Pocket without cloning keeps its chip; the sheet links to turning cloning on.
    if (!azureOn) unavailable.push("Azure voices need Azure Speech connected first.");
    if (!grokOn) unavailable.push(grok?.configured ? "Grok voices aren't reachable right now." : "Grok voices need xAI connected first.");
  }
  return { moshiOn, pocketCloneOn, azureOn, grokOn, unavailable };
}

export function useAddVoice(backendServerUrl: string, provider: AddProvider | null) {
  const api = useMemo(() => createTtsSettingsApi(backendServerUrl), [backendServerUrl]);
  const [config, setConfig] = useState<TtsConfig | null>(null);
  const [providers, setProviders] = useState<ProviderStatus[] | null>(null);
  const [grokVoices, setGrokVoices] = useState<GrokCatalogVoice[] | null>(null);
  const [grokError, setGrokError] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  useEffect(() => {
    if (!backendServerUrl) return;
    let cancelled = false;
    void Promise.all([
      api.getConfig(),
      fetch(`${backendServerUrl}/v1/tts/providers`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null) as Promise<{ providers?: ProviderStatus[] } | null>)
        .catch(() => null),
    ]).then(([cfg, status]) => {
      if (cancelled) return;
      setConfig(cfg);
      setProviders(Array.isArray(status?.providers) ? status.providers : null);
    }).catch((err: unknown) => {
      if (!cancelled) setConfigError(err instanceof Error ? err.message : "Could not load TTS settings");
    });
    return () => { cancelled = true; };
  }, [api, backendServerUrl]);

  const pocketEnabled = config?.providers.pocket?.settings.enabled === true;
  const { moshiOn, pocketCloneOn: pocketOn, azureOn, grokOn, unavailable } = useMemo(
    () => addSources(providers, pocketEnabled), [providers, pocketEnabled]);

  useEffect(() => {
    if (!grokOn || provider !== "grok" || grokVoices !== null) return;
    let cancelled = false;
    void fetchGrokCatalog(backendServerUrl)
      .then((voices) => { if (!cancelled) setGrokVoices(voices); })
      .catch((err: unknown) => { if (!cancelled) { setGrokError(err instanceof Error ? err.message : "Grok voices unavailable"); setGrokVoices([]); } });
    return () => { cancelled = true; };
  }, [backendServerUrl, grokOn, provider, grokVoices]);

  const wantLibraries = provider === "moshi" || provider === "pocket";
  const library = useVoiceLibrary({
    backendServerUrl,
    embeddingSuffix: config?.moshi_embedding_suffix ?? null,
    wantAzure: azureOn && provider === "azure",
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
  const rows = useMemo<AddableVoice[]>(() => {
    if (!existing) return [];
    return buildAddableVoices(library.libraries, library.azureVoices, { pocketOn, existing, grokVoices: grokVoices ?? [] });
  }, [existing, library.libraries, library.azureVoices, pocketOn, grokVoices]);
  /** Local library recordings (TASK-2133) as Pocket clone rows. */
  const pocketIds = useMemo(() => existing?.pocketIds ?? new Set<string>(), [existing]);

  /** Curate the voice; resolves to what the picker should look for. */
  const add = useCallback(async (row: AddableVoice): Promise<AddedVoice> => {
    let added: AddedVoice;
    const stale = config ? findDisabledVoice(row, config.providers) : null;
    if (stale) {
      // Re-enable the curated entry as stored; a Pocket clone can't be re-registered under its id.
      const provider = row.provider, voice = stale;
      await api.putVoice(provider, voice.id, { name: voice.name, enabled: true, config: voice.config });
      added = row.provider === "moshi"
        ? { provider, id: voice.id, path: row.entry.path }
        : { provider, id: voice.id };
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
    setConfig(await api.getConfig());
    return added;
  }, [api, config]);

  const loading = !config && !configError ? true :
    library.loading || (provider === "azure" && azureOn && library.azureVoices === null && !library.azureError) ||
    (provider === "grok" && grokOn && grokVoices === null && !grokError);
  const errors = [configError, library.azureError, grokError, ...Object.values(library.libraryErrors)].filter(Boolean) as string[];
  // `pocketOn` here means Pocket can copy a voice: every Pocket row in this sheet is a clone.
  return { rows, pocketIds, loading, azureLoading: library.azureLoading, errors, moshiOn, azureOn, grokOn, pocketOn, unavailable, sourcesKnown: !!config, add, registerPocket: api.registerPocketVoice, pocketNeedsCloning: pocketEnabled && !pocketOn && providers !== null };
}

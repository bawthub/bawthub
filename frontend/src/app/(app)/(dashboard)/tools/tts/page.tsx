"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createLatestGate } from "@/lib/latestOnly";
import { AlertTriangle, RefreshCw, RotateCw } from "lucide-react";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";

import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import ToolsPageShell from "../_components/ToolsPageShell";
import PageHeader from "../_components/PageHeader";
import AzureSection from "./AzureSection";
import GrokSection from "./GrokSection";
import MoshiSection from "./MoshiSection";
import DefaultVoiceSection from "./DefaultVoiceSection";
import PlaybackSection from "./PlaybackSection";
import PocketSection from "./PocketSection";
import TtsPlayground from "./TtsPlayground";
import VoiceGpuSwitch from "./VoiceGpuSwitch";
import type { AzureCatalogVoice } from "@/lib/voiceCatalog/azureCatalog";
import VoiceBrowserModal, { type VoiceCatalogProvider } from "./VoiceBrowserModal";
import { pocketCloneForm, type VoiceEntry } from "@/lib/voiceCatalog/moshiVoiceLibrary";
import {
  createTtsSettingsApi, type AzureVoiceConfig, type MoshiVoiceConfig, type PlaybackSettings, type PocketVoiceConfig, type TtsConfig, type TtsSettingsApi,
} from "./ttsSettingsApi";
import { readCapabilities, type Capabilities } from "./capabilities";
import { useTtsRestart } from "./useTtsRestart";
import { useVoicePreview } from "./useVoicePreview";
import { useVoiceMutations, type VoicesChange } from "./voiceRows";
import { addSources } from "@/app/chat/voice/useAddVoice";
import { VoiceCloningSection } from "@/lib/voiceCloning/VoiceCloningPanel";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";

// TTS admin (TASK-946): one section per provider, each saving independently
// to bawthub's DB via /v1/tts/admin. Voices are per-provider rows.

type ProviderStatus = { name: string; configured: boolean; healthy?: boolean; extras?: { cloning?: unknown; power?: unknown } };

export default function TtsAdminPage() {
  // "" until resolved; every fetch path guards on it.
  const backendServerUrl = useBackendServerUrl() ?? "";
  const api = useMemo(() => createTtsSettingsApi(backendServerUrl), [backendServerUrl]);

  const [config, setConfig] = useState<TtsConfig | null>(null);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [providers, setProviders] = useState<ProviderStatus[] | null>(null);
  // TASK-2658: false until the first status read finishes (success or not).
  // Pending offers no Moshi action; a finished read with no usable answer
  // (providers still null) keeps everything offered for older backends.
  const [providersRead, setProvidersRead] = useState(false);
  const [azureCatalog, setAzureCatalog] = useState<AzureCatalogVoice[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // The catalog the browser opened on; null while closed.
  const [browserProvider, setBrowserProvider] = useState<VoiceCatalogProvider | null>(null);
  const [studioVoiceId, setStudioVoiceId] = useState("");

  const preview = useVoicePreview(backendServerUrl);
  const restart = useTtsRestart(backendServerUrl);

  // Reads can overlap (mount, voice_cloning changes, resync); only the
  // newest one may set state, so a slow older answer can't undo a newer one.
  const providersGate = useRef(createLatestGate());
  const readProviders = useCallback(async () => {
    const current = providersGate.current();
    // Provider health + Azure catalog are best-effort decoration.
    try {
      const prov = (await fetch(`${backendServerUrl}/v1/tts/providers`, { cache: "no-store" }).then((r) => r.json())) as { providers?: ProviderStatus[] };
      if (!current()) return;
      // A malformed or error body is "unknown", which keeps every source offered.
      setProviders(Array.isArray(prov.providers) ? prov.providers : null);
      setProvidersRead(true);
      if (prov.providers?.some((p) => p.name === "azure" && p.configured)) {
        const cat = (await fetch(`${backendServerUrl}/v1/tts/voices?provider=azure&all=true`, { cache: "no-store" }).then((r) => r.json())) as { voices?: AzureCatalogVoice[] };
        if (current()) setAzureCatalog(cat.voices ?? []);
      }
    } catch {
      // Keep whatever we had; a first read that failed counts as unknown.
      if (current()) setProvidersRead(true);
    }
  }, [backendServerUrl]);

  const load = useCallback(async () => {
    if (!backendServerUrl) return;
    setLoading(true);
    try {
      const [cfg, caps] = await Promise.all([
        api.getConfig(),
        fetch(`${backendServerUrl}/v1/tts/admin/capabilities`, { cache: "no-store" }).then(readCapabilities),
      ]);
      setConfig(cfg);
      setCapabilities(caps);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Failed to load TTS settings");
    } finally {
      setLoading(false);
    }
    await readProviders();
  }, [api, backendServerUrl, readProviders]);

  // TASK-2664: provider health (incl. Pocket cloning) moves when cloning is
  // turned on or off; re-read just that, leaving settings drafts alone.
  useLiveRefresh(() => { void readProviders(); }, { stateTopics: ["voice_cloning"] });

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  const onVoicesChange: VoicesChange = useCallback((provider, update) => {
    setConfig((prev) => {
      if (!prev) return prev;
      const section = prev.providers[provider];
      if (!section) return prev;
      return { ...prev, providers: { ...prev.providers, [provider]: { ...section, voices: update(section.voices as never) } } };
    });
  }, []);

  // Keep the page snapshot current so the playground follows the saved gain.
  const onPlaybackSaved = useCallback((settings: PlaybackSettings) => {
    setConfig((prev) => prev && {
      ...prev,
      providers: { ...prev.providers, playback: { ...prev.providers.playback, settings } },
    });
  }, []);

  const openInStudio = useCallback((voiceId: string) => {
    setStudioVoiceId(voiceId);
    window.requestAnimationFrame(() => {
      document.getElementById("tts-playground")?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
    });
  }, []);

  useToolsPageControls("/voice/voices", {
    status: {
      label: `TTS ${restart.busy ? "restarting" : restart.uncertain ? "restart unconfirmed" : restart.ttsUp === null ? "checking" : restart.ttsUp ? "healthy" : "down"}`,
      className: restart.busy ? "text-cyan-100" : restart.uncertain ? "text-amber-100" : restart.ttsUp === null ? "text-white/65" : restart.ttsUp ? "text-emerald-100" : "text-rose-100",
    },
    actions: [
      { label: "Refresh TTS", Icon: RefreshCw, onClick: () => void load(), busy: loading, disabled: loading || !backendServerUrl },
      { label: "Restart TTS", Icon: RotateCw, onClick: () => void restart.restart(),
        disabled: restart.busy || !config || !capabilities?.restart_configured, busy: restart.busy },
    ],
  });

  if (!backendServerUrl || (loading && !config)) {
    return <div className="rounded-xl border border-white/10 bg-black/25 p-6 text-body text-white/70">Loading TTS admin…</div>;
  }
  if (!config || !capabilities) {
    return <div role="alert" className="rounded-xl border border-rose-300/35 bg-rose-500/12 p-5 text-body text-rose-100">{loadError || "Unable to load TTS settings."}</div>;
  }

  const configured = (name: string) => !!providers?.some((p) => p.name === name && p.configured);
  // TASK-2658: what this install can run. Nothing Moshi or clone-related is
  // offered while the first status read is pending; a finished but unusable
  // read (providers null) keeps everything offered.
  const sources = addSources(providers, true);
  const moshiOn = providersRead && sources.moshiOn;
  const pocketCloning = providersRead && sources.pocketCloneOn;
  const sectionProps = { api, onVoicesChange, preview, onStudio: openInStudio, onBrowseVoices: (provider: VoiceCatalogProvider) => setBrowserProvider(provider) };

  return (
    <ToolsPageShell header={<PageHeader title="TTS Admin" description="Per-provider synthesis settings, curated voices, and engine restart" />}>
      {restart.message && <p role="alert" className={`text-caption ${restart.uncertain ? "text-amber-200" : "text-rose-300"}`}>{restart.message}</p>}
      <TtsPlayground backendServerUrl={backendServerUrl} selectedVoiceId={studioVoiceId} onSelectedVoiceIdChange={setStudioVoiceId}
        savedOutputGain={config.providers.playback.settings.chat_output_gain} />

      {preview.error && <p role="alert" className="text-body text-rose-300">Voice preview failed: {preview.error}</p>}

      {!capabilities.restart_configured && (
        <section className="flex items-start gap-2 rounded-xl border border-amber-300/35 bg-amber-500/12 p-3 text-caption text-amber-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>The backend has no llm-bawt service token, so this page cannot restart the TTS engine. Restarts go through llm-bawt&apos;s GPU handoff.</p>
        </section>
      )}

      <VoiceGpuSwitch onVoiceBack={() => window.location.reload()} />

      {config.providers.pocket && <VoiceCloningSection />}
      {config.providers.pocket && <PocketSection section={config.providers.pocket} cloning={providersRead ? pocketCloning : null} {...sectionProps} />}
      <MoshiSection section={config.providers.moshi} fields={config.moshi_fields} available={providersRead ? moshiOn : null} {...sectionProps} />
      {configured("azure") && <AzureSection section={config.providers.azure} catalog={azureCatalog} {...sectionProps} />}
      {configured("grok") && <GrokSection section={config.providers.grok} api={api} />}
      <DefaultVoiceSection backendServerUrl={backendServerUrl} />
      <PlaybackSection section={config.providers.playback} api={api} onSaved={onPlaybackSaved} />

      {browserProvider && (
        <VoiceBrowser config={config} api={api} onVoicesChange={onVoicesChange} azureCatalog={azureCatalog}
          azureAvailable={configured("azure")} moshiAvailable={moshiOn} pocketCloning={pocketCloning} initialProvider={browserProvider}
          backendServerUrl={backendServerUrl} onClose={() => setBrowserProvider(null)} />
      )}
    </ToolsPageShell>
  );
}

/** Add/remove curated voices straight from the catalog browser (saves immediately). */
function VoiceBrowser({ config, api, onVoicesChange, azureCatalog, azureAvailable, moshiAvailable, pocketCloning, initialProvider, backendServerUrl, onClose }: {
  config: TtsConfig;
  api: TtsSettingsApi;
  onVoicesChange: VoicesChange;
  azureCatalog: AzureCatalogVoice[] | null;
  azureAvailable: boolean;
  moshiAvailable: boolean;
  pocketCloning: boolean;
  initialProvider: VoiceCatalogProvider;
  backendServerUrl: string;
  onClose: () => void;
}) {
  const moshi = useVoiceMutations<MoshiVoiceConfig>(api, "moshi", onVoicesChange);
  const azure = useVoiceMutations<AzureVoiceConfig>(api, "azure", onVoicesChange);
  const moshiVoices = config.providers.moshi.voices;
  const byPath = (path: string) => moshiVoices.find((v) => v.config.path_on_server === path);
  const [cloneError, setCloneError] = useState<string | null>(null);
  const error = moshi.error ?? azure.error ?? cloneError;
  // TASK-1791: a recording with no Moshi embedding can only be cloned. The
  // browser row collects explicit consent inline before calling this (TASK-1797).
  const pocketOn = config.providers.pocket?.settings.enabled === true && pocketCloning;
  const clonePocket = async (voice: VoiceEntry) => {
    setCloneError(null);
    try {
      const saved = await api.registerPocketVoice(await pocketCloneForm(voice));
      onVoicesChange<PocketVoiceConfig>("pocket", (rows) => [...rows.filter((row) => row.id !== saved.id), saved]);
    } catch (err) {
      setCloneError(err instanceof Error ? err.message : "Pocket clone failed");
    }
  };
  return (
    <>
    {error && (
      <p role="alert" className="fixed inset-x-4 bottom-4 z-[60] mx-auto max-w-md rounded-lg border border-rose-300/40 bg-rose-950/90 px-3 py-2 text-caption text-rose-100">
        {error}
      </p>
    )}
    <VoiceBrowserModal
      backendServerUrl={backendServerUrl}
      existingPaths={new Set(moshiVoices.map((v) => v.config.path_on_server))}
      embeddingSuffix={config.moshi_embedding_suffix}
      onClonePocket={pocketOn ? (voice) => void clonePocket(voice) : undefined}
      existingAzureIds={new Set(config.providers.azure.voices.map((v) => v.id))}
      azureCatalog={azureCatalog ?? undefined}
      azureAvailable={azureAvailable}
      moshiAvailable={moshiAvailable}
      initialProvider={initialProvider}
      onAdd={(path, id, name) => {
        if (!moshiAvailable) return;
        // Id comes from the voice library (moshiVoiceLibrary.ts): file stem for
        // VCTK/Expresso, namespaced path for libraries whose stems collide.
        void moshi.upsert({ id, name, enabled: true, config: { path_on_server: path } });
      }}
      onRemove={(path) => { const v = byPath(path); if (v) void moshi.remove(v.id); }}
      onAddAzure={(voice) => void azure.upsert({ id: voice.id, name: voice.id, enabled: true, config: {} })}
      onRemoveAzure={(id) => void azure.remove(id)}
      onClose={onClose}
    />
    </>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createLatestGate } from "@/lib/latestOnly";
import { AudioLines, RefreshCw, RotateCw, Settings2 } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useBots } from "@/lib/useBots";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { Select, Notice } from "@/lib/ui";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";

import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import LoadError from "../_components/LoadError";
import ToolsPageShell from "../_components/ToolsPageShell";
import SectionHeader from "../settings/_components/SectionHeader";
import AzureSection from "./AzureSection";
import GrokSection from "./GrokSection";
import MoshiSection from "./MoshiSection";
import DefaultVoiceSection from "./DefaultVoiceSection";
import DictationSection from "./DictationSection";
import PlaybackSection from "./PlaybackSection";
import PocketSection from "./PocketSection";
import TtsPlayground from "./TtsPlayground";
import VoiceGpuSwitch from "./VoiceGpuSwitch";
import type { AzureCatalogVoice } from "@/app/voiceCatalog/azureCatalog";
import type { AddProvider } from "@/app/voiceCatalog/addableVoices";
import VoiceBrowser, { PROVIDER_HINTS, TOOL_BUTTON, type ProviderExtras } from "@/app/chat/voice/VoiceBrowser";
import { useVoiceCatalog } from "@/app/chat/useChatVoiceControls";
import VoiceToolDialog from "./VoiceToolDialog";
import { requestedTool, type VoiceTool } from "./voiceTools";
import PageBotUse, { type SwitchBotVoice } from "./PageBotUse";
import { createTtsSettingsApi, type PlaybackSettings, type TtsConfig } from "./ttsSettingsApi";
import { readCapabilities, type Capabilities } from "./capabilities";
import { useTtsRestart } from "./useTtsRestart";
import { useVoiceAudition } from "@/app/voiceCatalog/useVoiceAudition";
import type { VoicesChange } from "./voiceRows";
import { addSources, addedFromRow } from "@/app/chat/voice/useAddVoice";
import { VoiceCloningSection } from "@/app/voiceCloning/VoiceCloningPanel";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";

// Voices (TASK-946 TTS admin, TASK-3711 library first): the voice browser is
// the page; studio, playback, engine/GPU and each provider's settings open as
// dialogs from the header and provider sections, saving via /v1/tts/admin.

type ProviderStatus = { name: string; configured: boolean; healthy?: boolean; extras?: { cloning?: unknown; power?: unknown } };

export default function VoicesPage() {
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
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  // TASK-3711: which tool dialog is open. The address can ask for one, also
  // while the page is already on screen (TASK-4957). Closing it or choosing
  // another clears that request, so the same link works again.
  const [searchParams, setSearchParams] = useSearchParams();
  const asked = requestedTool(searchParams, useLocation().hash);
  const [tool, setToolState] = useState(asked);
  const [lastAsked, setLastAsked] = useState(asked);
  if (asked !== lastAsked) {
    setLastAsked(asked);
    if (asked) setToolState(asked);
  }
  const setTool = useCallback((next: VoiceTool | null) => {
    setToolState(next);
    // Setting the params drops the hash too.
    if (asked) { const copy = new URLSearchParams(searchParams); copy.delete("tool"); setSearchParams(copy, { replace: true }); }
  }, [asked, searchParams, setSearchParams]);
  const [focusProvider, setFocusProvider] = useState<AddProvider | null>(null);
  const isAdmin = useIsAdmin();
  const { bots } = useBots();
  const botIcon = useBotIcon();
  const [useWithSlug, setUseWithSlug] = useState("");
  const [switchBot, setSwitchBot] = useState<SwitchBotVoice | null>(null);
  const onBotUseReady = useCallback((use: SwitchBotVoice | null) => setSwitchBot(() => use), []);
  const [studioVoiceId, setStudioVoiceId] = useState("");

  const preview = useVoiceAudition(backendServerUrl);
  const restart = useTtsRestart(backendServerUrl);
  const { reloadVoices } = useVoiceCatalog(backendServerUrl);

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
      setLoadError(error instanceof Error ? error : new Error("Failed to load TTS settings"));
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

  // After a rename or delete: fresh voices only, so unsaved settings stay put.
  const onReloadVoices = useCallback(async () => {
    const fresh = await api.getConfig();
    for (const provider of ["moshi", "pocket", "azure", "grok"] as const) {
      const voices = fresh.providers[provider]?.voices;
      if (voices) onVoicesChange(provider, () => voices as never);
    }
  }, [api, onVoicesChange]);

  // Keep the page snapshot current so the playground follows the saved gain.
  const onPlaybackSaved = useCallback((settings: PlaybackSettings) => {
    setConfig((prev) => prev && {
      ...prev,
      providers: { ...prev.providers, playback: { ...prev.providers.playback, settings } },
    });
  }, []);

  // A voice row's studio button: swap its settings dialog for the studio.
  const openInStudio = useCallback((voiceId: string) => {
    setStudioVoiceId(voiceId);
    setTool("studio");
  }, [setTool]);

  const engineState = restart.busy ? "restarting" : restart.uncertain ? "restart unconfirmed" : restart.ttsUp === null ? "checking" : restart.ttsUp ? "running" : "down";
  useToolsPageControls("/voice/voices", !isAdmin ? {} : {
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

  if (!isAdmin) return (
    <div className="flex flex-col gap-3">
      <SectionHeader title="Voices" description="The voices bots can speak with." />
      <Notice tone="info">Only an admin can add, change or tune voices.</Notice>
      <DictationSection />
    </div>
  );
  if (!backendServerUrl || (loading && !config)) {
    return <div className="rounded-xl border border-white/10 bg-black/25 p-6 text-body text-white/70">Loading TTS admin…</div>;
  }
  const failed = <LoadError what="Voices" load={{
    error: loadError, data: config, isFetching: loading, refetch: () => void load(),
  }} />;
  // Dictation doesn't need the speech engine, so its switch stays when that is down.
  if (!config || !capabilities) return <div className="flex flex-col gap-3"><DictationSection />{failed}</div>;

  const configured = (name: string) => !!providers?.some((p) => p.name === name && p.configured);
  // TASK-2658: what this install can run. Nothing Moshi or clone-related is
  // offered while the first status read is pending; a finished but unusable
  // read (providers null) keeps everything offered.
  const sources = addSources(providers, true);
  const moshiOn = providersRead && sources.moshiOn;
  const pocketCloning = providersRead && sources.pocketCloneOn;
  // A section's own "Add voice" now means: close its dialog, show its voices.
  const browseTo = (provider: AddProvider) => { setTool(null); setFocusProvider(provider); };
  const sectionProps = { api, backendServerUrl, onReloadVoices, onVoicesChange, preview, onStudio: openInStudio, onBrowseVoices: browseTo };
  const addedTotal = (["moshi", "pocket", "azure", "grok"] as const)
    .reduce((n, p) => n + (config.providers[p]?.voices.filter((v) => v.enabled).length ?? 0), 0);
  const tool$ = (key: VoiceTool, label: string, icon = true) => (
    <button type="button" onClick={() => setTool(key)} className={TOOL_BUTTON}>
      {icon && <Settings2 aria-hidden="true" className="h-3.5 w-3.5" />}{label}
    </button>
  );
  const extras: ProviderExtras = {
    moshi: { hint: PROVIDER_HINTS.moshi, tools: <>
      <Link to="/voice/voices/mixer" className={TOOL_BUTTON}>Mixer</Link>{tool$("moshi", "Tune Moshi")}</> },
    pocket: { hint: PROVIDER_HINTS.pocket, tools: config.providers.pocket ? tool$("pocket", "Settings") : null },
    azure: { hint: PROVIDER_HINTS.azure, tools: configured("azure") ? tool$("azure", "Settings") : null },
    grok: { hint: PROVIDER_HINTS.grok, tools: configured("grok") ? tool$("grok", "Settings") : null },
  };
  const header = (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h1 className="text-title font-semibold text-white">Voices</h1>
      <span className="flex-1 whitespace-nowrap text-caption text-white/55">{addedTotal} added</span>
      <span className="flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => setTool("studio")} className={TOOL_BUTTON}><AudioLines aria-hidden="true" className="h-3.5 w-3.5" />Speech Studio</button>
        {tool$("playback", "Playback", false)}
        {tool$("engine", "Engine & GPU", false)}
      </span>
    </header>
  );

  return (
    <ToolsPageShell header={header}>
      {failed}
      {restart.message && <p role="alert" className={`text-caption ${restart.uncertain ? "text-amber-200" : "text-rose-300"}`}>{restart.message}</p>}

      <DictationSection />
      {useWithSlug && <PageBotUse slug={useWithSlug} onReady={onBotUseReady} />}
      <VoiceBrowser backendServerUrl={backendServerUrl} extras={extras} focusProvider={focusProvider} onOpenCloning={() => setTool("pocket")}
        shared={{ config, setConfig, providers, providersRead }}
        onAdded={async (added, use) => {
          await reloadVoices(); // chat's voice list picks it up too
          if (use && switchBot) await switchBot(added);
        }}
        onUse={switchBot ? (row) => switchBot(addedFromRow(row)) : undefined}
        useWith={
          <label className="flex items-center gap-2 whitespace-nowrap text-caption text-white/60">
            Use with
            <Select size="sm" value={useWithSlug} onChange={setUseWithSlug} className="min-w-0 max-w-[10rem]" triggerClassName="min-h-8"
              menuMinWidth={180} options={[
                { value: "", label: "No bot (add only)" },
                ...bots.map((b) => ({ value: b.slug, label: b.name, icon: botIcon(b.slug) })),
              ]} />
          </label>
        } />

      {tool === "studio" && (
        <VoiceToolDialog tool={tool} title="Speech Studio" size="editor" onClose={() => setTool(null)}>
          <TtsPlayground backendServerUrl={backendServerUrl} selectedVoiceId={studioVoiceId} onSelectedVoiceIdChange={setStudioVoiceId}
            savedOutputGain={config.providers.playback.settings.chat_output_gain} />
        </VoiceToolDialog>
      )}
      {tool === "playback" && (
        <VoiceToolDialog tool={tool} title="Playback" onClose={() => setTool(null)}>
          <PlaybackSection section={config.providers.playback} api={api} onSaved={onPlaybackSaved} />
          <DefaultVoiceSection backendServerUrl={backendServerUrl} />
        </VoiceToolDialog>
      )}
      {tool === "engine" && (
        <VoiceToolDialog tool={tool} title="Engine & GPU" onClose={() => setTool(null)}>
          <section className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-black/20 p-3 text-body">
            <span className="flex-[1_1_12rem] text-white/80">Speech engine: {engineState}</span>
            <button type="button" className={TOOL_BUTTON} disabled={loading} onClick={() => void load()}><RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />Refresh status</button>
            <button type="button" className={TOOL_BUTTON} disabled={restart.busy || !capabilities.restart_configured} onClick={() => void restart.restart()}><RotateCw aria-hidden="true" className="h-3.5 w-3.5" />Restart speech engine</button>
          </section>
          {!capabilities.restart_configured && (
            <Notice tone="warning" size="sm">The backend has no llm-bawt service token, so this page cannot restart the TTS engine. Restarts go through llm-bawt&apos;s GPU handoff.</Notice>
          )}
          <VoiceGpuSwitch onVoiceBack={() => window.location.reload()} />
        </VoiceToolDialog>
      )}
      {tool === "moshi" && (
        <VoiceToolDialog tool={tool} title="Moshi tuning" size="editor" onClose={() => setTool(null)}>
          <MoshiSection section={config.providers.moshi} fields={config.moshi_fields} available={providersRead ? moshiOn : null} {...sectionProps} />
        </VoiceToolDialog>
      )}
      {tool === "pocket" && config.providers.pocket && (
        <VoiceToolDialog tool={tool} title="Pocket settings" size="editor" onClose={() => setTool(null)}>
          <VoiceCloningSection />
          <PocketSection section={config.providers.pocket} cloning={providersRead ? pocketCloning : null} {...sectionProps} />
        </VoiceToolDialog>
      )}
      {tool === "azure" && (
        <VoiceToolDialog tool={tool} title="Azure settings" size="editor" onClose={() => setTool(null)}>
          <AzureSection section={config.providers.azure} catalog={azureCatalog} {...sectionProps} />
        </VoiceToolDialog>
      )}
      {tool === "grok" && (
        <VoiceToolDialog tool={tool} title="Grok settings" size="editor" onClose={() => setTool(null)}>
          <GrokSection section={config.providers.grok} api={api} />
        </VoiceToolDialog>
      )}
    </ToolsPageShell>
  );
}

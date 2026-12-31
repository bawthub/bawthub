"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createLatestGate } from "@/lib/latestOnly";
import { AudioLines, RefreshCw, RotateCw, Settings2 } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useBots } from "@/lib/useBots";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { Select, Notice } from "@/lib/ui";
import { confirmAction } from "@/lib/ui/confirmAction";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";

import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import LoadError from "../_components/LoadError";
import ToolsPageShell from "../_components/ToolsPageShell";
import SectionHeader from "../settings/_components/SectionHeader";
import DefaultVoiceSection from "./DefaultVoiceSection";
import DictationSection from "./DictationSection";
import PlaybackSection from "./PlaybackSection";
import EngineSettings, { type EngineStatus } from "./EngineSettings";
import TtsPlayground from "./TtsPlayground";
import VoiceDetails, { saveVoicePart, voiceProblem } from "./VoiceDetails";
import type { AzureCatalogVoice } from "@/app/voiceCatalog/azureCatalog";
import type { AddProvider } from "@/app/voiceCatalog/addableVoices";
import VoiceBrowser, { TOOL_BUTTON, type VoiceDetailsSource } from "@/app/chat/voice/VoiceBrowser";
import { useVoiceCatalog } from "@/app/chat/useChatVoiceControls";
import VoiceToolDialog from "./VoiceToolDialog";
import { requestedTool, tabOf, windowOf, type EngineTab, type VoiceWindow } from "./voiceTools";
import PageBotUse, { type SwitchBotVoice } from "./PageBotUse";
import { createTtsSettingsApi, type PlaybackSettings, type PocketWorkerVoice, type TtsConfig, type TtsVoice, type VoicesChange } from "./ttsSettingsApi";
import { readCapabilities, type Capabilities } from "./capabilities";
import { useTtsRestart } from "./useTtsRestart";
import { useVoiceAudition } from "@/app/voiceCatalog/useVoiceAudition";
import { addedFromRow } from "@/app/chat/voice/useAddVoice";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";

// Voices (TASK-946 TTS admin, TASK-3711 library first): the voice browser is
// the page and holds each voice's own settings; studio, playback and Engine
// settings (every provider, a tab each: TASK-4958) open as windows over it,
// saving via /v1/tts/admin.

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
  // Which window is open, and Engine settings' tab. The address can ask for
  // one, also while the page is already on screen (TASK-4957). Closing it or
  // choosing another clears that request, so the same link works again.
  const [searchParams, setSearchParams] = useSearchParams();
  const asked = requestedTool(searchParams, useLocation().hash);
  const [tool, setToolState] = useState<VoiceWindow | null>(asked && windowOf(asked));
  const [tab, setTabState] = useState<EngineTab>(tabOf(asked) ?? "moshi");
  // The engine's status row: null opens it only when something needs attention.
  const [showStatus, setShowStatus] = useState<boolean | null>(asked === "engine" ? true : null);
  const [lastAsked, setLastAsked] = useState(asked);
  if (asked !== lastAsked) {
    setLastAsked(asked);
    if (asked) {
      setToolState(windowOf(asked));
      setTabState(tabOf(asked) ?? tab);
      if (asked === "engine") setShowStatus(true);
    }
  }
  const clearRequest = useCallback(() => {
    // Setting the params drops the hash too.
    if (asked) { const copy = new URLSearchParams(searchParams); copy.delete("tool"); setSearchParams(copy, { replace: true }); }
  }, [asked, searchParams, setSearchParams]);
  const setTool = useCallback((next: VoiceWindow | null) => {
    setToolState(next);
    setShowStatus(null);
    clearRequest();
  }, [clearRequest]);
  const setTab = (next: EngineTab) => { setTabState(next); clearRequest(); };
  const isAdmin = useIsAdmin();
  const { bots } = useBots();
  const botIcon = useBotIcon();
  const [useWithSlug, setUseWithSlug] = useState("");
  const [switchBot, setSwitchBot] = useState<SwitchBotVoice | null>(null);
  const onBotUseReady = useCallback((use: SwitchBotVoice | null) => setSwitchBot(() => use), []);
  const [studioVoiceId, setStudioVoiceId] = useState("");

  const preview = useVoiceAudition(backendServerUrl);
  const restart = useTtsRestart(backendServerUrl);
  // Moshi settings were saved and no restart begun since then has finished.
  const [restartOwed, setRestartOwed] = useState<{ since: string | null } | null>(null);
  if (restartOwed && restart.completed && restart.operationId !== restartOwed.since) setRestartOwed(null);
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

  // Keep the page's copy current: other windows, rows and previews read it.
  const onSettingsSaved = useCallback((provider: EngineTab | "playback", settings: object) => {
    setConfig((prev) => {
      const section = prev?.providers[provider];
      return prev && section ? { ...prev, providers: { ...prev.providers, [provider]: { ...section, settings } } } : prev;
    });
  }, []);
  const onPlaybackSaved = useCallback((settings: PlaybackSettings) => onSettingsSaved("playback", settings), [onSettingsSaved]);

  // Whether each saved clone is ready to speak. Null: not known.
  // Only an admin is sent the settings.
  const pocket = isAdmin ? config?.providers.pocket : undefined;
  const pocketOn = !!pocket?.settings.enabled;
  const pocketVoices = pocket?.voices;
  const [pocketWorker, setPocketWorker] = useState<PocketWorkerVoice[] | null>(null);
  useEffect(() => {
    if (!pocketOn || !pocketVoices?.length) return;
    let current = true;
    api.pocketWorkerVoices().then((read) => { if (current) setPocketWorker(read.voices); })
      .catch(() => { if (current) setPocketWorker(null); });
    return () => { current = false; };
  }, [api, pocketOn, pocketVoices]);

  // A voice's own studio button.
  const openInStudio = useCallback((voiceId: string) => {
    setStudioVoiceId(voiceId);
    setTool("studio");
  }, [setTool]);

  const refreshAll = () => { restart.refresh(); void load(); };
  const askRestart = async () => {
    if (await confirmAction({
      title: "Restart the speech engine?", description: "Speech stops briefly for everyone, including any call.", confirmLabel: "Restart", tone: "warn",
    })) await restart.restart();
  };
  // An idle Moshi is off on purpose and starts on its next use (TASK-1678).
  const power = providers?.find((p) => p.name === "moshi")?.extras?.power;
  const asleep = restart.ttsUp === false && typeof power === "string" && power !== "awake";
  const [label, tone]: [string, EngineStatus["tone"]] = restart.busy ? ["Engine restarting", "wait"]
    : restart.uncertain ? ["Restart unconfirmed", "bad"]
      : restart.ttsUp === null ? ["Checking the engine", "wait"]
        : restart.ttsUp ? ["Engine running", "ok"]
          : asleep ? [power === "waking" ? "Engine starting" : "Engine asleep, starts on next use", "ok"] : ["Engine down", "bad"];
  const status: EngineStatus = {
    label, tone, trouble: tone === "bad" || !!restartOwed || !!restart.message,
    restarting: restart.busy, restartNeeded: !!restartOwed, message: restart.message,
    restartConfigured: !!capabilities?.restart_configured,
    refreshing: loading, onRefresh: refreshAll, onRestart: () => void askRestart(),
  };
  useToolsPageControls("/voice/voices", !isAdmin ? {} : {
    status: { label, className: { ok: "text-emerald-100", wait: "text-cyan-100", bad: "text-amber-100" }[tone] },
    actions: [
      { label: "Refresh TTS", Icon: RefreshCw, onClick: refreshAll, busy: loading, disabled: loading || !backendServerUrl },
      { label: "Restart TTS", Icon: RotateCw, onClick: () => void askRestart(),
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

  // Not known when the status read gave no usable answer: then nothing is called missing.
  const isSetUp = (name: EngineTab) => !providersRead ? null : providers === null || providers.some((p) => p.name === name && p.configured);
  const addedTotal = (["moshi", "pocket", "azure", "grok"] as const)
    .reduce((n, p) => n + (config.providers[p]?.voices.filter((v) => v.enabled).length ?? 0), 0);
  const voiceOf = (provider: AddProvider, id: string) =>
    (config.providers[provider]?.voices as TtsVoice[] | undefined)?.find((v) => v.id === id);
  const details: VoiceDetailsSource = {
    problem: (provider, id) => { const voice = voiceOf(provider, id); return voice ? voiceProblem(provider, voice, pocketOn ? pocketWorker : null) : null; },
    render: (provider, id, guard, onDirty) => {
      const voice = voiceOf(provider, id);
      return voice && <VoiceDetails key={`${provider}:${id}`} provider={provider} voice={voice} guardRef={guard} onDirty={onDirty} audition={preview}
        pocketWorker={pocketOn ? pocketWorker : null} onStudio={() => openInStudio(id)}
        azure={{ settings: config.providers.azure.settings, meta: azureCatalog?.find((v) => v.id === id) }}
        onSave={async (part) => {
          const saved = await saveVoicePart(api, provider, id, part);
          onVoicesChange(provider, (voices) => voices.map((v) => (v.id === id ? saved as typeof v : v)));
          await reloadVoices().catch(() => null); // chat's voice list follows
        }} />;
    },
  };
  const header = (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h1 className="text-title font-semibold text-white">Voices</h1>
      <span className="flex-1 whitespace-nowrap text-caption text-white/55">{addedTotal} added</span>
      <span className="flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => setTool("studio")} className={TOOL_BUTTON}><AudioLines aria-hidden="true" className="h-3.5 w-3.5" />Speech Studio</button>
        <button type="button" onClick={() => setTool("playback")} className={TOOL_BUTTON}>Playback</button>
        <button type="button" onClick={() => setTool("engine")} aria-haspopup="dialog" className={`${TOOL_BUTTON} border-cyan-300/35 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/20`}>
          <Settings2 aria-hidden="true" className="h-3.5 w-3.5" />Engine settings
        </button>
      </span>
    </header>
  );

  return (
    <ToolsPageShell header={header} mainClassName="flex flex-col gap-3">
      {failed}
      {restart.message && tool !== "engine" && <p role="alert" className={`text-caption ${restart.uncertain ? "text-amber-200" : "text-rose-300"}`}>{restart.message}</p>}

      <DictationSection />
      {useWithSlug && <PageBotUse slug={useWithSlug} onReady={onBotUseReady} />}
      <VoiceBrowser backendServerUrl={backendServerUrl} details={details}
        extras={{ moshi: { tools: <Link to="/voice/voices/mixer" className={TOOL_BUTTON}>Mixer</Link> } }}
        onOpenCloning={() => { setTabState("pocket"); setTool("engine"); }}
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
        <VoiceToolDialog tool={tool} title="Engine settings" size="editor" onClose={() => setTool(null)}>
          <EngineSettings config={config} api={api} tab={tab} onTab={setTab} isSetUp={isSetUp}
            status={status} showStatus={showStatus} onShowStatus={setShowStatus}
            onSaved={onSettingsSaved} onRestartRequired={() => setRestartOwed({ since: restart.operationId })} />
        </VoiceToolDialog>
      )}
    </ToolsPageShell>
  );
}

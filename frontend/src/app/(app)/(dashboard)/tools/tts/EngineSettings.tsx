"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ChevronDown, RefreshCw, RotateCw } from "lucide-react";
import { Link } from "react-router-dom";
import { Notice, useUnsavedChanges } from "@/lib/ui";
import { ViewTabs, viewTabId, type ViewTabItem } from "@/lib/ui/ViewTabs";
import { TOOL_BUTTON } from "@/app/chat/voice/VoiceBrowser";
import { VoiceCloningSection } from "@/app/voiceCloning/VoiceCloningPanel";
import AzureSection from "./AzureSection";
import GrokSection from "./GrokSection";
import MoshiSection from "./MoshiSection";
import PocketSection from "./PocketSection";
import VoiceGpuSwitch from "./VoiceGpuSwitch";
import type { AzureSettings, GrokSettings, MoshiSettings, PatchResult, PocketSettings, TtsConfig, TtsSettingsApi } from "./ttsSettingsApi";
import { useSettingsDraft } from "./useSettingsDraft";
import { ENGINE_TABS, type EngineTab } from "./voiceTools";

const LABEL: Record<EngineTab, string> = { moshi: "Moshi", pocket: "Pocket", azure: "Azure", grok: "Grok" };
const NO_POCKET: PocketSettings = { enabled: false, service_url: "", segment_chars: 0, flush_after_ms: 0, library_root: "" };
const ID = "engine-settings";
const panelId = (tab: EngineTab) => `${ID}-panel-${tab}`;
const LINK = "underline decoration-white/40 underline-offset-2 hover:text-white";

export type EngineStatus = {
  label: string;
  tone: "ok" | "wait" | "bad";
  /** Something here needs attention: the row opens itself. */
  trouble: boolean;
  restarting: boolean;
  restartNeeded: boolean;
  /** Why the last restart didn't work. */
  message: string | null;
  /** False: this install can't restart the engine from here at all. */
  restartConfigured: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onRestart: () => void;
};

/**
 * TASK-4958: every speech provider's settings in one window, a tab each. The
 * drafts live here, above the tabs, so switching keeps what was typed and the
 * window's one save bar saves them all.
 */
export default function EngineSettings({ config, api, tab, onTab, isSetUp, status, showStatus, onShowStatus, onSaved, onRestartRequired }: {
  config: TtsConfig;
  api: TtsSettingsApi;
  tab: EngineTab;
  onTab: (tab: EngineTab) => void;
  /** Null while the providers' status is being read. */
  isSetUp: (tab: EngineTab) => boolean | null;
  status: EngineStatus;
  /** The user's or a link's choice; null follows `status.trouble`. */
  showStatus: boolean | null;
  onShowStatus: (open: boolean) => void;
  onSaved: (provider: EngineTab, settings: object) => void;
  onRestartRequired: () => void;
}) {
  const { moshi, pocket, azure, grok } = config.providers;
  const saving = <S extends object>(provider: EngineTab) => async (delta: Partial<S>): Promise<PatchResult<S>> => {
    try {
      const result = await api.patchSettings<S>(provider, delta);
      if (result.restart_required) onRestartRequired();
      return result;
    } catch (error) {
      onTab(provider); // its message is on its own tab
      throw error;
    }
  };
  const drafts = {
    moshi: useSettingsDraft<MoshiSettings>(moshi.settings, saving("moshi"), {
      savedMessage: (r) => (r.restart_required ? "Saved. Restart the engine to apply." : "Saved."),
      onSaved: (s) => onSaved("moshi", s),
    }),
    pocket: useSettingsDraft<PocketSettings>(pocket?.settings ?? NO_POCKET, saving("pocket"), { onSaved: (s) => onSaved("pocket", s) }),
    azure: useSettingsDraft<AzureSettings>(azure.settings, saving("azure"), { onSaved: (s) => onSaved("azure", s) }),
    grok: useSettingsDraft<GrokSettings>(grok.settings, saving("grok"), { onSaved: (s) => onSaved("grok", s) }),
  };

  const root = useRef<HTMLDivElement>(null);
  const shownTab = useRef(tab);
  useEffect(() => {
    if (shownTab.current === tab) return;
    shownTab.current = tab;
    // Start a tab at its top, but only once the tabs are stuck there: until
    // then the status above them stays in view.
    const top = root.current?.getBoundingClientRect().top ?? 0;
    const stuck = (root.current?.firstElementChild?.getBoundingClientRect().top ?? 0) > top + 1;
    if (stuck) root.current?.scrollIntoView({ block: "start" });
  }, [tab]);

  const items: ViewTabItem<EngineTab>[] = ENGINE_TABS.map((key) => ({
    key, label: LABEL[key], controls: panelId(key),
    icon: drafts[key].dirty && <>
      <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
      <span className="sr-only">Unsaved changes in</span>
    </>,
  }));
  const body: Record<EngineTab, ReactNode> = {
    moshi: <MoshiSection draft={drafts.moshi} defaults={moshi.defaults} fields={config.moshi_fields} />,
    pocket: <>
      <VoiceCloningSection />
      {pocket ? <PocketSection draft={drafts.pocket} />
        : <NotSetUp title="Pocket settings aren't available">This voice server is an older version without them.</NotSetUp>}
    </>,
    azure: <AzureSection draft={drafts.azure} />,
    grok: <GrokSection draft={drafts.grok} />,
  };
  const missing: Record<EngineTab, ReactNode> = {
    moshi: <NotSetUp title="Moshi isn't set up">Moshi voices need a Moshi voice server. To use one on another machine, add it in <Integrations />.</NotSetUp>,
    pocket: null,
    azure: <NotSetUp title="Azure isn't set up">Connect Azure Speech in <Integrations /> to use Azure voices. Its rate, pitch, volume and silence defaults will appear here.</NotSetUp>,
    grok: <NotSetUp title="Grok isn't set up">Connect xAI in <Integrations /> to use Grok voices. Latency mode and text normalization will appear here.</NotSetUp>,
  };
  const panel = (key: EngineTab) => {
    // Pocket's switch and cloning setup are in its own settings, so they always show. Unsaved edits always do.
    const setUp = key === "pocket" || drafts[key].dirty || isSetUp(key);
    return setUp === null ? <p role="status" className="p-3 text-body text-white/60">Checking {LABEL[key]}…</p> : setUp ? body[key] : missing[key];
  };

  return (
    <div className="space-y-3">
      <StatusRow status={status} open={showStatus ?? status.trouble} onOpen={onShowStatus} />
      <div ref={root} className="scroll-mt-2">
        <div className="sticky top-0 z-20 -mx-1 mb-3 border-b border-white/10 bg-slate-900 px-1">
          <ViewTabs label="Speech provider" idBase={ID} items={items} value={tab} onChange={onTab} />
        </div>
        {ENGINE_TABS.map((key) => (
          <div key={key} role="tabpanel" id={panelId(key)} aria-labelledby={viewTabId(ID, key)} hidden={key !== tab}>
            <div className="space-y-4">{panel(key)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

const Integrations = () => <Link to="/settings/integrations" className={LINK}>Settings › Integrations</Link>;

function NotSetUp({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-white/10 bg-black/20 p-4">
      <h3 className="text-body font-semibold text-white">{title}</h3>
      <p className="mt-1 text-body text-white/70">{children}</p>
    </section>
  );
}

const TONE = { ok: "text-emerald-200", wait: "text-cyan-100", bad: "text-amber-200" };

/** One line while all is well; the restart and the GPU switch are inside. */
function StatusRow({ status, open, onOpen }: { status: EngineStatus; open: boolean; onOpen: (open: boolean) => void }) {
  const { dirty } = useUnsavedChanges();
  return (
    <section className="rounded-xl border border-white/10 bg-black/20 text-body">
      <button type="button" aria-expanded={open} onClick={() => onOpen(!open)}
        className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-left hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
        <span className={`min-w-0 flex-1 ${TONE[status.tone]}`}>{status.label}{status.restartNeeded && !status.restarting && <span className="text-amber-200"> · Restart needed</span>}</span>
        <span className="text-caption text-white/65">Status &amp; GPU</span>
        <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-white/65 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="space-y-3 border-t border-white/10 p-3">
          {status.message && <p role="alert" className="text-caption text-amber-200">{status.message}</p>}
          {status.restartNeeded && !status.restarting && <p className="text-caption text-amber-200">Moshi changes are saved. Restart the engine to apply them.</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={TOOL_BUTTON} disabled={status.refreshing} onClick={status.onRefresh}><RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />Refresh status</button>
            <button type="button" className={`${TOOL_BUTTON} disabled:opacity-40`} disabled={status.restarting || !status.restartConfigured || dirty} onClick={status.onRestart}><RotateCw aria-hidden="true" className="h-3.5 w-3.5" />Restart engine</button>
            {dirty && <span className="text-caption text-white/65">Save or discard your changes before restarting.</span>}
          </div>
          <VoiceGpuSwitch onVoiceBack={status.onRefresh} />
          {!status.restartConfigured && (
            <Notice tone="warning" size="sm">The backend has no llm-bawt service token, so this page cannot restart the TTS engine. Restarts go through llm-bawt&apos;s GPU handoff.</Notice>
          )}
        </div>
      )}
    </section>
  );
}

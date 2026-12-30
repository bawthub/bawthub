"use client";

/**
 * Voice picker popup (TASK-1702 drill-in, a popup since TASK-2138):
 * availability, on/off for this bot, volume, the per-bot voice picker and
 * Add voice. The player
 * itself is ChatVoiceEngine; this reads it from useVoicePlaybackStore.
 *
 * With no voice at all (no override, no own voice, no global default) the section
 * says so instead of offering controls; voice is never substituted.
 */

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useSheetPullToClose } from "../useSheetPullToClose";

const noop = () => {};
import { Plus, VolumeX, X } from "lucide-react";
import { Link } from "react-router-dom";
import { PopupShell } from "@/lib/ui";
import { useBotBySlug } from "@/lib/useBots";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useChatVoiceControls } from "../useChatVoiceControls";
import { useBackendServerUrl } from "../../useBackendServerUrl";
import { pickerVoiceId, type AddableVoice } from "@/app/voiceCatalog/addableVoices";
import VoiceBrowser, { PROVIDER_HINTS, TOOL_BUTTON, type ProviderExtras } from "./VoiceBrowser";
import { Settings2 } from "lucide-react";
import { useHoldMenuLayout } from "../AnchoredChatActionsPanel";
import { addedFromRow, type AddedVoice } from "./useAddVoice";
import { botVoice } from "./botVoice";
import { useChatVoicePrefs } from "./useChatVoicePrefs";
import { GLOBAL_SETTINGS, runtimeSetting, useRuntimeSettings } from "@/app/tools/runtimeSettings";
import { useSpeakToggle } from "./useSpeakToggle";
import { useVoicePlaybackStore } from "./voicePlaybackStore";
import VoicePickerPanel from "./VoicePickerPanel";
import { useVoicePreview } from "@/app/voiceCatalog/VoicePreviewButton";
import { useVoiceManagement } from "./useRenameVoice";
import VoiceSpeedSlider from "./VoiceSpeedSlider";

export const NO_VOICE_REASON =
  "No voice: this bot has none and no global default voice is set.";

/** Only an admin can use TTS settings, so anyone else is pointed to an admin. */
export function NoVoiceNotice({ isAdmin }: { isAdmin: boolean }) {
  return (
    <section aria-label="Voice" className="flex items-start gap-2 border-t border-white/5 px-3 py-2">
      <VolumeX aria-hidden="true" className="mt-0.5 h-4 w-4 flex-shrink-0 text-white/40" />
      <span className="text-caption leading-snug text-white/55">{isAdmin
        ? <>{NO_VOICE_REASON} <Link to="/voice/voices" className="text-cyan-200 underline">TTS settings</Link></>
        : "No voice is set for this bot. Ask an admin to set one."}</span>
    </section>
  );
}

/** `extra` adds caller rows (the call bar's call settings) to the same popup. */
/** `ownerDocument`: open in that document (the call's Document PiP window) instead of the page (TASK-3047). */
export default function ChatVoiceSection({ selectedBot, onClose, extra, ownerDocument }: { selectedBot: string; onClose: () => void; extra?: ReactNode; ownerDocument?: Document | null }) {
  return <ChatVoiceControls selectedBot={selectedBot} onClose={onClose} extra={extra} ownerDocument={ownerDocument} />;
}

/**
 * TASK-2597: the same controls as a whole column of the wide desktop menu,
 * with compact desktop rows. The voice list scrolls inside the column.
 */
export function ChatVoiceColumn({ selectedBot, dense = true, listOnly = false }: { selectedBot: string; dense?: boolean; listOnly?: boolean }) {
  return <ChatVoiceControls selectedBot={selectedBot} dense={dense} listOnly={listOnly} />;
}

/** Popup when `onClose` is given; otherwise inline in the chat menu's Voice section. */
function ChatVoiceControls({ selectedBot, onClose, dense = false, listOnly = false, extra, ownerDocument }: { selectedBot: string; onClose?: () => void; dense?: boolean; listOnly?: boolean; extra?: ReactNode; ownerDocument?: Document | null }) {
  const inline = !onClose;
  // TASK-2959: the call bar's settings popup is a compact sheet: the voice
  // list is one row with the selected voice, and a pull down closes it.
  const compact = !!extra;
  const panelRef = useRef<HTMLDivElement>(null);
  const noBackdrop = useRef<HTMLElement>(null);
  useSheetPullToClose(panelRef, noBackdrop, onClose ?? noop);
  const { bot, isLoading: botLoading } = useBotBySlug(selectedBot);
  const { voice: baseVoice, source } = botVoice(bot);
  const { volume, setVolume } = useChatVoicePrefs(selectedBot);
  const { enabled, toggle: onToggleEnabled, claim } = useSpeakToggle(selectedBot);
  const { ttsUp, voiceUnavailableReason, voices, voicesLoading, voicesFailed, voiceLoading, overrideVoiceId, effectiveVoiceId, setVoice, reloadVoices } =
    useChatVoiceControls(selectedBot, baseVoice, botLoading);
  const backendServerUrl = useBackendServerUrl();
  const manage = useVoiceManagement(backendServerUrl, voices, reloadVoices);
  // TASK-3936: the voice in use and the saved row its speed lives on. The call
  // popup has its own Speech speed row.
  const spokenVoice = compact ? undefined : voices.find((v) => v.id === effectiveVoiceId);
  const speaking = spokenVoice && manage.speaking(spokenVoice);
  const preview = useVoicePreview(backendServerUrl);
  const isAdmin = useIsAdmin();
  // An admin's pick is the bot's own voice, so its default is the app's (TASK-4666).
  const globals = useRuntimeSettings(GLOBAL_SETTINGS, { enabled: isAdmin }).data;
  const appDefault = runtimeSetting(globals, "default_voice");
  const onBot = isAdmin && overrideVoiceId === null && source === "bot";
  const defaultVoice = !onBot ? baseVoice : typeof appDefault === "string" && appDefault ? appDefault : null;
  const [adding, setAdding] = useState(false);
  // Inline in the wide menu: a resize must not swap the layout out from under the sheet.
  useHoldMenuLayout(adding);
  const player = useVoicePlaybackStore((s) => s.stream[selectedBot]);

  const onSelectVoice = useCallback(
    async (voiceId: string) => {
      claim();
      await setVoice(voiceId);
    },
    [setVoice, claim],
  );
  // setVoice has already said why it failed.
  const onUseDefault = useCallback(() => { setVoice(null).catch(() => {}); }, [setVoice]);
  const onPick = useCallback((voiceId: string) => { onSelectVoice(voiceId).catch(() => {}); }, [onSelectVoice]);

  // TASK-1797: refresh the picker; Add & use then switches this bot to the
  // new voice. A voice the catalog can't list (provider down) fails visibly.
  const onAdded = useCallback(async (added: AddedVoice, use: boolean) => {
    const list = await reloadVoices();
    if (!use) return;
    const id = pickerVoiceId(list, added);
    if (!id) throw new Error("Added, but the voice list doesn't offer it yet (is its provider up?)");
    await onSelectVoice(id);
    setAdding(false);
  }, [reloadVoices, onSelectVoice]);
  const onUseAdded = useCallback((row: AddableVoice) => onAdded(addedFromRow(row), true), [onAdded]);

  // Defensively list the fallback / active voice if the catalog omits it, so
  // the picker can always show (and return to) the current voice.
  const displayVoices = useMemo(() => {
    const list = [...voices];
    for (const id of [defaultVoice, effectiveVoiceId]) {
      if (id && !list.some((v) => v.id === id)) {
        list.push({ id, name: null, provider: "other", description: null, extras: {} });
      }
    }
    return list;
  }, [voices, defaultVoice, effectiveVoiceId]);

  // Adding a voice is admin-only (TASK-4453), like Rename, Delete and Speed.
  const onAddVoice = isAdmin && !voiceLoading && backendServerUrl ? () => setAdding(true) : undefined;

  const body = adding && isAdmin && backendServerUrl ? (
    // TASK-3711: the same browser as the Voices page; its provider tools open there.
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
      <VoiceBrowser backendServerUrl={backendServerUrl} onAdded={onAdded} onUse={onUseAdded} onLeave={onClose}
        onBack={() => setAdding(false)} extras={menuToolLinks(onClose)}
        useWith={<span className="whitespace-nowrap text-caption text-white/60">Use with <span className="text-white/85">{bot?.name ?? selectedBot}</span></span>} />
    </div>
  ) : <>
      {voiceLoading ? (
        <>
          <PickerHeader onClose={onClose} />
          <section aria-label="Voice" role="status" className="px-4 py-6 text-caption text-white/55">Loading voice…</section>
        </>
      ) : effectiveVoiceId ? (
        <VoicePickerPanel
          ttsUp={ttsUp}
          voiceUnavailableReason={voiceUnavailableReason}
          voices={displayVoices}
          voicesLoading={voicesLoading}
          voicesFailed={voicesFailed}
          enabled={enabled}
          onToggleEnabled={onToggleEnabled}
          volume={volume}
          onVolumeChange={setVolume}
          speedControl={speaking && spokenVoice && (
            <VoiceSpeedSlider key={speaking.savedId} name={speaking.name} speed={manage.speed(speaking.savedId)}
              onSave={(speed) => manage.setSpeed(spokenVoice, speed, speaking.savedId)} />
          )}
          speaking={!!player?.active}
          onStop={() => player?.stop()}
          effectiveVoiceId={effectiveVoiceId}
          botDefaultVoice={defaultVoice}
          defaultLabel={source === "global" || onBot ? "Global default" : "Default"}
          hasOverride={overrideVoiceId !== null || (onBot && !!globals)}
          onSelect={onPick}
          onUseDefault={onUseDefault}
          manage={manage}
          onAddVoice={onAddVoice}
          preview={preview}
          onClose={onClose}
          dense={inline && dense}
          listOnly={listOnly}
          collapsible={compact}
        />
      ) : (
        <>
          <PickerHeader onClose={onClose} onAddVoice={onAddVoice} />
          <NoVoiceNotice isAdmin={isAdmin} />
        </>
      )}
      {extra && <div className="shrink-0 border-t border-white/10">{extra}</div>}
  </>;
  if (!onClose) return body;
  return (
    // TASK-2138: a popup, full screen on phones and a wide grid on desktop.
    // TASK-2616: Add voice replaces the grid in place; Back returns to it,
    // and a voice added there is already listed (reloadVoices).
    <PopupShell onClose={onClose} label="Voice"
      overlayClassName="bg-black/70"
      panelClassName="!bg-slate-900"
      dataAttribute="voice-picker"
      presentation={compact ? "sheet" : undefined}
      panelRef={panelRef}
      ownerDocument={ownerDocument}
    >
      {/* TASK-2934: on phones the sheet scrolls as one, so the voice list
          isn't squeezed into a small scroller between the controls and the
          call settings. From sm up the grid keeps its own scroller. */}
      <div data-testid="voice-popup-body" className="min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-pt-11 sm:flex sm:flex-col sm:overflow-hidden">
        {body}
      </div>
    </PopupShell>
  );
}

/** The menu's provider tools: each opens the same editor on the Voices page. */
function menuToolLinks(onClose?: () => void): ProviderExtras {
  const tool = (to: string, label: string, icon = true) => (
    <Link to={to} onClick={onClose} className={TOOL_BUTTON}>
      {icon && <Settings2 aria-hidden="true" className="h-3.5 w-3.5" />}{label}
    </Link>
  );
  return {
    moshi: { hint: PROVIDER_HINTS.moshi, tools: <>{tool("/voice/voices/mixer", "Mixer", false)}{tool("/voice/voices?tool=moshi", "Tune Moshi")}</> },
    pocket: { hint: PROVIDER_HINTS.pocket, tools: tool("/voice/voices?tool=pocket", "Settings") },
    azure: { hint: PROVIDER_HINTS.azure, tools: tool("/voice/voices?tool=azure", "Settings") },
    grok: { hint: PROVIDER_HINTS.grok, tools: tool("/voice/voices?tool=grok", "Settings") },
  };
}

/** Header for the popup's loading and no-voice states (the panel has its own). */
function PickerHeader({ onClose, onAddVoice }: { onClose?: () => void; onAddVoice?: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-white/10 px-4 py-3">
      <h2 className="flex-1 text-body font-semibold">Voice</h2>
      {onAddVoice && (
        <button type="button" onClick={onAddVoice}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-cyan-300/35 bg-cyan-500/10 px-2.5 text-caption text-cyan-100 hover:bg-cyan-500/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          Add voice
        </button>
      )}
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Close" className="flex min-h-11 min-w-11 items-center justify-center rounded-md text-white/75 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

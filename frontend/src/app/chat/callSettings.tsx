/**
 * Call settings and the audio route switch for the call menu (TASK-3046).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bluetooth, Ear, Headphones, Volume2, type LucideIcon } from "lucide-react";
import { chimesEnabled, setChimesEnabled } from "../nativeShell/earcons";
import { saveRoutePref, selectCallRoute, speakerToggleTarget, useCallRoute, type RouteType } from "../nativeShell/callRoute";
import { SavedVoiceSpeedRow } from "./SavedVoiceSpeedRow";
import { useChatVoicePrefs } from "./voice/useChatVoicePrefs";
import { MAX_KEYWORD_CHARS } from "../spokenKeyword";
import { hasCapability, shellInfo } from "../nativeShell/nativeShell";
import { phoneMicOn, savePhoneMic } from "../nativeShell/handsFree";
import { CALL_VOLUME_KEY, loadCallVolume, QUIET_CHECK_CHOICES, REVIEW_SECONDS_CHOICES, SPEECH_RATE_CHOICES, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";

const ROUTE_ICONS: Partial<Record<RouteType, LucideIcon>> = {
  // The app's usual speaker icon (read-aloud uses it too), not the box speaker.
  speaker: Volume2,
  earpiece: Ear,
  bluetooth: Bluetooth,
  wired: Headphones,
};

/** TASK-3046: where call audio plays now and the one-tap switch to the other output. */
export function useRouteToggle() {
  const current = useCallRoute((s) => s.current);
  const available = useCallRoute((s) => s.available);
  const target = speakerToggleTarget(current, available);
  const on = current?.type === "speaker";
  const choose = () => {
    if (!target) return;
    saveRoutePref(target.type === "speaker" ? "speaker" : "earpiece");
    selectCallRoute(target, "button");
  };
  // The icon shows where the call plays now, so it reads without a label on a phone.
  // The ear only when the phone says so: an unknown route is just sound.
  const Icon = (current && ROUTE_ICONS[current.type]) ?? Volume2;
  const name = on ? "Phone speaker" : current?.name ?? "Phone";
  const title = !target ? "Audio output (no other output right now)" : on ? `Switch to ${target.name}` : "Switch to speaker";
  return { target, on, choose, Icon, name, title };
}

/** Remembered on this device. */
function CallSoundsSwitch() {
  const [on, setOn] = useState(chimesEnabled);
  return <Switch label="Call sounds" on={on} onChange={(v) => { setChimesEnabled(v); setOn(v); }} />;
}

export const ROW_SELECT = "h-9 max-w-[55%] [field-sizing:content] rounded-md border border-cyan-200/25 bg-slate-800 px-2 text-right text-label text-cyan-100 focus:border-cyan-300/60 focus:outline-none";

/**
 * TASK-3383: the phone app's microphone choice. "Phone mic" is hands-free: the
 * bot's voice plays as media (car or earbuds at media volume, or the speaker)
 * and the mic is off while the bot talks. "Headset mic" is a phone call, which
 * a car's or headset's own mic needs. Applies from the next call.
 * No choice on an iPhone app with `systemCall`: see `handsFreeForThisCall`.
 */
export function MicChoiceRow() {
  const [supported, setSupported] = useState(false);
  const [phoneMic, setPhoneMic] = useState(false);
  useEffect(() => {
    let live = true;
    void shellInfo().then((info) => {
      if (!live) return;
      setSupported(hasCapability(info, "handsFree") && !hasCapability(info, "systemCall"));
      setPhoneMic(phoneMicOn(info));
    });
    return () => { live = false; };
  }, []);
  if (!supported) return null;
  return (
    <SettingRow label="Microphone" hint="Phone mic: the bot plays as media (car, earbuds or speaker) and your mic is off while it talks; tap Stop to interrupt. Headset mic: a phone call, needed for a car's or headset's own mic. Applies from the next call.">
      <select aria-label="Microphone" value={phoneMic ? "phone" : "headset"} onChange={(e) => { const on = e.target.value === "phone"; savePhoneMic(on); setPhoneMic(on); }} className={ROW_SELECT}>
        <option value="headset">Headset mic</option>
        <option value="phone">Phone mic</option>
      </select>
    </SettingRow>
  );
}

/** An on/off switch showing its value in words. */
export function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className="flex shrink-0 items-center gap-2 rounded-full pl-1 text-caption text-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70">
      {on ? "On" : "Off"}
      <span aria-hidden="true" className={`relative h-5 w-9 rounded-full transition ${on ? "bg-cyan-500/70" : "bg-white/20"}`}>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? "left-[1.125rem]" : "left-0.5"}`} />
      </span>
    </button>
  );
}

/** TASK-2959: one compact row, label left and its current value right; the explanation is the row's tooltip. */
export function SettingRow({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <label title={hint} className="flex min-h-11 items-center gap-3 border-t border-white/5 px-4 first:border-t-0">
      <span className="min-w-0 flex-1 truncate text-label text-white/90">{label}</span>
      {children}
    </label>
  );
}

/** TASK-2788: reply speed; hidden for voices that would ignore it. A Moshi voice keeps its own (TASK-3838). */
export function SpeechSpeedChoices({ controls, speechRate, onPick }: { controls: VoiceCallControls; speechRate: number; onPick: (r: number) => void }) {
  const voice = controls.voices.find((v) => v.id === controls.voiceId);
  if (voice?.moshiPath) return <SavedVoiceSpeedRow key={voice.moshiPath} path={voice.moshiPath} botLabel={controls.botLabel} />;
  if (voice?.speed !== true) return null;
  return (
    <SettingRow label="Speech speed" hint={`Applies from ${controls.botLabel}'s next reply.`}>
      <select aria-label="Speech speed" value={speechRate} onChange={(e) => onPick(Number(e.target.value))} className={ROW_SELECT}>
        {SPEECH_RATE_CHOICES.map((r) => (
          <option key={r} value={r}>{r === 1 ? "Normal" : `${r}×`}</option>
        ))}
      </select>
    </SettingRow>
  );
}

/** TASK-4094: a pause sends, or only the phrase does. The phrase also finishes an edit to a queued message. */
function SendKeywordRows({ botLabel }: { botLabel: string }) {
  const on = useVoiceCallControls((s) => s.sendOnKeyword);
  const setOn = useVoiceCallControls((s) => s.setSendOnKeyword);
  const keyword = useVoiceCallControls((s) => s.sendKeyword);
  const setKeyword = useVoiceCallControls((s) => s.setSendKeyword);
  const [typed, setTyped] = useState<string | null>(null);
  const unsaved = useRef<string | null>(null);
  const type = (text: string | null) => { unsaved.current = text; setTyped(text); };
  const save = () => {
    if (typed !== null) setKeyword(typed);
    type(null);
  };
  // Escape closes the menu with the field still focused, and React sends no blur then.
  useEffect(() => () => { if (unsaved.current !== null) setKeyword(unsaved.current); }, [setKeyword]);
  return (
    <>
      <SettingRow label="Send when I say a keyword" hint={`Pausing never sends. What you say builds up as one message, and goes to ${botLabel} when you end with the keyword or press Send now.`}>
        <Switch label="Send when I say a keyword" on={on} onChange={setOn} />
      </SettingRow>
      {on && (
        <SettingRow label="Keyword" hint="Say it last. It is left out of the message. Empty goes back to “send it”.">
          <input
            aria-label="Keyword"
            value={typed ?? keyword}
            maxLength={MAX_KEYWORD_CHARS}
            enterKeyHint="done"
            autoComplete="off"
            onChange={(e) => type(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            className="h-9 w-32 max-w-[55%] rounded-md border border-cyan-200/25 bg-slate-800 px-2 text-right text-base text-cyan-100 focus:border-cyan-300/60 focus:outline-none sm:text-label"
          />
        </SettingRow>
      )}
    </>
  );
}

/** Send keyword, review, speech speed, check-in, voice filter and (phone app) chimes, each a named row with its value. */
export function CallSettingRows({ controls }: { controls: VoiceCallControls }) {
  const sendOnKeyword = useVoiceCallControls((s) => s.sendOnKeyword);
  const reviewSeconds = useVoiceCallControls((s) => s.reviewSeconds);
  const setReviewSeconds = useVoiceCallControls((s) => s.setReviewSeconds);
  const quietCheckSeconds = useVoiceCallControls((s) => s.quietCheckSeconds);
  const setQuietCheckSeconds = useVoiceCallControls((s) => s.setQuietCheckSeconds);
  const voiceFilter = useVoiceCallControls((s) => s.voiceFilter);
  const setVoiceFilter = useVoiceCallControls((s) => s.setVoiceFilter);
  const speechRate = useVoiceCallControls((s) => s.speechRate);
  const setSpeechRate = useVoiceCallControls((s) => s.setSpeechRate);
  const { botLabel } = controls;
  return (
    <>
      <SendKeywordRows botLabel={botLabel} />
      {!sendOnKeyword && <SettingRow label="Review before sending" hint={`Time to cancel or edit what was heard before it goes to ${botLabel}.`}>
        <select aria-label="Review before sending" value={reviewSeconds} onChange={(e) => setReviewSeconds(Number(e.target.value))} className={ROW_SELECT}>
          {REVIEW_SECONDS_CHOICES.map((s) => (
            <option key={s} value={s}>{s === 0 ? "Off" : `${s} second${s === 1 ? "" : "s"}`}</option>
          ))}
        </select>
      </SettingRow>}
      <SettingRow label="Only my voice" hint="Ignore other people talking nearby. Turning it off also forgets your voice, so it relearns it.">
        <Switch label="Only my voice" on={voiceFilter} onChange={setVoiceFilter} />
      </SettingRow>
      <SettingRow label="Check in when quiet" hint={`${botLabel} speaks up after this much silence.`}>
        <select aria-label="Check in when quiet" value={quietCheckSeconds} onChange={(e) => setQuietCheckSeconds(Number(e.target.value))} className={ROW_SELECT}>
          {QUIET_CHECK_CHOICES.map((s) => (
            <option key={s} value={s}>{s === 0 ? "Off" : s < 60 ? `After ${s} seconds` : `After ${s / 60} minute${s === 60 ? "" : "s"}`}</option>
          ))}
        </select>
      </SettingRow>
      <SpeechSpeedChoices controls={controls} speechRate={speechRate} onPick={setSpeechRate} />
      <MicChoiceRow />
      <SettingRow label="Call sounds" hint={`A soft tone while ${botLabel} is working, and one when the call connects or ends.`}>
        <CallSoundsSwitch />
      </SettingRow>
    </>
  );
}

/** One Volume for the bot's voice: the chat menu's shared slider drives call audio too. */
export function useCallVolumeSync(callBot: string | null | undefined) {
  const { volume, setVolume } = useChatVoicePrefs(callBot ?? "");
  const setCallVolume = useVoiceCallControls((s) => s.setVolume);
  useEffect(() => {
    // Migrate the retired call-only volume once, preferring it over the chat value.
    try {
      if (globalThis.localStorage?.getItem(CALL_VOLUME_KEY) != null) {
        setVolume(Math.max(0.25, loadCallVolume()));
        globalThis.localStorage.removeItem(CALL_VOLUME_KEY);
      }
    } catch { /* private mode */ }
  }, [setVolume]);
  useEffect(() => {
    // TASK-3794: the volume picked in the browser drives a call running in the avatar window.
    if (!useVoiceCallControls.getState().volumeShared) setCallVolume(volume);
  }, [volume, setCallVolume]);
}

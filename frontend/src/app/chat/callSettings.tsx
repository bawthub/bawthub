/**
 * Call settings and the audio route switch for the call menu (TASK-3046).
 */
import { Switch } from "@/lib/ui/Switch";
import { DefaultSpeedButton } from "@/lib/ui/SpeedRange";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Bluetooth, Ear, Headphones, Volume2, type LucideIcon } from "lucide-react";
import { chimesEnabled, onChimesChange, setChimesEnabled } from "../nativeShell/earcons";
import { pickCallRoute, speakerToggleTarget, useCallRoute, type RouteType } from "../nativeShell/callRoute";
import { botSpeedOptions, QUIET_CHECK_OPTIONS, REVIEW_OPTIONS, settingLabel, speakerOptions } from "./callSettingList";
import { notify } from "@/lib/notifications/notify";
import { useBackendServerUrl } from "../useBackendServerUrl";
import { voiceOwnSpeed } from "./voice/useRenameVoice";
import { useChatVoicePrefs } from "./voice/useChatVoicePrefs";
import { MAX_KEYWORD_CHARS } from "../spokenKeyword";
import { hasCapability, shellInfo } from "@/lib/nativeShell";
import { usePreference } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { phoneMicOn, savePhoneMic } from "../nativeShell/handsFree";
import type { Speaker } from "@/lib/wire/voice";
import { CALL_VOLUME_KEY, loadCallVolume, SPEAKER_NOT_SAVED, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";

const ROUTE_ICONS: Partial<Record<RouteType, LucideIcon>> = {
  // The app's usual speaker icon (read-aloud uses it too), not the box speaker.
  speaker: Volume2,
  earpiece: Ear,
  bluetooth: Bluetooth,
  wired: Headphones,
};

/** TASK-3046: where call audio plays now and the one-tap switch to the other output. */
export function useRouteToggle() {
  const current = useCallRoute((s) => s.wanted ?? s.current);
  const available = useCallRoute((s) => s.available);
  const target = speakerToggleTarget(current, available);
  const on = current?.type === "speaker";
  const choose = () => {
    if (target) pickCallRoute(target);
  };
  // The icon shows where the call plays now, so it reads without a label on a phone.
  // The ear only when the phone says so: an unknown route is just sound.
  const Icon = (current && ROUTE_ICONS[current.type]) ?? Volume2;
  const name = on ? "Phone speaker" : current?.name ?? "Phone";
  const title = !target ? "Audio output (no other output right now)" : on ? `Switch to ${target.name}` : "Switch to speaker";
  return { target, on, choose, Icon, name, title };
}

/** Call sounds is remembered on this device and silences every cue; the working tone's own switch is on the account. */
function CallSoundRows({ botLabel }: { botLabel: string }) {
  const on = useSyncExternalStore(onChimesChange, chimesEnabled, () => true);
  const [workingTone, setWorkingTone] = usePreference(ACCOUNT_PREF_KEYS.callWorkingTone, true);
  return (
    <>
      <SettingRow label={settingLabel("call_sounds")} caption="This device" hint="Tones when the call connects, ends or fails, and when no answer is coming. Off also silences the working tone. Applies to this device.">
        <Switch words className="text-cyan-200" label="Call sounds, this device" on={on} onChange={setChimesEnabled} />
      </SettingRow>
      <SettingRow label={settingLabel("working_tone")} caption={on ? "All devices" : "All devices · Muted here"} hint={`A soft tone now and then while ${botLabel} works on an answer. Applies to all your devices.`}>
        <Switch words className="text-cyan-200" label={on ? "Working tone, all devices" : "Working tone, all devices, muted here"} on={workingTone} onChange={setWorkingTone} />
      </SettingRow>
    </>
  );
}

export const ROW_SELECT = "h-9 max-w-[65%] [field-sizing:content] rounded-md border border-cyan-200/25 bg-slate-800 px-2 text-right text-label text-cyan-100 focus:border-cyan-300/60 focus:outline-none";

/**
 * TASK-3383: how the phone app makes a call. "Hands-free": the bot's voice
 * plays as media (car or earbuds at media volume, or the speaker) and the mic
 * is off while the bot talks. "Phone call": earpiece or speaker, and what a
 * car's or headset's own mic needs. Applies from the next call.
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
    <SettingRow label={settingLabel("call_type")} hint="Phone call: hold the phone to your ear, use its speaker, or a car's or headset's own mic. Hands-free: the bot plays as media and may not hear you while it talks; tap Stop to interrupt. Applies from the next call.">
      <select aria-label="Call type" value={phoneMic ? "handsfree" : "call"} onChange={(e) => { const on = e.target.value === "handsfree"; savePhoneMic(on); setPhoneMic(on); }} className={ROW_SELECT}>
        <option value="call">Phone call</option>
        <option value="handsfree">Hands-free</option>
      </select>
    </SettingRow>
  );
}

/** TASK-2959: one compact row, label left and its current value right; the explanation is the row's tooltip. A caption is for what a phone, which has no tooltip, must show. */
export function SettingRow({ label, caption, hint, children }: { label: string; caption?: string; hint: string; children: ReactNode }) {
  return (
    <label title={hint} className="flex min-h-11 items-center gap-3 border-t border-white/5 px-4 first:border-t-0">
      <span className="min-w-0 flex-1 truncate text-label text-white/90">
        {label}
        {caption && <span className="block truncate text-caption text-white/60">{caption}</span>}
      </span>
      {children}
    </label>
  );
}

/** The bot's own speech speed, blank for its voice's or the site's (TASK-4523); hidden for voices that would ignore it. */
export function SpeechSpeedChoices({ controls }: { controls: VoiceCallControls }) {
  const { botLabel, speed, setSpeed } = controls;
  const voice = controls.voices.find((v) => v.id === controls.voiceId);
  const url = useBackendServerUrl();
  const path = voice?.moshiPath;
  const hasSpeed = !!voice?.speed;
  const select = useRef<HTMLSelectElement>(null);
  const [own, setOwn] = useState<{ path?: string; speed: number | null } | null>(null);
  useEffect(() => {
    if (!hasSpeed) return;
    let live = true;
    void voiceOwnSpeed(url, path).then((read) => { if (live) setOwn({ path, speed: read }); });
    return () => { live = false; };
  }, [url, path, hasSpeed]);
  if (!hasSpeed) return null;
  const fallback = own?.path === path ? own?.speed ?? null : null;
  return (
    <>
      <SettingRow label={settingLabel("speech_speed")} caption="This bot only" hint={`Only ${botLabel}; other bots with this voice keep their speed. Applies from ${botLabel}'s next reply.`}>
        <select ref={select} aria-label="Speech speed, this bot only" value={speed ?? ""} onChange={(e) => setSpeed(e.target.value === "" ? null : Number(e.target.value))} className={ROW_SELECT}>
          {botSpeedOptions(fallback, speed).map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
        </select>
      </SettingRow>
      {/* On its own line: beside the select it left no room for the row's name. */}
      {speed !== null && (
        <div className="flex justify-end px-4 pb-2">
          <DefaultSpeedButton speed={fallback} onClick={() => { select.current?.focus(); setSpeed(null); }} />
        </div>
      )}
    </>
  );
}

/** TASK-4742: who speaks on calls with this bot. The pick shows at once, and goes back if it can't be. */
export function WhoSpeaksRow({ controls: { botLabel, setSpeaker } }: { controls: VoiceCallControls }) {
  const speaker = useVoiceCallControls((s) => s.speaker ?? "bot");
  const [picked, setPicked] = useState<Speaker | null>(null);
  const pick = async (to: Speaker) => {
    setPicked(to);
    try {
      if (!(await setSpeaker(to))) notify.info(SPEAKER_NOT_SAVED, { source: "voice" });
    } catch (error) {
      notify.warning((error as Error).message, { source: "voice" });
    }
    setPicked(null);
  };
  return (
    <>
      <SettingRow label={settingLabel("voice_mode")} caption="This bot only" hint={`The full reply is always in chat. A change holds for this and later calls with ${botLabel}.`}>
        <select aria-label="Who speaks on calls" value={picked ?? speaker} disabled={picked !== null} onChange={(e) => void pick(e.target.value as Speaker)} className={ROW_SELECT}>
          {speakerOptions(botLabel).map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
        </select>
      </SettingRow>
      {/* Read before choosing: a pick already changes the next reply, and a phone has no tooltip. */}
      <p className="px-4 pb-3 text-caption text-white/60">
        Narrator tells you the short version in {botLabel}&apos;s voice. OpenAI Narrator tells it in a separate voice. {botLabel}&apos;s own voice reads the full reply.
      </p>
    </>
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
      <SettingRow label={settingLabel("send_on_keyword")} hint={`Pausing never sends. What you say builds up as one message, and goes to ${botLabel} when you end with the keyword or press Send now.`}>
        <Switch words className="text-cyan-200" label="Send when I say a keyword" on={on} onChange={setOn} />
      </SettingRow>
      {on && (
        <SettingRow label={settingLabel("send_keyword")} hint="Say it last. It is left out of the message. Empty goes back to “send it”.">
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
  const { botLabel } = controls;
  return (
    <>
      <SendKeywordRows botLabel={botLabel} />
      {!sendOnKeyword && <SettingRow label={settingLabel("review_seconds")} hint={`Time to cancel or edit what was heard before it goes to ${botLabel}.`}>
        <select aria-label="Review before sending" value={reviewSeconds} onChange={(e) => setReviewSeconds(Number(e.target.value))} className={ROW_SELECT}>
          {REVIEW_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </SettingRow>}
      <SettingRow label={settingLabel("only_my_voice")} hint="Ignore other people talking nearby. Turning it off also forgets your voice, so it relearns it.">
        <Switch words className="text-cyan-200" label="Only my voice" on={voiceFilter} onChange={setVoiceFilter} />
      </SettingRow>
      <SettingRow label={settingLabel("quiet_check_seconds")} hint={`${botLabel} speaks up after this much silence.`}>
        <select aria-label="Check in when quiet" value={quietCheckSeconds} onChange={(e) => setQuietCheckSeconds(Number(e.target.value))} className={ROW_SELECT}>
          {QUIET_CHECK_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </SettingRow>
      <WhoSpeaksRow controls={controls} />
      <SpeechSpeedChoices controls={controls} />
      <MicChoiceRow />
      <CallSoundRows botLabel={botLabel} />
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

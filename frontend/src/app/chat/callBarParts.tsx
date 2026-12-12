/** Small pieces of the call bar (TASK-2785, TASK-2863). */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { chimesEnabled, setChimesEnabled } from "../nativeShell/earcons";
import { Bluetooth, Ear, Headphones, Volume2, X, type LucideIcon } from "lucide-react";
import { saveRoutePref, selectCallRoute, speakerToggleTarget, useCallRoute, type RouteType } from "../nativeShell/callRoute";
import { closeCallReplay, pauseCallReplay, playCallReplay, seekCallReplay, useCallReplay } from "./callReplay";
import type { PendingSubmit } from "../voiceCallControls";
import { formatAudioTime, RoundButton, SeekTrack } from "./responseAudio/ResponseAudioPlayer";

const stop = (e: ReactPointerEvent) => e.stopPropagation();

const ROUTE_ICONS: Partial<Record<RouteType, LucideIcon>> = {
  // The app's usual speaker icon (read-aloud uses it too), not the box speaker.
  speaker: Volume2,
  earpiece: Ear,
  bluetooth: Bluetooth,
  wired: Headphones,
};

/**
 * TASK-2951: in the phone app, moves the call between the loudspeaker and the
 * earpiece or a headset. Renders nothing in a browser or with no choice.
 */
export function SpeakerButton({ always = false, disabled, buttonClass, iconClass, labelClass }: { /** TASK-2981: the phone app always shows it, so the row never changes shape mid-call. */ always?: boolean; disabled: boolean; buttonClass: string; iconClass: string; labelClass: string }) {
  const current = useCallRoute((s) => s.current);
  const available = useCallRoute((s) => s.available);
  const target = speakerToggleTarget(current, available);
  if (!target && !always) return null;
  const on = current?.type === "speaker";
  // The icon shows where the call plays now, so it reads without a label on a phone.
  const RouteIcon = ROUTE_ICONS[current?.type ?? "earpiece"] ?? Ear;
  const choose = () => {
    if (!target) return;
    saveRoutePref(target.type === "speaker" ? "speaker" : "earpiece");
    selectCallRoute(target, "button");
  };
  return (
    <button
      type="button"
      onPointerDown={stop}
      onClick={choose}
      disabled={disabled || !target}
      aria-pressed={on}
      data-testid="call-speaker"
      className={`${buttonClass} ${on ? "bg-sky-600 text-white" : "bg-slate-700 text-white hover:bg-slate-600"}`}
      title={!target ? "Audio output (no other output right now)" : on ? `Switch to ${target.name}` : "Switch to speaker"}
    >
      <RouteIcon aria-hidden="true" className={iconClass} />
      {/* A headset's name can be long ("Galaxy Buds4 Pro (left)"): capped and truncated. */}
      <span className={`${labelClass} max-w-[8rem]`}>{on ? "Speaker" : current?.name ?? "Phone"}</span>
    </button>
  );
}

/** TASK-2951: the phone app's Status chimes switch, remembered on this device. */
export function ChimesCheckbox() {
  const [on, setOn] = useState(chimesEnabled);
  return (
    <input
      type="checkbox"
      aria-label="Status chimes"
      checked={on}
      onChange={(e) => {
        setChimesEnabled(e.target.checked);
        setOn(e.target.checked);
      }}
      className="h-5 w-5 accent-cyan-400"
    />
  );
}

/** TASK-2863: replay of the last reply, with the chat reply player's seek bar. */
export function CallReplayRow() {
  const playing = useCallReplay((s) => s.playing);
  const position = useCallReplay((s) => s.positionSec);
  const duration = useCallReplay((s) => s.durationSec);
  return (
    <div data-testid="call-replay" onPointerDown={stop} className="flex min-w-0 cursor-default items-center gap-2 px-2">
      <RoundButton label={playing ? "Pause replay" : "Play replay"} paused={!playing} onClick={() => (playing ? pauseCallReplay() : playCallReplay())} />
      <SeekTrack at={Math.min(position, duration || position)} max={duration} fill="rgb(56 189 248)" onSeek={seekCallReplay} />
      <span className="shrink-0 whitespace-nowrap text-caption tabular-nums text-white/60">
        {formatAudioTime(position)} / {formatAudioTime(duration)}
      </span>
      <button type="button" onClick={closeCallReplay} title="Close replay" aria-label="Close replay" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-white/70 hover:bg-white/15">
        <X aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  );
}

/** How often the meter may change, ms (about 15 a second). */
const METER_STEP_MS = 66;
/** Bar height in steps, so tiny changes don't repaint. */
const meterSteps = (v: number, gain: number) => Math.round(Math.max(0.15, Math.min(1, v * gain * 1.6)) * 8);

/**
 * Live mic level: bars scaled without a re-render. It writes only when a bar
 * actually changes and at most about 15 times a second: a write every frame
 * kept the glass call bar repainting at the screen's full rate for the whole
 * call and heated phones (TASK-2951).
 */
export function MicMeter({ level, muted }: { level: () => number; muted: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (muted) return;
    let raf = 0;
    let last = 0;
    const shown = [-1, -1, -1, -1];
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < METER_STEP_MS) return;
      last = now;
      const v = level();
      const bars = ref.current?.children;
      if (!bars) return;
      for (let i = 0; i < bars.length; i++) {
        const step = meterSteps(v, [0.6, 1, 0.8, 0.5][i] ?? 1);
        if (step === shown[i]) continue;
        shown[i] = step;
        (bars[i] as HTMLElement).style.transform = `scaleY(${Math.max(0.15, step / 8)})`;
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [level, muted]);
  return (
    <span ref={ref} data-testid="call-mic-meter" aria-hidden="true" title="Mic level" className={`flex h-5 shrink-0 items-center gap-0.5 ${muted ? "opacity-30" : ""}`}>
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="h-5 w-1 origin-center rounded-full bg-emerald-400 transition-transform duration-75" style={{ transform: "scaleY(0.15)" }} />
      ))}
    </span>
  );
}

/** Seconds left before a reviewed utterance is sent, ticking on animation frames. */
export function Countdown({ pending }: { pending: PendingSubmit }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const left = Math.max(0, pending.deadline - Date.now());
      if (textRef.current) textRef.current.textContent = `Sending in ${Math.ceil(left / 1000)}s`;
      if (barRef.current) barRef.current.style.transform = `scaleX(${pending.seconds > 0 ? left / (pending.seconds * 1000) : 0})`;
      if (left > 0) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [pending]);
  return (
    <div className="flex flex-col gap-1">
      <span ref={textRef} className="text-body font-semibold text-sky-200 tabular-nums">Sending in {Math.ceil(pending.seconds)}s</span>
      <span className="block h-1.5 w-full overflow-hidden rounded-full bg-white/15">
        <span ref={barRef} className="block h-full w-full origin-left rounded-full bg-sky-400" />
      </span>
    </div>
  );
}

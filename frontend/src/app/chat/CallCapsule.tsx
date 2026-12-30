/**
 * TASK-3046: the live call in the composer of the call's chat. A pill with
 * Call options (with time), Mute and Speaker (phone app), then
 * a red End. Labels show from a 560 px wide composer; narrower, icons only.
 * TASK-3130: below 40rem the time text drops (the menu opens from the chevron),
 * buttons match the 30/34 px row, and below 22rem the pill tightens so Speaker
 * still fits a 360 px phone (TASK-3614).
 */
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Loader2, Mic, MicOff, Pause, PhoneOff, TriangleAlert } from "lucide-react";
import { callStopNote } from "../callAudioDiagnostics";
import { hangUpCall } from "../callHangUp";
import { CALL_PRESS } from "./composerRowStyles";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { inNativeShell } from "@/lib/nativeShell";
import { useRouteToggle } from "./callSettings";
import { useCallRoute } from "../nativeShell/callRoute";
import { usePlaysAsMedia } from "../nativeShell/phoneCallMode";
import { END_REACH, useEndTapGuard } from "@/lib/endTapGuard";
import { CallMenu } from "./CallMenu";
import { RECONNECTING } from "../callReconnect";
import { CallDeviceNotice, useDeviceNotice } from "./CallDeviceNotice";
import { useWordsAwaitKeyword } from "./CallLiveMessage";
import { useCallDeviceView } from "../audioDeviceView";
import { cancelCappedFrame, requestCappedFrame } from "@/lib/cappedFrame";
import { formatClock } from "@/lib/format";

// Taller to the finger than it looks.
const ROUND = `${CALL_PRESS} relative after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-[''] grid h-[30px] w-[30px] @[22rem]/composer:h-8 @[22rem]/composer:w-8 shrink-0 place-items-center rounded-full text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70`;
/** Wide enough for "End", "Ending" and "Ended", so Mute stays put when the word changes. */
const END_WIDTH = "@[35rem]/composer:w-[calc(50px+1.85em)]";
const LABEL = "hidden @[35rem]/composer:inline";
/** Without its word, End is a wide red pill for a thumb (TASK-4543); the negative margin keeps the row as tall as it was.
 *  It narrows only when a 320 px phone has no room left. */
const END_SIZE = "h-[30px] min-w-[30px] shrink-0 @max-[35rem]/composer:-my-1 @max-[35rem]/composer:h-10 @max-[35rem]/composer:w-14 @max-[35rem]/composer:min-w-10 @max-[35rem]/composer:shrink @[35rem]/composer:h-8 @[35rem]/composer:min-w-8 @[40rem]/composer:h-9 @[40rem]/composer:min-w-9";
const END_ICON = "h-4 w-4 @max-[35rem]/composer:h-[22px] @max-[35rem]/composer:w-[22px]";

/** Mute glows with the mic level: at most ~15 writes a second, only on change. */
function useMicGlow(ref: React.RefObject<HTMLElement | null>, level: () => number, muted: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!el || muted) { el?.style.removeProperty("--call-mic"); return; }
    // TASK-3465: the shared 30 fps scheduler; writes only on change.
    let id = 0, shown = -1;
    const draw = () => {
      id = requestCappedFrame(draw);
      const step = Math.round(Math.min(1, level() * 1.6) * 8);
      if (step === shown) return;
      shown = step;
      el.style.setProperty("--call-mic", (step / 8).toFixed(2));
    };
    id = requestCappedFrame(draw);
    return () => cancelCappedFrame(id);
  }, [ref, level, muted]);
}

/** Three small bars moving with the mic, beside the time; the same writes-on-change rule as the glow. */
function MiniMeter({ level }: { level: () => number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let id = 0, shown = -1;
    const draw = () => {
      id = requestCappedFrame(draw);
      const step = Math.round(Math.min(1, level() * 1.6) * 8);
      if (step === shown || !ref.current) return;
      shown = step;
      // The middle bar leads, so quiet speech already moves something.
      [...ref.current.children].forEach((bar, i) => { (bar as HTMLElement).style.transform = `scaleY(${Math.min(1, 0.28 + (step / 8) * (i === 1 ? 1 : 0.7)).toFixed(2)})`; });
    };
    id = requestCappedFrame(draw);
    return () => cancelCappedFrame(id);
  }, [level]);
  return (
    <span ref={ref} aria-hidden="true" data-testid="call-mini-meter" className="hidden h-4 items-center gap-0.5 px-0.5 @[22rem]/composer:flex">
      {[0, 1, 2].map((i) => <i key={i} className="h-3 w-[3px] rounded-full bg-emerald-400" style={{ transform: "scaleY(.28)" }} />)}
    </span>
  );
}

/** One tap between speaker and the private output; with more outputs, or in a hands-free call, it opens the picker in the menu. */
function SpeakerRound({ disabled, onPick }: { disabled: boolean; onPick: (anchor: HTMLElement) => void }) {
  const { target, choose, Icon, title } = useRouteToggle();
  const many = useCallRoute((s) => s.available.length > 2);
  const picker = usePlaysAsMedia() || many;
  const label = picker ? "Choose where sound plays" : title;
  return (
    <button type="button" onClick={(e) => (picker ? onPick(e.currentTarget) : choose())} disabled={disabled || (!picker && !target)} title={label} aria-label={label} aria-haspopup={picker ? "dialog" : undefined} data-testid="call-speaker"
      className={`${ROUND} text-slate-200 hover:bg-white/10 disabled:opacity-50`}>
      <Icon aria-hidden="true" className="h-4 w-4" />
    </button>
  );
}

export function CallCapsule({ controls }: { controls: VoiceCallControls }) {
  const { isMuted, callDuration, isPaused } = controls;
  // TASK-4539: a call that is ending keeps its place, so a tap meant for End can't reach Call.
  const ending = useVoiceCallControls((s) => s.ending);
  const inCall = controls.inCall && !ending;
  const hangUpFailed = useVoiceCallControls((s) => s.hangUpFailed);
  const micOn = inCall && !hangUpFailed;
  const micRef = useRef<HTMLButtonElement>(null);
  const { ref: endRef, check: checkEndTap } = useEndTapGuard<HTMLButtonElement>(inCall);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const menuOpen = !!menuAnchor;
  const setMenuOpen = (open: boolean) => { if (!open) setMenuAnchor(null); };
  useMicGlow(micRef, controls.micLevel, isMuted || !micOn);
  const [timeButton, setTimeButton] = useState<HTMLButtonElement | null>(null);
  const devices = useCallDeviceView();
  const reconnecting = inCall && !!controls.reconnecting;
  const noSignal = micOn && !isMuted && devices?.signal === "silent";
  const deviceNotice = useDeviceNotice(devices, isMuted, menuOpen);
  // The caller's unsent words say it themselves (CallLiveMessage), so nothing covers their buttons.
  const words = useVoiceCallControls((s) => !!s.liveUserText);
  const awaitKeyword = useWordsAwaitKeyword(controls.callBot);
  const notice = reconnecting ? (menuOpen || words ? null : RECONNECTING) : noSignal && awaitKeyword ? null : deviceNotice;
  return (
    <>
      <span data-testid="call-capsule" style={{ viewTransitionName: "call-capsule" }} className="flex h-[34px] @[40rem]/composer:h-9 shrink-0 items-center rounded-full bg-[#13233c] px-0.5 @[22rem]/composer:gap-0.5">
        <button
          ref={setTimeButton}
          type="button"
          onClick={(e) => setMenuAnchor(menuAnchor ? null : e.currentTarget)}
          disabled={!!ending}
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          title={reconnecting ? "Call options (reconnecting)" : noSignal ? "Call options (no mic signal)" : isPaused ? "Call options (auto-reply paused)" : "Call options"}
          data-testid="call-time"
          className={`${CALL_PRESS} inline-flex h-[30px] @[22rem]/composer:h-8 items-center gap-0.5 rounded-full px-0.5 @[22rem]/composer:px-1 @[40rem]/composer:pl-2 @[40rem]/composer:pr-1.5 text-label font-semibold tabular-nums text-slate-200 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 disabled:opacity-50`}
        >
          {reconnecting
            ? <Loader2 aria-label="Reconnecting" data-testid="call-reconnecting" className="h-4 w-4 shrink-0 animate-spin text-amber-200 motion-reduce:animate-none" />
            : noSignal
            ? <TriangleAlert aria-label="No mic signal" className="h-4 w-4 text-amber-200" />
            : micOn && !isMuted && !inNativeShell() && <MiniMeter level={controls.micLevel} />}
          <span className="hidden @[40rem]/composer:inline">{controls.inCall ? formatClock(callDuration) : "…"}</span>
          {isPaused ? <Pause aria-label="Auto-reply paused" className="h-3.5 w-3.5 text-slate-400" /> : <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />}
        </button>
        <button
          ref={micRef}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => controls.setMuted(!isMuted)}
          disabled={!micOn}
          aria-pressed={isMuted}
          data-off={ending || hangUpFailed ? "" : undefined}
          aria-label={hangUpFailed ? "Mic off" : isMuted ? "Unmute" : "Mute"}
          title={hangUpFailed ? "Mic off" : isMuted ? "Unmute" : "Mute"}
          data-testid="call-mute"
          className={`call-mic ${ROUND} @[35rem]/composer:w-auto @[35rem]/composer:gap-1.5 @[35rem]/composer:pl-2 @[35rem]/composer:pr-3 inline-flex items-center justify-center text-label font-medium ${ending || hangUpFailed ? "opacity-50" : ""}`}
        >
          {isMuted || hangUpFailed ? <MicOff aria-hidden="true" className="h-4 w-4" /> : <Mic aria-hidden="true" className="h-4 w-4" />}
          <span className={LABEL}>{isMuted ? "Unmute" : "Mute"}</span>
        </button>
        {inNativeShell() && <SpeakerRound disabled={!inCall} onPick={setMenuAnchor} />}
      </span>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        ref={endRef}
        onClick={(e) => {
          const { blocked, note } = checkEndTap(e.detail);
          if (blocked) return callStopNote("composer-end-ignored", { blocked, ...note });
          setMenuOpen(false);
          callStopNote("composer-end", note);
          hangUpCall();
        }}
        disabled={!inCall}
        aria-label={ending ? (ending.over ? "Call ended" : "Ending the call") : hangUpFailed ? "End call. Hanging up failed and the mic is off" : "End call"}
        title={ending ? undefined : "Hang up"}
        data-testid="call-end"
        className={`${CALL_PRESS} ${END_REACH} inline-flex ${END_SIZE} items-center justify-center ${ending ? "gap-1" : "gap-1.5"} rounded-full ${ending ? "bg-slate-600 opacity-100" : "bg-red-600 hover:bg-red-500 disabled:opacity-60"} ${END_WIDTH} px-0 text-label font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300/70`}
      >
        {ending && !ending.over
          ? <Loader2 aria-hidden="true" className={`${END_ICON} animate-spin motion-reduce:animate-none`} />
          : <PhoneOff aria-hidden="true" className={END_ICON} />}
        <span className={LABEL}>{ending ? (ending.over ? "Ended" : "Ending") : "End"}</span>
      </button>
      {/* The pop-out window has no room to float it; the amber sign on the time says it there. */}
      {notice && micOn && timeButton?.ownerDocument === document && <CallDeviceNotice text={notice} anchor={timeButton} onOpen={() => setMenuAnchor(timeButton)} />}
      {menuAnchor && !ending && <CallMenu controls={controls} devices={devices} anchor={menuAnchor} onClose={() => setMenuOpen(false)} />}
    </>
  );
}

/**
 * TASK-3046: the live call in the composer of the call's chat. A pill with
 * Mute, Speaker (phone app) and the call time that opens the call menu, then
 * a red End. Labels show from a 560 px wide composer; narrower, icons only.
 */
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Mic, MicOff, Pause, PhoneOff } from "lucide-react";
import { callStopNote } from "../callAudioDiagnostics";
import { callComposerKeepOnHangUp } from "../callComposer";
import { formatCallTime, type VoiceCallControls } from "../voiceCallControls";
import { inNativeShell } from "../nativeShell/nativeShell";
import { useRouteToggle } from "./callSettings";
import { useCallRoute } from "../nativeShell/callRoute";
import { CallMenu } from "./CallMenu";

const ROUND = "grid h-8 w-8 shrink-0 place-items-center rounded-full text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70";
const LABEL = "hidden @[35rem]/composer:inline";

/** Mute glows with the mic level: at most ~15 writes a second, only on change. */
function useMicGlow(ref: React.RefObject<HTMLElement | null>, level: () => number, muted: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!el || muted) { el?.style.removeProperty("--call-mic"); return; }
    let raf = 0, last = 0, shown = -1;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < 66) return;
      last = now;
      const step = Math.round(Math.min(1, level() * 1.6) * 8);
      if (step === shown) return;
      shown = step;
      el.style.setProperty("--call-mic", (step / 8).toFixed(2));
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [ref, level, muted]);
}

/** One tap between speaker and the private output; with three or more outputs it opens the picker in the menu. */
function SpeakerRound({ disabled, onPick }: { disabled: boolean; onPick: (anchor: HTMLElement) => void }) {
  const { target, choose, Icon, title } = useRouteToggle();
  const many = useCallRoute((s) => s.available.length > 2);
  const label = many ? "Choose where sound plays" : title;
  return (
    <button type="button" onClick={(e) => (many ? onPick(e.currentTarget) : choose())} disabled={disabled || !target} title={label} aria-label={label} aria-haspopup={many ? "dialog" : undefined} data-testid="call-speaker"
      className={`${ROUND} text-slate-200 hover:bg-white/10 disabled:opacity-50`}>
      <Icon aria-hidden="true" className="h-4 w-4" />
    </button>
  );
}

export function CallCapsule({ controls }: { controls: VoiceCallControls }) {
  const { inCall, isMuted, callDuration, isPaused } = controls;
  const micRef = useRef<HTMLButtonElement>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const menuOpen = !!menuAnchor;
  const setMenuOpen = (open: boolean) => { if (!open) setMenuAnchor(null); };
  useMicGlow(micRef, controls.micLevel, isMuted || !inCall);
  return (
    <>
      <span data-testid="call-capsule" style={{ viewTransitionName: "call-capsule" }} className="flex h-9 shrink-0 items-center gap-0.5 rounded-full bg-[#13233c] px-0.5">
        <button
          ref={micRef}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => controls.setMuted(!isMuted)}
          disabled={!inCall}
          aria-pressed={isMuted}
          aria-label={isMuted ? "Unmute" : "Mute"}
          title={isMuted ? "Unmute" : "Mute"}
          data-testid="call-mute"
          className={`call-mic ${ROUND} @[35rem]/composer:w-auto @[35rem]/composer:gap-1.5 @[35rem]/composer:pl-2 @[35rem]/composer:pr-3 inline-flex items-center justify-center text-label font-medium`}
        >
          {isMuted ? <MicOff aria-hidden="true" className="h-4 w-4" /> : <Mic aria-hidden="true" className="h-4 w-4" />}
          <span className={LABEL}>{isMuted ? "Unmute" : "Mute"}</span>
        </button>
        {inNativeShell() && <SpeakerRound disabled={!inCall} onPick={setMenuAnchor} />}
        <button
          type="button"
          onClick={(e) => setMenuAnchor(menuAnchor ? null : e.currentTarget)}
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          title={isPaused ? "Call options (auto-reply paused)" : "Call options"}
          data-testid="call-time"
          className="inline-flex h-8 items-center gap-0.5 rounded-full pl-2 pr-1.5 text-label font-semibold tabular-nums text-slate-200 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
        >
          {inCall ? formatCallTime(callDuration) : "…"}
          {isPaused ? <Pause aria-label="Auto-reply paused" className="h-3.5 w-3.5 text-slate-400" /> : <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />}
        </button>
      </span>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => { setMenuOpen(false); callStopNote("composer-end"); callComposerKeepOnHangUp(); controls.toggleCall(); }}
        disabled={!inCall}
        aria-label="End call"
        title="Hang up"
        data-testid="call-end"
        className="inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-red-600 disabled:opacity-60 px-2 text-label font-semibold text-white hover:bg-red-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300/70 @[35rem]/composer:px-3.5"
      >
        <PhoneOff aria-hidden="true" className="h-4 w-4" />
        <span className={LABEL}>End</span>
      </button>
      {menuAnchor && <CallMenu controls={controls} anchor={menuAnchor} onClose={() => setMenuOpen(false)} />}
    </>
  );
}

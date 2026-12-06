/** Small pieces of the call bar (TASK-2785, TASK-2863). */
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { X } from "lucide-react";
import { closeCallReplay, pauseCallReplay, playCallReplay, seekCallReplay, useCallReplay } from "./callReplay";
import { formatAudioTime, RoundButton, SeekTrack } from "./responseAudio/ResponseAudioPlayer";

const stop = (e: ReactPointerEvent) => e.stopPropagation();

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

/** Live mic level: bars scaled on each animation frame, no re-render. */
export function MicMeter({ level, muted }: { level: () => number; muted: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (muted) return;
    let raf = 0;
    const draw = () => {
      const v = level();
      const bars = ref.current?.children;
      if (bars) {
        for (let i = 0; i < bars.length; i++) {
          const gain = [0.6, 1, 0.8, 0.5][i] ?? 1;
          (bars[i] as HTMLElement).style.transform = `scaleY(${Math.max(0.15, Math.min(1, v * gain * 1.6))})`;
        }
      }
      raf = requestAnimationFrame(draw);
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

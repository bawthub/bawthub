/** TASK-2863: replay of the last reply, with the chat reply player's seek bar (restored in the follower card, TASK-3047). */
import type { PointerEvent as ReactPointerEvent } from "react";
import { X } from "lucide-react";
import { closeCallReplay, pauseCallReplay, playCallReplay, seekCallReplay, useCallReplay } from "./callReplay";
import { formatAudioTime, RoundButton, SeekTrack } from "./responseAudio/ResponseAudioPlayer";

const stop = (e: ReactPointerEvent) => e.stopPropagation();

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

/** The Replay toggle: off while nothing is held or while the bot is talking, as the call bar had it. */
export function CallReplayButton({ inCall, botTalking }: { inCall: boolean; botTalking: boolean }) {
  const replayable = useCallReplay((s) => s.availableSec > 0);
  const open = useCallReplay((s) => s.open);
  return (
    <button
      type="button"
      data-testid="call-replay-toggle"
      onClick={() => (open ? closeCallReplay() : playCallReplay())}
      disabled={!inCall || !replayable || botTalking}
      aria-pressed={open}
      title="Replay last reply"
    >
      Replay
    </button>
  );
}

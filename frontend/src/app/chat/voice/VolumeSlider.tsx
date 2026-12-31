import type { Ref } from "react";

/**
 * Output volume: the user's multiplier over the server's makeup gain (clamped
 * server-side to 0.5–4× the base gain). Muting is the speaker icon's job; this
 * trims loudness within the audible band.
 */
export function VolumeSlider({ volume, onChange, muted = false, inputRef }: {
  volume: number;
  onChange: (volume: number) => void;
  /** Say "Muted" instead of a level nobody can hear. */
  muted?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const percent = `${Math.round(volume * 100)}%`;
  return (
    <label className="flex min-h-11 items-center gap-2">
      <span className="min-w-[3.25rem] text-label text-white/90">Volume</span>
      <input
        ref={inputRef}
        type="range"
        min={0.25}
        max={1.5}
        step={0.05}
        value={volume}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label="Voice output volume"
        aria-valuetext={muted ? `Muted, ${percent}` : percent}
        className="min-w-0 flex-1 cursor-pointer accent-cyan-400"
      />
      <span className="w-10 text-right text-caption tabular-nums text-white/50">
        {muted ? "Muted" : percent}
      </span>
    </label>
  );
}

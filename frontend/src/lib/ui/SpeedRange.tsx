import type { Ref } from "react";
import { Check } from "lucide-react";

/** What following the default is called everywhere; null while its speed is unknown. */
export const defaultSpeedLabel = (speed: number | null) => `Default${speed === null ? "" : ` (${speed}×)`}`;

/** TASK-4962: erases a saved speed, so the default one applies again. */
export function DefaultSpeedButton({ speed, inUse = false, onClick, disabled, className = "" }: {
  /** What the default comes to. */
  speed: number | null;
  /** Nothing is saved: the default is what plays. */
  inUse?: boolean;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button type="button" aria-pressed={inUse} disabled={disabled} onClick={() => { if (!inUse) onClick(); }}
      className={`inline-flex min-h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2.5 text-caption tabular-nums disabled:opacity-50 pointer-coarse:min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${inUse ? "border-cyan-300/40 bg-cyan-500/15 text-cyan-100" : "border-white/20 text-white/85 hover:bg-white/10"} ${className}`}>
      {inUse && <Check aria-hidden="true" className="h-3.5 w-3.5" />}
      {defaultSpeedLabel(speed)}
    </button>
  );
}

/** The speech speed slider itself, 1 being normal; what a move does is the caller's. */
export function SpeedRange({ speed, onChange, inputRef, text = "Speed", label = "Speech speed",sayNormal = false }: {
  speed: number;
  /** Every step of a drag. */
  onChange: (speed: number) => void;
  inputRef?: Ref<HTMLInputElement>;
  /** The words beside it. */
  text?: string;
  /** What a screen reader calls it. */
  label?: string;
  /** Show "Normal" rather than 1×. */
  sayNormal?: boolean;
}) {
  return (
    <label className="flex min-h-11 items-center gap-2">
      <span className="min-w-[3.25rem] text-label text-white/90">{text}</span>
      <input ref={inputRef} type="range" min={0.8} max={1.5} step={0.05} value={speed}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={label} aria-valuetext={speed === 1 ? "Normal" : `${speed}×`}
        className="min-w-0 flex-1 cursor-pointer accent-cyan-400" />
      <span className={`${sayNormal ? "w-14" : "w-10"} text-right text-caption tabular-nums text-white/50`}>{sayNormal && speed === 1 ? "Normal" : `${speed}×`}</span>
    </label>
  );
}

import { Lock, LockOpen } from "lucide-react";

/** Per-row lock at the fixed right edge of a Style control: closed amber
 *  keeps the value when a preset is applied or Reset runs. */
export function LockButton({ locked, label, onToggle }: { locked: boolean; label: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={locked}
      aria-label={locked ? `Unlock ${label}` : `Lock ${label}`}
      title={locked ? `${label} is locked: presets and Reset leave it alone` : `Lock ${label} so presets and Reset leave it alone`}
      onClick={onToggle}
      className="flex items-center justify-center h-6 w-6 pointer-coarse:h-11 pointer-coarse:w-11 -mr-1 shrink-0 rounded focus-visible:outline focus-visible:outline-1 focus-visible:outline-cyan-400"
    >
      {locked
        ? <Lock className="h-3.5 w-3.5 text-amber-400" />
        : <LockOpen className="h-3.5 w-3.5 text-white/50 hover:text-white/80" />}
    </button>
  );
}

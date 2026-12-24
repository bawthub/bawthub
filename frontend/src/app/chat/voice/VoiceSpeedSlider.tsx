/**
 * TASK-3936: the chat Voice menu's Speed, under Volume. It sets the speed saved
 * on the voice in use, the same one the voice lists and the call menu set.
 * Mount with `key={savedId}`: another voice starts over.
 */
import { useEffect, useRef, useState } from "react";

export default function VoiceSpeedSlider({ name, speed, onSave }: {
  name: string;
  /** The saved speed, 1 being normal. */
  speed: number;
  /** Rejects with a reason to show. */
  onSave: (speed: number) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  /** Shown while dragging and saving; null shows what is saved. */
  const [draft, setDraft] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saves = useRef(Promise.resolve());
  const latest = useRef(0);
  const save = useRef(onSave);
  useEffect(() => { save.current = onSave; });

  // The native change event: once on release, where React's onChange fires all through a drag.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const commit = () => {
      const picked = Number(el.value);
      const mine = ++latest.current;
      setDraft(picked);
      setError(null);
      // One at a time, and only the last pick waiting, so that one stays saved.
      saves.current = saves.current.then(async () => {
        if (mine !== latest.current) return;
        try {
          await save.current(picked);
        } catch (err) {
          if (mine === latest.current) setError(`Speed not saved: ${err instanceof Error ? err.message : "the voice service didn't answer"}`);
        }
        // A drag that has already moved on keeps its own value.
        if (mine === latest.current) setDraft((d) => (d === picked ? null : d));
      });
    };
    el.addEventListener("change", commit);
    return () => el.removeEventListener("change", commit);
  }, []);

  const shown = draft ?? speed;
  return (
    <div>
      <label className="flex min-h-11 items-center gap-2">
        <span className="min-w-[3.25rem] text-label text-white/90">Speed</span>
        <input ref={input} type="range" min={0.8} max={1.5} step={0.05} value={shown}
          onChange={(e) => setDraft(Number(e.target.value))}
          aria-label="Speech speed" aria-valuetext={shown === 1 ? "Normal" : `${shown}×`}
          className="min-w-0 flex-1 cursor-pointer accent-cyan-400" />
        <span className="w-10 text-right text-caption tabular-nums text-white/50">{shown}×</span>
      </label>
      {error && <p role="alert" className="text-caption text-rose-200">{error}</p>}
      <p className="text-caption leading-snug text-white/65">Changes {name} everywhere it speaks, from the next reply.</p>
    </div>
  );
}

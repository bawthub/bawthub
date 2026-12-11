"use client";

import { useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import { Button } from "@/lib/ui";
import { SOUND_SETS, playEarcon, setSoundSet, soundSet, type Earcon } from "@/app/nativeShell/earcons";

/** A short run through a call: connected, heard you, thinking, your turn. */
const SAMPLE: readonly Earcon[] = ["connected", "sent", "thinking", "yourTurn"];
const SAMPLE_GAP_MS = 900;

/** TASK-2969: which sound set call status cues use, saved on this device. */
export default function CallSoundSettings() {
  const [choice, setChoice] = useState(() => soundSet().id);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stopPreview = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => stopPreview, []);
  // A new preview replaces the one still playing, so two runs never interleave.
  const preview = (id: string) => {
    stopPreview();
    const set = SOUND_SETS.find((s) => s.id === id);
    if (!set) return;
    timers.current = SAMPLE.map((earcon, i) => setTimeout(() => playEarcon(earcon, set), i * SAMPLE_GAP_MS));
  };
  return (
    <div className="flex flex-col gap-2">
      <label className="text-body font-medium text-[var(--text-primary)]" htmlFor="call-sound-set">
        Sound set
      </label>
      <div className="flex gap-2">
        <select
          id="call-sound-set"
          value={choice}
          onChange={(event) => {
            setChoice(event.target.value);
            setSoundSet(event.target.value);
            preview(event.target.value);
          }}
          className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-slate-900 px-3 py-2 text-reading text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] @sm:max-w-xs"
        >
          {SOUND_SETS.map((set, i) => (
            <option key={set.id} value={set.id}>
              {set.label}
              {i === 0 ? " (default)" : ""}
            </option>
          ))}
        </select>
        <Button type="button" variant="secondary" onClick={() => preview(choice)} aria-label="Play the sound set">
          <Play className="h-4 w-4" /> Play
        </Button>
      </div>
      <p className="text-caption text-[var(--text-secondary)]">
        The sounds a call makes when it connects, hears you, is thinking and hands the turn back. Saved on this device; the Status chimes switch in the call menu still turns them off.
      </p>
    </div>
  );
}

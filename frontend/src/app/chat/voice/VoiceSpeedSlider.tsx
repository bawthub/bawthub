/**
 * TASK-3936: the chat Voice menu's Speed, under Volume. It sets the speed saved
 * on the voice in use, the same one the voice lists set. Default erases it, so
 * the site's speed applies (TASK-4962).
 * Mount with `key={savedId}`: another voice starts over.
 */
import { useEffect, useRef, useState } from "react";
import { DefaultSpeedButton, SpeedRange } from "@/lib/ui/SpeedRange";
import { useDefaultSpeed } from "@/app/(app)/(dashboard)/tools/tts/defaultSpeed";

/** Boxed: a speed of null is the default. */
type Pick = { speed: number | null };

export default function VoiceSpeedSlider({ name, speed, onSave }: {
  name: string;
  /** The saved speed; null follows the site's. */
  speed: number | null;
  /** Rejects with a reason to show. */
  onSave: (speed: number | null) => Promise<void>;
}) {
  const site = useDefaultSpeed();
  const input = useRef<HTMLInputElement>(null);
  /** Shown while dragging and saving; null shows what is saved. */
  const [draft, setDraft] = useState<Pick | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saves = useRef(Promise.resolve());
  const latest = useRef(0);

  const commit = (picked: Pick) => {
    const mine = ++latest.current;
    setDraft(picked);
    setError(null);
    // One at a time, and only the last pick waiting, so that one stays saved.
    saves.current = saves.current.then(async () => {
      if (mine !== latest.current) return;
      try {
        await live.current.onSave(picked.speed);
      } catch (err) {
        if (mine === latest.current) setError(`Speed not saved: ${err instanceof Error ? err.message : "the voice service didn't answer"}`);
      }
      // A drag that has already moved on keeps its own value.
      if (mine === latest.current) setDraft((d) => (d?.speed === picked.speed ? null : d));
    });
  };
  const live = useRef({ commit, onSave });
  useEffect(() => { live.current = { commit, onSave }; });

  // The native change event: once on release, where React's onChange fires all through a drag.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const release = () => live.current.commit({ speed: Number(el.value) });
    el.addEventListener("change", release);
    return () => el.removeEventListener("change", release);
  }, []);

  const shown = draft ? draft.speed : speed;
  return (
    <div>
      <SpeedRange inputRef={input} speed={shown ?? site} onChange={(next) => setDraft({ speed: next })} />
      {error && <p role="alert" className="text-caption text-rose-200">{error}</p>}
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-caption leading-snug text-white/65">Sets {name}&apos;s speed. Bots with their own speed keep it.</p>
        <DefaultSpeedButton speed={site} inUse={shown === null} onClick={() => commit({ speed: null })} />
      </div>
    </div>
  );
}

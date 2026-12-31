"use client";

/** The shared voice row's Rename form, Delete confirmation and Speed (TASK-2138, TASK-3829, TASK-3838). */
import { useEffect, useRef, useState } from "react";
import { DefaultSpeedButton, defaultSpeedLabel } from "@/lib/ui/SpeedRange";
import { useDefaultSpeed } from "@/app/(app)/(dashboard)/tools/tts/defaultSpeed";
import { providerLabel } from "@/lib/ttsProviders";
import { isBuiltInPocketVoice } from "@/app/voiceCloning/bawthubVoices";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";
const PLAIN = `min-h-11 rounded-md px-3 text-label text-white/75 hover:bg-white/10 disabled:opacity-40 ${FOCUS}`;

export function RenameVoiceForm({ name, savedId, onSave, onClose }: {
  name: string;
  savedId: string;
  /** Rejects with a reason to show. */
  onSave: (name: string, savedId: string) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(name);
  // The list can refresh under an open panel: keep the voice it was opened on.
  const [opened] = useState(savedId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(draft, opened);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not rename voice");
      setBusy(false);
    }
  };
  return (
    <form aria-label={`Rename ${name}`} onSubmit={(e) => { e.preventDefault(); if (!busy) void save(); }} className="px-2.5 py-2">
      <label className="block text-caption text-white/80">Rename voice
        <input autoFocus onFocus={(e) => e.currentTarget.select()} value={draft} onChange={(e) => setDraft(e.target.value)} required maxLength={100}
          className={`mt-1 min-h-11 w-full rounded-md border border-white/20 bg-slate-900 px-2 text-base ${FOCUS}`} />
      </label>
      <p className="mt-1 text-caption text-white/65">This name changes everywhere.</p>
      {error && <p role="alert" className="mt-1 text-caption text-rose-200">{error}</p>}
      <div className="mt-1 flex justify-end gap-1.5">
        <button type="button" disabled={busy} onClick={onClose} className={PLAIN}>Cancel</button>
        <button type="submit" disabled={busy || !draft.trim()} className={`min-h-11 rounded-md border border-cyan-300/45 bg-cyan-500/15 px-4 text-label text-cyan-100 hover:bg-cyan-500/25 disabled:opacity-40 ${FOCUS}`}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}

const SPEEDS = [0.8, 0.9, 1, 1.1, 1.15, 1.2, 1.25, 1.3, 1.4, 1.5];
/** The speeds to offer, plus the ones in use. */
export const savedSpeedChoices = (...current: number[]) => [...new Set([...SPEEDS, ...current])].sort((a, b) => a - b);

/** Saves as soon as a speed is picked; the row's own Play then speaks at it. Default erases it (TASK-4962). */
export function VoiceSpeedPanel({ name, savedId, speed, pending, onPick, onClose }: {
  name: string;
  savedId: string;
  /** The voice's own; null follows the site's. */
  speed: number | null;
  /** What's being saved, until the list comes back with it. The row holds it, and any failure: this panel can close first. */
  pending: { speed: number | null } | null;
  onPick: (speed: number | null, savedId: string) => void;
  onClose: () => void;
}) {
  const [opened] = useState(savedId);
  const site = useDefaultSpeed();
  const value = pending ? pending.speed : speed;
  const select = useRef<HTMLSelectElement>(null);
  // Default goes away once it's used: the picker takes its focus, when it can again.
  const cleared = useRef(false);
  useEffect(() => {
    if (pending || !cleared.current) return;
    cleared.current = false;
    select.current?.focus();
  }, [pending]);
  return (
    <div role="group" aria-label={`Speed of ${name}`} className="border-t border-white/10 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-label text-white/85">Speed
          <select ref={select} autoFocus value={value ?? ""} disabled={pending !== null}
            onChange={(e) => onPick(e.target.value === "" ? null : Number(e.target.value), opened)}
            className={`min-h-11 rounded-md border border-white/20 bg-slate-900 px-2 text-base ${FOCUS}`}>
            <option value="">{defaultSpeedLabel(site)}</option>
            {savedSpeedChoices(value ?? site).map((s) => (
              <option key={s} value={s}>{s === 1 ? "1× (normal)" : `${s}×`}</option>
            ))}
          </select>
        </label>
        {value !== null && <DefaultSpeedButton speed={site} disabled={pending !== null} onClick={() => { cleared.current = true; onPick(null, opened); }} className="min-h-11" />}
        <button type="button" onClick={onClose} className={`${PLAIN} ml-auto`}>Close</button>
      </div>
      <p role="status" className="mt-1 text-caption text-white/65">
        {pending !== null ? "Saving…" : "Only this voice changes, starting with the next reply. Pitch stays the same."}
      </p>
    </div>
  );
}

export function DeleteVoicePanel({ name, savedId, provider, blocked, onDelete, onClose }: {
  name: string;
  savedId: string;
  provider: string;
  /** Why this voice can't be deleted; null when it can. */
  blocked: string | null;
  /** Rejects with a reason to show. */
  onDelete: (savedId: string) => Promise<void>;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [opened] = useState(savedId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    // The row goes with the voice: keep focus in its list, so keys still reach the picker.
    const list = root.current?.closest<HTMLElement>("[data-voice-list]");
    setBusy(true);
    setError(null);
    try {
      await onDelete(opened);
      onClose();
      const doc = list?.ownerDocument;
      if (doc && (!doc.activeElement || doc.activeElement === doc.body)) list.focus({ preventScroll: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete voice");
      setBusy(false);
    }
  };
  return (
    <div ref={root} role="group" aria-label={`Delete ${name}`} className="border-t border-white/10 px-2.5 py-2 [overflow-wrap:anywhere]">
      {blocked ? <p role="status" className="text-label text-amber-100">{blocked}</p> : <>
        <p className="text-label text-white/85">
          Delete {name} from saved voices for all bots? Chats using it will switch to their default voice.
        </p>
        {provider === "pocket" && !isBuiltInPocketVoice(opened) && (
          <p className="mt-1 text-caption text-white/65">
            This permanently deletes its recording too. To add this voice again, you&apos;ll need the original file.
          </p>
        )}
        {(provider === "azure" || provider === "grok") && (
          <p className="mt-1 text-caption text-white/65">
            If it&apos;s your last added {providerLabel(provider)} voice, the chat voice list goes back to showing every {providerLabel(provider)} voice, this one included.
          </p>
        )}
      </>}
      {error && <p role="alert" className="mt-1 text-caption text-rose-200">{error}</p>}
      <div className="mt-1 flex justify-end gap-1.5">
        <button type="button" autoFocus disabled={busy} onClick={onClose} className={PLAIN}>{blocked ? "Close" : "Cancel"}</button>
        {!blocked && (
          <button type="button" disabled={busy} onClick={() => void remove()}
            className={`min-h-11 rounded-md px-3 text-label text-rose-300 hover:bg-rose-500/15 disabled:opacity-40 ${FOCUS}`}>
            {busy ? "Deleting…" : "Delete"}
          </button>
        )}
      </div>
    </div>
  );
}

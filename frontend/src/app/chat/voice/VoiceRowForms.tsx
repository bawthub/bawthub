"use client";

/** The inline Rename and Remove panels under a voice row (TASK-2138), shared
 *  by the chat voice list and the voice browser (TASK-3711). */
import { useState } from "react";
import { providerLabel } from "@/lib/ttsProviders";

const CANCEL = "min-h-11 rounded-md px-3 text-caption text-white/70";

export function RenameVoiceForm({ name, onSave, onClose }: {
  name: string;
  /** Rejects with a reason to show. */
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(draft);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not rename voice");
    } finally { setBusy(false); }
  };
  return (
    <form aria-label={`Rename ${name}`} onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-2 border-t border-white/10 px-2 py-2">
      <label className="block text-caption text-white/80">Display name
        <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} required maxLength={128}
          className="mt-1 min-h-11 w-full rounded-md border border-white/20 bg-slate-900 px-2 text-reading focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300" />
      </label>
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="min-h-11 rounded-md border border-cyan-300/30 px-3 text-caption text-cyan-100 disabled:opacity-40">{busy ? "Saving…" : "Save name"}</button>
        <button type="button" disabled={busy} onClick={onClose} className={CANCEL}>Cancel</button>
      </div>
      {error && <p role="alert" className="text-caption text-rose-200">{error}</p>}
    </form>
  );
}

export function RemoveVoicePanel({ name, provider, blocked, onRemove, onClose }: {
  name: string;
  provider: string;
  /** Why this voice can't be removed; null when it can. */
  blocked: string | null;
  /** Rejects with a reason to show. */
  onRemove: () => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRemove();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove voice");
    } finally { setBusy(false); }
  };
  return (
    <div role="group" aria-label={`Remove ${name}`} className="space-y-2 border-t border-white/10 px-2 py-2">
      {blocked ? <p role="status" className="text-caption text-amber-200">{name} can&apos;t be removed. {blocked}</p> : <>
        <p className="text-caption text-white/80">
          Remove {name} from your voices? It goes for every bot, and any chat using it goes back to its default voice.
        </p>
        {(provider === "azure" || provider === "grok") && (
          <p className="text-caption text-white/60">
            If it&apos;s your last added {providerLabel(provider)} voice, the chat voice list goes back to showing every {providerLabel(provider)} voice, this one included.
          </p>
        )}
      </>}
      <div className="flex gap-2">
        {!blocked && (
          <button type="button" disabled={busy} onClick={() => void remove()}
            className="min-h-11 rounded-md border border-rose-300/40 bg-rose-500/15 px-3 text-caption text-rose-100 hover:bg-rose-500/25 disabled:opacity-40">
            {busy ? "Removing…" : "Remove"}
          </button>
        )}
        <button type="button" disabled={busy} onClick={onClose} className={CANCEL}>{blocked ? "Close" : "Cancel"}</button>
      </div>
      {error && <p role="alert" className="text-caption text-rose-200">{error}</p>}
    </div>
  );
}

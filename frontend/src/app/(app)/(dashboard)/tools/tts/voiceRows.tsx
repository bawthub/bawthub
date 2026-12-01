import { useCallback, useState, type ReactNode } from "react";
import { Loader2, Play, Square, Trash2, Type } from "lucide-react";

import type { TtsSettingsApi, TtsVoice, VoiceProvider } from "./ttsSettingsApi";
import type { VoicePreview } from "./useVoicePreview";

export type VoicesChange = <C>(provider: VoiceProvider, update: (voices: TtsVoice<C>[]) => TtsVoice<C>[]) => void;

/**
 * Immediate per-voice persistence (TASK-946): every voice is its own row, so
 * toggling, editing or removing one never touches another.
 */
export function useVoiceMutations<C>(api: TtsSettingsApi, provider: VoiceProvider, onChange: VoicesChange) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (id: string, action: () => Promise<void>) => {
    setBusyId(id);
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Voice update failed");
      return false;
    } finally {
      setBusyId(null);
    }
  }, []);

  const upsert = useCallback(
    (voice: TtsVoice<C>) =>
      run(voice.id, async () => {
        const saved = await api.putVoice<C>(provider, voice.id, {
          name: voice.name, enabled: voice.enabled, config: voice.config,
        });
        onChange<C>(provider, (list) =>
          list.some((v) => v.id === saved.id) ? list.map((v) => (v.id === saved.id ? saved : v)) : [...list, saved],
        );
      }),
    [api, onChange, provider, run],
  );

  const remove = useCallback(
    (id: string) =>
      run(id, async () => {
        await api.deleteVoice(provider, id);
        onChange<C>(provider, (list) => list.filter((v) => v.id !== id));
      }),
    [api, onChange, provider, run],
  );

  return { upsert, remove, busyId, error };
}

const iconButton =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border p-1.5 disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-0 sm:min-w-0";

export function VoiceActions({
  voiceId, label, preview, onStudio, onRemove, busy, children,
}: {
  voiceId: string;
  label: string;
  preview: VoicePreview;
  onStudio: (voiceId: string) => void;
  onRemove: () => void;
  busy?: boolean;
  children?: ReactNode;
}) {
  const loading = preview.loadingId === voiceId;
  const playing = preview.playingId === voiceId;
  return (
    <div className="flex shrink-0 items-center gap-1">
      <button type="button" onClick={() => void preview.play(voiceId)} disabled={loading}
        className={`${iconButton} border-cyan-300/35 bg-cyan-500/12 text-cyan-100 hover:bg-cyan-500/20`}
        title={playing ? "Stop preview" : "Quick preview"} aria-label={`Preview ${label}`}>
        {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : playing ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
      </button>
      <button type="button" onClick={() => onStudio(voiceId)}
        className={`${iconButton} border-violet-300/35 bg-violet-500/12 text-violet-100 hover:bg-violet-500/20`}
        title="Preview with custom text" aria-label={`Open ${label} in speech studio`}>
        <Type className="h-3.5 w-3.5" />
      </button>
      {children}
      <button type="button" disabled={busy}
        onClick={() => { if (window.confirm(`Remove "${label}" from the voice list?`)) onRemove(); }}
        className={`${iconButton} border-rose-300/35 bg-rose-500/12 text-rose-100 hover:bg-rose-500/20`}
        title="Remove voice" aria-label={`Remove ${label}`}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

export function EnabledToggle({ checked, disabled, onChange, label }: {
  checked: boolean; disabled?: boolean; onChange: (next: boolean) => void; label: string;
}) {
  return (
    <input type="checkbox" checked={checked} disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
      className="h-4 w-4 shrink-0 accent-cyan-400 disabled:opacity-50"
      title="Shown in voice pickers" aria-label={`Show ${label} in voice pickers`} />
  );
}

export function VoiceListError({ message }: { message: string | null }) {
  return message ? <p role="alert" className="text-caption text-rose-300">{message}</p> : null;
}

export const fieldInput =
  "w-full rounded-md border border-white/15 bg-slate-950/70 px-2 py-1 text-caption text-white placeholder:text-white/30 focus:border-cyan-300/55 focus:outline-none";

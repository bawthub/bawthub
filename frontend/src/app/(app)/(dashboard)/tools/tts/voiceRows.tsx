import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Type } from "lucide-react";

import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { useVoiceCatalog } from "@/app/chat/useChatVoiceControls";
import VoiceRow, { useVoicePanels, voiceIconButton } from "@/app/chat/voice/VoiceRow";
import { voiceActions, useVoiceManagement } from "@/app/chat/voice/useRenameVoice";
import { catalogVoiceOf, favoritesFirst, savedFavoriteKey, useVoiceFavorites } from "@/app/chat/voice/voiceTags";
import type { TtsSettingsApi, TtsVoice, VoiceProvider } from "./ttsSettingsApi";
import type { VoiceAudition } from "@/lib/voiceCatalog/useVoiceAudition";

export type VoicesChange = <C>(provider: VoiceProvider, update: (voices: TtsVoice<C>[]) => TtsVoice<C>[]) => void;

/**
 * Immediate per-voice persistence (TASK-946): every voice is its own row, so
 * toggling or editing one never touches another.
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

  return { upsert, busyId, error };
}

/** A saved voice as the shared voice lists take it. */
function listVoice<C>(provider: VoiceProvider, voice: TtsVoice<C>, catalog: readonly MultiProviderVoice[]) {
  const path = (voice.config as { path_on_server?: string } | null)?.path_on_server;
  const saved = { provider, id: voice.id, path };
  const known = catalogVoiceOf(catalog, saved);
  return {
    star: savedFavoriteKey(catalog, saved),
    row: {
      ...(known ?? { description: null }), provider, id: voice.id, name: voice.name,
      extras: { ...known?.extras, path_on_server: path } as MultiProviderVoice["extras"],
    } as MultiProviderVoice,
  };
}

/**
 * TASK-3829: a provider's saved voices with the shared row's actions, starred
 * ones first. `reload` re-reads the page's saved voices, never its drafts.
 */
export function useSavedVoiceList<C>(backendServerUrl: string, provider: VoiceProvider, voices: TtsVoice<C>[], reload: () => Promise<unknown>) {
  const { voices: catalog, reloadVoices } = useVoiceCatalog(backendServerUrl || null);
  const listed = useMemo(() => voices.map((voice) => ({ voice, ...listVoice(provider, voice, catalog) })), [voices, provider, catalog]);
  const rows = useMemo(() => listed.map((item) => item.row), [listed]);
  const reloadAll = useCallback(() => Promise.all([reload(), reloadVoices().catch(() => null)]), [reload, reloadVoices]);
  const manage = useVoiceManagement(backendServerUrl || null, rows, reloadAll);
  const favorites = useVoiceFavorites();
  const panels = useVoicePanels();
  return favoritesFirst(listed, ({ star }) => favorites.wasStarred(star)).map(({ voice, row, star }) => ({
    voice,
    isDefault: manage.isDefault(row),
    actions: {
      ...panels.of(voice.id),
      favorite: { on: favorites.has(star), onToggle: () => favorites.toggle(star) },
      managed: voiceActions(manage, row, voice.id),
      deleteBlocked: manage.deleteBlocked(row),
    },
  }));
}
export type SavedVoiceItem<C> = ReturnType<typeof useSavedVoiceList<C>>[number];

export function SavedVoiceRow<C>({ item, provider, preview, onStudio, busy, onEnabled, subline, extra, children }: {
  item: SavedVoiceItem<C>;
  provider: VoiceProvider;
  preview: VoiceAudition;
  onStudio: (voiceId: string) => void;
  busy: boolean;
  onEnabled: (enabled: boolean) => void;
  subline: (string | null | undefined)[];
  extra?: ReactNode;
  children?: ReactNode;
}) {
  const { voice, isDefault, actions } = item;
  const loading = preview.loadingKey === voice.id;
  const playing = preview.playingKey === voice.id;
  return (
    <VoiceRow {...actions} name={voice.name || voice.id} hint={voice.id} provider={provider}
      subline={[...subline, isDefault ? "Default" : ""].filter(Boolean).join(" · ")}
      leading={<EnabledToggle checked={voice.enabled} disabled={busy} label={voice.name || voice.id} onChange={onEnabled} />}
      play={{
        state: loading ? "loading" : playing ? "playing" : "idle",
        onToggle: () => void preview.toggle({ kind: "preview", key: voice.id, body: { voice: voice.id } }, ""),
        error: preview.error?.key === voice.id ? preview.error.message : null,
      }}
      extra={<>
        <button type="button" onClick={() => onStudio(voice.id)} title="Preview with custom text"
          aria-label={`Open ${voice.name || voice.id} in speech studio`} className={`${voiceIconButton()} text-white/70 hover:text-cyan-200`}>
          <Type aria-hidden="true" className="h-4 w-4" />
        </button>
        {extra}
      </>}>
      {children}
    </VoiceRow>
  );
}

/** The list around SavedVoiceRow. */
export function SavedVoiceList({ children }: { children: ReactNode }) {
  return <ul data-voice-list="" tabIndex={-1} className="space-y-2 outline-none">{children}</ul>;
}

export function EnabledToggle({ checked, disabled, onChange, label }: {
  checked: boolean; disabled?: boolean; onChange: (next: boolean) => void; label: string;
}) {
  return (
    <label title="Shown in voice pickers" className="flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center">
      <input type="checkbox" checked={checked} disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 accent-cyan-400 disabled:opacity-50"
        aria-label={`Show ${label} in voice pickers`} />
    </label>
  );
}

export function VoiceListError({ message }: { message: string | null }) {
  return message ? <p role="alert" className="text-caption text-rose-300">{message}</p> : null;
}

export const fieldInput =
  "w-full rounded-md border border-white/15 bg-slate-950/70 px-2 py-1 text-caption text-white placeholder:text-white/30 focus:border-cyan-300/55 focus:outline-none";

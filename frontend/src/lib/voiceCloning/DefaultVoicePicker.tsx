"use client";

import { useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { HEALTH_CHANGED_WINDOW_EVENT } from "@/lib/systemHealthApi";
import { engineLabel } from "@/lib/ttsProviders";
import { Button } from "@/lib/ui";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import type { RuntimeSettingsResponse } from "@/app/tools/api";
import VoiceRow, { previewPlay } from "@/app/chat/voice/VoiceRow";
import { useVoicePreview } from "@/lib/voiceCatalog/VoicePreviewButton";
import {
  bawthubVoiceGroups, currentDefaultVoice, describeVoice,
  type CatalogVoice, type EngineStatus, type VoiceGroup,
} from "./bawthubVoices";

const SETTINGS_URL = "/api/chat/proxy/v1/settings";
// Shared with Settings → Voice's Default voice section, so both stay in step.
const SETTINGS_QUERY_KEY = ["runtime-settings", "global"] as const;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url} failed (${res.status})`);
  return (await res.json()) as T;
}

function groupNote({ engine, state }: VoiceGroup): string | null {
  if (state === "starting") {
    return engine === "moshi"
      ? "Still starting. The first start downloads its models; you can pick these once it's ready."
      : "Getting the BawtHub voices ready…";
  }
  // While Moshi sleeps, the backend speaks previews and replies with the Pocket copy.
  if (state === "asleep") return "Asleep until it's needed. While it wakes, you hear the Pocket copy of the voice.";
  return null;
}

/**
 * TASK-3564: Setup's default-voice choice: hear the BawtHub voices on each
 * speech engine this install has, and pick the one bots without their own
 * voice speak with (the global `default_voice`). Picking saves at once;
 * nothing, the engine included, changes until the owner picks. Voices and
 * engine health are read again when cloning or system health changes.
 */
export function DefaultVoicePicker({ pocketSettling = false }: {
  /** Pocket is restarting or registering its clones; missing voices are on their way. */
  pocketSettling?: boolean;
}) {
  const backendServerUrl = useBackendServerUrl();
  const queryClient = useQueryClient();
  const preview = useVoicePreview(backendServerUrl);
  const [error, setError] = useState<string | null>(null);

  const catalog = useQuery<CatalogVoice[]>({
    queryKey: ["tts-voices", backendServerUrl],
    enabled: !!backendServerUrl,
    queryFn: async () => {
      const data = await fetchJson<CatalogVoice[] | { voices?: CatalogVoice[] }>(`${backendServerUrl}/v1/tts/voices`);
      return Array.isArray(data) ? data : (data.voices ?? []);
    },
  });
  const engines = useQuery<EngineStatus[]>({
    queryKey: ["tts-providers", backendServerUrl],
    enabled: !!backendServerUrl,
    queryFn: async () => (await fetchJson<{ providers?: EngineStatus[] }>(`${backendServerUrl}/v1/tts/providers`)).providers ?? [],
  });
  const settings = useQuery<RuntimeSettingsResponse>({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => fetchJson<RuntimeSettingsResponse>(`${SETTINGS_URL}?scope_type=global`),
  });
  const { refetch: refetchCatalog } = catalog;
  const { refetch: refetchEngines } = engines;
  useLiveRefresh(() => { void refetchCatalog(); void refetchEngines(); }, {
    stateTopics: ["voice_cloning"], windowEvents: [HEALTH_CHANGED_WINDOW_EVENT], enabled: !!backendServerUrl,
  });

  const save = useMutation({
    mutationFn: async (voiceId: string) => {
      const res = await fetch(SETTINGS_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope_type: "global", key: "default_voice", value: voiceId }),
      });
      if (!res.ok) throw new Error(`Save failed (${res.status})`);
      // Settled only once re-read, so the mark never flicks back to the old voice.
      await queryClient.invalidateQueries({ queryKey: SETTINGS_QUERY_KEY });
    },
    onMutate: () => setError(null),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: BOTS_QUERY_KEY }); },
    onError: () => setError("The default voice couldn't be saved. Try again."),
  });

  if (catalog.isError) {
    return <p role="alert" className="text-body text-rose-200">The voice list couldn&apos;t be read. You can pick a default voice later in Settings → Voices → Playback.</p>;
  }
  if (!catalog.data || engines.isPending || settings.isPending) {
    return (
      <p role="status" className="flex items-center gap-2 text-body text-white/85">
        <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> Checking the voices…
      </p>
    );
  }

  const groups = bawthubVoiceGroups(catalog.data, engines.data ?? null, pocketSettling);
  const current = currentDefaultVoice(settings.data);
  const now = describeVoice(current, catalog.data);
  const listed = catalog.data.some((voice) => voice.id === current);
  const waiting = groups.some((group) => group.engine === now.engine && group.state === "starting");

  return (
    <section data-default-voice-picker="" aria-label="Default voice" className="space-y-3">
      <div className="space-y-1">
        <h3 className="font-medium text-white/85">Pick the default voice</h3>
        <p data-current-default={current} aria-live="polite" className="text-body text-white/85">
          {settings.isError ? "The current default voice couldn't be read."
            : current && !listed && !waiting
              // It may well still speak (older ids do), so say only what's known (TASK-3827).
              ? <>Your bots use a saved voice, <strong className="break-words">{current}</strong>, that isn&apos;t in the voice list. It stays the default unless you pick another.</>
            : current
              ? <>Your bots {waiting ? "will speak" : "speak"} with <strong>{now.name}</strong>{now.engine && <> ({engineLabel(now.engine)})</>}{waiting && " once it's ready"}.</>
              : "No default voice yet: bots without their own voice stay silent."}
        </p>
        <p className="text-body text-white/60">Play each one, then choose. You can change it later in Settings → Voices → Playback.</p>
      </div>
      {groups.map((group) => {
        const usable = group.state !== "starting";
        const note = groupNote(group);
        return (
          <div key={group.engine} role="group" aria-label={engineLabel(group.engine)} data-voice-engine={group.engine} className="space-y-2">
            <p className="text-body text-white/80">{engineLabel(group.engine)}</p>
            {note && (
              <p role="status" className="flex items-center gap-2 text-caption text-white/60">
                {!usable && <Loader2 aria-hidden className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />} {note}
              </p>
            )}
            <div className="grid gap-2 sm:grid-cols-2">
              {group.voices.map((voice) => {
                const selected = current === voice.id;
                const saving = save.isPending && save.variables === voice.id;
                const spoken = `${voice.label}, ${engineLabel(voice.engine)}`;
                return (
                  <VoiceRow as="div" key={voice.id} data-voice-id={voice.id} name={voice.label} spokenName={spoken} selected={selected}
                    play={{ ...previewPlay(preview, voice.id), available: usable && preview.available }}
                    trailing={selected
                      ? <span className="flex min-h-11 items-center gap-1 px-2 text-body text-cyan-200"><Check aria-hidden className="h-4 w-4" /> Default</span>
                      : (
                        <Button type="button" variant="secondary" size="sm" className="min-h-11 shrink-0" disabled={!usable || save.isPending}
                          aria-label={`Make default: ${spoken}`} onClick={() => save.mutate(voice.id)}>
                          {saving && <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />} Make default
                        </Button>
                      )} />
                );
              })}
            </div>
          </div>
        );
      })}
      {groups.length === 0 && <p className="text-body text-white/60">The BawtHub voices aren&apos;t on this install. Pick from its other voices in Settings → Voices → Playback.</p>}
      {error && <p role="alert" className="text-body text-rose-200">{error}</p>}
    </section>
  );
}

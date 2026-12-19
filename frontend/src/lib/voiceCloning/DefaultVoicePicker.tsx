"use client";

import { useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBackendServerUrl } from "@/app/useBackendServerUrl";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import type { RuntimeSettingsResponse } from "@/app/tools/api";
import { VoicePreviewButton, useVoicePreview } from "@/lib/voiceCatalog/VoicePreviewButton";
import { availableBawthubVoices, currentDefaultVoice, BAWTHUB_VOICES } from "./bawthubVoices";

const SETTINGS_URL = "/api/chat/proxy/v1/settings";
// Shared with Settings → Voice's Default voice section, so both stay in step.
const SETTINGS_QUERY_KEY = ["runtime-settings", "global"] as const;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url} failed (${res.status})`);
  return (await res.json()) as T;
}

/**
 * TASK-3564: Setup's voice step, once cloning is on: hear the two BawtHub
 * voices and pick the one bots without their own voice speak with (the
 * global `default_voice`). Picking saves at once; nothing is chosen for the
 * owner. The voices are registered in Pocket after cloning turns on, which
 * marks `voice_cloning`, so the catalog is read again on that topic.
 */
export function DefaultVoicePicker() {
  const backendServerUrl = useBackendServerUrl();
  const queryClient = useQueryClient();
  const preview = useVoicePreview(backendServerUrl);
  const [error, setError] = useState<string | null>(null);

  const catalog = useQuery<{ id: string }[]>({
    queryKey: ["tts-voices", backendServerUrl],
    enabled: !!backendServerUrl,
    queryFn: async () => {
      const data = await fetchJson<{ id: string }[] | { voices?: { id: string }[] }>(`${backendServerUrl}/v1/tts/voices`);
      return Array.isArray(data) ? data : (data.voices ?? []);
    },
  });
  const settings = useQuery<RuntimeSettingsResponse>({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => fetchJson<RuntimeSettingsResponse>(`${SETTINGS_URL}?scope_type=global`),
  });
  const { refetch: refetchCatalog } = catalog;
  useLiveRefresh(() => { void refetchCatalog(); }, { stateTopics: ["voice_cloning"], enabled: !!backendServerUrl });

  const save = useMutation({
    mutationFn: async (voiceId: string) => {
      const res = await fetch(SETTINGS_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope_type: "global", key: "default_voice", value: voiceId }),
      });
      if (!res.ok) throw new Error(`Save failed (${res.status})`);
    },
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: SETTINGS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: BOTS_QUERY_KEY });
    },
    onError: () => setError("The default voice couldn't be saved. Try again."),
  });

  const voices = availableBawthubVoices(catalog.data ?? []);
  const current = save.isPending ? save.variables : currentDefaultVoice(settings.data);

  if (catalog.isError) {
    return <p role="alert" className="text-body text-rose-200">The voice list couldn&apos;t be read. You can pick a default voice later in Settings → Voice.</p>;
  }
  if (voices.length < BAWTHUB_VOICES.length) {
    return (
      <p role="status" className="flex items-center gap-2 text-body text-white/85">
        <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> Preparing the BawtHub voices…
      </p>
    );
  }

  return (
    <fieldset data-default-voice-picker="" className="space-y-2">
      <legend className="mb-1 font-medium text-white/85">Pick the default voice</legend>
      <p className="text-body text-white/60">Play each one, then choose the voice your bots speak with. You can change it later in Settings → Voice.</p>
      <div role="radiogroup" aria-label="Default voice" className="grid gap-2 sm:grid-cols-2">
        {voices.map((voice) => {
          const selected = current === voice.id;
          return (
            <div key={voice.id}
              className={`flex min-h-14 items-center gap-1 rounded-lg border px-1 ${selected ? "border-cyan-300/70 bg-cyan-400/10" : "border-white/15 bg-black/25"}`}>
              <VoicePreviewButton preview={preview} voiceId={voice.id} label={voice.label} />
              <button type="button" role="radio" aria-checked={selected} disabled={save.isPending}
                onClick={() => { if (!selected) save.mutate(voice.id); }}
                className="flex min-h-11 flex-1 items-center justify-between gap-2 rounded-md px-2 text-left text-body text-white/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300">
                <span>{voice.label}</span>
                {save.isPending && save.variables === voice.id
                  ? <Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                  : selected
                    ? <span className="flex items-center gap-1 text-caption text-cyan-200"><Check aria-hidden className="h-4 w-4" /> Default</span>
                    : <span className="text-caption text-white/50">Use this voice</span>}
              </button>
            </div>
          );
        })}
      </div>
      {voices.map((voice) => preview.errorOf(voice.id) && (
        <p key={voice.id} role="alert" className="text-caption text-rose-200">{voice.label} couldn&apos;t play: {preview.errorOf(voice.id)}</p>
      ))}
      {error && <p role="alert" className="text-caption text-rose-200">{error}</p>}
    </fieldset>
  );
}

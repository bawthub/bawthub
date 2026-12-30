"use client";

/**
 * Global default voice (TASK-1702): llm-bawt's global `default_voice`
 * runtime setting. Any bot without its own voice speaks with it; unset means
 * those bots have no voice (shown as unavailable in chat, never substituted).
 */

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Select, type SelectOption } from "@/lib/ui";
import { engineLabel, savedVoiceLabel } from "@/lib/ttsProviders";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import {
  GLOBAL_SETTINGS, clearRuntimeSetting, runtimeSetting, saveRuntimeSetting, useRuntimeSettings,
} from "@/app/tools/runtimeSettings";
import RetryButton from "../../tasks/_components/RetryButton";
import { requestJson } from "@/lib/apiClient";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { groupByGender, voiceGender } from "@/app/chat/voice/voiceTags";
import { SectionCard } from "./SectionCard";

const KEY = "default_voice";

/** Every listed voice, plus the saved one when the list doesn't have it, so it stays selected. */
export function defaultVoiceOptions(voices: readonly MultiProviderVoice[], current: string): SelectOption[] {
  const opts: SelectOption[] = [{ value: "", label: "(none: bots without a voice stay silent)" }];
  if (current && !voices.some((v) => v.id === current)) {
    opts.push({ value: current, label: savedVoiceLabel(current, voices) });
  }
  return [...opts, ...groupByGender(voices, voiceGender, (v) => ({ value: v.id, label: `${v.name || v.id} · ${engineLabel(v.provider)}` }))];
}

export default function DefaultVoiceSection({ backendServerUrl }: { backendServerUrl: string }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const settings = useRuntimeSettings(GLOBAL_SETTINGS);
  const voices = useQuery<MultiProviderVoice[]>({
    queryKey: ["tts-voices", backendServerUrl],
    enabled: !!backendServerUrl,
    queryFn: async () => {
      const data = await requestJson<MultiProviderVoice[] | { voices?: MultiProviderVoice[] }>(
        `${backendServerUrl}/v1/tts/voices`,
      );
      return Array.isArray(data) ? data : (data.voices ?? []);
    },
  });

  const stored = runtimeSetting(settings.data, KEY);
  const current = typeof stored === "string" ? stored : "";

  const options = useMemo(() => defaultVoiceOptions(voices.data ?? [], current), [voices.data, current]);

  const save = useMutation({
    mutationFn: (value: string) =>
      value ? saveRuntimeSetting(queryClient, GLOBAL_SETTINGS, KEY, value) : clearRuntimeSetting(queryClient, GLOBAL_SETTINGS, KEY),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: BOTS_QUERY_KEY });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Save failed."),
  });

  return (
    <SectionCard
      title="Default voice"
      description="Global: the voice any bot without its own voice speaks with in chat. A bot's own voice (Bots page) wins."
      defaultOpen
    >
      <label className="block">
        <span className="text-caption text-white/50">Voice</span>
        <Select
          value={current}
          onChange={(v) => save.mutate(v)}
          options={options}
          size="sm"
          className="mt-0.5"
          disabled={!settings.data || save.isPending}
        />
      </label>
      {settings.isError && !settings.data && (
        <div role="alert" className="mt-2 flex flex-wrap items-center gap-x-2 text-caption text-red-300">
          <span>Couldn&apos;t load the saved default voice.</span>
          <RetryButton onRetry={() => void settings.refetch()} retrying={settings.isFetching} label="Retry loading the default voice" />
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-caption text-red-300">{error}</p>}
    </SectionCard>
  );
}

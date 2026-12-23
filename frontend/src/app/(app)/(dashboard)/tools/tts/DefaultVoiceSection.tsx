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
import type { RuntimeSettingsResponse } from "@/app/tools/api";
import type { MultiProviderVoice } from "@/app/BawtHubConfigurator";
import { SectionCard } from "./SectionCard";

const PROXY = "/api/chat/proxy/v1";
const KEY = "default_voice";
const SETTINGS_QUERY_KEY = ["runtime-settings", "global"] as const;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${url} failed (${res.status})`);
  return (await res.json()) as T;
}

/** Every listed voice, plus the saved one when the list doesn't have it, so it stays selected. */
export function defaultVoiceOptions(voices: readonly MultiProviderVoice[], current: string): SelectOption[] {
  const opts: SelectOption[] = [{ value: "", label: "(none: bots without a voice stay silent)" }];
  if (current && !voices.some((v) => v.id === current)) {
    opts.push({ value: current, label: savedVoiceLabel(current, voices) });
  }
  for (const v of voices) opts.push({ value: v.id, label: `${v.name || v.id} · ${engineLabel(v.provider)}` });
  return opts;
}

export default function DefaultVoiceSection({ backendServerUrl }: { backendServerUrl: string }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const settings = useQuery<RuntimeSettingsResponse>({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => fetchJson<RuntimeSettingsResponse>(`${PROXY}/settings?scope_type=global`),
    staleTime: 10_000,
  });
  const voices = useQuery<MultiProviderVoice[]>({
    queryKey: ["tts-voices", backendServerUrl],
    enabled: !!backendServerUrl,
    queryFn: async () => {
      const data = await fetchJson<MultiProviderVoice[] | { voices?: MultiProviderVoice[] }>(
        `${backendServerUrl}/v1/tts/voices`,
      );
      return Array.isArray(data) ? data : (data.voices ?? []);
    },
  });

  const stored = settings.data?.settings.find((s) => s.key === KEY)?.value;
  const current = typeof stored === "string" ? stored : "";

  const options = useMemo(() => defaultVoiceOptions(voices.data ?? [], current), [voices.data, current]);

  const save = useMutation({
    mutationFn: async (value: string) => {
      const res = value
        ? await fetch(`${PROXY}/settings`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scope_type: "global", key: KEY, value }),
          })
        : await fetch(`${PROXY}/settings?scope_type=global&key=${KEY}`, { method: "DELETE" });
      if (!res.ok) throw new Error((await res.text().catch(() => "")) || `Save failed (${res.status})`);
    },
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: SETTINGS_QUERY_KEY });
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
          disabled={settings.isLoading || save.isPending}
        />
      </label>
      {error && <p role="alert" className="mt-2 text-caption text-red-300">{error}</p>}
    </SectionCard>
  );
}

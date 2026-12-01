"use client";

import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toolsApi } from "@/app/tools/api";

const KEY = "inactive_usage_providers";
const QUERY_KEY = ["inactive-usage-providers"] as const;

export function parseInactiveUsageProviders(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

async function loadSettings(): Promise<Record<string, unknown>> {
  const result = await toolsApi.getRuntimeSettings("global");
  return Object.fromEntries(result.settings.map((setting) => [setting.key, setting.value])) as Record<string, unknown>;
}

/**
 * Toggle one provider. The write replaces the whole list, so it must start
 * from the server's real list: when the cache is empty (not loaded yet, or the
 * load failed) fetch it first, and let a failed fetch abort the write rather
 * than overwrite every other hidden provider with just this one.
 */
export async function writeInactiveUsageProvider(
  qc: QueryClient,
  provider: string,
  value: boolean,
  deps: {
    load: () => Promise<Record<string, unknown>>;
    save: (next: string[]) => Promise<unknown>;
  } = { load: loadSettings, save: (next) => toolsApi.setRuntimeSetting("global", KEY, next) },
): Promise<void> {
  const settings =
    qc.getQueryData<Record<string, unknown>>(QUERY_KEY) ??
    (await qc.fetchQuery({ queryKey: QUERY_KEY, queryFn: deps.load, staleTime: 0 }));
  const current = parseInactiveUsageProviders(settings?.[KEY]);
  const next = value ? [...new Set([...current, provider])] : current.filter((id) => id !== provider);
  await deps.save(next);
  qc.setQueryData<Record<string, unknown>>(QUERY_KEY, (previous) => ({ ...previous, [KEY]: next }));
  await qc.invalidateQueries({ queryKey: QUERY_KEY });
}

/** Controls quota visibility only; it never disables a provider or its credentials. */
export function useInactiveUsageProviders() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: QUERY_KEY,
    staleTime: 5 * 60_000,
    queryFn: loadSettings,
  });
  const inactive = parseInactiveUsageProviders(data?.[KEY]);

  const setInactive = (provider: string, value: boolean) => writeInactiveUsageProvider(qc, provider, value);

  return { inactive: new Set(inactive), isLoading, error, setInactive };
}
